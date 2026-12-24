package dev.agentpe

import io.kotest.assertions.throwables.shouldThrow
import io.kotest.matchers.collections.shouldContainExactly
import io.kotest.matchers.shouldBe
import kotlinx.serialization.json.put
import java.time.Instant
import java.time.LocalDate
import java.time.ZonedDateTime

class AutoPayTest : SandboxSpec({
    fun ist(text: String): Instant = ZonedDateTime.parse("$text+05:30[Asia/Kolkata]").toInstant()
    fun day(text: String): LocalDate = LocalDate.parse(text)
    fun mandate(max: Long, start: String = "2026-01-15", end: String = "2026-12-31", every: String = "monthly", to: String = GROCER, amount: Long? = null) =
        s.autopay.create(ADITYA, to, max, amount, every, day(start), day(end), "1111").id
    fun at(text: String) = s.scheduler.advanceTo(ist(text))
    fun debits(id: String) = s.autopay.debits(id, 500).reversed()
    fun statuses(id: String) = debits(id).map { it.status }
    fun balance() = s.people.user(ADITYA).availablePaise
    fun approveLatest(id: String, user: String = ADITYA, pin: String = "1111") = s.autopay.approveDebit(user, debits(id).last().id, pin)
    val insurer = "mer_test-insurer"

    test("a monthly mandate over a simulated year debits twelve times on the right dates") {
        val id = mandate(499_00, start = "2026-01-31", end = "2026-12-31")
        at("2026-01-30T09:00:00")
        approveLatest(id)
        s.scheduler.advanceTo(ist("2027-01-10T00:00:00"))
        debits(id).map { Instant.parse(it.dueAt).istDate().toString() } shouldContainExactly listOf(
            "2026-01-31", "2026-02-28", "2026-03-31", "2026-04-30", "2026-05-31", "2026-06-30",
            "2026-07-31", "2026-08-31", "2026-09-30", "2026-10-31", "2026-11-30", "2026-12-31",
        )
        statuses(id).toSet() shouldBe setOf("executed")
        balance() shouldBe 50_000_00 - 12 * 499_00
        s.autopay.view(id).let { it.status to it.nextDueAt } shouldBe ("completed" to null)
    }

    test("each frequency runs the right number of times in a year") {
        val counts = mapOf("daily" to 365, "weekly" to 53, "monthly" to 12, "quarterly" to 4, "yearly" to 1)
        val ids = counts.keys.associateWith { mandate(1_00, start = "2026-01-12", end = "2027-01-11", every = it) }
        at("2026-01-11T09:00:00")
        ids.values.forEach { approveLatest(it) }
        s.scheduler.advanceTo(ist("2027-01-12T00:00:00"))
        ids.mapValues { (_, id) -> debits(id).count { it.status == "executed" } } shouldBe counts
        // Every debit has its notice a full day earlier.
        ids.values.flatMap(::debits).all { Instant.parse(it.notifiedAt!!).plusSeconds(24 * 3600) <= Instant.parse(it.dueAt) } shouldBe true
        balance() shouldBe 50_000_00 - counts.values.sum() * 1_00L
    }

    test("autopay.pre_debit_notice: the first debit can be exactly 24 hours away, not a millisecond less") {
        at("2026-01-11T09:00:00")
        mandate(100_00, start = "2026-01-12")
        at("2026-01-11T09:00:00.001")
        shouldThrow<ApiException> { mandate(100_00, start = "2026-01-12") }.failure.ruleViolation shouldBe "autopay.pre_debit_notice"
    }

    test("autopay.pre_debit_notice: the notice comes exactly 24 hours before the debit") {
        val id = mandate(100_00)
        at("2026-01-14T08:59:59.999")
        debits(id) shouldBe emptyList()
        at("2026-01-14T09:00:00")
        statuses(id) shouldContainExactly listOf("notified")
        s.events.forEntity(id).last().type shouldBe "mandate_debit.notified"
        approveLatest(id)
        at("2026-01-15T08:59:59.999")
        balance() shouldBe 50_000_00
        at("2026-01-15T09:00:00")
        balance() shouldBe 49_900_00
    }

    test("autopay.first_debit_requires_afa: the first debit waits for the PIN, later ones do not") {
        val id = mandate(100_00)
        at("2026-01-15T09:00:00")
        statuses(id) shouldContainExactly listOf("awaiting_approval")
        balance() shouldBe 50_000_00
        shouldThrow<ApiException> { approveLatest(id, pin = "0000") }.failure.code shouldBe "wrong_pin"
        approveLatest(id).status shouldBe "executed"
        at("2026-02-15T09:00:00")
        statuses(id) shouldContainExactly listOf("executed", "executed")
        balance() shouldBe 49_800_00
    }

    test("autopay.first_debit_requires_afa: if nobody approves the first debit, the next one counts as the first") {
        val id = mandate(100_00)
        at("2026-02-15T09:00:00")
        statuses(id) shouldContainExactly listOf("lapsed", "awaiting_approval")
        balance() shouldBe 50_000_00
    }

    test("autopay.first_debit_requires_afa: a daily mandate asks once, although the second notice goes out before the first debit") {
        val id = mandate(100_00, every = "daily")
        at("2026-01-15T09:00:00")
        debits(id).map { it.status to it.needsApproval } shouldContainExactly listOf("awaiting_approval" to true, "notified" to true)
        s.autopay.approveDebit(ADITYA, debits(id).first().id, "1111")
        debits(id).last().needsApproval shouldBe false
        at("2026-01-16T09:00:00")
        statuses(id) shouldContainExactly listOf("executed", "executed", "notified")
    }

    test("autopay.afa_free_limit: ₹15,000 goes through alone, one paisa more waits for the PIN") {
        val limit = s.rules.paise("autopay.afa_free_limit")
        val free = mandate(limit, amount = 1_00)
        val asks = mandate(limit + 1, to = OTHER, amount = 1_00)
        at("2026-01-14T09:00:00")
        listOf(free, asks).forEach { approveLatest(it) }
        at("2026-01-15T09:00:00")
        s.autopay.setNextAmount(GROCER_ID, free, limit)
        s.autopay.setNextAmount("mer_other-shop", asks, limit + 1)
        at("2026-02-15T09:00:00")
        statuses(free) shouldContainExactly listOf("executed", "executed")
        statuses(asks) shouldContainExactly listOf("executed", "awaiting_approval")
        balance() shouldBe 50_000_00 - 2_00 - limit
        val waiting = debits(asks).last().id
        shouldThrow<ApiException> { s.autopay.approveDebit(ADITYA, waiting, "0000") }.failure.code shouldBe "wrong_pin"
        shouldThrow<ApiException> { s.autopay.approveDebit(ADITYA_2, waiting, "2222") }.status shouldBe 404
        s.autopay.approveDebit(ADITYA, waiting, "1111").status shouldBe "executed"
        shouldThrow<ApiException> { s.autopay.approveDebit(ADITYA, waiting, "1111") }.failure.code shouldBe "not_pending"
        balance() shouldBe 50_000_00 - 2_00 - limit - (limit + 1)
    }

    test("autopay.afa_free_limit_special: insurers can debit ₹1 lakh alone, one paisa more waits") {
        s.people.addUser("rich", "Rich Testuser", "0000000099", "9999", 5_00_000_00)
        val limit = s.rules.paise("autopay.afa_free_limit_special")
        fun insure(max: Long) = s.autopay.create("usr_rich", "test-insurer@agentpe", max, 1_00, "monthly", day("2026-01-15"), day("2026-12-31"), "9999").id
        val free = insure(limit)
        val asks = insure(limit + 1)
        at("2026-01-14T09:00:00")
        listOf(free, asks).forEach { approveLatest(it, "usr_rich", "9999") }
        at("2026-01-15T09:00:00")
        s.autopay.setNextAmount(insurer, free, limit)
        s.autopay.setNextAmount(insurer, asks, limit + 1)
        at("2026-02-15T09:00:00")
        statuses(free) shouldContainExactly listOf("executed", "executed")
        statuses(asks) shouldContainExactly listOf("executed", "awaiting_approval")
        s.people.user("usr_rich").availablePaise shouldBe 5_00_000_00 - 2_00 - limit
    }

    test("a large debit can be approved early, and lapses if nobody approves it") {
        val early = mandate(20_000_00)
        val ignored = mandate(20_000_00, to = OTHER)
        at("2026-01-14T10:00:00")
        s.autopay.approveDebit(ADITYA, debits(early).single().id, "1111").status shouldBe "approved"
        balance() shouldBe 50_000_00
        at("2026-01-15T09:00:00")
        statuses(early) shouldContainExactly listOf("executed")
        at("2026-01-15T09:30:00")
        statuses(ignored) shouldContainExactly listOf("lapsed")
        balance() shouldBe 30_000_00
        // The next one is scheduled as usual.
        at("2026-02-14T09:00:00")
        statuses(ignored) shouldContainExactly listOf("lapsed", "notified")
    }

    test("autopay.payer_operations_require_pin: every step needs the right PIN") {
        shouldThrow<ApiException> { s.autopay.create(ADITYA, GROCER, 100_00, null, "monthly", day("2026-01-15"), day("2026-12-31"), "0000") }.failure.code shouldBe "wrong_pin"
        val id = mandate(100_00)
        for (step in listOf(s.autopay::pause, s.autopay::resume, s.autopay::revoke)) {
            shouldThrow<ApiException> { step(ADITYA, id, "0000") }.failure.code shouldBe "wrong_pin"
            shouldThrow<ApiException> { step(ADITYA_2, id, "2222") }.status shouldBe 404
        }
        s.autopay.view(id).status shouldBe "active"
    }

    test("a paused mandate skips its dates and carries on after resuming") {
        val id = mandate(100_00)
        at("2026-01-14T12:00:00")
        s.autopay.pause(ADITYA, id, "1111")
        // The notice went out before the pause, but nothing is debited.
        at("2026-02-14T12:00:00")
        s.autopay.resume(ADITYA, id, "1111").status shouldBe "active"
        // February's notice was due while paused, so that debit is skipped too. March's is then the first.
        at("2026-03-14T09:00:00")
        approveLatest(id)
        at("2026-03-15T09:00:00")
        statuses(id) shouldContainExactly listOf("skipped", "skipped", "executed")
        balance() shouldBe 49_900_00
    }

    test("pausing and resuming after the notice keeps the debit") {
        val id = mandate(100_00)
        at("2026-01-14T12:00:00")
        approveLatest(id)
        s.autopay.pause(ADITYA, id, "1111")
        s.autopay.resume(ADITYA, id, "1111")
        at("2026-01-15T09:00:00")
        statuses(id) shouldContainExactly listOf("executed")
    }

    test("a revoked mandate never debits again") {
        val id = mandate(100_00)
        at("2026-01-14T12:00:00")
        s.autopay.revoke(ADITYA, id, "1111").status shouldBe "revoked"
        s.scheduler.advanceTo(ist("2027-01-01T00:00:00"))
        statuses(id) shouldContainExactly listOf("cancelled")
        balance() shouldBe 50_000_00
        shouldThrow<ApiException> { s.autopay.resume(ADITYA, id, "1111") }.status shouldBe 409
    }

    test("the merchant can change the next amount within the user's limit, until the notice goes out") {
        val id = mandate(1_000_00, amount = 300_00)
        shouldThrow<ApiException> { s.autopay.setNextAmount(GROCER_ID, id, 1_000_01) }.failure.code shouldBe "over_mandate_limit"
        shouldThrow<ApiException> { s.autopay.setNextAmount("mer_other-shop", id, 1) }.status shouldBe 404
        s.autopay.setNextAmount(GROCER_ID, id, 1_000_00).nextAmountPaise shouldBe 1_000_00
        at("2026-01-14T09:00:00")
        shouldThrow<ApiException> { s.autopay.setNextAmount(GROCER_ID, id, 1_00) }.failure.code shouldBe "already_notified"
        approveLatest(id)
        at("2026-01-15T09:00:00")
        balance() shouldBe 49_000_00
    }

    test("a debit without enough money fails once and the mandate goes on") {
        val id = mandate(14_000_00)
        s.payments.pay(ADITYA, GROCER, 40_000_00, "1111", null, null)
        at("2026-01-14T09:00:00")
        approveLatest(id)
        at("2026-01-15T09:00:00")
        s.payments.view(debits(id).single().txnId!!).failure?.code shouldBe "insufficient_funds"
        s.autopay.view(id).status shouldBe "active"
        balance() shouldBe 10_000_00
    }

    test("the API creates, pauses and lists mandates") {
        withApi {
            val aditya = signIn("aditya", "1111")
            suspend fun create(start: String) = send("POST", "/autopay/mandates", aditya) {
                put("merchant_vpa", GROCER); put("max_amount_paise", 500_00); put("frequency", "weekly"); put("start_date", start); put("end_date", "2026-03-01"); put("pin", "1111")
            }
            create("15/01/2026").status.value shouldBe 400
            create("2026-01-10").json()["error"]["rule_violation"].text() shouldBe "autopay.pre_debit_notice"
            val id = create("2026-01-15").json()["id"].text()
            send("POST", "/autopay/mandates/$id/pause", aditya) { put("pin", "1111") }.json()["status"].text() shouldBe "paused"
            send("POST", "/autopay/mandates/$id/pause", aditya) { put("pin", "1111") }.status.value shouldBe 409
            send("POST", "/autopay/mandates/$id/next-amount", GROCER_KEY) { put("amount_paise", 1_00) }.json()["next_amount_paise"].text() shouldBe "100"
        }
    }
})
