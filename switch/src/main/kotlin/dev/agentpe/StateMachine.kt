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

enum class MandateStatus { ACTIVE, PAUSED, REVOKED, COMPLETED }

val MandateMachine = StateMachine(
    "A mandate",
    mapOf(
        MandateStatus.ACTIVE to setOf(MandateStatus.PAUSED, MandateStatus.REVOKED, MandateStatus.COMPLETED),
        MandateStatus.PAUSED to setOf(MandateStatus.ACTIVE, MandateStatus.REVOKED, MandateStatus.COMPLETED),
    ),
)

/**
 * One scheduled debit. `executed` means a payment was attempted; the payment has its own status.
 * `awaiting_approval` means the date has come but the user has not authenticated a large debit yet.
 */
enum class MandateDebitStatus { NOTIFIED, APPROVED, AWAITING_APPROVAL, EXECUTED, SKIPPED, LAPSED, CANCELLED }

val MandateDebitMachine = StateMachine(
    "A scheduled debit",
    mapOf(
        MandateDebitStatus.NOTIFIED to setOf(
            MandateDebitStatus.APPROVED, MandateDebitStatus.AWAITING_APPROVAL, MandateDebitStatus.EXECUTED,
            MandateDebitStatus.SKIPPED, MandateDebitStatus.CANCELLED,
        ),
        MandateDebitStatus.APPROVED to setOf(MandateDebitStatus.EXECUTED, MandateDebitStatus.SKIPPED, MandateDebitStatus.CANCELLED),
        MandateDebitStatus.AWAITING_APPROVAL to setOf(MandateDebitStatus.EXECUTED, MandateDebitStatus.LAPSED, MandateDebitStatus.CANCELLED),
    ),
)

enum class RefundRequestStatus { REQUESTED, ACCEPTED, DECLINED }

val RefundRequestMachine = StateMachine(
    "A refund request",
    mapOf(RefundRequestStatus.REQUESTED to setOf(RefundRequestStatus.ACCEPTED, RefundRequestStatus.DECLINED)),
)
