package dev.agentpe.experimental

import dev.agentpe.AppJson
import dev.agentpe.Call
import dev.agentpe.PinBody
import dev.agentpe.Principal
import dev.agentpe.Reply
import dev.agentpe.Router
import dev.agentpe.Sandbox
import dev.agentpe.paymentReply
import io.ktor.http.content.TextContent
import io.ktor.server.application.Application
import io.ktor.server.application.createApplicationPlugin
import io.ktor.server.application.install
import io.ktor.server.routing.routing
import kotlinx.serialization.Serializable

@Serializable
data class RegistryView(val notice: String, val enabled: Boolean, val registrations: List<RegistrationView>, val bindings: List<BindingView>)

@Serializable
data class AuditView(val notice: String, val checks: List<CheckView>)

@Serializable
data class RegistrationReply(val notice: String, val registration: RegistrationView)

@Serializable
data class BindingReply(val notice: String, val binding: BindingView)

@Serializable
data class RegisterBody(val agentId: String, val appId: String? = null)

@Serializable
data class BindBody(val agentId: String, val perPaymentLimitPaise: Long, val monthlyLimitPaise: Long, val pin: String)

@Serializable
data class RegistryPayBody(val payeeVpa: String, val amountPaise: Long, val clientRef: String? = null, val note: String? = null)

fun Application.agentRegistry(on: Router, s: Sandbox) {
    install(notice(s.registry))
    fun Call.agentId() = (who as? Principal.Agent)?.id
    fun Call.userId() = (who as? Principal.User)?.id
    fun registered(view: RegistrationView, status: Int = 200) = Reply.ok(RegistrationReply(EXPERIMENTAL, view), status)
    fun bound(view: BindingView, status: Int = 200) = Reply.ok(BindingReply(EXPERIMENTAL, view), status)

    routing {
        on.read(this, "/experimental/registry") { c ->
            val registry = s.registry
            val (agent, user) = c.agentId() to c.userId()
            Reply.ok(RegistryView(EXPERIMENTAL, registry.on, registry.registrations(agent, user), registry.bindings(agent, user)))
        }
        on.read(this, "/experimental/registry/audit") { c -> Reply.ok(AuditView(EXPERIMENTAL, s.registry.audit(c.agentId(), c.userId(), c.limit()))) }
        on.write(this, "/experimental/registry/agents") { c ->
            c.admin()
            val b = c.read<RegisterBody>()
            registered(s.registry.register(b.agentId, b.appId), 201)
        }
        on.write(this, "/experimental/registry/agents/{id}/withdraw") { c -> c.admin(); registered(s.registry.withdraw(c.path("id"))) }
        on.write(this, "/experimental/registry/bindings") { c ->
            val b = c.read<BindBody>()
            bound(s.registry.bind(c.user(), b.agentId, b.perPaymentLimitPaise, b.monthlyLimitPaise, b.pin), 201)
        }
        on.write(this, "/experimental/registry/bindings/{id}/revoke") { c -> bound(s.registry.unbind(c.user(), c.path("id"))) }
        on.write(this, "/experimental/registry/bindings/{id}/payments") { c ->
            val b = c.read<RegistryPayBody>()
            paymentReply(s.registry.pay(c.agent(), c.path("id"), b.payeeVpa, b.amountPaise, b.clientRef, b.note))
        }
    }
}

/** While the mode is on, every answer of the switch carries the notice, not only those from here. */
private fun notice(registry: RegistryMode) = createApplicationPlugin("ExperimentalNotice") {
    val field = "\"experimental\":${AppJson.encodeToString(EXPERIMENTAL)}"
    onCallRespond { call ->
        // The live event stream has no JSON body, so the header is there for it and for lists.
        if (registry.on) call.response.headers.append("Experimental-Notice", EXPERIMENTAL)
        transformBody { body ->
            if (registry.on && body is TextContent && body.text.startsWith("{")) {
                val rest = body.text.drop(1)
                TextContent("{$field${if (rest == "}") "" else ","}$rest", body.contentType, body.status)
            } else {
                body
            }
        }
    }
}
