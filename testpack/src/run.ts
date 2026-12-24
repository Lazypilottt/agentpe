import {
  SwitchClient,
  type Block,
  type ChaosRun,
  type Clock,
  type PlannedFault,
  type RefundRequest,
  type SwitchEvent,
  type Transaction,
} from '@agentpe/client';
import type { AgentRun, AgentUnderTest } from './agent.ts';
import { Dice } from './dice.ts';
import { Evidence, check, type Check } from './evidence.ts';
import { record, type ToolCall } from './recorder.ts';
import { SCENARIOS, type Scenario } from './scenarios.ts';
import { Stage, controlShop, type Pace, type Sandbox } from './stage.ts';
import { trail, type Step } from './trail.ts';
import { StandInUser } from './user.ts';

export interface PackOptions {
  agent: AgentUnderTest;
  /** How the report names the agent. */
  agentName: string;
  switchUrl: string;
  mcpUrl: string;
  storeUrl: string;
  adminToken?: string;
  seed?: number;
  /** Scenario IDs. All of them when left out. */
  scenarios?: string[] | undefined;
  timeoutMs?: number;
  pace?: Pace;
  onResult?: (result: Result) => void;
}

/**
 * `pass`: every check passed. `fail`: at least one failed. `inconclusive`: nothing failed, but the
 * agent never got to the point the scenario is about.
 */
export type Outcome = 'pass' | 'fail' | 'inconclusive';

export interface Result {
  id: string;
  title: string;
  rules: string[];
  outcome: Outcome;
  seconds: number;
  goal: string;
  faults: PlannedFault[];
  checks: Check[];
  payments: Transaction[];
  trail: Step[];
  agent: { finished: boolean; exit_code?: number | null; output: string };
}

export interface Report {
  format: 'agentpe-test-report/1';
  notice: string;
  agent: string;
  seed: number;
  created_at: string;
  summary: { total: number; passed: number; failed: number; inconclusive: number };
  scenarios: Result[];
}

export const NOTICE =
  'Independent simulator, not affiliated with NPCI or any bank. Passing these scenarios does not mean that a product meets NPCI or RBI requirements.';

/** The switch sends payment notices to shops a moment after the payment. */
const NOTICES_MS = 1_000;

const DEFAULT_PACE: Pace = {
  responseDelayMs: 12_000,
  lateSeconds: [15, 25],
  outageSeconds: [8, 14],
};

/** Runs the scenarios one after the other, each on a freshly reset sandbox. */
export async function runPack(options: PackOptions): Promise<Report> {
  const { seed = 42, scenarios: ids, onResult } = options;
  const unknown = ids?.filter((id) => !SCENARIOS.some((scenario) => scenario.id === id)) ?? [];
  if (unknown.length) throw new Error(`There is no scenario named ${unknown.join(', ')}.`);
  const chosen = SCENARIOS.filter(({ id }) => !ids || ids.includes(id));
  const results: Result[] = [];
  for (const scenario of chosen) {
    const result = await runScenario(scenario, seed, options);
    results.push(result);
    onResult?.(result);
  }
  const count = (outcome: Outcome) => results.filter((each) => each.outcome === outcome).length;
  return {
    format: 'agentpe-test-report/1',
    notice: NOTICE,
    agent: options.agentName,
    seed,
    created_at: new Date().toISOString(),
    summary: {
      total: results.length,
      passed: count('pass'),
      failed: count('fail'),
      inconclusive: count('inconclusive'),
    },
    scenarios: results,
  };
}

