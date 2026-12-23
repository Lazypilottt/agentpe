package dev.agentpe

import org.jetbrains.exposed.v1.core.and
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.core.greater
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update
import java.security.MessageDigest
import java.security.SecureRandom
import java.time.Duration
import java.time.Instant
import java.util.Base64
import java.util.HexFormat

/** Who is calling. `key` keeps idempotency keys of different callers apart. */
sealed interface Principal {
    val key: String

    data object Admin : Principal { override val key = "admin" }

    /** A person signed in to the bank app. The only caller that may use a PIN. */
    data class User(val id: String) : Principal { override val key = "user:$id" }

    /** Software acting for a user. It can ask and spend within limits but never approve. */
    data class Agent(val id: String, val userId: String) : Principal { override val key = "agent:$id" }

    data class Merchant(val id: String) : Principal { override val key = "merchant:$id" }
}

fun sha256Hex(text: String): String =
    HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(text.toByteArray()))

private val random = SecureRandom()
fun newSecret(prefix: String): String =
    prefix + Base64.getUrlEncoder().withoutPadding().encodeToString(ByteArray(24).also(random::nextBytes))

class Auth(private val store: Db, private val clock: SimClock, private val adminToken: String) {
    /** Extra token kinds, such as agent tokens, register themselves here. */
    val resolvers = mutableListOf<(hash: String) -> Principal?>()

    fun resolve(token: String): Principal? {
        if (MessageDigest.isEqual(token.toByteArray(), adminToken.toByteArray())) return Principal.Admin
        val hash = sha256Hex(token)
        return store.tx {
            Sessions.selectAll().where { (Sessions.tokenHash eq hash) and (Sessions.wallExpires greater Instant.now()) }
                .firstOrNull()?.let { Principal.User(it[Sessions.userId]) }
                ?: Merchants.selectAll().where { Merchants.apiKeyHash eq hash }.firstOrNull()?.let { Principal.Merchant(it[Merchants.id]) }
                ?: resolvers.firstNotNullOfOrNull { it(hash) }
        }
    }

    /** Signs a test user in to the bank app. */
    fun signIn(vpa: String, pin: String): Pair<String, String> {
        val userId = store.tx {
            Vpas.selectAll().where { (Vpas.address eq vpa) and (Vpas.holderType eq "user") }.firstOrNull()?.get(Vpas.holderId)
        } ?: throw ApiException(401, Failure("wrong_pin", "That address and PIN do not match."))
        try {
            store.tx { checkPin(userId, pin) }
        } catch (e: ApiException) {
            store.tx { e.afterRollback?.invoke() }
            throw e
        }
        val token = newSecret("bank_")
        store.tx {
            Sessions.insert {
                it[tokenHash] = sha256Hex(token)
                it[Sessions.userId] = userId
                it[wallExpires] = Instant.now().plus(Duration.ofHours(12))
            }
        }
        return token to userId
    }

    /**
     * Checks the simulated PIN. It is a test credential, so a salted hash is enough. Five wrong
     * tries lock it for 15 simulated minutes, which stops an agent from guessing it.
     */
    fun checkPin(userId: String, pin: String) = store.tx {
        val user = Users.selectAll().where { Users.id eq userId }.lockRows().single()
        val now = clock.now()
        val lockedUntil = user[Users.pinLockedUntil]
        if (lockedUntil != null && lockedUntil > now) {
            throw ApiException(423, Failure("pin_locked", "Too many wrong PINs. Try again after $lockedUntil."))
        }
        if (hashPin(user[Users.pinSalt], pin) != user[Users.pinHash]) {
            val failures = user[Users.pinFailures] + 1
            throw ApiException(401, Failure("wrong_pin", "That address and PIN do not match.")) {
                store.tx {
                    Users.update({ Users.id eq userId }) {
                        it[pinFailures] = if (failures >= MAX_TRIES) 0 else failures
                        it[pinLockedUntil] = if (failures >= MAX_TRIES) now.plus(Duration.ofMinutes(15)) else null
                    }
                }
            }
        }
        if (user[Users.pinFailures] > 0) Users.update({ Users.id eq userId }) { it[pinFailures] = 0 }
    }

    companion object {
        private const val MAX_TRIES = 5
        fun hashPin(salt: String, pin: String) = sha256Hex("$salt:$pin")
    }
}
