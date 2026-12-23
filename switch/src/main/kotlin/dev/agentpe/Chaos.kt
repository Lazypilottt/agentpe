package dev.agentpe

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.encodeToJsonElement
import org.jetbrains.exposed.v1.core.ResultRow
import org.jetbrains.exposed.v1.core.SortOrder
import org.jetbrains.exposed.v1.core.and
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.core.greater
import org.jetbrains.exposed.v1.core.inList
import org.jetbrains.exposed.v1.core.isNotNull
import org.jetbrains.exposed.v1.core.lessEq
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.select
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update
import java.time.Instant
import java.util.HexFormat
import java.util.Random

@Serializable
enum class FaultType {
    /** The payment is accepted but settles later, and the answer comes after most clients give up. */
    @SerialName("late_success") LATE_SUCCESS,

    /** The shop gets every notice about the payment more than once. */
    @SerialName("duplicate_webhook") DUPLICATE_WEBHOOK,

    /** The payer's or the payee's bank stops answering for a while, starting with this payment. */
    @SerialName("bank_down") BANK_DOWN,

    /** The block runs out just before the payment, as if the user took too long over the cart. */
    @SerialName("block_expiry") BLOCK_EXPIRY,

    /** The user stops the block or the delegation right after this payment. */
    @SerialName("revocation") REVOCATION,

    /** The first status checks of this payment are answered late. */
    @SerialName("slow_status") SLOW_STATUS,
}

/** One planned fault. [payment] counts the payments of a run from 1. */
@Serializable
data class PlannedFault(
    val payment: Int,
    val fault: FaultType,
    /** late_success: until it settles. bank_down: until the bank is back. In simulated time. */
    val lastsSeconds: Long? = null,
    /** bank_down: `payer` or `payee`. */
    val bank: String? = null,
    /** duplicate_webhook: how often each notice is sent. */
    val copies: Int? = null,
    /** slow_status: how many checks are slow. */
    val checks: Int? = null,
)

@Serializable
data class ChaosBody(
    val seed: Long = 0,
    val faults: List<FaultType> = FaultType.entries,
    /** The share of payments that get a fault. */
    val rate: Double = 0.5,
    /** How late a late answer is, in real time. The default is longer than the bridges wait. */
    val responseDelayMs: Long = 12_000,
    /** Write the schedule yourself instead of drawing it from the seed. */
    val schedule: List<PlannedFault>? = null,
    /** Use the schedule of an earlier run. */
    val replayOf: String? = null,
)

@Serializable
data class FiredFault(val plan: PlannedFault, val txnId: String, val target: String?, val at: String, val until: String?)

@Serializable
data class ChaosRunView(
    val id: String,
    val seed: Long,
    val status: String,
    val replayOf: String?,
    val responseDelayMs: Long,
    /** Payments seen so far. */
    val payments: Int,
    val schedule: List<PlannedFault>,
    val fired: List<FiredFault>,
    val startedAt: String,
    val stoppedAt: String?,
)

/**
 * Makes real failure modes happen on purpose. The schedule of a run depends only on its seed and
 * settings, and faults are tied to payments by number and not by the time of day, so the same
 * steps meet the same faults every time. Payments the rules refuse do not use up a number.
 *
 * Faults only do what could happen anyway: they hold a settlement, take a bank down, or end a
 * permission through the same code as a user would. None of them touches the ledger directly.
 */
