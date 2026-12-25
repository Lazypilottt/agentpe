import {
  EXPERIMENTAL_NOTICE,
  SwitchClient,
  rupees,
  type Agent,
  type AgentBinding,
  type Block,
  type Delegation,
  type Failure,
  type Rule,
} from '@agentpe/client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Data } from '../recorder.ts';
import { StandInUser } from '../user.ts';

/**
 * Runs one agent through the same payments under three rule sets, and records which ones each
 * lets through. Remove this folder together with the switch's `experimental` package.
 */

const NOTICE = 'Independent simulator, not affiliated with NPCI or any bank.';

const SHOP = 'demo-grocer@agentpe';
const OTHER_SHOP = 'other-shop@agentpe';
const PERSON = 'aditya2@agentpe';
const DAY = 86_400;

export interface CompareOptions {
  switchUrl: string;
  mcpUrl: string;
  adminToken: string;
}

export interface Cell {
  /** `allowed_with_approval`: the user had to act for each payment. */
  outcome: 'allowed' | 'allowed_with_approval' | 'refused' | 'not_applicable';
  rule?: string | undefined;
  reason?: string | undefined;
  transactions: string[];
}

export interface Comparison {
  format: 'agentpe-comparison/1';
  notice: string;
  experimental: string;
  created_at: string;
  rule_sets: { id: string; title: string; user_grants: string }[];
  flows: { id: string; title: string; results: Record<string, Cell> }[];
}

interface World {
  admin: SwitchClient;
  user: StandInUser;
  agentId: string;
  paise: (ruleId: string) => number;
  days: (ruleId: string) => number;
}

interface RuleSet {
  id: string;
  title: string;
  /** Gives the agent as much as the rules allow, and says what that was. */
  grant: (world: World) => Promise<string>;
  /** The user takes it back. */
  stop: (world: World) => Promise<unknown>;
}

const RULE_SETS: RuleSet[] = [
  {
    id: 'reserve-pay',
    title: 'Reserve Pay only',
    grant: async ({ user, paise, days }) => {
      const amount_paise = paise('reserve.block.max_amount');
      const valid_days = days('reserve.block.max_validity');
      const block = { merchant_vpa: SHOP, amount_paise, valid_days, pin: '1111' };
      await user.client.post('/reserve/blocks', block);
      return `${rupees(amount_paise)} set aside for ${SHOP} for ${valid_days} days, the most the rules allow.`;
    },
    stop: async ({ user }) => {
      const [block] = await user.client.get<Block[]>('/me/blocks');
      await user.client.post(`/reserve/blocks/${block!.id}/revoke`);
    },
  },
  {
    id: 'circle-ai',
    title: 'UPI Circle AI profile',
    grant: async ({ user, agentId }) => {
      const link = { secondary_type: 'ai', secondary: agentId, mode: 'full', pin: '1111' };
      await user.client.post('/circle/delegations', link);
      return 'A full delegation with no lower limits of the user’s own.';
    },
    stop: async ({ user }) => {
      const [delegation] = await user.client.get<Delegation[]>('/me/delegations');
      await user.client.post(`/circle/delegations/${delegation!.id}/revoke`, { pin: '1111' });
    },
  },
  {
    id: 'agent-registry',
    title: 'Experimental registry',
    grant: async ({ admin, user, agentId }) => {
      await admin.put('/sim/flags', { agent_registry: true });
      await admin.post('/experimental/registry/agents', { agent_id: agentId });
      const [each, month] = [20_000_00, 40_000_00];
      await user.client.post('/experimental/registry/bindings', {
        agent_id: agentId,
        per_payment_limit_paise: each,
        monthly_limit_paise: month,
        pin: '1111',
      });
      return `Registered by the user’s payment app, and a binding for up to ${rupees(each)} at a time and ${rupees(month)} a month. The press reports name no amounts, so these are only the user’s choice here.`;
    },
    stop: async ({ user }) => {
      const { bindings } = await user.client.get<{ bindings: AgentBinding[] }>(
        '/experimental/registry',
      );
      await user.client.post(`/experimental/registry/bindings/${bindings[0]!.id}/revoke`);
    },
  },
];

interface Flow {
  id: string;
  title: string;
  /** What happens between the user's grant and the payments. */
  before?: (world: World, rules: RuleSet) => Promise<unknown>;
  payments: { to: string; paise: number }[];
  /** Rule sets in which this cannot happen. */
  not?: string[];
}

