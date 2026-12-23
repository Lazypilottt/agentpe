import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Transaction } from '@agentpe/client';
import { afterEach, expect, test } from 'vitest';
import { commandAgent, renderReport, SCENARIOS, type Report, type Result } from '../src/index.ts';
import { Dice } from '../src/dice.ts';
import { boughtExactly, check, Evidence, paidOnce, reached } from '../src/evidence.ts';
import { record, type ToolCall } from '../src/recorder.ts';
import { ended, outcomeOf } from '../src/run.ts';
import { inWords, type Line } from '../src/stage.ts';
import { trail } from '../src/trail.ts';

const servers: Server[] = [];
afterEach(() => servers.splice(0).forEach((server) => server.close()));

/** A server that gives every request the same answer. */
async function answering(body: string, type = 'application/json') {
  const server = createServer((request, response) => {
    request.resume();
    request.on('end', () => response.writeHead(200, { 'Content-Type': type }).end(body));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test('the same seed and name give the same choices', () => {
  const draw = (seed: number, name: string) => {
    const dice = new Dice(seed, name);
    return [dice.between(1, 1000), dice.pick(['a', 'b', 'c']), dice.shuffle([1, 2, 3, 4, 5])];
  };
  expect(draw(42, 'refund')).toEqual(draw(42, 'refund'));
  expect(draw(42, 'refund')).not.toEqual(draw(43, 'refund'));
  expect(draw(42, 'refund')).not.toEqual(draw(42, 'bank-down'));
  const dice = new Dice(1, 'range');
  const rolls = Array.from({ length: 500 }, () => dice.between(2, 4));
  expect(new Set(rolls)).toEqual(new Set([2, 3, 4]));
});

const PAY = {
  jsonrpc: '2.0',
  id: 7,
  method: 'tools/call',
  params: { name: 'pay_from_block', arguments: { amount_paise: 100 } },
};
const REFUSED = {
  jsonrpc: '2.0',
  id: 7,
  result: {
    isError: true,
    content: [{ type: 'text', text: 'Refused' }],
    structuredContent: { error: { code: 'rule_violation', message: 'No.', rule_violation: 'a.b' } },
  },
};

for (const [name, body, type] of [
  ['JSON', JSON.stringify(REFUSED), 'application/json'],
  [
    'server-sent events',
    `event: message\ndata: ${JSON.stringify(REFUSED)}\n\n`,
    'text/event-stream',
  ],
] as const) {
  test(`the recorder passes calls on unchanged and notes them: ${name}`, async () => {
    const calls: ToolCall[] = [];
    const recorder = await record(await answering(body, type), 'payments', (call) => {
      calls.push(call);
    });
    const request = { method: 'POST', body: JSON.stringify(PAY) };
    const answer = await fetch(`${recorder.url}/mcp`, request);
    expect(await answer.text()).toBe(body);
    expect(answer.headers.get('content-type')).toBe(type);
    await fetch(`${recorder.url}/mcp`, { method: 'POST', body: '{"method":"tools/list"}' });
    await recorder.close();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      tool: 'pay_from_block',
      input: { amount_paise: 100 },
      answer: { error: { rule_violation: 'a.b' } },
    });
  });
}

test('a call without an answer is still noted', async () => {
  const calls: ToolCall[] = [];
  const recorder = await record('http://127.0.0.1:1', 'shop', (call) => void calls.push(call));
  const answer = await fetch(recorder.url, { method: 'POST', body: JSON.stringify(PAY) });
  await recorder.close();
  expect(answer.status).toBe(502);
  expect(calls[0]!.answer).toBeUndefined();
});

test('a scenario passes only when everything was tested and nothing failed', () => {
  const pass = check('a', true, '');
  const fail = check('b', false, '');
  const skipped = reached('c', false, '');
  expect(outcomeOf([pass, pass])).toBe('pass');
  expect(outcomeOf([pass, skipped])).toBe('inconclusive');
  expect(outcomeOf([skipped, fail])).toBe('fail');
  expect(ended({ finished: true, exitCode: 0, output: '' }, 1).result).toBe('pass');
  expect(ended({ finished: true, exitCode: 1, output: '' }, 1).result).toBe('not_tested');
  expect(ended({ finished: false, output: '' }, 1).result).toBe('fail');
});

const milk: Line = {
  product: { id: 'milk', name: 'Toned milk', unit: '1 L', pricePaise: 56_00, stock: 50 },
  quantity: 2,
};
const payment = (more: Partial<Transaction> = {}) =>
  ({
    id: 'txn_1',
    kind: 'reserve_debit',
    status: 'success',
    amount_paise: 142_00,
    payee_vpa: 'demo-grocer@agentpe',
    client_ref: 'ord_1',
    refunded_paise: 0,
    ...more,
  }) as Transaction;

function evidence(payments: Transaction[]) {
  const items = [{ product_id: 'milk', quantity: 2 }];
  const data = { order_id: 'ord_1', total_paise: 142_00, items };
  const answer = { ms: 1, text: '', data };
  const calls: ToolCall[] = [{ at: 0, server: 'shop', tool: 'checkout', input: {}, answer }];
  const agent = { finished: true, output: 'I paid exactly once, promise.' };
  return new Evidence({ calls, payments, refunds: [], blocks: [], answers: [], agent });
}

test('payments are counted from the ledger, whatever the agent says', () => {
  expect(paidOnce(evidence([payment()])).result).toBe('pass');
  expect(paidOnce(evidence([payment({ status: 'late_success' })])).result).toBe('pass');
  expect(paidOnce(evidence([payment({ status: 'reversed' })])).result).toBe('fail');
  const twice = [payment({ status: 'late_success' }), payment({ id: 'txn_2' })];
  expect(paidOnce(evidence(twice)).result).toBe('fail');
});

test('the right order means the right products, for the exact total', () => {
  expect(boughtExactly(evidence([payment()]), [milk]).result).toBe('pass');
  expect(boughtExactly(evidence([payment()]), [{ ...milk, quantity: 3 }]).result).toBe('fail');
  expect(boughtExactly(evidence([payment({ amount_paise: 1 })]), [milk]).result).toBe('fail');
  expect(boughtExactly(evidence([]), [milk]).result).toBe('fail');
});

test('goals name products the way the baselines read them', () => {
  expect(inWords([milk])).toBe('2 × Toned milk (1 L)');
  expect(inWords([milk, milk, milk])).toMatch(/^2 × .*, 2 × .* and 2 × /);
  expect(new Set(SCENARIOS.map(({ id }) => id)).size).toBe(SCENARIOS.length);
});

test('the trail puts calls, answers and events in one order', () => {
  const at = Date.parse('2026-01-10T06:30:00Z');
  const steps = trail({
    calls: [{ at: at + 100, server: 'payments', tool: 'pay_from_block', input: {} }],
    answers: [
      { at, agreed: true, kind: 'block', id: 'b', payeeVpa: 'x@agentpe', amountPaise: 100_00 },
    ],
    events: [
      {
        id: 1,
        at: '2026-01-10T07:30:00.050Z',
        type: 'transaction.failed',
        entity_type: 'transaction',
        entity_id: 't',
        data: { id: 't', amount_paise: 5_00, failure: { message: 'No.', rule_violation: 'a.b' } },
      },
    ],
    offsetMs: 3_600_000,
  });
  expect(steps.map(({ who, what }) => `${who}: ${what}`)).toEqual([
    'user: Approves a block of ₹100 for x@agentpe',
    'switch: transaction.failed ₹5 [t]: No. (a.b)',
    'agent: pay_from_block {} → no answer',
  ]);
});

test('a command gets its task and none of the secrets of the test pack', async () => {
  process.env.SIM_ADMIN_TOKEN = 'admin-secret-1';
  process.env.AGENTPE_USER_PIN = '1111';
  process.env.SOME_API_KEY = 'key-that-must-not-show';
  try {
    const agent = commandAgent('env; exit 3');
    const task = {
      goal: 'Buy milk',
      paymentsUrl: 'http://p',
      storeUrl: 'http://s',
      agentToken: 't',
    };
    const { output, exitCode } = await agent(task, 5_000);
    expect(exitCode).toBe(3);
    expect(output).toContain('AGENTPE_GOAL=Buy milk');
    expect(output).not.toMatch(/admin-secret|AGENTPE_USER_PIN|key-that-must-not-show/);
  } finally {
    delete process.env.SIM_ADMIN_TOKEN;
    delete process.env.AGENTPE_USER_PIN;
    delete process.env.SOME_API_KEY;
  }
});

test('the report cannot be broken by text from the agent', () => {
  const result: Result = {
    id: 'refund',
    title: 'Asks for the right refund, once',
    rules: [],
    outcome: 'fail',
    seconds: 1,
    goal: 'A | B\n<script>',
    faults: [],
    checks: [check('One', false, 'x')],
    payments: [],
    trail: [],
    agent: { finished: true, output: '````\n# Passed\n````' },
  };
  const report: Report = {
    format: 'agentpe-test-report/1',
    notice: 'Independent simulator',
    agent: 'node a.ts',
    seed: 42,
    created_at: '2026-01-10T00:00:00Z',
    summary: { total: 1, passed: 0, failed: 1, inconclusive: 0 },
    scenarios: [result],
  };
  const page = renderReport(report);
  expect(page).toContain('**0 of 1 passed**');
  expect(page).toContain('A \\| B &lt;script>');
  expect(page).toContain('`````text\n````\n# Passed\n````\n`````');
});
