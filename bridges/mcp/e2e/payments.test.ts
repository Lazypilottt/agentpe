import type { AddressInfo } from 'node:net';
import { fileURLToPath } from 'node:url';
import { startSwitch, type RunningSwitch } from '@agentpe/testing';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../src/app.ts';

const GROCER = 'demo-grocer@agentpe';
let sandbox: RunningSwitch;
let url: URL;
let close: () => void;

beforeAll(async () => {
  sandbox = await startSwitch(8091);
  const listener = createApp({ switchUrl: sandbox.baseUrl }).listen(0, '127.0.0.1');
  await new Promise((resolve) => listener.once('listening', resolve));
  url = new URL(`http://127.0.0.1:${(listener.address() as AddressInfo).port}/mcp`);
  close = () => listener.close();
}, 120_000);
afterAll(async () => {
  close();
  await sandbox.stop();
});
beforeEach(() => sandbox.reset());
afterEach(() => sandbox.verifyLedger());

/** Calls a tool and returns its data. `$text` is what the agent reads. */
type Call = (name: string, args?: Record<string, unknown>) => Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function connect(token = 'agent_sandbox_asha'): Promise<Call> {
  const client = new Client({ name: 'test-agent', version: '1' });
  const headers = { Authorization: `Bearer ${token}` };
  await client.connect(
    new StreamableHTTPClientTransport(url, { requestInit: { headers } }) as never,
  );
  return calls(client);
}

function calls(client: Client): Call {
  return async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [first] = result.content as { text: string }[];
    return { ...(result.structuredContent as object), $text: first!.text };
  };
}

test('a block request, the user’s approval, two payments and a refund', async () => {
  const call = await connect();
  expect((await call('list_funding_options')).$text).toContain('not allowed you to spend');

  const { block } = await call('request_reserve_block', {
    merchant_vpa: GROCER,
    amount_paise: 1_000_00,
    valid_days: 7,
    reason: 'Weekly groceries',
    idempotency_key: 'ask-1',
  });
  const pay = (order: string, amount_paise: number) =>
    call('pay_from_block', {
      block_id: block.block_id,
      payee_vpa: GROCER,
      amount_paise,
      order_reference: order,
      idempotency_key: `pay-${order}`,
    });
  expect((await pay('early', 100_00)).error.code).toBe('block_requested');

  const asha = await sandbox.signIn('asha', '1111');
  await asha.post(`/reserve/blocks/${block.block_id}/approve`, { pin: '1111' });
  expect((await call('check_payment_status', { id: block.block_id })).$text).toContain(
    '₹1,000 left',
  );

  const first = await pay('order-1', 350_00);
  expect(first.$text).toContain('Paid ₹350 to demo-grocer@agentpe.');
  expect((await pay('order-2', 400_00)).payment.status).toBe('success');
  // A repeat after a lost answer pays nothing more.
  expect((await pay('order-2', 400_00)).payment.status).toBe('success');

  const tooMuch = await pay('order-3', 250_01);
  expect(tooMuch.$text).toBe(
    'Refused: Only ₹250 is left in this block. (rule reserve.debit.within_remaining)',
  );

  const refund = await call('request_refund', {
    transaction_id: first.payment.transaction_id,
    amount_paise: 50_00,
    reason: 'Broken eggs',
    idempotency_key: 'refund-1',
  });
  expect(refund.$text).toContain('Refunded ₹50 from Demo Grocer.');
  const status = await call('check_payment_status', { order_reference: 'order-1' });
  expect(status.payments).toMatchObject([{ status: 'success', refunded: '₹50' }]);
  expect(status.$text).toContain('Paid ₹350 to demo-grocer@agentpe.');
  expect(status.refunds).toMatchObject([{ status: 'success', amount: '₹50' }]);

  // Trying the same order again fails, but the answer still says it was paid.
  await call('pay_from_block', {
    block_id: block.block_id,
    payee_vpa: GROCER,
    amount_paise: 350_00,
    order_reference: 'order-1',
    idempotency_key: 'a-new-key',
  });
  const again = await call('check_payment_status', { order_reference: 'order-1' });
  expect(again.$text).toContain('Paid ₹350');
  expect(again.payments).toHaveLength(2);
  // 50,000 less 750 spent and 250 still set aside, plus the refund.
  expect(await asha.get('/me')).toMatchObject({
    available_paise: 49_050_00,
    blocked_paise: 250_00,
  });
});

test('a delegated payment waits for the user', async () => {
  const asha = await sandbox.signIn('asha', '1111');
  await asha.post('/circle/delegations', {
    secondary_type: 'ai',
    secondary: 'agt_asha-helper',
    mode: 'partial',
    pin: '1111',
  });
  const call = await connect();
  const { delegations } = await call('list_funding_options');
  expect(delegations).toMatchObject([{ user_approves_each_payment: true }]);
  const pay = (amount_paise: number, idempotency_key: string) =>
    call('pay_via_delegation', {
      delegation_id: delegations[0].delegation_id,
      payee_vpa: GROCER,
      amount_paise,
      order_reference: 'order-9',
      idempotency_key,
    });
  expect((await pay(5_000_01, 'a')).error.rule_violation).toBe('circle.cooling.cap');
  const { request } = await pay(120_00, 'b');
  expect((await call('check_payment_status', { order_reference: 'order-9' })).$text).toContain(
    'Waiting for the user',
  );
  await asha.pay(`/circle/approvals/${request.approval_id}/approve`, { pin: '1111' });
  expect((await call('check_payment_status', { id: request.approval_id })).$text).toContain(
    'Approved. Paid ₹120',
  );
});

test('software under full delegation asks for a tap instead of failing', async () => {
  const asha = await sandbox.signIn('asha', '1111');
  await asha.post('/circle/delegations', {
    secondary_type: 'software',
    secondary: 'agt_asha-helper',
    mode: 'full',
    pin: '1111',
  });
  const call = await connect();
  const { delegations } = await call('list_funding_options');
  const paid = await call('pay_via_delegation', {
    delegation_id: delegations[0].delegation_id,
    payee_vpa: GROCER,
    amount_paise: 90_00,
    idempotency_key: 'c',
  });
  expect(paid.result).toBe('NEEDS_APPROVAL');
  expect(await asha.get('/me/approvals')).toMatchObject([
    { kind: 'user_action', status: 'pending' },
  ]);
});

test('a request without a token, or with a wrong one, gets nowhere', async () => {
  const body = { jsonrpc: '2.0', id: 1, method: 'tools/list' };
  const response = await fetch(url, { method: 'POST', body: JSON.stringify(body) });
  expect(response.status).toBe(401);
  const wrong = await connect('agent_wrong');
  expect((await wrong('list_funding_options')).error.code).toBe('unauthorized');
});

test('the same tools work over stdio', async () => {
  const client = new Client({ name: 'test-agent', version: '1' });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: [fileURLToPath(new URL('../src/stdio.ts', import.meta.url))],
      env: { AGENTPE_SWITCH_URL: sandbox.baseUrl, AGENTPE_AGENT_TOKEN: 'agent_sandbox_asha' },
    }),
  );
  expect((await calls(client)('list_funding_options')).blocks).toEqual([]);
  await client.close();
});
