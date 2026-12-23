import { expect, test } from 'vitest';
import {
  formatFault,
  formatJournal,
  formatRule,
  formatTime,
  toPaise,
  words,
} from '../src/format.ts';

test('typed rupees become exact paise', () => {
  expect(toPaise('250')).toBe(250_00);
  expect(toPaise('0.29')).toBe(29);
  expect(toPaise('1,00,000.5')).toBe(1_00_000_50);
  for (const bad of ['', '-5', '1.234', '1e5', 'ten', '1.']) expect(toPaise(bad)).toBeNull();
});

test('times are shown in India, whatever the browser says', () => {
  expect(formatTime('2026-01-31T18:30:00Z')).toBe('1 Feb 2026, 00:00:00');
});

test('rule values read naturally', () => {
  expect(formatRule({ value: { amount: 5_000_00, unit: 'paise' } })).toBe('₹5,000');
  expect(formatRule({ value: { amount: 1, unit: 'days' } })).toBe('1 day');
  expect(formatRule({ value: { flag: true, unit: 'boolean' } })).toBe('Yes');
  expect(words('late_success')).toBe('Late success');
  expect(formatJournal('reserve_debit.credit')).toBe('Block debit, given to the payee');
});

test('an injected fault says what it did to the payment', () => {
  const at = '2026-01-10T06:30:00Z';
  const until = '2026-01-10T06:31:00Z';
  const told = (plan: Parameters<typeof formatFault>[0]['plan']) =>
    formatFault({ plan, txn_id: 'txn_1', at, until });
  expect(told({ payment: 1, fault: 'bank_down', bank: 'payee' })).toBe(
    'The payee’s bank stopped answering until 10 Jan 2026, 12:01:00',
  );
  expect(told({ payment: 1, fault: 'duplicate_webhook', copies: 3 })).toContain('3 times');
  expect(told({ payment: 1, fault: 'slow_status', checks: 1 })).toContain('first status check is');
});
