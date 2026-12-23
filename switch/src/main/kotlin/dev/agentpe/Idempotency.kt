package dev.agentpe

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.encodeToJsonElement
import org.jetbrains.exposed.v1.core.and
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.jdbc.insertIgnore
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update

data class Reply(val status: Int, val body: JsonElement, val replayed: Boolean = false) {
    companion object {
        inline fun <reified T> ok(body: T, status: Int = 200) = Reply(status, AppJson.encodeToJsonElement(body))
    }
}

/**
 * Runs an operation once per caller and key. The key is stored in the same database transaction as
 * the operation, so a copy sent at the same moment waits and then gets the first answer.
 * Refusals are stored too: replaying a refused payment never turns it into a successful one.
 */
class Idempotency(private val store: Db) {
    fun run(principal: Principal, key: String, fingerprint: String, operation: () -> Reply): Reply = store.tx {
        val first = IdempotencyKeys.insertIgnore {
            it[IdempotencyKeys.principal] = principal.key
            it[IdempotencyKeys.key] = key
            it[IdempotencyKeys.fingerprint] = fingerprint
        }.insertedCount == 1
        val mine = (IdempotencyKeys.principal eq principal.key) and (IdempotencyKeys.key eq key)
        if (!first) {
            val stored = IdempotencyKeys.selectAll().where { mine }.single()
            if (stored[IdempotencyKeys.fingerprint] != fingerprint) {
                conflict("idempotency_key_reused", "This idempotency key was already used for a different request.")
            }
            return@tx Reply(stored[IdempotencyKeys.status]!!, AppJson.parseToJsonElement(stored[IdempotencyKeys.body]!!), replayed = true)
        }
        val savepoint = connection.setSavepoint("operation")
        val reply = try {
            operation()
        } catch (e: ApiException) {
            connection.rollback(savepoint)
            e.afterRollback?.invoke()
            Reply.ok(ErrorBody(e.failure), e.status)
        }
        IdempotencyKeys.update({ mine }) {
            it[status] = reply.status
            it[body] = reply.body.toString()
        }
        reply
    }
}
