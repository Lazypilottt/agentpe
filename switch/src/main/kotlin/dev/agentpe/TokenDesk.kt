package dev.agentpe

import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update
import java.time.Duration

@Serializable
data class PaymentTokenView(val token: String, val payeeVpa: String, val amountPaise: Long, val expiresAt: String)

/**
 * Lets an agent hand a shop the right to take one payment, without giving it the agent's own
 * token. A payment token names the shop and the exact amount and works once. This belongs to the
 * simulator, not to UPI: checkout protocols need something to carry. Every UPI rule is checked
 * when the shop uses it, as for any other payment.
 */
class TokenDesk(
    private val store: Db,
    private val clock: SimClock,
    private val payments: Payments,
    private val reserve: ReservePay,
    private val circle: Circle,
    private val agents: AgentRegistry,
) {
    fun create(agent: Principal.Agent, sourceId: String, payeeVpa: String, amount: Long): PaymentTokenView = store.tx {
        if (amount <= 0) badRequest("The amount must be more than zero.")
        val merchant = payments.party(payeeVpa)
        if (!merchant.isMerchant) badRequest("A payment token can only be for a shop.")
        val isBlock = sourceId.startsWith("blk_")
        val mine = if (isBlock) reserve.view(sourceId).userId == agent.userId else circle.view(sourceId).secondaryId == agent.id
        if (!mine) notFound(if (isBlock) "block" else "delegation")

        val token = Ids.new("ptk") + Ids.new("").drop(1)
        val expires = clock.now().plus(LIFE)
        PaymentTokens.insert {
            it[tokenHash] = sha256Hex(token)
            it[agentId] = agent.id
            it[userId] = agent.userId
            it[sourceType] = if (isBlock) "block" else "delegation"
            it[PaymentTokens.sourceId] = sourceId
            it[merchantId] = merchant.id
            it[PaymentTokens.amount] = amount
            it[expiresAt] = expires
        }
        PaymentTokenView(token, merchant.vpa, amount, expires.toString())
    }

    /** The shop takes the payment. The token is used up even if the payment is then refused. */
    fun redeem(merchantId: String, token: String, amount: Long, clientRef: String?, note: String?): CircleResult = store.tx {
        val row = PaymentTokens.selectAll().where { PaymentTokens.tokenHash eq sha256Hex(token) }.lockRows().firstOrNull()
        if (row == null || row[PaymentTokens.merchantId] != merchantId) notFound("payment token")
        if (!agents.isActive(row[PaymentTokens.agentId])) conflict("agent_revoked", "The user has removed the agent that made this payment token.")
        if (row[PaymentTokens.used]) conflict("token_used", "This payment token was already used.")
        if (row[PaymentTokens.expiresAt] <= clock.now()) conflict("token_expired", "This payment token has expired.")
        if (row[PaymentTokens.amount] != amount) conflict("token_amount", "This payment token is for ${rupees(row[PaymentTokens.amount])}, not ${rupees(amount)}.")
        PaymentTokens.update({ PaymentTokens.tokenHash eq row[PaymentTokens.tokenHash] }) { it[used] = true }

        val agent = Principal.Agent(row[PaymentTokens.agentId], row[PaymentTokens.userId])
        val payee = payments.partyOf("merchant", merchantId).vpa
        val source = row[PaymentTokens.sourceId]
        if (row[PaymentTokens.sourceType] == "block") {
            CircleResult(transaction = reserve.debit(source, agent, payee, amount, clientRef, note))
        } else {
            circle.payOrAsk(source, agent, payee, amount, clientRef, note)
        }
    }

    companion object {
        private val LIFE: Duration = Duration.ofMinutes(15)
    }
}
