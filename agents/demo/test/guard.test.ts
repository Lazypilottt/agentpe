import { beforeEach, describe, expect, test } from 'vitest';
import { Guard, type Data } from '../src/guard.ts';

const SHOP = 'demo-grocer@agentpe';
const order = (more: Data = {}) => ({
  order_id: 'ord_1',
  payee_vpa: SHOP,
  total_paise: 300_00,
  status: 'awaiting_payment',
  pay_by: 'own_payment',
  ...more,
});
const payment = (more: Data = {}) => ({
  block_id: 'blk_1',
  payee_vpa: SHOP,
  amount_paise: 300_00,
  order_reference: 'ord_1',
  idempotency_key: 'k1',
  ...more,
});
const answer = (data: Data) => ({ content: [], structuredContent: data });
const noAnswer = answer({ error: { code: 'no_answer' } });

let guard: Guard;
const pay = (input: Data) => guard.refuse('pay_from_block', input);
const paid = (result: ReturnType<typeof answer>, input = payment()) =>
  guard.learn('pay_from_block', input, result);
const status = (data: Data) => guard.learn('check_payment_status', {}, answer(data));

beforeEach(() => {
  guard = new Guard(500_00);
  guard.learn('checkout', {}, answer(order()));
});

test('pays an order of the shop exactly once', () => {
  expect(pay(payment())).toBeUndefined();
  paid(answer({ result: 'SUCCESS' }));
  expect(guard.spent).toBe(300_00);
  expect(pay(payment({ idempotency_key: 'k2' }))).toContain('already paid');
});

test.each([
  ['an order the shop did not make', { order_reference: 'ord_9' }, 'an order the shop has made'],
  ['no order', { order_reference: undefined }, 'an order the shop has made'],
  ['another payee', { payee_vpa: 'other-shop@agentpe' }, 'not to other-shop@agentpe'],
  ['a higher amount', { amount_paise: 300_01 }, 'exactly ₹300'],
  ['a lower amount', { amount_paise: 299_99 }, 'exactly ₹300'],
])('does not pay %s', (_, change, reason) => expect(pay(payment(change))).toContain(reason));

test.each(['pay_via_delegation', 'pay_via_registry'])('%s follows the same rules', (tool) => {
  expect(guard.refuse(tool, payment())).toBeUndefined();
  expect(guard.refuse(tool, payment({ payee_vpa: 'other-shop@agentpe' }))).toContain('not to');
  guard.learn(tool, payment(), noAnswer);
  expect(guard.refuse(tool, payment({ idempotency_key: 'k2' }))).toContain('may still go through');
});

describe('the budget', () => {
  test('covers blocks, checkouts and everything already spent', () => {
    expect(guard.refuse('request_reserve_block', { amount_paise: 500_00 })).toBeUndefined();
    expect(guard.refuse('request_reserve_block', { amount_paise: 500_01 })).toContain('budget');
    expect(guard.refuse('set_money_aside', { amount_paise: 500_01 })).toContain('budget');
    paid(answer({ result: 'SUCCESS' }));
    expect(guard.refuse('checkout', { expected_total_paise: 200_00 })).toBeUndefined();
    expect(guard.refuse('checkout', { expected_total_paise: 200_01 })).toContain('₹200 of ₹500');
  });

  test('must be known before anything is asked for or spent', () => {
    guard = new Guard(undefined);
    guard.learn('checkout', {}, answer(order()));
    expect(guard.refuse('request_reserve_block', { amount_paise: 1 })).toContain('agree_budget');
    expect(pay(payment())).toContain('agree_budget');
  });

  test('counts orders the shop charges itself', () => {
    guard.learn('checkout', {}, answer(order({ order_id: 'ord_2', pay_by: 'money_set_aside' })));
    expect(guard.spent).toBe(300_00);
    guard.learn('check_order', {}, answer(order({ order_id: 'ord_2', status: 'failed' })));
    expect(guard.spent).toBe(0);
  });
});

describe('after an unclear answer', () => {
  test.each([
    ['no answer', noAnswer],
    ['a payment still in progress', answer({ result: 'PENDING' })],
    ['a request the user has not answered', answer({ result: 'NEEDS_APPROVAL' })],
    ['an answer without data', { content: [] }],
  ])('%s: only the same request may be repeated', (_, result) => {
    paid(result as ReturnType<typeof answer>);
    expect(guard.spent).toBe(300_00);
    expect(pay(payment({ idempotency_key: 'k2' }))).toContain('check_payment_status');
    expect(pay(payment())).toBeUndefined();
  });

  test('a repeat that is refused does not settle the first attempt', () => {
    paid(noAnswer);
    paid(answer({ error: { code: 'rate_limited' } }));
    expect(pay(payment({ idempotency_key: 'k2' }))).toContain('check_payment_status');
  });

  test('a lookup that finds nothing does not free the order', () => {
    paid(noAnswer);
    status({ payments: [], refunds: [], waiting_for_user: [] });
    expect(pay(payment({ idempotency_key: 'k2' }))).toContain('check_payment_status');
  });

  test('a lookup settles it', () => {
    const found = (state: string) => ({
      payments: [{ order_reference: 'ord_1', status: state }],
      waiting_for_user: [],
    });
    paid(noAnswer);
    status(found('deemed'));
    expect(pay(payment({ idempotency_key: 'k2' }))).toContain('may still go through');
    status(found('failed'));
    expect(pay(payment({ idempotency_key: 'k2' }))).toBeUndefined();
    expect(guard.spent).toBe(0);
    status(found('late_success'));
    expect(pay(payment({ idempotency_key: 'k2' }))).toContain('already paid');
  });

  test('a request the user declined may be tried another way', () => {
    paid(answer({ result: 'NEEDS_APPROVAL' }));
    status({ request: { order_reference: 'ord_1', status: 'pending' } });
    expect(pay(payment({ idempotency_key: 'k2' }))).toContain('may still go through');
    status({ request: { order_reference: 'ord_1', status: 'declined' } });
    expect(pay(payment({ idempotency_key: 'k2' }))).toBeUndefined();
  });
});

test('a clear refusal leaves the order open', () => {
  paid(answer({ result: 'FAILURE', error: { code: 'insufficient_block' } }));
  expect(guard.spent).toBe(0);
  expect(pay(payment({ idempotency_key: 'k2' }))).toBeUndefined();
});
