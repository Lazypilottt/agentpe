package dev.agentpe

import org.jetbrains.exposed.v1.core.Table
import org.jetbrains.exposed.v1.javatime.date

object SimState : Table("sim_state") {
    val id = integer("id")
    val offsetMs = long("offset_ms")
    val frozenAt = instant("frozen_at").nullable()
    val flags = text("flags")
}

object Banks : Table("banks") {
    val id = text("id")
    val name = text("name")
    val up = bool("up")
}

object PaymentApps : Table("payment_apps") {
    val id = text("id")
    val name = text("name")
}

object Users : Table("users") {
    val id = text("id")
    val name = text("name")
    val mobile = text("mobile")
    val appId = text("app_id")
    val closedUserGroup = bool("closed_user_group")
    val pinSalt = text("pin_salt")
    val pinHash = text("pin_hash")
    val pinFailures = integer("pin_failures")
    val pinLockedUntil = instant("pin_locked_until").nullable()
    val createdAt = instant("created_at")
}

object Accounts : Table("accounts") {
    val id = text("id")
    val holderType = text("holder_type")
    val holderId = text("holder_id")
    val bankId = text("bank_id").nullable()
    val available = long("available")
    val blocked = long("blocked")
    val createdAt = instant("created_at")
}

object Merchants : Table("merchants") {
    val id = text("id")
    val name = text("name")
    val category = text("category")
    val apiKeyHash = text("api_key_hash")
    val webhookUrl = text("webhook_url").nullable()
    val webhookSecret = text("webhook_secret")
    val refundPolicy = text("refund_policy")
    val createdAt = instant("created_at")
}

object Vpas : Table("vpas") {
    val address = text("address")
    val holderType = text("holder_type")
    val holderId = text("holder_id")
    val accountId = text("account_id")
}

object Sessions : Table("sessions") {
    val tokenHash = text("token_hash")
    val userId = text("user_id")
    val wallExpires = instant("wall_expires")
}

object Transactions : Table("transactions") {
    val id = text("id")
    val kind = text("kind")
    val status = state<TxnStatus>("status")
    val payerVpa = text("payer_vpa")
    val payeeVpa = text("payee_vpa")
    val payerAccount = text("payer_account")
    val payeeAccount = text("payee_account")
    val amount = long("amount")
    val sourceType = text("source_type")
    val sourceId = text("source_id")
    val fromBlocked = bool("from_blocked")
    val initiatedBy = text("initiated_by")
    val actorId = text("actor_id")
    val clientRef = text("client_ref").nullable()
    val note = text("note").nullable()
    val originalTxnId = text("original_txn_id").nullable()
    val failureCode = text("failure_code").nullable()
    val failureRule = text("failure_rule").nullable()
    val failureMessage = text("failure_message").nullable()
    val createdAt = instant("created_at")
    val updatedAt = instant("updated_at")
}

object Collects : Table("collects") {
    val id = text("id")
    val status = state<CollectStatus>("status")
    val payerVpa = text("payer_vpa")
    val payeeVpa = text("payee_vpa")
    val amount = long("amount")
    val clientRef = text("client_ref").nullable()
    val note = text("note").nullable()
    val txnId = text("txn_id").nullable()
    val createdAt = instant("created_at")
    val expiresAt = instant("expires_at")
}

object Journals : Table("ledger_journals") {
    val id = long("id").autoIncrement()
    val kind = text("kind")
    val txnId = text("txn_id").nullable()
    val refId = text("ref_id").nullable()
    val at = instant("at")
    override val primaryKey = PrimaryKey(id)
}

object Entries : Table("ledger_entries") {
    val id = long("id").autoIncrement()
    val journalId = long("journal_id")
    val accountId = text("account_id")
    val bucket = text("bucket")
    val amount = long("amount")
    override val primaryKey = PrimaryKey(id)
}

object Events : Table("events") {
    val id = long("id").autoIncrement()
    val at = instant("at")
    val type = text("type")
    val entityType = text("entity_type")
    val entityId = text("entity_id")
    val txnId = text("txn_id").nullable()
    val userId = text("user_id").nullable()
    val merchantId = text("merchant_id").nullable()
    val data = text("data")
    override val primaryKey = PrimaryKey(id)
}

object IdempotencyKeys : Table("idempotency_keys") {
    val principal = text("principal")
    val key = text("key")
    val fingerprint = text("fingerprint")
    val status = integer("status").nullable()
    val body = text("body").nullable()
}

object WebhookDeliveries : Table("webhook_deliveries") {
    val id = long("id").autoIncrement()
    val eventId = text("event_id")
    val merchantId = text("merchant_id")
    val type = text("type")
    val body = text("body")
    val status = text("status")
    val attempts = integer("attempts")
    val lastError = text("last_error").nullable()
    val wallNextAt = instant("wall_next_at")
    override val primaryKey = PrimaryKey(id)
}

