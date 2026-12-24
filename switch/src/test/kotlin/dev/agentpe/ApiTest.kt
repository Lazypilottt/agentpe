package dev.agentpe

import com.sun.net.httpserver.HttpServer
import io.kotest.assertions.throwables.shouldThrow
import io.kotest.matchers.collections.shouldContainExactly
import io.kotest.matchers.ints.shouldBeGreaterThan
import io.kotest.matchers.shouldBe
import io.kotest.matchers.string.shouldContain
import io.kotest.matchers.string.shouldNotContain
import io.ktor.client.request.get
import io.ktor.client.request.header
import io.ktor.client.statement.bodyAsText
import kotlinx.serialization.json.put
import java.net.InetSocketAddress
import java.util.concurrent.CopyOnWriteArrayList

class ApiTest : SandboxSpec({
    test("health and the rulebook are public") {
        withApi {
            send("GET", "/healthz").bodyAsText() shouldContain "not affiliated"
            send("GET", "/rules").bodyAsText() shouldContain "reserve.block.max_amount"
            send("GET", "/nothing").status.value shouldBe 404
        }
    }

    test("something that does not exist is named in the answer") {
        withApi {
            val aditya = signIn("aditya", "1111")
            suspend fun missing(path: String) = send("GET", path, aditya).json()["error"]["message"].text()
            missing("/nothing") shouldBe "No such path."
            missing("/transactions/txn_nothing") shouldBe "No such transaction."
            missing("/reserve/blocks/blk_nothing") shouldBe "No such block."
        }
    }

    test("a public sandbox limits each visitor, but not the parts of AgentPe behind it") {
        withApi(RequestLimit(3, "Fly-Client-IP")) {
            suspend fun visit(address: String?) = http.get("/healthz") { address?.let { header("Fly-Client-IP", it) } }
            repeat(3) { visit("203.0.113.1").status.value shouldBe 200 }
            val refused = visit("203.0.113.1")
            refused.status.value shouldBe 429
            refused.headers["Retry-After"]!!.toInt() shouldBeGreaterThan 0
            refused.json()["error"]["code"].text() shouldBe "too_many_requests"
            visit("203.0.113.2").status.value shouldBe 200
            repeat(10) { visit(null).status.value shouldBe 200 }
        }
    }

    test("the request limit needs both of its settings") {
        RequestLimit.fromEnv(emptyMap()) shouldBe null
        RequestLimit.fromEnv(mapOf("RATE_LIMIT_PER_MINUTE" to "60", "CLIENT_IP_HEADER" to "Fly-Client-IP")) shouldBe RequestLimit(60, "Fly-Client-IP")
        shouldThrow<IllegalArgumentException> { RequestLimit.fromEnv(mapOf("RATE_LIMIT_PER_MINUTE" to "60")) }
    }

    test("a request that is too large is refused before it is read") {
        withApi {
            val answer = send("POST", "/auth/sign-in", null) { put("vpa", "x".repeat(70_000)); put("pin", "1111") }
            answer.status.value shouldBe 413
            answer.json()["error"]["code"].text() shouldBe "too_large"
        }
    }

    test("paying needs a signed-in person and an idempotency key") {
        withApi {
            val aditya = signIn("aditya", "1111")
            val body: kotlinx.serialization.json.JsonObjectBuilder.() -> Unit = { put("payee_vpa", GROCER); put("amount_paise", 100_00); put("pin", "1111") }
            send("POST", "/upi/ReqPay", body = body).status.value shouldBe 401
            send("POST", "/upi/ReqPay", GROCER_KEY, body = body).status.value shouldBe 403
            send("POST", "/upi/ReqPay", aditya, key = null, body = body).json()["error"]["code"].text() shouldBe "idempotency_key_required"
            val first = send("POST", "/upi/ReqPay", aditya, "k1", body)
            first.status.value shouldBe 200
            first.json()["msg"].text() shouldBe "RespPay"
            val again = send("POST", "/upi/ReqPay", aditya, "k1", body)
            again.bodyAsText() shouldBe first.bodyAsText()
            again.headers["Idempotent-Replayed"] shouldBe "true"
            send("POST", "/upi/ReqPay", aditya, "k1") { put("payee_vpa", GROCER); put("amount_paise", 5); put("pin", "1111") }.status.value shouldBe 409
            send("GET", "/upi/ReqChkTxn/${first.json()["transaction"]["id"].text()}").json()["result"].text() shouldBe "SUCCESS"
        }
    }

    test("a refusal names its rule and is replayed as a refusal") {
        withApi {
            val aditya = signIn("aditya", "1111")
            suspend fun tooMuch() = send("POST", "/upi/ReqPay", aditya, "big") { put("payee_vpa", GROCER); put("amount_paise", 1_00_000_01); put("pin", "1111") }
            val first = tooMuch()
            first.status.value shouldBe 422
            first.json()["error"]["rule_violation"].text() shouldBe "upi.per_txn_cap"
            tooMuch().bodyAsText() shouldBe first.bodyAsText()
        }
    }

    test("bad input gets a clear error that never repeats the PIN") {
        withApi {
            val aditya = signIn("aditya", "1111")
            for (amount in listOf("1.5", "\"ten\"", "1e999")) {
                val r = send("POST", "/upi/ReqPay", aditya) { put("payee_vpa", GROCER); put("amount_paise", AppJson.parseToJsonElement(amount)); put("pin", "987654") }
                r.status.value shouldBe 400
                r.bodyAsText() shouldNotContain "987654"
            }
            send("POST", "/upi/ReqPay", aditya) { put("payee_vpa", GROCER); put("amount_paise", -5); put("pin", "1111") }.status.value shouldBe 400
        }
    }

    test("only the admin token controls the sandbox") {
        withApi {
            val aditya = signIn("aditya", "1111")
            send("POST", "/sim/clock/advance", aditya) { put("seconds", 60) }.status.value shouldBe 403
            send("POST", "/sim/clock/advance", Config.DEV_ADMIN_TOKEN) { put("seconds", 60) }.json()["now"].text() shouldBe "2026-01-10T06:31:00Z"
            send("POST", "/sim/clock/advance", Config.DEV_ADMIN_TOKEN) { put("to", "2020-01-01T00:00:00Z") }.status.value shouldBe 400
            send("PUT", "/sim/flags", Config.DEV_ADMIN_TOKEN) { put("hold_settlement", true) }.json()["hold_settlement"].text() shouldBe "true"
            send("PUT", "/sim/flags", Config.DEV_ADMIN_TOKEN) { put("no_such_flag", true) }.status.value shouldBe 400
        }
    }

    test("merchants get signed webhooks in order") {
        val received = CopyOnWriteArrayList<Pair<String, String>>()
        val server = HttpServer.create(InetSocketAddress("127.0.0.1", 0), 0)
        server.createContext("/hook") { ex ->
            // Next.js, which the demo store runs on, drops a request that asks for another protocol.
            if ("Upgrade" in ex.requestHeaders) return@createContext ex.close()
            received += ex.requestHeaders.getFirst(Webhooks.SIGNATURE_HEADER) to ex.requestBody.readBytes().decodeToString()
            ex.sendResponseHeaders(204, -1)
            ex.close()
        }
        server.start()
        try {
            s.people.setWebhook(GROCER_ID, "http://127.0.0.1:${server.address.port}/hook")
            s.payments.pay(ADITYA, GROCER, 10_00, "1111", "order-7", null)
            s.webhooks.deliverDue()
            received.map { AppJson.parseToJsonElement(it.second)["type"].text() } shouldContainExactly listOf("transaction.pending", "transaction.success")
            val (signature, body) = received.last()
            val time = signature.substringAfter("t=").substringBefore(",").toLong()
            signature shouldBe Webhooks.sign("whsec_sandbox_demo_grocer", time, body)
        } finally {
            server.stop(0)
        }
    }
})
