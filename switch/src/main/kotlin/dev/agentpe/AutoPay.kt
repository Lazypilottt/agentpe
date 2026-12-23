package dev.agentpe

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.encodeToJsonElement
import org.jetbrains.exposed.v1.core.ResultRow
import org.jetbrains.exposed.v1.core.SortOrder
import org.jetbrains.exposed.v1.core.and
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.core.inList
import org.jetbrains.exposed.v1.core.lessEq
import org.jetbrains.exposed.v1.jdbc.andWhere
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.select
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.LocalTime

enum class Frequency {
    DAILY, WEEKLY, MONTHLY, QUARTERLY, YEARLY;

    /** Counted from the start date, so a mandate that starts on the 31st returns to the 31st after February. */
    fun date(start: LocalDate, position: Long): LocalDate = when (this) {
        DAILY -> start.plusDays(position)
        WEEKLY -> start.plusWeeks(position)
        MONTHLY -> start.plusMonths(position)
        QUARTERLY -> start.plusMonths(3 * position)
        YEARLY -> start.plusYears(position)
    }
}

@Serializable
data class MandateDebitView(
    val id: String,
    val mandateId: String,
    val status: String,
    val amountPaise: Long,
    val needsApproval: Boolean,
    val dueAt: String,
    val notifiedAt: String?,
    val approveBy: String?,
    val txnId: String?,
    val reason: String?,
)

@Serializable
data class MandateView(
    val id: String,
    val status: String,
    val userId: String,
    val payerVpa: String,
    val merchantVpa: String,
    val merchantName: String,
    val maxAmountPaise: Long,
    val nextAmountPaise: Long,
    val approvalAbovePaise: Long,
    val frequency: String,
    val startDate: String,
    val endDate: String,
    val nextDueAt: String?,
    val note: String?,
    val createdAt: String,
    val endedAt: String?,
    /** The latest scheduled debits, newest first. */
    val debits: List<MandateDebitView>,
)

