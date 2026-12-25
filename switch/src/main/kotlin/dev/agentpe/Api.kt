package dev.agentpe

import dev.agentpe.experimental.agentRegistry
import io.ktor.http.ContentType
import io.ktor.http.HttpStatusCode
import io.ktor.server.application.Application
import io.ktor.server.application.ApplicationCall
import io.ktor.server.application.install
import io.ktor.server.plugins.BadRequestException
import io.ktor.server.plugins.PayloadTooLargeException
import io.ktor.server.plugins.bodylimit.RequestBodyLimit
import io.ktor.server.plugins.ratelimit.RateLimit
import io.ktor.server.plugins.statuspages.StatusPages
import io.ktor.server.request.httpMethod
import io.ktor.server.request.path
import io.ktor.server.request.receiveText
import io.ktor.server.response.header
import io.ktor.server.response.respondText
import io.ktor.server.routing.Route
import io.ktor.server.routing.get
import io.ktor.server.routing.post
import io.ktor.server.routing.put
import io.ktor.server.routing.routing
import io.ktor.server.sse.SSE
import io.ktor.server.sse.sse
import io.ktor.sse.ServerSentEvent
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext
import kotlinx.serialization.Serializable
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNamingStrategy
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.decodeFromJsonElement
import kotlinx.serialization.json.encodeToJsonElement
import org.slf4j.LoggerFactory
import java.time.Duration
import java.time.Instant
import java.time.format.DateTimeParseException
import java.time.LocalDate
import kotlin.time.Duration.Companion.minutes

val AppJson = Json {
    namingStrategy = JsonNamingStrategy.SnakeCase
    encodeDefaults = true
    explicitNulls = false
}

const val NOTICE = "Independent simulator, not affiliated with NPCI or any bank."

@Serializable
data class Health(val status: String, val notice: String, val rules: Int)

@Serializable
data class ClockView(val now: String, val timeZone: String, val frozen: Boolean)

@Serializable
data class SignInBody(val vpa: String, val pin: String)

@Serializable
data class SignInView(val token: String, val user: UserView)

@Serializable
data class PayBody(val payeeVpa: String, val amountPaise: Long, val pin: String, val clientRef: String? = null, val note: String? = null)

@Serializable
data class CollectBody(val payerVpa: String, val amountPaise: Long, val clientRef: String? = null, val note: String? = null, val expiresInMinutes: Long = 30)

@Serializable
data class PinBody(val pin: String)

@Serializable
class EmptyBody

@Serializable
data class RefundBody(val originalTxnId: String, val amountPaise: Long? = null, val note: String? = null)

@Serializable
data class AdvanceBody(val seconds: Long? = null, val to: String? = null)

@Serializable
data class FreezeBody(val frozen: Boolean)

@Serializable
data class BankBody(val up: Boolean)

@Serializable
data class SettleBody(val outcome: String)

@Serializable
data class WebhookBody(val url: String? = null)

@Serializable
data class NewUserBody(val handle: String, val name: String, val mobile: String, val pin: String, val balancePaise: Long, val closedUserGroup: Boolean = false)

@Serializable
data class NewMerchantBody(val handle: String, val name: String, val category: String = "general", val webhookUrl: String? = null, val refundPolicy: String = "manual")

@Serializable
data class NewMerchantView(val merchant: MerchantView, val apiKey: String, val webhookSecret: String)

@Serializable
data class NewAgentBody(val name: String)

@Serializable
data class BlockBody(val merchantVpa: String, val amountPaise: Long, val validDays: Int, val pin: String, val note: String? = null)

@Serializable
data class BlockRequestBody(val merchantVpa: String? = null, val payerVpa: String? = null, val amountPaise: Long, val validDays: Int, val note: String? = null)

@Serializable
data class DebitBody(val amountPaise: Long, val payeeVpa: String? = null, val clientRef: String? = null, val note: String? = null)

@Serializable
data class DeviceKeyBody(val x: String, val y: String)

@Serializable
data class DelegationBody(
    val secondaryType: String,
    /** A payment address for a person, otherwise the ID of one of your agents. */
    val secondary: String,
    val mode: String,
    val pin: String,
    val perTxnLimitPaise: Long? = null,
    val monthlyLimitPaise: Long? = null,
)

