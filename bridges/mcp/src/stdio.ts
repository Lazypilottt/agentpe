import { SwitchClient } from '@agentpe/client';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { registryIsOn } from './experimental.ts';
import { createPaymentServer, readLimits } from './index.ts';

const token = process.env.AGENTPE_AGENT_TOKEN;
if (!token) {
  console.error('Set AGENTPE_AGENT_TOKEN to the agent token from the bank app or the API.');
  process.exit(1);
}
const client = new SwitchClient({
  baseUrl: process.env.AGENTPE_SWITCH_URL ?? 'http://localhost:8080',
  token,
  timeoutMs: 10_000,
});
// Turning the experimental registry on or off later needs a restart of this server.
const [limits, registry] = await Promise.all([readLimits(client), registryIsOn(client)]);
await createPaymentServer(client, limits, { registry }).connect(new StdioServerTransport());
