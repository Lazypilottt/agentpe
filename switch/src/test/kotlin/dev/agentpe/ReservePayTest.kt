package dev.agentpe

import io.kotest.assertions.throwables.shouldThrow
import io.kotest.matchers.collections.shouldContainExactly
import io.kotest.matchers.shouldBe
import io.kotest.property.Arb
import io.kotest.property.arbitrary.arbitrary
import io.kotest.property.arbitrary.element
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.list
import io.kotest.property.arbitrary.long
import io.kotest.property.checkAll
import kotlinx.serialization.json.put
import java.time.Duration
import java.util.concurrent.Callable
import java.util.concurrent.Executors

private val grocer = Principal.Merchant(GROCER_ID)
private val helper = Principal.Agent("agt_aditya-helper", ADITYA)

class ReservePayTest : SandboxSpec({
    fun block(amount: Long = 2_000_00, days: Int = 30, to: String = GROCER) = s.reserve.create(ADITYA, to, amount, days, "1111")
    fun debit(id: String, amount: Long, who: Principal = grocer, to: String? = null) = s.reserve.debit(id, who, to, amount, null, null)
    fun aditya() = s.people.user(ADITYA).let { it.availablePaise to it.blockedPaise }
    fun ruleOf(block: () -> Unit) = shouldThrow<ApiException> { block() }.failure.ruleViolation

    test("reserve.block.max_amount: exactly the cap passes, one paisa more fails") {
        val cap = s.rules.paise("reserve.block.max_amount")
        ruleOf { block(cap + 1) } shouldBe "reserve.block.max_amount"
        block(cap).status shouldBe "active"
        aditya() shouldBe (50_000_00 - cap to cap)
    }

    test("reserve.block.max_validity: exactly 90 days passes, 91 fails") {
        val days = s.rules.days("reserve.block.max_validity").toInt()
        ruleOf { block(days = days + 1) } shouldBe "reserve.block.max_validity"
        block(days = days).status shouldBe "active"
    }

    test("reserve.block.one_active_per_merchant: a second block for the same shop fails until the first ends") {
        val first = block()
        ruleOf { block() } shouldBe "reserve.block.one_active_per_merchant"
        block(to = OTHER).status shouldBe "active"
        s.reserve.revoke(ADITYA, first.id)
        block().status shouldBe "active"
    }

    test("two approvals at once still leave one active block") {
        val requests = List(4) { s.reserve.request(helper, GROCER, 100_00, 5, null).id }
        val pool = Executors.newFixedThreadPool(4)
        val results = pool.invokeAll(requests.map { id -> Callable { runCatching { s.reserve.approve(ADITYA, id, "1111") }.isSuccess } }).map { it.get() }
        pool.shutdown()
        results.count { it } shouldBe 1
        s.reserve.list(ADITYA).count { it.status == "active" } shouldBe 1
    }

    test("reserve.block.pin_at_creation: a wrong PIN blocks nothing") {
        shouldThrow<ApiException> { s.reserve.create(ADITYA, GROCER, 100_00, 5, "0000") }.failure.code shouldBe "wrong_pin"
        aditya() shouldBe (50_000_00L to 0L)
    }

    test("reserve.block.p2m_only: money cannot be blocked for a person") {
        ruleOf { block(to = "aditya2@agentpe") } shouldBe "reserve.block.p2m_only"
    }

    test("reserve.debit.no_pin and reserve.debit.within_remaining: many debits without a PIN, never more than what is left") {
        val b = block(1_000_00)
        debit(b.id, 400_00).status shouldBe "success"
        debit(b.id, 599_99).status shouldBe "success"
        debit(b.id, 2).failure?.ruleViolation shouldBe "reserve.debit.within_remaining"
        s.reserve.view(b.id).remainingPaise shouldBe 1
        debit(b.id, 1).status shouldBe "success"
        s.reserve.view(b.id).status shouldBe "exhausted"
        debit(b.id, 1).failure?.code shouldBe "block_exhausted"
        aditya() shouldBe (49_000_00L to 0L)
    }

    test("reserve.debit.merchant_scoped: nobody else can be paid from the block") {
        val b = block()
        debit(b.id, 100_00, Principal.Merchant("mer_other-shop")).failure?.ruleViolation shouldBe "reserve.debit.merchant_scoped"
        debit(b.id, 100_00, helper, OTHER).failure?.ruleViolation shouldBe "reserve.debit.merchant_scoped"
        debit(b.id, 100_00, helper, "aditya2@agentpe").failure?.ruleViolation shouldBe "reserve.debit.merchant_scoped"
        debit(b.id, 100_00, helper, GROCER).status shouldBe "success"
        shouldThrow<ApiException> { debit(b.id, 1, Principal.Agent("agt_x", ADITYA_2), GROCER) }.status shouldBe 404
    }

    test("reserve.block.release_unused: an expired block gives back what is left, at the exact moment") {
        val b = block(1_000_00, days = 2)
        debit(b.id, 300_00)
        s.scheduler.advanceTo(START.plus(Duration.ofDays(2)).minusMillis(1))
        debit(b.id, 100_00).status shouldBe "success"
        s.scheduler.advanceTo(START.plus(Duration.ofDays(2)))
        s.reserve.view(b.id).status shouldBe "expired"
        aditya() shouldBe (49_600_00L to 0L)
        debit(b.id, 1).failure?.code shouldBe "block_expired"
    }

    test("reserve.block.user_revocable: a revoked block stops at once and releases the rest") {
        val b = block(1_000_00)
        debit(b.id, 250_00)
        shouldThrow<ApiException> { s.reserve.revoke(ADITYA_2, b.id) }.status shouldBe 404
        s.reserve.revoke(ADITYA, b.id).status shouldBe "revoked"
        debit(b.id, 1).failure?.ruleViolation shouldBe "reserve.block.user_revocable"
        aditya() shouldBe (49_750_00L to 0L)
        s.events.forEntity(b.id).map { it.type } shouldContainExactly listOf("block.active", "block.revoked")
    }

    test("a debit in progress finishes after a revocation, or comes back to the account if reversed") {
        val b = block(1_000_00)
        s.clock.setFlags(s.clock.flags.copy(holdSettlement = true))
        val first = debit(b.id, 200_00)
        val second = debit(b.id, 300_00)
        s.reserve.revoke(ADITYA, b.id)
        aditya() shouldBe (49_500_00L to 0L)
        s.payments.finish(first.id, "success").status shouldBe "late_success"
        s.payments.finish(second.id, "reverse").status shouldBe "reversed"
        aditya() shouldBe (49_800_00L to 0L)
    }

    test("a reversed debit goes back into an active block") {
        val b = block(1_000_00)
        s.people.setBankUp("bank_monsoon", false)
        debit(b.id, 1_000_00).status shouldBe "reversed"
        s.reserve.view(b.id).let { it.status to it.remainingPaise } shouldBe ("active" to 1_000_00L)
        aditya() shouldBe (49_000_00L to 1_000_00L)
    }

    test("an agent can ask for a block but only the user can approve it") {
        withApi {
            val request = send("POST", "/reserve/block-requests", "agent_sandbox_aditya") { put("merchant_vpa", GROCER); put("amount_paise", 1_500_00); put("valid_days", 7) }.json()
            request["status"].text() shouldBe "requested"
            val path = "/reserve/blocks/${request["id"].text()}"
            aditya() shouldBe (50_000_00L to 0L)
            send("POST", "$path/debits", "agent_sandbox_aditya") { put("amount_paise", 1); put("payee_vpa", GROCER) }.json()["error"]["code"].text() shouldBe "block_requested"
            send("POST", "$path/approve", "agent_sandbox_aditya") { put("pin", "1111") }.status.value shouldBe 403
            send("POST", "$path/approve", signIn("aditya2", "2222")) { put("pin", "2222") }.status.value shouldBe 404
            send("POST", "$path/approve", signIn("aditya", "1111")) { put("pin", "1111") }.json()["status"].text() shouldBe "active"
            send("POST", "$path/debits", GROCER_KEY) { put("amount_paise", 500_00); put("client_ref", "order-1") }.json()["result"].text() shouldBe "SUCCESS"
        }
    }

    test("a request nobody answers lapses") {
        val r = s.reserve.request(helper, GROCER, 100_00, 5, null)
        s.scheduler.advanceTo(START.plus(Duration.ofMinutes(30)))
        s.reserve.view(r.id).status shouldBe "lapsed"
        shouldThrow<ApiException> { s.reserve.approve(ADITYA, r.id, "1111") }.failure.code shouldBe "not_pending"
    }

    test("property: blocked plus available always equals the balance") {
        val step = arbitrary { rs ->
            Triple(
                Arb.element("block", "block_other", "debit", "debit", "debit", "wrong_shop", "revoke", "advance", "hold", "finish", "reverse", "bank").sample(rs).value,
                Arb.long(1L..12_000_00L).sample(rs).value,
                Arb.int(0..500).sample(rs).value,
            )
        }
        checkAll(50, Arb.list(step, 5..40)) { plan ->
            s.fresh()
            val blocks = mutableListOf<String>()
            val txns = mutableListOf<String>()
            for ((action, amount, n) in plan) {
                fun <T> List<T>.pick() = if (isEmpty()) null else this[n % size]
                try {
                    when (action) {
                        "block" -> blocks += block(amount, 1 + n % 90).id
                        "block_other" -> blocks += block(amount, 1 + n % 90, OTHER).id
                        "debit" -> blocks.pick()?.let { b -> val shop = s.reserve.view(b).merchantVpa; txns += debit(b, amount / 3 + 1, helper, shop).id }
                        "wrong_shop" -> blocks.pick()?.let { b -> debit(b, amount, helper, "aditya2@agentpe").status shouldBe "failed" }
                        "revoke" -> blocks.pick()?.let { s.reserve.revoke(ADITYA, it) }
                        "advance" -> s.scheduler.advanceTo(s.clock.now().plus(Duration.ofHours(n.toLong())))
                        "hold" -> s.clock.setFlags(s.clock.flags.copy(holdSettlement = n % 2 == 0))
                        "finish" -> txns.pick()?.let { s.payments.finish(it, "success") }
                        "reverse" -> txns.pick()?.let { s.payments.finish(it, "reverse") }
                        "bank" -> s.people.setBankUp("bank_monsoon", n % 3 != 0)
                    }
                } catch (_: ApiException) {
                }
                // Blocked money equals what active blocks still hold; the rest is available or was paid out.
                s.shouldBalance()
                val paid = s.payments.list(200).filter { it.payerVpa == "aditya@agentpe" && it.status in listOf("pending", "success", "late_success") }.sumOf { it.amountPaise }
                val (available, blocked) = aditya()
                available + blocked shouldBe 50_000_00 - paid
                blocked shouldBe s.reserve.list(ADITYA, 200).sumOf { it.remainingPaise }
            }
        }
    }

    test("a shop can ask its customer for a block, but only for itself") {
        withApi {
            val asked = send("POST", "/reserve/block-requests", "mk_sandbox_demo_grocer") {
                put("payer_vpa", "aditya@agentpe"); put("merchant_vpa", OTHER); put("amount_paise", 500_00); put("valid_days", 7)
            }.json()
            asked["merchant_vpa"].text() shouldBe GROCER
            asked["requested_by"].text() shouldBe "merchant"
            asked["requester_name"].text() shouldBe "Demo Grocer"
            asked["status"].text() shouldBe "requested"
        }
        s.people.user(ADITYA).blockedPaise shouldBe 0
    }
})
