import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { SwitchClient, SwitchError, type Merchant } from '@agentpe/client';
import { TOO_MANY_REQUESTS, type RateLimit } from '@agentpe/client/rate-limit';
import type { JWK } from 'jose';
import { z } from 'zod';
import { MandateError } from './mandates.ts';
import { createProvider, describeBlock } from './provider.ts';

export interface AppOptions {
  switchUrl: string;
  /** What this service calls itself in the receipts it signs. */
  id?: string;
  /** The private key for receipts. Without one, a new key is made at each start. */
  key?: JWK;
  /** Where the user approves blocks. */
  bankAppUrl?: string;
  timeoutMs?: number;
  /** For a service that anyone can reach. */
  rateLimit?: RateLimit;
}

const blockRequest = z.object({ open_payment_mandate: z.string() });
const paymentRequest = z.object({
  payment_mandate: z.string(),
  checkout_id: z.string(),
  checkout_hash: z.string(),
  open_checkout_hash: z.string(),
  order_reference: z.string(),
});

const MAX_BODY = 64 * 1024;

/** AP2 over HTTP: agents ask for a block with an open mandate, and shops hand in closed ones. */
export async function createApp({
  switchUrl,
  id = 'agentpe-ap2',
  key,
  bankAppUrl = 'http://localhost:5173',
  timeoutMs = 10_000,
  rateLimit,
}: AppOptions) {
  const client = new SwitchClient({ baseUrl: switchUrl, timeoutMs });
  const provider = await createProvider({ client, id, ...(key && { key }) });

  async function answer(request: IncomingMessage): Promise<[number, object]> {
    const route = `${request.method} ${request.url?.split('?')[0]}`;
    if (route === 'GET /healthz') return [200, { status: 'ok' }];
    if (route === 'GET /.well-known/jwks.json') return [200, provider.jwks];
    if (route !== 'POST /ap2/block-requests' && route !== 'POST /ap2/payments') {
      return [404, failure('not_found', 'There is nothing here.')];
    }

    const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1];
    if (!token) return [401, failure('unauthorized', 'Send your token as a Bearer token.')];
    const caller = client.as(token);
    const body = await readJson(request);

    if (route === 'POST /ap2/block-requests') {
      const { open_payment_mandate } = blockRequest.parse(body);
      const block = await provider.requestBlock(open_payment_mandate, caller);
      const message = `The user must approve this block with their UPI PIN: ${describeBlock(block)}.`;
      return [201, { block, message, approve_at: bankAppUrl }];
    }
    const { vpa } = await caller.get<Merchant>('/me/merchant');
    const result = await provider.pay(paymentRequest.parse(body), caller, vpa);
    return [{ paid: 200, pending: 202, refused: 422 }[result.status], result];
  }

  return createServer((request, response) => {
    const seconds = rateLimit?.((name) => request.headers[name]?.toString()) ?? 0;
    if (seconds) {
      response.setHeader('Retry-After', seconds);
      send(response, 429, failure('too_many_requests', TOO_MANY_REQUESTS));
      return;
    }
    answer(request)
      .catch(explain)
      .then(([status, body]) => send(response, status, body))
      .catch((error: unknown) => console.error('Could not answer:', error));
  });
}

const failure = (code: string, message: string) => ({ error: { code, message } });

function explain(error: unknown): [number, object] {
  if (error instanceof MandateError) return [422, failure(error.code, error.message)];
  if (error instanceof SwitchError) return [error.status, { error: error.failure }];
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return [400, failure('bad_request', 'The body is not what this endpoint expects.')];
  }
  if (error instanceof RangeError) return [413, failure('too_large', error.message)];
  console.error('The AP2 request failed:', error);
  return [502, failure('switch_unavailable', 'The switch cannot be reached.')];
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > MAX_BODY) throw new RangeError('The body is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}

function send(response: ServerResponse, status: number, body: object) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(body));
}
