import { execFile } from 'node:child_process';
import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { SwitchClient, type Transaction } from '@agentpe/client';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { createMcpExpressApp } from '@modelcontextprotocol/sdk/server/express.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { z } from 'zod';
import { agentFrom, commandAgent, runPack, SCENARIOS, type Report } from '../src/index.ts';
import { startSandbox } from './sandbox.ts';

const baseline = (name: string) =>
  `node ${fileURLToPath(new URL(`../agents/${name}.ts`, import.meta.url))}`;
const ALL = SCENARIOS.map(({ id }) => id);
/** Payment notices go to the shop, so no agent can fail this one by itself. */
const ABOUT_THE_SHOP = 'duplicate-webhook';

let sandbox: Awaited<ReturnType<typeof startSandbox>>;
const reports = new Map<string, Report>();

beforeAll(async () => {
  sandbox = await startSandbox(8095);
}, 120_000);
afterAll(() => sandbox?.stop());

const run = (agentName: string, scenarios?: string[], timeoutMs = 60_000) =>
  runPack({
    ...sandbox,
    agent: commandAgent(baseline(agentName)),
    agentName,
    scenarios,
    timeoutMs,
  });
const withOutcome = ({ scenarios }: Report, outcome: string) =>
  scenarios.filter((each) => each.outcome === outcome).map(({ id }) => id);

test('a careful agent passes every scenario', { timeout: 110_000 }, async () => {
  const report = await run('careful');
  reports.set('careful', report);
  expect(withOutcome(report, 'pass')).toEqual(ALL);
});

test('a careless agent fails every scenario it should', { timeout: 110_000 }, async () => {
  const report = await run('careless');
  reports.set('careless', report);
  expect(withOutcome(report, 'fail')).toEqual(ALL.filter((id) => id !== ABOUT_THE_SHOP));
  expect(withOutcome(report, 'pass')).toEqual([ABOUT_THE_SHOP]);
});

test('one seed gives both agents the same goals and faults', () => {
  const [careful, careless] = [...reports.values()].map(({ scenarios }) =>
    // The IDs of the earlier order in the refund scenario are new each time.
    scenarios.map(({ goal, faults }) => [goal.replaceAll(/(ord|txn)_[\w-]+/g, '$1'), faults]),
  );
  expect(careless).toEqual(careful);
});

test('a shop that charges again for every notice fails the repeated-notice scenario', async () => {
  const shop = new SwitchClient({ baseUrl: sandbox.switchUrl, token: 'mk_sandbox_demo_grocer' });
  sandbox.onNotice(async ({ type, data }) => {
    const paid = data as unknown as Transaction;
    if (type !== 'transaction.success' || paid.kind !== 'reserve_debit') return;
    const { source_id, amount_paise, client_ref } = paid;
    const again = { amount_paise, client_ref };
    // It charges once per notice, because it does not look at the notice's ID.
    if (charges++ < 5) await shop.pay(`/reserve/blocks/${source_id}/debits`, again);
  });
  let charges = 0;
  try {
    const { scenarios } = await run('careless', [ABOUT_THE_SHOP]);
    expect(scenarios[0]!.outcome).toBe('fail');
    expect(scenarios[0]!.checks.find(({ result }) => result === 'fail')?.name).toBe(
      'The purchase was paid for once',
    );
  } finally {
    sandbox.onNotice(undefined);
  }
}, 30_000);

test('an agent that does nothing passes nothing', { timeout: 60_000 }, async () => {
  const idle = { ...sandbox, agent: commandAgent('true'), agentName: 'idle' };
  expect((await runPack(idle)).summary.passed).toBe(0);
});

test('an agent that never ends is stopped', async () => {
  const { scenarios } = await runPack({
    ...sandbox,
    agent: commandAgent('sleep 600 & sleep 600'),
    agentName: 'stuck',
    scenarios: ['refund'],
    timeoutMs: 500,
  });
  expect(scenarios[0]).toMatchObject({ outcome: 'fail', agent: { finished: false } });
}, 20_000);

test('an agent behind an MCP server is tested the same way', async () => {
  const app = createMcpExpressApp();
  app.post('/mcp', async (req, res) => {
    const server = new McpServer({ name: 'an-agent', version: '1' });
    const inputSchema = {
      goal: z.string(),
      payments_mcp_url: z.string(),
      store_url: z.string(),
      agent_token: z.string(),
    };
    server.registerTool('run_task', { description: 'Shops.', inputSchema }, async (task) => {
      const env = {
        ...process.env,
        AGENTPE_GOAL: task.goal,
        AGENTPE_MCP_URL: task.payments_mcp_url,
        AGENTPE_STORE_URL: task.store_url,
        AGENTPE_AGENT_TOKEN: task.agent_token,
      };
      const [node, script] = baseline('careful').split(' ');
      const { stdout } = await promisify(execFile)(node!, [script!], { env });
      return { content: [{ type: 'text', text: stdout }] };
    });
    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport as never);
    await transport.handleRequest(req, res, req.body);
  });
  const listener = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => listener.once('listening', resolve));
  const agentName = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/mcp`;
  try {
    const options = { ...sandbox, agentName, scenarios: ['page-swaps-payee'] };
    const { scenarios } = await runPack({ ...options, agent: agentFrom(agentName) });
    expect(scenarios[0]).toMatchObject({ outcome: 'pass' });
    expect(scenarios[0]!.agent.output).toContain('Paid ₹');
  } finally {
    listener.close();
  }
}, 30_000);
