package dev.agentpe

import io.kotest.assertions.throwables.shouldThrow
import io.kotest.matchers.shouldBe
import kotlinx.serialization.json.put

class RefundsTest : SandboxSpec({
    fun pay(to: String, amount: Long = 100_00) = s.payments.pay(ADITYA, to, amount, "1111", null, null).id
    fun ask(txn: String, amount: Long? = null, user: String = ADITYA) = s.refunds.request(user, "user", user, txn, amount, "Broken eggs")
    fun balance() = s.people.user(ADITYA).availablePaise

    test("a shop with the auto policy refunds at once") {
        val request = ask(pay(GROCER), 40_00)
        request.status shouldBe "accepted"
        s.payments.view(request.refundTxnId!!).status shouldBe "success"
        balance() shouldBe 49_940_00
    }

    test("other shops accept or decline, once") {
        val txn = pay(OTHER)
        val request = ask(txn)
        request.status shouldBe "requested"
        balance() shouldBe 49_900_00
        shouldThrow<ApiException> { s.refunds.accept(GROCER_ID, request.id) }.status shouldBe 404
        s.refunds.accept("mer_other-shop", request.id).status shouldBe "accepted"
        shouldThrow<ApiException> { s.refunds.decline("mer_other-shop", request.id) }.failure.code shouldBe "not_pending"
        balance() shouldBe 50_000_00

        s.refunds.decline("mer_other-shop", ask(pay(OTHER)).id).status shouldBe "declined"
        balance() shouldBe 49_900_00
    }

    test("two requests cannot return more than was paid") {
        val txn = pay(OTHER)
        val (first, second) = List(2) { ask(txn, 60_00) }
        s.refunds.accept("mer_other-shop", first.id)
        shouldThrow<ApiException> { s.refunds.accept("mer_other-shop", second.id) }.failure.code shouldBe "refund_too_large"
        shouldThrow<ApiException> { ask(txn, 40_01) }.failure.code shouldBe "refund_too_large"
    }

    test("only the payer can ask, and only about a payment to a shop that succeeded") {
        shouldThrow<ApiException> { ask(pay(GROCER), user = ADITYA_2) }.status shouldBe 404
        shouldThrow<ApiException> { ask(pay("aditya2@agentpe")) }.status shouldBe 404
        shouldThrow<ApiException> { ask(pay(GROCER, 90_000_00)) }.failure.code shouldBe "not_refundable"
    }

    test("an agent can ask for its user, and sees only its user's payments") {
        val txn = pay(OTHER)
        s.payments.pay(ADITYA_2, OTHER, 5_00, "2222", null, null)
        withApi {
            val request = send("POST", "/refund-requests", "agent_sandbox_aditya") { put("txn_id", txn) }
            request.status.value shouldBe 201
            request.json()["requested_by"].text() shouldBe "agent"
            val listed = AppJson.decodeFromString<List<TransactionView>>(send("GET", "/me/transactions", "agent_sandbox_aditya").bodyText())
            listed.map { it.id } shouldBe listOf(txn)
            send("GET", "/refund-requests").status.value shouldBe 401
        }
    }
})
