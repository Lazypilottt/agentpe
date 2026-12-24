import {
  hashOf,
  signClosedMandate,
  signOpenMandate,
  signingKey,
  type PaymentAnswer,
} from '@agentpe/ap2';
import type { Block, SwitchClient } from '@agentpe/client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import canonicalize from 'canonicalize';
import type { JWK } from 'jose';

export const STORE = 'http://localhost:3100';
const AP2 = 'http://localhost:8111';
export const GROCER = {
  id: 'demo-grocer@agentpe',
  name: 'Demo Grocer',
  website: STORE,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Answer = Record<string, any>;

/** An agent that uses MCP tools. */
export async function mcpAgent(url: string, token?: string) {
  const client = new Client({ name: 'test-agent', version: '1' });
  const headers: Record<string, string> = token ? { Authorization: `Bearer ${token}` } : {};
  await client.connect(
    new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }) as never,
  );
  return async (name: string, args: object = {}): Promise<Answer> =>
    (await client.callTool({ name, arguments: { ...args } })).structuredContent as Answer;
}

/** An agent that speaks UCP. The AP2 kind also asks for signed checkouts. */
export function ucpAgent(kind: 'basic' | 'ap2') {
  return async (method: string, path: string, body?: object, headers: object = {}) => {
    const response = await fetch(`${STORE}/ucp/checkout-sessions${path}`, {
      method,
      headers: {
        'UCP-Agent': `profile="${STORE}/ucp/platforms/${kind}"`,
        'Content-Type': 'application/json',
        ...headers,
      },
      ...(body && { body: JSON.stringify(body) }),
    });
    return (await response.json()) as Answer;
  };
}

export const lineItems = (cart: Record<string, number>) => ({
  line_items: Object.entries(cart).map(([id, quantity]) => ({ item: { id }, quantity })),
});

export const instrument = (type: string, credential: object) => ({
  payment: {
    instruments: [
      { id: 'pay_1', handler_id: 'agentpe_upi_sandbox', type, selected: true, credential },
    ],
  },
});

const publicPart = ({ kty, crv, x, y }: JWK) => ({ kty, crv, x, y });

/** A customer whose bank app can sign mandates, and the agent they give them to. */
export async function ap2Pair(customer: SwitchClient) {
  const userKey = await signingKey();
  const agentKey = await signingKey();
  const { x, y } = userKey.publicJwk;
  const { id } = await customer.post<{ id: string }>('/me/device-keys', { x, y });
  const bankKey = { ...userKey.key, kid: id };
  const cnf = { jwk: publicPart(agentKey.publicJwk) };

  /** The customer says once what the agent may buy and spend. */
  async function authorize(input: { cart: Record<string, number>; budget: number; exp: number }) {
    const openCheckout = await signOpenMandate(bankKey, {
      vct: 'mandate.checkout.open.1',
      constraints: [
        { type: 'checkout.allowed_merchants', allowed: [GROCER] },
        {
          type: 'checkout.line_items',
          items: Object.entries(input.cart).map(([product, quantity]) => ({
            id: `want-${product}`,
            acceptable_items: [{ id: product, title: product }],
            quantity,
          })),
        },
      ],
      cnf,
      exp: input.exp,
    });
    const openPayment = await signOpenMandate(bankKey, {
      vct: 'mandate.payment.open.1',
      constraints: [
        { type: 'payment.allowed_payees', allowed: [GROCER] },
        { type: 'payment.budget', max: input.budget, currency: 'INR' },
        { type: 'payment.reference', conditional_transaction_id: await hashOf(openCheckout) },
      ],
      cnf,
      exp: input.exp,
    });
    return { openCheckout, openPayment };
  }

  /** The agent closes both mandates for one checkout that the shop signed. */
  async function close(
    { openCheckout, openPayment }: { openCheckout: string; openPayment: string },
    checkout: Answer,
    blockId: string,
    now: number,
  ) {
    const { ap2, ...body } = checkout;
    const [header, , signature] = (ap2.merchant_authorization as string).split('.');
    const payload = Buffer.from(canonicalize(body)!).toString('base64url');
    const checkout_jwt = `${header}.${payload}.${signature}`;
    const checkout_hash = await hashOf(checkout_jwt);
    const total = (body.totals as { type: string; amount: number }[]).find(
      ({ type }) => type === 'total',
    )!;
    const to = { audience: GROCER.id, nonce: body.id as string, now };
    return {
      ap2: {
        checkout_mandate: await signClosedMandate(
          agentKey.key,
          openCheckout,
          { vct: 'mandate.checkout.1', checkout_jwt, checkout_hash },
          to,
        ),
      },
      ...instrument('upi_reserve_pay', {
        type: 'ap2_payment_mandate',
        token: await signClosedMandate(
          agentKey.key,
          openPayment,
          {
            vct: 'mandate.payment.1',
            transaction_id: checkout_hash,
            payee: GROCER,
            payment_amount: { amount: total.amount, currency: 'INR' },
            payment_instrument: { id: blockId, type: 'upi_reserve_pay' },
          },
          to,
        ),
      }),
    };
  }

  return { authorize, close };
}

/** The agent turns the customer's open payment mandate into a request for a block. */
export async function requestBlock(open_payment_mandate: string) {
  const response = await fetch(`${AP2}/ap2/block-requests`, {
    method: 'POST',
    headers: { Authorization: 'Bearer agent_sandbox_aditya' },
    body: JSON.stringify({ open_payment_mandate }),
  });
  return (await response.json()) as { block: Block; error?: PaymentAnswer['error'] };
}
