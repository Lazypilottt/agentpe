import { EXPERIMENTAL_NOTICE } from '@agentpe/client';
import { expect, test } from 'vitest';
import { calls, connect, sandbox, setUp } from './sandbox.ts';

setUp();

test('the experimental registry adds a tool while it is on, and every answer says so', async () => {
  const names = async () => (await (await connect()).listTools()).tools.map(({ name }) => name);
  expect(await names()).not.toContain('pay_via_registry');
  expect(await calls(await connect())('list_funding_options')).not.toHaveProperty('bindings');

  await sandbox.admin.put('/sim/flags', { agent_registry: true });
  expect(await names()).toContain('pay_via_registry');
  await sandbox.admin.post('/experimental/registry/agents', { agent_id: 'agt_aditya-helper' });
  const aditya = await sandbox.signIn('aditya', '1111');
  await aditya.post('/experimental/registry/bindings', {
    agent_id: 'agt_aditya-helper',
    per_payment_limit_paise: 1_000_00,
    monthly_limit_paise: 2_000_00,
    pin: '1111',
  });

  const call = calls(await connect());
  const { bindings, experimental, $text } = await call('list_funding_options');
  expect($text).toContain('1 way to pay');
  expect(experimental).toBe(EXPERIMENTAL_NOTICE);
  expect(bindings).toMatchObject([{ left_this_month_paise: 2_000_00 }]);
  const pay = (order: string, amount_paise: number) =>
    call('pay_via_registry', {
      binding_id: bindings[0].binding_id,
      payee_vpa: 'aditya2@agentpe',
      amount_paise,
      order_reference: order,
      idempotency_key: order,
    });
  expect(await pay('a', 1_000_00)).toMatchObject({
    result: 'SUCCESS',
    experimental: EXPERIMENTAL_NOTICE,
  });
  expect(await pay('b', 1_000_01)).toMatchObject({
    error: { code: 'user_limit', rule_violation: 'registry.binding.required' },
    experimental: EXPERIMENTAL_NOTICE,
  });
  expect((await call('check_payment_status', { order_reference: 'a' })).$text).toContain('Paid');
});
