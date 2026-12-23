import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { rateLimit } from '@agentpe/client/rate-limit';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createApp } from '../src/app.ts';

let server: Server;
beforeAll(async () => {
  const limit = rateLimit({ RATE_LIMIT_PER_MINUTE: '1', CLIENT_IP_HEADER: 'Fly-Client-IP' });
  server = await createApp({ switchUrl: 'http://localhost:1', rateLimit: limit });
  await new Promise<void>((ready) => server.listen(0, '127.0.0.1', ready));
});
afterAll(() => server.close());

test('a public service refuses a visitor who sends too much', async () => {
  const { port } = server.address() as AddressInfo;
  const call = (visitor: string) =>
    fetch(`http://localhost:${port}/healthz`, { headers: { 'Fly-Client-IP': visitor } });
  expect((await call('a')).status).toBe(200);
  const refused = await call('a');
  expect(refused.status).toBe(429);
  expect(await refused.json()).toMatchObject({ error: { code: 'too_many_requests' } });
  expect((await call('b')).status).toBe(200);
});
