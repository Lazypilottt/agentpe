package dev.agentpe

import com.nimbusds.jose.JWSAlgorithm
import com.nimbusds.jose.JWSHeader
import com.nimbusds.jose.crypto.ECDSASigner
import com.nimbusds.jose.jwk.Curve
import com.nimbusds.jose.jwk.ECKey
import com.nimbusds.jose.jwk.gen.ECKeyGenerator
import com.nimbusds.jwt.JWTClaimsSet
import com.nimbusds.jwt.SignedJWT
import io.kotest.assertions.throwables.shouldThrow
import io.kotest.matchers.collections.shouldContainExactly
import io.kotest.matchers.shouldBe
import io.kotest.matchers.string.shouldContain
import kotlinx.serialization.json.put
import java.time.Duration
import java.time.Instant
import java.time.ZonedDateTime
import java.util.Date
import java.util.UUID

/** Stands in for the bank app: holds the private key and signs user actions. */
class TestBankApp(private val s: Sandbox, private val userId: String = ADITYA) {
    val key: ECKey = ECKeyGenerator(Curve.P_256).generate().let { ECKey.Builder(it).keyID(it.computeThumbprint().toString()).build() }

    init {
        s.actions.addKey(userId, key.x.toString(), key.y.toString())
    }

    fun act(
        delegation: String, amount: Long, payee: String = GROCER, life: Duration = Duration.ofMinutes(2),
        id: String = UUID.randomUUID().toString(), issued: Instant = s.clock.now(), subject: String = userId, signWith: ECKey = key,
    ): String {
        val claims = JWTClaimsSet.Builder().audience(UserActions.AUDIENCE).subject(subject).jwtID(id)
            .issueTime(Date.from(issued)).expirationTime(Date.from(issued.plus(life)))
            .claim("delegation_id", delegation).claim("payee_vpa", payee).claim("max_amount_paise", amount).build()
        return SignedJWT(JWSHeader.Builder(JWSAlgorithm.ES256).keyID(key.keyID).build(), claims).apply { sign(ECDSASigner(signWith)) }.serialize()
    }
}

