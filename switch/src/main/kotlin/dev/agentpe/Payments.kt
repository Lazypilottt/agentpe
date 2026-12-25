package dev.agentpe

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.encodeToJsonElement
import org.jetbrains.exposed.v1.core.ResultRow
import org.jetbrains.exposed.v1.core.SortOrder
import org.jetbrains.exposed.v1.core.and
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.core.inList
import org.jetbrains.exposed.v1.core.lessEq
import org.jetbrains.exposed.v1.core.or
import org.jetbrains.exposed.v1.core.sum
import org.jetbrains.exposed.v1.jdbc.andWhere
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.select
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update
import java.time.Duration
import java.time.Instant

@Serializable
data class TransactionView(
    val id: String,
    val kind: String,
    val status: String,
    val amountPaise: Long,
    val currency: String,
    val payerVpa: String,
    val payeeVpa: String,
    val sourceType: String,
    val sourceId: String,
    val initiatedBy: String,
    val clientRef: String?,
    val note: String?,
    val originalTxnId: String?,
    val refundedPaise: Long,
    val failure: Failure?,
    val createdAt: String,
    val updatedAt: String,
    val liability: String? = null,
)

@Serializable
data class CollectView(
    val id: String,
    val status: String,
    val amountPaise: Long,
    val payerVpa: String,
    val payeeVpa: String,
    val clientRef: String?,
    val note: String?,
    val txnId: String?,
    val createdAt: String,
    val expiresAt: String,
)

/** Someone who can pay or be paid. */
data class Party(
    val vpa: String,
    val type: String,
    val id: String,
    val name: String,
    val accountId: String,
    val bankId: String,
    val category: String?,
) {
    val isMerchant get() = type == "merchant"
}

/** Where a payment's money and authority come from. */
data class Source(val type: String, val id: String, val fromBlocked: Boolean = false)

data class PaymentOrder(
    val kind: String,
    val payer: Party,
    val payee: Party,
    val amount: Long,
    val source: Source,
    val initiatedBy: String,
    val actorId: String,
    val clientRef: String? = null,
    val note: String? = null,
    val originalTxnId: String? = null,
)

/** Steps into each payment, in its database transaction. */
fun interface PaymentFaults {
    fun begin(txnId: String, order: PaymentOrder): PaymentStep
}

interface PaymentStep {
    /** The payer has been debited. True leaves the payment pending. */
    fun accepted(): Boolean

    /** The payment has settled or been left pending. */
    fun finished()

    object None : PaymentStep {
        override fun accepted() = false
        override fun finished() = Unit
    }
}

/** Rules on top of the usual ones, and who bears a loss. The experimental agent registry uses it. */
interface PaymentOverlay {
    /** Runs in the payment's database transaction, after the accounts are locked. */
    fun check(txnId: String, order: PaymentOrder): Failure?
    val liability: String?

    object None : PaymentOverlay {
        override fun check(txnId: String, order: PaymentOrder) = null
        override val liability = null
    }
}

