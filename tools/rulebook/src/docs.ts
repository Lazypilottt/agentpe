import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { loadRulebook, REPO_ROOT, type Rule, type RuleFile, type RuleValue } from './index.ts';

const indianDigits = new Intl.NumberFormat('en-IN');

function show(value: RuleValue): string {
  if ('flag' in value) return value.flag ? 'Yes' : 'No';
  const { amount, unit } = value;
  if (unit === 'paise') return `₹${indianDigits.format(amount / 100)}`;
  if (unit === 'count') return String(amount);
  return `${amount} ${amount === 1 ? unit.slice(0, -1) : unit}`;
}

function describe(rule: Rule): string {
  const facts = [
    `Applies to: ${rule.scope.join(', ').replaceAll('_', ' ')}`,
    `Source: [${rule.source_title}](${rule.source_url}), read ${rule.retrieved}`,
  ];
  if (rule.primary_ref) {
    const { document, clause, url } = rule.primary_ref;
    facts.push(`To check against: ${url ? `[${document}](${url})` : document}, ${clause}`);
  }
  if (rule.open_question) {
    facts.push(`Not settled: ${rule.open_question} in the [open questions](open-questions.md)`);
  }
  const heading = `### \`${rule.id}\``;
  const summary = `${rule.description} **${show(rule.value)}** (${rule.confidence})`;
  return [heading, summary, `> ${rule.quote}`, facts.map((f) => `- ${f}`).join('\n')].join('\n\n');
}

const section = ({ title, notice, rules }: RuleFile): string =>
  [
    `## ${title}`,
    ...(notice ? [`Off by default. This part is ${notice}.`] : []),
    ...rules.map(describe),
  ].join('\n\n');

/** The rulebook as a page to read. */
export function rulesPage(files: RuleFile[]): string {
  const rules = files.flatMap((file) => file.rules);
  const verified = rules.filter((rule) => rule.confidence === 'verified').length;
  return `<!-- Made from rules/ by \`pnpm rules:docs\`. Change the rules there, not here. -->

# Rules and sources

These are the ${rules.length} limits the switch enforces. Each one has its value, the sentence it comes from, and where that sentence was read. An error names the rule that stopped a payment, so you can look it up here.

- **Verified** means the value was checked against an NPCI or RBI document. ${verified} of ${rules.length} are.
- **Secondary** means it comes from notes or press that quote the document. ${rules.length - verified} of ${rules.length} are. Check these before you rely on them.

AgentPe is an independent simulator, not affiliated with NPCI or any bank, and this page is not compliance advice.

${files.map(section).join('\n\n')}
`;
}

if (import.meta.main) {
  const { files, errors } = loadRulebook();
  if (errors.length > 0) throw new Error(errors.join('\n'));
  writeFileSync(join(REPO_ROOT, 'docs/rules.md'), rulesPage(files.map((file) => file.data)));
}
