import { NextRequest } from 'next/server';
import { beforeAll, expect, test, vi } from 'vitest';

let proxy: typeof import('../proxy.ts').proxy;
beforeAll(async () => {
  vi.stubEnv('RATE_LIMIT_PER_MINUTE', '1');
  vi.stubEnv('CLIENT_IP_HEADER', 'Fly-Client-IP');
  ({ proxy } = await import('../proxy.ts'));
});

const visit = (headers: Record<string, string>) =>
  proxy(new NextRequest('http://localhost:3000/api/state', { headers }));

test('a public shop refuses a visitor who sends too much', async () => {
  expect(visit({ 'Fly-Client-IP': 'a' }).status).toBe(200);
  const refused = visit({ 'Fly-Client-IP': 'a' });
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
  expect(await refused.json()).toMatchObject({ error: { code: 'too_many_requests' } });
  expect(visit({ 'Fly-Client-IP': 'b' }).status).toBe(200);
});

test('a request that is too large is refused', () => {
  expect(visit({ 'Content-Length': '70000' }).status).toBe(413);
});