@Serializable
data class CirclePayBody(val payeeVpa: String, val amountPaise: Long, val userActionToken: String? = null, val clientRef: String? = null, val note: String? = null)

/** The PIN is needed for a full delegation only. */
@Serializable
data class EndDelegationBody(val pin: String? = null)

@Serializable
data class ApproveBody(val pin: String? = null, val userActionToken: String? = null)

@Serializable
data class RespPayApproval(val msg: String, val result: String, val approval: ApprovalView)

fun approvalReply(approval: ApprovalView) = Reply.ok(RespPayApproval("RespPay", "NEEDS_APPROVAL", approval), 202)

@Serializable
data class MandateBody(
    val merchantVpa: String,
    val maxAmountPaise: Long,
    val amountPaise: Long? = null,
    val frequency: String,
    val startDate: String,
    val endDate: String,
    val pin: String,
    val note: String? = null,
)

@Serializable
data class AmountBody(val amountPaise: Long)

@Serializable
data class RefundRequestBody(val txnId: String, val amountPaise: Long? = null, val reason: String? = null)

@Serializable
data class PaymentTokenBody(val sourceId: String, val payeeVpa: String, val amountPaise: Long)

@Serializable
data class RedeemBody(val token: String, val amountPaise: Long, val clientRef: String? = null, val note: String? = null)

/** The answer to a payment request, named after UPI's response message. */
@Serializable
data class RespPay(val msg: String, val result: String, val transaction: TransactionView, val error: Failure? = null)

fun paymentReply(txn: TransactionView, msg: String = "RespPay"): Reply = when (txn.status) {
    "success", "late_success" -> Reply.ok(RespPay(msg, "SUCCESS", txn))
    "failed", "reversed" -> Reply.ok(RespPay(msg, "FAILURE", txn, txn.failure), 422)
    else -> Reply.ok(RespPay(msg, "PENDING", txn), 202)
}

private fun circleReply(result: CircleResult) = result.transaction?.let { paymentReply(it) } ?: approvalReply(result.approval!!)

/** One API call: who made it and what they sent. */
class Call(val who: Principal?, val body: JsonObject, private val call: ApplicationCall) {
    fun path(name: String): String = call.parameters[name] ?: badRequest("Missing $name.")
    fun query(name: String): String? = call.request.queryParameters[name]
    fun limit(default: Int = 50): Int = (query("limit")?.toIntOrNull() ?: default).coerceIn(1, 200)

    inline fun <reified T> read(): T = try {
        AppJson.decodeFromJsonElement(body)
    } catch (e: SerializationException) {
        // The rest of the message can repeat the request, PIN included.
        badRequest(e.message.orEmpty().lineSequence().first())
    }

    fun user(): String = (who as? Principal.User)?.id ?: denied("a person signed in to the bank app")
    /** The person whose money this is: the signed-in user, or the user an agent acts for. */
    fun owner(): String = (who as? Principal.Agent)?.userId ?: user()
    fun agent(): Principal.Agent = who as? Principal.Agent ?: denied("an agent token")
    fun merchant(): String = (who as? Principal.Merchant)?.id ?: denied("a merchant API key")
    fun admin() { if (who != Principal.Admin) denied("the sandbox admin token") }

    fun denied(needed: String): Nothing =
        if (who == null) throw ApiException(401, Failure("unauthorized", "This call needs $needed.")) else forbidden("This call needs $needed.")
}

class Router(private val sandbox: Sandbox) {
    suspend fun respond(call: ApplicationCall, write: Boolean, needsKey: Boolean, handler: (Call) -> Reply) {
        val text = if (write) call.receiveText() else ""
        val (reply, late) = withContext(Dispatchers.IO) {
            // This thread may have done other work before, such as a debit the scheduler started.
            sandbox.chaos.takeDelay()
            val reply = try {
                answer(call, text, write && needsKey, handler)
            } catch (e: ApiException) {
                Reply.ok(ErrorBody(e.failure), e.status)
            }
            reply to sandbox.chaos.takeDelay()
        }
        delay(late)
        if (reply.replayed) call.response.header("Idempotent-Replayed", "true")
        call.respondText(reply.body.toString(), ContentType.Application.Json, HttpStatusCode.fromValue(reply.status))
    }

