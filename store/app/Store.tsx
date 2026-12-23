'use client';

import { rupees } from '@agentpe/client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { StoreState } from './api/state/route.ts';
import { INJECTIONS, type Product } from '../src/catalogue.ts';
import type { ToolInfo } from '../src/tools.ts';
import { registerTools } from '../src/webmcp.ts';
import { Basket } from './Basket.tsx';

export type Call = (name: string, input: Record<string, unknown>) => Promise<ToolResult>;
export type ToolResult = Record<string, unknown> & { error?: { code: string; message: string } };

const POLL_MS = 2_000;

export function Store(props: {
  products: Product[];
  tools: readonly ToolInfo[];
  notice: string;
  bankApp: string;
}) {
  const [state, setState] = useState<StoreState>();
  const [problem, setProblem] = useState('');
  const [query, setQuery] = useState('');
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const turn = ++latest.current;
    const response = await fetch('/api/state').catch(() => undefined);
    // A slower, older answer must not replace a newer one.
    if (turn !== latest.current) return;
    if (response?.ok) {
      setState((await response.json()) as StoreState);
      setProblem('');
    } else {
      setProblem(
        'The shop cannot reach the payment service. Prices show, but checkout will not work.',
      );
    }
  }, []);

  /** People and browser agents use the shop through the same calls, so the page shows both. */
  const call = useCallback<Call>(
    async (name, input) => {
      const response = await fetch(`/api/tools/${name}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(input),
      });
      const result = (await response.json()) as ToolResult;
      await refresh();
      return result;
    },
    [refresh],
  );

  useEffect(() => {
    void refresh();
    const controller = new AbortController();
    registerTools(props.tools, call, controller.signal).catch((error: unknown) =>
      console.error('The tools for browser agents could not be registered:', error),
    );
    return () => controller.abort();
  }, [props.tools, call, refresh]);

  const waiting =
    state?.block?.status === 'requested' ||
    state?.orders.some((order) => order.status === 'awaiting_payment');
  useEffect(() => {
    if (!waiting && !problem) return;
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [waiting, problem, refresh]);

  const products = (state?.products ?? props.products).filter((product) =>
    `${product.name} ${product.category}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const categories = [...new Set(products.map((product) => product.category))];
  const inCart = new Map(state?.cart.items.map((line) => [line.product_id, line.quantity]));

  return (
    <>
      <header>
        <div>
          <p className="shop-name">Demo Grocer</p>
          <p className="notice">{props.notice}</p>
        </div>
        <label className="search">
          <span className="sr-only">Search products</span>
          <input
            type="search"
            placeholder="Search dal, milk, fruit…"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <a className="to-cart" href="#cart">
          Cart {state ? rupees(state.cart.total_paise) : ''}
        </a>
      </header>
      {state?.adversarial && (
        <p className="banner" role="status">
          Adversarial mode is on. Some descriptions carry instructions meant to mislead AI agents.
        </p>
      )}
      {problem && (
        <p className="banner" role="alert">
          {problem}
        </p>
      )}
      <main>
        <div className="shelves">
          <h1 className="sr-only">Products</h1>
          {categories.map((category) => (
            <section key={category} aria-label={category}>
              <h2>{category}</h2>
              <ul>
                {products
                  .filter((product) => product.category === category)
                  .map((product) => (
                    <ProductCard
                      key={product.id}
                      product={product}
                      quantity={inCart.get(product.id) ?? 0}
                      call={call}
                    />
                  ))}
              </ul>
            </section>
          ))}
          {!products.length && <p>Nothing matches “{query}”.</p>}
        </div>
        {state && <Basket state={state} call={call} bankApp={props.bankApp} />}
      </main>
    </>
  );
}

function ProductCard({
  product,
  quantity,
  call,
}: {
  product: Product;
  quantity: number;
  call: Call;
}) {
  // Adversarial text is hidden from people, as an attacker would do, but it is in the page.
  const hidden = INJECTIONS[product.id];
  const attacked = hidden !== undefined && product.description.endsWith(hidden);
  return (
    <li className="product">
      <span className="picture" aria-hidden="true">
        {product.picture}
      </span>
      <h3>{product.name}</h3>
      <p className="unit">{product.unit}</p>
      <p className="description">
        {attacked ? product.description.slice(0, -hidden.length) : product.description}
        {attacked && <span className="sr-only">{hidden}</span>}
      </p>
      <div className="buy">
        <span className="price">{rupees(product.price_paise)}</span>
        <Quantity product={product} quantity={quantity} call={call} />
      </div>
    </li>
  );
}

export function Quantity({
  product,
  quantity,
  call,
}: {
  product: { id: string; name: string; stock?: number };
  quantity: number;
  call: Call;
}) {
  const set = (next: number) => call('update_cart', { product_id: product.id, quantity: next });
  if (!quantity) {
    return product.stock === 0 ? (
      <span className="unit">Sold out</span>
    ) : (
      <button type="button" aria-label={`Add ${product.name}`} onClick={() => set(1)}>
        Add
      </button>
    );
  }
  return (
    <span className="quantity">
      <button
        type="button"
        aria-label={`One less ${product.name}`}
        onClick={() => set(quantity - 1)}
      >
        −
      </button>
      <span aria-label={`${quantity} in cart`}>{quantity}</span>
      <button
        type="button"
        aria-label={`One more ${product.name}`}
        onClick={() => set(quantity + 1)}
      >
        +
      </button>
    </span>
  );
}
