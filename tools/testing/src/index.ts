import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { SwitchClient, type Approval, type Clock, type User } from '@agentpe/client';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

const COMMAND = fileURLToPath(new URL('../../../agentpe', import.meta.url));

export interface RunningSwitch {
  baseUrl: string;
  admin: SwitchClient;
  /** Aditya's demo agent. */
  agent: SwitchClient;
  grocer: SwitchClient;
  signIn(name: string, pin: string): Promise<SwitchClient>;
  reset(): Promise<void>;
  /** Throws if any money went missing. */
  verifyLedger(): Promise<void>;
  stop(): Promise<void>;
}

/** Runs a real switch for end-to-end tests. It resets the test database, never the working one. */
export async function startSwitch(
  port: number,
  env: Record<string, string> = {},
): Promise<RunningSwitch> {
  const baseUrl = `http://localhost:${port}`;
  const DATABASE_URL =
    process.env.TEST_DATABASE_URL ?? 'jdbc:postgresql://localhost:5432/agentpe_test';
  const open = new SwitchClient({ baseUrl });
  // Two switches on one database would each move money by their own clock.
  if (await answers(open)) throw new Error(`Another switch is already running on port ${port}.`);
  const child = spawn(COMMAND, ['serve'], {
    env: { ...process.env, PORT: String(port), DATABASE_URL, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (data) => (output += data));
  child.stderr.on('data', (data) => (output += data));
  const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
  const kill = () => child.kill();
  // Also when the tests crash.
  process.once('exit', kill);
  const stop = async () => {
    process.off('exit', kill);
    kill();
    await exited;
  };

  const deadline = Date.now() + 120_000;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`The switch stopped while starting:\n${output}`);
    if (await answers(open)) break;
    if (Date.now() > deadline) {
      await stop();
      throw new Error(`The switch did not start in time:\n${output}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }

  const admin = open.as('sandbox-admin');
  const reset = async () => {
    await admin.post('/sim/reset');
  };
  await reset();
  return {
    baseUrl,
    admin,
    agent: open.as('agent_sandbox_aditya'),
    grocer: open.as('mk_sandbox_demo_grocer'),
    signIn: async (name, pin) => {
      const body = { vpa: `${name}@agentpe`, pin };
      return open.as((await open.post<{ token: string }>('/auth/sign-in', body)).token);
    },
    reset,
    verifyLedger: async () => {
      const report = await open.get<{ balanced: boolean; problems: string[] }>('/ledger/verify');
      if (!report.balanced) throw new Error(report.problems.join('\n'));
    },
    stop,
  };
}

const answers = (client: SwitchClient) =>
  client.get('/healthz').then(
    () => true,
    () => false,
  );

/** What the bank app does when the user taps approve: sign for this payee and amount. See docs/api.md. */
export async function tapApprove(user: SwitchClient, approval: Approval): Promise<void> {
  const { publicKey, privateKey } = await generateKeyPair('ES256');
  const { x, y } = await exportJWK(publicKey);
  const { id: kid } = await user.post<{ id: string }>('/me/device-keys', { x, y });
  const { id: userId } = await user.get<User>('/me');
  const issued = Date.parse((await user.get<Clock>('/sim/clock')).now) / 1000;
  const user_action_token = await new SignJWT({
    delegation_id: approval.delegation_id,
    payee_vpa: approval.payee_vpa,
    max_amount_paise: approval.amount_paise,
  })
    .setProtectedHeader({ alg: 'ES256', kid })
    .setAudience('agentpe-switch')
    .setSubject(userId)
    .setJti(crypto.randomUUID())
    .setIssuedAt(Math.floor(issued))
    .setExpirationTime(Math.floor(issued) + 120)
    .sign(privateKey);
  await user.pay(`/circle/approvals/${approval.id}/approve`, { user_action_token });
}
