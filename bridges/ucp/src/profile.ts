import type { JWK } from 'jose';
import { z } from 'zod';

/** The UCP release this follows. See docs/specs.md. */
export const UCP_VERSION = '2026-08-25';

const SERVICE = 'dev.ucp.shopping';
const CHECKOUT = 'dev.ucp.shopping.checkout';
export const AP2 = 'dev.ucp.common.payment.ap2_mandate';

/**
 * UCP names a payment handler after a domain its maker controls. `.example` is reserved, so nobody
 * can own agentpe.example and this name cannot be mistaken for a real company's.
 */
export const HANDLER = 'example.agentpe.upi';
export const HANDLER_ID = 'agentpe_upi_sandbox';
const HANDLER_VERSION = '2026-12-01';

/** How the money moves: a Reserve Pay block, or a UPI Circle delegation. */
export const INSTRUMENTS = ['upi_reserve_pay', 'upi_circle'] as const;
export const TOKEN_CREDENTIAL = 'agentpe_payment_token';
export const MANDATE_CREDENTIAL = 'ap2_payment_mandate';

const spec = (path: string) => `https://ucp.dev/${UCP_VERSION}/specification/${path}`;
const schema = (path: string) => `https://ucp.dev/${UCP_VERSION}/schemas/${path}.json`;

const CAPABILITIES = {
  [CHECKOUT]: { spec: spec('shopping/checkout'), schema: schema('shopping/checkout') },
  [AP2]: {
    spec: spec('payment/extensions/ap2-mandates'),
    schema: schema('common/payment_ap2_mandate'),
    extends: CHECKOUT,
    config: { vp_formats_supported: { 'dc+sd-jwt': {} } },
  },
};

const versioned = <T extends object>(entity: T, version = UCP_VERSION) => [{ version, ...entity }];

export interface Seller {
  /** Also the UPI address the shop is paid at. */
  id: string;
  name: string;
  /** Where the shop is, without a slash at the end. */
  website: string;
}

/** The capabilities this shop offers. AP2 needs a mandate service, so it can be off. */
const offered = (ap2: boolean) =>
  [CHECKOUT, ...(ap2 ? [AP2] : [])] as (keyof typeof CAPABILITIES)[];

/** The payment handler as this shop runs it. With AP2, only a signed mandate can pay. */
export const paymentHandlers = (seller: Seller, ap2: boolean) => ({
  [HANDLER]: versioned(
    {
      id: HANDLER_ID,
      available_instruments: (ap2 ? INSTRUMENTS.slice(0, 1) : INSTRUMENTS).map((type) => ({
        type,
      })),
      config: {
        environment: 'sandbox',
        notice: 'Independent simulator, not affiliated with NPCI or any bank.',
        payee_vpa: seller.id,
        credential: ap2 ? MANDATE_CREDENTIAL : TOKEN_CREDENTIAL,
      },
    },
    HANDLER_VERSION,
  ),
});

/** What the shop publishes at /.well-known/ucp. */
export const businessProfile = (seller: Seller, key: JWK, ap2: boolean) => ({
  ucp: {
    version: UCP_VERSION,
    services: {
      [SERVICE]: versioned({
        spec: spec('shopping/checkout/rest'),
        transport: 'rest',
        schema: `https://ucp.dev/${UCP_VERSION}/services/shopping/rest.openapi.json`,
        endpoint: `${seller.website}/ucp`,
      }),
    },
    capabilities: Object.fromEntries(
      offered(ap2).map((name) => [name, versioned(CAPABILITIES[name])]),
    ),
    payment_handlers: paymentHandlers(seller, false),
  },
  keys: [key],
});

/** A profile for agents that have no website of their own to publish one on. */
export const samplePlatform = (ap2: boolean) => ({
  ucp: {
    version: UCP_VERSION,
    services: {
      [SERVICE]: versioned({
        spec: spec('shopping/checkout/rest'),
        transport: 'rest',
        schema: `https://ucp.dev/${UCP_VERSION}/services/shopping/rest.openapi.json`,
      }),
    },
    capabilities: Object.fromEntries(
      offered(ap2).map((name) => [name, versioned(CAPABILITIES[name])]),
    ),
    payment_handlers: {
      [HANDLER]: versioned(
        {
          id: HANDLER_ID,
          spec: 'https://agentpe.example/upi',
          schema: 'https://agentpe.example/upi.json',
        },
        HANDLER_VERSION,
      ),
    },
  },
});

/** A refusal before there is a checkout to talk about. */
export class NegotiationError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const platformProfile = z.object({
  ucp: z.object({
    version: z.string(),
    capabilities: z.record(z.string(), z.array(z.object({ version: z.string() }))).default({}),
  }),
});

type Capabilities = Record<string, { version: string }[]>;

/**
 * Finds out what an agent's platform can do. Only platforms on the shop's list are looked up:
 * fetching any address a stranger names would let them reach into the shop's own network.
 */
export class Platforms {
  readonly #own: Map<string, unknown>;
  readonly #known: Set<string>;
  readonly #cache = new Map<string, { until: number; profile: unknown }>();

  constructor(website: string, known: string[]) {
    this.#own = new Map([
      [`${website}/ucp/platforms/basic`, samplePlatform(false)],
      [`${website}/ucp/platforms/ap2`, samplePlatform(true)],
    ]);
    this.#known = new Set(known);
  }

  /** The capabilities both sides share, for the platform named in the UCP-Agent header. */
  async negotiate(header: string | null, ap2: boolean): Promise<Capabilities> {
    const url = /(?:^|[,;\s])profile="([^"]+)"/.exec(header ?? '')?.[1];
    if (!url || !URL.canParse(url)) {
      const wanted = 'Name your platform profile: UCP-Agent: profile="https://...".';
      throw new NegotiationError(400, 'invalid_profile_url', wanted);
    }
    const parsed = platformProfile.safeParse(await this.#profile(url));
    if (!parsed.success) {
      throw new NegotiationError(422, 'profile_malformed', 'The platform profile is not valid.');
    }
    const { version, capabilities } = parsed.data.ucp;
    if (version !== UCP_VERSION) {
      const text = `Protocol version ${version} is not supported. This shop supports ${UCP_VERSION}.`;
      throw new NegotiationError(422, 'version_unsupported', text);
    }
    const shared = offered(ap2).filter((name) =>
      capabilities[name]?.some((entry) => entry.version === UCP_VERSION),
    );
    // An extension means nothing without the capability it extends.
    if (!shared.includes(CHECKOUT)) {
      const text = `The platform does not support ${CHECKOUT} ${UCP_VERSION}.`;
      throw new NegotiationError(200, 'capabilities_incompatible', text);
    }
    return Object.fromEntries(shared.map((name) => [name, versioned({})]));
  }

  async #profile(url: string): Promise<unknown> {
    const own = this.#own.get(url);
    if (own) return own;
    if (!this.#known.has(url)) {
      const [basic] = this.#own.keys();
      const text = `This shop does not know the platform ${url}. A sandbox agent can use ${basic}.`;
      throw new NegotiationError(403, 'unknown_platform', text);
    }
    const cached = this.#cache.get(url);
    if (cached && cached.until > Date.now()) return cached.profile;
    try {
      const response = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(5_000),
        headers: { Accept: 'application/json' },
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const profile: unknown = await response.json();
      this.#cache.set(url, { until: Date.now() + 5 * 60_000, profile });
      return profile;
    } catch {
      const text = 'The platform profile could not be fetched.';
      throw new NegotiationError(424, 'profile_unreachable', text);
    }
  }
}
