import { z } from 'zod';
import {
  Checkout,
  completeInput,
  isRefusal,
  linesInput,
  type Business,
  type Payments,
  type Signer,
} from './checkout.ts';
import {
  NegotiationError,
  Platforms,
  UCP_VERSION,
  businessProfile,
  samplePlatform,
} from './profile.ts';

export * from './profile.ts';
export type * from './checkout.ts';

/** The oldest are dropped first, so a busy sandbox cannot run out of memory. */
const MAX_KEPT = 5_000;
const MAX_BODY = 256 * 1024;

type Answer = [status: number, body: object];

export interface UcpOptions {
  business: Business;
  payments: Payments;
  signer: Signer;
  /** Platform profiles the shop looks up, besides its own samples. */
  platforms?: string[];
}

/**
 * A UCP shop over REST: its profile, and checkout sessions that finish with sandbox UPI. It takes
 * and returns standard web requests, so any server can mount it.
 */
export class UcpShop {
  readonly #options: UcpOptions;
  readonly #platforms: Platforms;
  readonly #sessions = new Map<string, Checkout>();
  readonly #answers = new Map<string, { request: string; answer: Promise<Answer> }>();
  readonly #ap2: boolean;

  constructor(options: UcpOptions) {
    this.#options = options;
    this.#platforms = new Platforms(options.business.seller.website, options.platforms ?? []);
    this.#ap2 = options.payments.mandate !== undefined;
  }

  async handle(request: Request): Promise<Response> {
    const path = new URL(request.url).pathname;
    const published = request.method === 'GET' && this.#published(path);
    if (published) {
      return Response.json(published, { headers: { 'Cache-Control': 'public, max-age=300' } });
    }
    const [status, body] = await this.#answer(request, path).catch(explain);
    return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
  }

  #published(path: string): object | false {
    const { business, signer } = this.#options;
    if (path === '/.well-known/ucp') {
      return businessProfile(business.seller, signer.publicJwk, this.#ap2);
    }
    if (path === '/ucp/platforms/basic') return samplePlatform(false);
    return path === '/ucp/platforms/ap2' && samplePlatform(true);
  }

  async #answer(request: Request, path: string): Promise<Answer> {
    const [, id, action = ''] =
      /^\/ucp\/checkout-sessions(?:\/([\w-]+)(?:\/(complete|cancel))?)?$/.exec(path) ?? [];
    const isSessions = path.startsWith('/ucp/checkout-sessions');
    const route = `${request.method} ${id ? 'one' : 'all'} ${action}`.trim();
    if (!isSessions || !ROUTES.includes(route)) {
      throw new NegotiationError(404, 'not_found', 'There is nothing here.');
    }
    const agent = request.headers.get('ucp-agent');
    const capabilities = await this.#platforms.negotiate(agent, this.#ap2);
    if (route === 'GET one') return [200, await this.#session(id!).read()];

    const text = await request.text();
    if (text.length > MAX_BODY) throw new NegotiationError(413, 'too_large', 'Too much data.');
    const run = async (): Promise<Answer> => {
      if (route === 'POST one cancel') return [200, await this.#session(id!).cancel()];
      const input: unknown = JSON.parse(text);
      if (route === 'POST one complete') {
        return [200, await this.#session(id!).complete(completeInput.parse(input))];
      }
      const lines = linesInput.parse(input).line_items.map(({ item, quantity }) => ({
        id: item.id,
        quantity,
      }));
      if (route === 'PUT one') return [200, await this.#session(id!).fill(lines)];
      const { business, payments, signer } = this.#options;
      const checkout = new Checkout(business, payments, signer, capabilities);
      const body = await checkout.fill(lines);
      keep(this.#sessions, checkout.id, checkout);
      return [201, body];
    };
    const key = request.headers.get('idempotency-key');
    return key ? this.#once(`${agent} ${key}`, `${route} ${path} ${text}`, run) : run();
  }

  /** A repeated request gets the first answer again. */
  async #once(key: string, request: string, run: () => Promise<Answer>): Promise<Answer> {
    const before = this.#answers.get(key);
    if (before && before.request !== request) {
      throw new NegotiationError(409, 'idempotency_conflict', 'This key was used differently.');
    }
    if (before) return before.answer;
    const answer = run();
    keep(this.#answers, key, { request, answer });
    // Only answers are repeated, not crashes.
    answer.catch(() => this.#answers.delete(key));
    return answer;
  }

  #session(id: string): Checkout {
    const session = this.#sessions.get(id);
    if (!session) throw new NegotiationError(404, 'not_found', 'There is no such checkout.');
    return session;
  }
}

const ROUTES = ['POST all', 'GET one', 'PUT one', 'POST one complete', 'POST one cancel'];

function keep<T>(map: Map<string, T>, key: string, value: T) {
  if (map.size >= MAX_KEPT) map.delete(map.keys().next().value!);
  map.set(key, value);
}

function explain(failure: unknown): Answer {
  if (failure instanceof NegotiationError) {
    const { status, code, message } = failure;
    // Two answers have a checkout-shaped body, because the request itself was understood.
    return status === 200 || status === 404
      ? [status, errorBody(code, message)]
      : [status, { code, content: message }];
  }
  if (failure instanceof z.ZodError || failure instanceof SyntaxError) {
    return [400, errorBody('invalid_request', 'The body does not match the UCP checkout schema.')];
  }
  if (isRefusal(failure)) return [200, errorBody(failure.code, failure.message)];
  console.error('The UCP request failed:', failure);
  return [503, errorBody('unavailable', 'The shop cannot answer right now. Try again.')];
}

const errorBody = (code: string, content: string) => ({
  ucp: { version: UCP_VERSION, status: 'error' },
  messages: [{ type: 'error', code, content, severity: 'unrecoverable' }],
});
