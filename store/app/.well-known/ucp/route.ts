import { ucp } from '../../../src/server.ts';

export const dynamic = 'force-dynamic';

/** Tells UCP agents what this shop can do and where. */
export async function GET(request: Request) {
  return (await ucp()).handle(request);
}
