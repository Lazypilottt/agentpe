import {
  MandateError,
  checkoutMandate,
  checkoutViolations,
  hashOf,
  openCheckoutMandate,
  readMandateChain,
  type CheckoutTerms,
  type FindKey,
  type PaymentAnswer,
  type PaymentRequest,
} from '@agentpe/ap2';
import type { PaymentResult } from '@agentpe/client';
import canonicalize from 'canonicalize';
import { CompactSign, compactVerify, importJWK, type JWK } from 'jose';
import { z } from 'zod';
import {
  AP2,
  HANDLER_ID,
  INSTRUMENTS,
  MANDATE_CREDENTIAL,
  TOKEN_CREDENTIAL,
  UCP_VERSION,
  paymentHandlers,
  type Seller,
} from './profile.ts';

export interface Line {
  id: string;
  title: string;
  price: number;
  quantity: number;
}

/** A priced cart, in paise. */
export interface Quote {
  lines: Line[];
  subtotal: number;
  discount: number;
  delivery: number;
  total: number;
  /** When it will arrive, in words. */
  arrives?: string | undefined;
}

export interface PlacedOrder {
  id: string;
  status: 'awaiting_payment' | 'paid' | 'failed' | 'expired';
  problem?: string | undefined;
}

/** What went wrong when a payment was tried. */
export interface Refusal {
  code: string;
  message: string;
}

/** The shop behind the checkout. */
export interface Business {
  seller: Seller;
  /**
   * Puts exactly these products in the cart, making a cart when there is none. Throws a Refusal,
   * and changes nothing, if one of them cannot be bought.
   */
  fill(cartId: string | undefined, lines: { id: string; quantity: number }[]): Promise<string>;
  quote(cartId: string): Promise<Quote>;
  /**
   * Places the order and calls [take] to collect the money. Throws a Refusal if the order cannot
   * be placed or [take] returns one, and then there is no order and the cart is as it was.
   */
  buy(
    cartId: string,
    total: number,
    take: (orderId: string) => Promise<Refusal | undefined>,
  ): Promise<PlacedOrder>;
  /** Where the customer can see the order. */
  orderUrl(id: string): string;
  /** The order as it is now, after asking the switch about its payment. */
  order(id: string): Promise<PlacedOrder>;
}

/** How a shop collects money that was allowed through UCP. */
export interface Payments {
  findKey: FindKey;
  now(): Promise<number>;
  /** Uses a payment token that an agent got from the switch. */
  redeem(token: string, amount: number, orderId: string): Promise<PaymentResult>;
  /** Hands an AP2 payment mandate to the mandate service. Absent when the shop has none. */
  mandate?: (request: PaymentRequest) => Promise<PaymentAnswer>;
}

export interface Message {
  type: 'error' | 'warning' | 'info';
  code?: string;
  content: string;
  severity?: 'recoverable' | 'requires_buyer_review' | 'unrecoverable';
  path?: string;
}

export const linesInput = z.object({
  line_items: z
    .array(z.object({ item: z.object({ id: z.string() }), quantity: z.number().int().min(1) }))
    .min(1)
    .max(100),
});

const credential = z.object({ type: z.string(), token: z.string().optional() });

export const completeInput = z.object({
  payment: z.object({
    instruments: z
      .array(
        z.object({
          handler_id: z.string(),
          type: z.string(),
          selected: z.boolean().optional(),
          credential: credential.optional(),
        }),
      )
      .min(1),
  }),
  ap2: z.object({ checkout_mandate: z.string().optional() }).optional(),
});

export interface Signer {
  key: JWK;
  publicJwk: JWK;
}

const error = (code: string, content: string, path?: string): Message => ({
  type: 'error',
  code,
  content,
  severity: 'recoverable',
  ...(path && { path }),
});

/** The parts a buyer agrees to. If they changed, an earlier mandate no longer counts. */
const terms = ({ id, line_items, totals, currency, merchant }: Record<string, unknown>) =>
  canonicalize({ id, line_items, totals, currency, merchant });

/** One UCP checkout session, over one cart in the shop. */
export class Checkout {
  readonly id = `chk_${crypto.randomUUID()}`;
  readonly #business: Business;
  readonly #payments: Payments;
  readonly #signer: Signer;
  /** Fixed when the session starts, so an agent cannot drop AP2 half way. */
  readonly #capabilities: Record<string, { version: string }[]>;
  #cartId = '';
  #quote?: Quote;
  #order?: PlacedOrder | undefined;
  #canceled = false;
  #paying = false;
  #note?: string | undefined;

