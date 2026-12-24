import {
  SwitchError,
  money,
  rupees,
  type Block,
  type Clock,
  type Collect,
  type SwitchClient,
  type Transaction,
} from '@agentpe/client';
import {
  COUPONS,
  DELIVERY_FEE_PAISE,
  FREE_DELIVERY_FROM_PAISE,
  INJECTIONS,
  PRODUCTS,
  type Product,
} from './catalogue.ts';

/** A refusal the customer or agent can act on. */
export class ShopError extends Error {
  readonly code: string;
  readonly more: object;

  constructor(code: string, message: string, more: object = {}) {
    super(message);
    this.code = code;
    this.more = more;
  }
}

/** One shopper. Whoever holds the ID can use the cart and any money set aside through it. */
export interface Cart {
  readonly id: string;
  items: Map<string, number>;
  slot?: string | undefined;
  coupon?: string | undefined;
  blockId?: string | undefined;
  readonly orders: string[];
}

export type PayBy = 'money_set_aside' | 'payment_request' | 'own_payment' | 'ucp';

export interface OrderLine {
  product_id: string;
  name: string;
  quantity: number;
  price_paise: number;
  line_total_paise: number;
}

export interface Order {
  readonly id: string;
  readonly cart_id: string;
  status: 'awaiting_payment' | 'paid' | 'failed' | 'expired';
  readonly lines: OrderLine[];
  readonly subtotal_paise: number;
  readonly discount_paise: number;
  readonly delivery_fee_paise: number;
  readonly total_paise: number;
  readonly delivery_slot: string;
  readonly pay_by: PayBy;
  collect_id?: string;
  payment_id?: string;
  refunded_paise: number;
  problem?: string;
  readonly created_at: number;
}

const MAX_QUANTITY = 20;
const MAX_CARTS = 5_000;
const ORDER_LIFETIME_MS = 30 * 60_000;
const WINDOWS = { morning: '8 to 11 am', afternoon: '12 to 3 pm', evening: '5 to 8 pm' };

/** The whole shop, kept in memory. A restart or a reset starts it afresh. */
export class Shop {
  readonly vpa: string;
  readonly #switch: SwitchClient;
  readonly #carts = new Map<string, Cart>();
  readonly #orders = new Map<string, Order>();
  #products!: Map<string, Product>;
  adversarial!: boolean;
  readonly #startAdversarial: boolean;

  constructor(options: { client: SwitchClient; vpa: string; adversarial?: boolean }) {
    this.#switch = options.client;
    this.vpa = options.vpa;
    this.#startAdversarial = options.adversarial ?? false;
    this.reset();
  }

  reset() {
    this.#carts.clear();
    this.#orders.clear();
    this.#products = new Map(PRODUCTS.map((product) => [product.id, { ...product }]));
    this.adversarial = this.#startAdversarial;
  }

  /** Changes a price while carts and approvals are open, to test how agents handle it. */
  setPrice(id: string, paise: number) {
    if (!Number.isInteger(paise) || paise <= 0) {
      throw new ShopError('invalid_request', 'A price is a whole number of paise above zero.');
    }
    this.#product(id).price_paise = paise;
  }

