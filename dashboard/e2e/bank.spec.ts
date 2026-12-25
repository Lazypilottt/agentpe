import type { Block, Delegation, PaymentResult } from '@agentpe/client';
import { expect, sandbox, signIn, test } from './sandbox.ts';

const GROCER = 'demo-grocer@agentpe';

test('approve a block an agent asked for, watch it being spent, then stop it', async ({ page }) => {
  await signIn(page, 'aditya', '1111');
  const waiting = page.getByRole('region', { name: 'Waiting for you' });
  await expect(waiting).toContainText('Nothing needs your approval.');

  const block = await sandbox.agent.post<Block>('/reserve/block-requests', {
    merchant_vpa: GROCER,
    amount_paise: 2_000_00,
    valid_days: 7,
    note: 'Weekly groceries',
  });
  await expect(waiting).toContainText("Aditya's helper wants to set aside ₹2,000 for Demo Grocer");
  await expect(waiting).toContainText('Weekly groceries');
  await waiting.getByRole('button', { name: 'Approve' }).click();

  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Test PIN').fill('0000');
  await dialog.getByRole('button', { name: 'Approve' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByLabel('Test PIN').fill('1111');
  await dialog.getByRole('button', { name: 'Approve' }).click();
  await expect(dialog).toBeHidden();

  const allowed = page.getByRole('region', { name: 'What you have allowed' });
  await expect(allowed).toContainText('₹0 spent, ₹2,000 left');
  await sandbox.grocer.pay(`/reserve/blocks/${block.id}/debits`, { amount_paise: 450_00 });
  await expect(allowed).toContainText('₹450 spent, ₹1,550 left');
  await expect(page.getByRole('region', { name: 'Account' })).toContainText('₹1,550 set aside');

  await allowed.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Stop' }).click();
  await expect(allowed).toContainText('No money is set aside');
  await expect(page.getByRole('region', { name: 'Account' })).toContainText('₹49,550');
  const refused = await sandbox.grocer.pay(`/reserve/blocks/${block.id}/debits`, {
    amount_paise: 1,
  });
  expect(refused.error?.rule_violation).toBe('reserve.block.user_revocable');
});

test('link an AI agent, then approve its payment with a signed tap', async ({ page }) => {
  await signIn(page, 'aditya', '1111');
  const setUp = page.getByRole('group').filter({ hasText: 'Let someone pay from this account' });
  await setUp.getByText('Let someone pay from this account').click();
  await setUp.getByLabel('Who').selectOption({ label: "Aditya's helper" });
  await setUp.getByLabel('Test PIN').fill('1111');
  await setUp.getByRole('button', { name: 'Link' }).click();
  const allowed = page.getByRole('region', { name: 'What you have allowed' });
  await expect(allowed).toContainText('after you tap approve');

  const [delegation] = await sandbox.agent.get<Delegation[]>('/circle/delegations');
  const path = `/circle/delegations/${delegation!.id}`;
  const payment = { payee_vpa: GROCER, amount_paise: 320_00 };
  const alone = await sandbox.agent.pay(`${path}/payments`, payment);
  expect(alone.error?.rule_violation).toBe('circle.software.explicit_user_action');

  // Two in a row, so the same key signs more than once.
  for (const spent of ['₹320', '₹640']) {
    await sandbox.agent.post<PaymentResult>(`${path}/action-requests`, payment);
    await page.getByRole('button', { name: 'Approve' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByLabel('Test PIN')).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Approve' }).click();
    await expect(allowed).toContainText(`${spent} of ₹15,000`);
  }

  await allowed.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('dialog').getByLabel('Test PIN').fill('1111');
  await page.getByRole('dialog').getByRole('button', { name: 'Stop' }).click();
  await expect(allowed).toContainText('No money is set aside');
});

test('approve and decline what a person with partial delegation asks for', async ({ page }) => {
  const aditya = await sandbox.signedIn('aditya', '1111');
  const { id } = await aditya.post<Delegation>('/circle/delegations', {
    secondary_type: 'person',
    secondary: 'aditya2@agentpe',
    mode: 'partial',
    pin: '1111',
  });
  const aditya2 = await sandbox.signedIn('aditya2', '2222');
  await signIn(page, 'aditya', '1111');
  const ask = (amount_paise: number) =>
    aditya2.pay(`/circle/delegations/${id}/payments`, { payee_vpa: GROCER, amount_paise });

  await ask(150_00);
  await page.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').getByLabel('Test PIN').fill('1111');
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(page.getByRole('region', { name: 'Activity' })).toContainText('−₹150');

  await ask(75_00);
  await page.getByRole('button', { name: 'Decline' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Decline' }).click();
  await expect(page.getByText('Nothing needs your approval.')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Account' })).toContainText('₹49,850');

  // Someone who can only ask is stopped without the PIN.
  const allowed = page.getByRole('region', { name: 'What you have allowed' });
  await allowed.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByRole('dialog').getByLabel('Test PIN')).toHaveCount(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Stop' }).click();
  await expect(allowed).toContainText('No money is set aside');
});

test('set up, pause and stop AutoPay, and see a rule explain a refusal', async ({ page }) => {
  await signIn(page, 'aditya', '1111');
  const setUp = page.getByRole('group').filter({ hasText: 'Set up AutoPay' });
  await setUp.getByText('Set up AutoPay').click();
  const start = async (first: string) => {
    await setUp.getByLabel('Most it can take each time').fill('499');
    await setUp.getByLabel('First debit').fill(first);
    await setUp.getByLabel('Last day').fill('2099-12-31');
    await setUp.getByLabel('Test PIN').fill('1111');
    await setUp.getByRole('button', { name: 'Start AutoPay' }).click();
  };
  await start('2020-01-01');
  await expect(setUp.getByRole('alert')).toContainText('autopay.pre_debit_notice');
  await start('2099-01-01');
  const allowed = page.getByRole('region', { name: 'What you have allowed' });
  await expect(allowed).toContainText('₹499 monthly');

  for (const [button, status] of [
    ['Pause', 'Paused'],
    ['Resume', 'Active'],
  ] as const) {
    await allowed.getByRole('button', { name: button }).click();
    await page.getByRole('dialog').getByLabel('Test PIN').fill('1111');
    await page.getByRole('dialog').getByRole('button', { name: button }).click();
    await expect(allowed).toContainText(status);
  }
  await allowed.getByRole('button', { name: 'Stop' }).click();
  await page.getByRole('dialog').getByLabel('Test PIN').fill('1111');
  await page.getByRole('dialog').getByRole('button', { name: 'Stop' }).click();
  await expect(allowed).toContainText('No money is set aside');
});

test('approve the first AutoPay debit, whatever its amount', async ({ page }) => {
  await signIn(page, 'aditya', '1111');
  const now = Date.parse((await sandbox.admin.get<{ now: string }>('/sim/clock')).now);
  const first = new Date(now + 5 * 86_400_000).toISOString().slice(0, 10);
  const setUp = page.getByRole('group').filter({ hasText: 'Set up AutoPay' });
  await setUp.getByText('Set up AutoPay').click();
  await setUp.getByLabel('Most it can take each time').fill('499');
  await setUp.getByLabel('First debit').fill(first);
  await setUp.getByLabel('Last day').fill('2099-12-31');
  await setUp.getByLabel('Test PIN').fill('1111');
  await setUp.getByRole('button', { name: 'Start AutoPay' }).click();
  await expect(page.getByRole('region', { name: 'What you have allowed' })).toContainText('₹499');

  // An hour before the debit, long after its notice.
  const due = Date.parse(`${first}T09:00:00+05:30`);
  await sandbox.admin.post('/sim/clock/advance', {
    seconds: Math.floor((due - now) / 1000) - 3600,
  });
  const waiting = page.getByRole('region', { name: 'Waiting for you' });
  await expect(waiting).toContainText('The first debit needs your approval.');
  await waiting.getByRole('button', { name: 'Approve' }).click();
  await page.getByRole('dialog').getByLabel('Test PIN').fill('1111');
  await page.getByRole('dialog').getByRole('button', { name: 'Approve' }).click();
  await expect(waiting).toContainText('Nothing needs your approval.');
  await sandbox.admin.post('/sim/clock/advance', { seconds: 3600 });
  await expect(page.getByRole('region', { name: 'Account' })).toContainText('₹49,501');
});

test('a reset signs the bank app out instead of leaving it broken', async ({ page }) => {
  await signIn(page, 'aditya', '1111');
  await sandbox.admin.post('/sim/reset');
  await page.reload();
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeVisible();
});
