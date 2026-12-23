import { rateLimit } from '@agentpe/client/rate-limit';
import type { JWK } from 'jose';
import { createApp } from './app.ts';

const port = Number(process.env.PORT ?? 8110);
const host = process.env.HOST ?? '127.0.0.1';
const { AGENTPE_SWITCH_URL, AP2_SIGNING_JWK, BANK_APP_URL } = process.env;

const app = await createApp({
  switchUrl: AGENTPE_SWITCH_URL ?? 'http://localhost:8080',
  ...(AP2_SIGNING_JWK && { key: JSON.parse(AP2_SIGNING_JWK) as JWK }),
  ...(BANK_APP_URL && { bankAppUrl: BANK_APP_URL }),
  rateLimit: rateLimit(process.env),
});
app.listen(port, host, () => console.log(`AgentPe AP2 on http://${host}:${port}`));
