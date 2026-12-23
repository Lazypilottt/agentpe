import { z } from 'zod';

/**
 * What AP2 v0.2 mandates say. An "open" mandate is what the user signs in advance: the limits an
 * agent must keep to (earlier AP2 called it an intent mandate). A "closed" mandate is one exact
 * checkout or payment (earlier: a cart mandate).
 */
const time = z.number().int().optional();

const merchant = z.object({ id: z.string(), name: z.string(), website: z.string().optional() });
const instrument = z.object({
  id: z.string(),
  type: z.string(),
  description: z.string().optional(),
});
const amount = z.object({ amount: z.number().int().positive(), currency: z.string() });

const publicKey = z.object({
  kty: z.literal('EC'),
  crv: z.literal('P-256'),
  x: z.string(),
  y: z.string(),
});
const agentKey = z.object({ jwk: publicKey });

/** Amounts are in paise, except `payment.budget`, which AP2 states in whole currency units. */
const paymentConstraint = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('payment.amount_range'),
    currency: z.string(),
    max: z.number().int().positive(),
    min: z.number().int().optional(),
  }),
  z.object({
    type: z.literal('payment.budget'),
    currency: z.string(),
    max: z.number().positive(),
  }),
  z.object({ type: z.literal('payment.allowed_payees'), allowed: z.array(merchant).min(1) }),
  z.object({
    type: z.literal('payment.agent_recurrence'),
    frequency: z.string(),
    max_occurrences: z.number().int().positive().optional(),
  }),
  z.object({
    type: z.literal('payment.allowed_payment_instruments'),
    allowed: z.array(instrument).min(1),
  }),
  z.object({
    type: z.literal('payment.execution_date'),
    not_before: z.string().optional(),
    not_after: z.string().optional(),
  }),
  z.object({ type: z.literal('payment.reference'), conditional_transaction_id: z.string() }),
]);

const checkoutConstraint = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('checkout.line_items'),
    items: z
      .array(
        z.object({
          id: z.string(),
          // An agent can leave out parts of an SD-JWT. An empty list means it hid what the user
          // asked for, so it must never be read as "anything".
          acceptable_items: z.array(z.object({ id: z.string(), title: z.string() })).min(1),
          quantity: z.number().int().positive(),
        }),
      )
      .min(1),
  }),
  z.object({ type: z.literal('checkout.allowed_merchants'), allowed: z.array(merchant).min(1) }),
]);

export const openPaymentMandate = z.object({
  vct: z.literal('mandate.payment.open.1'),
  constraints: z.array(paymentConstraint),
  cnf: agentKey,
  iat: time,
  exp: time,
});

export const paymentMandate = z.object({
  vct: z.literal('mandate.payment.1'),
  /** The hash of the checkout this pays for. */
  transaction_id: z.string(),
  payee: merchant,
  payment_amount: amount,
  payment_instrument: instrument,
  execution_date: z.string().optional(),
  iat: time,
  exp: time,
});

export const openCheckoutMandate = z.object({
  vct: z.literal('mandate.checkout.open.1'),
  constraints: z.array(checkoutConstraint),
  cnf: agentKey,
  iat: time,
  exp: time,
});

export const checkoutMandate = z.object({
  vct: z.literal('mandate.checkout.1'),
  checkout_jwt: z.string(),
  checkout_hash: z.string(),
  iat: time,
  exp: time,
});

export type Merchant = z.infer<typeof merchant>;
export type PublicKey = z.infer<typeof publicKey>;
export type OpenPaymentMandate = z.infer<typeof openPaymentMandate>;
export type PaymentMandate = z.infer<typeof paymentMandate>;
export type OpenCheckoutMandate = z.infer<typeof openCheckoutMandate>;
export type CheckoutMandate = z.infer<typeof checkoutMandate>;

/** The parts of a checkout that a checkout mandate can limit. */
export interface CheckoutTerms {
  merchant: Merchant;
  line_items: { item: { id: string; title?: string | undefined }; quantity: number }[];
}
