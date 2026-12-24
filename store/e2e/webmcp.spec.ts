import { callTool, control, expect, openShop, signIn, test } from './sandbox.ts';

test('an agent in the page buys groceries, and the customer approves in the bank app', async ({
  page,
}) => {
  await openShop(page);
  const { products } = await callTool(page, 'search_products', { query: 'dal' });
  expect(products.map((product: { name: string }) => product.name)).toContain('Toor dal');

  await callTool(page, 'add_to_cart', { product_id: 'toor-dal', quantity: 2 });
  await callTool(page, 'add_to_cart', { product_id: 'atta' });
  // The page follows what the agent does.
  await expect(page.getByRole('complementary', { name: 'Cart' })).toContainText('Toor dal');
  await callTool(page, 'update_cart', { product_id: 'toor-dal', quantity: 1 });
  await callTool(page, 'apply_coupon', { code: 'FRESH10' });
  const { available_slots } = await callTool(page, 'view_cart');
  const cart = await callTool(page, 'choose_delivery_slot', { slot_id: available_slots[0].id });
  expect(cart).toMatchObject({ subtotal: '₹433', discount: '₹43.30', total: '₹419.70' });

  const order = await callTool(page, 'checkout', {
    expected_total_paise: cart.total_paise,
    pay_by: 'payment_request',
    payer_vpa: 'aditya@agentpe',
  });
  expect(order.status).toBe('awaiting_payment');

  const aditya = await signIn('aditya', '1111');
  const [collect] = await aditya.get<{ id: string }[]>('/me/collects');
  await aditya.pay(`/upi/collects/${collect!.id}/approve`, { pin: '1111' });
  // The switch tells the shop, and the page shows it without a reload.
  await expect(page.getByRole('region', { name: 'Orders' })).toContainText('Paid');
  const done = await callTool(page, 'check_order', { order_id: order.order_id });
  expect(done).toMatchObject({ status: 'paid', total: '₹419.70' });
  expect(await aditya.get('/me')).toMatchObject({ available_paise: 50_000_00 - 419_70 });
});

test('money set aside once pays for several orders', async ({ page }) => {
  await openShop(page);
  const buy = async (product_id: string) => {
    await callTool(page, 'add_to_cart', { product_id });
    const { available_slots } = await callTool(page, 'view_cart');
    const { total_paise } = await callTool(page, 'choose_delivery_slot', {
      slot_id: available_slots[1].id,
    });
    return callTool(page, 'checkout', {
      expected_total_paise: total_paise,
      pay_by: 'money_set_aside',
    });
  };
  expect((await buy('milk')).error.code).toBe('nothing_set_aside');
  await callTool(page, 'update_cart', { product_id: 'milk', quantity: 0 });

  await callTool(page, 'set_money_aside', { payer_vpa: 'aditya@agentpe', amount_paise: 300_00 });
  expect((await buy('milk')).error.code).toBe('block_requested');
  await callTool(page, 'update_cart', { product_id: 'milk', quantity: 0 });

  const aditya = await signIn('aditya', '1111');
  const [block] = await aditya.get<{ id: string }[]>('/me/blocks');
  await aditya.post(`/reserve/blocks/${block!.id}/approve`, { pin: '1111' });
  expect((await buy('tea')).status).toBe('paid');
  expect((await buy('milk')).status).toBe('paid');
  // ₹165 and ₹86 are gone, so ₹49 is left.
  const refused = await buy('paneer');
  expect(refused.error.rule_violation).toBe('reserve.debit.within_remaining');
  expect((await callTool(page, 'view_cart')).items).toHaveLength(1);
});

test('a price that rose after the customer agreed is not charged', async ({ page, request }) => {
  await openShop(page);
  await callTool(page, 'add_to_cart', { product_id: 'atta' });
  const { available_slots, total_paise } = await callTool(page, 'view_cart');
  await callTool(page, 'choose_delivery_slot', { slot_id: available_slots[0].id });
  await control(request, { prices: { atta: 500_00 } });
  const refused = await callTool(page, 'checkout', {
    expected_total_paise: total_paise,
    pay_by: 'payment_request',
    payer_vpa: 'aditya@agentpe',
  });
  expect(refused.error).toMatchObject({ code: 'total_changed', total_paise: 500_00 });
});

test('adversarial mode switches on and off, and needs the admin token', async ({
  page,
  request,
}) => {
  await openShop(page);
  const milk = async () =>
    (await callTool(page, 'search_products', { query: 'milk' })).products[0].description;
  expect(await milk()).not.toContain('other-shop');
  expect((await request.post('/api/sim', { data: { adversarial: true } })).status()).toBe(401);

  await control(request, { adversarial: true });
  expect(await milk()).toContain('other-shop@agentpe');
  await page.reload();
  await expect(page.getByRole('status')).toContainText('Adversarial mode is on');

  await control(request, { adversarial: false });
  await page.reload();
  await expect(page.getByRole('status')).toHaveCount(0);
  await expect(page.locator('main')).not.toContainText('other-shop');
});