class Payments(
    private val store: Db,
    private val clock: SimClock,
    private val rules: Rulebook,
    private val ledger: Ledger,
    private val events: EventLog,
    private val auth: Auth,
    private val webhooks: Webhooks,
) : DueWork {

    // Looking people up

    fun party(vpa: String): Party = findParty(vpa) ?: notFound("payment address: $vpa")

    fun findParty(vpa: String): Party? = store.tx {
        val address = Vpas.selectAll().where { Vpas.address eq vpa }.firstOrNull() ?: return@tx null
        val account = Accounts.selectAll().where { Accounts.id eq address[Vpas.accountId] }.single()
        val holderId = address[Vpas.holderId]
        val (name, category) = if (address[Vpas.holderType] == "merchant") {
            Merchants.selectAll().where { Merchants.id eq holderId }.single().let { it[Merchants.name] to it[Merchants.category] }
        } else {
            Users.selectAll().where { Users.id eq holderId }.single()[Users.name] to null
        }
        Party(vpa, address[Vpas.holderType], holderId, name, account[Accounts.id], account[Accounts.bankId]!!, category)
    }

    fun partyOf(type: String, id: String): Party = store.tx {
        val vpa = Vpas.selectAll().where { (Vpas.holderType eq type) and (Vpas.holderId eq id) }
            .orderBy(Vpas.address, SortOrder.ASC).firstOrNull()?.get(Vpas.address) ?: notFound(type)
        party(vpa)
    }

    // The engine every kind of payment goes through

    /**
     * Records a payment, runs [check], and moves the money through suspense. A refused payment is
     * still recorded, with the reason, so it shows up in the feed and in test reports.
     * Callers lock the row that carries the authority (block, delegation) before calling.
     */
    fun execute(order: PaymentOrder, check: () -> Failure? = { null }): TransactionView = store.tx {
        if (order.amount <= 0) badRequest("The amount must be more than zero.")
        if (order.payer.accountId == order.payee.accountId) badRequest("The payer and payee are the same account.")
        val balance = ledger.lock(order.payer.accountId, order.payee.accountId).getValue(order.payer.accountId)
        val id = Ids.new("txn")
        val now = clock.now()
        Transactions.insert {
            it[Transactions.id] = id
            it[kind] = order.kind
            it[status] = TxnStatus.CREATED
            it[payerVpa] = order.payer.vpa
            it[payeeVpa] = order.payee.vpa
            it[payerAccount] = order.payer.accountId
            it[payeeAccount] = order.payee.accountId
            it[amount] = order.amount
            it[sourceType] = order.source.type
            it[sourceId] = order.source.id
            it[fromBlocked] = order.source.fromBlocked
            it[initiatedBy] = order.initiatedBy
            it[actorId] = order.actorId
            it[clientRef] = order.clientRef
            it[note] = order.note
            it[originalTxnId] = order.originalTxnId
            it[createdAt] = now
            it[updatedAt] = now
        }
        logChange(id, TxnStatus.CREATED)

        val step = faults.begin(id, order)
        val funds = if (order.source.fromBlocked) balance.blocked else balance.available
        val failure = overlay.check(id, order) ?: check()
            ?: Failure("bank_unavailable", "The payer's bank is not responding.").takeUnless { bankUp(order.payer.bankId) }
            ?: Failure("insufficient_funds", "The account has ${rupees(funds)} available.").takeIf { funds < order.amount }
        if (failure != null) {
            change(id, TxnStatus.FAILED, failure)
            return@tx view(id)
        }

        ledger.post("${order.kind}.debit", debitLegs(order.payer.accountId, order.amount, order.source.fromBlocked), txnId = id)
        change(id, TxnStatus.PENDING)
        when {
            !bankUp(order.payee.bankId) -> reverse(id, Failure("bank_unavailable", "The payee's bank is not responding. The money is back in the payer's account."))
            step.accepted() || clock.flags.holdSettlement -> Unit
            else -> settle(id)
        }
        step.finished()
        view(id)
    }

    /** What can go wrong with a payment. Chaos mode replaces it. */
    var faults = PaymentFaults { _, _ -> PaymentStep.None }

    var overlay: PaymentOverlay = PaymentOverlay.None

    private fun debitLegs(payer: String, amount: Long, fromBlocked: Boolean) = listOf(
        Leg(payer, -amount, if (fromBlocked) Bucket.BLOCKED else Bucket.AVAILABLE),
        Leg(Ledger.SUSPENSE, amount),
    )

    fun settle(txnId: String, late: Boolean = false) = store.tx {
        val row = locked(txnId)
        ledger.lock(row[Transactions.payeeAccount])
        ledger.post(
            "${row[Transactions.kind]}.credit",
            listOf(Leg(Ledger.SUSPENSE, -row[Transactions.amount]), Leg(row[Transactions.payeeAccount], row[Transactions.amount])),
            txnId = txnId,
        )
        change(txnId, if (late) TxnStatus.LATE_SUCCESS else TxnStatus.SUCCESS)
        finished(row)
    }

    /** For each source type, whether money from a reversed payment goes back to the blocked bucket. */
    val returnsToBlocked = mutableMapOf<String, (sourceId: String) -> Boolean>()

    /** For each source type, what to do once a payment has settled or been reversed. */
    val onFinished = mutableMapOf<String, (sourceId: String, txnId: String) -> Unit>()

    /** For each source type, how to lock the source, which every payment does before it locks accounts. */
    val lockSource = mutableMapOf<String, (sourceId: String) -> Unit>()

    private fun finished(row: ResultRow) = onFinished[row[Transactions.sourceType]]?.invoke(row[Transactions.sourceId], row[Transactions.id])

    fun reverse(txnId: String, reason: Failure) = store.tx {
        val row = locked(txnId)
        ledger.lock(row[Transactions.payerAccount])
        val toBlocked = returnsToBlocked[row[Transactions.sourceType]]?.invoke(row[Transactions.sourceId]) ?: false
        ledger.post(
            "${row[Transactions.kind]}.reversal",
            debitLegs(row[Transactions.payerAccount], row[Transactions.amount], toBlocked).map { it.copy(amount = -it.amount) },
            txnId = txnId,
        )
        change(txnId, TxnStatus.REVERSED, reason)
        finished(row)
    }

    /** Finishes a payment that was left pending. */
    fun finish(txnId: String, outcome: String): TransactionView = store.tx {
        val source = view(txnId)
        lockSource[source.sourceType]?.invoke(source.sourceId)
        if (locked(txnId)[Transactions.status] != TxnStatus.PENDING) conflict("not_pending", "This payment is not pending.")
        when (outcome) {
            "success" -> settle(txnId, late = true)
            "reverse" -> reverse(txnId, Failure("declined_late", "The payee's bank declined the credit. The money is back in the payer's account."))
            else -> badRequest("outcome must be success or reverse.")
        }
        view(txnId)
    }

    private fun locked(txnId: String): ResultRow =
        Transactions.selectAll().where { Transactions.id eq txnId }.lockRows().firstOrNull() ?: notFound("transaction")

    private fun change(txnId: String, to: TxnStatus, failure: Failure? = null) {
        val from = Transactions.select(Transactions.status).where { Transactions.id eq txnId }.single()[Transactions.status]
        TxnMachine.check(from, to)
        Transactions.update({ Transactions.id eq txnId }) {
            it[status] = to
            it[failureCode] = failure?.code
            it[failureRule] = failure?.ruleViolation
            it[failureMessage] = failure?.message
            it[updatedAt] = clock.now()
        }
        logChange(txnId, to)
    }

    private fun logChange(txnId: String, to: TxnStatus) {
        val txn = view(txnId)
        val payer = party(txn.payerVpa)
        val payee = party(txn.payeeVpa)
        val merchant = listOf(payee, payer).firstOrNull { it.isMerchant }
        val user = listOf(payer, payee).firstOrNull { !it.isMerchant }
        val data = AppJson.encodeToJsonElement(txn)
        events.append("transaction.${to.wire}", "transaction", txnId, data, txnId, user?.id, merchant?.id)
        if (to != TxnStatus.CREATED && merchant != null) webhooks.queue(merchant.id, "transaction.${to.wire}", data)
    }

    private fun bankUp(bankId: String) = Banks.selectAll().where { Banks.id eq bankId }.single()[Banks.up]

    /** The cap that applies to ordinary payments, collects and partial delegation. */
    fun ordinaryCap(amount: Long): Failure? {
        val cap = rules.paise("upi.per_txn_cap")
        return ruleFailure("upi.per_txn_cap", "${rupees(amount)} is over the ${rupees(cap)} limit for one payment.").takeIf { amount > cap }
    }

    // Pay

    fun pay(userId: String, payeeVpa: String, amount: Long, pin: String, clientRef: String?, note: String?): TransactionView = store.tx {
        val payee = party(payeeVpa)
        auth.checkPin(userId, pin)
        val payer = partyOf("user", userId)
        execute(PaymentOrder("pay", payer, payee, amount, Source("account", payer.accountId), "user", userId, clientRef, note)) { ordinaryCap(amount) }
    }

    // Collect

    fun requestCollect(payeeType: String, payeeId: String, payerVpa: String, amount: Long, clientRef: String?, note: String?, expiresInMinutes: Long): CollectView = store.tx {
        if (amount <= 0) badRequest("The amount must be more than zero.")
        if (expiresInMinutes !in 1..45 * 24 * 60) badRequest("expires_in_minutes must be between 1 and 64800.")
        ordinaryCap(amount)?.let { throw ApiException(422, it) }
        val payer = party(payerVpa)
        val payee = partyOf(payeeType, payeeId)
        if (payer.isMerchant) badRequest("Only people can be asked to pay.")
        if (payer.accountId == payee.accountId) badRequest("The payer and payee are the same account.")
        if (!payee.isMerchant && rules.flag("upi.collect.p2m_only")) {
            ruleViolation("upi.collect.p2m_only", "Only merchants can send collect requests. Ask the person to pay you instead.")
        }
        val id = Ids.new("col")
        val now = clock.now()
        Collects.insert {
            it[Collects.id] = id
            it[status] = CollectStatus.PENDING
            it[Collects.payerVpa] = payer.vpa
            it[payeeVpa] = payee.vpa
            it[Collects.amount] = amount
            it[Collects.clientRef] = clientRef
            it[Collects.note] = note
            it[createdAt] = now
            it[expiresAt] = now.plus(Duration.ofMinutes(expiresInMinutes))
        }
        logCollect(id)
        collect(id)
    }

    fun approveCollect(userId: String, id: String, pin: String): TransactionView = store.tx {
        val row = openCollect(userId, id)
        auth.checkPin(userId, pin)
        val payer = party(row[Collects.payerVpa])
        val txn = execute(
            PaymentOrder("collect", payer, party(row[Collects.payeeVpa]), row[Collects.amount], Source("account", payer.accountId), "user", userId, row[Collects.clientRef], row[Collects.note]),
        ) { ordinaryCap(row[Collects.amount]) }
        changeCollect(id, CollectStatus.APPROVED, txn.id)
        txn
    }

    fun declineCollect(userId: String, id: String): CollectView = store.tx {
        openCollect(userId, id)
        changeCollect(id, CollectStatus.DECLINED)
        collect(id)
    }

    private fun openCollect(userId: String, id: String): ResultRow {
        val row = Collects.selectAll().where { Collects.id eq id }.lockRows().firstOrNull() ?: notFound("collect request")
        if (party(row[Collects.payerVpa]).id != userId) notFound("collect request")
        if (row[Collects.status] != CollectStatus.PENDING || row[Collects.expiresAt] <= clock.now()) {
            conflict("not_pending", "This request is no longer waiting for approval.")
        }
        return row
    }

    private fun changeCollect(id: String, to: CollectStatus, txnId: String? = null) {
        CollectMachine.check(Collects.selectAll().where { Collects.id eq id }.single()[Collects.status], to)
        Collects.update({ Collects.id eq id }) {
            it[status] = to
            it[Collects.txnId] = txnId
        }
        logCollect(id)
    }

    private fun logCollect(id: String) {
        val collect = collect(id)
        val payee = party(collect.payeeVpa)
        val data = AppJson.encodeToJsonElement(collect)
        val merchantId = payee.id.takeIf { payee.isMerchant }
        events.append("collect.${collect.status}", "collect", id, data, collect.txnId, party(collect.payerVpa).id, merchantId)
        if (merchantId != null) webhooks.queue(merchantId, "collect.${collect.status}", data)
    }

    // Refund

    /** Returns some or all of a payment a merchant received. */
    fun refund(merchantId: String, originalId: String, amount: Long?, note: String?): TransactionView = store.tx {
        val original = locked(originalId)
        val merchant = party(original[Transactions.payeeVpa])
        if (!merchant.isMerchant || merchant.id != merchantId || original[Transactions.kind] == "refund") notFound("payment to refund")
        val refundAmount = amount ?: (original[Transactions.amount] - refunded(originalId))
        checkRefundable(view(original), refundAmount)
        execute(
            PaymentOrder("refund", merchant, party(original[Transactions.payerVpa]), refundAmount, Source("account", merchant.accountId), "merchant", merchantId, original[Transactions.clientRef], note, originalId),
        )
    }

    fun checkRefundable(original: TransactionView, amount: Long) {
        if (original.kind == "refund" || SETTLED.none { it.wire == original.status }) conflict("not_refundable", "Only a successful payment can be refunded.")
        val left = original.amountPaise - original.refundedPaise
        if (amount <= 0 || amount > left) conflict("refund_too_large", "At most ${rupees(left)} of this payment can still be refunded.")
    }

    private fun refunded(txnId: String): Long {
        val total = Transactions.amount.sum()
        return Transactions.select(total)
            .where { (Transactions.originalTxnId eq txnId) and (Transactions.status inList COUNTED) }.single()[total] ?: 0
    }

    // Reading

    fun view(txnId: String): TransactionView = store.tx {
        view(Transactions.selectAll().where { Transactions.id eq txnId }.firstOrNull() ?: notFound("transaction"))
    }

    fun list(limit: Int, clientRef: String? = null, userId: String? = null, sourceId: String? = null): List<TransactionView> = store.tx {
        val query = Transactions.selectAll()
        if (sourceId != null) query.andWhere { Transactions.sourceId eq sourceId }
        if (clientRef != null) query.andWhere { Transactions.clientRef eq clientRef }
        if (userId != null) {
            val account = partyOf("user", userId).accountId
            query.andWhere { (Transactions.payerAccount eq account) or (Transactions.payeeAccount eq account) }
        }
        query.orderBy(Transactions.createdAt to SortOrder.DESC, Transactions.id to SortOrder.DESC).limit(limit).map(::view)
    }

    fun collect(id: String): CollectView = store.tx {
        collectView(Collects.selectAll().where { Collects.id eq id }.firstOrNull() ?: notFound("collect request"))
    }

    fun collectsFor(userId: String): List<CollectView> = store.tx {
        Collects.selectAll().where { Collects.payerVpa eq partyOf("user", userId).vpa }
            .orderBy(Collects.createdAt, SortOrder.DESC).limit(50).map(::collectView)
    }

    private fun view(row: ResultRow) = TransactionView(
        id = row[Transactions.id],
        kind = row[Transactions.kind],
        status = row[Transactions.status].wire,
        amountPaise = row[Transactions.amount],
        currency = "INR",
        payerVpa = row[Transactions.payerVpa],
        payeeVpa = row[Transactions.payeeVpa],
        sourceType = row[Transactions.sourceType],
        sourceId = row[Transactions.sourceId],
        initiatedBy = row[Transactions.initiatedBy],
        clientRef = row[Transactions.clientRef],
        note = row[Transactions.note],
        originalTxnId = row[Transactions.originalTxnId],
        refundedPaise = if (row[Transactions.status] in SETTLED && row[Transactions.kind] != "refund") refunded(row[Transactions.id]) else 0,
        failure = row[Transactions.failureCode]?.let { Failure(it, row[Transactions.failureMessage].orEmpty(), row[Transactions.failureRule]) },
        createdAt = row[Transactions.createdAt].toString(),
        updatedAt = row[Transactions.updatedAt].toString(),
        liability = overlay.liability,
    )

    private fun collectView(row: ResultRow) = CollectView(
        row[Collects.id], row[Collects.status].wire, row[Collects.amount], row[Collects.payerVpa], row[Collects.payeeVpa],
        row[Collects.clientRef], row[Collects.note], row[Collects.txnId], row[Collects.createdAt].toString(), row[Collects.expiresAt].toString(),
    )

    // Expiring collect requests

    override fun nextDue(): Instant? = store.tx {
        Collects.select(Collects.expiresAt).where { Collects.status eq CollectStatus.PENDING }
            .orderBy(Collects.expiresAt, SortOrder.ASC).limit(1).firstOrNull()?.get(Collects.expiresAt)
    }

    override fun runDue(now: Instant) = store.tx {
        Collects.selectAll().where { (Collects.status eq CollectStatus.PENDING) and (Collects.expiresAt lessEq now) }
            .lockRows().map { it[Collects.id] }.forEach { changeCollect(it, CollectStatus.EXPIRED) }
    }
}

fun json(build: JsonObjectBuilder.() -> Unit): JsonObject = buildJsonObject(build)
