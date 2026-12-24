package dev.agentpe

import io.kotest.core.spec.style.FunSpec
import io.kotest.matchers.shouldBe
import io.ktor.client.HttpClient
import io.ktor.client.request.header
import io.ktor.client.request.request
import io.ktor.client.request.setBody
import io.ktor.client.statement.HttpResponse
import io.ktor.client.statement.bodyAsText
import io.ktor.http.HttpMethod
import io.ktor.server.testing.testApplication
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonObjectBuilder
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonObject
import java.nio.file.Path
import java.time.Instant

val rulesDir: Path = Path.of(System.getenv("RULES_DIR") ?: "../rules")
val testRules: Rulebook by lazy { Rulebook.load(rulesDir) }

val testConfig = Config.fromEnv(
    mapOf(
        "DATABASE_URL" to (System.getenv("TEST_DATABASE_URL") ?: "jdbc:postgresql://localhost:5432/agentpe_test"),
        "RULES_DIR" to rulesDir.toString(),
    ),
)

/** One sandbox for the whole test run; each test starts from the seed data with the clock stopped. */
val testSandbox: Sandbox by lazy { Sandbox(testConfig, testRules) }

/** 10 January 2026, 12:00 IST: well away from midnight and month ends. */
val START: Instant = Instant.parse("2026-01-10T06:30:00Z")

fun Sandbox.fresh(at: Instant = START) {
    reset()
    clock.freeze(true)
    clock.set(at)
}

const val ADITYA = "usr_aditya"
const val ADITYA_2 = "usr_aditya2"
const val GROCER = "demo-grocer@agentpe"
const val GROCER_ID = "mer_demo-grocer"
const val GROCER_KEY = "mk_sandbox_demo_grocer"
const val OTHER = "other-shop@agentpe"

fun Sandbox.shouldBalance() = ledger.verify().problems shouldBe emptyList()

abstract class SandboxSpec(body: SandboxSpec.() -> Unit) : FunSpec() {
    val s get() = testSandbox

    init {
        beforeTest { s.fresh() }
        afterTest { s.shouldBalance() }
        body()
    }
}

/** Calls the HTTP API the way a client would. */
class Api(val http: HttpClient) {
    private var keys = 0

    suspend fun send(method: String, path: String, token: String? = null, key: String? = "key-${++keys}", body: (JsonObjectBuilder.() -> Unit)? = null): HttpResponse =
        http.request(path) {
            this.method = HttpMethod.parse(method)
            if (token != null) header("Authorization", "Bearer $token")
            if (key != null) header("Idempotency-Key", key)
            if (body != null) setBody(json(body).toString())
        }

    suspend fun signIn(name: String, pin: String): String =
        send("POST", "/auth/sign-in") { put("vpa", JsonPrimitive("$name@agentpe")); put("pin", JsonPrimitive(pin)) }.json()["token"].text()
}

suspend fun HttpResponse.bodyText(): String = bodyAsText()
suspend fun HttpResponse.json(): JsonObject = AppJson.parseToJsonElement(bodyAsText()).jsonObject
fun JsonElement?.text(): String = (this as JsonPrimitive).content
operator fun JsonElement?.get(name: String): JsonElement? = (this as? JsonObject)?.get(name)

fun withApi(limit: RequestLimit? = null, block: suspend Api.() -> Unit) = testApplication {
    application { switchModule(testSandbox, limit) }
    Api(client).block()
}