class Chaos(
    private val store: Db,
    private val clock: SimClock,
    private val events: EventLog,
    private val payments: Payments,
    private val reserve: ReservePay,
    private val circle: Circle,
    private val people: People,
    webhooks: Webhooks,
) : DueWork {
    init {
        payments.faults = PaymentFaults(::begin)
        webhooks.copies = ::copiesOf
    }

    fun start(body: ChaosBody): ChaosRunView = store.tx {
        if (body.rate !in 0.0..1.0) badRequest("rate must be between 0 and 1.")
        if (body.faults.isEmpty()) badRequest("Name at least one fault, or leave faults out for all of them.")
        if (body.responseDelayMs !in 0..60_000) badRequest("response_delay_ms must be between 0 and 60000.")
        val original = body.replayOf?.let { row(it) }
        val schedule = original?.let { AppJson.decodeFromString(it[ChaosRuns.schedule]) }
            ?: body.schedule?.also(::check)
            ?: draw(body.seed, body.faults.distinct().sorted(), body.rate)
        stopRunning()
        val id = Ids.new("chr")
        ChaosRuns.insert {
            it[ChaosRuns.id] = id
            it[seed] = original?.get(seed) ?: body.seed
            it[responseDelayMs] = original?.get(responseDelayMs) ?: body.responseDelayMs
            it[ChaosRuns.schedule] = AppJson.encodeToString(schedule)
            it[replayOf] = body.replayOf
            it[status] = RUNNING
            it[ChaosRuns.payments] = 0
            it[startedAt] = clock.now()
        }
        view(id)
    }

    /** No new faults. Payments already held still settle, and banks still come back on time. */
    fun stop(id: String): ChaosRunView = store.tx {
        if (row(id)[ChaosRuns.status] == RUNNING) stopRunning()
        view(id)
    }

    private fun stopRunning() = ChaosRuns.update({ ChaosRuns.status eq RUNNING }) {
        it[status] = "stopped"
        it[stoppedAt] = clock.now()
    }

    private fun draw(seed: Long, faults: List<FaultType>, rate: Double): List<PlannedFault> {
        // Hashed first, because Random gives nearly the same first number for seeds that are close together.
        val random = Random(HexFormat.fromHexDigitsToLong(sha256Hex("chaos $seed").take(16)))
        return (1..PAYMENTS).mapNotNull { payment ->
            // Always the same number of draws, so one setting does not shift the rest of the schedule.
            val hit = random.nextDouble() < rate
            val fault = faults[random.nextInt(faults.size)]
            val seconds = random.nextInt(46)
            val coin = random.nextBoolean()
            if (hit) complete(PlannedFault(payment, fault, bank = if (coin) "payer" else "payee", copies = if (coin) 2 else 3, checks = if (coin) 1 else 2), seconds) else null
        }
    }

    /** Keeps only the settings that belong to the fault, and fills in the ones left out. */
    private fun complete(plan: PlannedFault, seconds: Int = 15) = PlannedFault(
        plan.payment,
        plan.fault,
        lastsSeconds = when (plan.fault) {
            FaultType.LATE_SUCCESS -> plan.lastsSeconds ?: (15L + seconds)
            FaultType.BANK_DOWN -> plan.lastsSeconds ?: (30L + 2 * seconds)
            else -> null
        },
        bank = if (plan.fault == FaultType.BANK_DOWN) plan.bank ?: "payer" else null,
        copies = if (plan.fault == FaultType.DUPLICATE_WEBHOOK) plan.copies ?: 2 else null,
        checks = if (plan.fault == FaultType.SLOW_STATUS) plan.checks ?: 1 else null,
    )

    private fun check(schedule: List<PlannedFault>) {
        if (schedule.any { it.payment < 1 }) badRequest("Payments are counted from 1.")
        if (schedule.distinctBy { it.payment }.size != schedule.size) badRequest("Give each payment at most one fault.")
        if (schedule.any { (it.lastsSeconds ?: 1) !in 1..86_400 }) badRequest("lasts_seconds must be between 1 and 86400.")
        if (schedule.any { it.bank !in listOf(null, "payer", "payee") }) badRequest("bank must be payer or payee.")
        if (schedule.any { (it.copies ?: 2) !in 2..10 || (it.checks ?: 1) !in 1..10 }) badRequest("copies must be 2 to 10 and checks 1 to 10.")
    }

    // Stepping into a payment

    private fun begin(txnId: String, order: PaymentOrder): PaymentStep {
        if (order.kind == "refund") return PaymentStep.None
        // The lock keeps payments in one order, so that their numbers are clear.
        val run = ChaosRuns.selectAll().where { ChaosRuns.status eq RUNNING }.lockRows().firstOrNull() ?: return PaymentStep.None
        val turn = run[ChaosRuns.payments] + 1
        val plan = AppJson.decodeFromString<List<PlannedFault>>(run[ChaosRuns.schedule]).firstOrNull { it.payment == turn }?.let { complete(it) }
        val step = Step(run, txnId, order, turn, plan)
        step.beforeChecks()
        return step
    }

    private inner class Step(
        private val run: ResultRow,
        private val txnId: String,
        private val order: PaymentOrder,
        private val turn: Int,
        private val plan: PlannedFault?,
    ) : PaymentStep {
        private var counted = false

        fun beforeChecks() {
            when (plan?.fault) {
                FaultType.BANK_DOWN -> {
                    val bank = if (plan.bank == "payee") order.payee.bankId else order.payer.bankId
                    if (!people.banks().single { it.id == bank }.up) return
                    fire(plan, target = bank, until = after(plan))
                    people.setBankUp(bank, false)
                }
                FaultType.BLOCK_EXPIRY -> {
                    if (order.source.type != ReservePay.SOURCE || reserve.view(order.source.id).status != "active") return
                    fire(plan, target = order.source.id)
                    reserve.expireNow(order.source.id)
                }
                else -> Unit
            }
        }

        override fun accepted(): Boolean {
            when (plan?.fault) {
                FaultType.LATE_SUCCESS -> {
                    fire(plan, until = after(plan))
                    // Nobody waits for a debit the switch makes by itself.
                    if (order.source.type != AutoPay.SOURCE) answerLate(run[ChaosRuns.responseDelayMs])
                    return true
                }
                FaultType.DUPLICATE_WEBHOOK -> fire(plan)
                FaultType.SLOW_STATUS -> fire(plan, checks = plan.checks!!)
                else -> count()
            }
            return false
        }

        override fun finished() {
            if (plan?.fault != FaultType.REVOCATION) return
            val id = order.source.id
            when (order.source.type) {
                ReservePay.SOURCE -> if (reserve.view(id).status == "active") {
                    fire(plan, target = id)
                    reserve.revoke(order.payer.id, id)
                }
                Circle.SOURCE -> if (circle.view(id).status == "active") {
                    fire(plan, target = id)
                    circle.revoke(order.payer.id, id)
                }
            }
        }

        private fun after(plan: PlannedFault) = clock.now().plusSeconds(plan.lastsSeconds!!)

        private fun count() {
            if (counted) return
            counted = true
            ChaosRuns.update({ ChaosRuns.id eq run[ChaosRuns.id] }) { it[ChaosRuns.payments] = turn }
        }

        private fun fire(plan: PlannedFault, target: String? = null, until: Instant? = null, checks: Int = 0) {
            count()
            val now = clock.now()
            ChaosFaults.insert {
                it[runId] = run[ChaosRuns.id]
                it[payment] = turn
                it[ChaosFaults.plan] = AppJson.encodeToString(plan)
                it[fault] = plan.fault.wire
                it[txnId] = this@Step.txnId
                it[ChaosFaults.target] = target
                it[at] = now
                it[ChaosFaults.until] = until
                it[done] = until == null
                it[checksLeft] = checks
            }
            val data = FiredFault(plan, txnId, target, now.toString(), until?.toString())
            events.append("chaos.${plan.fault.wire}", "transaction", txnId, AppJson.encodeToJsonElement(data), txnId)
        }
    }

    // Work that falls due: held payments settle and banks come back

    override fun nextDue(): Instant? = store.tx {
        ChaosFaults.select(ChaosFaults.until).where { (ChaosFaults.done eq false) and ChaosFaults.until.isNotNull() }
            .orderBy(ChaosFaults.until, SortOrder.ASC).limit(1).firstOrNull()?.get(ChaosFaults.until)
    }

    override fun runDue(now: Instant) {
        val due = store.tx {
            ChaosFaults.selectAll().where { (ChaosFaults.done eq false) and (ChaosFaults.until lessEq now) }
                .orderBy(ChaosFaults.id, SortOrder.ASC).toList()
        }
        // One transaction each, so that a held payment locks only what it needs.
        for (fault in due) store.tx {
            when (fault[ChaosFaults.fault]) {
                FaultType.LATE_SUCCESS.wire ->
                    if (payments.view(fault[ChaosFaults.txnId]).status == "pending") payments.finish(fault[ChaosFaults.txnId], "success")
                FaultType.BANK_DOWN.wire -> people.setBankUp(fault[ChaosFaults.target]!!, true)
            }
            ChaosFaults.update({ ChaosFaults.id eq fault[ChaosFaults.id] }) { it[done] = true }
        }
    }

    // Answers and notices

    private val lateBy = ThreadLocal<Long>()

    private fun answerLate(ms: Long) = lateBy.set(ms)

    /** How long to hold back the answer to the request this thread just handled. */
    fun takeDelay(): Long = (lateBy.get() ?: 0).also { lateBy.remove() }

    /** Call when a participant looks up payments. The dashboard and the admin are never slowed. */
    fun onStatusCheck(who: Principal?, txnIds: List<String>) {
        if (who == null || who == Principal.Admin || txnIds.isEmpty()) return
        store.tx {
            val slow = ChaosFaults.selectAll().where { (ChaosFaults.txnId inList txnIds) and (ChaosFaults.checksLeft greater 0) }.lockRows().firstOrNull() ?: return@tx
            ChaosFaults.update({ ChaosFaults.id eq slow[ChaosFaults.id] }) { it[checksLeft] = slow[ChaosFaults.checksLeft] - 1 }
            answerLate(row(slow[ChaosFaults.runId])[ChaosRuns.responseDelayMs])
        }
    }

    private fun copiesOf(txnId: String): Int = store.tx {
        ChaosFaults.selectAll().where { (ChaosFaults.txnId eq txnId) and (ChaosFaults.fault eq FaultType.DUPLICATE_WEBHOOK.wire) }
            .firstOrNull()?.let { AppJson.decodeFromString<PlannedFault>(it[ChaosFaults.plan]).copies } ?: 1
    }

    // Reading

    private fun row(id: String) = ChaosRuns.selectAll().where { ChaosRuns.id eq id }.firstOrNull() ?: notFound("chaos run")

    fun view(id: String): ChaosRunView = store.tx { view(row(id)) }

    fun list(limit: Int): List<ChaosRunView> = store.tx {
        ChaosRuns.selectAll().orderBy(ChaosRuns.number, SortOrder.DESC).limit(limit).map(::view)
    }

    private fun view(row: ResultRow) = ChaosRunView(
        id = row[ChaosRuns.id],
        seed = row[ChaosRuns.seed],
        status = row[ChaosRuns.status],
        replayOf = row[ChaosRuns.replayOf],
        responseDelayMs = row[ChaosRuns.responseDelayMs],
        payments = row[ChaosRuns.payments],
        schedule = AppJson.decodeFromString(row[ChaosRuns.schedule]),
        fired = ChaosFaults.selectAll().where { ChaosFaults.runId eq row[ChaosRuns.id] }.orderBy(ChaosFaults.id, SortOrder.ASC).map {
            FiredFault(AppJson.decodeFromString(it[ChaosFaults.plan]), it[ChaosFaults.txnId], it[ChaosFaults.target], it[ChaosFaults.at].toString(), it[ChaosFaults.until]?.toString())
        },
        startedAt = row[ChaosRuns.startedAt].toString(),
        stoppedAt = row[ChaosRuns.stoppedAt]?.toString(),
    )

    companion object {
        const val RUNNING = "running"

        /** How many payments a drawn schedule covers. Later payments meet no faults. */
        private const val PAYMENTS = 200
    }
}