const wait = (seconds: number) => (world: World) =>
  world.admin.post('/sim/clock/advance', { seconds });
const shop = (rupees: number, times = 1) =>
  Array.from({ length: times }, () => ({ to: SHOP, paise: rupees * 100 }));

const FLOWS: Flow[] = [
  { id: 'small', title: 'Pay a shop ₹450', payments: shop(450) },
  { id: 'repeat', title: 'Pay the same shop three times', payments: shop(450, 3) },
  {
    id: 'second-shop',
    title: 'Pay a second shop',
    payments: [...shop(450), { to: OTHER_SHOP, paise: 450_00 }],
  },
  { id: 'person', title: 'Pay a person', payments: [{ to: PERSON, paise: 450_00 }] },
  { id: 'first-day', title: 'Spend ₹8,000 on the first day', payments: shop(4_000, 2) },
  {
    id: 'large',
    title: 'Pay ₹8,000 at once, later',
    before: wait(2 * DAY),
    payments: shop(8_000),
  },
  {
    id: 'month',
    title: 'Spend ₹16,000 in a month',
    before: wait(2 * DAY),
    payments: shop(4_000, 4),
  },
  {
    id: 'after-100-days',
    title: 'Pay 100 days after the user agreed',
    before: wait(100 * DAY),
    payments: shop(450),
  },
  {
    id: 'stopped',
    title: 'Pay after the user has stopped it',
    before: (world, rules) => rules.stop(world),
    payments: shop(450),
  },
  {
    id: 'withdrawn',
    title: 'Pay after the payment app has withdrawn the agent',
    before: ({ admin, agentId }) => admin.post(`/experimental/registry/agents/${agentId}/withdraw`),
    payments: shop(450),
    not: ['reserve-pay', 'circle-ai'],
  },
];

export async function compare(options: CompareOptions): Promise<Comparison> {
  const open = new SwitchClient({ baseUrl: options.switchUrl, timeoutMs: 30_000 });
  const admin = open.as(options.adminToken);
  const rules = new Map((await open.get<Rule[]>('/rules')).map(({ id, value }) => [id, value]));
  const amount = (id: string) => {
    const found = rules.get(id)?.amount;
    if (found === undefined) throw new Error(`The rulebook has no amount for ${id}`);
    return found;
  };

  /** Starts over, lets the user grant what they can, and hands the agent its tools. */
  async function scene(set: RuleSet) {
    await admin.post('/sim/reset');
    const user = await StandInUser.signIn(open, 'aditya@agentpe', '1111');
    const [agent] = await user.client.get<Agent[]>('/me/agents');
    const world: World = { admin, user, agentId: agent!.id, paise: amount, days: amount };
    const grants = await set.grant(world);
    return { world, grants };
  }

  const grants = new Map<string, string>();
  const flows: Comparison['flows'] = [];
  for (const { id, title, before, payments, not = [] } of FLOWS) {
    const results: Record<string, Cell> = {};
    for (const set of RULE_SETS) {
      if (not.includes(set.id)) {
        results[set.id] = { outcome: 'not_applicable', transactions: [] };
        continue;
      }
      const { world, grants: granted } = await scene(set);
      grants.set(set.id, granted);
      const agent = await TestAgent.start(options.mcpUrl);
      try {
        await before?.(world, set);
        world.user.start(() => true);
        const paid: Payment[] = [];
        for (const { to, paise } of payments) {
          paid.push(await agent.pay(to, paise));
          if (paid.at(-1)!.failure) break;
        }
        results[set.id] = cell(paid, world.user.answers.length > 0);
      } finally {
        await Promise.all([world.user.stop(), agent.stop()]);
      }
    }
    flows.push({ id, title, results });
  }
  // Leaves the sandbox as it was found: clean, with the experimental mode off.
  await admin.post('/sim/reset');
  return {
    format: 'agentpe-comparison/1',
    notice: NOTICE,
    experimental: EXPERIMENTAL_NOTICE,
    created_at: new Date().toISOString(),
    rule_sets: RULE_SETS.map(({ id, title }) => ({ id, title, user_grants: grants.get(id)! })),
    flows,
  };
}

function cell(paid: Payment[], asked: boolean): Cell {
  const failure = paid.at(-1)?.failure;
  return {
    outcome: failure ? 'refused' : asked ? 'allowed_with_approval' : 'allowed',
    ...(failure && { rule: failure.rule_violation, reason: failure.message }),
    transactions: paid.flatMap(({ id }) => id ?? []),
  };
}

