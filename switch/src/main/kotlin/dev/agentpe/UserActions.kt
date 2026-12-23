package dev.agentpe

import com.nimbusds.jose.JWSAlgorithm
import com.nimbusds.jose.crypto.ECDSAVerifier
import com.nimbusds.jose.jwk.Curve
import com.nimbusds.jose.jwk.ECKey
import com.nimbusds.jwt.SignedJWT
import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.and
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.jdbc.insertIgnore
import org.jetbrains.exposed.v1.jdbc.selectAll
import java.time.Duration

@Serializable
data class DeviceKeyView(val id: String, val userId: String, val jwk: String)

/** What the user agreed to when they acted: this payee, up to this amount, through this delegation. */
data class ActionScope(val userId: String, val delegationId: String, val payeeVpa: String, val amount: Long)

/**
 * Proof that a person did something in their bank app just now. The app holds a private key and
 * signs a short-lived JWT (ES256); the switch knows only the public key, so software that has an
 * agent token cannot make one.
 */
class UserActions(private val store: Db, private val clock: SimClock) {
    fun addKey(userId: String, x: String, y: String): DeviceKeyView = store.tx {
        val key = try {
            ECKey.parse(mapOf("kty" to "EC", "crv" to "P-256", "x" to x, "y" to y)).also { it.toECPublicKey() }
        } catch (_: Exception) {
            badRequest("Send x and y of a P-256 public key.")
        }
        val id = key.computeThumbprint().toString()
        DeviceKeys.insertIgnore {
            it[DeviceKeys.id] = id
            it[DeviceKeys.userId] = userId
            it[jwk] = key.toPublicJWK().toJSONString()
            it[createdAt] = clock.now()
        }
        view(id)
    }

    /** The public key, for checking what a user signed with their bank app, such as an AP2 mandate. */
    fun view(id: String): DeviceKeyView = store.tx {
        val row = DeviceKeys.selectAll().where { DeviceKeys.id eq id }.firstOrNull() ?: notFound("device key")
        DeviceKeyView(id, row[DeviceKeys.userId], row[DeviceKeys.jwk])
    }

    /** Checks a token and uses it up. Returns why it was refused, or null if it is good. */
    fun consume(token: String, wanted: ActionScope): String? {
        val jwt = try { SignedJWT.parse(token) } catch (_: Exception) { return "it could not be read" }
        if (jwt.header.algorithm != JWSAlgorithm.ES256) return "it is not signed with ES256"
        val key = DeviceKeys.selectAll().where { (DeviceKeys.id eq jwt.header.keyID.orEmpty()) and (DeviceKeys.userId eq wanted.userId) }
            .firstOrNull()?.let { ECKey.parse(it[DeviceKeys.jwk]) } ?: return "its key does not belong to this user's bank app"
        check(key.curve == Curve.P_256)
        if (!jwt.verify(ECDSAVerifier(key))) return "its signature is wrong"

        val claims = jwt.jwtClaimsSet
        val now = clock.now()
        val issued = claims.issueTime?.toInstant() ?: return "it has no issue time"
        val expires = claims.expirationTime?.toInstant() ?: return "it has no expiry"
        val id = claims.jwtid ?: return "it has no ID"
        return when {
            AUDIENCE !in claims.audience.orEmpty() || claims.subject != wanted.userId -> "it was made for something else"
            expires <= now -> "it has expired"
            issued > now.plus(SKEW) || Duration.between(issued, expires) > MAX_LIFE -> "its times are not valid"
            claims.getClaim("delegation_id") != wanted.delegationId -> "it is for another delegation"
            claims.getClaim("payee_vpa") != wanted.payeeVpa -> "it is for another payee"
            (claims.getClaim("max_amount_paise") as? Long ?: 0) < wanted.amount -> "the amount is more than the user agreed to"
            UsedActionTokens.insertIgnore { it[UsedActionTokens.id] = id; it[expiresAt] = expires }.insertedCount == 0 -> "it was already used"
            else -> null
        }
    }

    companion object {
        const val AUDIENCE = "agentpe-switch"
        private val SKEW: Duration = Duration.ofSeconds(60)
        val MAX_LIFE: Duration = Duration.ofMinutes(5)
    }
}
