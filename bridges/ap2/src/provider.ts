import { SwitchError, type Block, type SwitchClient, type Transaction } from '@agentpe/client';
import { exportJWK, generateKeyPair, SignJWT, calculateJwkThumbprint, type JWK } from 'jose';
import {
  openPaymentMandate,
  paymentMandate,
  type OpenPaymentMandate,
  type PublicKey,
} from './claims.ts';
import { paymentViolations, rupees } from './constraints.ts';
import { MandateError, readMandateChain, readOpenMandate, type FindKey } from './mandates.ts';

const CURRENCY = 'INR';
const DAY = 86_400;
const blockNote = (mandateHash: string) => `AP2 mandate ${mandateHash}`;
const paymentNote = (transactionId: string) => `AP2 checkout ${transactionId}`;

/** A user's public key and time as the sandbox knows them. */
export const userKeys =
  (client: SwitchClient): FindKey =>
  async (kid) => {
    try {
      const key = await client.get<{ jwk: string }>(`/device-keys/${encodeURIComponent(kid)}`);
      return JSON.parse(key.jwk) as PublicKey;
    } catch (error) {
      if (error instanceof SwitchError && error.status === 404) return undefined;
      throw error;
    }
  };

export async function sandboxTime(client: SwitchClient): Promise<number> {
  const { now } = await client.get<{ now: string }>('/sim/clock');
  return Math.floor(Date.parse(now) / 1000);
}

/** The most this mandate lets the agent spend in total, in paise. A Reserve Pay block needs one sum. */
function totalOf(mandate: OpenPaymentMandate): number {
  const find = <T extends OpenPaymentMandate['constraints'][number]['type']>(type: T) =>
    mandate.constraints.find(
      (limit): limit is Extract<OpenPaymentMandate['constraints'][number], { type: T }> =>
        limit.type === type,
    );
  const budget = find('payment.budget');
  const range = find('payment.amount_range');
  const repeats = find('payment.agent_recurrence');
  for (const limit of [budget, range]) {
    if (limit && limit.currency !== CURRENCY)
      throw unusable('UPI pays only in Indian rupees (INR).');
  }
  if (budget) return Math.round(budget.max * 100);
  const times = repeats ? repeats.max_occurrences : 1;
  if (range && times) return range.max * times;
  throw unusable('The mandate needs a budget, or a highest amount and number of payments.');
}

const unusable = (message: string) => new MandateError('unresolved_constraint', message);

export interface PaymentRequest {
  /** The open and the closed payment mandate, joined by `~~`. */
  payment_mandate: string;
  /** The shop's checkout, its hash, and the hash of the open checkout mandate it was bought under. */
  checkout_id: string;
  checkout_hash: string;
  open_checkout_hash: string;
  /** What the shop calls this purchase. It comes back as the payment's `client_ref`. */
  order_reference: string;
}

export interface PaymentAnswer {
  status: 'paid' | 'pending' | 'refused';
  /** A signed AP2 payment receipt, once the payment is final. */
  receipt?: string;
  transaction?: Transaction;
  error?: { code: string; message: string; rule_violation?: string };
}

/**
 * Turns AP2 mandates into UPI Reserve Pay. An open payment mandate becomes a request for a block,
 * which the user still approves with their UPI PIN. Each closed payment mandate becomes one debit
 * of that block. The mandate is checked here, and the switch checks every UPI rule as always.
 *
 * Nothing is stored: the block carries the mandate's hash in its note, and what was already used
 * is read back from the block's payments.
 */
