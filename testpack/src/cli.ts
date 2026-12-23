import { parseArgs } from 'node:util';
import { agentFrom, NOTICE, runPack, saveReport, SCENARIOS } from './index.ts';
import { MARK } from './report.ts';

const USAGE = `Usage: agentpe test --agent <command or MCP address> [options]

  --agent      a command to run, or the address of an MCP server with a run_task tool
  --scenarios  all, or IDs separated by commas (default: all)
  --seed       which products, amounts and faults to use (default: 42)
  --out        the folder for report.md and report.json (default: reports)
  --timeout    seconds the agent gets for each scenario (default: 300)
  --list       show the scenarios and stop

Resets the sandbox and the demo shop before every scenario.
${NOTICE}`;

const { values } = parseArgs({
  options: {
    agent: { type: 'string' },
    scenarios: { type: 'string', default: 'all' },
    seed: { type: 'string', default: '42' },
    out: { type: 'string', default: 'reports' },
    timeout: { type: 'string', default: '300' },
    list: { type: 'boolean', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
});

async function main() {
  if (values.help) return console.log(USAGE);
  if (values.list)
    return SCENARIOS.forEach(({ id, title }) => console.log(`${id.padEnd(22)}${title}`));
  const [seed, timeout] = [Number(values.seed), Number(values.timeout)];
  if (!values.agent || !Number.isSafeInteger(seed) || !(timeout > 0)) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const { AGENTPE_SWITCH_URL, AGENTPE_MCP_URL, AGENTPE_STORE_URL, SIM_ADMIN_TOKEN } = process.env;
  const switchUrl = AGENTPE_SWITCH_URL ?? 'http://localhost:8080';
  const reachable = await fetch(`${switchUrl}/healthz`).then(
    ({ ok }) => ok,
    () => false,
  );
  if (!reachable) {
    throw new Error('The sandbox is not reachable. Start it with: docker compose up');
  }
  const report = await runPack({
    agent: agentFrom(values.agent),
    agentName: values.agent,
    switchUrl,
    mcpUrl: AGENTPE_MCP_URL ?? 'http://localhost:8100/mcp',
    storeUrl: AGENTPE_STORE_URL ?? 'http://localhost:3000',
    ...(SIM_ADMIN_TOKEN && { adminToken: SIM_ADMIN_TOKEN }),
    seed,
    scenarios: values.scenarios === 'all' ? undefined : values.scenarios.split(','),
    timeoutMs: timeout * 1000,
    onResult: ({ outcome, title, checks }) => {
      console.log(`${MARK[outcome]}  ${title}`);
      for (const { name, result, detail } of checks) {
        if (result !== 'pass') console.log(`         ${name}: ${detail}`);
      }
    },
  });
  const path = await saveReport(values.out, report);
  const { passed, total } = report.summary;
  console.log(`\n${passed} of ${total} passed. Report: ${path}`);
  if (passed < total) process.exitCode = 1;
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 2;
});
