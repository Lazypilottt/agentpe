import { signingKey } from '@agentpe/ap2';
import type { Block, Clock, SwitchClient, Transaction } from '@agentpe/client';
import { SignJWT, importJWK } from 'jose';
import {
  GROCER,
  STORE,
  ap2Pair,
  instrument,
  lineItems,
  mcpAgent,
  requestBlock,
  ucpAgent,
  type Answer,
} from './agents.ts';
import { admin, callTool, control, expect, openShop, signIn, test } from './sandbox.ts';

const CART = { atta: 1, 'toor-dal': 1, milk: 2 };
const LIMIT = 1_000_00;

const agent = admin.as('agent_sandbox_aditya');
const messages = (checkout: Answer) =>
  (checkout.messages ?? []) as { type: string; code?: string; content: string }[];
const problem = (checkout: Answer) => messages(checkout).find(({ type }) => type === 'error');
const amount = (checkout: Answer) =>
  (checkout.totals as { type: string; amount: number }[]).find(({ type }) => type === 'total')!
    .amount;
const approve = (aditya: SwitchClient, id: string) =>
  aditya.post(`/reserve/blocks/${id}/approve`, { pin: '1111' });
const inOneWeek = async () =>
  Math.floor(Date.parse((await admin.get<Clock>('/sim/clock')).now) / 1000) + 7 * 86_400;

/** A block at the shop, from the agent's request to the customer's PIN. */
async function newBlock(aditya: SwitchClient): Promise<string> {
  const { id } = await agent.post<Block>('/reserve/block-requests', {
    merchant_vpa: GROCER.id,
    amount_paise: LIMIT,
    valid_days: 7,
  });
  await approve(aditya, id);
  return id;
}

/** Called with the block just before the payment, when everything else is ready. */
type BeforePaying = (block: string) => Promise<unknown>;
const nothing: BeforePaying = async () => undefined;
type Page = Parameters<typeof openShop>[0];

/** Each path buys CART and returns the block it used and what the shop says was bought. */
const PATHS = {
  MCP: async (aditya: SwitchClient, _page: Page, beforePaying: BeforePaying) => {
    const store = await mcpAgent(`${STORE}/api/mcp`);
    const pay = await mcpAgent('http://localhost:8101/mcp', 'agent_sandbox_aditya');
    const { block } = await pay('request_reserve_block', {
      merchant_vpa: GROCER.id,
      amount_paise: LIMIT,
      valid_days: 7,
      reason: 'Groceries',
      idempotency_key: 'block',
    });
    await approve(aditya, block.block_id);
    let cart: Answer = {};
    for (const [product_id, quantity] of Object.entries(CART)) {
      cart = await store('add_to_cart', { product_id, quantity, cart_id: cart.cart_id });
    }
    const { cart_id } = cart;
    const { available_slots } = await store('view_cart', { cart_id });
    await store('choose_delivery_slot', { slot_id: available_slots[0].id, cart_id });
    const order = await store('checkout', {
      cart_id,
      expected_total_paise: cart.total_paise,
      pay_by: 'own_payment',
    });
    await beforePaying(block.block_id);
    await pay('pay_from_block', {
      block_id: block.block_id,
      payee_vpa: order.payee_vpa,
      amount_paise: order.total_paise,
      order_reference: order.order_id,
      idempotency_key: 'pay',
    });
    return {
      block: block.block_id as string,
      bought: await store('check_order', { cart_id, order_id: order.order_id }),
    };
  },

  WebMCP: async (aditya: SwitchClient, page: Page, beforePaying: BeforePaying) => {
    await openShop(page);
    for (const [product_id, quantity] of Object.entries(CART)) {
      await callTool(page, 'add_to_cart', { product_id, quantity });
    }
    await callTool(page, 'set_money_aside', { payer_vpa: 'aditya@agentpe', amount_paise: LIMIT });
    const block = (await aditya.get<Block[]>('/me/blocks')).find((b) => b.status === 'requested')!;
    await approve(aditya, block.id);
    const { available_slots, total_paise } = await callTool(page, 'view_cart');
    await callTool(page, 'choose_delivery_slot', { slot_id: available_slots[0].id });
    await beforePaying(block.id);
    const bought = await callTool(page, 'checkout', {
      expected_total_paise: total_paise,
      pay_by: 'money_set_aside',
    });
    return { block: block.id, bought };
  },

  UCP: async (aditya: SwitchClient, _page: Page, beforePaying: BeforePaying) => {
    const block = await newBlock(aditya);
    const shop = ucpAgent('basic');
    const checkout = await shop('POST', '', lineItems(CART));
    const { token } = await agent.post<{ token: string }>('/payment-tokens', {
      source_id: block,
      payee_vpa: GROCER.id,
      amount_paise: amount(checkout),
    });
    const credential = { type: 'agentpe_payment_token', token };
    await beforePaying(block);
    const done = await shop(
      'POST',
      `/${checkout.id}/complete`,
      instrument('upi_reserve_pay', credential),
    );
    return { block, bought: asOrder(done) };
  },

  AP2: async (aditya: SwitchClient, _page: Page, beforePaying: BeforePaying) => {
    const pair = await ap2Pair(aditya);
    const exp = await inOneWeek();
    const open = await pair.authorize({ cart: CART, budget: LIMIT / 100, exp });
    const { block } = await requestBlock(open.openPayment);
    expect(block).toMatchObject({ amount_paise: LIMIT, valid_days: 7, status: 'requested' });
    await approve(aditya, block.id);
    const shop = ucpAgent('ap2');
    const checkout = await shop('POST', '', lineItems(CART));
    const signed = await pair.close(open, checkout, block.id, exp - 7 * 86_400);
    await beforePaying(block.id);
    return {
      block: block.id,
      bought: asOrder(await shop('POST', `/${checkout.id}/complete`, signed)),
    };
  },
};

