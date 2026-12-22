package dev.agentpe

import io.ktor.serialization.kotlinx.json.json
import io.ktor.server.application.Application
import io.ktor.server.application.install
import io.ktor.server.plugins.contentnegotiation.ContentNegotiation
import io.ktor.server.response.respond
import io.ktor.server.routing.get
import io.ktor.server.routing.routing
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNamingStrategy

val AppJson = Json {
    namingStrategy = JsonNamingStrategy.SnakeCase
    encodeDefaults = true
    explicitNulls = false
}

const val NOTICE = "Independent simulator, not affiliated with NPCI or any bank."

@Serializable
data class Health(val status: String, val notice: String, val rules: Int)

fun Application.switchModule(rules: Rulebook) {
    install(ContentNegotiation) { json(AppJson) }
    routing {
        get("/healthz") { call.respond(Health("ok", NOTICE, rules.rules.size)) }
    }
}
