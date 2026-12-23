const LIMIT =
  /(?:under|below|within|at most|up to|less than|no more than|not more than|max(?:imum)?(?: of)?|budget(?: of| is)?)\s*(?:₹|rs\.?|inr)?\s*(\d[\d,]*(?:\.\d{1,2})?)(?![\d,]*\s*(?:g|kg|ml|l|items?|pieces?|days?|%)\b)/i;

/** The spending limit written in a goal, in paise: "groceries under ₹2,000" gives 200000. */
export function budgetIn(goal: string): number | undefined {
  const amount = LIMIT.exec(goal)?.[1];
  if (!amount) return undefined;
  const paise = Math.round(Number(amount.replaceAll(',', '')) * 100);
  return paise > 0 ? paise : undefined;
}
