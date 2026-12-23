import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { agentClient, createPaymentServer, readLimits } from './index.ts';

const token = process.env.AGENTPE_AGENT_TOKEN;
if (!token) {
  console.error('Set AGENTPE_AGENT_TOKEN to the agent token from the bank app or the API.');
  process.exit(1);
}
const client = agentClient({
  baseUrl: process.env.AGENTPE_SWITCH_URL ?? 'http://localhost:8080',
  token,
});
await createPaymentServer(client, await readLimits(client)).connect(new StdioServerTransport());
