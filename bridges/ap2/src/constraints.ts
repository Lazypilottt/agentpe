import type {
  CheckoutTerms,
  Merchant,
  OpenCheckoutMandate,
  OpenPaymentMandate,
  PaymentMandate,
} from './claims.ts';

/** What was already paid under a mandate. */
export interface Usage {
  paise: number;
  payments: number;
}

export const rupees = (paise: number) =>
  `₹${(paise / 100).toLocaleString('en-IN', { minimumFractionDigits: paise % 100 ? 2 : 0 })}`;

/** The same merchant: by ID, or by name and website when one of them has no ID. */
const sameMerchant = (a: Merchant, b: Merchant) =>
  a.id && b.id ? a.id === b.id : a.name === b.name && !!a.website && a.website === b.website;

/** Why a payment breaks the limits its user set. Empty means it keeps to all of them. */
export function paymentViolations(
  open: OpenPaymentMandate,
  payment: PaymentMandate,
  used: Usage,
  openCheckoutHash?: string,
): string[] {
  const { amount, currency } = payment.payment_amount;
  const broken = open.constraints.map((limit): string | false | undefined => {
    switch (limit.type) {
      case 'payment.amount_range':
        if (limit.currency !== currency) return `The mandate is in ${limit.currency}.`;
        if (amount > limit.max) {
          return `${rupees(amount)} is more than the ${rupees(limit.max)} the user allowed for one payment.`;
        }
        return amount < (limit.min ?? 0) && `${rupees(amount)} is less than the user's minimum.`;
      case 'payment.budget': {
        if (limit.currency !== currency) return `The mandate is in ${limit.currency}.`;
        const budget = Math.round(limit.max * 100);
        return (
          used.paise + amount > budget &&
          `${rupees(amount)} would exceed the user's budget: ${rupees(budget - used.paise)} of ${rupees(budget)} is left.`
        );
      }
      case 'payment.allowed_payees':
        return (
          !limit.allowed.some((payee) => sameMerchant(payee, payment.payee)) &&
          `The user did not allow payments to ${payment.payee.name}.`
        );
      case 'payment.agent_recurrence':
        return (
          limit.max_occurrences !== undefined &&
          used.payments >= limit.max_occurrences &&
          `The user allowed ${limit.max_occurrences} payments, and all of them were made.`
        );
      case 'payment.allowed_payment_instruments':
        return (
          !limit.allowed.some(({ id }) => id === payment.payment_instrument.id) &&
          'The user did not allow this way of paying.'
        );
      case 'payment.execution_date': {
        const day = payment.execution_date;
        return (
          day !== undefined &&
          ((limit.not_before && day < limit.not_before) ||
            (limit.not_after && day > limit.not_after)) &&
          `The user did not allow a payment on ${day}.`
        );
      }
      case 'payment.reference':
        return (
          limit.conditional_transaction_id !== openCheckoutHash &&
          'This payment mandate belongs to a different checkout mandate.'
        );
    }
  });
  const repeats = open.constraints.some(({ type }) => type === 'payment.agent_recurrence');
  if (!repeats && used.payments > 0)
    broken.push('This mandate was for one payment, and it was made.');
  return broken.filter((text) => typeof text === 'string');
}

/** Why a checkout breaks the limits its user set. */
export function checkoutViolations(open: OpenCheckoutMandate, checkout: CheckoutTerms): string[] {
  return open.constraints.flatMap((limit) => {
    if (limit.type === 'checkout.allowed_merchants') {
      return limit.allowed.some((shop) => sameMerchant(shop, checkout.merchant))
        ? []
        : [`The user did not allow buying from ${checkout.merchant.name}.`];
    }
    return extraItems(limit.items, checkout).map(
      (title) => `The user did not ask for ${title}, or not for that many.`,
    );
  });
}

type Wanted = Extract<
  OpenCheckoutMandate['constraints'][number],
  { type: 'checkout.line_items' }
>['items'];

/**
 * The items that fit nothing the user asked for. One product may satisfy several wishes ("two
 * milks", "any dairy"), so every unit is given a place, moving earlier units along when that frees
 * one. This is bipartite matching by augmenting paths, which finds a full assignment if one exists.
 */
function extraItems(wanted: Wanted, checkout: CheckoutTerms): string[] {
  const placed: string[][] = wanted.map(() => []);
  const place = (item: string, tried: Set<number>): boolean =>
    wanted.some((wish, index) => {
      if (tried.has(index) || !wish.acceptable_items.some(({ id }) => id === item)) return false;
      tried.add(index);
      const units = placed[index]!;
      if (units.length < wish.quantity) return units.push(item) > 0;
      return units.some((other, at) => {
        if (other === item || !place(other, tried)) return false;
        units[at] = item;
        return true;
      });
    });
  return checkout.line_items
    .filter(({ item, quantity }) => {
      for (let n = 0; n < quantity; n++) if (!place(item.id, new Set())) return true;
      return false;
    })
    .map(({ item }) => item.title ?? item.id);
}
