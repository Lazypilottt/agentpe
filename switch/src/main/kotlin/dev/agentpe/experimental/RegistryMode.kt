package dev.agentpe.experimental

import dev.agentpe.AgentRegistry
import dev.agentpe.Agents
import dev.agentpe.AppJson
import dev.agentpe.Auth
import dev.agentpe.COUNTED
import dev.agentpe.Db
import dev.agentpe.EventLog
import dev.agentpe.Failure
import dev.agentpe.Ids
import dev.agentpe.PaymentApps
import dev.agentpe.PaymentOrder
import dev.agentpe.PaymentOverlay
import dev.agentpe.Payments
import dev.agentpe.Principal
import dev.agentpe.Rulebook
import dev.agentpe.SimClock
import dev.agentpe.Source
import dev.agentpe.TransactionView
import dev.agentpe.Transactions
import dev.agentpe.Users
import dev.agentpe.badRequest
import dev.agentpe.conflict
import dev.agentpe.instant
import dev.agentpe.istMonthStart
import dev.agentpe.lockRows
import dev.agentpe.notFound
import dev.agentpe.ruleFailure
import dev.agentpe.ruleViolation
import dev.agentpe.rupees
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.encodeToJsonElement
import org.jetbrains.exposed.v1.core.ResultRow
import org.jetbrains.exposed.v1.core.SortOrder
import org.jetbrains.exposed.v1.core.Table
import org.jetbrains.exposed.v1.core.and
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.core.greaterEq
import org.jetbrains.exposed.v1.core.inList
import org.jetbrains.exposed.v1.core.isNull
import org.jetbrains.exposed.v1.core.sum
import org.jetbrains.exposed.v1.jdbc.andWhere
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.select
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update

/** Every screen and answer says this while the mode is on. */
const val EXPERIMENTAL = "experimental, modelled from press reports; not an NPCI specification"

private object Registrations : Table("registry_agents") {
    val id = text("id")
    val agentId = text("agent_id")
    val appId = text("app_id")
    val registeredAt = instant("registered_at")
    val withdrawnAt = instant("withdrawn_at").nullable()
}

private object Bindings : Table("registry_bindings") {
    val id = text("id")
    val userId = text("user_id")
    val agentId = text("agent_id")
    val perPaymentLimit = long("per_payment_limit")
    val monthlyLimit = long("monthly_limit")
    val createdAt = instant("created_at")
    val revokedAt = instant("revoked_at").nullable()
}

private object Audit : Table("registry_audit") {
    val id = long("id").autoIncrement()
    val at = instant("at")
    val txnId = text("txn_id")
    val agentId = text("agent_id")
    val userId = text("user_id")
    val registrationId = text("registration_id").nullable()
    val bindingId = text("binding_id").nullable()
    val allowed = bool("allowed")
    val rule = text("rule").nullable()
    val reason = text("reason").nullable()
}

@Serializable
data class RegistrationView(val id: String, val agentId: String, val agentName: String, val appId: String, val status: String, val registeredAt: String, val withdrawnAt: String?)

@Serializable
data class BindingView(
    val id: String,
    val userId: String,
    val agentId: String,
    val agentName: String,
    val status: String,
    val perPaymentLimitPaise: Long,
    val monthlyLimitPaise: Long,
    val usedThisMonthPaise: Long,
    val createdAt: String,
    val revokedAt: String?,
)

/** What the registry found when an agent tried to pay. */
@Serializable
data class CheckView(val id: Long, val at: String, val txnId: String, val agentId: String, val userId: String, val registrationId: String?, val bindingId: String?, val allowed: Boolean, val rule: String?, val reason: String?)

/**
 * An agent registry as press reports describe it: a payment app registers an agent, the user binds
 * it to their account with limits of their own, and both are checked on every debit. No
 * specification exists, so nothing here is a statement about UPI. It is off unless the
 * `agent_registry` flag is on.
 */
