import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, test, vi } from 'vitest';
import { clientFor, costsMoney, DEFAULT_MODEL, prepare, settingsFor } from '../src/index.ts';

let server: Server | undefined;
afterEach(() => {
  server?.close();
  server = undefined;
  vi.unstubAllEnvs();
});

/** A pretend Ollama. Returns its address. */
async function ollama(answers: Record<string, [status: number, body: object]>) {
  server = createServer((request, response) => {
    const [status, body] = answers[request.url!] ?? [404, {}];
    response.writeHead(status).end(JSON.stringify(body));
  });
  await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}
const loaded = (context_length: number) => ({
  '/api/generate': [200, {}] as [number, object],
  '/api/ps': [200, { models: [{ name: DEFAULT_MODEL, context_length }] }] as [number, object],
});

test('the default model is free, and never sees a real key', async () => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'a-real-key');
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', 'a-real-token');
  vi.stubEnv('ANTHROPIC_BASE_URL', 'https://api.anthropic.com');
  expect(costsMoney(DEFAULT_MODEL)).toBe(false);

  const client = clientFor(DEFAULT_MODEL);
  expect(client.baseURL).toBe('http://localhost:11434');
  const { req } = await client.buildRequest({ method: 'post', path: '/v1/messages', body: {} });
  expect(JSON.stringify([...req.headers])).not.toContain('a-real');
  expect(settingsFor(DEFAULT_MODEL)).not.toHaveProperty('betas');
});

test('only a model named claude- uses the paid API', () => {
  vi.stubEnv('ANTHROPIC_API_KEY', 'a-real-key');
  expect(costsMoney('claude-opus-5-6')).toBe(true);
  expect(clientFor('claude-opus-5-6').baseURL).toBe('https://api.anthropic.com');
  expect(costsMoney('someone/claude-like:7b')).toBe(false);
});

test('a model that is ready passes the check', async () => {
  await expect(prepare(DEFAULT_MODEL, await ollama(loaded(32_768)))).resolves.toBeUndefined();
});

test('says what to do when Ollama cannot be used', async () => {
  await expect(prepare(DEFAULT_MODEL, 'http://127.0.0.1:1')).rejects.toThrow('ollama serve');
  await expect(prepare(DEFAULT_MODEL, await ollama({}))).rejects.toThrow(
    `ollama pull ${DEFAULT_MODEL}`,
  );
  server!.close();
  await expect(prepare(DEFAULT_MODEL, await ollama(loaded(4_096)))).rejects.toThrow(
    'gives the model 4096 tokens',
  );
});
