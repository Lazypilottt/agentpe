package dev.agentpe

import com.sun.net.httpserver.HttpServer
import io.kotest.assertions.throwables.shouldThrow
import io.kotest.matchers.collections.shouldBeIn
import io.kotest.matchers.collections.shouldContainExactly
import io.kotest.matchers.longs.shouldBeGreaterThanOrEqual
import io.kotest.matchers.longs.shouldBeLessThan
import io.kotest.matchers.shouldBe
import io.kotest.matchers.shouldNotBe
import io.kotest.property.Arb
import io.kotest.property.arbitrary.arbitrary
import io.kotest.property.arbitrary.element
import io.kotest.property.arbitrary.int
import io.kotest.property.arbitrary.list
import io.kotest.property.arbitrary.long
import io.kotest.property.checkAll
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.put
import java.net.InetSocketAddress
import java.util.concurrent.Callable
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.Executors
import kotlin.system.measureTimeMillis

class ChaosTest : SandboxSpec({
    val helper = Principal.Agent("agt_aditya-helper", ADITYA)
    fun wait(seconds: Long) = s.scheduler.advanceTo(s.clock.now().plusSeconds(seconds))
    fun block(amount: Long = 2_000_00) = s.reserve.create(ADITYA, GROCER, amount, 30, "1111").id
    fun debit(id: String, amount: Long = 100_00) = s.reserve.debit(id, helper, GROCER, amount, null, null)
    fun plan(vararg faults: PlannedFault) = s.chaos.start(ChaosBody(schedule = faults.toList(), responseDelayMs = 400))
    fun aditya() = s.people.user(ADITYA).let { it.availablePaise to it.blockedPaise }

    /** Pays from a block a few times, as a shopping agent would, and notes everything that happened. */
    fun story(): List<String> {
        s.payments.pay(ADITYA, GROCER, 50_00, "1111", null, null)
        wait(1)
        repeat(6) {
            val id = s.reserve.list(ADITYA).firstOrNull { it.status == "active" }?.id ?: block()
            debit(id)
            wait(20)
        }
        wait(600)
        // The IDs are random, so they are left out of the comparison.
        return s.events.after(0, limit = 500).map { "${it.at} ${it.type}" } + "${aditya()}" + s.payments.list(50).map { "${it.kind} ${it.status} ${it.failure?.code}" }
    }

    test("the same seed always gives the same schedule") {
        val first = s.chaos.start(ChaosBody(seed = 42))
        s.chaos.start(ChaosBody(seed = 42)).schedule shouldBe first.schedule
        s.chaos.start(ChaosBody(seed = 43)).schedule shouldNotBe first.schedule
        first.schedule.map { it.fault }.toSet() shouldBe FaultType.entries.toSet()
        // Written down, so that a change which would alter everyone's recorded seeds is noticed.
        first.schedule.take(4) shouldContainExactly GOLDEN
    }

    for (fault in FaultType.entries) {
        test("${fault.wire}: a seed gives the same run every time") {
            val body = ChaosBody(seed = 7, faults = listOf(fault), rate = 0.6)
            val runs = List(2) {
                s.fresh()
                val run = s.chaos.start(body)
                val told = story()
                s.shouldBalance()
                s.chaos.view(run.id).fired.map { it.plan }.toSet() shouldNotBe emptySet<PlannedFault>()
                told to s.chaos.view(run.id).fired.map { it.plan }
            }
            runs[1] shouldBe runs[0]
        }
    }

    test("a recorded run can be replayed on a fresh sandbox") {
        val first = s.chaos.start(ChaosBody(seed = 5, rate = 0.8))
        val told = story()
        s.fresh()
        s.chaos.view(first.id).status shouldBe "stopped"
        val again = s.chaos.start(ChaosBody(replayOf = first.id))
        again.replayOf shouldBe first.id
        again.seed shouldBe 5
        story() shouldBe told
        s.chaos.view(again.id).fired.map { it.plan } shouldBe s.chaos.view(first.id).fired.map { it.plan }
    }

    test("late_success: the payment stays pending, then settles once") {
        val id = block()
        plan(PlannedFault(1, FaultType.LATE_SUCCESS, lastsSeconds = 30))
        val txn = debit(id)
        txn.status shouldBe "pending"
        s.reserve.view(id).remainingPaise shouldBe 1_900_00
        wait(29)
        s.payments.view(txn.id).status shouldBe "pending"
        wait(1)
        s.payments.view(txn.id).status shouldBe "late_success"
        s.people.merchants().single { it.id == GROCER_ID }.availablePaise shouldBe 1_000_00 + 100_00
        debit(id).status shouldBe "success"
        s.events.forTransaction(txn.id).map { it.type } shouldContainExactly
            listOf("transaction.created", "transaction.pending", "chaos.late_success", "transaction.late_success")
    }

    test("late_success: money held when the user revokes the block still settles, and the rest comes back") {
        val id = block()
        plan(PlannedFault(1, FaultType.LATE_SUCCESS, lastsSeconds = 30))
        debit(id)
        s.reserve.revoke(ADITYA, id)
        aditya() shouldBe (50_000_00L - 100_00 to 0L)
        wait(30)
        aditya() shouldBe (50_000_00L - 100_00 to 0L)
    }

    test("bank_down: payments fail while the bank is down and work again afterwards") {
        for (side in listOf("payer", "payee")) {
            s.fresh()
            val id = block()
            plan(PlannedFault(2, FaultType.BANK_DOWN, lastsSeconds = 60, bank = side))
            debit(id).status shouldBe "success"
            val refused = debit(id)
            refused.status shouldBe if (side == "payer") "failed" else "reversed"
            refused.failure!!.code shouldBe "bank_unavailable"
            wait(59)
            debit(id).failure!!.code shouldBe "bank_unavailable"
            wait(1)
            debit(id).status shouldBe "success"
            s.reserve.view(id).usedPaise shouldBe 200_00
        }
    }

    test("block_expiry: the block ends just before the payment and the money comes back") {
        val id = block()
        plan(PlannedFault(2, FaultType.BLOCK_EXPIRY))
        debit(id).status shouldBe "success"
        debit(id).failure!!.code shouldBe "block_expired"
        s.reserve.view(id).status shouldBe "expired"
        aditya() shouldBe (50_000_00L - 100_00 to 0L)
    }

    test("revocation: the user stops a block or a delegation between two payments") {
        val id = block()
        plan(PlannedFault(1, FaultType.REVOCATION), PlannedFault(2, FaultType.REVOCATION))
        debit(id).status shouldBe "success"
        debit(id).failure!!.ruleViolation shouldBe "reserve.block.user_revocable"

        s.clock.setFlags(s.clock.flags.copy(explicitUserAction = false))
        val delegation = s.circle.delegate(ADITYA, "software", helper.id, "full", "1111").id
        wait(24 * 3600)
        s.circle.pay(delegation, helper, GROCER, 10_00, null, null, null).transaction!!.status shouldBe "success"
        s.circle.view(delegation).status shouldBe "revoked"
    }

    test("a fault that cannot apply is skipped, and refused payments do not use up a number") {
        val run = plan(PlannedFault(1, FaultType.BLOCK_EXPIRY), PlannedFault(2, FaultType.LATE_SUCCESS))
        s.payments.pay(ADITYA, GROCER, 1_00_000_01, "1111", null, null).status shouldBe "failed"
        s.payments.pay(ADITYA, GROCER, 10_00, "1111", null, null).status shouldBe "success"
        s.payments.pay(ADITYA, GROCER, 10_00, "1111", null, null).status shouldBe "pending"
        val seen = s.chaos.view(run.id)
        seen.payments shouldBe 2
        seen.fired.map { it.plan.payment } shouldBe listOf(2)
    }

    test("stopping a run lets what it started finish") {
        val run = plan(PlannedFault(1, FaultType.LATE_SUCCESS, lastsSeconds = 30), PlannedFault(2, FaultType.LATE_SUCCESS))
        val held = s.payments.pay(ADITYA, GROCER, 10_00, "1111", null, null)
        s.chaos.stop(run.id).status shouldBe "stopped"
        s.payments.pay(ADITYA, GROCER, 10_00, "1111", null, null).status shouldBe "success"
        wait(30)
        s.payments.view(held.id).status shouldBe "late_success"
    }

    test("duplicate_webhook: the shop gets each notice again, with the same event ID") {
        val received = CopyOnWriteArrayList<String>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/hook") { ex ->
            val notice = AppJson.parseToJsonElement(ex.requestBody.readBytes().decodeToString())
            received += "${notice["id"].text()} ${notice["type"].text()}"
            ex.sendResponseHeaders(204, -1)
            ex.close()
        }
        server.start()
        try {
            s.people.setWebhook(GROCER_ID, "http://127.0.0.1:${server.address.port}/hook")
            plan(PlannedFault(1, FaultType.DUPLICATE_WEBHOOK, copies = 3))
            repeat(2) { s.payments.pay(ADITYA, GROCER, 10_00, "1111", null, null) }
            s.webhooks.deliverDue()
            received.groupingBy { it.substringAfter(" ") }.eachCount() shouldBe mapOf("transaction.pending" to 4, "transaction.success" to 4)
            received.toSet().size shouldBe 4
        } finally {
            server.stop(0)
        }
    }

    test("late answers come late, once: sending the same request again gives the same payment at once") {
        withApi {
            val aditya = signIn("aditya", "1111")
            val body: JsonObjectBuilder.() -> Unit = { put("payee_vpa", GROCER); put("amount_paise", 100_00); put("pin", "1111") }
            plan(PlannedFault(1, FaultType.LATE_SUCCESS), PlannedFault(2, FaultType.SLOW_STATUS, checks = 1))
            measureTimeMillis { send("POST", "/upi/ReqPay", aditya, "k1", body).status.value shouldBe 202 } shouldBeGreaterThanOrEqual 400
            measureTimeMillis { send("POST", "/upi/ReqPay", aditya, "k1", body).headers["Idempotent-Replayed"] shouldBe "true" } shouldBeLessThan 400

            val txn = send("POST", "/upi/ReqPay", aditya, "k2", body).json()["transaction"]["id"].text()
            // The dashboard is never slowed, and does not use up the slow check.
            measureTimeMillis { send("GET", "/transactions/$txn") } shouldBeLessThan 400
            measureTimeMillis { send("GET", "/upi/ReqChkTxn/$txn", aditya).json()["result"].text() shouldBe "SUCCESS" } shouldBeGreaterThanOrEqual 400
            measureTimeMillis { send("GET", "/upi/ReqChkTxn/$txn", aditya) } shouldBeLessThan 400
            s.payments.list(10).size shouldBe 2
        }
    }

    test("only the admin starts and stops runs, and a bad schedule is refused") {
        withApi {
            val aditya = signIn("aditya", "1111")
            val admin = Config.DEV_ADMIN_TOKEN
            send("POST", "/sim/chaos/runs", aditya) { put("seed", 1) }.status.value shouldBe 403
            send("POST", "/sim/chaos/runs", admin) { put("rate", 2) }.status.value shouldBe 400
            send("POST", "/sim/chaos/runs", admin) { put("faults", AppJson.parseToJsonElement("""["no_such_fault"]""")) }.status.value shouldBe 400
            send("POST", "/sim/chaos/runs", admin) { put("schedule", AppJson.parseToJsonElement("""[{"payment":0,"fault":"bank_down"}]""")) }.status.value shouldBe 400
            send("POST", "/sim/chaos/runs", admin) { put("replay_of", "chr_missing") }.status.value shouldBe 404
            val run = send("POST", "/sim/chaos/runs", admin) { put("seed", 1) }
            run.status.value shouldBe 201
            send("POST", "/sim/chaos/runs/${run.json()["id"].text()}/stop", aditya).status.value shouldBe 403
            send("POST", "/sim/chaos/runs/${run.json()["id"].text()}/stop", admin).json()["status"].text() shouldBe "stopped"
        }
    }

    data class Move(val action: String, val amount: Long)
    val moves = Arb.list(
        arbitrary { rs -> Move(Arb.element("pay", "debit", "circle", "refund", "revoke", "wait").sample(rs).value, Arb.long(1L..900_00L).sample(rs).value) },
        10..30,
    )

    test("the ledger stays consistent under every fault, whatever happens around it") {
        checkAll(40, Arb.long(), moves) { seed, plan ->
            s.fresh()
            s.clock.setFlags(s.clock.flags.copy(explicitUserAction = false))
            s.circle.delegate(ADITYA, "software", helper.id, "full", "1111")
            wait(24 * 3600)
            s.chaos.start(ChaosBody(seed = seed, rate = 0.8))
            for (move in plan) {
                try {
                    when (move.action) {
                        "pay" -> s.payments.pay(ADITYA, GROCER, move.amount, "1111", null, null)
                        "debit" -> debit(s.reserve.list(ADITYA).firstOrNull { it.status == "active" }?.id ?: block(1_000_00), move.amount)
                        "circle" -> s.circle.pay(s.circle.list(ADITYA).first().id, helper, GROCER, move.amount, null, null, null)
                        "refund" -> s.payments.list(20).firstOrNull { it.kind != "refund" }?.let { s.payments.refund(GROCER_ID, it.id, move.amount, null) }
                        "revoke" -> s.reserve.list(ADITYA).firstOrNull { it.status == "active" }?.let { s.reserve.revoke(ADITYA, it.id) }
                        "wait" -> wait(move.amount % 60)
                    }
                } catch (_: ApiException) {
                    // A refusal is a fine outcome; it must not disturb the ledger.
                }
                s.shouldBalance()
            }
            wait(600)
            s.shouldBalance()
            s.payments.list(200).none { it.status == "pending" } shouldBe true
            s.people.banks().all { it.up } shouldBe true
        }
    }

    test("payments at the same time each meet their own fault, and nothing deadlocks") {
        checkAll(6, Arb.int(0..1000)) { seed ->
            s.fresh()
            val id = block(10_000_00)
            val run = s.chaos.start(ChaosBody(seed = seed.toLong(), rate = 1.0))
            val pool = Executors.newFixedThreadPool(10)
            val calls = List(20) { i ->
                Callable {
                    s.scheduler.tick()
                    if (i % 2 == 0) debit(id) else s.payments.pay(ADITYA, GROCER, 10_00, "1111", null, null)
                }
            }
            pool.invokeAll(calls).map { it.get() }.forEach { it.status shouldBeIn listOf("success", "pending", "failed", "reversed") }
            pool.shutdown()
            val fired = s.chaos.view(run.id).fired
            fired.map { it.plan.payment }.distinct().size shouldBe fired.size
            s.shouldBalance()
            wait(600)
            s.shouldBalance()
        }
    }
}) {
    companion object {
        val GOLDEN = listOf(
            PlannedFault(6, FaultType.SLOW_STATUS, checks = 1),
            PlannedFault(8, FaultType.BANK_DOWN, lastsSeconds = 92, bank = "payer"),
            PlannedFault(12, FaultType.BLOCK_EXPIRY),
            PlannedFault(13, FaultType.REVOCATION),
        )
    }
}