class RegistryMode(
    private val store: Db,
    private val clock: SimClock,
    private val rules: Rulebook,
    private val events: EventLog,
    private val auth: Auth,
    private val payments: Payments,
    private val agents: AgentRegistry,
) : PaymentOverlay {
    init {
        store.migrate("experimental")
        payments.overlay = this
    }

    val on get() = clock.flags.agentRegistry

    /** No report says who bears a loss, so the field exists and stays open (OQ-11). */
    override val liability get() = if (on) "undetermined" else null

    private fun <T> whenOn(block: () -> T): T {
        if (!on) conflict("experimental_off", "The experimental agent registry is off. Turn it on with the agent_registry flag.")
        return store.tx { block() }
    }

    // Registering. The switch plays the payment apps, so the sandbox admin acts for them.

    fun register(agentId: String, appId: String?): RegistrationView = whenOn {
        val agent = Agents.selectAll().where { Agents.id eq agentId }.lockRows().firstOrNull()
        if (agent == null || agent[Agents.revokedAt] != null) notFound("agent")
        val app = appId ?: Users.selectAll().where { Users.id eq agent[Agents.userId] }.single()[Users.appId]
        if (PaymentApps.selectAll().where { PaymentApps.id eq app }.empty()) notFound("payment app")
        if (isRegistered(agentId)) conflict("already_registered", "This agent is already registered.")
        val id = Ids.new("reg")
        Registrations.insert {
            it[Registrations.id] = id
            it[Registrations.agentId] = agentId
            it[Registrations.appId] = app
            it[registeredAt] = clock.now()
        }
        registration(agentId).also { log("registry.agent_registered", it, agent[Agents.userId]) }
    }

    fun withdraw(agentId: String): RegistrationView = whenOn {
        val changed = Registrations.update({ (Registrations.agentId eq agentId) and Registrations.withdrawnAt.isNull() }) { it[withdrawnAt] = clock.now() }
        if (changed == 0) notFound("registration")
        val owner = Agents.selectAll().where { Agents.id eq agentId }.single()[Agents.userId]
        registration(agentId).also { log("registry.agent_withdrawn", it, owner) }
    }

    private fun latest(agentId: String): ResultRow? =
        Registrations.selectAll().where { Registrations.agentId eq agentId }
            .orderBy(Registrations.withdrawnAt to SortOrder.DESC_NULLS_FIRST, Registrations.registeredAt to SortOrder.DESC).firstOrNull()

    private fun isRegistered(agentId: String) = latest(agentId).let { it != null && it[Registrations.withdrawnAt] == null }

    private fun registration(agentId: String) = view(latest(agentId)!!)

    // Binding an agent to a user

    fun bind(userId: String, agentId: String, perPayment: Long, monthly: Long, pin: String): BindingView = whenOn {
        if (perPayment <= 0 || monthly < perPayment) badRequest("Set a limit for one payment, and a monthly limit that is not lower.")
        if (agents.forUser(userId).none { it.id == agentId && !it.revoked }) notFound("agent")
        if (rules.flag("registry.agent.registration_required") && !isRegistered(agentId)) {
            ruleViolation("registry.agent.registration_required", "This agent is not registered with a payment app.")
        }
        // Locks the user's row, so that two requests at once cannot make two bindings.
        auth.checkPin(userId, pin)
        if (active(userId, agentId) != null) conflict("already_bound", "This agent already has a binding. Stop it before you make a new one.")
        val id = Ids.new("bnd")
        Bindings.insert {
            it[Bindings.id] = id
            it[Bindings.userId] = userId
            it[Bindings.agentId] = agentId
            it[perPaymentLimit] = perPayment
            it[monthlyLimit] = monthly
            it[createdAt] = clock.now()
        }
        binding(id).also { log("registry.bound", it, userId) }
    }

    /** Works even when the mode is off, because a user can always take a permission back. */
    fun unbind(userId: String, id: String): BindingView = store.tx {
        val changed = Bindings.update({ (Bindings.id eq id) and (Bindings.userId eq userId) and Bindings.revokedAt.isNull() }) { it[revokedAt] = clock.now() }
        if (changed == 0) notFound("binding")
        binding(id).also { log("registry.unbound", it, userId) }
    }

    private fun active(userId: String, agentId: String): ResultRow? =
        Bindings.selectAll().where { (Bindings.userId eq userId) and (Bindings.agentId eq agentId) and Bindings.revokedAt.isNull() }.lockRows().firstOrNull()

    // Paying

    /** Pays anyone from the user's account. The reports name no limit on who can be paid. */
    fun pay(agent: Principal.Agent, id: String, payeeVpa: String, amount: Long, clientRef: String?, note: String?): TransactionView = whenOn {
        val row = Bindings.selectAll().where { (Bindings.id eq id) and (Bindings.agentId eq agent.id) }.firstOrNull() ?: notFound("binding")
        val payer = payments.partyOf("user", row[Bindings.userId])
        val order = PaymentOrder("registry_debit", payer, payments.party(payeeVpa), amount, Source(SOURCE, id), "agent", agent.id, clientRef, note)
        payments.execute(order) { payments.ordinaryCap(amount) }
    }

    /** Checks a payment by an agent, whichever way it pays, and keeps a record of the answer. */
    override fun check(txnId: String, order: PaymentOrder): Failure? {
        if (!on || order.initiatedBy != "agent") return null
        val registration = latest(order.actorId)
        // Locked after the accounts, so a payment and the user's stop cannot pass each other.
        val binding = active(order.payer.id, order.actorId)
        val failure = unregistered(registration) ?: overBinding(binding, order)
        Audit.insert {
            it[at] = clock.now()
            it[Audit.txnId] = txnId
            it[agentId] = order.actorId
            it[userId] = order.payer.id
            it[registrationId] = registration?.get(Registrations.id)
            it[bindingId] = binding?.get(Bindings.id)
            it[allowed] = failure == null
            it[rule] = failure?.ruleViolation
            it[reason] = failure?.message
        }
        return failure
    }

    private fun unregistered(registration: ResultRow?): Failure? = when {
        !rules.flag("registry.agent.registration_required") -> null
        registration == null -> ruleFailure("registry.agent.registration_required", "This agent is not registered with a payment app.")
        registration[Registrations.withdrawnAt] != null && rules.flag("registry.debit.verify_each") ->
            ruleFailure("registry.debit.verify_each", "The payment app has withdrawn this agent's registration.")
        else -> null
    }

    private fun overBinding(binding: ResultRow?, order: PaymentOrder): Failure? {
        val rule = "registry.binding.required"
        if (binding == null) {
            return ruleFailure(rule, "The user has not bound this agent to their account, or has stopped it.").takeIf { rules.flag(rule) || order.source.type == SOURCE }
        }
        val perPayment = binding[Bindings.perPaymentLimit]
        if (order.amount > perPayment) return Failure("user_limit", "${rupees(order.amount)} is over the ${rupees(perPayment)} limit the user set for one payment.", rule)
        val monthly = binding[Bindings.monthlyLimit]
        val left = monthly - usedThisMonth(order.actorId, order.payer.accountId)
        if (order.amount > left) return Failure("user_limit", "Only ${rupees(maxOf(0, left))} is left of the ${rupees(monthly)} the user allows each month.", rule)
        return null
    }

    /** Everything this agent paid from this account this month, whichever way. */
    private fun usedThisMonth(agent: String, account: String): Long {
        val total = Transactions.amount.sum()
        return Transactions.select(total).where {
            (Transactions.actorId eq agent) and (Transactions.initiatedBy eq "agent") and (Transactions.payerAccount eq account) and
                (Transactions.status inList COUNTED) and (Transactions.createdAt greaterEq clock.now().istMonthStart())
        }.single()[total] ?: 0
    }

    // Reading

    fun registrations(agentId: String? = null, userId: String? = null): List<RegistrationView> = store.tx {
        val mine = userId?.let { id -> agents.forUser(id).map { it.id } }
        Registrations.selectAll().orderBy(Registrations.registeredAt, SortOrder.DESC)
            .apply { if (agentId != null) andWhere { Registrations.agentId eq agentId } }
            .apply { if (mine != null) andWhere { Registrations.agentId inList mine } }
            .limit(100).map(::view)
    }

    fun bindings(agentId: String? = null, userId: String? = null): List<BindingView> = store.tx {
        Bindings.selectAll().orderBy(Bindings.createdAt, SortOrder.DESC)
            .apply { if (agentId != null) andWhere { Bindings.agentId eq agentId } }
            .apply { if (userId != null) andWhere { Bindings.userId eq userId } }
            .limit(100).map(::bindingView)
    }

    fun audit(agentId: String?, userId: String?, limit: Int): List<CheckView> = store.tx {
        Audit.selectAll().orderBy(Audit.id, SortOrder.DESC)
            .apply { if (agentId != null) andWhere { Audit.agentId eq agentId } }
            .apply { if (userId != null) andWhere { Audit.userId eq userId } }
            .limit(limit).map {
                CheckView(
                    it[Audit.id], it[Audit.at].toString(), it[Audit.txnId], it[Audit.agentId], it[Audit.userId],
                    it[Audit.registrationId], it[Audit.bindingId], it[Audit.allowed], it[Audit.rule], it[Audit.reason],
                )
            }
    }

    private fun binding(id: String) = bindingView(Bindings.selectAll().where { Bindings.id eq id }.single())

    private fun view(row: ResultRow) = RegistrationView(
        row[Registrations.id], row[Registrations.agentId], agents.name(row[Registrations.agentId]).orEmpty(), row[Registrations.appId],
        if (row[Registrations.withdrawnAt] == null) "active" else "withdrawn",
        row[Registrations.registeredAt].toString(), row[Registrations.withdrawnAt]?.toString(),
    )

    private fun bindingView(row: ResultRow) = BindingView(
        id = row[Bindings.id],
        userId = row[Bindings.userId],
        agentId = row[Bindings.agentId],
        agentName = agents.name(row[Bindings.agentId]).orEmpty(),
        status = if (row[Bindings.revokedAt] == null) "active" else "revoked",
        perPaymentLimitPaise = row[Bindings.perPaymentLimit],
        monthlyLimitPaise = row[Bindings.monthlyLimit],
        usedThisMonthPaise = usedThisMonth(row[Bindings.agentId], payments.partyOf("user", row[Bindings.userId]).accountId),
        createdAt = row[Bindings.createdAt].toString(),
        revokedAt = row[Bindings.revokedAt]?.toString(),
    )

    private inline fun <reified T> log(type: String, view: T, userId: String) {
        val data = AppJson.encodeToJsonElement(view)
        val id = if (view is BindingView) view.id else (view as RegistrationView).id
        events.append(type, "registry", id, data, userId = userId)
    }

    companion object {
        const val SOURCE = "registry_binding"
    }
}
