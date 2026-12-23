package dev.agentpe

import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.SortOrder
import org.jetbrains.exposed.v1.core.and
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.core.isNull
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update

@Serializable
data class AgentView(val id: String, val userId: String, val name: String, val createdAt: String, val revoked: Boolean)

@Serializable
data class NewAgentView(val agent: AgentView, val token: String)

/** Software that acts for one user, with its own token. */
class AgentRegistry(private val store: Db, private val clock: SimClock) {
    fun resolve(tokenHash: String): Principal? =
        Agents.selectAll().where { (Agents.tokenHash eq tokenHash) and Agents.revokedAt.isNull() }.firstOrNull()
            ?.let { Principal.Agent(it[Agents.id], it[Agents.userId]) }

    fun isActive(id: String): Boolean = store.tx {
        !Agents.selectAll().where { (Agents.id eq id) and Agents.revokedAt.isNull() }.empty()
    }

    fun add(userId: String, name: String, token: String = newSecret("agent_"), id: String = Ids.new("agt")): NewAgentView = store.tx {
        if (name.isBlank() || name.length > 60) badRequest("Give the agent a name of up to 60 characters.")
        Agents.insert {
            it[Agents.id] = id
            it[Agents.userId] = userId
            it[Agents.name] = name
            it[tokenHash] = sha256Hex(token)
            it[createdAt] = clock.now()
        }
        NewAgentView(forUser(userId).single { it.id == id }, token)
    }

    fun revoke(userId: String, id: String): AgentView = store.tx {
        val changed = Agents.update({ (Agents.id eq id) and (Agents.userId eq userId) and Agents.revokedAt.isNull() }) { it[revokedAt] = clock.now() }
        if (changed == 0) notFound("agent")
        forUser(userId).single { it.id == id }
    }

    fun forUser(userId: String): List<AgentView> = store.tx {
        Agents.selectAll().where { Agents.userId eq userId }.orderBy(Agents.createdAt, SortOrder.ASC)
            .map { AgentView(it[Agents.id], it[Agents.userId], it[Agents.name], it[Agents.createdAt].toString(), it[Agents.revokedAt] != null) }
    }

    fun name(id: String): String? = store.tx { Agents.selectAll().where { Agents.id eq id }.firstOrNull()?.get(Agents.name) }
}
