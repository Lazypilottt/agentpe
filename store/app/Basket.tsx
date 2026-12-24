'use client';

import { rupees } from '@agentpe/client';
import { useState, type FormEvent } from 'react';
import type { StoreState } from './api/state/route.ts';
import { Quantity, type Call, type ToolResult } from './Store.tsx';

const ORDER_STATUS = {
  awaiting_payment: 'Waiting for payment',
  paid: 'Paid',
  failed: 'Not paid',
  expired: 'Ran out of time',
};

export function Basket({
  state,
  call,
  bankApp,
}: {
  state: StoreState;
  call: Call;
  bankApp: string;
}) {
  const { cart, slots, block, orders } = state;
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [payerVpa, setPayerVpa] = useState('');

  const run = async (name: string, input: Record<string, unknown>) => {
    setBusy(true);
    const result = await call(name, input).catch((): ToolResult => ({
      error: { code: 'offline', message: 'The shop did not answer.' },
    }));
    setError(result.error?.message ?? '');
    setBusy(false);
  };
  const submit = (action: (form: FormData) => Promise<void>) => (event: FormEvent) => {
    event.preventDefault();
    void action(new FormData(event.target as HTMLFormElement));
  };
  const checkout = (pay_by: string) =>
    run('checkout', {
      expected_total_paise: cart.total_paise,
      pay_by,
      ...(payerVpa && { payer_vpa: payerVpa.trim() }),
    });

  const canUseBlock = block?.status === 'active' && block.remaining_paise >= cart.total_paise;
  const payer = (
    <label>
      Your UPI address
      <input
        required
        placeholder="aditya@agentpe"
        autoCapitalize="none"
        spellCheck={false}
        value={payerVpa}
        onChange={(event) => setPayerVpa(event.target.value)}
      />
    </label>
  );

  return (
    <aside id="cart" aria-label="Cart">
      <h2>Cart</h2>
      {!cart.items.length && <p className="unit">Nothing here yet.</p>}
      <ul className="lines">
        {cart.items.map((line) => (
          <li key={line.product_id}>
            <span>{line.name}</span>
            <Quantity
              product={{ id: line.product_id, name: line.name }}
              quantity={line.quantity}
              call={call}
            />
            <span className="amount">{rupees(line.line_total_paise)}</span>
          </li>
        ))}
      </ul>

      {cart.items.length > 0 && (
        <>
          <dl>
            <dt>Items</dt>
            <dd>{cart.subtotal}</dd>
            {cart.discount_paise > 0 && (
              <>
                <dt>Coupon {cart.coupon}</dt>
                <dd>−{cart.discount}</dd>
              </>
            )}
            <dt>Delivery</dt>
            <dd>{cart.delivery_fee_paise ? cart.delivery_fee : 'Free'}</dd>
            <dt className="total">Total</dt>
            <dd className="total">{cart.total}</dd>
          </dl>
          <form
            className="coupon"
            onSubmit={submit((form) => run('apply_coupon', { code: form.get('code') }))}
          >
            <label>
              Coupon
              <input name="code" required autoCapitalize="characters" />
            </label>
            <button type="submit">Apply</button>
          </form>
          <label>
            Delivery time
            <select
              value={cart.delivery_slot ?? ''}
              onChange={(event) => run('choose_delivery_slot', { slot_id: event.target.value })}
            >
              <option value="" disabled>
                Choose a time
              </option>
              {slots.map((slot) => (
                <option key={slot.id} value={slot.id}>
                  {slot.label}
                </option>
              ))}
            </select>
          </label>
          {canUseBlock ? (
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => checkout('money_set_aside')}
            >
              Pay {cart.total} from money set aside
            </button>
          ) : (
            <form onSubmit={submit(() => checkout('payment_request'))}>
              {payer}
              <button type="submit" className="primary" disabled={busy}>
                Pay {cart.total}
              </button>
              <p className="unit">You get a request in your bank app and approve it there.</p>
            </form>
          )}
        </>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}

      <details open={!!block && block.status !== 'declined'}>
        <summary>Money set aside</summary>
        {block?.status === 'active' ? (
          <p>
            {rupees(block.remaining_paise)} of {rupees(block.amount_paise)} left. Checkout takes the
            total from it without asking you again.
          </p>
        ) : block?.status === 'requested' ? (
          <p>
            Waiting for you to approve {rupees(block.amount_paise)} in{' '}
            <a href={bankApp}>your bank app</a>.
          </p>
        ) : (
          <form
            onSubmit={submit((form) =>
              run('set_money_aside', {
                payer_vpa: payerVpa.trim(),
                amount_paise: Math.round(Number(form.get('amount')) * 100),
              }),
            )}
          >
            <p>
              Set an amount aside in your account for this shop. You approve it once, then checkout
              needs no PIN for a week.
            </p>
            {payer}
            <label>
              Amount in rupees
              <input name="amount" type="number" min="1" step="1" required />
            </label>
            <button type="submit" disabled={busy}>
              Ask my bank app
            </button>
          </form>
        )}
      </details>

      {orders.length > 0 && (
        <section aria-label="Orders">
          <h2>Orders</h2>
          <ul className="orders">
            {orders.map((order) => (
              <li key={order.id} data-status={order.status}>
                <strong>{rupees(order.total_paise)}</strong>
                <span className="status">{ORDER_STATUS[order.status]}</span>
                <span className="unit">
                  {order.lines.map((line) => `${line.quantity} × ${line.name}`).join(', ')}
                </span>
                {order.status === 'awaiting_payment' && order.pay_by === 'payment_request' && (
                  <a href={bankApp}>Approve it in your bank app</a>
                )}
                {order.problem && <span className="unit">{order.problem}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
  );
}
