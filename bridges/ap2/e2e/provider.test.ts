import type { AddressInfo } from 'node:net';
import type { Block, SwitchClient } from '@agentpe/client';
import { startSwitch, type RunningSwitch } from '@agentpe/testing';
import { createLocalJWKSet, jwtVerify, type JWK, type JSONWebKeySet } from 'jose';
import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from 'vitest';
import {
  createApp,
  sandboxTime,
  signClosedMandate,
  signOpenMandate,
  signingKey,
  type PaymentAnswer,
} from '../src/index.ts';

const GROCER = { id: 'demo-grocer@agentpe', name: 'Demo Grocer' };
const DAY = 86_400;
let sandbox: RunningSwitch;
let url: string;
let close: () => void;

let aditya: SwitchClient;
let bankKey: JWK;
let agent: Awaited<ReturnType<typeof signingKey>>;
let now: number;

beforeAll(async () => {
  sandbox = await startSwitch(8093);
  const app = await createApp({ switchUrl: sandbox.baseUrl });
  await new Promise<void>((resolve) => app.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(app.address() as AddressInfo).port}`;
  close = () => app.close();
}, 120_000);
afterAll(async () => {
  close();
  await sandbox.stop();
});
beforeEach(async () => {
  await sandbox.reset();
  aditya = await sandbox.signIn('aditya', '1111');
  agent = await signingKey();
  const user = await signingKey();
  const { x, y } = user.publicJwk;
  bankKey = {
    ...user.key,
    kid: (await aditya.post<{ id: string }>('/me/device-keys', { x, y })).id,
  };
  now = await sandboxTime(sandbox.admin);
});
afterEach(() => sandbox.verifyLedger());

// eslint-disable-next-line @typescript-eslint/no-explicit-any
async function post(path: string, token: string, body: object): Promise<any> {
  const headers = { Authorization: `Bearer ${token}` };
  const response = await fetch(url + path, { method: 'POST', headers, body: JSON.stringify(body) });
  return response.json();
}

const WEEKLY = [
  { type: 'payment.allowed_payees', allowed: [GROCER] },
  { type: 'payment.budget', max: 500, currency: 'INR' },
  { type: 'payment.agent_recurrence', frequency: 'WEEKLY', max_occurrences: 3 },
];

const { kty, crv } = { kty: 'EC', crv: 'P-256' };
const authorize = (constraints: object[], exp: number | undefined = now + 7 * DAY) => {
  const { x, y } = agent.publicJwk;
  const cnf = { jwk: { kty, crv, x, y } };
  return signOpenMandate(bankKey, { vct: 'mandate.payment.open.1', constraints, cnf, exp });
};
const askForBlock = (open_payment_mandate: string) =>
  post('/ap2/block-requests', 'agent_sandbox_aditya', { open_payment_mandate });

async function approvedBlock(open: string): Promise<string> {
  const { block } = (await askForBlock(open)) as { block: Block };
  await aditya.post(`/reserve/blocks/${block.id}/approve`, { pin: '1111' });
  return block.id;
}

async function pay(open: string, block: string, order: string, amount: number) {
  const payment_mandate = await signClosedMandate(
    agent.key,
    open,
    {
      vct: 'mandate.payment.1',
      transaction_id: `hash-${order}`,
      payee: GROCER,
      payment_amount: { amount, currency: 'INR' },
      payment_instrument: { id: block, type: 'upi_reserve_pay' },
    },
    { audience: GROCER.id, nonce: `chk-${order}`, now },
  );
  return post('/ap2/payments', 'mk_sandbox_demo_grocer', {
    payment_mandate,
    checkout_id: `chk-${order}`,
    checkout_hash: `hash-${order}`,
    open_checkout_hash: 'none',
    order_reference: order,
  }) as Promise<PaymentAnswer>;
}

test('a weekly budget pays several times, with signed receipts, until it is used up', async () => {
  const open = await authorize(WEEKLY);
  const block = await approvedBlock(open);
  const first = await pay(open, block, 'one', 200_00);
  expect(first).toMatchObject({ status: 'paid', transaction: { client_ref: 'one' } });
  // Presenting it again gives the same payment, not a second one.
  const repeated = await pay(open, block, 'one', 200_00);
  expect(repeated.transaction!.id).toBe(first.transaction!.id);

  const keys = (await (await fetch(`${url}/.well-known/jwks.json`)).json()) as JSONWebKeySet;
  const { payload } = await jwtVerify(first.receipt!, createLocalJWKSet(keys));
  expect(payload).toMatchObject({ status: 'Success', payment_id: first.transaction!.id });

  expect((await pay(open, block, 'two', 250_00)).status).toBe('paid');
  const third = await pay(open, block, 'three', 100_00);
  expect(third).toMatchObject({
    status: 'refused',
    error: { message: "₹100 would exceed the user's budget: ₹50 of ₹500 is left." },
  });
  expect((await jwtVerify(third.receipt!, createLocalJWKSet(keys))).payload).toMatchObject({
    status: 'Error',
    error: 'unresolved_constraint',
  });
});

test('payments that arrive together cannot pass a limit together', async () => {
  const open = await authorize([...WEEKLY.slice(0, 2)]);
  const block = await approvedBlock(open);
  const orders = ['a', 'b', 'c', 'd'];
  const answers = await Promise.all(orders.map((order) => pay(open, block, order, 100_00)));
  // Without agent_recurrence, a mandate is for one payment.
  expect(answers.filter(({ status }) => status === 'paid')).toHaveLength(1);
  expect(await aditya.get(`/reserve/blocks/${block}`)).toMatchObject({ used_paise: 100_00 });
});

test('the switch still has the last word', async () => {
  const open = await authorize(WEEKLY);
  const block = await approvedBlock(open);
  await aditya.post(`/reserve/blocks/${block}/revoke`);
  expect((await pay(open, block, 'late', 100_00)).error).toMatchObject({
    code: 'block_revoked',
    rule_violation: 'reserve.block.user_revocable',
  });
  // The maximum validity of a block is a UPI rule, whatever the mandate says.
  const year = await askForBlock(await authorize(WEEKLY, now + 365 * DAY));
  expect(year.error.rule_violation).toBe('reserve.block.max_validity');
});

test('a mandate that cannot become a block is refused with the reason', async () => {
  const message = async (constraints: object[]) =>
    (await askForBlock(await authorize(constraints))).error.message as string;
  const [payee, budget] = WEEKLY as [object, object];
  expect(await message([budget])).toContain('exactly one shop');
  expect(await message([payee])).toContain('needs a budget');
  expect(await message([payee, { ...budget, currency: 'USD' }])).toContain('Indian rupees');
  // Another block of the same user does not count as the one made for this mandate.
  const open = await authorize(WEEKLY);
  await askForBlock(open);
  const { id } = await sandbox.agent.post<Block>('/reserve/block-requests', {
    merchant_vpa: 'other-shop@agentpe',
    amount_paise: 100_00,
    valid_days: 1,
  });
  expect((await pay(open, id, 'x', 100_00)).error!.message).toContain('does not name the block');
  expect((await post('/ap2/payments', 'agent_sandbox_aditya', {})).error.code).toBe('forbidden');
});
