package dev.agentpe

import dev.agentpe.experimental.RegistryMode
import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.SortOrder
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update

/** Wires the switch together. Tests build one directly; the server builds one at start-up. */
class Sandbox(val config: Config, val rules: Rulebook) : AutoCloseable {
    val store = Db(config).also { it.migrate() }
    val clock = SimClock(store)
    val ledger = Ledger(store, clock)
    val events = EventLog(store, clock)
    val auth = Auth(store, clock, config.adminToken)
    val webhooks = Webhooks(store, clock)
    val idempotency = Idempotency(store)
    val payments = Payments(store, clock, rules, ledger, events, auth, webhooks)
    val agents = AgentRegistry(store, clock).also { auth.resolvers += it::resolve }
    val reserve = ReservePay(store, clock, rules, ledger, events, auth, webhooks, payments, agents)
    val actions = UserActions(store, clock)
    val circle = Circle(store, clock, rules, events, auth, payments, agents, actions)
    val autopay = AutoPay(store, clock, rules, events, auth, webhooks, payments)
    val refunds = Refunds(store, clock, events, webhooks, payments)
    val tokens = TokenDesk(store, clock, payments, reserve, circle, agents)
    val people = People(store, clock, ledger)
    val chaos = Chaos(store, clock, events, payments, reserve, circle, people, webhooks)
    val scheduler = Scheduler(clock, listOf(chaos, payments, reserve, circle, autopay))
    val registry = RegistryMode(store, clock, rules, events, auth, payments, agents)
    private val seed = Seed(people, agents, config)

    init {
        if (store.tx { Users.selectAll().empty() }) seed.run()
    }

    /** Throws away everything and starts again with the test data. */
    fun reset() {
        store.tx {
            val tables = rows(
                "select string_agg(quote_ident(tablename), ', ') from pg_tables where schemaname = current_schema() " +
                    "and tablename not in ('sim_state', 'chaos_runs', 'chaos_faults') and tablename not like '%_schema_history'",
            ) { it.getString(1) }.single()
            exec("truncate $tables restart identity cascade")
            exec("update chaos_runs set status = 'stopped' where status = 'running'")
            exec("update chaos_faults set done = true, checks_left = 0 where not done or checks_left > 0")
            exec("update sim_state set offset_ms = 0, frozen_at = null, flags = '{}'")
        }
        clock.reload()
        seed.run()
    }

    override fun close() = store.close()
}

@Serializable
data class UserView(val id: String, val name: String, val vpa: String, val mobile: String, val bank: String, val closedUserGroup: Boolean, val availablePaise: Long, val blockedPaise: Long)

@Serializable
data class MerchantView(val id: String, val name: String, val vpa: String, val category: String, val bank: String, val availablePaise: Long, val webhookUrl: String?, val refundPolicy: String)

@Serializable
data class BankView(val id: String, val name: String, val up: Boolean)

/** Creates and lists the made-up banks, people and shops. */
class People(private val store: Db, private val clock: SimClock, private val ledger: Ledger) {
    fun addBank(id: String, name: String) = store.tx {
        Banks.insert { it[Banks.id] = id; it[Banks.name] = name; it[up] = true }
        Unit
    }

    fun addApp(id: String, name: String) = store.tx {
        PaymentApps.insert { it[PaymentApps.id] = id; it[PaymentApps.name] = name }
        Unit
    }

    fun setBankUp(id: String, up: Boolean): BankView = store.tx {
        if (Banks.update({ Banks.id eq id }) { it[Banks.up] = up } == 0) notFound("bank")
        banks().single { it.id == id }
    }

    fun banks(): List<BankView> = store.tx {
        Banks.selectAll().orderBy(Banks.id, SortOrder.ASC).map { BankView(it[Banks.id], it[Banks.name], it[Banks.up]) }
    }

    fun addUser(handle: String, name: String, mobile: String, pin: String, balance: Long, bankId: String = BANKS[0], appId: String = APPS[0], closedUserGroup: Boolean = false): UserView = store.tx {
        if (!pin.matches(Regex("[0-9]{4,6}"))) badRequest("The PIN must be 4 to 6 digits.")
        val id = "usr_$handle"
        val salt = Ids.new("salt")
        Users.insert {
            it[Users.id] = id
            it[Users.name] = name
            it[Users.mobile] = mobile
            it[Users.appId] = appId
            it[Users.closedUserGroup] = closedUserGroup
            it[pinSalt] = salt
            it[pinHash] = Auth.hashPin(salt, pin)
            it[pinFailures] = 0
            it[createdAt] = clock.now()
        }
        openAccount("user", id, handle, bankId, balance)
        users().single { it.id == id }
    }