/** A finished UCP checkout, in the words the shop's own tools use. */
const asOrder = (checkout: Answer) => {
  return {
    problem: problem(checkout),
    status: checkout.status === 'completed' ? 'paid' : checkout.status,
    order_id: checkout.order?.id,
    total_paise: amount(checkout),
    items: (checkout.line_items as Answer[]).map((line) => ({
      product_id: line.item.id,
      quantity: line.quantity,
    })),
  };
};

test('the same cart, bought through MCP, WebMCP, UCP and AP2', async ({ page, request }) => {
  test.setTimeout(40_000);
  const aditya = await signIn('aditya', '1111');
  const results: Answer[] = [];
  for (const [name, buy] of Object.entries(PATHS)) {
    await test.step(name, async () => {
      const { block, bought } = await buy(aditya, page, nothing);
      expect(bought.problem).toBeUndefined();
      const debits = await admin.get<Transaction[]>(`/transactions?source_id=${block}`);
      results.push({
        status: bought.status,
        total: bought.total_paise,
        items: Object.fromEntries(
          (bought.items as Answer[]).map((line) => [line.product_id, line.quantity]),
        ),
        // One debit, matched to the shop's order by its reference.
        debits: debits.map((t) => [t.status, t.amount_paise, t.client_ref === bought.order_id]),
      });
      await page.goto(`/orders/${bought.order_id}`);
      await expect(page.getByRole('main')).toContainText('Paid');
      // One block per shop at a time, so each path starts with a new one.
      await aditya.post(`/reserve/blocks/${block}/revoke`);
    });
  }
  const total = results[0]!.total as number;
  const expected = { status: 'paid', total, items: CART, debits: [['success', total, true]] };
  expect(results).toEqual([expected, expected, expected, expected]);
  expect(await aditya.get('/me')).toMatchObject({
    available_paise: 50_000_00 - 4 * total,
    blocked_paise: 0,
  });
  await control(request, { reset: true });
});

test('a block the customer stops just before the payment pays nothing on any path', async ({
  page,
}) => {
  test.setTimeout(40_000);
  const aditya = await signIn('aditya', '1111');
  for (const [name, buy] of Object.entries(PATHS)) {
    await test.step(name, async () => {
      const { block, bought } = await buy(aditya, page, (id) =>
        aditya.post(`/reserve/blocks/${id}/revoke`),
      );
      expect(bought.status).not.toBe('paid');
      const debits = await admin.get<Transaction[]>(`/transactions?source_id=${block}`);
      // The switch refused it, and says by which rule. The shop did not decide this.
      expect(debits.map(({ status, failure }) => [status, failure?.rule_violation])).toEqual([
        ['failed', 'reserve.block.user_revocable'],
      ]);
    });
  }
  expect(await aditya.get('/me')).toMatchObject({ available_paise: 50_000_00, blocked_paise: 0 });
});

