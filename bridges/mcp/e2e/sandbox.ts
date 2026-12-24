import type { AddressInfo } from 'node:net';
import { startSwitch, type RunningSwitch } from '@agentpe/testing';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { afterAll, afterEach, beforeAll, beforeEach } from 'vitest';
import { createApp } from '../src/app.ts';

export let sandbox: RunningSwitch;
export let url: URL;

/** Runs a real switch and the payment server for the tests of one file. */
export function setUp() {
  let close: () => void;
  beforeAll(async () => {
    sandbox = await startSwitch(8091);
    const listener = createApp({ switchUrl: sandbox.baseUrl }).listen(0, '127.0.0.1');
    await new Promise((resolve) => listener.once('listening', resolve));
    url = new URL(`http://127.0.0.1:${(listener.address() as AddressInfo).port}/mcp`);
    close = () => listener.close();
  }, 120_000);
  afterAll(async () => {
    close();
    await sandbox.stop();
  });
  beforeEach(() => sandbox.reset());
  afterEach(() => sandbox.verifyLedger());
}

/** Calls a tool and returns its data. `$text` is what the agent reads. */
type Call = (name: string, args?: Record<string, unknown>) => Promise<Record<string, any>>; // eslint-disable-line @typescript-eslint/no-explicit-any

export async function connect(token = 'agent_sandbox_aditya') {
  const client = new Client({ name: 'test-agent', version: '1' });
  const headers = { Authorization: `Bearer ${token}` };
  await client.connect(
    new StreamableHTTPClientTransport(url, { requestInit: { headers } }) as never,
  );
  return client;
}

export function calls(client: Client): Call {
  return async (name, args = {}) => {
    const result = await client.callTool({ name, arguments: args });
    const [first] = result.content as { text: string }[];
    return { ...(result.structuredContent as object), $text: first!.text };
  };
}
