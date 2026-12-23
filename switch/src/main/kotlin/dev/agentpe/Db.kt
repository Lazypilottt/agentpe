package dev.agentpe

import com.zaxxer.hikari.HikariConfig
import com.zaxxer.hikari.HikariDataSource
import org.flywaydb.core.Flyway
import org.jetbrains.exposed.v1.core.Column
import org.jetbrains.exposed.v1.core.DatabaseConfig
import org.jetbrains.exposed.v1.core.Table
import org.jetbrains.exposed.v1.core.TextColumnType
import org.jetbrains.exposed.v1.core.vendors.ForUpdateOption
import org.jetbrains.exposed.v1.javatime.timestampWithTimeZone
import org.jetbrains.exposed.v1.jdbc.Database
import org.jetbrains.exposed.v1.jdbc.JdbcTransaction
import org.jetbrains.exposed.v1.jdbc.Query
import org.jetbrains.exposed.v1.jdbc.transactions.transaction
import java.security.SecureRandom
import java.sql.Connection
import java.sql.ResultSet
import java.time.Instant
import java.time.ZoneOffset

class Db(config: Config) : AutoCloseable {
    private val pool = HikariDataSource(
        HikariConfig().apply {
            jdbcUrl = config.databaseUrl
            username = config.databaseUser
            password = config.databasePassword
            maximumPoolSize = 16
            isAutoCommit = false
            transactionIsolation = "TRANSACTION_READ_COMMITTED"
        },
    )

    private val database = Database.connect(
        pool,
        databaseConfig = DatabaseConfig {
            defaultIsolationLevel = Connection.TRANSACTION_READ_COMMITTED
            defaultMaxAttempts = 3
        },
    )

    fun migrate() {
        Flyway.configure().dataSource(pool).load().migrate()
    }

    /** Creates the tables of an optional part, which has its own folder and its own history. */
    fun migrate(part: String) {
        Flyway.configure().dataSource(pool).locations("classpath:db/$part").table("${part}_schema_history")
            .baselineOnMigrate(true).baselineVersion("0").load().migrate()
    }

    /** Runs in the current transaction if there is one, otherwise in a new one. */
    fun <T> tx(block: JdbcTransaction.() -> T): T = transaction(database) { block() }

    override fun close() = pool.close()
}

fun <T> JdbcTransaction.rows(sql: String, vararg args: String, read: (ResultSet) -> T): List<T> =
    exec(sql, args.map { TextColumnType() to it }) { rs ->
        buildList { while (rs.next()) add(read(rs)) }
    } ?: emptyList()

fun Table.instant(name: String): Column<Instant> =
    timestampWithTimeZone(name).transform({ it.toInstant() }, { it.atOffset(ZoneOffset.UTC) })

inline fun <reified E : Enum<E>> Table.state(name: String): Column<E> =
    text(name).transform({ enumValueOf<E>(it.uppercase()) }, { it.name.lowercase() })

val Enum<*>.wire: String get() = name.lowercase()

object Ids {
    private val random = SecureRandom()
    private const val ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz"

    fun new(prefix: String): String =
        prefix + "_" + String(CharArray(20) { ALPHABET[random.nextInt(ALPHABET.length)] })
}

/**
 * Locks the selected rows until the transaction ends. Plain FOR UPDATE would also wait for the
 * shared locks that foreign keys take on accounts, and two payments could then deadlock.
 */
fun Query.lockRows() = forUpdate(ForUpdateOption.PostgreSQL.ForNoKeyUpdate())
