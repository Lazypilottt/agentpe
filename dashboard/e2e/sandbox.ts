import { SwitchClient } from '@agentpe/client';
import { expect, test as base, type Page } from '@playwright/test';

const open = new SwitchClient({ baseUrl: 'http://localhost:8090' });

export const sandbox = {
  admin: open.as('sandbox-admin'),
  /** Aditya's demo agent. */
  agent: open.as('agent_sandbox_aditya'),
  grocer: open.as('mk_sandbox_demo_grocer'),
  async signedIn(name: string, pin: string) {
    const body = { vpa: `${name}@agentpe`, pin };
    const { token } = await open.post<{ token: string }>('/auth/sign-in', body);
    return open.as(token);
  },
};

/** Every test starts from the seed data and ends with a ledger that balances. */
export const test = base.extend<{ clean: void }>({
  clean: [
    // Playwright needs the first argument to be a pattern.
    // eslint-disable-next-line no-empty-pattern
    async ({}, use) => {
      await sandbox.admin.post('/sim/reset');
      await use();
      expect(await open.get('/ledger/verify')).toMatchObject({ balanced: true });
    },
    { auto: true },
  ],
});

export async function signIn(page: Page, name: string, pin: string) {
  await page.goto('/bank');
  await page.getByLabel('Test user').selectOption(`${name}@agentpe`);
  await page.getByLabel('Test PIN').fill(pin);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByText('Live', { exact: true })).toBeVisible();
}

export { expect };
