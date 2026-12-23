package dev.agentpe

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.encodeToJsonElement
import org.jetbrains.exposed.v1.core.ResultRow
import org.jetbrains.exposed.v1.core.SortOrder
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update

@Serializable
data class RefundRequestView(
    val id: String,
    val status: String,
    val originalTxnId: String,
    val merchantVpa: String,
    val merchantName: String,
    val amountPaise: Long,
    val requestedBy: String,
    val reason: String?,
    val refundTxnId: String?,
    val createdAt: String,
)

/**
 * Asking for money back. Only the shop can refund a payment, so the user or their agent asks and
 * the shop accepts or declines. A shop with the `auto` policy accepts at once.
 */
class Refunds(
    private val store: Db,
    private val clock: SimClock,
    private val events: EventLog,
    private val webhooks: Webhooks,
    private val payments: Payments,
) {
    fun request(userId: String, requestedBy: String, actorId: String, txnId: String, amount: Long?, reason: String?): RefundRequestView = store.tx {
        val original = payments.view(txnId)
        val merchant = payments.party(original.payeeVpa)
        if (payments.party(original.payerVpa).id != userId || !merchant.isMerchant) notFound("payment to a shop")
        val asked = amount ?: (original.amountPaise - original.refundedPaise)
        payments.checkRefundable(original, asked)
        val id = Ids.new("rfr")
        RefundRequests.insert {
            it[RefundRequests.id] = id
            it[status] = RefundRequestStatus.REQUESTED
            it[originalTxnId] = txnId
            it[RefundRequests.userId] = userId
            it[merchantId] = merchant.id
            it[RefundRequests.requestedBy] = requestedBy
            it[RefundRequests.actorId] = actorId
            it[RefundRequests.amount] = asked
            it[RefundRequests.reason] = reason
            it[createdAt] = clock.now()
        }
        log(id)
        val auto = Merchants.selectAll().where { Merchants.id eq merchant.id }.single()[Merchants.refundPolicy] == "auto"
        if (auto) accept(merchant.id, id) else view(id)
    }

    /** If the refund itself fails, the request stays open so the shop can try again. */
    fun accept(merchantId: String, id: String): RefundRequestView = store.tx {
        val row = open(merchantId, id)
        val refund = payments.refund(merchantId, row[RefundRequests.originalTxnId], row[RefundRequests.amount], row[RefundRequests.reason])
        if (refund.failure == null) change(id, RefundRequestStatus.ACCEPTED, refund.id)
        view(id)
    }

    fun decline(merchantId: String, id: String): RefundRequestView = store.tx {
        open(merchantId, id)
        change(id, RefundRequestStatus.DECLINED)
        view(id)
    }

    private fun open(merchantId: String, id: String): ResultRow {
        val row = RefundRequests.selectAll().where { RefundRequests.id eq id }.lockRows().firstOrNull() ?: notFound("refund request")
        if (row[RefundRequests.merchantId] != merchantId) notFound("refund request")
        if (row[RefundRequests.status] != RefundRequestStatus.REQUESTED) conflict("not_pending", "This request has already been answered.")
        return row
    }

    private fun change(id: String, to: RefundRequestStatus, refundTxnId: String? = null) {
        RefundRequestMachine.check(row(id)[RefundRequests.status], to)
        RefundRequests.update({ RefundRequests.id eq id }) {
            it[status] = to
            it[RefundRequests.refundTxnId] = refundTxnId
        }
        log(id)
    }

    private fun log(id: String) {
        val row = row(id)
        val view = view(row)
        val data = AppJson.encodeToJsonElement(view)
        events.append("refund_request.${view.status}", "refund_request", id, data, view.originalTxnId, row[RefundRequests.userId], row[RefundRequests.merchantId])
        webhooks.queue(row[RefundRequests.merchantId], "refund_request.${view.status}", data)
    }

    private fun row(id: String) = RefundRequests.selectAll().where { RefundRequests.id eq id }.firstOrNull() ?: notFound("refund request")

    fun view(id: String): RefundRequestView = store.tx { view(row(id)) }

    fun list(userId: String?, merchantId: String?, limit: Int): List<RefundRequestView> = store.tx {
        val query = RefundRequests.selectAll()
        if (userId != null) query.where { RefundRequests.userId eq userId }
        if (merchantId != null) query.where { RefundRequests.merchantId eq merchantId }
        query.orderBy(RefundRequests.createdAt, SortOrder.DESC).limit(limit).map(::view)
    }

    private fun view(row: ResultRow): RefundRequestView {
        val merchant = payments.partyOf("merchant", row[RefundRequests.merchantId])
        return RefundRequestView(
            row[RefundRequests.id], row[RefundRequests.status].wire, row[RefundRequests.originalTxnId], merchant.vpa, merchant.name,
            row[RefundRequests.amount], row[RefundRequests.requestedBy], row[RefundRequests.reason], row[RefundRequests.refundTxnId], row[RefundRequests.createdAt].toString(),
        )
    }
}
