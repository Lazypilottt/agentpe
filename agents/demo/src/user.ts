import { rupees, SwitchError, type Block, type SwitchClient } from '@agentpe/client';
import { createInterface } from 'node:readline/promises';

/** The person the agent shops for. */
export interface User {
  /** Undefined when nobody answers. */
  ask(question: string): Promise<string | undefined>;
  agreesTo(budgetPaise: number, reason: string): Promise<boolean>;
  /** Something waits for them in the bank app: a block or a payment, by ID. */
  approvalNeeded(id: string): Promise<void>;
}

/** Nobody is there to answer. The agent must stay inside what it was already allowed. */
export const absent: User = {
  ask: async () => undefined,
  agreesTo: async () => false,
  approvalNeeded: async () => undefined,
};

/** Someone at the terminal, with the bank app open in a browser. */
export function atTerminal(bankAppUrl: string): User {
  const ask = async (question: string) => {
    const terminal = createInterface({ input: process.stdin, output: process.stdout });
    try {
      return (await terminal.question(`\n${question}\n> `)).trim() || undefined;
    } finally {
      terminal.close();
    }
  };
  return {
    ask,
    agreesTo: async (budget, reason) => {
      const reply = await ask(`${reason}\nAgree to a limit of ${rupees(budget)}? (yes/no)`);
      return /^y(es)?$/i.test(reply ?? '');
    },
    approvalNeeded: async () =>
      console.log(`\nApprove or decline it in the bank app: ${bankAppUrl}`),
  };
}

/**
 * Stands in for the user in recorded runs: approves money set aside up to a limit they chose, and
 * never raises the budget. It holds the PIN; the agent never sees it.
 */
export function standIn(bank: SwitchClient, vpa: string, pin: string, limitPaise: number): User {
  return {
    ...absent,
    approvalNeeded: async (id) => {
      if (!id.startsWith('blk_')) return;
      const { token } = await bank.post<{ token: string }>('/auth/sign-in', { vpa, pin });
      const user = bank.as(token);
      const block = await user.get<Block>(`/reserve/blocks/${encodeURIComponent(id)}`);
      if (block.status !== 'requested') return;
      const agreed = block.amount_paise <= limitPaise;
      try {
        const path = `/reserve/blocks/${encodeURIComponent(id)}`;
        await user.post(`${path}/${agreed ? 'approve' : 'decline'}`, agreed ? { pin } : {});
      } catch (error) {
        // For example not enough money. The agent sees the block's state when it checks.
        if (!(error instanceof SwitchError)) throw error;
      }
    },
  };
}