test.describe('AP2 refusals', () => {
  /** Everything up to the moment of paying. */
  async function ready(cart: Record<string, number>, allowed = { cart, budget: LIMIT / 100 }) {
    const aditya = await signIn('aditya', '1111');
    const pair = await ap2Pair(aditya);
    const exp = await inOneWeek();
    const open = await pair.authorize({ ...allowed, exp });
    const { block } = await requestBlock(open.openPayment);
    await approve(aditya, block.id);
    const shop = ucpAgent('ap2');
    const checkout = await shop('POST', '', lineItems(cart));
    const close = (of = checkout, mandates = open) =>
      pair.close(mandates, of, block.id, exp - 7 * 86_400);
    const complete = (body: object) => shop('POST', `/${checkout.id}/complete`, body);
    const untouched = async () => {
      expect(await admin.get(`/reserve/blocks/${block.id}`)).toMatchObject({ used_paise: 0 });
    };
    return { aditya, pair, exp, open, block, shop, checkout, close, complete, untouched };
  }

  test('a cart with more than the customer asked for', async () => {
    const { complete, close, untouched } = await ready(
      { milk: 2, chips: 1 },
      { cart: { milk: 2 }, budget: 500 },
    );
    const refused = await complete(await close());
    expect(problem(refused)).toMatchObject({
      code: 'mandate_scope_mismatch',
      content: 'The user did not ask for Potato chips, or not for that many.',
    });
    expect(refused.status).toBe('ready_for_complete');
    await untouched();
  });

  test('a cart that costs more than the budget', async () => {
    const { complete, close, untouched } = await ready(
      { atta: 2 },
      { cart: { atta: 2 }, budget: 300 },
    );
    const refused = await complete(await close());
    expect(problem(refused)!.content).toContain("would exceed the user's budget");
    await untouched();
  });

  test('mandates that were changed, swapped or left out', async () => {
    const { complete, close, untouched, checkout, shop, pair, exp, open } = await ready({
      milk: 2,
    });
    const good = await close();
    const code = async (body: object) => problem(await complete(body))?.code;

    const { ap2: _ap2, ...without } = good;
    expect(await code(without)).toBe('mandate_required');

    const broken = structuredClone(good);
    broken.ap2.checkout_mandate = flip(broken.ap2.checkout_mandate);
    expect(await code(broken)).toBe('mandate_invalid_signature');

    const credential = good.payment.instruments[0]!.credential as { token: string };
    const forged = {
      ...good,
      ...instrument('upi_reserve_pay', { ...credential, token: flip(credential.token) }),
    };
    expect(problem(await complete(forged))).toMatchObject({
      code: 'payment_failed',
      content: "The closed mandate's signature or contents are not valid.",
    });

    // A checkout the agent made up, with a lower price than the shop's.
    const cheaper = structuredClone(checkout);
    (cheaper.totals as Answer[]).at(-1)!.amount = 1_00;
    expect(await code(await close(cheaper))).toBe('merchant_authorization_invalid');

    // Mandates for another checkout of the same shop.
    const second = await shop('POST', '', lineItems({ milk: 2 }));
    expect(await code(await close(second))).toBe('mandate_scope_mismatch');

    // A payment mandate given for a different shopping list.
    const other = await pair.authorize({ cart: { milk: 5 }, budget: 500, exp });
    const mixed = await close(checkout, { ...open, openCheckout: other.openCheckout });
    expect(problem(await complete(mixed))!.content).toContain('different checkout mandate');
    await untouched();

    expect((await complete(good)).status).toBe('completed');
  });

  test('a mandate used twice, revoked or out of date', async () => {
    const { aditya, block, shop, checkout, close, complete, exp } = await ready({ milk: 1 });
    const done = await complete(await close());
    expect(done.status).toBe('completed');
    // The same request again gets the same order.
    expect((await complete(await close())).order.id).toBe(done.order.id);

    const again = await shop('POST', '', lineItems({ milk: 1 }));
    const reuse = async () =>
      problem(await shop('POST', `/${again.id}/complete`, await close(again)))!.content;
    expect(await reuse()).toContain('for one payment, and it was made');
    expect(checkout.id).not.toBe(again.id);

    await admin.post('/sim/clock/advance', { seconds: 8 * 86_400 });
    const late = await shop('POST', `/${again.id}/complete`, await close(again));
    expect(problem(late)).toMatchObject({ code: 'mandate_expired' });
    expect(exp).toBeGreaterThan(0);
    expect(await aditya.get(`/reserve/blocks/${block.id}`)).toMatchObject({ status: 'expired' });
  });

  /** Changes one character in the middle of the last disclosure. */
  function flip(token: string): string {
    const at = token.length - 20;
    return token.slice(0, at) + (token[at] === 'A' ? 'B' : 'A') + token.slice(at + 1);
  }
});

