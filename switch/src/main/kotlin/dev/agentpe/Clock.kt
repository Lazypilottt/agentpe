package dev.agentpe

import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json
import org.jetbrains.exposed.v1.core.eq
import org.jetbrains.exposed.v1.jdbc.selectAll
import org.jetbrains.exposed.v1.jdbc.update
import java.time.Duration
import java.time.Instant
import java.time.LocalDate
import java.time.YearMonth
import java.time.ZoneId
import java.time.temporal.ChronoUnit

val IST: ZoneId = ZoneId.of("Asia/Kolkata")

fun Instant.istDate(): LocalDate = atZone(IST).toLocalDate()
fun LocalDate.startIst(): Instant = atStartOfDay(IST).toInstant()
fun Instant.istMonthStart(): Instant = YearMonth.from(atZone(IST)).atDay(1).startIst()

/** Switches that change how the simulator behaves. These are not rulebook limits. */
@Serializable
data class SimFlags(
    /** Leave accepted payments pending until `/sim/transactions/{id}/settle`. */
    val holdSettlement: Boolean = false,
    /** How long a request waits for the user's approval. */
    val approvalTtlMinutes: Long = 30,
    /** Apply circle.software.explicit_user_action. Off lets software pay without the user acting each time. */
    val explicitUserAction: Boolean = true,
    /** Turn on the experimental agent registry (rules/experimental). */
    val agentRegistry: Boolean = false,
)

/** Flags that no longer exist are skipped, so removing one does not break an old database. */
private val StoredFlags = Json(AppJson) { ignoreUnknownKeys = true }

/**
 * The only source of time in the switch. It runs with the real clock plus an offset, or stands
 * still when frozen. Only the scheduler moves it, so work that falls due on the way is not skipped.
 */
class SimClock(private val store: Db) {
    private data class State(val offset: Duration, val frozenAt: Instant?, val flags: SimFlags)

    @Volatile private var state = read()

    private fun read(): State = store.tx {
        val row = SimState.selectAll().single()
        State(Duration.ofMillis(row[SimState.offsetMs]), row[SimState.frozenAt], StoredFlags.decodeFromString(row[SimState.flags]))
    }

    private fun write(next: State) {
        store.tx {
            SimState.update({ SimState.id eq 1 }) {
                it[offsetMs] = next.offset.toMillis()
                it[frozenAt] = next.frozenAt
                it[flags] = AppJson.encodeToString(next.flags)
            }
        }
        state = next
    }

    private fun wall(): Instant = Instant.now().truncatedTo(ChronoUnit.MILLIS)

    fun now(): Instant = state.frozenAt ?: wall().plus(state.offset)
    val frozen: Boolean get() = state.frozenAt != null
    val flags: SimFlags get() = state.flags

    internal fun set(to: Instant) = write(
        if (frozen) state.copy(frozenAt = to) else state.copy(offset = Duration.between(wall(), to)),
    )

    fun freeze(on: Boolean) {
        val now = now()
        write(state.copy(frozenAt = if (on) now else null, offset = Duration.between(wall(), now)))
    }

    fun setFlags(flags: SimFlags) = write(state.copy(flags = flags))

    fun reload() {
        state = read()
    }
}

/** Something that has work to do at a point in simulated time, such as expiring a block. */
interface DueWork {
    fun nextDue(): Instant?
    fun runDue(now: Instant)
}

class Scheduler(private val clock: SimClock, private val work: List<DueWork>) {
    /** Runs everything that is due now. */
    @Synchronized
    fun tick() = drain(clock.now(), moveClock = false)

    /** Moves the clock forward, stopping at each point where something is due. */
    @Synchronized
    fun advanceTo(target: Instant) {
        if (target < clock.now()) badRequest("The clock only moves forward.")
        drain(target, moveClock = true)
        clock.set(target)
    }

    private fun drain(until: Instant, moveClock: Boolean) {
        var last: Instant? = null
        var repeats = 0
        while (true) {
            val due = work.mapNotNull { it.nextDue() }.minOrNull() ?: return
            if (due > until) return
            repeats = if (due == last) repeats + 1 else 0
            check(repeats < 1000) { "Work due at $due is not making progress" }
            last = due
            if (moveClock && due > clock.now()) clock.set(due)
            work.forEach { it.runDue(maxOf(due, if (moveClock) due else clock.now())) }
        }
    }
}

