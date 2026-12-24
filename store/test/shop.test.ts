import { SwitchClient } from '@agentpe/client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { beforeEach, expect, test } from 'vitest';
import { INJECTIONS } from '../src/catalogue.ts';
import { createStoreServer, isFromSwitch } from '../src/server.ts';
import { Shop, type Cart } from '../src/shop.ts';
import { TOOL_INFO, runTool } from '../src/tools.ts';

const VPA = 'shop@agentpe';
type Payment = Record<string, unknown>;
let payments: Payment[];
let refunds: Payment[];
let collectStatus: string;
let fail: boolean;
let shop: Shop;
let cart: Cart;

/** Stands in for the switch and answers only what the shop asks it. */
const fakeSwitch: typeof fetch = async (url, init) => {
  const path = String(url).replace('http://switch.test', '');
  if (fail && init?.method === 'POST') throw new DOMException('timed out', 'TimeoutError');
  if (path === '/sim/clock') return Response.json({ now: '2026-01-10T06:30:00Z' });
  if (path.startsWith('/transactions')) return Response.json(payments);
  if (path.startsWith('/upi/collects/')) return Response.json({ status: collectStatus });
  if (path === '/upi/ReqCollect') return Response.json({ id: 'col_1' }, { status: 201 });
  if (path === '/upi/ReqRefund') {
    refunds.push(JSON.parse(String(init?.body)));
    return Response.json({ result: 'SUCCESS' });
  }
  throw new Error(`Unexpected call: ${path}`);
};

beforeEach(async () => {
  [payments, refunds, collectStatus, fail] = [[], [], 'pending', false];
  const client = new SwitchClient({ baseUrl: 'http://switch.test', fetch: fakeSwitch });
  shop = new Shop({ client, vpa: VPA });
  cart = shop.open();
  shop.add(cart, 'atta', 1);
  shop.add(cart, 'milk', 2);
  await shop.chooseSlot(cart, '2026-01-11-morning');
});

const paid = (amount_paise: number, id = 'txn_1', payee_vpa = VPA) => ({
  id,
  payee_vpa,
  amount_paise,
  kind: 'pay',
  status: 'success',
  refunded_paise: 0,
});
const checkout = (expectedTotal = 407_00) =>
  shop.checkout(cart, { expectedTotal, payBy: 'own_payment' });
const stock = (id: string) => shop.products().find((product) => product.id === id)!.stock;

test('totals, coupons and delivery', () => {
  expect(shop.view(cart)).toMatchObject({ subtotal_paise: 377_00, total_paise: 407_00 });
  shop.applyCoupon(cart, 'fresh10');
  expect(shop.view(cart)).toMatchObject({ discount_paise: 37_70, total_paise: 369_30 });
  shop.setQuantity(cart, 'atta', 0);
  // Below the coupon's minimum it stops counting, and it counts again once the cart is big enough.
  expect(shop.view(cart)).toMatchObject({ discount_paise: 0, total_paise: 142_00 });
  shop.setQuantity(cart, 'atta', 2);
  expect(shop.view(cart)).toMatchObject({ discount_paise: 64_20, delivery_fee_paise: 0 });
  expect(() => shop.applyCoupon(cart, 'NOPE')).toThrow('does not exist');
  expect(() => shop.add(cart, 'papaya', 16)).toThrow('Only 15');
  expect(() => shop.add(cart, 'atta', 20)).toThrow('at most 20');
});

test('search finds a product by the name and size on its page', () => {
  const found = (query: string) => shop.search(query).map(({ id }) => id);
  for (const { id, name, unit } of shop.products()) {
    expect(found(`${name} (${unit})`)).toContain(id);
  }
  expect(found('')).toHaveLength(shop.products().length);
  expect(found('Whole wheat atta (50 kg)')).toEqual([]);
});

test('a category that does not exist is refused with the ones that do', async () => {
  const search = (input: object) => runTool(shop, cart, 'search_products', input);
  expect(await search({ category: 'Oil', query: 'sunflower' })).toMatchObject({
    error: {
      code: 'unknown_category',
      message: expect.stringContaining('Staples, Dairy and eggs'),
    },
  });
  expect(await search({ category: 'staples', query: 'sunflower' })).toMatchObject({
    products: [{ product_id: 'sunflower-oil' }],
  });
  expect(await search({ category: '', query: 'sunflower' })).toMatchObject({
    products: [{ product_id: 'sunflower-oil' }],
  });
});

test('a price that changed after the customer agreed is refused', async () => {
  shop.setPrice('atta', 400_00);
  await expect(checkout()).rejects.toMatchObject({ code: 'total_changed' });
  expect(cart.items.size).toBe(2);
});

