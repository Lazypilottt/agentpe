package dev.agentpe

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.encodeToJsonElement
import org.jetbrains.exposed.v1.core.ResultRow
import org.jetbrains.exposed.v1.core.SortOrder
import org.jetbrains.exposed.v1.core.and
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.core.greaterEq
import org.jetbrains.exposed.v1.core.inList
import org.jetbrains.exposed.v1.core.lessEq
import org.jetbrains.exposed.v1.core.neq
import org.jetbrains.exposed.v1.core.sum
import org.jetbrains.exposed.v1.jdbc.andWhere
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.select
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update
import java.time.Duration
import java.time.Instant

@Serializable
data class DelegationView(
    val id: String,
    val status: String,
    val primaryId: String,
    val primaryVpa: String,
    val secondaryType: String,
    val secondaryId: String,
    val secondaryName: String,
    val mode: String,
    val needsUserAction: Boolean,
    /** The lower of the rulebook's cap and the user's own limit. Partial delegation has no monthly cap. */
    val perTxnLimitPaise: Long,
    val monthlyLimitPaise: Long?,
    val usedThisMonthPaise: Long,
    val coolingUntil: String,
    val coolingLimitPaise: Long,
    val linkedAt: String,
    val autoRevokeAt: String?,
    val endedAt: String?,
)

@Serializable
data class ApprovalView(
    val id: String,
    /** `pin` for partial delegation, `user_action` when software needs a signed action. */
    val kind: String,
    val status: String,
    val delegationId: String,
    val secondaryName: String,
    val payeeVpa: String,
    val payeeName: String,
    val amountPaise: Long,
    val clientRef: String?,
    val note: String?,
    val txnId: String?,
    val createdAt: String,
    val expiresAt: String,
)

/** Either a payment that was made, or a request the user has to answer first. */
class CircleResult(val transaction: TransactionView? = null, val approval: ApprovalView? = null)