/** UPI AutoPay: a recurring debit the user approves once, up to an amount, on fixed dates. */
class AutoPay(
    private val store: Db,
    private val clock: SimClock,
    private val rules: Rulebook,
    private val events: EventLog,
    private val auth: Auth,
    private val webhooks: Webhooks,
    private val payments: Payments,
) : DueWork {
    private val notice: Duration get() = Duration.ofHours(rules.hours("autopay.pre_debit_notice"))

    // What the user does. Each step needs the PIN (autopay.payer_operations_require_pin).

    fun create(
        userId: String, merchantVpa: String, maxAmount: Long, amount: Long?, frequency: String,
        start: LocalDate, end: LocalDate, pin: String, note: String? = null,
    ): MandateView = store.tx {
        val every = Frequency.entries.firstOrNull { it.wire == frequency }
            ?: badRequest("The frequency must be one of ${Frequency.entries.joinToString { it.wire }}.")
        if (maxAmount <= 0 || (amount ?: maxAmount) !in 1..maxAmount) badRequest("The amount must be more than zero and no more than the most you allow.")
        if (end < start) badRequest("The end date is before the start date.")
        val merchant = payments.party(merchantVpa)
        if (!merchant.isMerchant) badRequest("AutoPay is only for paying a merchant.")
        auth.checkPin(userId, pin)
        val now = clock.now()
        val first = start.atTime(DEBIT_TIME).atZone(IST).toInstant()
        if (Duration.between(now, first) < notice) {
            ruleViolation("autopay.pre_debit_notice", "The first debit must be at least ${notice.toHours()} hours away, so that you can be told about it in time.")
        }
        val id = Ids.new("mnd")
        Mandates.insert {
            it[Mandates.id] = id
            it[status] = MandateStatus.ACTIVE
            it[Mandates.userId] = userId
            it[payerVpa] = payments.partyOf("user", userId).vpa
            it[merchantId] = merchant.id
            it[Mandates.merchantVpa] = merchant.vpa
            it[Mandates.maxAmount] = maxAmount
            it[nextAmount] = amount ?: maxAmount
            it[Mandates.frequency] = every
            it[startDate] = start
            it[endDate] = end
            it[Mandates.note] = note
            it[nextDue] = first
            it[stepAt] = first.minus(notice)
            it[createdAt] = now
        }
        log(id)
        view(id)
    }

    fun pause(userId: String, id: String, pin: String): MandateView = byPayer(userId, id, pin, MandateStatus.ACTIVE) { change(id, MandateStatus.PAUSED) }

    /** A debit due less than a day after resuming is skipped if its notice was never sent. */
    fun resume(userId: String, id: String, pin: String): MandateView = byPayer(userId, id, pin, MandateStatus.PAUSED) { change(id, MandateStatus.ACTIVE) }

    fun revoke(userId: String, id: String, pin: String): MandateView = byPayer(userId, id, pin, MandateStatus.ACTIVE, MandateStatus.PAUSED) {
        MandateDebits.selectAll().where { (MandateDebits.mandateId eq id) and (MandateDebits.status inList OPEN) }
            .lockRows().toList().forEach { changeDebit(it[MandateDebits.id], MandateDebitStatus.CANCELLED, reason = "The user revoked the mandate.") }
        Mandates.update({ Mandates.id eq id }) {
            it[nextDue] = null
            it[stepAt] = null
            it[endedAt] = clock.now()
        }
        change(id, MandateStatus.REVOKED)
    }

    private fun byPayer(userId: String, id: String, pin: String, vararg from: MandateStatus, action: () -> Unit): MandateView = store.tx {
        val row = locked(id)
        if (row[Mandates.userId] != userId) notFound("mandate")
        auth.checkPin(userId, pin)
        if (row[Mandates.status] !in from) conflict("not_${from.first().wire}", "This mandate is ${row[Mandates.status].wire}.")
        action()
        view(id)
    }

    /** The extra authentication that the first debit and every large one need. It can be given as soon as the notice arrives. */
    fun approveDebit(userId: String, debitId: String, pin: String): MandateDebitView = store.tx {
        val mandateId = MandateDebits.selectAll().where { MandateDebits.id eq debitId }.firstOrNull()?.get(MandateDebits.mandateId) ?: notFound("debit")
        val mandate = locked(mandateId)
        if (mandate[Mandates.userId] != userId) notFound("debit")
        auth.checkPin(userId, pin)
        val debit = MandateDebits.selectAll().where { MandateDebits.id eq debitId }.lockRows().single()
        when (debit[MandateDebits.status]) {
            MandateDebitStatus.NOTIFIED if debit[MandateDebits.needsApproval] -> changeDebit(debitId, MandateDebitStatus.APPROVED)
            MandateDebitStatus.AWAITING_APPROVAL if debit[MandateDebits.approveBy]!! > clock.now() -> {
                if (mandate[Mandates.status] == MandateStatus.PAUSED) conflict("paused", "This mandate is paused.")
                execute(mandate, debit)
            }
            else -> conflict("not_pending", "This debit is not waiting for approval.")
        }
        debit(debitId)
    }

    /** The merchant sets what the next debit takes, before its notice goes out. */
    fun setNextAmount(merchantId: String, id: String, amount: Long): MandateView = store.tx {
        val row = locked(id)
        if (row[Mandates.merchantId] != merchantId) notFound("mandate")
        if (row[Mandates.status] !in RUNNING) conflict("not_active", "This mandate has ended.")
        if (amount !in 1..row[Mandates.maxAmount]) {
            throw ApiException(422, Failure("over_mandate_limit", "The user allows up to ${rupees(row[Mandates.maxAmount])} for each debit."))
        }
        val due = row[Mandates.nextDue]
        if (due != null && debitFor(id, due) != null) conflict("already_notified", "The user has already been told the amount of the next debit.")
        Mandates.update({ Mandates.id eq id }) { it[nextAmount] = amount }
        log(id, "amount_changed")
        view(id)
    }

    // What the clock does

    override fun nextDue(): Instant? = store.tx {
        val step = Mandates.select(Mandates.stepAt).where { Mandates.status inList RUNNING }
            .mapNotNull { it[Mandates.stepAt] }.minOrNull()
        val lapse = MandateDebits.select(MandateDebits.approveBy).where { MandateDebits.status eq MandateDebitStatus.AWAITING_APPROVAL }
            .mapNotNull { it[MandateDebits.approveBy] }.minOrNull()
        listOfNotNull(step, lapse).minOrNull()
    }

    override fun runDue(now: Instant) = store.tx {
        Mandates.select(Mandates.id).where { (Mandates.status inList RUNNING) and (Mandates.stepAt lessEq now) }
            .map { it[Mandates.id] }.sorted().forEach { id ->
                val row = locked(id)
                if (row[Mandates.status] in RUNNING && (row[Mandates.stepAt] ?: Instant.MAX) <= now) step(row, now)
            }
        MandateDebits.selectAll().where { (MandateDebits.status eq MandateDebitStatus.AWAITING_APPROVAL) and (MandateDebits.approveBy lessEq now) }
            .map { it[MandateDebits.id] to it[MandateDebits.mandateId] }.sortedBy { it.second }.forEach { (id, mandateId) ->
                locked(mandateId)
                val status = MandateDebits.selectAll().where { MandateDebits.id eq id }.lockRows().single()[MandateDebits.status]
                if (status == MandateDebitStatus.AWAITING_APPROVAL) changeDebit(id, MandateDebitStatus.LAPSED, reason = "The user did not approve it in time.")
            }
    }

    /** Sends the notice for the next debit, or makes the debit if its time has come. */
    private fun step(row: ResultRow, now: Instant) {
        val id = row[Mandates.id]
        val due = row[Mandates.nextDue]!!
        if (row[Mandates.stepAt]!! < due) {
            if (row[Mandates.status] == MandateStatus.ACTIVE) notify(row, due, now)
            Mandates.update({ Mandates.id eq id }) { it[stepAt] = due }
            return
        }
        val debit = debitFor(id, due)
        when {
            debit == null -> insertDebit(row, due, null, MandateDebitStatus.SKIPPED, if (row[Mandates.status] == MandateStatus.PAUSED) PAUSED else NO_NOTICE)
            row[Mandates.status] == MandateStatus.PAUSED -> changeDebit(debit[MandateDebits.id], MandateDebitStatus.SKIPPED, reason = PAUSED)
            // Only possible if the switch was stopped when the notice should have gone out.
            Duration.between(debit[MandateDebits.notifiedAt]!!, now) < notice -> changeDebit(debit[MandateDebits.id], MandateDebitStatus.SKIPPED, reason = NO_NOTICE)
            debit[MandateDebits.needsApproval] && debit[MandateDebits.status] != MandateDebitStatus.APPROVED -> {
                MandateDebits.update({ MandateDebits.id eq debit[MandateDebits.id] }) { it[approveBy] = now.plus(Duration.ofMinutes(clock.flags.approvalTtlMinutes)) }
                changeDebit(debit[MandateDebits.id], MandateDebitStatus.AWAITING_APPROVAL)
            }
            else -> execute(row, debit)
        }
        schedule(row)
    }

    private fun schedule(row: ResultRow) {
        val position = row[Mandates.position] + 1
        val date = row[Mandates.frequency].date(row[Mandates.startDate], position.toLong())
        val over = date > row[Mandates.endDate]
        val due = if (over) null else date.atTime(DEBIT_TIME).atZone(IST).toInstant()
        Mandates.update({ Mandates.id eq row[Mandates.id] }) {
            it[Mandates.position] = position
            it[nextDue] = due
            it[stepAt] = due?.minus(notice)
            if (over) it[endedAt] = clock.now()
        }
        if (over) change(row[Mandates.id], MandateStatus.COMPLETED)
    }

    private fun notify(row: ResultRow, due: Instant, now: Instant) {
        insertDebit(row, due, now, MandateDebitStatus.NOTIFIED, null)
    }

    private fun insertDebit(row: ResultRow, due: Instant, notified: Instant?, status: MandateDebitStatus, reason: String?) {
        val id = Ids.new("mdb")
        MandateDebits.insert {
            it[MandateDebits.id] = id
            it[mandateId] = row[Mandates.id]
            it[MandateDebits.status] = status
            it[amount] = row[Mandates.nextAmount]
            it[needsApproval] = needsApproval(row, row[Mandates.nextAmount])
            it[dueAt] = due
            it[notifiedAt] = notified
            it[MandateDebits.reason] = reason
        }
        logDebit(id)
    }

    /**
     * The PIN given when the mandate was created covers a first debit only if both happen together. Here the notice puts a
     * day or more between them, so the first debit needs the PIN too.
     */
    private fun needsApproval(mandate: ResultRow, amount: Long): Boolean =
        amount > freeLimit(mandate[Mandates.merchantVpa]) || (rules.flag("autopay.first_debit_requires_afa") && !hasDebited(mandate[Mandates.id]))

    private fun hasDebited(id: String): Boolean =
        !MandateDebits.selectAll().where { (MandateDebits.mandateId eq id) and (MandateDebits.status eq MandateDebitStatus.EXECUTED) }.empty()

    /** The most this merchant can debit without extra authentication. */
    private fun freeLimit(merchantVpa: String): Long {
        val special = payments.party(merchantVpa).category in rules.rule("autopay.afa_free_limit_special").scope
        return rules.paise(if (special) "autopay.afa_free_limit_special" else "autopay.afa_free_limit")
    }

    private fun execute(mandate: ResultRow, debit: ResultRow) {
        val txn = payments.execute(
            PaymentOrder(
                "autopay_debit", payments.party(mandate[Mandates.payerVpa]), payments.party(mandate[Mandates.merchantVpa]), debit[MandateDebits.amount],
                Source(SOURCE, mandate[Mandates.id]), "merchant", mandate[Mandates.merchantId], debit[MandateDebits.id], mandate[Mandates.note],
            ),
        )
        changeDebit(debit[MandateDebits.id], MandateDebitStatus.EXECUTED, txnId = txn.id)
        // A daily mandate announces its second debit before the first is approved, so look at that one again.
        MandateDebits.selectAll().where { (MandateDebits.mandateId eq mandate[Mandates.id]) and (MandateDebits.status eq MandateDebitStatus.NOTIFIED) }
            .toList().forEach { next ->
                MandateDebits.update({ MandateDebits.id eq next[MandateDebits.id] }) { it[needsApproval] = needsApproval(mandate, next[amount]) }
            }
    }

    // Records

    private fun change(id: String, to: MandateStatus) {
        MandateMachine.check(row(id)[Mandates.status], to)
        Mandates.update({ Mandates.id eq id }) { it[status] = to }
        log(id)
    }

    private fun changeDebit(id: String, to: MandateDebitStatus, txnId: String? = null, reason: String? = null) {
        MandateDebitMachine.check(MandateDebits.selectAll().where { MandateDebits.id eq id }.single()[MandateDebits.status], to)
        MandateDebits.update({ MandateDebits.id eq id }) {
            it[status] = to
            it[MandateDebits.txnId] = txnId
            if (reason != null) it[MandateDebits.reason] = reason
        }
        logDebit(id)
    }

    private fun log(id: String, what: String? = null) {
        val mandate = view(id)
        val merchantId = row(id)[Mandates.merchantId]
        val type = "mandate.${what ?: mandate.status}"
        val data = AppJson.encodeToJsonElement(mandate.copy(debits = emptyList()))
        events.append(type, "mandate", id, data, userId = mandate.userId, merchantId = merchantId)
        webhooks.queue(merchantId, type, data)
    }

    private fun logDebit(id: String) {
        val debit = debit(id)
        val mandate = row(debit.mandateId)
        val data = AppJson.encodeToJsonElement(debit)
        events.append("mandate_debit.${debit.status}", "mandate", debit.mandateId, data, debit.txnId, mandate[Mandates.userId], mandate[Mandates.merchantId])
        webhooks.queue(mandate[Mandates.merchantId], "mandate_debit.${debit.status}", data)
    }

    private fun row(id: String): ResultRow = Mandates.selectAll().where { Mandates.id eq id }.firstOrNull() ?: notFound("mandate")
    private fun locked(id: String): ResultRow = Mandates.selectAll().where { Mandates.id eq id }.lockRows().firstOrNull() ?: notFound("mandate")
    private fun debitFor(id: String, due: Instant) =
        MandateDebits.selectAll().where { (MandateDebits.mandateId eq id) and (MandateDebits.dueAt eq due) }.firstOrNull()

    fun view(id: String): MandateView = store.tx { view(row(id)) }

    fun list(userId: String? = null, limit: Int = 50): List<MandateView> = store.tx {
        Mandates.selectAll().apply { if (userId != null) andWhere { Mandates.userId eq userId } }
            .orderBy(Mandates.createdAt to SortOrder.DESC, Mandates.id to SortOrder.DESC).limit(limit).map(::view)
    }

    fun debits(mandateId: String, limit: Int): List<MandateDebitView> = store.tx {
        MandateDebits.selectAll().where { MandateDebits.mandateId eq mandateId }.orderBy(MandateDebits.dueAt, SortOrder.DESC).limit(limit).map(::debitView)
    }

    fun debit(id: String): MandateDebitView = store.tx {
        debitView(MandateDebits.selectAll().where { MandateDebits.id eq id }.firstOrNull() ?: notFound("debit"))
    }

    private fun debitView(row: ResultRow) = MandateDebitView(
        row[MandateDebits.id], row[MandateDebits.mandateId], row[MandateDebits.status].wire, row[MandateDebits.amount], row[MandateDebits.needsApproval],
        row[MandateDebits.dueAt].toString(), row[MandateDebits.notifiedAt]?.toString(), row[MandateDebits.approveBy]?.toString(),
        row[MandateDebits.txnId], row[MandateDebits.reason],
    )

    private fun view(row: ResultRow) = MandateView(
        id = row[Mandates.id],
        status = row[Mandates.status].wire,
        userId = row[Mandates.userId],
        payerVpa = row[Mandates.payerVpa],
        merchantVpa = row[Mandates.merchantVpa],
        merchantName = payments.party(row[Mandates.merchantVpa]).name,
        maxAmountPaise = row[Mandates.maxAmount],
        nextAmountPaise = row[Mandates.nextAmount],
        approvalAbovePaise = freeLimit(row[Mandates.merchantVpa]),
        frequency = row[Mandates.frequency].wire,
        startDate = row[Mandates.startDate].toString(),
        endDate = row[Mandates.endDate].toString(),
        nextDueAt = row[Mandates.nextDue]?.toString(),
        note = row[Mandates.note],
        createdAt = row[Mandates.createdAt].toString(),
        endedAt = row[Mandates.endedAt]?.toString(),
        debits = debits(row[Mandates.id], 12),
    )

    companion object {
        const val SOURCE = "mandate"

        /** Debits happen at 09:00 IST. The sources give no single time, so this is the simulator's own choice. */
        val DEBIT_TIME: LocalTime = LocalTime.of(9, 0)

        private val RUNNING = listOf(MandateStatus.ACTIVE, MandateStatus.PAUSED)
        private val OPEN = listOf(MandateDebitStatus.NOTIFIED, MandateDebitStatus.APPROVED, MandateDebitStatus.AWAITING_APPROVAL)
        private const val PAUSED = "The mandate was paused."
        private const val NO_NOTICE = "The user was not told at least a day before (autopay.pre_debit_notice)."
    }
}