    fun addMerchant(handle: String, name: String, category: String, apiKey: String, webhookSecret: String, webhookUrl: String? = null, balance: Long = 0, bankId: String = BANKS[1], refundPolicy: String = "manual"): MerchantView = store.tx {
        if (refundPolicy !in listOf("auto", "manual")) badRequest("The refund policy must be auto or manual.")
        val id = "mer_$handle"
        Merchants.insert {
            it[Merchants.id] = id
            it[Merchants.name] = name
            it[Merchants.category] = category
            it[apiKeyHash] = sha256Hex(apiKey)
            it[Merchants.webhookUrl] = webhookUrl
            it[Merchants.webhookSecret] = webhookSecret
            it[Merchants.refundPolicy] = refundPolicy
            it[createdAt] = clock.now()
        }
        openAccount("merchant", id, handle, bankId, balance)
        merchants().single { it.id == id }
    }

    fun setWebhook(merchantId: String, url: String?): MerchantView = store.tx {
        if (Merchants.update({ Merchants.id eq merchantId }) { it[webhookUrl] = url } == 0) notFound("merchant")
        merchants().single { it.id == merchantId }
    }

    private fun openAccount(type: String, holderId: String, handle: String, bankId: String, balance: Long) {
        if (!handle.matches(Regex("[a-z0-9.-]{2,30}"))) badRequest("The handle may use a-z, 0-9, dots and dashes.")
        if (balance < 0) badRequest("The opening balance cannot be negative.")
        val accountId = "acc_$handle"
        insertAccount(accountId, type, holderId, bankId)
        Vpas.insert {
            it[address] = "$handle@agentpe"
            it[holderType] = type
            it[Vpas.holderId] = holderId
            it[Vpas.accountId] = accountId
        }
        if (balance > 0) {
            ledger.post("opening_balance", listOf(Leg(Ledger.MINT, -balance), Leg(accountId, balance)), refId = accountId)
        }
    }

    fun addSystemAccounts() = store.tx { Ledger.SYSTEM.forEach { insertAccount(it, "system", it, null) } }

    private fun insertAccount(id: String, type: String, holderId: String, bankId: String?) {
        Accounts.insert {
            it[Accounts.id] = id
            it[holderType] = type
            it[Accounts.holderId] = holderId
            it[Accounts.bankId] = bankId
            it[available] = 0
            it[blocked] = 0
            it[createdAt] = clock.now()
        }
    }

    fun users(): List<UserView> = store.tx {
        rows(
            """
            select u.id, u.name, v.address, u.mobile, b.name, u.closed_user_group, a.available, a.blocked
            from users u join vpas v on v.holder_type = 'user' and v.holder_id = u.id
            join accounts a on a.id = v.account_id join banks b on b.id = a.bank_id order by u.id
            """.trimIndent(),
        ) { UserView(it.getString(1), it.getString(2), it.getString(3), it.getString(4), it.getString(5), it.getBoolean(6), it.getLong(7), it.getLong(8)) }
    }

    fun user(id: String): UserView = users().firstOrNull { it.id == id } ?: notFound("user")

    fun merchants(): List<MerchantView> = store.tx {
        rows(
            """
            select m.id, m.name, v.address, m.category, b.name, a.available, m.webhook_url, m.refund_policy
            from merchants m join vpas v on v.holder_type = 'merchant' and v.holder_id = m.id
            join accounts a on a.id = v.account_id join banks b on b.id = a.bank_id order by m.id
            """.trimIndent(),
        ) { MerchantView(it.getString(1), it.getString(2), it.getString(3), it.getString(4), it.getString(5), it.getLong(6), it.getString(7), it.getString(8)) }
    }

    companion object {
        val BANKS = listOf("bank_banyan", "bank_monsoon")
        val APPS = listOf("app_one", "app_two")
    }
}

/** Obviously made-up test data. */
class Seed(private val people: People, private val agents: AgentRegistry, private val config: Config) {
    fun run() {
        people.addBank(People.BANKS[0], "Banyan Test Bank")
        people.addBank(People.BANKS[1], "Monsoon Test Bank")
        people.addApp(People.APPS[0], "Sandbox App One")
        people.addApp(People.APPS[1], "Sandbox App Two")
        people.addSystemAccounts()
        people.addUser("aditya", "Aditya Testuser", "0000000001", "1111", 50_000_00, closedUserGroup = true)
        people.addUser("aditya2", "Aditya Testuser 2", "0000000002", "2222", 20_000_00, bankId = People.BANKS[1], appId = People.APPS[1])
        people.addUser("aditya3", "Aditya Testuser 3", "0000000003", "3333", 5_000_00)
        people.addMerchant("demo-grocer", "Demo Grocer", "groceries", config.grocerApiKey, config.grocerWebhookSecret, config.grocerWebhookUrl, balance = 1_000_00, refundPolicy = "auto")
        people.addMerchant("other-shop", "Other Test Shop", "general", "mk_sandbox_other_shop", "whsec_sandbox_other_shop")
        people.addMerchant("test-insurer", "Test Insurer", "insurance", "mk_sandbox_test_insurer", "whsec_sandbox_test_insurer")
        agents.add("usr_aditya", "Aditya's helper", config.demoAgentToken, "agt_aditya-helper")
    }
}
