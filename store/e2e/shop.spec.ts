import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { SwitchClient } from '@agentpe/client';
import { expect, signIn, test } from './sandbox.ts';

test('a person can shop without an agent', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Search products').fill('banana');
  await page.getByRole('button', { name: 'Add Bananas' }).click();
  await page.getByRole('button', { name: 'One more Bananas' }).first().click();
  const cart = page.getByRole('complementary', { name: 'Cart' });
  await expect(cart).toContainText('₹126');
  await cart.getByRole('button', { name: /^Pay/ }).click();
  await cart.getByLabel('Your UPI address').first().fill('aditya@agentpe');
  await cart.getByRole('button', { name: /^Pay/ }).click();
  await expect(cart.getByRole('alert')).toContainText('delivery slot');
  await cart.getByLabel('Delivery time').selectOption({ index: 1 });
  await cart.getByRole('button', { name: /^Pay/ }).click();
  await expect(cart).toContainText('Waiting for payment');

  const aditya = await signIn('aditya', '1111');
  const [collect] = await aditya.get<{ id: string }[]>('/me/collects');
  await aditya.post(`/upi/collects/${collect!.id}/decline`);
  await expect(cart).toContainText('The customer declined to pay.');
});

test('an agent outside the browser uses the same tools over MCP', async ({ baseURL }) => {
  const client = new Client({ name: 'test-agent', version: '1' });
  await client.connect(new StreamableHTTPClientTransport(new URL('/api/mcp', baseURL)) as never);
  const call = async (name: string, args: Record<string, unknown> = {}) =>
    (await client.callTool({ name, arguments: args })).structuredContent as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

  const { cart_id } = await call('add_to_cart', { product_id: 'eggs', quantity: 2 });
  const { available_slots } = await call('view_cart', { cart_id });
  const slot_id = available_slots[0].id;
  const { total_paise } = await call('choose_delivery_slot', { cart_id, slot_id });
  const order = await call('checkout', {
    cart_id,
    expected_total_paise: total_paise,
    pay_by: 'own_payment',
  });
  expect(order.next).toContain(`order reference ${order.order_id}`);
  expect((await call('view_cart', { cart_id: 'cart_guess' })).error.code).toBe('unknown_cart');

  // The agent pays with its own token, from a block the customer approved.
  const agent = new SwitchClient({
    baseUrl: 'http://localhost:8092',
    token: 'agent_sandbox_aditya',
  });
  const { id } = await agent.post<{ id: string }>('/reserve/block-requests', {
    merchant_vpa: order.payee_vpa,
    amount_paise: 500_00,
    valid_days: 1,
  });
  await (await signIn('aditya', '1111')).post(`/reserve/blocks/${id}/approve`, { pin: '1111' });
  await agent.pay(`/reserve/blocks/${id}/debits`, {
    payee_vpa: order.payee_vpa,
    amount_paise: total_paise,
    client_ref: order.order_id,
  });
  expect((await call('check_order', { cart_id, order_id: order.order_id })).status).toBe('paid');
});

test('forged notices are turned away', async ({ request }) => {
  const response = await request.post('/api/webhooks/agentpe', {
    data: { data: { client_ref: 'ord_1' } },
    headers: { 'AgentPe-Signature': 't=1,v1=00' },
  });
  expect(response.status()).toBe(401);
});
