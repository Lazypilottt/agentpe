package dev.agentpe

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonElement
import org.jetbrains.exposed.v1.core.Op
import org.jetbrains.exposed.v1.core.QueryBuilder
import org.jetbrains.exposed.v1.core.ResultRow
import org.jetbrains.exposed.v1.core.SortOrder
import org.jetbrains.exposed.v1.core.and
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.core.greater
import org.jetbrains.exposed.v1.core.or
import org.jetbrains.exposed.v1.jdbc.andWhere
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.selectAll

@Serializable
data class EventView(
    val id: Long,
    val at: String,
    val type: String,
    val entityType: String,
    val entityId: String,
    val txnId: String?,
    val userId: String?,
    val merchantId: String?,
    val data: JsonElement,
)

/** The append-only history of every status change. The dashboard, live updates and webhooks read from it. */
class EventLog(private val store: Db, private val clock: SimClock) {
    fun append(
        type: String,
        entityType: String,
        entityId: String,
        data: JsonElement,
        txnId: String? = null,
        userId: String? = null,
        merchantId: String? = null,
    ) = store.tx {
        Events.insert {
            it[at] = clock.now()
            it[Events.type] = type
            it[Events.entityType] = entityType
            it[Events.entityId] = entityId
            it[Events.txnId] = txnId
            it[Events.userId] = userId
            it[Events.merchantId] = merchantId
            it[Events.data] = data.toString()
        }
        Unit
    }

    /**
     * Events after [after], oldest first. A user gets their own and those of the whole sandbox.
     * Waits for older transactions that are still open.
     */
    fun after(after: Long, userId: String? = null, limit: Int = 200): List<EventView> = store.tx {
        Events.selectAll().where { (Events.id greater after) and Settled }
            .apply { if (userId != null) andWhere { (Events.userId eq userId) or (Events.entityType eq SANDBOX) } }
            .orderBy(Events.id, SortOrder.ASC).limit(limit).map(::view)
    }

    fun recent(limit: Int): List<EventView> = store.tx {
        Events.selectAll().orderBy(Events.id, SortOrder.DESC).limit(limit).map(::view)
    }

    fun forTransaction(txnId: String): List<EventView> = store.tx {
        Events.selectAll().where { Events.txnId eq txnId }.orderBy(Events.id, SortOrder.ASC).map(::view)
    }

    fun forEntity(entityId: String): List<EventView> = store.tx {
        Events.selectAll().where { Events.entityId eq entityId }.orderBy(Events.id, SortOrder.ASC).map(::view)
    }

    fun lastId(): Long = store.tx { rows("select coalesce(max(id), 0) from events") { it.getLong(1) }.single() }

    private fun view(row: ResultRow) = EventView(
        row[Events.id], row[Events.at].toString(), row[Events.type], row[Events.entityType], row[Events.entityId],
        row[Events.txnId], row[Events.userId], row[Events.merchantId], AppJson.parseToJsonElement(row[Events.data]),
    )

    companion object {
        /** The entity type of changes that concern everyone, such as a flag. */
        const val SANDBOX = "sandbox"
    }

    private object Settled : Op<Boolean>() {
        override fun toQueryBuilder(queryBuilder: QueryBuilder) {
            queryBuilder.append("events.xid < pg_snapshot_xmin(pg_current_snapshot())")
        }
    }
}