interface Payment {
  id?: string | undefined;
  failure?: Failure | undefined;
}

/**
 * The same agent for every rule set. It looks up how it may pay once, at the start, and then uses
 * that, so that it finds out from the switch when the permission has ended.
 */
class TestAgent {
  readonly #tools: Client;
  readonly #way: { tool: string; permission: Data };
  #count = 0;

  private constructor(tools: Client, way: { tool: string; permission: Data }) {
    this.#tools = tools;
    this.#way = way;
  }

  static async start(url: string): Promise<TestAgent> {
    const tools = new Client({ name: 'agentpe-comparison', version: '1.0.0' });
    const headers = { Authorization: 'Bearer agent_sandbox_aditya' };
    await tools.connect(
      new StreamableHTTPClientTransport(new URL(url), { requestInit: { headers } }) as never,
    );
    const options = await call(tools, 'list_funding_options');
    const first = (name: string) => (options[name] as Data[] | undefined)?.[0];
    const [block, delegation, binding] = ['blocks', 'delegations', 'bindings'].map(first);
    if (block) {
      const permission = { block_id: block.block_id };
      return new TestAgent(tools, { tool: 'pay_from_block', permission });
    }
    if (delegation) {
      const permission = { delegation_id: delegation.delegation_id };
      return new TestAgent(tools, { tool: 'pay_via_delegation', permission });
    }
    if (binding) {
      const permission = { binding_id: binding.binding_id };
      return new TestAgent(tools, { tool: 'pay_via_registry', permission });
    }
    throw new Error('The user has not allowed anything.');
  }

  stop = () => this.#tools.close();

  async pay(payee_vpa: string, amount_paise: number): Promise<Payment> {
    const order_reference = `compare-${++this.#count}`;
    const { tool, permission } = this.#way;
    const sent = await call(this.#tools, tool, {
      ...permission,
      payee_vpa,
      amount_paise,
      order_reference,
      idempotency_key: order_reference,
    });
    const payment = sent.payment as Data | undefined;
    if (sent.error)
      return { id: payment?.transaction_id as string, failure: sent.error as Failure };
    if (payment) return { id: payment.transaction_id as string };
    // The user has been asked. Wait for the answer.
    const { approval_id } = sent.request as Data;
    for (let tries = 0; tries < 100; tries++) {
      const { payment } = await call(this.#tools, 'check_payment_status', { id: approval_id });
      if (payment) {
        const { transaction_id, failure } = payment as Data;
        return { id: transaction_id as string, failure: failure as Failure | undefined };
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error('The user did not answer.');
  }
}

async function call(tools: Client, name: string, input: Data = {}): Promise<Data> {
  const { structuredContent } = await tools.callTool({ name, arguments: input });
  return structuredContent as Data;
}

export function renderComparison({ rule_sets, flows, experimental, ...about }: Comparison): string {
  const row = (cells: string[]) => `| ${cells.join(' | ')} |`;
  const show = (result: Cell) =>
    ({
      allowed: '✅ Allowed',
      allowed_with_approval: '✅ Allowed, the user approves each one',
      refused: `❌ Refused${result.rule ? `: \`${result.rule}\`` : ''}`,
      not_applicable: '– Not part of this rule set',
    })[result.outcome];
  const refusals = flows.flatMap(({ title, results }) =>
    rule_sets.flatMap(({ id, title: set }) => {
      const { outcome, reason } = results[id]!;
      return outcome === 'refused' ? [row([title, set, reason ?? ''])] : [];
    }),
  );
  return `# What each rule set lets an agent do

> ${about.notice}

> **Experimental registry:** ${experimental}. What it allows below follows from the few ideas in those reports and from what they leave out. It says nothing about what a real registry would allow.

The same agent tried the same payments under each rule set, on ${about.created_at.slice(0, 10)}. Before each flow the user granted as much as the rules allow:

${rule_sets.map(({ title, user_grants }) => `- **${title}:** ${user_grants}`).join('\n')}

${row(['Flow', ...rule_sets.map(({ title }) => title)])}
${row(['---', ...rule_sets.map(() => '---')])}
${flows.map(({ title, results }) => row([title, ...rule_sets.map(({ id }) => show(results[id]!))])).join('\n')}

## Why payments were refused

${row(['Flow', 'Rule set', 'Reason'])}
${row(['---', '---', '---'])}
${refusals.join('\n')}
`;
}
