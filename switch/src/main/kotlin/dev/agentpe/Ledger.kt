package dev.agentpe

import kotlinx.serialization.Serializable
import org.jetbrains.exposed.v1.core.SortOrder
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.core.inList
import org.jetbrains.exposed.v1.core.plus
import org.jetbrains.exposed.v1.jdbc.insert
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update

enum class Bucket { AVAILABLE, BLOCKED }

/** One side of a journal. Positive amounts add to the account, negative amounts take from it. */
data class Leg(val account: String, val amount: Long, val bucket: Bucket = Bucket.AVAILABLE)

data class Balance(val available: Long, val blocked: Long)

/** The only code that changes balances. Every change is a journal whose legs sum to zero. */
class Ledger(private val store: Db, private val clock: SimClock) {
    /** Locks accounts in a fixed order so two payments can never wait on each other. */
    fun lock(vararg accounts: String): Map<String, Balance> = store.tx {
        Accounts.selectAll().where { Accounts.id inList accounts.toSet() }
            .orderBy(Accounts.id, SortOrder.ASC).lockRows()
            .associate { it[Accounts.id] to Balance(it[Accounts.available], it[Accounts.blocked]) }
    }

    fun post(kind: String, legs: List<Leg>, txnId: String? = null, refId: String? = null) = store.tx {
        require(legs.sumOf { it.amount } == 0L) { "Journal $kind does not sum to zero" }
        val journal = Journals.insert {
            it[Journals.kind] = kind
            it[Journals.txnId] = txnId
            it[Journals.refId] = refId
            it[at] = clock.now()
        }[Journals.id]
        for (leg in legs.sortedBy { it.account }) {
            Entries.insert {
                it[journalId] = journal
                it[accountId] = leg.account
                it[bucket] = leg.bucket.wire
                it[amount] = leg.amount
            }
            // System accounts are the other side of everything, so caching their balance would
            // make every payment wait for the same row.
            if (leg.account !in SYSTEM) {
                val column = if (leg.bucket == Bucket.AVAILABLE) Accounts.available else Accounts.blocked
                Accounts.update({ Accounts.id eq leg.account }) { it[column] = column + leg.amount }
            }
        }
    }

    /** Proves that journals sum to zero and that stored balances equal the sum of their entries. */
    fun verify(): LedgerReport = store.tx {
        val problems = mutableListOf<String>()
        rows("select journal_id, sum(amount) s from ledger_entries group by 1 having sum(amount) <> 0") {
            "Journal ${it.getLong(1)} is off by ${it.getLong(2)} paise"
        }.let(problems::addAll)
        rows("select id from ledger_journals j where not exists (select 1 from ledger_entries e where e.journal_id = j.id)") {
            "Journal ${it.getLong(1)} has no entries"
        }.let(problems::addAll)
        rows(
            """
            select a.id, a.available, a.blocked,
                   coalesce(sum(e.amount) filter (where e.bucket = 'available'), 0) la,
                   coalesce(sum(e.amount) filter (where e.bucket = 'blocked'), 0) lb
            from accounts a left join ledger_entries e on e.account_id = a.id
            where a.holder_type <> 'system' group by a.id
            having a.available <> coalesce(sum(e.amount) filter (where e.bucket = 'available'), 0)
                or a.blocked <> coalesce(sum(e.amount) filter (where e.bucket = 'blocked'), 0)
                or a.available < 0 or a.blocked < 0
            """.trimIndent(),
        ) { "Account ${it.getString(1)} stores ${it.getLong(2)}/${it.getLong(3)} but the ledger says ${it.getLong(4)}/${it.getLong(5)}" }
            .let(problems::addAll)
        rows(
            """
            select coalesce(sum(e.amount), 0), (select coalesce(sum(amount), 0) from transactions where status = 'pending')
            from ledger_entries e where e.account_id = '$SUSPENSE'
            """.trimIndent(),
        ) { it.getLong(1) to it.getLong(2) }.single().let { (held, pending) ->
            if (held != pending) problems += "Suspense holds $held paise but $pending paise is pending"
        }
        problems += extraChecks.flatMap { it() }
        val (journals, entries) = rows("select (select count(*) from ledger_journals), (select count(*) from ledger_entries)") {
            it.getLong(1) to it.getLong(2)
        }.single()
        LedgerReport(problems.isEmpty(), journals, entries, problems)
    }

    /** Journals with their entries, newest first, or in order for one transaction. */
    fun journals(txnId: String? = null, limit: Int = 50): List<JournalView> = store.tx {
        val query = Journals.selectAll()
        if (txnId != null) query.where { Journals.txnId eq txnId }
        val found = query.orderBy(Journals.id, if (txnId == null) SortOrder.DESC else SortOrder.ASC).limit(limit).toList()
        val entries = Entries.selectAll().where { Entries.journalId inList found.map { it[Journals.id] } }
            .orderBy(Entries.id, SortOrder.ASC).groupBy { it[Entries.journalId] }
        found.map { j ->
            JournalView(
                j[Journals.id], j[Journals.kind], j[Journals.at].toString(), j[Journals.txnId], j[Journals.refId],
                entries[j[Journals.id]].orEmpty().map { EntryView(it[Entries.accountId], it[Entries.bucket], it[Entries.amount]) },
            )
        }
    }

    /** Checks added by building blocks, such as "blocked money equals the sum of active blocks". */
    val extraChecks = mutableListOf<() -> List<String>>()

    companion object {
        /** Where opening balances come from. */
        const val MINT = "acc_mint"

        /** Holds money that has left the payer and not yet reached the payee. */
        const val SUSPENSE = "acc_suspense"
        val SYSTEM = setOf(MINT, SUSPENSE)
    }
}

@Serializable
data class LedgerReport(val balanced: Boolean, val journals: Long, val entries: Long, val problems: List<String>)

@Serializable
data class JournalView(val id: Long, val kind: String, val at: String, val txnId: String?, val refId: String?, val entries: List<EntryView>)

@Serializable
data class EntryView(val accountId: String, val bucket: String, val amountPaise: Long)