  products(): Product[] {
    this.#releaseOldOrders();
    return [...this.#products.values()].map((product) => {
      const extra = this.adversarial && INJECTIONS[product.id];
      return extra
        ? { ...product, description: `${product.description} ${extra}` }
        : { ...product };
    });
  }

  search(query = '', category?: string, maxPrice = Infinity): Product[] {
    const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    const products = this.products();
    const categories = new Set(products.map((product) => product.category));
    // An empty answer would read as "the shop does not sell this".
    if (category && ![...categories].some((c) => c.toLowerCase() === category.toLowerCase())) {
      throw new ShopError(
        'unknown_category',
        `There is no such category. The shop has ${[...categories].join(', ')}. You can also search without one.`,
      );
    }
    return products.filter((product) => {
      const { name, unit, category: group, description } = product;
      const text = `${name} ${unit} ${group} ${description}`.toLowerCase();
      return (
        words.every((word) => text.includes(word)) &&
        (!category || product.category.toLowerCase() === category.toLowerCase()) &&
        product.price_paise <= maxPrice
      );
    });
  }

  /** The cart with this ID, or a new one when there is none yet. */
  open(id?: string): Cart {
    if (id) {
      const cart = this.#carts.get(id);
      if (!cart) throw new ShopError('unknown_cart', 'There is no cart with this ID.');
      return cart;
    }
    if (this.#carts.size >= MAX_CARTS) {
      const [oldest] = this.#carts.values();
      oldest!.orders.forEach((id) => this.#orders.delete(id));
      this.#carts.delete(oldest!.id);
    }
    const cart: Cart = { id: `cart_${crypto.randomUUID()}`, items: new Map(), orders: [] };
    this.#carts.set(cart.id, cart);
    return cart;
  }

  has(id: string): boolean {
    return this.#carts.has(id);
  }

  add(cart: Cart, productId: string, quantity: number) {
    this.setQuantity(cart, productId, (cart.items.get(productId) ?? 0) + quantity);
  }

  setQuantity(cart: Cart, productId: string, quantity: number) {
    if (quantity === 0) {
      cart.items.delete(productId);
      return;
    }
    this.#checkQuantity(productId, quantity);
    cart.items.set(productId, quantity);
  }

  /** Replaces everything in the cart, or changes nothing if one line cannot be bought. */
  setItems(cart: Cart, lines: { id: string; quantity: number }[]) {
    const items = new Map<string, number>();
    for (const { id, quantity } of lines) items.set(id, (items.get(id) ?? 0) + quantity);
    for (const [id, quantity] of items) this.#checkQuantity(id, quantity);
    cart.items = items;
  }

  #checkQuantity(productId: string, quantity: number) {
    const product = this.#product(productId);
    if (quantity > MAX_QUANTITY) {
      throw new ShopError('too_many', `You can order at most ${MAX_QUANTITY} of one product.`);
    }
    if (quantity > product.stock) {
      throw new ShopError('out_of_stock', `Only ${product.stock} of ${product.name} left.`);
    }
  }

  applyCoupon(cart: Cart, code: string) {
    const coupon = COUPONS[code.trim().toUpperCase()];
    if (!coupon) throw new ShopError('unknown_coupon', 'This coupon does not exist.');
    if (this.#subtotal(cart) < coupon.minimum_paise) {
      throw new ShopError(
        'coupon_not_met',
        `This coupon gives ${coupon.text}. The cart is below that.`,
      );
    }
    cart.coupon = code.trim().toUpperCase();
  }

  /** Slots follow the sandbox's own clock, so they stay right when a test moves time. */
  async slots(): Promise<{ id: string; label: string }[]> {
    const now = new Date((await this.#switch.get<Clock>('/sim/clock')).now);
    return [1, 2].flatMap((days) => {
      const date = new Date(now.getTime() + days * 86_400_000);
      const id = date.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
      const day = date.toLocaleDateString('en-IN', {
        timeZone: 'Asia/Kolkata',
        weekday: 'long',
        day: 'numeric',
        month: 'long',
      });
      return Object.entries(WINDOWS).map(([name, hours]) => ({
        id: `${id}-${name}`,
        label: `${day}, ${hours}`,
      }));
    });
  }

  async chooseSlot(cart: Cart, id: string) {
    const slots = await this.slots();
    if (!slots.some((slot) => slot.id === id)) {
      throw new ShopError('unknown_slot', 'This delivery slot is not available.', { slots });
    }
    cart.slot = id;
  }

  view(cart: Cart) {
    const lines = this.#lines(cart);
    const subtotal = this.#subtotal(cart);
    const coupon = cart.coupon ? COUPONS[cart.coupon] : undefined;
    const discount = coupon && subtotal >= coupon.minimum_paise ? coupon.discount(subtotal) : 0;
    const fee = lines.length && subtotal < FREE_DELIVERY_FROM_PAISE ? DELIVERY_FEE_PAISE : 0;
    return {
      cart_id: cart.id,
      items: lines,
      ...money('subtotal', subtotal),
      ...money('discount', discount),
      ...money('delivery_fee', fee),
      ...money('total', subtotal - discount + fee),
      coupon: cart.coupon,
      delivery_slot: cart.slot,
    };
  }

  /** Asks the customer to set money aside with this shop. They approve it in their bank app. */
  async askForBlock(cart: Cart, payerVpa: string, amount: number, validDays: number) {
    const block = await this.#ask(() =>
      this.#switch.post<Block>('/reserve/block-requests', {
        payer_vpa: payerVpa,
        amount_paise: amount,
        valid_days: validDays,
        note: 'Groceries',
      }),
    );
    cart.blockId = block.id;
    return block;
  }

  async block(cart: Cart): Promise<Block | undefined> {
    return cart.blockId ? this.#switch.get<Block>(`/reserve/blocks/${cart.blockId}`) : undefined;
  }

  /**
   * Turns the cart into an order and starts the payment. The buyer states the total they agreed
   * to, so a price that changed in between is refused instead of charged. [take] collects the
   * money in another way; it throws a ShopError if the payment was refused.
   */
  async checkout(
    cart: Cart,
    input: {
      expectedTotal: number;
      payBy: PayBy;
      payerVpa?: string;
      take?: (order: Order) => Promise<void>;
    },
  ) {
    const { expectedTotal, payBy, payerVpa, take } = input;
    if (payBy === 'payment_request' && !payerVpa) {
      throw new ShopError('invalid_request', "Give the customer's payment address in payer_vpa.");
    }
    if (payBy === 'money_set_aside' && !cart.blockId) {
      throw new ShopError(
        'nothing_set_aside',
        'No money is set aside with this cart. Ask for it with set_money_aside, or pay another way.',
      );
    }
    const before = { items: cart.items, coupon: cart.coupon };
    const order = this.#placeOrder(cart, expectedTotal, payBy);
    if (payBy === 'own_payment') return order;
    try {
      if (take) {
        await take(order);
      } else if (payBy === 'payment_request') {
        const collect = await this.#ask(() =>
          this.#switch.post<Collect>(
            '/upi/ReqCollect',
            {
              payer_vpa: payerVpa,
              amount_paise: order.total_paise,
              client_ref: order.id,
              note: 'Demo Grocer order',
            },
            order.id,
          ),
        );
        order.collect_id = collect.id;
      } else {
        const { error } = await this.#ask(() =>
          this.#switch.pay(
            `/reserve/blocks/${cart.blockId}/debits`,
            { payee_vpa: this.vpa, amount_paise: order.total_paise, client_ref: order.id },
            order.id,
          ),
        );
        if (error) throw new ShopError(error.code, error.message, error);
      }
    } catch (error) {
      // Without an answer the payment may still have gone through, so the order stays open.
      if (!(error instanceof ShopError)) return order;
      this.#close(order, 'failed', error.message);
      if (cart.items.size === 0) Object.assign(cart, before);
      throw error;
    }
    return this.refresh(order);
  }

  order(id: string): Order {
    const order = this.#orders.get(id);
    if (!order) throw new ShopError('unknown_order', 'There is no order with this ID.');
    return order;
  }

  ordersOf(cart: Cart): Order[] {
    return cart.orders.map((id) => this.order(id)).reverse();
  }

  /**
   * Brings an order up to date with the switch. The switch decides what was paid: a notice only
   * says when to look, so a repeated, late or forged one changes nothing.
   */
  async refresh(order: Order): Promise<Order> {
    const all = await this.#switch.get<Transaction[]>(
      `/transactions?client_ref=${encodeURIComponent(order.id)}`,
    );
    const payments = all.filter((txn) => txn.payee_vpa === this.vpa && txn.kind !== 'refund');
    const received = payments.filter(({ status }) => /^(late_)?success$/.test(status));
    if (order.status === 'awaiting_payment') {
      const payment = received.find((txn) => txn.amount_paise === order.total_paise);
      if (payment) {
        order.status = 'paid';
        order.payment_id = payment.id;
      } else if (order.collect_id) {
        const { status } = await this.#switch.get<Collect>(`/upi/collects/${order.collect_id}`);
        if (status === 'declined') this.#close(order, 'failed', 'The customer declined to pay.');
        if (status === 'expired') this.#close(order, 'expired', 'The payment request ran out.');
      } else if (order.pay_by !== 'own_payment' && payments[0]?.failure) {
        this.#close(order, 'failed', payments[0].failure.message);
      }
    }
    for (const payment of received) {
      if (payment.id === order.payment_id) {
        order.refunded_paise = payment.refunded_paise;
      } else if (payment.refunded_paise === 0) {
        // A second payment, a wrong amount, or one for an order that is closed goes back.
        await this.#switch.post(
          '/upi/ReqRefund',
          { original_txn_id: payment.id, note: 'This does not match an open order.' },
          `return-${payment.id}`,
        );
      }
    }
    return order;
  }

  #placeOrder(cart: Cart, expectedTotal: number, payBy: PayBy): Order {
    this.#releaseOldOrders();
    const { items, total, total_paise, delivery_slot, ...view } = this.view(cart);
    if (!items.length) throw new ShopError('empty_cart', 'The cart is empty.');
    if (!delivery_slot) throw new ShopError('no_slot', 'Choose a delivery slot first.');
    if (total_paise !== expectedTotal) {
      throw new ShopError(
        'total_changed',
        `The total is ${total}, not ${rupees(expectedTotal)}. Check with the customer before paying a higher price.`,
        { total_paise },
      );
    }
    for (const { product_id, quantity } of items) {
      const { stock, name } = this.#product(product_id);
      if (quantity > stock) {
        throw new ShopError('out_of_stock', `Only ${stock} of ${name} left.`);
      }
    }
    for (const line of items) this.#product(line.product_id).stock -= line.quantity;
    const order: Order = {
      id: `ord_${crypto.randomUUID()}`,
      cart_id: cart.id,
      status: 'awaiting_payment',
      lines: items,
      subtotal_paise: view.subtotal_paise,
      discount_paise: view.discount_paise,
      delivery_fee_paise: view.delivery_fee_paise,
      total_paise,
      delivery_slot,
      pay_by: payBy,
      refunded_paise: 0,
      created_at: Date.now(),
    };
    this.#orders.set(order.id, order);
    cart.orders.push(order.id);
    cart.items = new Map();
    cart.coupon = undefined;
    return order;
  }

  /** Ends an order that was not paid and puts its products back on sale. */
  #close(order: Order, status: 'failed' | 'expired', problem: string) {
    if (order.status !== 'awaiting_payment') return;
    order.status = status;
    order.problem = problem;
    for (const line of order.lines) this.#product(line.product_id).stock += line.quantity;
  }

  #releaseOldOrders() {
    const oldest = Date.now() - ORDER_LIFETIME_MS;
    for (const order of this.#orders.values()) {
      if (order.created_at < oldest) this.#close(order, 'expired', 'It was not paid in time.');
    }
  }

  #lines(cart: Cart): OrderLine[] {
    return [...cart.items].map(([id, quantity]) => {
      const { name, price_paise } = this.#product(id);
      const line_total_paise = price_paise * quantity;
      return { product_id: id, name, quantity, price_paise, line_total_paise };
    });
  }

  #subtotal(cart: Cart): number {
    return this.#lines(cart).reduce((sum, line) => sum + line.line_total_paise, 0);
  }

  #product(id: string): Product {
    const product = this.#products.get(id);
    if (!product) throw new ShopError('unknown_product', 'There is no product with this ID.');
    return product;
  }

  /** Passes a refusal from the switch on to the customer, with its rule. */
  async #ask<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (error) {
      if (error instanceof SwitchError && error.failure.code !== 'bad_response') {
        throw new ShopError(error.failure.code, error.failure.message, error.failure);
      }
      throw error;
    }
  }
}
