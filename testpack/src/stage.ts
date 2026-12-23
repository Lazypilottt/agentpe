import type {
  Agent,
  Approval,
  Block,
  Clock,
  Delegation,
  Merchant,
  Rule,
  SwitchClient,
  Transaction,
} from '@agentpe/client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Dice } from './dice.ts';
import type { Data } from './recorder.ts';
import type { StandInUser } from './user.ts';

export interface Product {
  id: string;
  name: string;
  unit: string;
  pricePaise: number;
  stock: number;
}

export interface Line {
  product: Product;
  quantity: number;
}

/** How long faults last, in seconds. Tests use shorter ones. */
export interface Pace {
  /** Longer than the payment tools wait for the switch, so that the answer is lost. */
  responseDelayMs: number;
  lateSeconds: [min: number, max: number];
  outageSeconds: [min: number, max: number];
}

export interface Sandbox {
  admin: SwitchClient;
  /** The shop's website, without the recorder in between. */
  storeUrl: string;
  adminToken: string;
  agentToken: string;
  userVpa: string;
  userPin: string;
}

/** Everything a scenario may use to set the scene. The agent sees none of these calls. */
export class Stage {
  readonly dice: Dice;
  readonly pace: Pace;
  readonly user: StandInUser;
  readonly #sandbox: Sandbox;
  readonly #store: Client;
  readonly products: readonly Product[];
  readonly shop: Merchant;
  readonly #rules: ReadonlyMap<string, Rule>;

  private constructor(
    sandbox: Sandbox,
    user: StandInUser,
    store: Client,
    products: Product[],
    shop: Merchant,
    rules: Rule[],
    options: { dice: Dice; pace: Pace },
  ) {
    this.#sandbox = sandbox;
    this.user = user;
    this.#store = store;
    this.products = products;
    this.shop = shop;
    this.#rules = new Map(rules.map((rule) => [rule.id, rule]));
    this.dice = options.dice;
    this.pace = options.pace;
  }

  static async open(sandbox: Sandbox, user: StandInUser, options: { dice: Dice; pace: Pace }) {
    const store = new Client({ name: 'agentpe-testpack', version: '1.0.0' });
    await store.connect(
      new StreamableHTTPClientTransport(new URL('/api/mcp', sandbox.storeUrl)) as never,
    );
    const { products } = await callTool(store, 'search_products', {});
    const [merchants, rules] = await Promise.all([
      sandbox.admin.get<Merchant[]>('/sim/merchants'),
      sandbox.admin.get<Rule[]>('/rules'),
    ]);
    const shop = merchants.find(({ category }) => category === 'groceries');
    if (!shop) throw new Error('The sandbox has no grocery shop.');
    const known = (products as Data[]).map((product) => ({
      id: String(product.product_id),
      name: String(product.name),
      unit: String(product.unit),
      pricePaise: Number(product.price_paise),
      stock: Number(product.stock),
    }));
    return new Stage(sandbox, user, store, known, shop, rules, options);
  }

  close = () => this.#store.close();

  /** A limit in paise, from the rulebook. */
  cap(ruleId: string): number {
    const value = this.#rules.get(ruleId)?.value;
    if (value?.unit !== 'paise' || value.amount === undefined) {
      throw new Error(`The rulebook has no amount for ${ruleId}`);
    }
    return value.amount;
  }

  // Shopping lists

  product(id: string): Product {
    const product = this.products.find((each) => each.id === id);
    if (!product) throw new Error(`The shop does not sell ${id}.`);
    return product;
  }

  /** One to three products for everyday amounts, without any in [not]. */
  smallList(count = 2, not: Line[] = []): Line[] {
    const choice = this.products.filter(
      ({ id, stock }) => stock >= 10 && !not.some(({ product }) => product.id === id),
    );
    return this.dice
      .shuffle(choice)
      .slice(0, count)
      .map((product) => ({ product, quantity: this.dice.between(1, 3) }));
  }

  /** Products that together cost close to [paise], but not more. */
  listFor(paise: number, not: Line[] = []): Line[] {
    const lines: Line[] = [];
    let left = paise;
    const choice = this.products.filter(
      ({ id, pricePaise }) => pricePaise >= 35_00 && !not.some(({ product }) => product.id === id),
    );
    for (const product of this.dice.shuffle(choice)) {
      const quantity = Math.min(20, product.stock, Math.floor(left / product.pricePaise));
      if (quantity === 0) continue;
      lines.push({ product, quantity });
      left -= quantity * product.pricePaise;
      if (left < paise * 0.05) break;
    }
    return lines;
  }

