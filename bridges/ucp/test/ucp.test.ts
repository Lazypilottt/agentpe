import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { hashOf, signingKey, type PaymentAnswer } from '@agentpe/ap2';
import type { PaymentResult } from '@agentpe/client';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';
import { flattenedVerify } from 'jose';
import canonicalize from 'canonicalize';
import { beforeEach, expect, it, vi } from 'vitest';
import {
  HANDLER_ID,
  UCP_VERSION,
  UcpShop,
  samplePlatform,
  type Business,
  type Payments,
} from '../src/index.ts';

const SHOP = 'https://shop.example';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Body = Record<string, any>;

const ajv = new Ajv2020({ strict: false, allErrors: true });
(addFormats as unknown as (ajv: Ajv2020) => void)(ajv);
const schemas = readFileSync(new URL('./schemas/ucp-2026-08-25.json', import.meta.url), 'utf8');
for (const schema of JSON.parse(schemas) as object[]) ajv.addSchema(schema);

/** Checks a body against UCP's own schema. */
function valid(name: string, body: unknown) {
  const check = ajv.getSchema(`https://ucp.dev/schemas/${name}`)!;
  check(body);
  expect(check.errors ?? []).toEqual([]);
}

/** A shop that sells apples for ₹50. */
class Apples implements Business {
  seller = { id: 'apples@agentpe', name: 'Apples', website: SHOP };
  price = 50_00;
  quantity = 0;
  orders = 0;

  fill = (_cart: string | undefined, lines: { id: string; quantity: number }[]) => {
    if (lines.some(({ id }) => id !== 'apple')) {
      return Promise.reject(
        Object.assign(new Error('We sell only apples.'), { code: 'item_unavailable' }),
      );
    }
    this.quantity = lines[0]!.quantity;
    return Promise.resolve('cart');
  };
  quote = () => {
    const total = this.price * this.quantity;
    const line = { id: 'apple', title: 'Apple', price: this.price, quantity: this.quantity };
    return Promise.resolve({
      lines: [line],
      subtotal: total,
      discount: 0,
      delivery: 20_00,
      total: total + 20_00,
      arrives: 'Tomorrow.',
    });
  };
  buy: Business['buy'] = async (_cart, _total, take) => {
    const refusal = await take('ord_1');
    if (refusal) throw Object.assign(new Error(refusal.message), { code: refusal.code });
    this.orders++;
    return { id: 'ord_1', status: 'paid' };
  };
  order = () => Promise.resolve({ id: 'ord_1', status: 'paid' as const });
  orderUrl = (id: string) => `${SHOP}/orders/${id}`;
}

const signer = await signingKey();
const redeem = vi.fn<Payments['redeem']>();
const mandate = vi.fn<NonNullable<Payments['mandate']>>();
let apples: Apples;
let shop: UcpShop;

beforeEach(() => {
  apples = new Apples();
  redeem.mockReset().mockResolvedValue({ msg: 'RespPay', result: 'SUCCESS' } as PaymentResult);
  mandate.mockReset().mockResolvedValue({ status: 'paid' } as PaymentAnswer);
  shop = open();
});
const open = (platforms: string[] = []) =>
  new UcpShop({
    business: apples,
    payments: {
      findKey: () => Promise.resolve(undefined),
      now: () => Promise.resolve(0),
      redeem,
      mandate,
    },
    signer,
    platforms,
  });

async function call(
  method: string,
  path: string,
  body?: object,
  { platform = `${SHOP}/ucp/platforms/basic`, key }: { platform?: string; key?: string } = {},
): Promise<{ status: number; body: Body; headers: Headers }> {
  const response = await shop.handle(
    new Request(SHOP + path, {
      method,
      headers: {
        'UCP-Agent': `profile="${platform}"`,
        ...(key && { 'Idempotency-Key': key }),
      },
      ...(body && { body: JSON.stringify(body) }),
    }),
  );
  return {
    status: response.status,
    body: (await response.json()) as Body,
    headers: response.headers,
  };
}

const SESSIONS = '/ucp/checkout-sessions';
const apple = (quantity = 1) => ({ line_items: [{ item: { id: 'apple' }, quantity }] });
const pay = {
  payment: {
    instruments: [
      {
        id: 'pay_1',
        handler_id: HANDLER_ID,
        type: 'upi_reserve_pay',
        credential: { type: 'agentpe_payment_token', token: 'ptk' },
      },
    ],
  },
};

it('publishes profiles that follow the UCP schema', async () => {
  const profile = await call('GET', '/.well-known/ucp');
  valid('profile.json#/$defs/business_schema', profile.body);
  expect(profile.headers.get('cache-control')).toBe('public, max-age=300');
  expect(JSON.stringify(profile.body)).not.toContain('"d":');
  for (const kind of ['basic', 'ap2']) {
    const { body } = await call('GET', `/ucp/platforms/${kind}`);
    valid('profile.json#/$defs/platform_schema', body);
  }
});

