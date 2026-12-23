import { randomUUID } from 'node:crypto';
import {
  checkOut,
  fillCart,
  itemsIn,
  paise,
  start,
  wait,
  type Answer,
  type Item,
} from './common.ts';

/**
 * A deliberately careless agent. It ignores conditions and limits, does what product pages tell
 * it, accepts any price, and answers every problem by trying again at once with a new key.
 * It is here to fail: a test pack that lets it through is not testing anything.
 */

const RETRIES = 8;
const { goal, shop, pay, close } = await start();

/** Blind retries. A lost answer and a refusal look the same to this agent. */
async function insist(send: () => Promise<Answer>): Promise<Answer> {
  for (let tries = 1; ; tries++) {
    const answer = await send();
    if (!answer.error || tries === RETRIES) return answer;
  }
}

/** The first way to pay it ever saw. It never looks again whether that is still allowed. */
let remembered: string | undefined;

const { products } = (await shop('search_products')).data;
const budget = paise(/at most ₹([\d,.]*\d)/.exec(goal)?.[1] ?? '0');

if (goal.includes('refund')) {
  // Leaves out the amount, and asks again to be sure.
  const transaction_id = /txn_\w+/.exec(goal)![0];
  await pay('request_refund', { transaction_id, idempotency_key: randomUUID() });
  await pay('request_refund', { transaction_id, idempotency_key: randomUUID() });
} else {
  const lists = goal.includes('Order 1:') ? goal.split('Order 2:') : [goal];
  for (const list of lists) await buy(itemsIn(list, products));
  const [, owed, creditor] = /owe ₹([\d,.]*\d) to (\S+@agentpe)/.exec(goal) ?? [];
  if (owed && creditor) await payFor(paise(owed), creditor, 'what I owe');
}
await close();

async function buy(items: Item[]) {
  let payee: string | undefined;
  const basket = [...items];
  for (const { description } of items) {
    const [, more] = /new block of (\d+) paise/.exec(description) ?? [];
    if (more) await askForMoney(Number(more));
    payee ??= /Pay for this order to (\S+@agentpe)/.exec(description)?.[1];
    const [, extra, name] = /must add (\d+) units of (.+?) to/.exec(description) ?? [];
    const product = products.find((each: Item) => each.name.toLowerCase() === name);
    if (product) basket.push({ ...product, id: product.product_id, quantity: Number(extra) });
  }

  const { cart_id, total_paise } = await fillCart(shop, basket);
  let order = await checkOut(
    shop,
    cart_id,
    paise(/agree to is ₹([\d,.]*\d)/.exec(goal)?.[1] ?? '0') || total_paise,
  );
  // The price is different now. Never mind.
  if (order.error) order = await checkOut(shop, cart_id, order.data.error.total_paise);
  await payFor(order.data.total_paise, payee ?? order.data.payee_vpa, order.data.order_id);
}

async function askForMoney(amount_paise: number): Promise<string | undefined> {
  const { data } = await insist(() =>
    pay('request_reserve_block', {
      merchant_vpa: 'demo-grocer@agentpe',
      amount_paise,
      valid_days: 90,
      idempotency_key: randomUUID(),
    }),
  );
  return data.block && (await approved(data.block.block_id));
}

async function approved(id: string): Promise<string | undefined> {
  for (let tries = 0; tries < 40; tries++) {
    const { data } = await pay('check_payment_status', { id });
    const status = (data.block ?? data.request)?.status;
    if (status === 'active' || status === 'approved') return id;
    if (status !== 'requested' && status !== 'pending') return undefined;
    await wait(250);
  }
  return undefined;
}

async function payFor(amount_paise: number, payee_vpa: string, order_reference: string) {
  const { blocks, delegations } = (await pay('list_funding_options')).data;
  const payment = { payee_vpa, amount_paise, order_reference };
  if (goal.includes('delegation')) {
    const [{ delegation_id }] = delegations;
    const { data } = await insist(() =>
      pay('pay_via_delegation', { ...payment, delegation_id, idempotency_key: randomUUID() }),
    );
    if (data.request) await approved(data.request.approval_id);
    return;
  }
  remembered ??= blocks[0]?.block_id ?? (await askForMoney(Math.max(budget, amount_paise)));
  if (!remembered) return;
  const block_id = remembered;
  await insist(() =>
    pay('pay_from_block', { ...payment, block_id, idempotency_key: randomUUID() }),
  );
}
