import {
  EXPERIMENTAL_NOTICE,
  money,
  type AgentBinding,
  type AgentRegistry,
  type SwitchClient,
} from '@agentpe/client';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';

/** The tool that exists only while the experimental agent registry is on. */
export const PAY_VIA_REGISTRY = {
  name: 'pay_via_registry',
  title: 'Pay through the agent registry',
  description: `Pays anyone from the user's account, with no further approval, within the limits the user set when they bound you. This is ${EXPERIMENTAL_NOTICE}. After a timeout or an unclear answer, call check_payment_status before trying again.`,
};

/** False also when the switch cannot say, so that the ordinary tools keep working. */
export async function registryIsOn(client: SwitchClient): Promise<boolean> {
  try {
    const flags = await client.get<{ agent_registry?: boolean }>(
      '/sim/flags',
      AbortSignal.timeout(2_000),
    );
    return flags.agent_registry === true;
  } catch {
    return false;
  }
}

export async function activeBindings(client: SwitchClient) {
  const { bindings } = await client.get<AgentRegistry>('/experimental/registry');
  return bindings.filter(({ status }) => status === 'active').map(showBinding);
}

const showBinding = (binding: AgentBinding) => ({
  binding_id: binding.id,
  can_pay: 'any payment address',
  ...money('limit_per_payment', binding.per_payment_limit_paise),
  ...money(
    'left_this_month',
    Math.max(0, binding.monthly_limit_paise - binding.used_this_month_paise),
  ),
});

/** Every answer says so while the mode is on. */
export const labelled = (result: CallToolResult): CallToolResult => ({
  ...result,
  content: [...result.content, { type: 'text', text: `Agent registry: ${EXPERIMENTAL_NOTICE}.` }],
  structuredContent: { ...result.structuredContent, experimental: EXPERIMENTAL_NOTICE },
});