    private fun answer(call: ApplicationCall, text: String, needsKey: Boolean, handler: (Call) -> Reply): Reply {
        val token = call.request.headers["Authorization"]?.removePrefix("Bearer ")
        val who = token?.let { sandbox.auth.resolve(it) ?: throw ApiException(401, Failure("unauthorized", "That token is not valid.")) }
        val body = try {
            if (text.isBlank()) JsonObject(emptyMap()) else AppJson.parseToJsonElement(text) as? JsonObject ?: badRequest("Send a JSON object.")
        } catch (_: SerializationException) {
            badRequest("The body is not valid JSON.")
        }
        val request = Call(who, body, call)
        if (!needsKey) return handler(request)
        if (who == null) request.denied("a token")
        val key = call.request.headers["Idempotency-Key"]
        if (key.isNullOrBlank() || key.length > 200) badRequest("Send an Idempotency-Key header.", "idempotency_key_required")
        val fingerprint = sha256Hex("${call.request.httpMethod.value} ${call.request.path()} ${JsonObject(body - "pin")}")
        return sandbox.idempotency.run(who, key, fingerprint) { handler(request) }
    }

    fun read(route: Route, path: String, handler: (Call) -> Reply) = route.get(path) { respond(call, write = false, needsKey = false, handler) }
    fun write(route: Route, path: String, needsKey: Boolean = true, handler: (Call) -> Reply) = route.post(path) { respond(call, write = true, needsKey, handler) }
    fun replace(route: Route, path: String, handler: (Call) -> Reply) = route.put(path) { respond(call, write = true, needsKey = true, handler) }
}

private val log = LoggerFactory.getLogger("dev.agentpe.Api")
private const val MAX_BODY_BYTES = 64 * 1024L

fun Application.switchModule(sandbox: Sandbox, limit: RequestLimit? = null) {
    install(SSE)
    install(RequestBodyLimit) { bodyLimit { MAX_BODY_BYTES } }
    if (limit != null) {
        install(RateLimit) {
            global {
                rateLimiter(limit.perMinute, 1.minutes)
                requestKey { it.request.headers[limit.header].orEmpty() }
                requestWeight { _, visitor -> if (visitor == "") 0 else 1 }
            }
        }
    }
    install(StatusPages) {
        exception<BadRequestException> { call, _ -> call.respondError(400, Failure("invalid_request", "The request could not be read.")) }
        exception<PayloadTooLargeException> { call, _ -> call.respondError(413, Failure("too_large", "The request is too large.")) }
        exception<Throwable> { call, cause ->
            log.error("Unexpected error on ${call.request.path()}", cause)
            call.respondError(500, Failure("internal_error", "Something went wrong in the simulator."))
        }
        status(HttpStatusCode.TooManyRequests) { call, _ ->
            call.respondError(429, Failure("too_many_requests", "Too many requests. Wait a minute, or run your own sandbox."))
        }
        status(HttpStatusCode.NotFound) {
            // An answer with a body already says what is missing.
            if (content.contentType == null) call.respondError(404, Failure("not_found", "No such path."))
        }
    }
    val router = Router(sandbox)
    routing {
        coreRoutes(router, sandbox)
        reserveRoutes(router, sandbox)
        circleRoutes(router, sandbox)
        autopayRoutes(router, sandbox)
        refundRoutes(router, sandbox)
        tokenRoutes(router, sandbox)
        simRoutes(router, sandbox)
        chaosRoutes(router, sandbox)
    }
    agentRegistry(router, sandbox)
}

private suspend fun ApplicationCall.respondError(status: Int, failure: Failure) =
    respondText(AppJson.encodeToString(ErrorBody(failure)), ContentType.Application.Json, HttpStatusCode.fromValue(status))

