/** Answers how many seconds this visitor has to wait, or 0 when the request may go on. */
export type RateLimit = (header: (name: string) => string | null | undefined) => number;

const MINUTE = 60_000;

/**
 * Limits how many requests a visitor of a public server may send each minute. It is off unless both
 * settings are there. CLIENT_IP_HEADER is where the host's proxy puts the visitor's address.
 * Requests without it come over the private network, from other parts of AgentPe.
 */
export function rateLimit(
  { RATE_LIMIT_PER_MINUTE, CLIENT_IP_HEADER }: Record<string, string | undefined>,
  now: () => number = Date.now,
): RateLimit {
  if (!RATE_LIMIT_PER_MINUTE && !CLIENT_IP_HEADER) return () => 0;
  const most = Number(RATE_LIMIT_PER_MINUTE);
  if (!(most > 0) || !CLIENT_IP_HEADER) {
    throw new Error('Set both RATE_LIMIT_PER_MINUTE and CLIENT_IP_HEADER, or neither.');
  }
  const header = CLIENT_IP_HEADER.toLowerCase();
  let visits = new Map<string, number>();
  let ends = 0;

  return (read) => {
    const visitor = read(header);
    if (!visitor) return 0;
    // Everyone's count starts again at the same moment, so old visitors take up no memory.
    if (now() >= ends) {
      visits = new Map();
      ends = now() + MINUTE;
    }
    const count = (visits.get(visitor) ?? 0) + 1;
    visits.set(visitor, count);
    return count > most ? Math.ceil((ends - now()) / 1000) : 0;
  };
}

export const TOO_MANY_REQUESTS = 'Too many requests. Wait a minute, or run your own sandbox.';
