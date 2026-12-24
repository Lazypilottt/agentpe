package dev.agentpe

import io.kotest.core.spec.style.FunSpec
import io.kotest.matchers.collections.shouldHaveSize
import io.kotest.matchers.longs.shouldBeGreaterThanOrEqual
import io.kotest.matchers.shouldBe
import io.kotest.property.Arb
import io.kotest.property.arbitrary.arbitrary
import io.kotest.property.arbitrary.element
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.list
import io.kotest.property.arbitrary.long
import io.kotest.property.checkAll
import java.util.concurrent.Callable
import java.util.concurrent.Executors

/** A made-up action. [pick] chooses which earlier payment or request it applies to. */
private data class Step(val action: String, val amount: Long, val pick: Int)

private val steps = Arb.list(
    arbitrary { rs ->
        Step(
            Arb.element("pay", "pay_person", "collect", "approve", "decline", "refund", "payer_bank", "payee_bank", "hold", "finish", "reverse", "replay").sample(rs).value,
            Arb.long(1L..30_000_00L).sample(rs).value,
            Arb.int(0..1000).sample(rs).value,
        )
    },
    5..40,
)

class PaymentsPropertyTest : FunSpec({
    val s = testSandbox

    test("any sequence of payments, collects, refunds and failures keeps the ledger balanced") {
        checkAll(60, steps) { plan ->
            s.fresh()
            val txns = mutableListOf<String>()
            val collects = mutableListOf<String>()
            val replies = mutableListOf<Triple<String, String, Reply>>()
            fun <T> List<T>.pick(n: Int) = if (isEmpty()) null else this[n % size]

            /** Runs through the idempotency layer, as the API does. */
            fun once(key: String, name: String, op: () -> Reply) = s.idempotency.run(Principal.User(ADITYA), key, name, op)

            plan.forEachIndexed { i, step ->
                fun payTo(to: String) = once("k$i", "$to ${step.amount}") { paymentReply(s.payments.pay(ADITYA, to, step.amount, "1111", null, null)) }
                    .also { replies += Triple("k$i", "$to ${step.amount}", it); txns += it.body["transaction"]["id"].text() }
                try {
                    when (step.action) {
                        "pay" -> payTo(GROCER)
                        "pay_person" -> payTo("aditya2@agentpe")
                        "collect" -> collects += s.payments.requestCollect("merchant", GROCER_ID, "aditya@agentpe", step.amount, null, null, 30).id
                        "approve" -> collects.pick(step.pick)?.let { txns += s.payments.approveCollect(ADITYA, it, "1111").id }
                        "decline" -> collects.pick(step.pick)?.let { s.payments.declineCollect(ADITYA, it) }
                        "refund" -> txns.pick(step.pick)?.let { s.payments.refund(GROCER_ID, it, step.amount, null) }
                        "payer_bank" -> s.people.setBankUp("bank_banyan", step.pick % 2 == 0)
                        "payee_bank" -> s.people.setBankUp("bank_monsoon", step.pick % 2 == 0)
                        "hold" -> s.clock.setFlags(s.clock.flags.copy(holdSettlement = step.pick % 2 == 0))
                        "finish" -> txns.pick(step.pick)?.let { s.payments.finish(it, "success") }
                        "reverse" -> txns.pick(step.pick)?.let { s.payments.finish(it, "reverse") }
                        "replay" -> replies.pick(step.pick)?.let { (key, name, first) ->
                            val journals = s.ledger.verify().journals
                            val again = once(key, name) { error("A replay must not run again") }
                            again.body shouldBe first.body
                            s.ledger.verify().journals shouldBe journals
                        }
                    }
                } catch (_: ApiException) {
                    // A refusal is a fine outcome; it must not disturb the ledger.
                }
            }
            s.shouldBalance()
            s.people.users().forEach { it.availablePaise shouldBeGreaterThanOrEqual 0 }
            s.people.merchants().forEach { it.availablePaise shouldBeGreaterThanOrEqual 0 }
        }
    }

    test("the same key sent many times at once pays once") {
        checkAll(10, Arb.long(1L..1_000_00L), Arb.int(2..12)) { amount, copies ->
            s.fresh()
            val pool = Executors.newFixedThreadPool(copies)
            val replies = pool.invokeAll(
                List(copies) {
                    Callable { s.idempotency.run(Principal.User(ADITYA), "same", "pay") { paymentReply(s.payments.pay(ADITYA, GROCER, amount, "1111", null, null)) } }
                },
            ).map { it.get() }
            pool.shutdown()
            replies.map { it.body.toString() }.toSet() shouldHaveSize 1
            replies.count { !it.replayed } shouldBe 1
            s.people.user(ADITYA).availablePaise shouldBe 50_000_00 - amount
            s.shouldBalance()
        }
    }

    test("different payments at once never overdraw the account") {
        checkAll(8, Arb.long(1_000_00L..9_000_00L)) { amount ->
            s.fresh()
            val pool = Executors.newFixedThreadPool(12)
            // Two people pay each other as well, which would deadlock without ordered locks.
            val results = pool.invokeAll(
                List(24) { i ->
                    Callable {
                        if (i % 3 == 0) s.payments.pay(ADITYA_2, "aditya@agentpe", 10_00, "2222", null, null)
                        else s.payments.pay(ADITYA, if (i % 3 == 1) "aditya2@agentpe" else GROCER, amount, "1111", null, null)
                    }
                },
            ).map { it.get() }
            pool.shutdown()
            results.all { it.status == "success" || it.failure?.code == "insufficient_funds" } shouldBe true
            s.people.user(ADITYA).availablePaise shouldBeGreaterThanOrEqual 0
            s.shouldBalance()
        }
    }
})
