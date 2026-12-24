package dev.agentpe.experimental

import dev.agentpe.ADITYA
import dev.agentpe.Api
import dev.agentpe.ApiException
import dev.agentpe.GROCER
import dev.agentpe.GROCER_KEY
import dev.agentpe.OTHER
import dev.agentpe.Principal
import dev.agentpe.ADITYA_2
import dev.agentpe.Rulebook
import dev.agentpe.Sandbox
import dev.agentpe.SandboxSpec
import dev.agentpe.TestBankApp
import dev.agentpe.get
import dev.agentpe.json
import dev.agentpe.testConfig
import dev.agentpe.testRules
import dev.agentpe.text
import dev.agentpe.withApi
import io.kotest.assertions.throwables.shouldThrow
import io.kotest.matchers.collections.shouldBeEmpty
import io.kotest.matchers.collections.shouldContainExactly
import io.kotest.matchers.collections.shouldContainExactlyInAnyOrder
import io.kotest.matchers.longs.shouldBeLessThanOrEqual
import io.kotest.matchers.shouldBe
import io.kotest.matchers.string.shouldContain
import io.kotest.matchers.string.shouldNotContain
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpStatusCode
import kotlinx.serialization.json.put
import java.nio.file.Files
import java.nio.file.Path
import java.time.Duration
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import kotlin.io.path.extension
import kotlin.io.path.readLines

private const val HELPER = "agt_aditya-helper"
private const val HELPER_TOKEN = "agent_sandbox_aditya"
private const val HEADER = "Experimental-Notice"

