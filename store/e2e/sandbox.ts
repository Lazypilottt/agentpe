import { SwitchClient } from '@agentpe/client';
import { test as base, expect, type APIRequestContext, type Page } from '@playwright/test';

export { expect };

export const admin = new SwitchClient({ baseUrl: 'http://localhost:8092', token: 'sandbox-admin' });

export async function signIn(name: string, pin: string): Promise<SwitchClient> {
  const body = { vpa: `${name}@agentpe`, pin };
  return admin.as((await admin.post<{ token: string }>('/auth/sign-in', body)).token);
}

export async function control(request: APIRequestContext, data: object) {
  const headers = { Authorization: 'Bearer sandbox-admin' };
  expect((await request.post('/api/sim', { headers, data })).ok()).toBe(true);
}

/** Every test starts with an untouched sandbox and shop, and ends with books that balance. */
export const test = base.extend<{ fresh: void }>({
  fresh: [
    async ({ request }, use) => {
      await admin.post('/sim/reset');
      await control(request, { reset: true });
      await use();
      expect(await admin.get('/ledger/verify')).toMatchObject({ balanced: true });
    },
    { auto: true },
  ],
});

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Answer = Record<string, any>;

/** Calls a WebMCP tool the way an agent in the page would: find it, then execute it. */
export async function callTool(
  page: Page,
  name: string,
  input: Record<string, unknown> = {},
): Promise<Answer> {
  return page.evaluate(
    async ([toolName, args]) => {
      const context = document.modelContext!;
      const tool = (await context.getTools()).find((each) => each.name === toolName);
      if (!tool) throw new Error(`The page has no tool called ${toolName}`);
      const result: unknown = await context.executeTool(tool, args);
      return typeof result === 'string' ? JSON.parse(result) : result;
    },
    [name, input] as const,
  );
}

/** Opens the shop and waits until its tools are there. */
export async function openShop(page: Page) {
  await page.goto('/');
  const count = () =>
    page.evaluate(async () => (await document.modelContext?.getTools())?.length ?? 0);
  await expect.poll(count).toBe(9);
}
