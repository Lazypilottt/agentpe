package dev.agentpe

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.put
import org.jetbrains.exposed.v1.core.SortOrder
import org.jetbrains.exposed.v1.core.and
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.core.lessEq
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update
import java.net.URI
import java.net.http.HttpClient
import java.net.http.HttpRequest
import java.net.http.HttpResponse
import java.time.Duration
import java.time.Instant
import java.util.HexFormat
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Tells merchants about status changes. Notices are written in the same database transaction as the
 * change and sent afterwards, so a merchant never hears about something that was rolled back.
 */
class Webhooks(private val store: Db, private val clock: SimClock) {
    // Java asks to switch to HTTP/2 by default, and some servers, Next.js among them, drop a request that asks.
    private val http = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).connectTimeout(Duration.ofSeconds(3)).build()

    fun queue(merchantId: String, type: String, data: JsonElement) = store.tx {
        val hasUrl = Merchants.selectAll().where { Merchants.id eq merchantId }.single()[Merchants.webhookUrl] != null
        if (!hasUrl) return@tx
        val eventId = Ids.new("evt")
        val body = json {
            put("id", eventId)
            put("type", type)
            put("created_at", clock.now().toString())
            put("data", data)
        }.toString()
        WebhookDeliveries.insert {
            it[WebhookDeliveries.eventId] = eventId
            it[WebhookDeliveries.merchantId] = merchantId
            it[WebhookDeliveries.type] = type
            it[WebhookDeliveries.body] = body
            it[status] = "pending"
            it[attempts] = 0
            it[wallNextAt] = Instant.now()
        }
    }

    /** How many copies of a payment's notices to send. Chaos mode replaces it. */
    var copies: (txnId: String) -> Int = { 1 }

    /** Sends what is due. Called in a loop by the server. */
    fun deliverDue() {
        val due = store.tx {
            WebhookDeliveries.selectAll()
                .where { (WebhookDeliveries.status eq "pending") and (WebhookDeliveries.wallNextAt lessEq Instant.now()) }
                .orderBy(WebhookDeliveries.id, SortOrder.ASC).limit(20).toList()
        }
        for (row in due) {
            val merchant = store.tx { Merchants.selectAll().where { Merchants.id eq row[WebhookDeliveries.merchantId] }.single() }
            val url = merchant[Merchants.webhookUrl]
            val body = row[WebhookDeliveries.body]
            val error = when (url) {
                null -> "no webhook URL"
                else -> (1..copiesOf(row[WebhookDeliveries.type], body)).map { send(url, merchant[Merchants.webhookSecret], body) }.first()
            }
            val tries = row[WebhookDeliveries.attempts] + 1
            store.tx {
                WebhookDeliveries.update({ WebhookDeliveries.id eq row[WebhookDeliveries.id] }) {
                    it[attempts] = tries
                    it[lastError] = error
                    it[status] = if (error == null) "delivered" else if (tries >= MAX_TRIES) "failed" else "pending"
                    it[wallNextAt] = Instant.now().plusMillis(500L shl tries)
                }
            }
        }
    }

    private fun copiesOf(type: String, body: String): Int {
        if (!type.startsWith("transaction.")) return 1
        val payment = (AppJson.parseToJsonElement(body) as JsonObject)["data"] as JsonObject
        return copies(payment.getValue("id").jsonPrimitive.content)
    }

    private fun send(url: String, secret: String, body: String): String? = try {
        val request = HttpRequest.newBuilder(URI(url)).timeout(Duration.ofSeconds(5))
            .header("Content-Type", "application/json")
            .header(SIGNATURE_HEADER, sign(secret, Instant.now().epochSecond, body))
            .POST(HttpRequest.BodyPublishers.ofString(body)).build()
        val status = http.send(request, HttpResponse.BodyHandlers.discarding()).statusCode()
        if (status in 200..299) null else "HTTP $status"
    } catch (e: Exception) {
        e.javaClass.simpleName
    }

    companion object {
        private const val MAX_TRIES = 6
        const val SIGNATURE_HEADER = "AgentPe-Signature"

        fun sign(secret: String, timestamp: Long, body: String): String {
            val mac = Mac.getInstance("HmacSHA256").apply { init(SecretKeySpec(secret.toByteArray(), "HmacSHA256")) }
            return "t=$timestamp,v1=" + HexFormat.of().formatHex(mac.doFinal("$timestamp.$body".toByteArray()))
        }
    }
}