  constructor(
    business: Business,
    payments: Payments,
    signer: Signer,
    capabilities: Record<string, { version: string }[]>,
  ) {
    this.#business = business;
    this.#payments = payments;
    this.#signer = signer;
    this.#capabilities = capabilities;
  }

  get #ap2(): boolean {
    return AP2 in this.#capabilities;
  }

  get #status() {
    if (this.#order?.status === 'paid') return 'completed';
    if (this.#order?.status === 'awaiting_payment' || this.#paying) return 'complete_in_progress';
    return this.#order || this.#canceled ? 'canceled' : 'ready_for_complete';
  }

  async fill(lines: { id: string; quantity: number }[]): Promise<object> {
    if (this.#order || this.#canceled || this.#paying) {
      return this.render([error('checkout_closed', 'This checkout can no longer change.')]);
    }
    try {
      this.#cartId = await this.#business.fill(this.#cartId || undefined, lines);
    } catch (failure) {
      if (!this.#quote || !isRefusal(failure)) throw failure;
      return this.render([error(failure.code, failure.message, '$.line_items')]);
    }
    return this.read();
  }

  async read(): Promise<object> {
    if (this.#order?.status === 'awaiting_payment') {
      this.#order = await this.#business.order(this.#order.id);
    } else if (!this.#order && !this.#paying) {
      this.#quote = await this.#business.quote(this.#cartId);
    }
    return this.render();
  }

  async cancel(): Promise<object> {
    await this.read();
    // Money may already be on its way, so only the payment itself can end this now.
    if (this.#status === 'complete_in_progress') {
      return this.render([error('payment_in_progress', 'The payment is being made.')]);
    }
    if (this.#status !== 'completed') this.#canceled = true;
    return this.render();
  }

  async complete(input: z.infer<typeof completeInput>): Promise<object> {
    if (this.#order || this.#canceled || this.#paying) return this.read();
    const agreed = this.#quote!.total;
    this.#paying = true;
    let refusal: Refusal | undefined;
    try {
      this.#quote = await this.#business.quote(this.#cartId);
      const { total } = this.#quote;
      const pay = total === agreed ? await this.#payWith(input, total) : changed(total);
      if ('take' in pay) {
        this.#order = await this.#business.buy(this.#cartId, agreed, pay.take);
      } else {
        refusal = pay;
      }
    } catch (failure) {
      if (!isRefusal(failure)) throw failure;
      refusal = failure;
    } finally {
      this.#paying = false;
    }
    if (!refusal) return this.render();
    this.#note = undefined;
    return this.render([error(refusal.code, refusal.message, '$.payment.instruments[0]')]);
  }

  /** Checks what the agent sent, and says how to collect the money with it. */
  async #payWith(
    input: z.infer<typeof completeInput>,
    total: number,
  ): Promise<Refusal | { take: (orderId: string) => Promise<Refusal | undefined> }> {
    const { instruments } = input.payment;
    const instrument = instruments.find(({ selected }) => selected) ?? instruments[0]!;
    const token = instrument.credential?.token;
    const wanted = this.#ap2 ? MANDATE_CREDENTIAL : TOKEN_CREDENTIAL;
    const types: readonly string[] = this.#ap2 ? INSTRUMENTS.slice(0, 1) : INSTRUMENTS;
    if (instrument.handler_id !== HANDLER_ID || !types.includes(instrument.type)) {
      return refuse('payment_failed', `Pay with ${HANDLER_ID} and one of: ${types.join(', ')}.`);
    }
    if (instrument.credential?.type !== wanted || !token) {
      return refuse('payment_failed', `This checkout needs a credential of type ${wanted}.`);
    }

    if (!this.#ap2) {
      return {
        take: async (orderId) => {
          const paid = await this.#payments.redeem(token, total, orderId);
          if (paid.result === 'NEEDS_APPROVAL') {
            this.#note = 'The customer must approve this payment in their bank app.';
          }
          return paid.error && refuse('payment_failed', reason(paid.error));
        },
      };
    }

    if (!input.ap2?.checkout_mandate) {
      return refuse('mandate_required', 'Send the checkout mandate in ap2.checkout_mandate.');
    }
    const bought = await this.#checkMandate(input.ap2.checkout_mandate);
    if ('code' in bought) return bought;
    return {
      take: async (orderId) => {
        const answer = await this.#payments.mandate!({
          payment_mandate: token,
          checkout_id: this.id,
          checkout_hash: bought.checkoutHash,
          open_checkout_hash: bought.openHash,
          order_reference: orderId,
        });
        return answer.error && refuse('payment_failed', reason(answer.error));
      },
    };
  }

  /** Checks that the customer let their agent buy exactly this checkout. */
  async #checkMandate(
    chain: string,
  ): Promise<Refusal | { checkoutHash: string; openHash: string }> {
    const mismatch = (message: string) => refuse('mandate_scope_mismatch', message);
    try {
      const { open, closed } = await readMandateChain(
        chain,
        { open: openCheckoutMandate, closed: checkoutMandate },
        this.#payments.findKey,
        { audience: this.#business.seller.id, nonce: this.id, now: await this.#payments.now() },
      );
      const checkoutHash = await hashOf(closed.checkout_jwt);
      if (checkoutHash !== closed.checkout_hash) {
        return mismatch('The mandate states the wrong hash for its checkout.');
      }
      const signed = await this.#ownSignature(closed.checkout_jwt);
      if (!signed) {
        return refuse('merchant_authorization_invalid', 'This shop did not sign that checkout.');
      }
      if (terms(signed) !== terms(this.#body())) {
        return mismatch('The checkout changed after the mandate was made. Read it again.');
      }
      const [violation] = checkoutViolations(open.content, signed as unknown as CheckoutTerms);
      return violation ? mismatch(violation) : { checkoutHash, openHash: open.hash };
    } catch (failure) {
      if (!(failure instanceof MandateError)) throw failure;
      if (failure.code === 'invalid_credential') {
        return refuse('mandate_invalid_signature', failure.message);
      }
      if (failure.code === 'expired_mandate') return refuse('mandate_expired', failure.message);
      return mismatch(failure.message);
    }
  }

  async #ownSignature(jwt: string): Promise<Record<string, unknown> | undefined> {
    try {
      const key = await importJWK(this.#signer.publicJwk, 'ES256');
      const { payload } = await compactVerify(jwt, key, { algorithms: ['ES256'] });
      return JSON.parse(Buffer.from(payload).toString()) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  }

  /** The checkout as the agent sees it. With AP2, the shop signs all of it. */
  async render(extra: Message[] = []): Promise<object> {
    const body = this.#body(extra);
    if (!this.#ap2) return body;
    const { key, publicJwk } = this.#signer;
    const jws = await new CompactSign(Buffer.from(canonicalize(body)!))
      .setProtectedHeader({ alg: 'ES256', kid: publicJwk.kid! })
      .sign(await importJWK(key, 'ES256'));
    const [header, , signature] = jws.split('.');
    return { ...body, ap2: { merchant_authorization: `${header}..${signature}` } };
  }

  #body(extra: Message[] = []): Record<string, unknown> {
    const { seller } = this.#business;
    const { lines, subtotal, discount, delivery, total, arrives } = this.#quote!;
    const status = this.#status;
    const messages: Message[] = [
      ...(arrives ? [{ type: 'info' as const, code: 'delivery', content: arrives }] : []),
      ...(this.#note && status === 'complete_in_progress'
        ? [{ type: 'info' as const, code: 'approval_needed', content: this.#note }]
        : []),
      ...(this.#order?.problem
        ? [{ ...error('payment_failed', this.#order.problem), severity: 'unrecoverable' as const }]
        : []),
      ...extra,
    ];
    return {
      ucp: {
        version: UCP_VERSION,
        status: 'success',
        capabilities: this.#capabilities,
        payment_handlers: paymentHandlers(seller, this.#ap2),
      },
      id: this.id,
      merchant: seller,
      status,
      currency: 'INR',
      line_items: lines.map((line, index) => ({
        id: `li_${index + 1}`,
        item: { id: line.id, title: line.title, price: line.price },
        quantity: line.quantity,
        totals: ['subtotal', 'total'].map((type) => ({ type, amount: line.price * line.quantity })),
      })),
      totals: [
        { type: 'subtotal', amount: subtotal },
        ...(discount ? [{ type: 'discount', amount: -discount }] : []),
        ...(delivery ? [{ type: 'fulfillment', display_text: 'Delivery', amount: delivery }] : []),
        { type: 'total', amount: total },
      ],
      ...(messages.length && { messages }),
      links: [{ type: 'faq', url: seller.website, title: 'About this pretend shop' }],
      ...(status === 'completed' && {
        order: {
          id: this.#order!.id,
          permalink_url: this.#business.orderUrl(this.#order!.id),
        },
      }),
    };
  }
}

const refuse = (code: string, message: string): Refusal => ({ code, message });
const reason = (failure: { message: string; rule_violation?: string }) =>
  failure.message + (failure.rule_violation ? ` (rule ${failure.rule_violation})` : '');
const changed = (total: number) =>
  refuse('total_changed', `The total is now ${total} paise. Check with the customer.`);
/** Tells a refusal by the shop from a crash. */
export const isRefusal = (value: unknown): value is Error & Refusal =>
  value instanceof Error && 'code' in value && typeof value.code === 'string';
