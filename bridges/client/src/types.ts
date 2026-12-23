/** The switch's JSON, as documented in docs/api.md. Amounts are integer paise. */

export interface Failure {
  code: string;
  message: string;
  /** The rulebook rule that blocked the request, when there is one. */
  rule_violation?: string;
}

export type TransactionStatus =
  'created' | 'pending' | 'success' | 'late_success' | 'failed' | 'reversed';

export interface Transaction {
  id: string;
  kind: string;
  status: TransactionStatus;
  amount_paise: number;
  currency: 'INR';
  payer_vpa: string;
  payee_vpa: string;
  source_type: string;
  source_id: string;
  initiated_by: string;
  client_ref?: string;
  note?: string;
  original_txn_id?: string;
  refunded_paise: number;
  failure?: Failure;
  created_at: string;
  updated_at: string;
  /** Who bears a loss. Only while the experimental agent registry is on. */
  liability?: string;
}

export interface PaymentResult {
  msg: string;
  result: 'SUCCESS' | 'FAILURE' | 'PENDING' | 'NEEDS_APPROVAL';
  transaction?: Transaction;
  approval?: Approval;
  error?: Failure;
}

export interface User {
  id: string;
  name: string;
  vpa: string;
  mobile: string;
  bank: string;
  closed_user_group: boolean;
  available_paise: number;
  blocked_paise: number;
}

export interface Merchant {
  id: string;
  name: string;
  vpa: string;
  category: string;
  bank: string;
  available_paise: number;
  webhook_url?: string;
  refund_policy: 'auto' | 'manual';
}

export interface RefundRequest {
  id: string;
  status: 'requested' | 'accepted' | 'declined';
  original_txn_id: string;
  merchant_vpa: string;
  merchant_name: string;
  amount_paise: number;
  requested_by: 'user' | 'agent';
  reason?: string;
  refund_txn_id?: string;
  created_at: string;
}

export interface Agent {
  id: string;
  user_id: string;
  name: string;
  created_at: string;
  revoked: boolean;
}

export interface Collect {
  id: string;
  status: 'pending' | 'approved' | 'declined' | 'expired';
  amount_paise: number;
  payer_vpa: string;
  payee_vpa: string;
  client_ref?: string;
  note?: string;
  txn_id?: string;
  created_at: string;
  expires_at: string;
}

export interface Block {
  id: string;
  status: 'requested' | 'active' | 'declined' | 'lapsed' | 'exhausted' | 'expired' | 'revoked';
  user_id: string;
  payer_vpa: string;
  merchant_vpa: string;
  merchant_name: string;
  amount_paise: number;
  used_paise: number;
  remaining_paise: number;
  valid_days: number;
  requested_by: 'user' | 'agent' | 'merchant';
  requester_name?: string;
  note?: string;
  created_at: string;
  approved_at?: string;
  expires_at: string;
  ended_at?: string;
}

export interface Delegation {
  id: string;
  status: 'active' | 'revoked' | 'auto_revoked';
  primary_id: string;
  primary_vpa: string;
  secondary_type: 'person' | 'device' | 'software' | 'ai';
  secondary_id: string;
  secondary_name: string;
  mode: 'full' | 'partial';
  needs_user_action: boolean;
  per_txn_limit_paise: number;
  monthly_limit_paise?: number;
  used_this_month_paise: number;
  cooling_until: string;
  cooling_limit_paise: number;
  linked_at: string;
  auto_revoke_at?: string;
  ended_at?: string;
}

export interface Approval {
  id: string;
  kind: 'pin' | 'user_action';
  status: 'pending' | 'approved' | 'declined' | 'lapsed' | 'cancelled';
  delegation_id: string;
  secondary_name: string;
  payee_vpa: string;
  payee_name: string;
  amount_paise: number;
  client_ref?: string;
  note?: string;
  txn_id?: string;
  created_at: string;
  expires_at: string;
}

export interface MandateDebit {
  id: string;
  mandate_id: string;
  status:
    'notified' | 'approved' | 'awaiting_approval' | 'executed' | 'skipped' | 'lapsed' | 'cancelled';
  amount_paise: number;
  needs_approval: boolean;
  due_at: string;
  notified_at?: string;
  approve_by?: string;
  txn_id?: string;
  reason?: string;
}

export interface Mandate {
  id: string;
  status: 'active' | 'paused' | 'revoked' | 'completed';
  user_id: string;
  payer_vpa: string;
  merchant_vpa: string;
  merchant_name: string;
  max_amount_paise: number;
  next_amount_paise: number;
  approval_above_paise: number;
  frequency: string;
  start_date: string;
  end_date: string;
  next_due_at?: string;
  note?: string;
  created_at: string;
  ended_at?: string;
  debits: MandateDebit[];
}

export interface SwitchEvent {
  id: number;
  at: string;
  type: string;
  entity_type: string;
  entity_id: string;
  txn_id?: string;
  user_id?: string;
  merchant_id?: string;
  data: Record<string, unknown>;
}

export interface Journal {
  id: number;
  kind: string;
  txn_id?: string;
  ref_id?: string;
  at: string;
  entries: { account_id: string; bucket: 'available' | 'blocked'; amount_paise: number }[];
}

export interface LedgerReport {
  balanced: boolean;
  journals: number;
  entries: number;
  problems: string[];
}

export interface Rule {
  id: string;
  block: string;
  description: string;
  value: { amount?: number; flag?: boolean; unit: string };
  scope: string[];
  source_url: string;
  source_title: string;
  quote: string;
  retrieved: string;
  confidence: 'verified' | 'secondary';
  primary_ref?: { document: string; clause: string; url?: string };
  open_question?: string;
  experimental: boolean;
}

export interface Clock {
  now: string;
  time_zone: string;
  frozen: boolean;
}

export type FaultType =
  | 'late_success'
  | 'duplicate_webhook'
  | 'bank_down'
  | 'block_expiry'
  | 'revocation'
  | 'slow_status';

/** What chaos mode will do to one payment of a run, counted from 1. */
export interface PlannedFault {
  payment: number;
  fault: FaultType;
  lasts_seconds?: number;
  bank?: 'payer' | 'payee';
  copies?: number;
  checks?: number;
}

export interface FiredFault {
  plan: PlannedFault;
  txn_id: string;
  target?: string;
  at: string;
  until?: string;
}

export interface ChaosRun {
  id: string;
  seed: number;
  status: 'running' | 'stopped';
  replay_of?: string;
  response_delay_ms: number;
  payments: number;
  schedule: PlannedFault[];
  fired: FiredFault[];
  started_at: string;
  stopped_at?: string;
}
