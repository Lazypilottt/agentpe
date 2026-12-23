/** The experimental agent registry. Remove this file together with the switch's `experimental` package. */

export const EXPERIMENTAL_NOTICE =
  'experimental, modelled from press reports; not an NPCI specification';

export interface AgentRegistration {
  id: string;
  agent_id: string;
  agent_name: string;
  app_id: string;
  status: 'active' | 'withdrawn';
  registered_at: string;
  withdrawn_at?: string;
}

export interface AgentBinding {
  id: string;
  user_id: string;
  agent_id: string;
  agent_name: string;
  status: 'active' | 'revoked';
  per_payment_limit_paise: number;
  monthly_limit_paise: number;
  used_this_month_paise: number;
  created_at: string;
  revoked_at?: string;
}

export interface AgentRegistry {
  notice: string;
  enabled: boolean;
  registrations: AgentRegistration[];
  bindings: AgentBinding[];
}

export interface RegistryCheck {
  id: number;
  at: string;
  txn_id: string;
  agent_id: string;
  user_id: string;
  registration_id?: string;
  binding_id?: string;
  allowed: boolean;
  rule?: string;
  reason?: string;
}
