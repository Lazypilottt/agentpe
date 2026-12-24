import { EXPERIMENTAL_NOTICE, type Transaction } from '@agentpe/client';
import { expect, sandbox, signIn, test } from './sandbox.ts';

const HELPER = 'agt_aditya-helper';

test('the agent registry is off until someone turns it on, and then every screen says so', async ({
  page,
}) => {
  await page.goto('/registry');
  const banner = page.getByRole('note');
  await expect(page.getByRole('button', { name: 'Turn on' })).toBeVisible();
  await expect(banner).toBeHidden();
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(banner).toContainText(EXPERIMENTAL_NOTICE);
  for (const path of ['/', '/permissions', '/ledger', '/rules', '/registry', '/bank']) {
    await page.goto(path);
    await expect(banner).toContainText(EXPERIMENTAL_NOTICE);
  }
  await signIn(page, 'aditya', '1111');
  await expect(banner).toContainText(EXPERIMENTAL_NOTICE);
  // Another tab turned it off. The screens follow by themselves.
  await sandbox.admin.put('/sim/flags', { agent_registry: false });
  await expect(banner).toBeHidden();
  await expect(page.getByRole('region', { name: 'Registered agents' })).toBeHidden();
});

test('register an agent, bind it with limits, watch it pay, then stop it', async ({ page }) => {
  await sandbox.admin.put('/sim/flags', { agent_registry: true });
  await page.goto('/registry');
  await expect(page.getByText('No agent is registered.')).toBeVisible();
  await page.getByRole('button', { name: 'Register as its payment app' }).click();
  await expect(page.getByRole('row', { name: /Aditya's helper/ })).toContainText('Active');

  await signIn(page, 'aditya', '1111');
  const agents = page.getByRole('region', { name: 'Registered agents' });
  await agents.getByText('Let a registered agent pay').click();
  await agents.getByLabel('Most for one payment').fill('500');
  await agents.getByLabel('Most in a month').fill('800');
  await agents.getByLabel('Test PIN').fill('1111');
  await agents.getByRole('button', { name: 'Allow' }).click();
  await expect(agents).toContainText('₹0 of ₹800');

  const { bindings } = await sandbox.agent.get<{ bindings: { id: string }[] }>(
    '/experimental/registry',
  );
  const pay = (amount_paise: number) =>
    sandbox.agent.pay(`/experimental/registry/bindings/${bindings[0]!.id}/payments`, {
      payee_vpa: 'demo-grocer@agentpe',
      amount_paise,
    });
  const paid = await pay(450_00);
  expect(paid.result).toBe('SUCCESS');
  await expect(agents).toContainText('₹450 of ₹800');

  await agents.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Stop' }).click();
  await expect(agents.getByRole('article')).toHaveCount(0);
  expect((await pay(1_00)).error?.rule_violation).toBe('registry.binding.required');

  await page.goto('/registry');
  const refused = page.getByRole('row', { name: /Refused/ });
  await expect(refused.getByRole('link', { name: 'registry.binding.required' })).toBeVisible();
  await page
    .getByRole('row', { name: /Allowed/ })
    .getByRole('link')
    .click();
  const details = page.getByRole('complementary');
  await expect(details).toContainText('Undetermined');

  await sandbox.admin.post(`/experimental/registry/agents/${HELPER}/withdraw`);
  const { liability } = await sandbox.agent.get<Transaction>(
    `/transactions/${paid.transaction!.id}`,
  );
  expect(liability).toBe('undetermined');
});
