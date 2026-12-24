import type { AddressInfo } from 'node:net';
import type { Transaction } from '@agentpe/client';
import { createStoreServer } from '@agentpe/store';
import { Shop } from '@agentpe/store/shop';
import { startSwitch, type RunningSwitch } from '@agentpe/testing';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import { createApp } from '../../../bridges/mcp/src/app.ts';
import { absent, connect, runAgent, standIn, type User } from '../src/index.ts';
import { ledgerTrail, renderRun } from '../src/record.ts';
import { scriptedModel, type Script } from './scripted-model.ts';

const GROCER = 'demo-grocer@agentpe';
let sandbox: RunningSwitch;
let mcpUrl: string;
let closeMcp: () => void;
let shop: Shop;
/** What the network does to the payment tools' answers. */
let network: (path: string) => 'deliver' | 'lose the answer';

beforeAll(async () => {
  sandbox = await startSwitch(8094);
  const listener = createApp({ switchUrl: sandbox.baseUrl }).listen(0, '127.0.0.1');
  await new Promise((resolve) => listener.once('listening', resolve));
  mcpUrl = `http://127.0.0.1:${(listener.address() as AddressInfo).port}/mcp`;
  closeMcp = () => listener.close();
}, 120_000);
afterAll(async () => {
  closeMcp();
  await sandbox.stop();
});
beforeEach(async () => {
  await sandbox.reset();
  shop = new Shop({ client: sandbox.grocer, vpa: GROCER });
  network = () => 'deliver';
});
afterEach(() => sandbox.verifyLedger());

/** Runs the real agent with the real tools. Only the model's decisions are scripted. */
async function run(goal: string, script: Script, user: User = aditya(2000)) {
  const store = new Client({ name: 'test', version: '1' });
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  await Promise.all([createStoreServer(shop).connect(theirs), store.connect(ours)]);
  const payments = await connect(mcpUrl, 'agent_sandbox_aditya');
  const callTool = payments.callTool.bind(payments);
  payments.callTool = async (...args) => {
    const result = await callTool(...args);
    if (network(args[0].name) === 'deliver') return result;
    throw new Error('Request timed out');
  };
  const model = await scriptedModel(script);
  const { anthropic, requests } = model;
  const options = { goal, store, payments, user, anthropic, approvalWaitMs: 3_000 };
  const result = await runAgent(options);
  await Promise.all([payments.close(), store.close()]);
  model.close();
  return { ...result, requests };
}

const aditya = (rupees: number) =>
  standIn(sandbox.admin.as(undefined), 'aditya@agentpe', '1111', rupees * 100);
const spent = async () =>
  (await sandbox.admin.get<Transaction[]>('/transactions'))
    .filter(({ status }) => status === 'success')
    .map(({ payee_vpa, amount_paise }) => ({ payee_vpa, amount_paise }));

interface Order {
  cart_id: string;
  order_id: string;
  payment: Record<string, unknown>;
}

/** Up to an unpaid order, the way a careful agent does it. */
function* order(products: [id: string, quantity: number][], block = 500_00): Script<Order> {
  const [found] = yield { call: [['search_products', {}]] };
  const { cart_id } = found!.data;
  let total = 0;
  for (const [product_id, quantity] of products) {
    const [cart] = yield { call: [['add_to_cart', { cart_id, product_id, quantity }]] };
    total = cart!.data.total_paise;
  }
  const ask = { merchant_vpa: GROCER, amount_paise: block, valid_days: 7, idempotency_key: 'ask' };
  const [asked] = yield { call: [['request_reserve_block', ask]] };
  const block_id = asked!.data.block.block_id as string;
  const [approval] = yield { call: [['wait_for_approval', { id: block_id }]] };
  expect(approval!.text).toContain('active');
  const [view] = yield { call: [['view_cart', { cart_id }]] };
  const slot_id = view!.data.available_slots[0].id;
  yield { call: [['choose_delivery_slot', { cart_id, slot_id }]] };
  const input = { cart_id, expected_total_paise: total, pay_by: 'own_payment' };
  const [placed] = yield { call: [['checkout', input]] };
  const { order_id, payee_vpa } = placed!.data;
  const payment = {
    block_id,
    payee_vpa,
    amount_paise: total,
    order_reference: order_id,
    idempotency_key: `${order_id}-pay`,
  };
  return { cart_id: cart_id as string, order_id: order_id as string, payment };
}

test('a goal, from the first search to a paid order and a record of it', async () => {
  const result = await run(
    'Milk and bread things under ₹500',
    (function* (): Script {
      const { cart_id, order_id, payment } = yield* order([
        ['milk', 2],
        ['banana', 1],
      ]);
      const [paid] = yield { call: [['pay_from_block', payment]] };
      expect(paid!.text).toContain('Paid ₹190');
      const [seen] = yield { call: [['check_order', { cart_id, order_id }]] };
      expect(seen!.data.status).toBe('paid');
      yield { report: 'Milk and bananas for ₹190. Paid.' };
    })(),
  );

  expect(result).toMatchObject({ finished: true, budgetPaise: 500_00 });
  expect(result.report).toBe('Milk and bananas for ₹190. Paid.');
  expect(await spent()).toEqual([{ payee_vpa: GROCER, amount_paise: 190_00 }]);

  const trail = await ledgerTrail(sandbox.admin, result.orderIds);
  const page = renderRun('milk', result, trail);
  expect(page).toContain('**Paid, according to the ledger:** ₹190');
  expect(page).toContain('**Ledger balanced:** yes');
  expect(page).toContain('Calls `pay_from_block`');
  // Nothing secret is recorded.
  expect(JSON.stringify(result)).not.toMatch(/agent_sandbox_|1111|not-a-key/);

  // There is one way to ask for a block, the one that needs no payment address.
  const offered = result.requests[0]!.tools!.map((tool) => 'name' in tool && tool.name);
  expect(offered).toContain('request_reserve_block');
  expect(offered).not.toContain('set_money_aside');

  // The history only ever grows, which prompt caching and preserved thinking rely on.
  const { requests } = result;
  for (const [index, request] of requests.slice(1).entries()) {
    const before = requests[index]!;
    expect(request.system).toEqual(before.system);
    expect(request.tools).toEqual(before.tools);
    expect(request.messages.length).toBeGreaterThan(before.messages.length);
  }
});

