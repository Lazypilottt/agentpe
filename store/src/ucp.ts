import { sandboxTime, signingKey, userKeys, type PaymentAnswer } from '@agentpe/ap2';
import { SwitchError, type SwitchClient } from '@agentpe/client';
import { UcpShop, type Business, type Payments, type PlacedOrder } from '@agentpe/ucp';
import type { JWK } from 'jose';
import { ShopError, type Order, type Shop } from './shop.ts';

export interface UcpSetup {
  shop: Shop;
  client: SwitchClient;
  /** Where the shop is, without a slash at the end. */
  website: string;
  /** The service that checks AP2 payment mandates. Without it, the shop does not offer AP2. */
  ap2?: { url: string; merchantKey: string };
  key?: JWK;
  platforms?: string[];
}

/** Puts the shop behind UCP: the same products, prices, stock and orders as every other door. */
export async function createUcpShop({ shop, client, website, ap2, key, platforms }: UcpSetup) {
  const business: Business = {
    seller: { id: shop.vpa, name: 'Demo Grocer', website },
    fill: (cartId, lines) => {
      const cart = shop.open(cartId);
      shop.setItems(cart, lines);
      return Promise.resolve(cart.id);
    },
    quote: async (cartId) => {
      const cart = shop.open(cartId);
      // This checkout has no step for choosing a slot, so the first free one is taken.
      const slots = await shop.slots();
      const slot = slots.find(({ id }) => id === cart.slot) ?? slots[0]!;
      cart.slot = slot.id;
      const view = shop.view(cart);
      return {
        lines: view.items.map(({ product_id, name, price_paise, quantity }) => ({
          id: product_id,
          title: name,
          price: price_paise,
          quantity,
        })),
        subtotal: view.subtotal_paise,
        discount: view.discount_paise,
        delivery: view.delivery_fee_paise,
        total: view.total_paise,
        arrives: `Delivery: ${slot.label}.`,
      };
    },
    buy: async (cartId, expectedTotal, take) =>
      placed(
        await shop.checkout(shop.open(cartId), {
          expectedTotal,
          payBy: 'ucp',
          take: async ({ id }) => {
            const refusal = await take(id).catch(refusedBySwitch);
            if (refusal) throw new ShopError(refusal.code, refusal.message);
          },
        }),
      ),
    order: async (id) => placed(await shop.refresh(shop.order(id))),
    orderUrl: (id) => `${website}/orders/${id}`,
  };

  const payments: Payments = {
    findKey: userKeys(client),
    now: () => sandboxTime(client),
    redeem: (token, amount_paise, client_ref) =>
      client.pay('/payment-tokens/redeem', { token, amount_paise, client_ref }, client_ref),
    ...(ap2 && {
      mandate: async (request) => {
        const response = await fetch(`${ap2.url}/ap2/payments`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${ap2.merchantKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(request),
          signal: AbortSignal.timeout(15_000),
        });
        if (response.status >= 500) throw new Error(`The AP2 service said HTTP ${response.status}`);
        return (await response.json()) as PaymentAnswer;
      },
    }),
  };
  return new UcpShop({
    business,
    payments,
    signer: await signingKey(key),
    ...(platforms && { platforms }),
  });
}

const placed = ({ id, status, problem }: Order): PlacedOrder => ({ id, status, problem });

/** A clear no from the switch, such as an unknown token. Anything else may still have gone through. */
function refusedBySwitch(error: unknown) {
  if (!(error instanceof SwitchError) || error.failure.code === 'bad_response') throw error;
  return { code: 'payment_failed', message: error.failure.message };
}