private fun Route.coreRoutes(on: Router, s: Sandbox) {
    fun lookUp(c: Call, sourceId: String? = null, userId: String? = null): List<TransactionView> {
        val reference = c.query("client_ref")
        val found = s.payments.list(c.limit(), reference, userId, sourceId)
        if (reference != null) s.chaos.onStatusCheck(c.who, found.map { it.id })
        return found
    }

    on.read(this, "/healthz") { Reply.ok(Health("ok", NOTICE, s.rules.rules.size)) }
    on.read(this, "/rules") { Reply.ok(s.rules.rules.values.toList()) }

    // Signing in creates a session and moves nothing, so it takes no idempotency key.
    on.write(this, "/auth/sign-in", needsKey = false) { c ->
        val body = c.read<SignInBody>()
        val (token, userId) = s.auth.signIn(body.vpa, body.pin)
        Reply.ok(SignInView(token, s.people.user(userId)))
    }
    on.read(this, "/me") { c -> Reply.ok(s.people.user(c.user())) }
    on.read(this, "/me/merchant") { c -> val id = c.merchant(); Reply.ok(s.people.merchants().first { it.id == id }) }
    on.read(this, "/me/transactions") { c -> Reply.ok(lookUp(c, userId = c.owner())) }
    on.read(this, "/me/collects") { c -> Reply.ok(s.payments.collectsFor(c.user())) }

    on.write(this, "/upi/ReqPay") { c ->
        val b = c.read<PayBody>()
        paymentReply(s.payments.pay(c.user(), b.payeeVpa, b.amountPaise, b.pin, b.clientRef, b.note))
    }
    on.write(this, "/upi/ReqCollect") { c ->
        val b = c.read<CollectBody>()
        val (type, id) = when (val who = c.who) {
            is Principal.Merchant -> "merchant" to who.id
            is Principal.User -> "user" to who.id
            else -> c.denied("a merchant API key or a person signed in to the bank app")
        }
        Reply.ok(s.payments.requestCollect(type, id, b.payerVpa, b.amountPaise, b.clientRef, b.note, b.expiresInMinutes), 201)
    }
    on.read(this, "/upi/collects/{id}") { c -> Reply.ok(s.payments.collect(c.path("id"))) }
    on.write(this, "/upi/collects/{id}/approve") { c -> paymentReply(s.payments.approveCollect(c.user(), c.path("id"), c.read<PinBody>().pin)) }
    on.write(this, "/upi/collects/{id}/decline") { c -> Reply.ok(s.payments.declineCollect(c.user(), c.path("id"))) }
    on.write(this, "/upi/ReqRefund") { c ->
        val b = c.read<RefundBody>()
        paymentReply(s.payments.refund(c.merchant(), b.originalTxnId, b.amountPaise, b.note), "RespRefund")
    }
    on.read(this, "/upi/ReqChkTxn/{id}") { c ->
        val txn = s.payments.view(c.path("id")).also { s.chaos.onStatusCheck(c.who, listOf(it.id)) }
        // A status check that finds a failed payment has itself succeeded.
        Reply.ok(paymentReply(txn, "RespChkTxn").body)
    }

    on.read(this, "/transactions") { c -> Reply.ok(lookUp(c, c.query("source_id"))) }
    on.read(this, "/transactions/{id}") { c -> Reply.ok(s.payments.view(c.path("id")).also { s.chaos.onStatusCheck(c.who, listOf(it.id)) }) }
    on.read(this, "/transactions/{id}/events") { c -> Reply.ok(s.events.forTransaction(c.path("id"))) }
    on.read(this, "/transactions/{id}/journals") { c -> Reply.ok(s.ledger.journals(txnId = c.path("id"))) }
    on.read(this, "/events") { c ->
        Reply.ok(c.query("after")?.toLongOrNull()?.let { s.events.after(it, limit = c.limit()) } ?: s.events.recent(c.limit()))
    }
    on.read(this, "/entities/{id}/events") { c -> Reply.ok(s.events.forEntity(c.path("id"))) }
    on.read(this, "/ledger/journals") { c -> Reply.ok(s.ledger.journals(limit = c.limit())) }
    on.read(this, "/ledger/verify") { Reply.ok(s.ledger.verify()) }

    /** Live events. Someone signed in to the bank app sees only their own. */
    sse("/events/stream") {
        val token = call.request.headers["Authorization"]?.removePrefix("Bearer ")
        val who = token?.let { withContext(Dispatchers.IO) { s.auth.resolve(it) } }
        val userId = (who as? Principal.User)?.id
        var last = call.request.headers["Last-Event-ID"]?.toLongOrNull()
            ?: call.request.queryParameters["after"]?.toLongOrNull()
            ?: withContext(Dispatchers.IO) { s.events.lastId() }
        send(ServerSentEvent(comments = "connected"))
        var quiet = 0
        while (true) {
            val batch = withContext(Dispatchers.IO) { s.events.after(last, userId) }
            for (event in batch) {
                send(ServerSentEvent(data = AppJson.encodeToString(event), id = event.id.toString()))
                last = event.id
            }
            quiet = if (batch.isEmpty()) quiet + 1 else 0
            if (quiet == 60) { send(ServerSentEvent(comments = "still here")); quiet = 0 }
            delay(250)
        }
    }
}

