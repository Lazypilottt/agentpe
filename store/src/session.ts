import { cookies } from 'next/headers';
import { CART_COOKIE, shop } from './server.ts';
import type { Cart } from './shop.ts';

/** This browser's cart. Scripts on the page cannot read its ID, and other sites cannot use it. */
export async function browserCart(): Promise<Cart> {
  const jar = await cookies();
  const id = jar.get(CART_COOKIE)?.value;
  if (id && shop().has(id)) return shop().open(id);
  const cart = shop().open();
  const secure = process.env.STORE_URL?.startsWith('https:') ?? false;
  jar.set(CART_COOKIE, cart.id, { httpOnly: true, sameSite: 'lax', path: '/', secure });
  return cart;
}