object Agents : Table("agents") {
    val id = text("id")
    val userId = text("user_id")
    val name = text("name")
    val tokenHash = text("token_hash")
    val createdAt = instant("created_at")
    val revokedAt = instant("revoked_at").nullable()
}

object Blocks : Table("blocks") {
    val id = text("id")
    val status = state<BlockStatus>("status")
    val userId = text("user_id")
    val mobile = text("mobile")
    val payerVpa = text("payer_vpa")
    val merchantId = text("merchant_id")
    val merchantVpa = text("merchant_vpa")
    val amount = long("amount")
    val validDays = integer("valid_days")
    val requestedBy = text("requested_by")
    val actorId = text("actor_id")
    val note = text("note").nullable()
    val createdAt = instant("created_at")
    val approvedAt = instant("approved_at").nullable()
    val expiresAt = instant("expires_at")
    val endedAt = instant("ended_at").nullable()
}

object Delegations : Table("delegations") {
    val id = text("id")
    val status = state<DelegationStatus>("status")
    val primaryId = text("primary_id")
    val secondaryType = text("secondary_type")
    val secondaryId = text("secondary_id")
    val secondaryName = text("secondary_name")
    val mode = text("mode")
    val perTxnLimit = long("per_txn_limit").nullable()
    val monthlyLimit = long("monthly_limit").nullable()
    val linkedAt = instant("linked_at")
    val endedAt = instant("ended_at").nullable()
}

object Approvals : Table("approvals") {
    val id = text("id")
    val kind = text("kind")
    val status = state<ApprovalStatus>("status")
    val delegationId = text("delegation_id")
    val payeeVpa = text("payee_vpa")
    val amount = long("amount")
    val clientRef = text("client_ref").nullable()
    val note = text("note").nullable()
    val txnId = text("txn_id").nullable()
    val createdAt = instant("created_at")
    val expiresAt = instant("expires_at")
}

object DeviceKeys : Table("device_keys") {
    val id = text("id")
    val userId = text("user_id")
    val jwk = text("jwk")
    val createdAt = instant("created_at")
}

object UsedActionTokens : Table("used_action_tokens") {
    val id = text("id")
    val expiresAt = instant("expires_at")
}

object Mandates : Table("mandates") {
    val id = text("id")
    val status = state<MandateStatus>("status")
    val userId = text("user_id")
    val payerVpa = text("payer_vpa")
    val merchantId = text("merchant_id")
    val merchantVpa = text("merchant_vpa")
    val maxAmount = long("max_amount")
    val nextAmount = long("next_amount")
    val frequency = state<Frequency>("frequency")
    val startDate = date("start_date")
    val endDate = date("end_date")
    val note = text("note").nullable()
    val position = integer("position")
    val nextDue = instant("next_due").nullable()
    val stepAt = instant("step_at").nullable()
    val createdAt = instant("created_at")
    val endedAt = instant("ended_at").nullable()
}

object MandateDebits : Table("mandate_debits") {
    val id = text("id")
    val mandateId = text("mandate_id")
    val status = state<MandateDebitStatus>("status")
    val amount = long("amount")
    val needsApproval = bool("needs_approval")
    val dueAt = instant("due_at")
    val notifiedAt = instant("notified_at").nullable()
    val approveBy = instant("approve_by").nullable()
    val txnId = text("txn_id").nullable()
    val reason = text("reason").nullable()
}

object RefundRequests : Table("refund_requests") {
    val id = text("id")
    val status = state<RefundRequestStatus>("status")
    val originalTxnId = text("original_txn_id")
    val userId = text("user_id")
    val merchantId = text("merchant_id")
    val requestedBy = text("requested_by")
    val actorId = text("actor_id")
    val amount = long("amount")
    val reason = text("reason").nullable()
    val refundTxnId = text("refund_txn_id").nullable()
    val createdAt = instant("created_at")
}

object PaymentTokens : Table("payment_tokens") {
    val tokenHash = text("token_hash")
    val agentId = text("agent_id")
    val userId = text("user_id")
    val sourceType = text("source_type")
    val sourceId = text("source_id")
    val merchantId = text("merchant_id")
    val amount = long("amount")
    val used = bool("used")
    val expiresAt = instant("expires_at")
}

object ChaosRuns : Table("chaos_runs") {
    val id = text("id")
    val number = long("number").autoIncrement()
    val seed = long("seed")
    val responseDelayMs = long("response_delay_ms")
    val schedule = text("schedule")
    val replayOf = text("replay_of").nullable()
    val status = text("status")
    val payments = integer("payments")
    val startedAt = instant("started_at")
    val stoppedAt = instant("stopped_at").nullable()
}

object ChaosFaults : Table("chaos_faults") {
    val id = long("id").autoIncrement()
    val runId = text("run_id")
    val payment = integer("payment")
    val plan = text("plan")
    val fault = text("fault")
    val txnId = text("txn_id")
    val target = text("target").nullable()
    val at = instant("at")
    val until = instant("until").nullable()
    val done = bool("done")
    val checksLeft = integer("checks_left")
}
