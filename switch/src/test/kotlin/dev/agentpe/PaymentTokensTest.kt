package dev.agentpe

import io.kotest.assertions.throwables.shouldThrow
import io.kotest.matchers.shouldBe
import kotlinx.serialization.json.put
import java.time.Duration

class PaymentTokensTest : SandboxSpec({
    val agent = Principal.Agent("agt_aditya-helper", ADITYA)
    fun block() = s.reserve.create(ADITYA, GROCER, 1_000_00, 7, "1111").id
    fun token(source: String, amount: Long = 200_00) = s.tokens.create(agent, source, GROCER, amount).token
    fun redeem(token: String, amount: Long = 200_00, by: String = GROCER_ID) = s.tokens.redeem(by, token, amount, "ord_1", null)

    test("the shop takes exactly one payment of exactly that amount") {
        val id = block()
        val token = token(id)
        shouldThrow<ApiException> { redeem(token, 201_00) }.failure.code shouldBe "token_amount"
        shouldThrow<ApiException> { redeem(token, by = "mer_other-shop") }.status shouldBe 404
        val paid = redeem(token).transaction!!
        paid.status shouldBe "success"
        paid.initiatedBy shouldBe "agent"
        shouldThrow<ApiException> { redeem(token) }.failure.code shouldBe "token_used"
        s.reserve.view(id).remainingPaise shouldBe 800_00
        s.payments.list(10, sourceId = id).size shouldBe 1
    }

    test("the rules are checked when the shop uses the token, not when the agent makes it") {
        val id = block()
        val token = token(id)
        s.reserve.revoke(ADITYA, id)
        redeem(token).transaction!!.failure!!.ruleViolation shouldBe "reserve.block.user_revocable"
    }

    test("a token stops working when the user removes the agent that made it") {
        val id = block()
        val token = token(id)
        s.agents.revoke(ADITYA, agent.id)
        shouldThrow<ApiException> { redeem(token) }.failure.code shouldBe "agent_revoked"
        s.reserve.view(id).remainingPaise shouldBe 1_000_00
    }

    test("a token runs out after 15 minutes") {
        val token = token(block())
        s.scheduler.advanceTo(s.clock.now().plus(Duration.ofMinutes(15)))
        shouldThrow<ApiException> { redeem(token) }.failure.code shouldBe "token_expired"
    }

    test("a token for a delegation asks the user before anything is paid") {
        val id = s.circle.delegate(ADITYA, "software", agent.id, "full", "1111").id
        val result = redeem(token(id))
        result.transaction shouldBe null
        result.approval!!.status shouldBe "pending"
        s.people.user(ADITYA).availablePaise shouldBe 50_000_00
    }

    test("an agent can only offer its own user's money, and only to a shop") {
        val theirs = s.reserve.create(ADITYA_2, GROCER, 500_00, 7, "2222").id
        shouldThrow<ApiException> { token(theirs) }.status shouldBe 404
        shouldThrow<ApiException> { s.tokens.create(agent, block(), "aditya2@agentpe", 1_00) }.status shouldBe 400
        withApi {
            send("POST", "/payment-tokens", "mk_sandbox_demo_grocer") {
                put("source_id", theirs); put("payee_vpa", GROCER); put("amount_paise", 1_00)
            }.status.value shouldBe 403
        }
    }
})