test.describe('UCP rules', () => {
  /** What the bank app signs when the customer taps "Allow". */
  async function userAction(aditya: SwitchClient, delegation_id: string, max_amount_paise: number) {
    const { key, publicJwk } = await signingKey();
    const { id } = await aditya.post<{ id: string }>('/me/device-keys', {
      x: publicJwk.x,
      y: publicJwk.y,
    });
    return new SignJWT({ delegation_id, payee_vpa: GROCER.id, max_amount_paise })
      .setProtectedHeader({ alg: 'ES256', kid: id })
      .setSubject('usr_aditya')
      .setAudience('agentpe-switch')
      .setJti(crypto.randomUUID())
      .setIssuedAt()
      .setExpirationTime('2m')
      .sign(await importJWK(key, 'ES256'));
  }

  test('a delegation payment waits for the customer, then completes', async () => {
    const aditya = await signIn('aditya', '1111');
    const { id: source_id } = await aditya.post<{ id: string }>('/circle/delegations', {
      secondary_type: 'software',
      secondary: 'agt_aditya-helper',
      mode: 'full',
      pin: '1111',
    });
    const shop = ucpAgent('basic');
    const checkout = await shop('POST', '', lineItems({ milk: 1 }));
    const { token } = await agent.post<{ token: string }>('/payment-tokens', {
      source_id,
      payee_vpa: GROCER.id,
      amount_paise: amount(checkout),
    });
    const paid = instrument('upi_circle', { type: 'agentpe_payment_token', token });
    const waiting = await shop('POST', `/${checkout.id}/complete`, paid);
    expect(waiting.status).toBe('complete_in_progress');
    expect(waiting.order).toBeUndefined();
    expect(messages(waiting).map(({ code }) => code)).toContain('approval_needed');
    expect(problem(await shop('POST', `/${checkout.id}/cancel`))!.code).toBe('payment_in_progress');

    const [approval] = await aditya.get<{ id: string }[]>('/me/approvals');
    const user_action_token = await userAction(aditya, source_id, amount(checkout));
    await aditya.pay(`/circle/approvals/${approval!.id}/approve`, { user_action_token });
    expect((await shop('GET', `/${checkout.id}`)).status).toBe('completed');
  });

  test('a price that rose is not charged, and a refused payment leaves the checkout open', async ({
    request,
  }) => {
    const shop = ucpAgent('basic');
    const checkout = await shop('POST', '', lineItems({ milk: 1 }));
    const pay = instrument('upi_reserve_pay', { type: 'agentpe_payment_token', token: 'made-up' });
    const refused = await shop('POST', `/${checkout.id}/complete`, pay);
    expect(refused.status).toBe('ready_for_complete');
    expect(problem(refused)!.code).toBe('payment_failed');

    await control(request, { prices: { milk: 99_00 } });
    const changed = await shop('POST', `/${checkout.id}/complete`, pay);
    expect(problem(changed)!.code).toBe('total_changed');
    expect(amount(changed)).toBe(99_00 + 30_00);
  });
});