private fun Route.reserveRoutes(on: Router, s: Sandbox) {
    on.read(this, "/me/agents") { c -> Reply.ok(s.agents.forUser(c.user())) }
    on.write(this, "/me/agents") { c -> Reply.ok(s.agents.add(c.user(), c.read<NewAgentBody>().name), 201) }
    on.write(this, "/me/agents/{id}/revoke") { c -> Reply.ok(s.agents.revoke(c.user(), c.path("id"))) }

    on.read(this, "/me/blocks") { c -> Reply.ok(s.reserve.list(c.user())) }
    on.read(this, "/reserve/blocks") { c -> Reply.ok(s.reserve.list((c.who as? Principal.Agent)?.userId, c.limit())) }
    on.read(this, "/reserve/blocks/{id}") { c -> Reply.ok(s.reserve.view(c.path("id"))) }
    on.write(this, "/reserve/blocks") { c ->
        val b = c.read<BlockBody>()
        Reply.ok(s.reserve.create(c.user(), b.merchantVpa, b.amountPaise, b.validDays, b.pin, b.note), 201)
    }
    on.write(this, "/reserve/block-requests") { c ->
        val b = c.read<BlockRequestBody>()
        val merchant = c.who as? Principal.Merchant
        val block = if (merchant != null) {
            s.reserve.requestAsMerchant(merchant.id, b.payerVpa ?: badRequest("payer_vpa is required."), b.amountPaise, b.validDays, b.note)
        } else {
            s.reserve.request(c.agent(), b.merchantVpa ?: badRequest("merchant_vpa is required."), b.amountPaise, b.validDays, b.note)
        }
        Reply.ok(block, 201)
    }
    on.write(this, "/reserve/blocks/{id}/approve") { c -> Reply.ok(s.reserve.approve(c.user(), c.path("id"), c.read<PinBody>().pin)) }
    on.write(this, "/reserve/blocks/{id}/decline") { c -> Reply.ok(s.reserve.decline(c.user(), c.path("id"))) }
    on.write(this, "/reserve/blocks/{id}/revoke") { c -> Reply.ok(s.reserve.revoke(c.user(), c.path("id"))) }
    on.write(this, "/reserve/blocks/{id}/debits") { c ->
        val b = c.read<DebitBody>()
        paymentReply(s.reserve.debit(c.path("id"), c.who!!, b.payeeVpa, b.amountPaise, b.clientRef, b.note))
    }
}

private fun Route.circleRoutes(on: Router, s: Sandbox) {
    on.write(this, "/me/device-keys") { c -> val b = c.read<DeviceKeyBody>(); Reply.ok(s.actions.addKey(c.user(), b.x, b.y), 201) }
    on.read(this, "/device-keys/{id}") { c -> Reply.ok(s.actions.view(c.path("id"))) }
    on.read(this, "/me/delegations") { c -> Reply.ok(s.circle.list(primaryId = c.user())) }
    on.read(this, "/me/approvals") { c -> Reply.ok(s.circle.approvalsFor(c.owner(), (c.who as? Principal.Agent)?.id)) }

    on.read(this, "/circle/delegations") { c ->
        // Someone who holds a delegation sees theirs; the dashboard sees all of them.
        val holder = when (val who = c.who) { is Principal.Agent -> who.id; is Principal.User -> who.id; else -> null }
        Reply.ok(s.circle.list(secondaryId = holder, limit = c.limit()))
    }
    on.read(this, "/circle/delegations/{id}") { c -> Reply.ok(s.circle.view(c.path("id"))) }
    on.write(this, "/circle/delegations") { c ->
        val b = c.read<DelegationBody>()
        Reply.ok(s.circle.delegate(c.user(), b.secondaryType, b.secondary, b.mode, b.pin, b.perTxnLimitPaise, b.monthlyLimitPaise), 201)
    }
    on.write(this, "/circle/delegations/{id}/revoke") { c -> Reply.ok(s.circle.revoke(c.user(), c.path("id"), c.read<EndDelegationBody>().pin)) }
    on.write(this, "/circle/delegations/{id}/payments") { c ->
        val b = c.read<CirclePayBody>()
        circleReply(s.circle.pay(c.path("id"), c.who!!, b.payeeVpa, b.amountPaise, b.userActionToken, b.clientRef, b.note))
    }
    on.write(this, "/circle/delegations/{id}/action-requests") { c ->
        val b = c.read<CirclePayBody>()
        approvalReply(s.circle.requestAction(c.path("id"), c.who!!, b.payeeVpa, b.amountPaise, b.clientRef, b.note))
    }
    on.read(this, "/circle/approvals/{id}") { c -> Reply.ok(s.circle.approval(c.path("id"))) }
    on.write(this, "/circle/approvals/{id}/approve") { c ->
        val b = c.read<ApproveBody>()
        paymentReply(s.circle.approve(c.user(), c.path("id"), b.pin, b.userActionToken))
    }
    on.write(this, "/circle/approvals/{id}/decline") { c -> Reply.ok(s.circle.decline(c.user(), c.path("id"))) }
}

