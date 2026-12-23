import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { rateLimit } from '@agentpe/client/rate-limit';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createApp } from '../src/app.ts';

let server: Server;
beforeAll(async () => {
  const limit = rateLimit({ RATE_LIMIT_PER_MINUTE: '2', CLIENT_IP_HEADER: 'Fly-Client-IP' });
  const app = createApp({ switchUrl: 'http://localhost:1', rateLimit: limit });
  await new Promise<void>((ready) => (server = app.listen(0, '127.0.0.1', () => ready())));
});
afterAll(() => server.close());

test('a public server refuses a visitor who sends too much', async () => {
  const { port } = server.address() as AddressInfo;
  const call = (visitor: string) =>
    fetch(`http://localhost:${port}/mcp`, {
      method: 'POST',
      headers: { 'Fly-Client-IP': visitor },
    });
  // Without a token the answer is 401, so these two were let through.
  expect([(await call('a')).status, (await call('a')).status]).toEqual([401, 401]);
  const refused = await call('a');
  expect(refused.status).toBe(429);
  expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
  expect(await refused.json()).toMatchObject({ jsonrpc: '2.0', error: { code: -32000 } });
  expect((await call('b')).status).toBe(401);
});
