import { expect, sandbox, test } from './sandbox.ts';

const NOTICE = 'Independent simulator, not affiliated with NPCI or any bank.';

test('every page says this is a simulator', async ({ page }) => {
  for (const path of ['/', '/permissions', '/ledger', '/rules', '/bank']) {
    await page.goto(path);
    await expect(page.getByText(NOTICE)).toBeVisible();
  }
});

test('a payment appears live with its timeline and ledger entries', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText('No payments yet.')).toBeVisible();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();

  const aditya = await sandbox.signedIn('aditya', '1111');
  const body = { payee_vpa: 'demo-grocer@agentpe', amount_paise: 123_450, pin: '1111' };
  await aditya.pay('/upi/ReqPay', body);

  const row = page.getByRole('row', { name: /demo-grocer/ });
  await expect(row).toContainText('₹1,234.50');
  await expect(row).toContainText('Success');
  await row.getByRole('link').click();
  const details = page.getByRole('complementary');
  await expect(details.getByRole('listitem')).toHaveCount(3);
  await expect(details).toContainText('The payee was paid');
  await expect(details).toContainText('acc_aditya');

  await page.getByRole('link', { name: 'Ledger' }).click();
  await expect(page.getByText(/The ledger balances/)).toBeVisible();
});

test('a refused payment links to the rule that stopped it', async ({ page }) => {
  const aditya = await sandbox.signedIn('aditya', '1111');
  const body = { payee_vpa: 'demo-grocer@agentpe', amount_paise: 1_00_000_01, pin: '1111' };
  const { transaction } = await aditya.pay('/upi/ReqPay', body);
  await page.goto(`/?txn=${transaction!.id}`);
  await page.getByRole('link', { name: 'upi.per_txn_cap' }).click();
  await expect(page.locator('[id="upi.per_txn_cap"]')).toBeInViewport();
});

test('the clock can be stopped and moved', async ({ page }) => {
  await page.goto('/');
  const clock = page.getByRole('region', { name: 'Simulated clock' });
  await clock.getByRole('button', { name: 'Stop' }).click();
  await expect(clock.getByText('Stopped')).toBeVisible();
  const before = await clock.getByRole('time').textContent();
  await clock.getByRole('button', { name: '+30 days' }).click();
  await expect(clock.getByRole('time')).not.toHaveText(before!);
  await clock.getByRole('button', { name: 'Run' }).click();
  await expect(clock.getByText('Running')).toBeVisible();

  await clock.getByText('Admin token').click();
  await clock.getByLabel('Admin token').fill('wrong');
  await clock.getByRole('button', { name: '+1 day' }).click();
  await expect(clock.getByRole('alert')).toBeVisible();
});

test('the rulebook shows values, sources and quotes, and can be searched', async ({ page }) => {
  await page.goto('/rules');
  await page.getByLabel('Search rules').fill('cooling');
  await expect(page.getByRole('article')).toHaveCount(2);
  const cap = page.locator('[id="circle.cooling.cap"]');
  await expect(cap).toContainText('₹5,000');
  await expect(cap).toContainText('24 hours cooling period');
  await expect(cap.getByRole('link').first()).toHaveAttribute('href', /^https:/);
});

test('an injected fault shows on the timeline of its payment', async ({ page }) => {
  await sandbox.admin.post('/sim/chaos/runs', {
    response_delay_ms: 0,
    schedule: [{ payment: 1, fault: 'late_success', lasts_seconds: 60 }],
  });
  const aditya = await sandbox.signedIn('aditya', '1111');
  const body = { payee_vpa: 'demo-grocer@agentpe', amount_paise: 100_00, pin: '1111' };
  const { transaction } = await aditya.pay('/upi/ReqPay', body);
  await page.goto(`/?txn=${transaction!.id}`);
  const steps = page.getByRole('complementary').getByRole('listitem');
  await expect(steps.nth(2)).toContainText('Injected fault: The answer was held back');
  await sandbox.admin.post('/sim/clock/advance', { seconds: 60 });
  await expect(steps.nth(3)).toContainText('The payee was paid, after a delay');
});
