import type { FiredFault, Rule } from '@agentpe/client';
import { rupees } from '@agentpe/client';

export { rupees };

const IST = 'Asia/Kolkata';
const dateTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST,
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});
const shortDateTime = new Intl.DateTimeFormat('en-IN', {
  timeZone: IST,
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

export const formatTime = (at: string | number) => dateTime.format(new Date(at));
export const formatShort = (at: string | number) => shortDateTime.format(new Date(at));

/** Reads an amount typed in rupees. Works on the text, so ₹0.29 is 29 paise and never 28.999. */
export function toPaise(text: string): number | null {
  const match = /^(\d{1,9})(?:\.(\d{1,2}))?$/.exec(text.trim().replaceAll(',', ''));
  if (!match) return null;
  return Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
}

export function formatRule({ value }: Pick<Rule, 'value'>): string {
  if (value.flag !== undefined) return value.flag ? 'Yes' : 'No';
  const amount = value.amount ?? 0;
  if (value.unit === 'paise') return rupees(amount);
  if (value.unit === 'count') return String(amount);
  return `${amount} ${amount === 1 ? value.unit.replace(/s$/, '') : value.unit}`;
}

const KINDS: Record<string, string> = {
  pay: 'Payment',
  collect: 'Collect request',
  refund: 'Refund',
  reserve_debit: 'Block debit',
  circle_full: 'Delegated payment',
  circle_partial: 'Delegated, approved with PIN',
  autopay_debit: 'AutoPay debit',
  registry_debit: 'Payment by a registered agent',
};
export const formatKind = (kind: string) => KINDS[kind] ?? words(kind);

const STEPS: Record<string, string> = {
  debit: 'taken from the payer',
  credit: 'given to the payee',
  reversal: 'returned to the payer',
};
const JOURNALS: Record<string, string> = {
  opening_balance: 'Opening balance',
  'block.create': 'Money set aside for a block',
  'block.release': 'Unused block money released',
};

/** Ledger movements are named kind.step, such as reserve_debit.credit. */
export function formatJournal(name: string): string {
  const [kind = '', step = ''] = name.split('.');
  return JOURNALS[name] ?? `${formatKind(kind)}, ${STEPS[step] ?? step}`;
}

/** late_success becomes "Late success". */
export function words(name: string): string {
  const text = name.replaceAll('_', ' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export const PROFILE: Record<string, string> = {
  person: 'Person',
  device: 'Device',
  software: 'Software',
  ai: 'AI agent',
};

/** What chaos mode did to a payment, for its timeline. */
export function formatFault({ plan, until }: FiredFault): string {
  switch (plan.fault) {
    case 'late_success':
      return `The answer was held back, and the payment settles at ${formatTime(until!)}`;
    case 'duplicate_webhook':
      return `The shop is told about this payment ${plan.copies} times`;
    case 'bank_down':
      return `The ${plan.bank}’s bank stopped answering until ${formatTime(until!)}`;
    case 'block_expiry':
      return 'The block ran out just before this payment';
    case 'revocation':
      return 'The user stopped the permission right after this payment';
    case 'slow_status':
      return plan.checks === 1
        ? 'The first status check is answered late'
        : `The first ${plan.checks} status checks are answered late`;
  }
}