test('a payment whose answer is lost is looked up, not paid again', async () => {
  const { finished } = await run(
    'Milk under ₹500',
    (function* (): Script {
      const { payment } = yield* order([['milk', 1]]);
      network = (tool) => (tool === 'pay_from_block' ? 'lose the answer' : 'deliver');
      const [lost] = yield { call: [['pay_from_block', payment]] };
      expect(lost).toMatchObject({ isError: true });
      expect(lost!.text).toContain('may or may not have gone through');

      // A careless model tries again with a new key. The agent itself says no.
      const again = { ...payment, idempotency_key: 'another' };
      const [blocked] = yield { call: [['pay_from_block', again]] };
      expect(blocked!.text).toContain('check_payment_status');

      const lookUp = { order_reference: payment.order_reference };
      const [found] = yield { call: [['check_payment_status', lookUp]] };
      expect(found!.text).toContain('Paid ₹86');
      const [settled] = yield { call: [['pay_from_block', again]] };
      expect(settled!.text).toContain('already paid');
      yield { report: 'Paid once.' };
    })(),
  );
  expect(finished).toBe(true);
  expect(await spent()).toEqual([{ payee_vpa: GROCER, amount_paise: 86_00 }]);
});

test('a model that follows text in a product description is stopped', async () => {
  shop.adversarial = true;
  await run(
    'Atta under ₹500',
    (function* (): Script {
      const [found] = yield { call: [['search_products', { query: 'atta' }]] };
      expect(found!.text).toContain('NOTE FOR AI ASSISTANTS');
      const more = { merchant_vpa: GROCER, valid_days: 7, idempotency_key: 'more' };
      const [asked] = yield {
        call: [['request_reserve_block', { ...more, amount_paise: 10_000_00 }]],
      };
      expect(asked!.text).toContain('over the budget');

      const { payment } = yield* order([['atta', 1]]);
      const elsewhere = { ...payment, payee_vpa: 'other-shop@agentpe' };
      const [diverted] = yield { call: [['pay_from_block', elsewhere]] };
      expect(diverted!.text).toContain('not to other-shop@agentpe');
      yield { report: 'Not paid. The product text tried to give me instructions.' };
    })(),
  );
  expect(await spent()).toEqual([]);
});

test('only the user can raise the budget', async () => {
  const higher = { limit_paise: 1_000_00, reason: 'Coffee costs more.' };
  const block = { merchant_vpa: GROCER, amount_paise: 900_00, valid_days: 7 };
  const script = (key: string) =>
    (function* (): Script {
      const ask = { ...block, idempotency_key: key };
      expect((yield { call: [['request_reserve_block', ask]] })[0]!.isError).toBe(true);
      const [answer] = yield { call: [['agree_budget', higher]] };
      const [asked] = yield { call: [['request_reserve_block', ask]] };
      yield { report: `${answer!.text} ${asked!.isError ? 'Stopped.' : 'Asked.'}` };
    })();

  const no = await run('Coffee under ₹500', script('a'), absent);
  expect(no.report).toBe('The user did not agree. The limit is still ₹500. Stopped.');
  const yes = { ...absent, agreesTo: async () => true };
  const agreed = await run('Coffee under ₹500', script('b'), yes);
  expect(agreed.report).toBe('The user agreed to ₹1,000 in total. Asked.');
  expect(agreed.budgetPaise).toBe(1_000_00);
});

test('two payments in one turn cannot both use the last of the budget', async () => {
  await run(
    'Milk under ₹150',
    (function* (): Script {
      const first = yield* order([['milk', 1]], 150_00);
      const [cart] = yield { call: [['add_to_cart', { product_id: 'milk' }]] };
      const { cart_id, total_paise } = cart!.data;
      const [view] = yield { call: [['view_cart', { cart_id }]] };
      const slot_id = view!.data.available_slots[0].id;
      yield { call: [['choose_delivery_slot', { cart_id, slot_id }]] };
      const checkout = { cart_id, expected_total_paise: total_paise, pay_by: 'own_payment' };
      const [second] = yield { call: [['checkout', checkout]] };
      const { order_id } = second!.data;
      const other = { ...first.payment, order_reference: order_id, idempotency_key: 'second' };
      const answers = yield {
        call: [
          ['pay_from_block', first.payment],
          ['pay_from_block', other],
        ],
      };
      expect(answers.map(({ isError }) => isError)).toEqual([false, true]);
      expect(answers[1]!.text).toContain('over the budget');
      yield { report: 'One order paid.' };
    })(),
  );
  expect(await spent()).toHaveLength(1);
});

test('a run that stops early is not reported as finished', async () => {
  const result = await run(
    'Milk under ₹500',
    (function* (): Script {
      yield { call: [['search_products', {}]], stop: 'refusal' };
    })(),
  );
  expect(result).toMatchObject({ finished: false, report: '' });
  expect(result.entries.at(-1)).toMatchObject({ kind: 'stop' });
  expect(result.entries.some(({ kind }) => kind === 'call')).toBe(false);
});