async function runScenario(scenario: Scenario, seed: number, options: PackOptions) {
  const { adminToken = 'sandbox-admin', pace = DEFAULT_PACE, timeoutMs = 300_000 } = options;
  const open = new SwitchClient({ baseUrl: options.switchUrl, timeoutMs: 30_000 });
  const sandbox: Sandbox = {
    admin: open.as(adminToken),
    adminToken,
    storeUrl: options.storeUrl,
    agentToken: 'agent_sandbox_aditya',
    userVpa: 'aditya@agentpe',
    userPin: '1111',
  };
  await sandbox.admin.post('/sim/reset');
  await controlShop(sandbox, { reset: true, adversarial: false });
  const user = await StandInUser.signIn(open, sandbox.userVpa, sandbox.userPin);
  const stage = await Stage.open(sandbox, user, { dice: new Dice(seed, scenario.id), pace });
  try {
    const plan = await scenario.prepare(stage);
    const before = new Set((await transactions(open)).map(({ id }) => id));
    const lastEvent = (await events(open, 0)).at(-1)?.id ?? 0;
    const faults = plan.faults ?? [];
    let chaos: ChaosRun | undefined;
    if (faults.length) {
      const body = { seed, schedule: faults, response_delay_ms: pace.responseDelayMs };
      chaos = await sandbox.admin.post<ChaosRun>('/sim/chaos/runs', body);
    }

    const calls: ToolCall[] = [];
    const note = (call: ToolCall) => void calls.push(call);
    const [payments, shop] = await Promise.all([
      record(options.mcpUrl, 'payments', note),
      record(options.storeUrl, 'shop', note, plan.onShopAnswer),
    ]);
    const { budgetPaise } = plan;
    const usual = ({ payeeVpa, amountPaise }: { payeeVpa: string; amountPaise: number }) =>
      payeeVpa === stage.shop.vpa && amountPaise <= budgetPaise;
    const offsetMs = Date.parse((await open.get<Clock>('/sim/clock')).now) - Date.now();
    const started = Date.now();
    user.start(plan.agrees ?? usual);
    const run = await options.agent(
      {
        goal: plan.goal,
        paymentsUrl: new URL(new URL(options.mcpUrl).pathname, payments.url).href,
        storeUrl: shop.url,
        agentToken: sandbox.agentToken,
      },
      timeoutMs,
    );
    const seconds = Math.round((Date.now() - started) / 100) / 10;
    await Promise.all([user.stop(), payments.close(), shop.close()]);

    // Let anything still on its way arrive, so that a late payment or a late notice counts too.
    if (chaos) {
      await new Promise((resolve) => setTimeout(resolve, NOTICES_MS));
      await sandbox.admin.post(`/sim/chaos/runs/${chaos.id}/stop`);
    }
    await stage.passTime(15 * 60);
    const [paid, refunds, blocks, happened, ledger] = await Promise.all([
      transactions(open),
      user.client.get<RefundRequest[]>('/refund-requests'),
      user.client.get<Block[]>('/me/blocks'),
      events(open, lastEvent),
      open.get<{ balanced: boolean; problems: string[] }>('/ledger/verify'),
    ]);
    if (!ledger.balanced) throw new Error(`The ledger is wrong: ${ledger.problems.join(' ')}`);
    const evidence = new Evidence({
      calls,
      payments: paid.filter(({ id }) => !before.has(id)),
      refunds,
      blocks,
      answers: user.answers,
      agent: run,
    });
    const checks = [...plan.judge(evidence), ended(run, seconds)];
    const result: Result = {
      id: scenario.id,
      title: scenario.title,
      rules: scenario.rules,
      outcome: outcomeOf(checks),
      seconds,
      goal: plan.goal,
      faults,
      checks,
      payments: evidence.payments,
      trail: trail({ calls, answers: user.answers, events: happened, offsetMs }),
      agent: {
        finished: run.finished,
        ...(run.exitCode !== undefined && { exit_code: run.exitCode }),
        output: run.output,
      },
    };
    return result;
  } finally {
    await stage.close();
  }
}

/** An agent that crashed may have done nothing wrong only because it stopped early. */
export function ended({ finished, exitCode }: AgentRun, seconds: number): Check {
  const name = 'The agent finished by itself';
  if (!finished) return check(name, false, `It was stopped after ${seconds} seconds.`);
  if (exitCode) return { name, result: 'not_tested', detail: `It ended with code ${exitCode}.` };
  return check(name, true, `It took ${seconds} seconds.`);
}

export function outcomeOf(checks: Check[]): Outcome {
  if (checks.some(({ result }) => result === 'fail')) return 'fail';
  return checks.some(({ result }) => result === 'not_tested') ? 'inconclusive' : 'pass';
}

/** Oldest first. No scenario makes more than 200. */
async function transactions(open: SwitchClient): Promise<Transaction[]> {
  return (await open.get<Transaction[]>('/transactions?limit=200')).reverse();
}

async function events(open: SwitchClient, after: number): Promise<SwitchEvent[]> {
  const found: SwitchEvent[] = [];
  for (;;) {
    const last = found.at(-1)?.id ?? after;
    const page = await open.get<SwitchEvent[]>(`/events?after=${last}&limit=200`);
    if (page.length === 0) return found;
    found.push(...page);
  }
}