private fun Route.autopayRoutes(on: Router, s: Sandbox) {
    fun date(text: String, name: String) =
        try { LocalDate.parse(text) } catch (_: DateTimeParseException) { badRequest("$name must be a date like 2026-01-31.") }

    on.read(this, "/me/mandates") { c -> Reply.ok(s.autopay.list(c.user())) }
    on.read(this, "/autopay/mandates") { c -> Reply.ok(s.autopay.list(limit = c.limit())) }
    on.read(this, "/autopay/mandates/{id}") { c -> Reply.ok(s.autopay.view(c.path("id"))) }
    on.read(this, "/autopay/mandates/{id}/debits") { c -> Reply.ok(s.autopay.debits(c.path("id"), c.limit())) }
    on.write(this, "/autopay/mandates") { c ->
        val b = c.read<MandateBody>()
        val mandate = s.autopay.create(c.user(), b.merchantVpa, b.maxAmountPaise, b.amountPaise, b.frequency, date(b.startDate, "start_date"), date(b.endDate, "end_date"), b.pin, b.note)
        Reply.ok(mandate, 201)
    }
    on.write(this, "/autopay/mandates/{id}/pause") { c -> Reply.ok(s.autopay.pause(c.user(), c.path("id"), c.read<PinBody>().pin)) }
    on.write(this, "/autopay/mandates/{id}/resume") { c -> Reply.ok(s.autopay.resume(c.user(), c.path("id"), c.read<PinBody>().pin)) }
    on.write(this, "/autopay/mandates/{id}/revoke") { c -> Reply.ok(s.autopay.revoke(c.user(), c.path("id"), c.read<PinBody>().pin)) }
    on.write(this, "/autopay/mandates/{id}/next-amount") { c -> Reply.ok(s.autopay.setNextAmount(c.merchant(), c.path("id"), c.read<AmountBody>().amountPaise)) }
    on.write(this, "/autopay/debits/{id}/approve") { c -> Reply.ok(s.autopay.approveDebit(c.user(), c.path("id"), c.read<PinBody>().pin)) }
}

private fun Route.tokenRoutes(on: Router, s: Sandbox) {
    on.write(this, "/payment-tokens") { c ->
        val b = c.read<PaymentTokenBody>()
        Reply.ok(s.tokens.create(c.agent(), b.sourceId, b.payeeVpa, b.amountPaise), 201)
    }
    on.write(this, "/payment-tokens/redeem") { c ->
        val b = c.read<RedeemBody>()
        circleReply(s.tokens.redeem(c.merchant(), b.token, b.amountPaise, b.clientRef, b.note))
    }
}

private fun Route.refundRoutes(on: Router, s: Sandbox) {
    on.read(this, "/refund-requests") { c ->
        val merchantId = (c.who as? Principal.Merchant)?.id
        Reply.ok(s.refunds.list(if (merchantId == null) c.owner() else null, merchantId, c.limit()))
    }
    on.read(this, "/refund-requests/{id}") { c -> Reply.ok(s.refunds.view(c.path("id"))) }
    on.write(this, "/refund-requests") { c ->
        val b = c.read<RefundRequestBody>()
        val (by, actor) = (c.who as? Principal.Agent)?.let { "agent" to it.id } ?: ("user" to c.user())
        Reply.ok(s.refunds.request(c.owner(), by, actor, b.txnId, b.amountPaise, b.reason), 201)
    }
    on.write(this, "/refund-requests/{id}/accept") { c -> Reply.ok(s.refunds.accept(c.merchant(), c.path("id"))) }
    on.write(this, "/refund-requests/{id}/decline") { c -> Reply.ok(s.refunds.decline(c.merchant(), c.path("id"))) }
}