class RegistryTest : SandboxSpec({
    val helper = Principal.Agent(HELPER, ADITYA)
    fun turn(on: Boolean, box: Sandbox = s) = box.clock.setFlags(box.clock.flags.copy(agentRegistry = on))
    fun bind(perPayment: Long = 2_000_00, monthly: Long = 5_000_00) = s.registry.bind(ADITYA, HELPER, perPayment, monthly, "1111").id
    fun ready(perPayment: Long = 2_000_00, monthly: Long = 5_000_00): String {
        turn(true)
        s.registry.register(HELPER, null)
        return bind(perPayment, monthly)
    }
    fun pay(binding: String, amount: Long, to: String = GROCER) = s.registry.pay(helper, binding, to, amount, null, null)
    fun block(amount: Long = 5_000_00) = s.reserve.create(ADITYA, GROCER, amount, 30, "1111", null).id
    fun debit(block: String, amount: Long) = s.reserve.debit(block, helper, GROCER, amount, null, null)
    fun codeOf(run: () -> Unit) = shouldThrow<ApiException> { run() }.failure.code

    test("the mode is off by default and changes nothing") {
        s.registry.on shouldBe false
        testRules.rules.values.filter { it.experimental }.map { it.id } shouldContainExactlyInAnyOrder
            listOf("registry.agent.registration_required", "registry.debit.verify_each", "registry.binding.required")
        codeOf { s.registry.register(HELPER, null) } shouldBe "experimental_off"
        codeOf { bind() } shouldBe "experimental_off"
        val paid = debit(block(), 100_00)
        paid.status shouldBe "success"
        paid.liability shouldBe null
        s.registry.audit(null, null, 10).shouldBeEmpty()
    }

    test("registry.agent.registration_required: an agent no payment app has registered cannot pay or be bound") {
        val id = block()
        turn(true)
        val refused = debit(id, 100_00)
        refused.status shouldBe "failed"
        refused.failure!!.ruleViolation shouldBe "registry.agent.registration_required"
        shouldThrow<ApiException> { bind() }.failure.ruleViolation shouldBe "registry.agent.registration_required"
        // By default the user's own payment app does it.
        s.registry.register(HELPER, null).appId shouldBe "app_one"
        codeOf { s.registry.register(HELPER, "app_two") } shouldBe "already_registered"
        bind()
        debit(id, 100_00).status shouldBe "success"
    }

    test("registry.debit.verify_each: a registration withdrawn between two debits stops the second, whichever way the agent pays") {
        val id = block()
        val binding = ready()
        debit(id, 100_00).status shouldBe "success"
        pay(binding, 100_00).status shouldBe "success"
        s.registry.withdraw(HELPER).status shouldBe "withdrawn"
        listOf(debit(id, 100_00), pay(binding, 100_00)).forEach {
            it.status shouldBe "failed"
            it.failure!!.ruleViolation shouldBe "registry.debit.verify_each"
        }
        // The app can register it again, and the user's binding still stands.
        s.registry.register(HELPER, null)
        pay(binding, 100_00).status shouldBe "success"
    }

    test("registry.binding.required: an agent pays only within a binding and the limits the user set") {
        val id = block()
        turn(true)
        s.registry.register(HELPER, null)
        debit(id, 100_00).failure!!.ruleViolation shouldBe "registry.binding.required"

        val binding = bind(perPayment = 2_000_00, monthly = 5_000_00)
        pay(binding, 2_000_01).failure!!.let { it.code to it.ruleViolation } shouldBe ("user_limit" to "registry.binding.required")
        pay(binding, 2_000_00).status shouldBe "success"
        // Money from a block counts towards the same month.
        debit(id, 2_000_00).status shouldBe "success"
        val refused = pay(binding, 1_000_01)
        refused.failure!!.message shouldContain "₹1,000 is left"
        pay(binding, 1_000_00).status shouldBe "success"
        s.registry.bindings().single().usedThisMonthPaise shouldBe 5_000_00
        // A new month in India, and the limit starts again.
        s.scheduler.advanceTo(s.clock.now().plus(Duration.ofDays(31)))
        pay(binding, 1_00).status shouldBe "success"
    }

    test("a user stops a binding and the next payment fails, on every path") {
        val id = block()
        val binding = ready()
        val phone = TestBankApp(s)
        val delegation = s.circle.delegate(ADITYA, "ai", HELPER, "full", "1111").id
        fun circle() = s.circle.pay(delegation, helper, GROCER, 100_00, phone.act(delegation, 100_00), null, null).transaction!!
        circle().status shouldBe "success"
        shouldThrow<ApiException> { s.registry.unbind(ADITYA_2, binding) }.status shouldBe 404
        s.registry.unbind(ADITYA, binding).status shouldBe "revoked"
        listOf(pay(binding, 100_00), debit(id, 100_00), circle()).forEach {
            it.failure!!.ruleViolation shouldBe "registry.binding.required"
        }
        // Its own limits apply as before once the mode is off.
        turn(false)
        debit(id, 100_00).status shouldBe "success"
        circle().status shouldBe "success"
    }

    test("a user can take a binding back even after the mode is turned off") {
        val binding = ready()
        turn(false)
        s.registry.unbind(ADITYA, binding).status shouldBe "revoked"
    }

    test("only a person's own agent can be bound, and only once at a time") {
        val binding = ready()
        codeOf { bind() } shouldBe "already_bound"
        shouldThrow<ApiException> { s.registry.bind(ADITYA_2, HELPER, 100, 100, "2222") }.status shouldBe 404
        shouldThrow<ApiException> { s.registry.bind(ADITYA, HELPER, 200, 100, "1111") }.status shouldBe 400
        val other = s.agents.add(ADITYA, "Another").agent.id
        shouldThrow<ApiException> { s.registry.pay(Principal.Agent(other, ADITYA), binding, GROCER, 100, null, null) }.status shouldBe 404
    }

    test("payments by people and shops are not checked, but every transaction has a liability field") {
        val id = block()
        turn(true)
        val byUser = s.payments.pay(ADITYA, OTHER, 100_00, "1111", null, null)
        val byShop = s.reserve.debit(id, Principal.Merchant("mer_demo-grocer"), null, 100_00, null, null)
        listOf(byUser, byShop).map { it.status to it.liability } shouldBe List(2) { "success" to "undetermined" }
        s.registry.audit(null, null, 10).shouldBeEmpty()
    }

    test("the audit trail records every decision, with the registration and binding behind it") {
        val binding = ready()
        val paid = pay(binding, 100_00)
        val refused = pay(binding, 9_000_00)
        s.registry.unbind(ADITYA, binding)
        val late = pay(binding, 100_00)
        val trail = s.registry.audit(HELPER, null, 10).reversed()
        trail.map { it.txnId } shouldContainExactly listOf(paid.id, refused.id, late.id)
        trail.map { it.allowed } shouldContainExactly listOf(true, false, false)
        trail.map { it.bindingId } shouldContainExactly listOf(binding, binding, null)
        trail.map { it.rule } shouldContainExactly listOf(null, "registry.binding.required", "registry.binding.required")
        trail.all { it.registrationId == s.registry.registrations().single().id } shouldBe true
        s.events.recent(50).map { it.type }.filter { it.startsWith("registry.") }.reversed() shouldContainExactly
            listOf("registry.agent_registered", "registry.bound", "registry.unbound")
    }

    test("many payments at once never pass the monthly limit") {
        val id = block()
        val binding = ready(perPayment = 1_000_00, monthly = 5_000_00)
        val pool = Executors.newFixedThreadPool(8)
        val results = pool.invokeAll(List(16) { turn -> Callable { if (turn % 2 == 0) pay(binding, 700_00) else debit(id, 700_00) } }).map { it.get() }
        pool.shutdown()
        results.count { it.status == "success" } shouldBe 7
        s.registry.bindings().single().usedThisMonthPaise shouldBeLessThanOrEqual 5_000_00
        s.registry.audit(null, null, 50).count { it.allowed } shouldBe 7
    }

    test("the three rules can be turned off one by one in the rulebook") {
        fun with(vararg off: String, block: (Sandbox) -> Unit) {
            val rules = Rulebook(testRules.rules.mapValues { (id, rule) -> if (id in off) rule.copy(value = rule.value.copy(flag = false)) else rule })
            Sandbox(testConfig, rules).use { turn(true, it); block(it) }
        }
        val id = block()
        fun pays(box: Sandbox) = box.reserve.debit(id, helper, GROCER, 100_00, null, null).failure?.ruleViolation
        with("registry.binding.required") { pays(it) shouldBe "registry.agent.registration_required" }
        with("registry.agent.registration_required") { pays(it) shouldBe "registry.binding.required" }
        with("registry.agent.registration_required", "registry.binding.required") { pays(it) shouldBe null }
        with("registry.binding.required", "registry.debit.verify_each") {
            it.registry.register(HELPER, null)
            it.registry.withdraw(HELPER)
            pays(it) shouldBe null
        }
    }

    suspend fun Api.flag(on: Boolean) = send("PUT", "/sim/flags", "sandbox-admin") { put("agent_registry", on) }

    test("the API: register, bind, pay and stop, and a repeat never pays twice") {
        withApi {
            send("POST", "/experimental/registry/agents", "sandbox-admin") { put("agent_id", HELPER) }.status shouldBe HttpStatusCode.Conflict
            flag(true).status shouldBe HttpStatusCode.OK
            send("POST", "/experimental/registry/agents", HELPER_TOKEN) { put("agent_id", HELPER) }.status shouldBe HttpStatusCode.Forbidden
            send("POST", "/experimental/registry/agents", "sandbox-admin") { put("agent_id", HELPER) }.status shouldBe HttpStatusCode.Created
            val aditya = signIn("aditya", "1111")
            val bound = send("POST", "/experimental/registry/bindings", aditya) {
                put("agent_id", HELPER); put("per_payment_limit_paise", 1_000_00); put("monthly_limit_paise", 3_000_00); put("pin", "1111")
            }
            bound.status shouldBe HttpStatusCode.Created
            val id = bound.json()["binding"]["id"].text()

            suspend fun pays(key: String) = send("POST", "/experimental/registry/bindings/$id/payments", HELPER_TOKEN, key) {
                put("payee_vpa", OTHER); put("amount_paise", 500_00); put("client_ref", "ord-1")
            }
            val first = pays("same").json()
            first["result"].text() shouldBe "SUCCESS"
            first["transaction"]["liability"].text() shouldBe "undetermined"
            pays("same").json()["transaction"]["id"].text() shouldBe first["transaction"]["id"].text()

            val mine = send("GET", "/experimental/registry", HELPER_TOKEN).json()
            mine["bindings"].toString() shouldContain "\"used_this_month_paise\":50000"
            send("GET", "/experimental/registry", signIn("aditya2", "2222")).json()["bindings"].toString() shouldBe "[]"
            send("POST", "/experimental/registry/bindings/$id/revoke", aditya).status shouldBe HttpStatusCode.OK
            pays("next").json()["error"]["rule_violation"].text() shouldBe "registry.binding.required"
            send("GET", "/experimental/registry/audit", aditya).json()["checks"].toString() shouldContain "\"allowed\":false"
        }
    }

    test("every answer says that the mode is experimental, and none does when it is off") {
        val paths = listOf("/healthz", "/rules", "/transactions", "/sim/clock", "/me", "/no-such-path", "/experimental/registry", "/experimental/registry/audit")
        withApi {
            flag(true)
            for (path in paths) {
                val answer = send("GET", path, key = null)
                answer.headers[HEADER] shouldBe EXPERIMENTAL
                val body = answer.bodyAsText()
                if (body.startsWith("{")) answer.json()["experimental"].text() shouldBe EXPERIMENTAL
            }
            flag(false).headers[HEADER] shouldBe null
            for (path in paths.filterNot { it.startsWith("/experimental") }) {
                val answer = send("GET", path, key = null)
                answer.headers[HEADER] shouldBe null
                answer.bodyAsText() shouldNotContain "\"experimental\":\""
            }
            send("GET", "/experimental/registry").json()["notice"].text() shouldBe EXPERIMENTAL
        }
    }

    test("a reset turns the mode off and forgets every registration") {
        ready()
        s.reset()
        s.registry.on shouldBe false
        s.registry.registrations().shouldBeEmpty()
        s.registry.bindings().shouldBeEmpty()
    }

    test("the shop's payments still work through the API when the mode is on") {
        val id = block()
        withApi {
            flag(true)
            send("POST", "/reserve/blocks/$id/debits", GROCER_KEY) { put("amount_paise", 100_00) }.json()["result"].text() shouldBe "SUCCESS"
        }
    }

    test("the rest of the switch depends on this package only where docs/experimental-registry.md says") {
        val main = Path.of("src/main/kotlin/dev/agentpe")
        val uses = Files.walk(main).use { files ->
            files.filter { it.extension == "kt" && it.parent == main }.toList().flatMap { file ->
                file.readLines().filter { "experimental." in it || "registry" in it || "agentRegistry" in it }.map { "${file.fileName}: ${it.trim()}" }
            }
        }
        uses shouldContainExactlyInAnyOrder listOf(
            "Api.kt: import dev.agentpe.experimental.agentRegistry",
            "Api.kt: agentRegistry(router, sandbox)",
            "Clock.kt: /** Turn on the experimental agent registry (rules/experimental). */",
            "Clock.kt: val agentRegistry: Boolean = false,",
            "Payments.kt: /** Rules on top of the usual ones, and who bears a loss. The experimental agent registry uses it. */",
            "Sandbox.kt: import dev.agentpe.experimental.RegistryMode",
            "Sandbox.kt: val registry = RegistryMode(store, clock, rules, events, auth, payments, agents)",
        )
    }
})