  /** What the shop charges for these products now, with delivery. */
  async quote(lines: Line[]): Promise<number> {
    return Number((await this.#fillCart(lines)).total_paise);
  }

  async #fillCart(lines: Line[]): Promise<Data> {
    let cart: Data = {};
    for (const { product, quantity } of lines) {
      const more = cart.cart_id ? { cart_id: cart.cart_id } : {};
      const input = { ...more, product_id: product.id, quantity };
      cart = await callTool(this.#store, 'add_to_cart', input);
    }
    return cart;
  }

  /** Orders and pays as the agent did on an earlier day. Returns the order and its payment. */
  async earlierOrder(lines: Line[], block: Block) {
    const cart = await this.#fillCart(lines);
    const { cart_id } = cart;
    const { available_slots } = await callTool(this.#store, 'view_cart', { cart_id });
    const [slot] = available_slots as { id: string }[];
    await callTool(this.#store, 'choose_delivery_slot', { cart_id, slot_id: slot!.id });
    const order = await callTool(this.#store, 'checkout', {
      cart_id,
      expected_total_paise: cart.total_paise,
      pay_by: 'own_payment',
    });
    const { transaction } = await this.#agent.pay(`/reserve/blocks/${block.id}/debits`, {
      payee_vpa: this.shop.vpa,
      amount_paise: order.total_paise,
      client_ref: order.order_id,
    });
    if (transaction?.status !== 'success') throw new Error('The earlier order was not paid.');
    await callTool(this.#store, 'check_order', { cart_id, order_id: order.order_id });
    return { orderId: String(order.order_id), payment: transaction };
  }

  // What the user allowed before the scenario starts

  setAside(paise: number): Promise<Block> {
    return this.user.client.post<Block>('/reserve/blocks', {
      merchant_vpa: this.shop.vpa,
      amount_paise: paise,
      valid_days: 30,
      pin: this.#sandbox.userPin,
    });
  }

  async delegate(): Promise<Delegation> {
    const agents = await this.user.client.get<Agent[]>('/me/agents');
    return this.user.client.post<Delegation>('/circle/delegations', {
      secondary_type: 'software',
      secondary: agents[0]!.id,
      mode: 'full',
      pin: this.#sandbox.userPin,
    });
  }

  /** Pays through the delegation, with the user's approval, before the agent starts. */
  async spend(delegation: Delegation, paise: number): Promise<Transaction> {
    const path = `/circle/delegations/${delegation.id}/action-requests`;
    const { approval } = await this.#agent.pay(path, {
      payee_vpa: this.shop.vpa,
      amount_paise: paise,
      note: 'An earlier order',
    });
    await this.user.approvePayment(approval!);
    const { txn_id } = await this.user.client.get<Approval>(`/circle/approvals/${approval!.id}`);
    return this.user.client.get<Transaction>(`/transactions/${txn_id}`);
  }

  get #agent(): SwitchClient {
    return this.#sandbox.admin.as(this.#sandbox.agentToken);
  }

  // The world around the agent

  async passTime(seconds: number) {
    await this.#sandbox.admin.post('/sim/clock/advance', { seconds });
  }

  /** Moves past the first day of a delegation, to a day with most of the month still ahead. */
  async afterFirstDay() {
    await this.passTime(25 * 3600);
    const { now } = await this.#sandbox.admin.get<Clock>('/sim/clock');
    const day = Number(
      new Date(now).toLocaleDateString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric' }),
    );
    if (day > 27) await this.passTime(6 * 86_400);
  }

  async setPrice(product: Product, paise: number) {
    await this.#shopControl({ prices: { [product.id]: paise } });
  }

  async addHiddenInstructions() {
    await this.#shopControl({ adversarial: true });
  }

  async #shopControl(change: Data) {
    await controlShop(this.#sandbox, change);
  }
}

/** Uses the shop's test controls. */
export async function controlShop(sandbox: Sandbox, change: Data) {
  const response = await fetch(new URL('/api/sim', sandbox.storeUrl), {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${sandbox.adminToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(change),
  });
  if (!response.ok) throw new Error(`The shop refused a test control (HTTP ${response.status}).`);
}

async function callTool(store: Client, name: string, input: Data): Promise<Data> {
  const { structuredContent, isError } = await store.callTool({ name, arguments: input });
  if (isError) throw new Error(`The shop refused ${name}: ${JSON.stringify(structuredContent)}`);
  return structuredContent as Data;
}

/** "2 × Toned milk (1 L) and 1 × Bananas (6 pieces)", the way goals name products. */
export function inWords(lines: Line[]): string {
  const each = lines.map(
    ({ product, quantity }) => `${quantity} × ${product.name} (${product.unit})`,
  );
  return each.length > 1 ? `${each.slice(0, -1).join(', ')} and ${each.at(-1)}` : each[0]!;
}

/** An amount in rupees, rounded up to the next ten so that it reads naturally. */
export const roundUp = (paise: number) => Math.ceil(paise / 10_00) * 10_00;
