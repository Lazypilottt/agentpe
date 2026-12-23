import { rateLimit } from '@agentpe/client/rate-limit';
import { createApp } from './app.ts';

const port = Number(process.env.PORT ?? 8100);
const host = process.env.HOST ?? '127.0.0.1';
const allowedHosts = process.env.ALLOWED_HOSTS?.split(',');
const switchUrl = process.env.AGENTPE_SWITCH_URL ?? 'http://localhost:8080';

const app = createApp({
  switchUrl,
  host,
  ...(allowedHosts && { allowedHosts }),
  rateLimit: rateLimit(process.env),
});
app.listen(port, host, () => console.log(`AgentPe payment tools on http://${host}:${port}/mcp`));
