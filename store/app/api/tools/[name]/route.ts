import { shop } from '../../../../src/server.ts';
import { browserCart } from '../../../../src/session.ts';
import { runTool } from '../../../../src/tools.ts';

/** Runs one of the shop's tools for this browser's cart. */
export async function POST(request: Request, { params }: { params: Promise<{ name: string }> }) {
  // Other sites cannot send this type without permission, which this shop never gives.
  if (!request.headers.get('content-type')?.startsWith('application/json')) {
    return Response.json(
      { error: { code: 'invalid_request', message: 'Send JSON.' } },
      { status: 415 },
    );
  }
  const input: unknown = await request.json().catch(() => undefined);
  const { name } = await params;
  return Response.json(await runTool(shop(), await browserCart(), name, input));
}