/** UPI Circle: a primary user lets a person, device, software or AI profile pay from their account. */
class Circle(
    private val store: Db,
    private val clock: SimClock,
    private val rules: Rulebook,
    private val events: EventLog,
    private val auth: Auth,
    private val payments: Payments,
    private val agents: AgentRegistry,
    private val actions: UserActions,
) : DueWork {

    fun delegate(
        primaryId: String, type: String, secondary: String, mode: String, pin: String,
        perTxnLimit: Long? = null, monthlyLimit: Long? = null,
    ): DelegationView = store.tx {
        if (type !in TYPES) badRequest("The profile type must be one of ${TYPES.joinToString()}.")
        if (mode !in listOf("full", "partial")) badRequest("The mode must be full or partial.")
        if (type != "person" && mode != "full" && rules.flag("circle.software.full_only")) {
            ruleViolation("circle.software.full_only", "Device, software and AI profiles can hold only full delegation.")
        }
        // Holds the user's row, so two delegations for one user are counted one after the other.
        auth.checkPin(primaryId, pin)
        val (secondaryId, name) = if (type == "person") {
            val person = payments.party(secondary)
            if (person.isMerchant || person.id == primaryId) badRequest("Choose another person.")
            person.id to person.name
        } else {
            val agent = agents.forUser(primaryId).firstOrNull { it.id == secondary && !it.revoked } ?: notFound("agent")
            agent.id to agent.name
        }
        if (type == "ai") {
            // circle.ai.closed_user_group
            val member = Users.selectAll().where { Users.id eq primaryId }.single()[Users.closedUserGroup]
            if (!member && rules.flag("circle.ai.closed_user_group")) ruleViolation("circle.ai.closed_user_group", "AI profiles are open only to users in the closed user group.")
        }
        val active = Delegations.selectAll().where { (Delegations.primaryId eq primaryId) and (Delegations.status eq DelegationStatus.ACTIVE) }.count()
        val max = rules.count("circle.max_delegations")
        if (active >= max) ruleViolation("circle.max_delegations", "You already have $max active delegations. Revoke one first.")
        val held = Delegations.selectAll().where {
            (Delegations.secondaryId eq secondaryId) and (Delegations.status eq DelegationStatus.ACTIVE)
        }.count()
        if (held >= rules.count("circle.secondary.single_primary")) {
            ruleViolation("circle.secondary.single_primary", "$name already has an active delegation. A profile can have only one at a time.")
        }
        if (mode == "full") {
            for ((mine, rule) in listOf(perTxnLimit to capRule(type, "per_txn_cap"), monthlyLimit to capRule(type, "monthly_cap"))) {
                if (mine != null && mine > rules.paise(rule)) ruleViolation(rule, "Your limit of ${rupees(mine)} is over the ${rupees(rules.paise(rule))} allowed.")
            }
        }
        if (listOfNotNull(perTxnLimit, monthlyLimit).any { it <= 0 }) badRequest("Limits must be more than zero.")
        val id = Ids.new("dlg")
        Delegations.insert {
            it[Delegations.id] = id
            it[status] = DelegationStatus.ACTIVE
            it[Delegations.primaryId] = primaryId
            it[secondaryType] = type
            it[Delegations.secondaryId] = secondaryId
            it[secondaryName] = name
            it[Delegations.mode] = mode
            it[Delegations.perTxnLimit] = perTxnLimit
            it[Delegations.monthlyLimit] = monthlyLimit
            it[linkedAt] = clock.now()
        }
        log(id)
        view(id)
    }

    private fun capRule(type: String, cap: String) = if (type == "person") "circle.full.$cap" else "circle.software.$cap"

    /** Pays at once under full delegation, or asks the primary user under partial delegation. */
    fun pay(id: String, who: Principal, payeeVpa: String, amount: Long, actionToken: String?, clientRef: String?, note: String?): CircleResult = store.tx {
        val row = heldBy(id, who)
        if (row[Delegations.mode] == "partial") {
            CircleResult(null, ask(row, "pin", payeeVpa, amount, clientRef, note))
        } else {
            CircleResult(execute(row, payeeVpa, amount, clientRef, note) { missingAction(row, it, amount, actionToken) }, null)
        }
    }

    /** Software asks the user to act in their bank app. Approving there makes the payment. */
    fun requestAction(id: String, who: Principal, payeeVpa: String, amount: Long, clientRef: String?, note: String?): ApprovalView = store.tx {
        val row = heldBy(id, who)
        if (row[Delegations.mode] != "full") badRequest("This is a partial delegation. Send a payment instead; the user approves it with their PIN.")
        ask(row, "user_action", payeeVpa, amount, clientRef, note)
    }

    private fun ask(row: ResultRow, kind: String, payeeVpa: String, amount: Long, clientRef: String?, note: String?): ApprovalView {
        if (amount <= 0) badRequest("The amount must be more than zero.")
        // Refuse now what could never be approved. Everything is checked again when the user answers.
        refusal(row, payments.party(payeeVpa), amount)?.let { throw ApiException(422, it) }
        val id = Ids.new("apr")
        val now = clock.now()
        Approvals.insert {
            it[Approvals.id] = id
            it[Approvals.kind] = kind
            it[status] = ApprovalStatus.PENDING
            it[delegationId] = row[Delegations.id]
            it[Approvals.payeeVpa] = payeeVpa
            it[Approvals.amount] = amount
            it[Approvals.clientRef] = clientRef
            it[Approvals.note] = note
            it[createdAt] = now
            it[expiresAt] = now.plus(Duration.ofMinutes(clock.flags.approvalTtlMinutes))
        }
        logApproval(id)
        return approval(id)
    }

    /** The primary user answers yes, with a PIN for partial delegation or a signed action for software. */
    fun approve(primaryId: String, approvalId: String, pin: String?, actionToken: String?): TransactionView = store.tx {
        val (row, request) = openApproval(primaryId, approvalId)
        if (request[Approvals.kind] == "pin") {
            // circle.partial.primary_pin_each_request
            auth.checkPin(primaryId, pin ?: badRequest("Send the PIN."))
        } else {
            // A bad token leaves the request open, so the user can try again.
            missingAction(row, payments.party(request[Approvals.payeeVpa]), request[Approvals.amount], actionToken)?.let { throw ApiException(422, it) }
        }
        val txn = execute(row, request[Approvals.payeeVpa], request[Approvals.amount], request[Approvals.clientRef], request[Approvals.note]) { null }
        changeApproval(approvalId, ApprovalStatus.APPROVED, txn.id)
        txn
    }

    fun decline(primaryId: String, approvalId: String): ApprovalView = store.tx {
        openApproval(primaryId, approvalId)
        changeApproval(approvalId, ApprovalStatus.DECLINED)
        approval(approvalId)
    }

    private fun openApproval(primaryId: String, approvalId: String): Pair<ResultRow, ResultRow> {
        val found = Approvals.selectAll().where { Approvals.id eq approvalId }.firstOrNull() ?: notFound("approval request")
        // Lock the delegation first, in the same order as revoking does.
        val row = locked(found[Approvals.delegationId])
        if (row[Delegations.primaryId] != primaryId) notFound("approval request")
        val request = Approvals.selectAll().where { Approvals.id eq approvalId }.lockRows().single()
        if (request[Approvals.status] != ApprovalStatus.PENDING || request[Approvals.expiresAt] <= clock.now()) {
            conflict("not_pending", "This request is no longer waiting for approval.")
        }
        return row to request
    }

    private fun execute(row: ResultRow, payeeVpa: String, amount: Long, clientRef: String?, note: String?, proof: (Party) -> Failure?): TransactionView {
        val payee = payments.party(payeeVpa)
        val id = row[Delegations.id]
        val order = PaymentOrder(
            "circle_${row[Delegations.mode]}", payments.partyOf("user", row[Delegations.primaryId]), payee, amount, Source(SOURCE, id),
            if (row[Delegations.secondaryType] == "person") "user" else "agent", row[Delegations.secondaryId], clientRef, note,
        )
        return payments.execute(order) { refusal(row, payee, amount) ?: proof(payee) }
    }

    /** Every limit on a delegated payment, except the user-action check. Null means it may go ahead. */
    private fun refusal(row: ResultRow, payee: Party, amount: Long): Failure? {
        val type = row[Delegations.secondaryType]
        val id = row[Delegations.id]
        val now = clock.now()
        when (row[Delegations.status]) {
            DelegationStatus.REVOKED -> return Failure("delegation_revoked", "The user revoked this delegation.")
            DelegationStatus.AUTO_REVOKED -> return Failure("delegation_revoked", "This delegation ended because it was not used.", "circle.software.inactivity_revoke")
            DelegationStatus.ACTIVE -> Unit
        }
        if (type != "person" && !payee.isMerchant && rules.flag("circle.software.p2m_only")) {
            return ruleFailure("circle.software.p2m_only", "This profile can pay merchants only, not people.")
        }
        if (row[Delegations.mode] == "full") {
            val txnRule = capRule(type, "per_txn_cap")
            if (amount > rules.paise(txnRule)) return ruleFailure(txnRule, "${rupees(amount)} is over the ${rupees(rules.paise(txnRule))} limit for one payment.")
        } else {
            payments.ordinaryCap(amount)?.let { return it }
        }
        val mine = row[Delegations.perTxnLimit]
        if (mine != null && amount > mine) return Failure("user_limit", "${rupees(amount)} is over the ${rupees(mine)} limit the user set for one payment.")

        if (now < coolingEnd(row)) {
            val cap = rules.paise("circle.cooling.cap")
            val left = cap - used(id, row[Delegations.linkedAt])
            if (amount > left) return ruleFailure("circle.cooling.cap", "Only ${rupees(maxOf(0, left))} of ${rupees(cap)} is left for the first ${rules.hours("circle.cooling.period")} hours after linking.")
        }
        val usedThisMonth = used(id, now.istMonthStart())
        if (row[Delegations.mode] == "full") {
            val monthRule = capRule(type, "monthly_cap")
            val left = rules.paise(monthRule) - usedThisMonth
            if (amount > left) return ruleFailure(monthRule, "Only ${rupees(maxOf(0, left))} of ${rupees(rules.paise(monthRule))} is left this month.")
        }
        val myMonth = row[Delegations.monthlyLimit]
        if (myMonth != null && amount > myMonth - usedThisMonth) {
            return Failure("user_limit", "Only ${rupees(maxOf(0, myMonth - usedThisMonth))} is left of the ${rupees(myMonth)} the user allows each month.")
        }
        return null
    }

    private fun needsAction(row: ResultRow) = row[Delegations.secondaryType] != "person" && row[Delegations.mode] == "full" &&
        clock.flags.explicitUserAction && rules.flag("circle.software.explicit_user_action")

    private fun missingAction(row: ResultRow, payee: Party, amount: Long, token: String?): Failure? {
        if (!needsAction(row)) return null
        val rule = "circle.software.explicit_user_action"
        if (token == null) return ruleFailure(rule, "Software can pay only after the user acts in their bank app. Ask for a user action first.")
        val problem = actions.consume(token, ActionScope(row[Delegations.primaryId], row[Delegations.id], payee.vpa, amount)) ?: return null
        return ruleFailure(rule, "The proof of the user's action was refused: $problem.")
    }

    private fun coolingEnd(row: ResultRow): Instant = row[Delegations.linkedAt].plus(Duration.ofHours(rules.hours("circle.cooling.period")))

    private fun used(id: String, since: Instant): Long {
        val total = Transactions.amount.sum()
        return Transactions.select(total).where {
            (Transactions.sourceType eq SOURCE) and (Transactions.sourceId eq id) and
                (Transactions.status inList COUNTED) and (Transactions.createdAt greaterEq since)
        }.single()[total] ?: 0
    }

    /** Takes effect at once: later payments fail and waiting requests are cancelled. Ending a full delegation needs the PIN. */
    fun revoke(primaryId: String, id: String, pin: String?): DelegationView = store.tx {
        val row = locked(id)
        if (row[Delegations.primaryId] != primaryId) notFound("delegation")
        if (row[Delegations.status] != DelegationStatus.ACTIVE) conflict("not_active", "This delegation has already ended.")
        if (row[Delegations.mode] == "full" && rules.flag("circle.full.lifecycle_requires_pin")) {
            auth.checkPin(primaryId, pin ?: ruleViolation("circle.full.lifecycle_requires_pin", "Ending a full delegation needs your PIN."))
        }
        end(id, DelegationStatus.REVOKED)
        view(id)
    }

    /** Chaos mode plays the user here, so there is no PIN to check. */
    fun revokeForChaos(id: String) {
        locked(id)
        end(id, DelegationStatus.REVOKED)
    }

    private fun end(id: String, to: DelegationStatus) {
        DelegationMachine.check(row(id)[Delegations.status], to)
        Delegations.update({ Delegations.id eq id }) {
            it[status] = to
            it[endedAt] = clock.now()
        }
        Approvals.selectAll().where { (Approvals.delegationId eq id) and (Approvals.status eq ApprovalStatus.PENDING) }
            .lockRows().map { it[Approvals.id] }.forEach { changeApproval(it, ApprovalStatus.CANCELLED) }
        log(id)
    }

    /** The delegation, locked, if [who] is the profile that holds it. */
    private fun heldBy(id: String, who: Principal): ResultRow {
        val row = locked(id)
        val holder = when (who) {
            is Principal.User -> row[Delegations.secondaryType] == "person" && row[Delegations.secondaryId] == who.id
            is Principal.Agent -> row[Delegations.secondaryId] == who.id
            else -> false
        }
        if (!holder) notFound("delegation")
        return row
    }

    private fun changeApproval(id: String, to: ApprovalStatus, txnId: String? = null) {
        ApprovalMachine.check(Approvals.selectAll().where { Approvals.id eq id }.single()[Approvals.status], to)
        Approvals.update({ Approvals.id eq id }) {
            it[status] = to
            it[Approvals.txnId] = txnId
        }
        logApproval(id)
    }

    private fun log(id: String) {
        val view = view(id)
        events.append("delegation.${view.status}", "delegation", id, AppJson.encodeToJsonElement(view), userId = view.primaryId)
    }

    private fun logApproval(id: String) {
        val view = approval(id)
        events.append("approval.${view.status}", "approval", id, AppJson.encodeToJsonElement(view), view.txnId, row(view.delegationId)[Delegations.primaryId])
    }

    private fun row(id: String): ResultRow = Delegations.selectAll().where { Delegations.id eq id }.firstOrNull() ?: notFound("delegation")
    private fun locked(id: String): ResultRow = Delegations.selectAll().where { Delegations.id eq id }.lockRows().firstOrNull() ?: notFound("delegation")

    // Reading

    fun view(id: String): DelegationView = store.tx { view(row(id)) }

    /** Delegations a user gave, or ones a profile holds. Null lists all of them. */
    fun list(primaryId: String? = null, secondaryId: String? = null, limit: Int = 50): List<DelegationView> = store.tx {
        Delegations.selectAll()
            .apply { if (primaryId != null) andWhere { Delegations.primaryId eq primaryId } }
            .apply { if (secondaryId != null) andWhere { Delegations.secondaryId eq secondaryId } }
            .orderBy(Delegations.linkedAt to SortOrder.DESC, Delegations.id to SortOrder.DESC).limit(limit).map(::view)
    }

    fun approval(id: String): ApprovalView = store.tx {
        approvalView(Approvals.selectAll().where { Approvals.id eq id }.firstOrNull() ?: notFound("approval request"))
    }

    /** Pays, or asks the user first when this delegation needs them for each payment. */
    fun payOrAsk(id: String, who: Principal, payeeVpa: String, amount: Long, clientRef: String?, note: String?): CircleResult = store.tx {
        if (needsAction(row(id))) CircleResult(approval = requestAction(id, who, payeeVpa, amount, clientRef, note))
        else pay(id, who, payeeVpa, amount, null, clientRef, note)
    }

    /** Requests the primary user can answer, or only those made by one profile. */
    fun approvalsFor(primaryId: String, secondaryId: String? = null): List<ApprovalView> = store.tx {
        val mine = list(primaryId, secondaryId, limit = 200).map { it.id }
        Approvals.selectAll().where { Approvals.delegationId inList mine }.orderBy(Approvals.createdAt, SortOrder.DESC).limit(50).map(::approvalView)
    }

    private fun view(row: ResultRow): DelegationView {
        val type = row[Delegations.secondaryType]
        val full = row[Delegations.mode] == "full"
        val active = row[Delegations.status] == DelegationStatus.ACTIVE
        return DelegationView(
            id = row[Delegations.id],
            status = row[Delegations.status].wire,
            primaryId = row[Delegations.primaryId],
            primaryVpa = payments.partyOf("user", row[Delegations.primaryId]).vpa,
            secondaryType = type,
            secondaryId = row[Delegations.secondaryId],
            secondaryName = row[Delegations.secondaryName],
            mode = row[Delegations.mode],
            needsUserAction = needsAction(row),
            perTxnLimitPaise = minOf(rules.paise(if (full) capRule(type, "per_txn_cap") else "upi.per_txn_cap"), row[Delegations.perTxnLimit] ?: Long.MAX_VALUE),
            monthlyLimitPaise = listOfNotNull(if (full) rules.paise(capRule(type, "monthly_cap")) else null, row[Delegations.monthlyLimit]).minOrNull(),
            usedThisMonthPaise = used(row[Delegations.id], clock.now().istMonthStart()),
            coolingUntil = coolingEnd(row).toString(),
            coolingLimitPaise = rules.paise("circle.cooling.cap"),
            linkedAt = row[Delegations.linkedAt].toString(),
            autoRevokeAt = if (active && type != "person") idleEnd(row).toString() else null,
            endedAt = row[Delegations.endedAt]?.toString(),
        )
    }

    private fun approvalView(row: ResultRow) = ApprovalView(
        row[Approvals.id], row[Approvals.kind], row[Approvals.status].wire, row[Approvals.delegationId],
        row(row[Approvals.delegationId])[Delegations.secondaryName], row[Approvals.payeeVpa], payments.party(row[Approvals.payeeVpa]).name,
        row[Approvals.amount], row[Approvals.clientRef], row[Approvals.note], row[Approvals.txnId], row[Approvals.createdAt].toString(), row[Approvals.expiresAt].toString(),
    )

    // Lapsing requests, and ending software delegations nobody uses

    /** circle.software.inactivity_revoke: six calendar months in IST since the last successful payment. */
    private fun idleEnd(row: ResultRow): Instant {
        val lastUse = Transactions.select(Transactions.updatedAt).where {
            (Transactions.sourceType eq SOURCE) and (Transactions.sourceId eq row[Delegations.id]) and (Transactions.status inList SETTLED)
        }.orderBy(Transactions.updatedAt, SortOrder.DESC).limit(1).firstOrNull()?.get(Transactions.updatedAt)
        return (lastUse ?: row[Delegations.linkedAt]).atZone(IST).plusMonths(rules.months("circle.software.inactivity_revoke")).toInstant()
    }

    private fun activeSoftware() = Delegations.selectAll()
        .where { (Delegations.status eq DelegationStatus.ACTIVE) and (Delegations.secondaryType neq "person") }

    override fun nextDue(): Instant? = store.tx {
        val lapse = Approvals.select(Approvals.expiresAt).where { Approvals.status eq ApprovalStatus.PENDING }
            .orderBy(Approvals.expiresAt, SortOrder.ASC).limit(1).firstOrNull()?.get(Approvals.expiresAt)
        listOfNotNull(lapse, activeSoftware().minOfOrNull(::idleEnd)).minOrNull()
    }

    override fun runDue(now: Instant) = store.tx {
        activeSoftware().filter { idleEnd(it) <= now }.map { it[Delegations.id] }.sorted().forEach { id ->
            if (locked(id)[Delegations.status] == DelegationStatus.ACTIVE) end(id, DelegationStatus.AUTO_REVOKED)
        }
        Approvals.selectAll().where { (Approvals.status eq ApprovalStatus.PENDING) and (Approvals.expiresAt lessEq now) }
            .lockRows().map { it[Approvals.id] }.forEach { changeApproval(it, ApprovalStatus.LAPSED) }
    }

    companion object {
        const val SOURCE = "delegation"
        val TYPES = listOf("person", "device", "software", "ai")
    }
}
