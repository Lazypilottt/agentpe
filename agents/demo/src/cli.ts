import { SwitchClient } from '@agentpe/client';
import Anthropic from '@anthropic-ai/sdk';
import { parseArgs } from 'node:util';
import { runAgent, type Entry } from './agent.ts';
import { budgetIn } from './budget.ts';
import { connect } from './connect.ts';
import { GOALS } from './goals.ts';
import { costsMoney, DEFAULT_MODEL, prepare } from './model.ts';
import { ledgerTrail, saveRun } from './record.ts';
import { absent, atTerminal, standIn, type User } from './user.ts';

const USAGE = `Usage: pnpm demo "<goal>" [--budget <rupees>] [--stand-in] [--save <folder>]
       pnpm demo --record <folder>    runs the ${Object.keys(GOALS).length} recorded goals

  --budget    the most to spend, if the goal does not say
  --stand-in  approve blocks within the budget automatically, as the sandbox user
  --save      write the transcript and the ledger entries to a folder

Independent simulator, not affiliated with NPCI or any bank.`;

try {
  process.loadEnvFile();
} catch {
  // There is no .env file. The settings can also come from the environment.
}
const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    budget: { type: 'string' },
    'stand-in': { type: 'boolean', default: false },
    save: { type: 'string' },
    record: { type: 'string' },
    help: { type: 'boolean', short: 'h', default: false },
  },
});
const {
  AGENTPE_GOAL,
  AGENTPE_SWITCH_URL = 'http://localhost:8080',
  AGENTPE_MCP_URL = 'http://localhost:8100/mcp',
  AGENTPE_STORE_URL = 'http://localhost:3000',
  AGENTPE_AGENT_TOKEN = 'agent_sandbox_aditya',
  AGENTPE_USER_VPA = 'aditya@agentpe',
  AGENTPE_USER_PIN = '1111',
  AGENTPE_DEMO_MODEL,
  AGENTPE_MODEL_URL,
  BANK_APP_URL = 'http://localhost:5173/bank',
  SIM_ADMIN_TOKEN = 'sandbox-admin',
} = process.env;
const model = AGENTPE_DEMO_MODEL || DEFAULT_MODEL;
const bank = new SwitchClient({ baseUrl: AGENTPE_SWITCH_URL, timeoutMs: 20_000 });

async function shopFor(goal: string, name: string, user: User, folder: string | undefined) {
  const budgetPaise = values.budget ? Math.round(Number(values.budget) * 100) : budgetIn(goal);
  if (Number.isNaN(budgetPaise)) throw new Error('--budget must be a number of rupees.');
  const [payments, store] = await Promise.all([
    connect(AGENTPE_MCP_URL, AGENTPE_AGENT_TOKEN),
    connect(`${AGENTPE_STORE_URL}/api/mcp`),
  ]).catch((cause: unknown) => {
    throw new Error('The sandbox is not reachable. Start it with: docker compose up', { cause });
  });
  console.log(`\nGoal: ${goal}`);
  try {
    await prepare(model, AGENTPE_MODEL_URL);
    const task = { goal, budgetPaise, payments, store, user };
    const run = await runAgent({ ...task, model, modelUrl: AGENTPE_MODEL_URL, onEntry: show });
    console.log(`\n${run.report}`);
    if (folder) {
      const trail = await ledgerTrail(bank, run.orderIds);
      console.log(`\nSaved ${await saveRun(folder, name, run, trail)}`);
    }
    if (!run.finished) process.exitCode = 1;
  } finally {
    await Promise.all([payments.close(), store.close()]);
  }
}

function show({ kind, tool, data }: Entry) {
  if (kind === 'call') console.log(`  ${tool} ${JSON.stringify(data)}`);
  if (kind === 'note' || kind === 'stop') console.log(String(data));
}

const pretendUser = (goal: string) =>
  standIn(
    bank,
    AGENTPE_USER_VPA,
    AGENTPE_USER_PIN,
    values.budget ? Number(values.budget) * 100 : (budgetIn(goal) ?? 0),
  );

async function main() {
  if (values.help) return console.log(USAGE);
  if (values.record) {
    for (const [name, goal] of Object.entries(GOALS)) {
      await bank.as(SIM_ADMIN_TOKEN).post('/sim/reset');
      await shopFor(goal, name, pretendUser(goal), values.record);
    }
    return;
  }
  const goal = positionals.join(' ') || AGENTPE_GOAL;
  if (!goal) {
    console.error(USAGE);
    process.exitCode = 2;
    return;
  }
  const user = values['stand-in']
    ? pretendUser(goal)
    : process.stdin.isTTY
      ? atTerminal(BANK_APP_URL)
      : absent;
  await shopFor(goal, `run-${Date.now()}`, user, values.save);
}

main().catch((error: unknown) => {
  if (error instanceof Anthropic.APIError && !costsMoney(model)) {
    console.error(`Ollama gave an error: ${error.message}`);
  } else if (error instanceof Anthropic.AuthenticationError) {
    console.error('The Claude API did not accept the credentials. Check ANTHROPIC_API_KEY.');
  } else if (error instanceof Anthropic.RateLimitError) {
    console.error('The Claude API is limiting requests. Try again in a minute.');
  } else if (error instanceof Anthropic.APIError) {
    console.error(`The Claude API gave an error: ${error.message}`);
  } else {
    console.error(error instanceof Error ? error.message : error);
  }
  process.exitCode = 1;
});