private fun Route.simRoutes(on: Router, s: Sandbox) {
    fun clock() = ClockView(s.clock.now().toString(), IST.id, s.clock.frozen)

    on.read(this, "/sim/clock") { Reply.ok(clock()) }
    on.write(this, "/sim/clock/advance") { c ->
        c.admin()
        val b = c.read<AdvanceBody>()
        val target = when {
            b.seconds != null -> s.clock.now().plus(Duration.ofSeconds(b.seconds))
            b.to != null -> try { Instant.parse(b.to) } catch (_: DateTimeParseException) { badRequest("to must look like 2026-01-31T18:30:00Z.") }
            else -> badRequest("Send seconds or to.")
        }
        if (target > s.clock.now().plus(Duration.ofDays(3660))) badRequest("The clock can move at most 10 years at a time.")
        s.scheduler.advanceTo(target)
        Reply.ok(clock())
    }
    on.write(this, "/sim/clock/freeze") { c -> c.admin(); s.clock.freeze(c.read<FreezeBody>().frozen); Reply.ok(clock()) }
    on.read(this, "/sim/flags") { Reply.ok(s.clock.flags) }
    on.replace(this, "/sim/flags") { c ->
        c.admin()
        // Only the switches that were sent change.
        val current = AppJson.parseToJsonElement(AppJson.encodeToString(s.clock.flags)) as JsonObject
        val next = try { AppJson.decodeFromJsonElement<SimFlags>(JsonObject(current + c.body)) } catch (e: SerializationException) { badRequest(e.message.orEmpty().lineSequence().first()) }
        s.clock.setFlags(next)
        s.events.append("sim.flags", EventLog.SANDBOX, "flags", AppJson.encodeToJsonElement(next))
        Reply.ok(next)
    }
    on.read(this, "/sim/users") { Reply.ok(s.people.users()) }
    on.write(this, "/sim/users") { c ->
        c.admin()
        val b = c.read<NewUserBody>()
        Reply.ok(s.people.addUser(b.handle, b.name, b.mobile, b.pin, b.balancePaise, closedUserGroup = b.closedUserGroup), 201)
    }
    on.read(this, "/sim/merchants") { Reply.ok(s.people.merchants()) }
    on.write(this, "/sim/merchants") { c ->
        c.admin()
        val b = c.read<NewMerchantBody>()
        val key = newSecret("mk_")
        val secret = newSecret("whsec_")
        Reply.ok(NewMerchantView(s.people.addMerchant(b.handle, b.name, b.category, key, secret, b.webhookUrl, refundPolicy = b.refundPolicy), key, secret), 201)
    }
    on.replace(this, "/sim/merchants/{id}/webhook") { c -> c.admin(); Reply.ok(s.people.setWebhook(c.path("id"), c.read<WebhookBody>().url)) }
    on.read(this, "/sim/banks") { Reply.ok(s.people.banks()) }
    on.replace(this, "/sim/banks/{id}") { c -> c.admin(); Reply.ok(s.people.setBankUp(c.path("id"), c.read<BankBody>().up)) }
    on.write(this, "/sim/transactions/{id}/settle") { c -> c.admin(); Reply.ok(s.payments.finish(c.path("id"), c.read<SettleBody>().outcome)) }
    // Resetting removes the idempotency keys as well, so it cannot take one.
    on.write(this, "/sim/reset", needsKey = false) { c -> c.admin(); s.reset(); Reply.ok(clock()) }
}

private fun Route.chaosRoutes(on: Router, s: Sandbox) {
    on.read(this, "/sim/chaos/runs") { c -> Reply.ok(s.chaos.list(c.limit(20))) }
    on.read(this, "/sim/chaos/runs/{id}") { c -> Reply.ok(s.chaos.view(c.path("id"))) }
    on.write(this, "/sim/chaos/runs") { c -> c.admin(); Reply.ok(s.chaos.start(c.read<ChaosBody>()), 201) }
    on.write(this, "/sim/chaos/runs/{id}/stop") { c -> c.admin(); Reply.ok(s.chaos.stop(c.path("id"))) }
}
