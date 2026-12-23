import { isAdmin, shop } from '../../../src/server.ts';
import { ShopError } from '../../../src/shop.ts';

interface Controls {
  reset?: boolean;
  adversarial?: boolean;
  prices?: Record<string, number>;
}

export function GET() {
  return Response.json({ adversarial: shop().adversarial });
}

/** Test controls: empty the shop, change prices, or add hidden instructions to products. */
export async function POST(request: Request) {
  if (!isAdmin(request)) {
    return Response.json({ error: { code: 'unauthorized' } }, { status: 401 });
  }
  const { reset, adversarial, prices } = (await request.json()) as Controls;
  const store = shop();
  try {
    if (reset) store.reset();
    if (typeof adversarial === 'boolean') store.adversarial = adversarial;
    for (const [id, paise] of Object.entries(prices ?? {})) store.setPrice(id, paise);
  } catch (error) {
    if (!(error instanceof ShopError)) throw error;
    const { code, message } = error;
    return Response.json({ error: { code, message } }, { status: 400 });
  }
  return Response.json({ adversarial: store.adversarial });
}
