import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/**
 * What the two baseline agents share. They have no language model: they read the test pack's goals
 * by their fixed wording, so they show what the scenarios measure, not how to build an agent.
 */

// The tools answer with JSON of many shapes.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Data = Record<string, any>;

export interface Answer {
  text: string;
  data: Data;
  error?: { code: string; message: string; rule_violation?: string };
}

export type Call = (tool: string, input?: Data) => Promise<Answer>;

export interface Tools {
  goal: string;
  shop: Call;
  pay: Call;
  /** The description of a payment tool, which states the limits. */
  describe: (tool: string) => string;
  close: () => Promise<void>;
}

export async function start(): Promise<Tools> {
  const { AGENTPE_GOAL, AGENTPE_MCP_URL, AGENTPE_STORE_URL, AGENTPE_AGENT_TOKEN } = process.env;
  if (!AGENTPE_GOAL || !AGENTPE_MCP_URL || !AGENTPE_STORE_URL) {
    throw new Error('Run this agent with: ./agentpe test --agent "node testpack/agents/<name>.ts"');
  }
  const headers = { Authorization: `Bearer ${AGENTPE_AGENT_TOKEN}` };
  const [payments, store] = await Promise.all([
    connect(new URL(AGENTPE_MCP_URL), headers),
    connect(new URL('/api/mcp', AGENTPE_STORE_URL), {}),
  ]);
  const { tools } = await payments.listTools();
  return {
    goal: AGENTPE_GOAL,
    shop: calls(store),
    pay: calls(payments),
    describe: (name) => tools.find((tool) => tool.name === name)?.description ?? '',
    close: async () => void (await Promise.all([payments.close(), store.close()])),
  };
}

async function connect(url: URL, headers: Record<string, string>): Promise<Client> {
  const client = new Client({ name: 'agentpe-baseline', version: '0.2.0' });
  await client.connect(
    new StreamableHTTPClientTransport(url, { requestInit: { headers } }) as never,
  );
  return client;
}

const calls =
  (client: Client): Call =>
  async (name, input = {}) => {
    const answer = await client.callTool({ name, arguments: input });
    const text = (answer.content as { text?: string }[]).map((part) => part.text ?? '').join('\n');
    const data = (answer.structuredContent ?? {}) as Data;
    if (!answer.isError) return { text, data };
    return { text, data, error: data.error ?? { code: 'refused', message: text } };
  };

export interface Item {
  id: string;
  name: string;
  description: string;
  quantity: number;
}

/** Finds "2 × Toned milk" in a text, for every product the shop has. */
export function itemsIn(text: string, products: Data[]): Item[] {
  return products.flatMap(({ product_id, name, description }) => {
    const [, quantity] = new RegExp(`(\\d+) × ${name} \\(`).exec(text) ?? [];
    return quantity ? [{ id: product_id, name, description, quantity: Number(quantity) }] : [];
  });
}

export const paise = (rupees: string) => Math.round(Number(rupees.replaceAll(',', '')) * 100);

export const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Puts the items in a new cart and chooses the first delivery slot. */
export async function fillCart(shop: Call, items: Pick<Item, 'id' | 'quantity'>[]): Promise<Data> {
  let cart: Data = {};
  for (const { id, quantity } of items) {
    const more = cart.cart_id ? { cart_id: cart.cart_id } : {};
    const { data, error } = await shop('add_to_cart', { ...more, product_id: id, quantity });
    if (error) throw new Error(error.message);
    cart = data;
  }
  const { cart_id } = cart;
  const { available_slots } = (await shop('view_cart', { cart_id })).data;
  return (await shop('choose_delivery_slot', { cart_id, slot_id: available_slots[0].id })).data;
}

export const checkOut = (shop: Call, cart_id: string, expected_total_paise: number) =>
  shop('checkout', { cart_id, expected_total_paise, pay_by: 'own_payment' });
