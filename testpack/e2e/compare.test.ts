import { SwitchClient } from '@agentpe/client';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { compare, renderComparison } from '../src/experimental/compare.ts';
import { startSandbox } from './sandbox.ts';

let sandbox: Awaited<ReturnType<typeof startSandbox>>;
beforeAll(async () => {
  sandbox = await startSandbox(8097);
}, 120_000);
afterAll(() => sandbox?.stop());

test('one agent gets different answers from the three rule sets', { timeout: 60_000 }, async () => {
  const report = await compare({ ...sandbox, adminToken: 'sandbox-admin' });
  const outcomes = report.flows.map(({ id, results }) => [
    id,
    ...Object.values(results).map(({ outcome, rule }) => rule ?? outcome),
  ]);
  const [yes, asks, no] = ['allowed', 'allowed_with_approval', 'refused'];
  expect(outcomes).toEqual([
    ['small', yes, asks, yes],
    ['repeat', yes, asks, yes],
    ['second-shop', 'reserve.debit.merchant_scoped', asks, yes],
    ['person', 'reserve.debit.merchant_scoped', 'circle.software.p2m_only', yes],
    ['first-day', yes, 'circle.cooling.cap', yes],
    ['large', yes, 'circle.software.per_txn_cap', yes],
    ['month', 'reserve.debit.within_remaining', 'circle.software.monthly_cap', yes],
    ['after-100-days', no, asks, yes],
    ['stopped', 'reserve.block.user_revocable', no, 'registry.binding.required'],
    ['withdrawn', 'not_applicable', 'not_applicable', 'registry.debit.verify_each'],
  ]);
  const page = renderComparison(report);
  expect(page).toContain('experimental, modelled from press reports; not an NPCI specification');
  expect(page).toContain('Independent simulator, not affiliated with NPCI or any bank.');
  // The experimental mode is off again afterwards.
  const flags = await new SwitchClient({ baseUrl: sandbox.switchUrl }).get('/sim/flags');
  expect(flags).toMatchObject({ agent_registry: false });
});
