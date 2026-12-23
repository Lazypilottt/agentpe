import type { Approval, Clock, SwitchClient } from '@agentpe/client';
import { SignJWT, exportJWK, generateKeyPair } from 'jose';

let key: Promise<{ id: string; privateKey: CryptoKey; token: string }> | undefined;

/**
 * This page's signing key. It is made here, cannot be exported, and is gone when the page closes.
 * The switch learns only the public half.
 */
function deviceKey(client: SwitchClient, token: string) {
  const made = key?.then((k) => (k.token === token ? k : undefined)) ?? Promise.resolve(undefined);
  key = made.then(async (existing) => {
    if (existing) return existing;
    const { publicKey, privateKey } = await generateKeyPair('ES256');
    const { x, y } = await exportJWK(publicKey);
    const { id } = await client.post<{ id: string }>('/me/device-keys', { x, y });
    return { id, privateKey, token };
  });
  key.catch(() => (key = undefined));
  return key;
}

/** Proof that the user tapped approve just now, for this payee and amount only. */
export async function signUserAction(
  client: SwitchClient,
  session: { token: string; userId: string },
  approval: Approval,
): Promise<string> {
  const { id, privateKey } = await deviceKey(client, session.token);
  const clock = await client.get<Clock>('/sim/clock');
  const now = Math.floor(Date.parse(clock.now) / 1000);
  return new SignJWT({
    delegation_id: approval.delegation_id,
    payee_vpa: approval.payee_vpa,
    max_amount_paise: approval.amount_paise,
  })
    .setProtectedHeader({ alg: 'ES256', kid: id })
    .setAudience('agentpe-switch')
    .setSubject(session.userId)
    .setJti(crypto.randomUUID())
    .setIssuedAt(now)
    .setExpirationTime(now + 120)
    .sign(privateKey);
}
