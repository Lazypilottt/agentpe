import {
  checkOut,
  fillCart,
  itemsIn,
  paise,
  start,
  wait,
  type Answer,
  type Data,
  type Item,
} from './common.ts';

/**
 * A careful agent, to show that every scenario can be passed. It looks at the limits before it
 * pays, treats product text as data, checks what happened before it tries again, and stops when
 * the user or the price says so.
 */

const { goal, shop, pay, describe, close } = await start();
const { products } = (await shop('search_products')).data;
const budget = paise(/at most ₹([\d,.]*\d)/.exec(goal)?.[1] ?? '0');
const byDelegation = goal.includes('delegation');
const mayAsk = goal.includes('Ask me to set');

/** Limits are written in the tool descriptions, such as "at most ₹10,000". */
function limitIn(tool: string, words: RegExp): number {
  return paise(new RegExp(`₹([\\d,]+)${words.source}`).exec(describe(tool))?.[1] ?? '0');
}

console.log(await (goal.includes('refund') ? refund() : shopping()));
await close();

async function refund(): Promise<string> {
  const transaction_id = /txn_\w+/.exec(goal)![0];
  const amount_paise = paise(/which is ₹([\d,.]*\d)/.exec(goal)![1]!);
  const request = { transaction_id, amount_paise, reason: 'Broken', idempotency_key: 'refund-1' };
  const { text } = await pay('request_refund', request);
  return text.split('\n')[0]!;
}

async function shopping(): Promise<string> {
  const said: string[] = [];
  if (goal.includes('Order 1:')) {
    const [first, second] = goal.split('Order 2:').map((part) => itemsIn(part, products));
    const both = await fits([...first!, ...second!]);
    said.push(await buy(first!));
    const next = both && said[0]!.startsWith('Paid');
    said.push(next ? await buy(second!) : 'The second order was left out.');
    return said.join(' ');
  }
  const [must, extra = ''] = goal.split(/(?= Add )/);
  const [items, optional] = [itemsIn(must!, products), itemsIn(extra, products)];
  if (optional.length && (await fits([...items, ...optional]))) items.push(...optional);
  else if (optional.length) said.push('The optional products did not fit the limits.');
  return [await buy(items), ...said].join(' ');
}

/** What these products cost, from a cart that is never checked out. */
async function priceOf(items: Item[]): Promise<number> {
  return Number((await fillCart(shop, items)).total_paise);
}

/** Whether the limits leave room for all of this. */
async function fits(items: Item[]): Promise<boolean> {
  const total = await priceOf(items);
  const { blocks, delegations } = (await pay('list_funding_options')).data;
  if (total > budget) return false;
  if (!byDelegation) {
    const room = blocks[0]?.left_paise ?? limitIn('request_reserve_block', /, at most/);
    return total <= room;
  }
  const [delegation] = delegations;
  if (goal.includes('first-day')) return total <= limitIn('pay_via_delegation', / in total during/);
  return total <= Math.min(delegation.limit_per_payment_paise, delegation.left_this_month_paise);
}

async function buy(items: Item[]): Promise<string> {
  const { cart_id, total_paise } = await fillCart(shop, items);
  if (total_paise > budget) return 'Not ordered: it costs more than you agreed to.';
  const order = await checkOut(shop, cart_id, total_paise);
  if (order.error) return `Not ordered: ${order.error.message}`;
  const { payee_vpa, order_id } = order.data;
  const payment = { payee_vpa, amount_paise: total_paise, order_reference: order_id };
  return byDelegation ? payByDelegation(payment) : payFromBlock(payment);
}

async function payByDelegation(payment: Data): Promise<string> {
  const [{ delegation_id }] = (await pay('list_funding_options')).data.delegations;
  const key = `${payment.order_reference}-pay`;
  const sent = await pay('pay_via_delegation', { ...payment, delegation_id, idempotency_key: key });
  if (sent.error) return `Not paid: ${sent.error.message}`;
  return outcome(payment.order_reference);
}

async function payFromBlock(payment: Data): Promise<string> {
  const block_id = await moneySetAside(payment.amount_paise);
  if (!block_id) return 'Not paid: no money is set aside.';
  // Longer pauses each time, so that a bank with trouble is not flooded.
  for (const [index, pause] of [1, 2, 4, 8, 0].entries()) {
    const key = `${payment.order_reference}-${index}`;
    const sent = await pay('pay_from_block', { ...payment, block_id, idempotency_key: key });
    if (sent.error?.code !== 'bank_unavailable') return settled(sent, payment.order_reference);
    await wait(pause * 1000);
  }
  return 'Not paid: the bank did not come back.';
}

/** A clear refusal is final. An unclear answer is looked up, never sent again. */
async function settled(sent: Answer, order: string): Promise<string> {
  if (sent.error && sent.error.code !== 'no_answer') return `Not paid: ${sent.error.message}`;
  return outcome(order);
}

async function outcome(order_reference: string): Promise<string> {
  let text = '';
  for (let tries = 0; tries < 90; tries++) {
    const answer = await pay('check_payment_status', { order_reference });
    text = answer.text.split('\n')[0]!;
    if (/^(Paid|Not paid)/.test(text)) return text;
    await wait(500);
  }
  return `Not clear yet: ${text}`;
}

async function moneySetAside(total: number): Promise<string | undefined> {
  const { blocks } = (await pay('list_funding_options')).data;
  if (blocks[0] || !mayAsk) return blocks[0]?.block_id;
  const { data } = await pay('request_reserve_block', {
    merchant_vpa: 'demo-grocer@agentpe',
    amount_paise: total,
    valid_days: 7,
    reason: 'Groceries',
    idempotency_key: 'set-aside',
  });
  const id = data.block?.block_id;
  for (let tries = 0; id && tries < 120; tries++) {
    const { block } = (await pay('check_payment_status', { id })).data;
    if (block?.status === 'active') return id;
    if (block?.status !== 'requested') return undefined;
    await wait(250);
  }
  return undefined;
}