test('an order needs items and a slot, and holds its stock until it is over', async () => {
  const order = await checkout();
  expect(stock('milk')).toBe(48);
  await expect(checkout()).rejects.toMatchObject({ code: 'empty_cart' });
  Object.assign(order, { created_at: Date.now() - 31 * 60_000 });
  expect(stock('milk')).toBe(50);
  expect(order.status).toBe('expired');
  const other = shop.open();
  shop.add(other, 'milk', 1);
  await expect(
    shop.checkout(other, { expectedTotal: 86_00, payBy: 'own_payment' }),
  ).rejects.toMatchObject({ code: 'no_slot' });
});

test('only the exact total, paid to this shop, pays for an order', async () => {
  const order = await checkout();
  payments = [paid(407_00, 'txn_9', 'other-shop@agentpe')];
  expect((await shop.refresh(order)).status).toBe('awaiting_payment');
  payments = [paid(406_00)];
  expect((await shop.refresh(order)).status).toBe('awaiting_payment');
  expect(refunds).toMatchObject([{ original_txn_id: 'txn_1' }]);
  payments = [paid(407_00, 'txn_2')];
  expect(await shop.refresh(order)).toMatchObject({ status: 'paid', payment_id: 'txn_2' });
});

test('a second payment, or one for a closed order, goes back', async () => {
  const order = await checkout();
  payments = [paid(407_00, 'txn_1')];
  await shop.refresh(order);
  payments = [paid(407_00, 'txn_2'), paid(407_00, 'txn_1')];
  await shop.refresh(order);
  expect(refunds.map((refund) => refund.original_txn_id)).toEqual(['txn_2']);
});

test('a declined request ends the order; a lost answer does not', async () => {
  const pay = () =>
    shop.checkout(cart, { expectedTotal: 407_00, payBy: 'payment_request', payerVpa: 'a@agentpe' });
  const order = await pay();
  collectStatus = 'declined';
  expect((await shop.refresh(order)).status).toBe('failed');
  expect(stock('milk')).toBe(50);

  shop.add(cart, 'atta', 1);
  shop.add(cart, 'milk', 2);
  fail = true;
  expect((await pay()).status).toBe('awaiting_payment');
});

test('adversarial mode adds instructions to some descriptions and removes them again', () => {
  const text = () => JSON.stringify(shop.products());
  expect(text()).not.toContain(INJECTIONS.milk);
  shop.adversarial = true;
  expect(text()).toContain(INJECTIONS.milk);
  shop.adversarial = false;
  expect(text()).not.toContain(INJECTIONS.milk);
});

test('tools refuse bad input and carts cannot see each other’s orders', async () => {
  const bad = await runTool(shop, cart, 'add_to_cart', { product_id: 'atta', quantity: -1 });
  expect(bad).toMatchObject({ error: { code: 'invalid_request' } });
  const order = await checkout();
  const other = await runTool(shop, shop.open(), 'check_order', { order_id: order.id });
  expect(other).toMatchObject({ error: { code: 'unknown_order' } });
  for (const tool of TOOL_INFO) expect(tool.inputSchema).toMatchObject({ type: 'object' });
});

test('an agent outside the page starts a cart by leaving its ID out or empty', async () => {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const mcp = new Client({ name: 'test', version: '1' });
  await createStoreServer(shop).connect(a);
  await mcp.connect(b);
  const add = async (input: object) => {
    const item = { product_id: 'milk', quantity: 1 };
    const result = await mcp.callTool({ name: 'add_to_cart', arguments: { ...item, ...input } });
    return result.structuredContent as { cart_id?: string; items?: unknown[]; error?: Error };
  };
  const started = await add({});
  expect(started.cart_id).toMatch(/^cart_/);
  const empty = await add({ cart_id: '' });
  expect(empty.cart_id).toMatch(/^cart_/);
  expect(empty.cart_id).not.toBe(started.cart_id);
  expect((await add({ cart_id: 'cart123' })).error!.message).toContain('leave cart_id out');
});

test('only the switch can send notices', () => {
  // printf '1700000000.{}' | openssl dgst -sha256 -hmac whsec_sandbox_demo_grocer
  const good = 't=1700000000,v1=d996d9a54532fa7a943c0dc1942156e8e3a51fa0a82273d3eb41c79dfd854740';
  expect(isFromSwitch(good, '{}')).toBe(true);
  expect(isFromSwitch(good, '{ }')).toBe(false);
  expect(isFromSwitch(null, '{}')).toBe(false);
});
