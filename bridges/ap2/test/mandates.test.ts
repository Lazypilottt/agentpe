import { readFileSync } from 'node:fs';
import { decodeJwt, exportJWK, generateKeyPair, type JWK } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  checkoutViolations,
  hashOf,
  openCheckoutMandate,
  openPaymentMandate,
  paymentMandate,
  paymentViolations,
  readMandateChain,
  readOpenMandate,
  signClosedMandate,
  signOpenMandate,
  type OpenCheckoutMandate,
  type OpenPaymentMandate,
  type PaymentMandate,
  type PublicKey,
} from '../src/index.ts';

const NOW = 1_800_000_000;
const grocer = { id: 'demo-grocer@agentpe', name: 'Demo Grocer', website: 'http://shop.example' };
const shapes = { open: openPaymentMandate, closed: paymentMandate };
const to = { audience: grocer.id, nonce: 'chk_1', now: NOW };

const publicPart = ({ kty, crv, x, y }: JWK) => ({ kty, crv, x, y }) as PublicKey;
const newKey = async (kid: string): Promise<JWK> => ({
  ...(await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey)),
  kid,
});

let user: JWK;
let agent: JWK;
beforeAll(async () => {
  user = await newKey('user');
  agent = await newKey('agent');
});
const findKey = (kid: string) => Promise.resolve(kid === 'user' ? publicPart(user) : undefined);

const open = (constraints: object[] = [], extra: object = {}) => ({
  vct: 'mandate.payment.open.1',
  constraints,
  cnf: { jwk: publicPart(agent) },
  exp: NOW + 86_400,
  ...extra,
});
const payment = (paise = 320_00, extra: object = {}): PaymentMandate => ({
  vct: 'mandate.payment.1',
  transaction_id: 'hash',
  payee: grocer,
  payment_amount: { amount: paise, currency: 'INR' },
  payment_instrument: { id: 'blk_1', type: 'upi_reserve_pay' },
  ...extra,
});
const read = (chain: string, expected = to) => readMandateChain(chain, shapes, findKey, expected);
const code = (promise: Promise<unknown>) =>
  promise.then(
    () => 'accepted',
    (error: { code: string }) => error.code,
  );

describe('reading mandates', () => {
  it('reads what the official AP2 SDK writes', async () => {
    const sdk = JSON.parse(
      readFileSync(new URL('./fixtures/sdk.json', import.meta.url), 'utf8'),
    ) as { user_key: PublicKey; open: string; chain: string; transaction_id: string };
    const now = decodeJwt(sdk.chain.split('~~')[1]!.split('~')[0]!).iat!;
    const key = () => Promise.resolve(sdk.user_key);
    const chain = await readMandateChain(sdk.chain, shapes, key, {
      audience: grocer.id,
      nonce: 'chk_example',
      now,
    });
    expect(chain.closed.payment_amount).toEqual({ amount: 320_00, currency: 'INR' });
    expect(chain.closed.transaction_id).toBe(sdk.transaction_id);
    expect(chain.open.hash).toBe(await hashOf(sdk.open));
    expect(chain.open.content.constraints).toHaveLength(2);
  });

  it('refuses a mandate that someone changed, copied or signed with another key', async () => {
    const token = await signOpenMandate(user, open());
    const good = await signClosedMandate(agent, token, payment(), to);
    expect((await read(good)).closed.payee.id).toBe(grocer.id);

    // A larger amount in the disclosed part, under the agent's old signature.
    const parts = good.split('~');
    const [salt, content] = JSON.parse(Buffer.from(parts.at(-2)!, 'base64url').toString()) as [
      string,
      PaymentMandate,
    ];
    content.payment_amount.amount = 9_999_00;
    parts[parts.length - 2] = Buffer.from(JSON.stringify([salt, content])).toString('base64url');
    expect(await code(read(parts.join('~')))).toBe('invalid_credential');

    const thief = await newKey('agent');
    expect(await code(read(await signClosedMandate(thief, token, payment(), to)))).toBe(
      'invalid_credential',
    );
    const forged = await signOpenMandate({ ...thief, kid: 'user' }, open());
    expect(await code(read(await signClosedMandate(agent, forged, payment(), to)))).toBe(
      'invalid_credential',
    );
    // The agent's closed mandate, moved under a second open mandate from the same user.
    const other = await signOpenMandate(user, open([], { exp: NOW + 90_000 }));
    const moved = `${other.slice(0, -1)}~~${good.split('~~')[1]}`;
    expect(await code(read(moved))).toBe('invalid_mandate');
  });

  it('refuses a mandate for someone else, another checkout or another time', async () => {
    const token = await signOpenMandate(user, open());
    const chain = await signClosedMandate(agent, token, payment(), to);
    expect(await code(read(chain, { ...to, audience: 'other-shop@agentpe' }))).toBe(
      'invalid_mandate',
    );
    expect(await code(read(chain, { ...to, nonce: 'chk_2' }))).toBe('invalid_mandate');
    expect(await code(read(chain, { ...to, now: NOW + 86_400 + 301 }))).toBe('expired_mandate');
    expect(await code(read(token))).toBe('invalid_mandate');
    expect(await code(read('nonsense~~nonsense'))).toBe('invalid_credential');
  });

  it('refuses limits it does not know and limits the agent hid', async () => {
    const unknown = await signOpenMandate(user, open([{ type: 'payment.only_on_fridays' }]));
    expect(await code(readOpenMandate(unknown, openPaymentMandate, findKey, NOW))).toBe(
      'unresolved_constraint',
    );
    const hidden = await signOpenMandate(user, {
      ...open([
        { type: 'checkout.line_items', items: [{ id: 'a', acceptable_items: [], quantity: 1 }] },
      ]),
      vct: 'mandate.checkout.open.1',
    });
    expect(await code(readOpenMandate(hidden, openCheckoutMandate, findKey, NOW))).toBe(
      'unresolved_constraint',
    );
  });
});

