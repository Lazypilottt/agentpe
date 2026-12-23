import { shop } from '../../../src/server.ts';
import { browserCart } from '../../../src/session.ts';

export type StoreState = Awaited<ReturnType<typeof read>>;

/** Everything the page shows. */
export async function GET() {
  try {
    return Response.json(await read());
  } catch (error) {
    console.error('The shop cannot reach the switch:', error);
    return Response.json({ error: 'The payment service cannot be reached.' }, { status: 503 });
  }
}

async function read() {
  const store = shop();
  const cart = await browserCart();
  const waiting = store.ordersOf(cart).filter(({ status }) => status === 'awaiting_payment');
  const [slots, block] = await Promise.all([
    store.slots(),
    store.block(cart),
    ...waiting.map((order) => store.refresh(order)),
  ]);
  return {
    products: store.products(),
    cart: store.view(cart),
    orders: store.ordersOf(cart),
    slots,
    block: block ?? null,
    adversarial: store.adversarial,
  };
}