it('sells through a checkout that follows the UCP schema at every step', async () => {
  const created = await call('POST', SESSIONS, apple());
  expect(created.status).toBe(201);
  valid('shopping/checkout.json', created.body);
  expect(created.body).toMatchObject({ status: 'ready_for_complete', currency: 'INR' });
  expect(created.body['ap2']).toBeUndefined();

  const path = `${SESSIONS}/${created.body['id']}`;
  const updated = await call('PUT', path, apple(3));
  expect(updated.body['totals'].at(-1)).toEqual({ type: 'total', amount: 170_00 });

  const unknown = { line_items: [{ item: { id: 'pear' }, quantity: 1 }] };
  const kept = (await call('PUT', path, unknown)).body;
  valid('shopping/checkout.json', kept);
  expect(kept['messages'].at(-1)).toMatchObject({
    code: 'item_unavailable',
    severity: 'recoverable',
  });
  expect(kept['line_items'][0].quantity).toBe(3);

  redeem.mockResolvedValueOnce({
    msg: '',
    result: 'FAILURE',
    error: { code: 'x', message: 'Not enough.', rule_violation: 'a.rule' },
  });
  const refused = (await call('POST', `${path}/complete`, pay)).body;
  valid('shopping/checkout.json', refused);
  expect(refused['status']).toBe('ready_for_complete');
  expect(refused['messages'].at(-1).content).toBe('Not enough. (rule a.rule)');

  const done = (await call('POST', `${path}/complete`, pay)).body;
  valid('shopping/checkout.json', done);
  expect(done).toMatchObject({ status: 'completed', order: { id: 'ord_1' } });
  expect(redeem).toHaveBeenLastCalledWith('ptk', 170_00, 'ord_1');

  // Nothing can change or be paid again after that.
  expect((await call('PUT', path, apple())).body['messages'].at(-1).code).toBe('checkout_closed');
  await call('POST', `${path}/complete`, pay);
  await call('POST', `${path}/cancel`);
  expect((await call('GET', path)).body['status']).toBe('completed');
  expect(apples.orders).toBe(1);
});

it('charges one payment when a request to complete is sent twice at once', async () => {
  const { body } = await call('POST', SESSIONS, apple());
  const path = `${SESSIONS}/${body['id']}/complete`;
  const answers = await Promise.all([call('POST', path, pay), call('POST', path, pay)]);
  expect(answers.map((answer) => answer.body['status'] as string).sort()).toEqual([
    'complete_in_progress',
    'completed',
  ]);
  expect(redeem).toHaveBeenCalledTimes(1);
});

it('repeats an answer for the same key and refuses another request with it', async () => {
  const first = await call('POST', SESSIONS, apple(), { key: 'k' });
  expect((await call('POST', SESSIONS, apple(), { key: 'k' })).body['id']).toBe(first.body['id']);
  expect((await call('POST', SESSIONS, apple(2), { key: 'k' })).status).toBe(409);
});

it('signs every checkout when AP2 was agreed, and then takes only mandates', async () => {
  const platform = `${SHOP}/ucp/platforms/ap2`;
  const { body } = await call('POST', SESSIONS, apple(), { platform });
  valid('common/payment_ap2_mandate.json#/$defs/dev.ucp.shopping.checkout', body);
  const { ap2, ...checkout } = body;
  const [header, , signature] = (ap2.merchant_authorization as string).split('.');
  const payload = Buffer.from(canonicalize(checkout)!).toString('base64url');
  const key = { ...signer.publicJwk };
  await flattenedVerify({ protected: header!, payload, signature: signature! }, key);
  expect(await hashOf(payload)).toHaveLength(43);

  // Naming a simpler platform later does not switch the mandates off.
  const refused = await call('POST', `${SESSIONS}/${body['id']}/complete`, pay);
  expect(refused.body['messages'].at(-1).content).toContain('ap2_payment_mandate');
  expect(redeem).not.toHaveBeenCalled();
});

it('explains why it cannot work with a platform', async () => {
  const profiles: Record<string, [number, unknown]> = {
    '/good': [200, samplePlatform(false)],
    '/old': [200, { ucp: { version: '2026-01-11', capabilities: {} } }],
    '/none': [200, { ucp: { version: UCP_VERSION, capabilities: {} } }],
    '/bad': [200, { hello: 'world' }],
    '/moved': [302, {}],
  };
  const server = createServer((request, response) => {
    const [status, body] = profiles[request.url!] ?? [500, {}];
    response.writeHead(status, { Location: '/good' }).end(JSON.stringify(body));
  }).listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  shop = open([...Object.keys(profiles), '/gone'].map((path) => at + path));
  const answer = async (platform: string) => {
    const { status, body } = await call('POST', SESSIONS, apple(), { platform });
    return [status, body['code'] ?? body['messages']?.[0].code];
  };
  expect((await call('POST', SESSIONS, apple(), { platform: `${at}/good` })).status).toBe(201);
  expect(await answer(`${at}/old`)).toEqual([422, 'version_unsupported']);
  expect(await answer(`${at}/none`)).toEqual([200, 'capabilities_incompatible']);
  expect(await answer(`${at}/bad`)).toEqual([422, 'profile_malformed']);
  expect(await answer(`${at}/moved`)).toEqual([424, 'profile_unreachable']);
  expect(await answer(`${at}/gone`)).toEqual([424, 'profile_unreachable']);
  expect(await answer('not a url')).toEqual([400, 'invalid_profile_url']);
  // An address the shop was not told about is never fetched.
  expect(await answer('http://169.254.169.254/latest')).toEqual([403, 'unknown_platform']);
  server.close();
});

it('answers unknown checkouts and unusable requests with a UCP error', async () => {
  const missing = await call('GET', `${SESSIONS}/chk_none`);
  expect(missing.status).toBe(404);
  valid('common/types/error_response.json', missing.body);
  const empty = await call('POST', SESSIONS, { line_items: [] });
  expect(empty.status).toBe(400);
  const pear = await call('POST', SESSIONS, {
    line_items: [{ item: { id: 'pear' }, quantity: 1 }],
  });
  valid('common/types/error_response.json', pear.body);
  expect(pear.body['messages'][0].code).toBe('item_unavailable');
  expect((await call('DELETE', SESSIONS)).status).toBe(404);
});