describe('limits on a payment', () => {
  const check = (limits: object[], paid = payment(), used = { payments: 0, paise: 0 }) =>
    paymentViolations(open(limits) as unknown as OpenPaymentMandate, paid, used, 'checkout');

  it('keeps to the amount, the budget and the number of payments', () => {
    const range = { type: 'payment.amount_range', currency: 'INR', max: 500_00 };
    expect(check([range])).toEqual([]);
    expect(check([range], payment(500_01))[0]).toContain('₹500.01 is more than the ₹500');
    // AP2 states a budget in rupees and other amounts in paise.
    const budget = { type: 'payment.budget', currency: 'INR', max: 1000 };
    const weekly = { type: 'payment.agent_recurrence', frequency: 'WEEKLY', max_occurrences: 3 };
    expect(check([budget, weekly], payment(), { payments: 2, paise: 680_00 })).toEqual([]);
    expect(check([budget, weekly], payment(), { payments: 2, paise: 681_00 })[0]).toContain(
      '₹319 of ₹1,000 is left',
    );
    expect(check([budget, weekly], payment(), { payments: 3, paise: 0 })[0]).toContain(
      'all of them',
    );
    expect(check([budget], payment(), { payments: 1, paise: 1 })[0]).toContain('for one payment');
  });

  it('keeps to the shop, the currency, the instrument and the checkout mandate', () => {
    const shop = { type: 'payment.allowed_payees', allowed: [grocer] };
    expect(check([shop])).toEqual([]);
    const other = { id: 'other-shop@agentpe', name: 'Demo Grocer', website: grocer.website };
    expect(check([shop], payment(1, { payee: other }))).toHaveLength(1);
    const dollars = { type: 'payment.amount_range', currency: 'USD', max: 500_00 };
    expect(check([dollars])).toHaveLength(1);
    const card = { type: 'payment.allowed_payment_instruments', allowed: [{ id: 'x', type: 'y' }] };
    expect(check([card])).toHaveLength(1);
    const linked = (id: string) => ({ type: 'payment.reference', conditional_transaction_id: id });
    expect(check([linked('checkout')])).toEqual([]);
    expect(check([linked('another')])).toHaveLength(1);
  });
});

describe('limits on a checkout', () => {
  const wish = (id: string, quantity: number, ...items: string[]) => ({
    id,
    quantity,
    acceptable_items: items.map((item) => ({ id: item, title: item })),
  });
  const check = (items: object[], cart: [string, number][], shop = grocer) =>
    checkoutViolations(
      {
        constraints: [
          { type: 'checkout.line_items', items },
          { type: 'checkout.allowed_merchants', allowed: [grocer] },
        ],
      } as OpenCheckoutMandate,
      { merchant: shop, line_items: cart.map(([id, quantity]) => ({ item: { id }, quantity })) },
    );

  it('allows only what was asked for, in at most that number', () => {
    expect(
      check(
        [wish('milk', 2, 'toned', 'full')],
        [
          ['toned', 1],
          ['full', 1],
        ],
      ),
    ).toEqual([]);
    expect(check([wish('milk', 2, 'toned', 'full')], [['toned', 3]])).toHaveLength(1);
    expect(
      check(
        [wish('milk', 2, 'toned')],
        [
          ['toned', 1],
          ['cola', 1],
        ],
      ),
    ).toEqual(['The user did not ask for cola, or not for that many.']);
    const stranger = { ...grocer, id: 'other-shop@agentpe' };
    expect(check([wish('milk', 1, 'toned')], [['toned', 1]], stranger)).toHaveLength(1);
  });

  it('finds a place for every item when wishes overlap', () => {
    const wishes = [wish('dairy', 2, 'milk', 'curd'), wish('milk', 1, 'milk')];
    expect(
      check(wishes, [
        ['milk', 1],
        ['curd', 2],
      ]),
    ).toEqual([]);
    expect(
      check(wishes, [
        ['milk', 2],
        ['curd', 2],
      ]),
    ).toHaveLength(1);
  });
});
