package dev.agentpe

/** The allowed status changes of one kind of record. Anything not listed is refused. */
class StateMachine<S : Enum<S>>(private val name: String, private val allowed: Map<S, Set<S>>) {
    fun allows(from: S, to: S): Boolean = to in allowed[from].orEmpty()

    fun check(from: S, to: S) = check(allows(from, to)) { "$name cannot go from ${from.wire} to ${to.wire}" }
}

/**
 * `failed` means no money moved. `reversed` means the payer was debited and got the money back.
 * `late_success` is a success that arrived after the payment had been left pending.
 */
enum class TxnStatus { CREATED, PENDING, SUCCESS, FAILED, LATE_SUCCESS, REVERSED }

val TxnMachine = StateMachine(
    "A transaction",
    mapOf(
        TxnStatus.CREATED to setOf(TxnStatus.PENDING, TxnStatus.FAILED),
        TxnStatus.PENDING to setOf(TxnStatus.SUCCESS, TxnStatus.LATE_SUCCESS, TxnStatus.REVERSED),
    ),
)

/** Statuses that use up a limit: money has moved or still might. */
val COUNTED = listOf(TxnStatus.PENDING, TxnStatus.SUCCESS, TxnStatus.LATE_SUCCESS)
val SETTLED = listOf(TxnStatus.SUCCESS, TxnStatus.LATE_SUCCESS)

enum class CollectStatus { PENDING, APPROVED, DECLINED, EXPIRED }

val CollectMachine = StateMachine(
    "A collect request",
    mapOf(CollectStatus.PENDING to setOf(CollectStatus.APPROVED, CollectStatus.DECLINED, CollectStatus.EXPIRED)),
)

/** `requested` is a block an agent asked for that the user has not approved. It holds no money. */
enum class BlockStatus { REQUESTED, ACTIVE, DECLINED, LAPSED, EXHAUSTED, EXPIRED, REVOKED }

val BlockMachine = StateMachine(
    "A block",
    mapOf(
        BlockStatus.REQUESTED to setOf(BlockStatus.ACTIVE, BlockStatus.DECLINED, BlockStatus.LAPSED),
        BlockStatus.ACTIVE to setOf(BlockStatus.EXHAUSTED, BlockStatus.EXPIRED, BlockStatus.REVOKED),
    ),
)

enum class DelegationStatus { ACTIVE, REVOKED, AUTO_REVOKED }

val DelegationMachine = StateMachine(
    "A delegation",
    mapOf(DelegationStatus.ACTIVE to setOf(DelegationStatus.REVOKED, DelegationStatus.AUTO_REVOKED)),
)

/** `cancelled` means the delegation ended before the user answered. */
enum class ApprovalStatus { PENDING, APPROVED, DECLINED, LAPSED, CANCELLED }

val ApprovalMachine = StateMachine(
    "An approval request",
    mapOf(ApprovalStatus.PENDING to setOf(ApprovalStatus.APPROVED, ApprovalStatus.DECLINED, ApprovalStatus.LAPSED, ApprovalStatus.CANCELLED)),
)