class CircleTest : SandboxSpec({
    val helper = Principal.Agent("agt_aditya-helper", ADITYA)
    val aditya2 = Principal.User(ADITYA_2)
    fun ist(text: String): Instant = ZonedDateTime.parse("$text+05:30[Asia/Kolkata]").toInstant()
    fun person(mode: String = "full", perTxn: Long? = null, monthly: Long? = null) =
        s.circle.delegate(ADITYA, "person", "aditya2@agentpe", mode, "1111", perTxn, monthly).id
    fun software(type: String = "software", mode: String = "full") = s.circle.delegate(ADITYA, type, "agt_aditya-helper", mode, "1111").id
    fun personPays(id: String, amount: Long, to: String = GROCER) = s.circle.pay(id, aditya2, to, amount, null, null, null).transaction!!
    fun at(time: Instant) = s.scheduler.advanceTo(time)
    fun afterCooling() = at(START.plus(Duration.ofHours(24)))
    fun ruleOf(block: () -> Unit) = shouldThrow<ApiException> { block() }.failure.ruleViolation

    /** Most tests are about limits, so they switch the user-action rule off. */
    fun withoutActions() = s.clock.setFlags(s.clock.flags.copy(explicitUserAction = false))
    fun helperPays(id: String, amount: Long, to: String = GROCER, token: String? = null) = s.circle.pay(id, helper, to, amount, token, null, null).transaction!!

    test("circle.max_delegations: the fifth is allowed, the sixth is not until one is revoked") {
        val max = s.rules.count("circle.max_delegations").toInt()
        val agents = List(max + 1) { s.agents.add(ADITYA, "Helper $it").agent.id }
        val made = agents.take(max).map { s.circle.delegate(ADITYA, "software", it, "full", "1111").id }
        fun sixth() = s.circle.delegate(ADITYA, "software", agents.last(), "full", "1111")
        ruleOf { sixth() } shouldBe "circle.max_delegations"
        s.circle.revoke(ADITYA, made.first(), "1111")
        sixth().status shouldBe "active"
    }

    test("circle.secondary.single_primary: a person can pay for only one primary user at a time") {
        val first = person()
        fun aditya3() = s.circle.delegate("usr_aditya3", "person", "aditya2@agentpe", "full", "3333")
        ruleOf { aditya3() } shouldBe "circle.secondary.single_primary"
        s.circle.revoke(ADITYA, first, "1111")
        aditya3().status shouldBe "active"
    }

    test("circle.full.per_txn_cap: ₹5,000 passes, one paisa more fails") {
        val id = person()
        afterCooling()
        val cap = s.rules.paise("circle.full.per_txn_cap")
        personPays(id, cap + 1).failure?.ruleViolation shouldBe "circle.full.per_txn_cap"
        personPays(id, cap).status shouldBe "success"
        s.people.user(ADITYA).availablePaise shouldBe 50_000_00 - cap
    }

    test("circle.full.monthly_cap: resets at midnight IST on the first, not before and not in UTC") {
        val id = person()
        at(ist("2026-01-31T10:00:00"))
        repeat(3) { personPays(id, 5_000_00).status shouldBe "success" }
        personPays(id, 1).failure?.ruleViolation shouldBe "circle.full.monthly_cap"
        at(ist("2026-01-31T23:59:59.999"))
        personPays(id, 1).failure?.ruleViolation shouldBe "circle.full.monthly_cap"
        at(ist("2026-02-01T00:00:00"))
        personPays(id, 5_000_00).status shouldBe "success"
        // 1 March 00:00 UTC is already 05:30 IST, so the UTC month end changes nothing.
        at(Instant.parse("2026-02-28T18:29:59.999Z"))
        s.circle.view(id).usedThisMonthPaise shouldBe 5_000_00
        at(Instant.parse("2026-02-28T18:30:00Z"))
        s.circle.view(id).usedThisMonthPaise shouldBe 0
    }

    test("circle.cooling.period and circle.cooling.cap: ₹5,000 in total for exactly 24 hours, across midnight") {
        at(ist("2026-01-10T20:00:00"))
        val id = person()
        personPays(id, 3_000_00).status shouldBe "success"
        // A new day in IST does not give a new ₹5,000 while the 24 hours are running.
        at(ist("2026-01-11T00:00:01"))
        personPays(id, 2_000_01).failure?.ruleViolation shouldBe "circle.cooling.cap"
        personPays(id, 2_000_00).status shouldBe "success"
        at(ist("2026-01-11T19:59:59.999"))
        personPays(id, 1).failure?.ruleViolation shouldBe "circle.cooling.cap"
        at(ist("2026-01-11T20:00:00"))
        personPays(id, 5_000_00).status shouldBe "success"
    }

    test("circle.software.per_txn_cap and circle.software.monthly_cap apply to device, software and AI profiles") {
        withoutActions()
        for (type in listOf("device", "software", "ai")) {
            val id = software(type)
            at(s.clock.now().plus(Duration.ofHours(24)))
            helperPays(id, 5_000_01).failure?.ruleViolation shouldBe "circle.software.per_txn_cap"
            repeat(3) { helperPays(id, 5_000_00).status shouldBe "success" }
            helperPays(id, 1).failure?.ruleViolation shouldBe "circle.software.monthly_cap"
            s.circle.revoke(ADITYA, id, "1111")
        }
    }

    test("circle.software.p2m_only: software cannot pay a person, but a person can") {
        withoutActions()
        helperPays(software(), 10_00, "aditya3@agentpe").failure?.ruleViolation shouldBe "circle.software.p2m_only"
        personPays(person(), 10_00, "aditya3@agentpe").status shouldBe "success"
    }

    test("circle.software.explicit_user_action: software pays only with a fresh signed action for exactly this payment") {
        val app = TestBankApp(s)
        val id = software()
        fun refused(token: String?, amount: Long = 100_00, to: String = GROCER) =
            helperPays(id, amount, to, token).failure!!.also { it.ruleViolation shouldBe "circle.software.explicit_user_action" }.message

        refused(null) shouldContain "user acts"
        refused("nonsense") shouldContain "could not be read"
        refused(app.act(id, 99_99)) shouldContain "more than the user agreed"
        refused(app.act(id, 100_00, payee = OTHER)) shouldContain "another payee"
        refused(app.act("dlg_other", 100_00)) shouldContain "another delegation"
        refused(app.act(id, 100_00, subject = ADITYA_2)) shouldContain "something else"
        refused(app.act(id, 100_00, issued = START.minus(Duration.ofMinutes(3)))) shouldContain "expired"
        refused(app.act(id, 100_00, life = Duration.ofMinutes(6))) shouldContain "times"
        refused(app.act(id, 100_00, signWith = ECKeyGenerator(Curve.P_256).generate())) shouldContain "signature"
        // An unsigned token must never be accepted.
        refused(app.act(id, 100_00).split(".").let { "eyJhbGciOiJub25lIn0.${it[1]}." }) shouldContain "read"

        val good = app.act(id, 100_00)
        helperPays(id, 100_00, token = good).status shouldBe "success"
        refused(good) shouldContain "already used"
    }

    test("an agent asks for an action and the user's tap makes the payment") {
        val app = TestBankApp(s)
        val id = software()
        val ask = s.circle.requestAction(id, helper, GROCER, 250_00, "order-9", null)
        shouldThrow<ApiException> { s.circle.approve(ADITYA, ask.id, null, app.act(id, 1_00)) }.failure.ruleViolation shouldBe "circle.software.explicit_user_action"
        s.circle.approval(ask.id).status shouldBe "pending"
        val txn = s.circle.approve(ADITYA, ask.id, null, app.act(id, 250_00))
        txn.status shouldBe "success"
        txn.clientRef shouldBe "order-9"
        s.circle.approval(ask.id).let { it.status to it.txnId } shouldBe ("approved" to txn.id)
    }

    test("circle.software.inactivity_revoke: ends six calendar months after the last payment, at that moment") {
        withoutActions()
        val id = software()
        val byPerson = person()
        at(ist("2026-03-31T09:00:00"))
        helperPays(id, 10_00).status shouldBe "success"
        // Six months after 31 March is 30 September.
        at(ist("2026-09-30T08:59:59.999"))
        s.circle.view(id).status shouldBe "active"
        at(ist("2026-09-30T09:00:00"))
        s.circle.view(id).status shouldBe "auto_revoked"
        helperPays(id, 10_00).failure?.ruleViolation shouldBe "circle.software.inactivity_revoke"
        s.circle.view(byPerson).status shouldBe "active"
    }

    test("a failed payment does not count as use") {
        withoutActions()
        val id = software()
        at(ist("2026-07-01T09:00:00"))
        helperPays(id, 9_000_00).status shouldBe "failed"
        at(ist("2026-07-10T12:00:00"))
        s.circle.view(id).status shouldBe "auto_revoked"
    }

    test("circle.ai.closed_user_group: only members can link an AI profile") {
        val agent = s.agents.add(ADITYA_2, "Aditya 2's AI").agent.id
        ruleOf { s.circle.delegate(ADITYA_2, "ai", agent, "full", "2222") } shouldBe "circle.ai.closed_user_group"
        s.circle.delegate(ADITYA_2, "software", agent, "full", "2222").status shouldBe "active"
        software("ai")
    }

    test("circle.software.full_only: only a person can hold a partial delegation") {
        for (type in listOf("device", "software", "ai")) ruleOf { software(type, "partial") } shouldBe "circle.software.full_only"
        s.circle.list(primaryId = ADITYA).size shouldBe 0
        s.circle.view(person("partial")).mode shouldBe "partial"
    }

    test("circle.full.lifecycle_requires_pin: ending a full delegation needs the PIN, ending a partial one does not") {
        val full = person()
        ruleOf { s.circle.revoke(ADITYA, full, null) } shouldBe "circle.full.lifecycle_requires_pin"
        shouldThrow<ApiException> { s.circle.revoke(ADITYA, full, "0000") }.failure.code shouldBe "wrong_pin"
        s.circle.view(full).status shouldBe "active"
        s.circle.revoke(ADITYA, full, "1111").status shouldBe "revoked"
        s.circle.revoke(ADITYA, person("partial"), null).status shouldBe "revoked"
    }

    test("circle.partial.primary_pin_each_request: every payment waits for the primary user's PIN") {
        val id = person("partial")
        val ask = s.circle.pay(id, aditya2, GROCER, 400_00, null, null, "Lunch").approval!!
        s.people.user(ADITYA).availablePaise shouldBe 50_000_00
        shouldThrow<ApiException> { s.circle.approve(ADITYA, ask.id, "0000", null) }.failure.code shouldBe "wrong_pin"
        shouldThrow<ApiException> { s.circle.approve(ADITYA_2, ask.id, "2222", null) }.status shouldBe 404
        s.circle.approve(ADITYA, ask.id, "1111", null).status shouldBe "success"
        shouldThrow<ApiException> { s.circle.approve(ADITYA, ask.id, "1111", null) }.failure.code shouldBe "not_pending"

        val no = s.circle.pay(id, aditya2, GROCER, 100_00, null, null, null).approval!!
        s.circle.decline(ADITYA, no.id).status shouldBe "declined"
        s.people.user(ADITYA).availablePaise shouldBe 49_600_00
    }

    test("an approval request lapses after the configured time") {
        s.clock.setFlags(s.clock.flags.copy(approvalTtlMinutes = 10))
        val ask = s.circle.pay(person("partial"), aditya2, GROCER, 400_00, null, null, null).approval!!
        at(START.plus(Duration.ofMinutes(10)).minusMillis(1))
        s.circle.approval(ask.id).status shouldBe "pending"
        at(START.plus(Duration.ofMinutes(10)))
        s.circle.approval(ask.id).status shouldBe "lapsed"
    }

    test("the cooling limit applies to partial delegation too, and is checked again on approval") {
        val id = person("partial")
        fun ask(amount: Long) = s.circle.pay(id, aditya2, GROCER, amount, null, null, null).approval!!
        ruleOf { ask(5_000_01) } shouldBe "circle.cooling.cap"
        val first = ask(3_000_00)
        val second = ask(3_000_00)
        s.circle.approve(ADITYA, first.id, "1111", null).status shouldBe "success"
        s.circle.approve(ADITYA, second.id, "1111", null).failure?.ruleViolation shouldBe "circle.cooling.cap"
        afterCooling()
        // Partial delegation has no monthly cap; only the ordinary payment cap is left.
        s.circle.approve(ADITYA, ask(20_000_00).id, "1111", null).status shouldBe "success"
    }

    test("the user's own limits can be lower than the rulebook's but not higher") {
        ruleOf { person(perTxn = 5_000_01) } shouldBe "circle.full.per_txn_cap"
        ruleOf { person(monthly = 15_000_01) } shouldBe "circle.full.monthly_cap"
        val id = person(perTxn = 200_00, monthly = 300_00)
        personPays(id, 200_01).failure?.code shouldBe "user_limit"
        personPays(id, 200_00).status shouldBe "success"
        personPays(id, 100_01).failure?.code shouldBe "user_limit"
        personPays(id, 100_00).status shouldBe "success"
    }

    test("revoking takes effect at once and cancels waiting requests") {
        val id = person("partial")
        val ask = s.circle.pay(id, aditya2, GROCER, 100_00, null, null, null).approval!!
        shouldThrow<ApiException> { s.circle.revoke(ADITYA_2, id, null) }.status shouldBe 404
        s.circle.revoke(ADITYA, id, null).status shouldBe "revoked"
        s.circle.approval(ask.id).status shouldBe "cancelled"
        shouldThrow<ApiException> { s.circle.pay(id, aditya2, GROCER, 100_00, null, null, null) }.failure.code shouldBe "delegation_revoked"
        s.events.forEntity(id).map { it.type } shouldContainExactly listOf("delegation.active", "delegation.revoked")
    }

    test("a reversed payment gives its share of the monthly limit back") {
        val id = person()
        s.people.setBankUp("bank_monsoon", false)
        personPays(id, 1_000_00).status shouldBe "reversed"
        s.circle.view(id).usedThisMonthPaise shouldBe 0
    }

    test("the API never lets an agent approve its own request") {
        withApi {
            val aditya = signIn("aditya", "1111")
            val app = TestBankApp(s)
            val id = send("POST", "/circle/delegations", aditya) { put("secondary_type", "ai"); put("secondary", "agt_aditya-helper"); put("mode", "full"); put("pin", "1111") }.json()["id"].text()
            val agent = "agent_sandbox_aditya"
            val refused = send("POST", "/circle/delegations/$id/payments", agent) { put("payee_vpa", GROCER); put("amount_paise", 100_00) }
            refused.status.value shouldBe 422
            refused.json()["error"]["rule_violation"].text() shouldBe "circle.software.explicit_user_action"
            val ask = send("POST", "/circle/delegations/$id/action-requests", agent) { put("payee_vpa", GROCER); put("amount_paise", 100_00) }
            ask.status.value shouldBe 202
            val path = "/circle/approvals/${ask.json()["approval"]["id"].text()}"
            val token = app.act(id, 100_00)
            send("POST", "$path/approve", agent) { put("user_action_token", token) }.status.value shouldBe 403
            send("POST", "/me/device-keys", agent) { put("x", app.key.x.toString()); put("y", app.key.y.toString()) }.status.value shouldBe 403
            send("POST", "$path/approve", aditya) { put("user_action_token", token) }.json()["result"].text() shouldBe "SUCCESS"
            // An empty body is told which rule asks for the PIN.
            send("POST", "/circle/delegations/$id/revoke", aditya).json()["error"]["rule_violation"].text() shouldBe "circle.full.lifecycle_requires_pin"
            send("POST", "/circle/delegations/$id/revoke", aditya) { put("pin", "1111") }.json()["status"].text() shouldBe "revoked"
        }
    }
})
