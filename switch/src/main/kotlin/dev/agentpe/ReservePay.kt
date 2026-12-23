package dev.agentpe

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.encodeToJsonElement
import org.jetbrains.exposed.v1.core.ResultRow
import org.jetbrains.exposed.v1.core.SortOrder
import org.jetbrains.exposed.v1.core.and
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.core.inList
import org.jetbrains.exposed.v1.core.lessEq
import org.jetbrains.exposed.v1.core.sum
import org.jetbrains.exposed.v1.jdbc.andWhere
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.select
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update
import java.time.Duration
import java.time.Instant

@Serializable
data class BlockView(
    val id: String,
    val status: String,
    val userId: String,
    val payerVpa: String,
    val merchantVpa: String,
    val merchantName: String,
    val amountPaise: Long,
    val usedPaise: Long,
    val remainingPaise: Long,
    val validDays: Int,
    val requestedBy: String,
    val requesterName: String?,
    val note: String?,
    val createdAt: String,
    val approvedAt: String?,
    val expiresAt: String,
    val endedAt: String?,
)

/** UPI Reserve Pay: money blocked for one merchant, approved once, debited many times. */
class ReservePay(
    private val store: Db,
    private val clock: SimClock,
    private val rules: Rulebook,
    private val ledger: Ledger,
    private val events: EventLog,
    private val auth: Auth,
    private val webhooks: Webhooks,
    private val payments: Payments,
    private val agents: AgentRegistry,
) : DueWork {
    init {
        // Money from a reversed debit goes back into the block while the block is still active.
        payments.returnsToBlocked[SOURCE] = { row(it)[Blocks.status] == BlockStatus.ACTIVE }
        payments.onFinished[SOURCE] = { id, _ ->
            val row = locked(id)
            if (row[Blocks.status] == BlockStatus.ACTIVE && used(id, SETTLED) == row[Blocks.amount]) end(row, BlockStatus.EXHAUSTED)
        }
        payments.lockSource[SOURCE] = { locked(it) }
        ledger.extraChecks += ::blockedMoneyMatchesBlocks
    }

    /** The user blocks money for a merchant. This is the one time a PIN is needed. */
    fun create(userId: String, merchantVpa: String, amount: Long, validDays: Int, pin: String, note: String? = null): BlockView = store.tx {
        val id = insert(userId, merchantVpa, amount, validDays, "user", userId, note)
        activate(id, userId, pin)
    }

    /** An agent asks for a block. Nothing is blocked until the user approves it with their PIN. */
    fun request(agent: Principal.Agent, merchantVpa: String, amount: Long, validDays: Int, note: String?): BlockView = store.tx {
        val id = insert(agent.userId, merchantVpa, amount, validDays, "agent", agent.id, note)
        log(id)
        view(id)
    }

    /** A shop asks its customer for a block with that shop, as a checkout page would. */
    fun requestAsMerchant(merchantId: String, payerVpa: String, amount: Long, validDays: Int, note: String?): BlockView = store.tx {
        val payer = payments.party(payerVpa)
        if (payer.isMerchant) badRequest("Only a person can set money aside.")
        val id = insert(payer.id, payments.partyOf("merchant", merchantId).vpa, amount, validDays, "merchant", merchantId, note)
        log(id)
        view(id)
    }

    fun approve(userId: String, id: String, pin: String): BlockView = store.tx {
        requested(userId, id)
        activate(id, userId, pin)
    }

    fun decline(userId: String, id: String): BlockView = store.tx {
        requested(userId, id)
        change(id, BlockStatus.DECLINED)
        view(id)
    }

    private fun insert(userId: String, merchantVpa: String, amount: Long, validDays: Int, requestedBy: String, actorId: String, note: String?): String {
        if (amount <= 0 || validDays <= 0) badRequest("The amount and the number of days must be more than zero.")
        val merchant = payments.party(merchantVpa)
        if (!merchant.isMerchant) ruleViolation("reserve.block.p2m_only", "Money can be blocked only for a merchant, not a person.")
        val maxAmount = rules.paise("reserve.block.max_amount")
        if (amount > maxAmount) ruleViolation("reserve.block.max_amount", "${rupees(amount)} is over the ${rupees(maxAmount)} limit for one block.")
        val maxDays = rules.days("reserve.block.max_validity")
        if (validDays > maxDays) ruleViolation("reserve.block.max_validity", "A block can last at most $maxDays days, not $validDays.")
        val user = Users.selectAll().where { Users.id eq userId }.single()
        val id = Ids.new("blk")
        val now = clock.now()
        Blocks.insert {
            it[Blocks.id] = id
            it[status] = BlockStatus.REQUESTED
            it[Blocks.userId] = userId
            it[mobile] = user[Users.mobile]
            it[payerVpa] = payments.partyOf("user", userId).vpa
            it[merchantId] = merchant.id
            it[Blocks.merchantVpa] = merchant.vpa
            it[Blocks.amount] = amount
            it[Blocks.validDays] = validDays
            it[Blocks.requestedBy] = requestedBy
            it[Blocks.actorId] = actorId
            it[Blocks.note] = note
            it[createdAt] = now
            it[expiresAt] = now.plus(Duration.ofMinutes(clock.flags.approvalTtlMinutes))
        }
        return id
    }

    private fun activate(id: String, userId: String, pin: String): BlockView {
        // reserve.block.pin_at_creation
        auth.checkPin(userId, pin)
        val row = locked(id)
        expireDue(clock.now(), row[Blocks.userId])
        // checkPin holds the user's row, so two approvals for one user run one after the other.
        val active = Blocks.selectAll().where {
            (Blocks.mobile eq row[Blocks.mobile]) and (Blocks.merchantId eq row[Blocks.merchantId]) and (Blocks.status eq BlockStatus.ACTIVE)
        }.count()
        val allowed = rules.count("reserve.block.one_active_per_merchant")
        if (active >= allowed) ruleViolation("reserve.block.one_active_per_merchant", "There is already an active block for ${view(id).merchantName}. Revoke it or let it finish first.")

        val account = payments.partyOf("user", userId).accountId
        val available = ledger.lock(account).getValue(account).available
        if (available < row[Blocks.amount]) throw ApiException(422, Failure("insufficient_funds", "The account has ${rupees(available)} available."))
        ledger.post("block.create", listOf(Leg(account, -row[Blocks.amount]), Leg(account, row[Blocks.amount], Bucket.BLOCKED)), refId = id)
        val now = clock.now()
        Blocks.update({ Blocks.id eq id }) {
            it[approvedAt] = now
            it[expiresAt] = now.plus(Duration.ofDays(row[Blocks.validDays].toLong()))
        }
        change(id, BlockStatus.ACTIVE)
        return view(id)
    }

    /**
     * Takes money from a block. No PIN is asked for (reserve.debit.no_pin): the user approved the
     * whole block. A refused debit is recorded as a failed payment that names the rule.
     */
    fun debit(id: String, who: Principal, payeeVpa: String?, amount: Long, clientRef: String?, note: String?): TransactionView = store.tx {
        val row = locked(id)
        val (initiatedBy, actorId) = when (who) {
            is Principal.Merchant -> "merchant" to who.id
            is Principal.Agent -> if (who.userId == row[Blocks.userId]) "agent" to who.id else notFound("block")
            is Principal.User -> if (who.id == row[Blocks.userId]) "user" to who.id else notFound("block")
            Principal.Admin -> forbidden("The admin token cannot make payments.")
        }
        val payee = if (who is Principal.Merchant) payments.partyOf("merchant", who.id) else payments.party(payeeVpa ?: badRequest("Send payee_vpa."))
        expireDue(clock.now(), row[Blocks.userId])
        payments.execute(
            PaymentOrder("reserve_debit", payments.party(row[Blocks.payerVpa]), payee, amount, Source(SOURCE, id, fromBlocked = true), initiatedBy, actorId, clientRef, note),
        ) {
            val block = view(id)
            when {
                payee.id != row[Blocks.merchantId] -> ruleFailure("reserve.debit.merchant_scoped", "This block is only for ${block.merchantName} (${block.merchantVpa}).")
                block.status == "revoked" -> Failure("block_revoked", "The user revoked this block.", "reserve.block.user_revocable")
                block.status == "requested" -> Failure("block_requested", "The user has not approved this block yet.")
                block.status != "active" -> Failure("block_${block.status}", "This block is ${block.status} and cannot be debited.")
                amount > block.remainingPaise -> ruleFailure("reserve.debit.within_remaining", "Only ${rupees(block.remainingPaise)} is left in this block.")
                else -> null
            }
        }
    }

    /** Ends the block at once and gives back what is left. A debit already in progress still finishes. */
    fun revoke(userId: String, id: String): BlockView = store.tx {
        val row = locked(id)
        if (row[Blocks.userId] != userId) notFound("block")
        if (row[Blocks.status] != BlockStatus.ACTIVE) conflict("not_active", "This block is ${row[Blocks.status].wire}.")
        end(row, BlockStatus.REVOKED)
        view(id)
    }

    /** Makes a block expire now. Used by chaos mode. */
    fun expireNow(id: String) = store.tx {
        val row = locked(id)
        if (row[Blocks.status] == BlockStatus.ACTIVE) end(row, BlockStatus.EXPIRED)
    }

    private fun end(row: ResultRow, status: BlockStatus) {
        val id = row[Blocks.id]
        val left = row[Blocks.amount] - used(id, COUNTED)
        if (left > 0) {
            // reserve.block.release_unused
            val account = payments.party(row[Blocks.payerVpa]).accountId
            ledger.lock(account)
            ledger.post("block.release", listOf(Leg(account, -left, Bucket.BLOCKED), Leg(account, left)), refId = id)
        }
        Blocks.update({ Blocks.id eq id }) { it[endedAt] = clock.now() }
        change(id, status)
    }

    private fun requested(userId: String, id: String): ResultRow {
        val row = locked(id)
        if (row[Blocks.userId] != userId) notFound("block request")
        if (row[Blocks.status] != BlockStatus.REQUESTED || row[Blocks.expiresAt] <= clock.now()) conflict("not_pending", "This request is no longer waiting for approval.")
        return row
    }

    private fun change(id: String, to: BlockStatus) {
        BlockMachine.check(row(id)[Blocks.status], to)
        Blocks.update({ Blocks.id eq id }) { it[status] = to }
        log(id)
    }

    private fun log(id: String) {
        val block = view(id)
        val data = AppJson.encodeToJsonElement(block)
        val merchantId = row(id)[Blocks.merchantId]
        events.append("block.${block.status}", "block", id, data, userId = block.userId, merchantId = merchantId)
        if (block.status !in listOf("requested", "declined", "lapsed")) webhooks.queue(merchantId, "block.${block.status}", data)
    }

    private fun row(id: String): ResultRow = Blocks.selectAll().where { Blocks.id eq id }.firstOrNull() ?: notFound("block")
    private fun locked(id: String): ResultRow = Blocks.selectAll().where { Blocks.id eq id }.lockRows().firstOrNull() ?: notFound("block")

    private fun used(id: String, statuses: List<TxnStatus>): Long {
        val total = Transactions.amount.sum()
        return Transactions.select(total)
            .where { (Transactions.sourceType eq SOURCE) and (Transactions.sourceId eq id) and (Transactions.status inList statuses) }
            .single()[total] ?: 0
    }

    fun view(id: String): BlockView = store.tx { view(row(id)) }

    fun list(userId: String? = null, limit: Int = 50): List<BlockView> = store.tx {
        Blocks.selectAll().apply { if (userId != null) andWhere { Blocks.userId eq userId } }
            .orderBy(Blocks.createdAt to SortOrder.DESC, Blocks.id to SortOrder.DESC).limit(limit).map(::view)
    }

    private fun view(row: ResultRow): BlockView {
        val used = used(row[Blocks.id], COUNTED)
        return BlockView(
            id = row[Blocks.id],
            status = row[Blocks.status].wire,
            userId = row[Blocks.userId],
            payerVpa = row[Blocks.payerVpa],
            merchantVpa = row[Blocks.merchantVpa],
            merchantName = payments.party(row[Blocks.merchantVpa]).name,
            amountPaise = row[Blocks.amount],
            usedPaise = used,
            remainingPaise = if (row[Blocks.status] == BlockStatus.ACTIVE) row[Blocks.amount] - used else 0,
            validDays = row[Blocks.validDays],
            requestedBy = row[Blocks.requestedBy],
            requesterName = when (row[Blocks.requestedBy]) {
                "agent" -> agents.name(row[Blocks.actorId])
                "merchant" -> payments.party(row[Blocks.merchantVpa]).name
                else -> null
            },
            note = row[Blocks.note],
            createdAt = row[Blocks.createdAt].toString(),
            approvedAt = row[Blocks.approvedAt]?.toString(),
            expiresAt = row[Blocks.expiresAt].toString(),
            endedAt = row[Blocks.endedAt]?.toString(),
        )
    }

    private val open = listOf(BlockStatus.REQUESTED, BlockStatus.ACTIVE)

    override fun nextDue(): Instant? = store.tx {
        Blocks.select(Blocks.expiresAt).where { Blocks.status inList open }
            .orderBy(Blocks.expiresAt, SortOrder.ASC).limit(1).firstOrNull()?.get(Blocks.expiresAt)
    }

    override fun runDue(now: Instant) = store.tx { expireDue(now, null) }

    private fun expireDue(now: Instant, userId: String?) {
        Blocks.selectAll().where { (Blocks.status inList open) and (Blocks.expiresAt lessEq now) }
            .apply { if (userId != null) andWhere { Blocks.userId eq userId } }
            .orderBy(Blocks.id, SortOrder.ASC).lockRows().toList()
            .forEach { if (it[Blocks.status] == BlockStatus.ACTIVE) end(it, BlockStatus.EXPIRED) else change(it[Blocks.id], BlockStatus.LAPSED) }
    }

    private fun blockedMoneyMatchesBlocks(): List<String> = store.tx {
        rows(
            """
            select a.id, a.blocked, coalesce(b.held, 0)
            from accounts a left join (
              select v.account_id, sum(b.amount - coalesce(t.used, 0)) held
              from blocks b join vpas v on v.address = b.payer_vpa
              left join (
                select source_id, sum(amount) used from transactions
                where source_type = '$SOURCE' and status in ('pending', 'success', 'late_success') group by 1
              ) t on t.source_id = b.id
              where b.status = 'active' group by 1
            ) b on b.account_id = a.id
            where a.blocked <> coalesce(b.held, 0)
            """.trimIndent(),
        ) { "Account ${it.getString(1)} has ${it.getLong(2)} paise blocked but its active blocks hold ${it.getLong(3)}" }
    }

    companion object {
        const val SOURCE = "block"
    }
}
