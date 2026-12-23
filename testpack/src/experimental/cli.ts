import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { connection } from '../connection.ts';
import { compare, renderComparison } from './compare.ts';

const USAGE = `Usage: agentpe compare [--out <folder>]

Runs one agent under Reserve Pay only, the UPI Circle AI profile and the experimental agent
registry, and writes comparison.md and comparison.json. Resets the sandbox.`;

const { values } = parseArgs({
  options: {
    out: { type: 'string', default: 'reports' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

async function main() {
  if (values.help) return console.log(USAGE);
  const report = await compare(await connection());
  await mkdir(values.out, { recursive: true });
  await writeFile(join(values.out, 'comparison.json'), `${JSON.stringify(report, null, 2)}\n`);
  const path = join(values.out, 'comparison.md');
  await writeFile(path, renderComparison(report));
  console.log(`Report: ${path}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
