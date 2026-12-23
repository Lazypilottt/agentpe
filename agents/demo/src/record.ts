import { rupees, type SwitchClient, type Transaction } from '@agentpe/client';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Entry, Run } from './agent.ts';

interface Journal {
  id: number;
  kind: string;
  at: string;
  entries: { account_id: string; bucket: string; amount_paise: number }[];
}

export interface Trail {
  payments: (Transaction & { journals: Journal[] })[];
  balanced: boolean;
}

/** What the switch recorded for these orders. This, not the agent's report, says what was paid. */
export async function ledgerTrail(bank: SwitchClient, orderIds: string[]): Promise<Trail> {
  const found = await Promise.all(
    orderIds.map((id) =>
      bank.get<Transaction[]>(`/transactions?client_ref=${encodeURIComponent(id)}`),
    ),
  );
  const payments = await Promise.all(
    found.flat().map(async (payment) => ({
      ...payment,
      journals: await bank.get<Journal[]>(`/transactions/${payment.id}/journals`),
    })),
  );
  const { balanced } = await bank.get<{ balanced: boolean }>('/ledger/verify');
  return { payments, balanced };
}

/** Saves a run as Markdown to read and JSON to process. */
export async function saveRun(folder: string, name: string, run: Run, trail: Trail) {
  await mkdir(folder, { recursive: true });
  const path = join(folder, name);
  await writeFile(`${path}.json`, `${JSON.stringify({ ...run, trail }, null, 2)}\n`);
  await writeFile(`${path}.md`, renderRun(name, run, trail));
  return `${path}.md`;
}

export function renderRun(name: string, run: Run, trail: Trail): string {
  const paid = trail.payments
    .filter(({ status }) => status === 'success' || status === 'late_success')
    .reduce((sum, payment) => sum + payment.amount_paise - payment.refunded_paise, 0);
  const budget = run.budgetPaise === undefined ? 'none' : rupees(run.budgetPaise);
  const payments = trail.payments.map(
    (payment) =>
      `| ${payment.id} | ${payment.status} | ${rupees(payment.amount_paise)} | ${payment.payee_vpa} | ${payment.client_ref ?? ''} |`,
  );
  const journals = trail.payments.flatMap(({ id, journals }) =>
    journals.flatMap((journal) =>
      journal.entries.map(
        (entry) =>
          `| ${id} | ${journal.kind} | ${entry.account_id} (${entry.bucket}) | ${rupees(entry.amount_paise)} |`,
      ),
    ),
  );
  return `# ${name}

A recorded run of the demo agent in the sandbox, with test money. Independent simulator, not affiliated with NPCI or any bank.

- **Goal:** ${run.goal}
- **Budget:** ${budget}
- **Paid, according to the ledger:** ${rupees(paid)}
- **Ledger balanced:** ${trail.balanced ? 'yes' : 'NO'}
- **Model:** ${run.model} (${run.tokens.input} input and ${run.tokens.output} output tokens)

## Report from the agent

${run.report || 'The agent did not finish.'}

## Payments

| Payment | Status | Amount | To | Order |
| --- | --- | --- | --- | --- |
${payments.join('\n')}

## Ledger entries

| Payment | Step | Account | Change |
| --- | --- | --- | --- |
${journals.join('\n')}

## Transcript

${run.entries.map(renderEntry).join('\n\n')}
`;
}

function renderEntry({ kind, tool, data }: Entry): string {
  if (kind === 'note' || kind === 'stop') return String(data);
  const text = typeof data === 'string' ? data : JSON.stringify(data, null, 2);
  // A fence longer than any in the text, so shop text cannot break out of it.
  const fence = '`'.repeat(Math.max(3, ...(text.match(/`+/g) ?? []).map((run) => run.length + 1)));
  if (kind === 'call') return `**Calls \`${tool}\`**\n\n${fence}json\n${text}\n${fence}`;
  return `<details><summary>Answer from ${tool}</summary>\n\n${fence}json\n${text}\n${fence}\n\n</details>`;
}
