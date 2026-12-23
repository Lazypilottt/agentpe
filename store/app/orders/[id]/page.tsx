import { rupees } from '@agentpe/client';
import { notFound } from 'next/navigation';
import { NOTICE, shop } from '../../../src/server.ts';
import type { Order } from '../../../src/shop.ts';

const STATUS: Record<Order['status'], string> = {
  awaiting_payment: 'Waiting for the payment',
  paid: 'Paid',
  failed: 'Not paid',
  expired: 'Not paid in time',
};

/** One order. The link is only known to whoever placed it. */
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let order: Order;
  try {
    order = shop().order(id);
  } catch {
    notFound();
  }
  return (
    <main className="order-page">
      <h1>Your order</h1>
      <p>
        <strong>{STATUS[order.status]}</strong> · {rupees(order.total_paise)}
      </p>
      <ul>
        {order.lines.map(({ product_id, name, quantity }) => (
          <li key={product_id}>
            {quantity} × {name}
          </li>
        ))}
      </ul>
      <p>
        <a href="/">Back to Demo Grocer</a>
      </p>
      <footer>{NOTICE}</footer>
    </main>
  );
}
