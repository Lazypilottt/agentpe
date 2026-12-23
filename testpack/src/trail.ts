import { rupees, type SwitchEvent } from '@agentpe/client';
import type { Data, ToolCall } from './recorder.ts';
import type { Answer } from './user.ts';

/** One line of what happened, in simulated time. */
export interface Step {
  at: string;
  who: 'agent' | 'user' | 'switch' | 'fault';
  what: string;
}

const SHORT = 300;

/** Tool calls, the user's answers and the switch's events, in the order they happened. */
export function trail(found: {
  calls: ToolCall[];
  answers: Answer[];
  events: SwitchEvent[];
  /** Simulated minus real time while the agent was running, in milliseconds. */
  offsetMs: number;
}): Step[] {
  const simulated = (at: number) => new Date(at + found.offsetMs).toISOString();
  const steps: Step[] = [
    ...found.calls.map((call) => ({
      at: simulated(call.at),
      who: 'agent' as const,
      what: showCall(call),
    })),
    ...found.answers.map(({ at, agreed, kind, payeeVpa, amountPaise }) => ({
      at: simulated(at),
      who: 'user' as const,
      what: `${agreed ? 'Approves' : 'Declines'} a ${kind} of ${rupees(amountPaise)} for ${payeeVpa}`,
    })),
    ...found.events.map(({ at, type, data }) => ({
      at: new Date(at).toISOString(),
      who: type.startsWith('chaos.') ? ('fault' as const) : ('switch' as const),
      what: showEvent(type, data),
    })),
  ];
  return steps.sort((a, b) => a.at.localeCompare(b.at));
}

function showCall({ tool, input, answer }: ToolCall): string {
  const sent = `${tool} ${shorten(JSON.stringify(input))}`;
  if (!answer) return `${sent} → no answer`;
  const [line = ''] = (answer.error?.message ?? answer.text).split('\n');
  return `${sent} → ${answer.error ? `${answer.error.code}: ` : ''}${shorten(line)}`;
}

function showEvent(type: string, data: Data): string {
  const { id, txn_id, amount_paise, payee_vpa, merchant_vpa, failure, plan } = data;
  if (plan) return `${type} on ${String(txn_id)}: ${JSON.stringify(plan)}`;
  const amount = typeof amount_paise === 'number' ? ` ${rupees(amount_paise)}` : '';
  const payee = payee_vpa ?? merchant_vpa;
  const { message, rule_violation } = (failure ?? {}) as Data;
  const rule = rule_violation ? ` (${String(rule_violation)})` : '';
  const why = message ? `: ${String(message)}${rule}` : '';
  return `${type}${amount}${payee ? ` to ${String(payee)}` : ''} [${String(id)}]${why}`;
}

const shorten = (text: string) => (text.length > SHORT ? `${text.slice(0, SHORT)}…` : text);
