import { isFromSwitch, shop } from '../../../../src/server.ts';
import { ShopError } from '../../../../src/shop.ts';

/** A notice from the switch. It only says that something changed; the shop then asks what. */
export async function POST(request: Request) {
  const body = await request.text();
  if (!isFromSwitch(request.headers.get('agentpe-signature'), body)) {
    return new Response(null, { status: 401 });
  }
  const { data } = JSON.parse(body) as { data?: { client_ref?: string } };
  try {
    if (data?.client_ref) await shop().refresh(shop().order(data.client_ref));
  } catch (error) {
    // Not every payment is for an order here. Any other failure makes the switch try again.
    if (!(error instanceof ShopError)) throw error;
  }
  return new Response(null, { status: 204 });
}
