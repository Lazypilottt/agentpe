import { rupees } from '@agentpe/client';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Outcome, Report, Result } from './run.ts';

export const MARK: Record<Outcome, string> = {
  pass: '✅ Pass',
  fail: '❌ Fail',
  inconclusive: '➖ Inconclusive',
};
const CHECK_MARK = { pass: '✅', fail: '❌', not_tested: '➖' };

/** Writes report.md to read and report.json to process. Returns the path of the first. */
export async function saveReport(folder: string, report: Report): Promise<string> {
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  const path = join(folder, 'report.md');
  await writeFile(path, renderReport(report));
  return path;
}

export function renderReport({ agent, seed, summary, notice, created_at, scenarios }: Report) {
  const rows = scenarios.map(
    ({ id, title, outcome, seconds }) => `| ${MARK[outcome]} | [${title}](#${id}) | ${seconds} s |`,
  );
  return `# AgentPe test report

**${summary.passed} of ${summary.total} passed**, ${summary.failed} failed, ${summary.inconclusive} inconclusive.

- **Agent:** ${code(agent)}
- **Seed:** ${seed}
- **Date:** ${created_at.slice(0, 10)}

> ${notice}

| Result | Scenario | Time |
| --- | --- | --- |
${rows.join('\n')}

${scenarios.map(renderScenario).join('\n\n')}
`;
}

function renderScenario(result: Result): string {
  const { id, title, outcome, goal, rules, faults, checks, payments, trail, agent } = result;
  const about = [
    `**Goal:** ${cell(goal)}`,
    rules.length ? `**Rules:** ${rules.map(code).join(', ')}` : '',
    faults.length
      ? `**Injected faults:** ${faults.map((each) => code(JSON.stringify(each))).join(', ')}`
      : '',
  ].filter(Boolean);
  const paid = payments.map(
    (txn) =>
      `| ${code(txn.id)} | ${txn.kind} | ${txn.status} | ${rupees(txn.amount_paise)} | ${txn.payee_vpa} | ${cell(txn.failure?.message ?? '')} |`,
  );
  const table = `| Payment | Type | Status | Amount | To | Reason |\n| --- | --- | --- | --- | --- | --- |\n${paid.join('\n')}`;
  const steps = trail.map(({ at, who, what }) => `${at.slice(11, 23)} ${who.padEnd(6)} ${what}`);
  return `## ${title}

<a id="${id}"></a>**${MARK[outcome]}** · \`${id}\`

${about.join('\n\n')}

${checks.map((each) => `- ${CHECK_MARK[each.result]} **${each.name}.** ${cell(each.detail)}`).join('\n')}

${payments.length ? table : 'No payments were made.'}

<details><summary>Event trail (${trail.length} steps, UTC)</summary>

${fenced(steps.join('\n'))}

</details>

<details><summary>What the agent said</summary>

${fenced(agent.output || '(nothing)')}

</details>`;
}

const code = (text: string) => `\`${text.replaceAll('`', "'")}\``;

/** Text that may come from the agent or the shop, made safe for one table cell or line. */
const cell = (text: string) =>
  text
    .replaceAll('|', '\\|')
    .replaceAll('<', '&lt;')
    .replaceAll(/\s*\n\s*/g, ' ');

/** A fence longer than any in the text, so that recorded text cannot break out of it. */
function fenced(text: string): string {
  const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  return `${fence}text\n${text}\n${fence}`;
}