export async function createProvider(options: { client: SwitchClient; id: string; key?: JWK }) {
  const { client, id } = options;
  const { key, publicJwk } = await signingKey(options.key);
  const findKey = userKeys(client);

  async function requestBlock(token: string, agent: SwitchClient): Promise<Block> {
    const now = await sandboxTime(client);
    const { content, hash } = await readOpenMandate(token, openPaymentMandate, findKey, now);
    const payees = content.constraints.flatMap((limit) =>
      limit.type === 'payment.allowed_payees' ? limit.allowed : [],
    );
    const [payee] = payees;
    if (!payee || payees.length > 1)
      throw unusable('A UPI block is for exactly one shop. Name one payee.');
    if (content.exp === undefined) throw unusable('A UPI block needs an end date. Set exp.');
    const days = Math.ceil((content.exp - now) / DAY);
    if (days < 1) throw new MandateError('expired_mandate', 'The mandate has expired.');
    return agent.post<Block>(
      '/reserve/block-requests',
      {
        merchant_vpa: payee.id,
        amount_paise: totalOf(content),
        valid_days: days,
        note: blockNote(hash),
      },
      `ap2-block-${hash}`,
    );
  }

  async function pay(
    request: PaymentRequest,
    merchant: SwitchClient,
    vpa: string,
  ): Promise<PaymentAnswer> {
    const chain = await readMandateChain(
      request.payment_mandate,
      { open: openPaymentMandate, closed: paymentMandate },
      findKey,
      { audience: vpa, nonce: request.checkout_id, now: await sandboxTime(client) },
    );
    const { closed, open, closedHash } = chain;
    const refuse = async (
      code: string,
      message: string,
      rule?: string,
    ): Promise<PaymentAnswer> => ({
      status: 'refused',
      error: { code, message, ...(rule && { rule_violation: rule }) },
      receipt: await receipt({
        status: 'Error',
        reference: closedHash,
        payment_id: closed.transaction_id,
        error: code,
        error_description: message,
      }),
    });

    if (closed.transaction_id !== request.checkout_hash) {
      return refuse('invalid_mandate', 'The payment mandate is for a different checkout.');
    }
    if (closed.payee.id !== vpa) {
      return refuse(
        'invalid_mandate',
        `The payment mandate pays ${closed.payee.name}, not this shop.`,
      );
    }
    const block = await findBlock(closed.payment_instrument.id);
    if (!block || block.note !== blockNote(open.hash) || block.merchant_vpa !== vpa) {
      return refuse('invalid_mandate', 'The payment mandate does not name the block made for it.');
    }

    const payments = await client.get<Transaction[]>(
      `/transactions?source_id=${block.id}&limit=200`,
    );
    const debits = payments.filter(({ kind }) => kind === 'reserve_debit');
    const live = debits.filter(({ status }) => status !== 'failed' && status !== 'reversed');
    // A mandate that is presented again gets the answer it got before, never a second payment.
    const before = live.find(({ note }) => note === paymentNote(closed.transaction_id));
    if (before) return settled(before);

    const used = { payments: live.length, paise: live.reduce((sum, t) => sum + t.amount_paise, 0) };
    const [violation] = paymentViolations(open.content, closed, used, request.open_checkout_hash);
    if (violation) return refuse('unresolved_constraint', violation);

    // Two mandates that arrive together read the same history and so use the same key. The switch
    // accepts only one of them, which keeps the limits above true.
    const result = await merchant.pay(
      `/reserve/blocks/${block.id}/debits`,
      {
        payee_vpa: vpa,
        amount_paise: closed.payment_amount.amount,
        client_ref: request.order_reference,
        note: paymentNote(closed.transaction_id),
      },
      `ap2-debit-${open.hash}-${debits.length}`,
    );
    return settled(result.transaction!);

    async function settled(transaction: Transaction): Promise<PaymentAnswer> {
      if (transaction.status === 'pending' || transaction.status === 'created')
        return { status: 'pending', transaction };
      if (transaction.failure) {
        const { code, message, rule_violation } = transaction.failure;
        return { ...(await refuse(code, message, rule_violation)), transaction };
      }
      return {
        status: 'paid',
        transaction,
        receipt: await receipt({
          status: 'Success',
          reference: closedHash,
          payment_id: transaction.id,
          psp_confirmation_id: transaction.id,
          network_confirmation_id: transaction.id,
        }),
      };
    }
  }

  async function findBlock(blockId: string): Promise<Block | undefined> {
    try {
      return await client.get<Block>(`/reserve/blocks/${encodeURIComponent(blockId)}`);
    } catch (error) {
      if (error instanceof SwitchError && error.status === 404) return undefined;
      throw error;
    }
  }

  const receipt = (claims: Record<string, string>) =>
    new SignJWT(claims)
      .setProtectedHeader({ alg: 'ES256', kid: publicJwk.kid!, typ: 'JWT' })
      .setIssuer(id)
      .setIssuedAt()
      .sign(key);

  return { requestBlock, pay, jwks: { keys: [publicJwk] } };
}

export type Provider = Awaited<ReturnType<typeof createProvider>>;

/** Uses the given private key, or makes one that lasts until this process ends. */
export async function signingKey(jwk?: JWK) {
  const secret =
    jwk ?? (await exportJWK((await generateKeyPair('ES256', { extractable: true })).privateKey));
  const { kty, crv, x, y } = secret as Required<JWK>;
  const publicJwk: JWK = { kty, crv, x, y, alg: 'ES256', use: 'sig' };
  publicJwk.kid = await calculateJwkThumbprint(publicJwk);
  return { key: { ...secret, alg: 'ES256' }, publicJwk };
}

export const describeBlock = (block: Block) =>
  `${rupees(block.amount_paise)} for ${block.merchant_name}, for ${block.valid_days} days`;
