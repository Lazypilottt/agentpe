import { SdJwtInstance } from '@sd-jwt/core';
import { importJWK, type JWK } from 'jose';
import type { z } from 'zod';
import type { PublicKey } from './claims.ts';

/**
 * AP2 mandates are SD-JWTs. The user signs the open mandate, which names the agent's key. The
 * agent then signs the closed mandate with that key and binds it to the open one by its hash.
 * On the wire the two are joined by `~~`. The signing itself is left to @sd-jwt/core and WebCrypto.
 */

/** AP2's codes for a mandate that cannot be accepted. */
export type MandateErrorCode =
  'invalid_credential' | 'invalid_mandate' | 'expired_mandate' | 'unresolved_constraint';

export class MandateError extends Error {
  readonly code: MandateErrorCode;

  constructor(code: MandateErrorCode, message: string) {
    super(message);
    this.name = 'MandateError';
    this.code = code;
  }
}

const ECDSA = { name: 'ECDSA', hash: 'SHA-256' } as const;
/** How far two clocks may differ, as in the AP2 SDK. */
const SKEW_SECONDS = 300;

const digest = async (data: string | ArrayBuffer) =>
  new Uint8Array(
    await crypto.subtle.digest('SHA-256', typeof data === 'string' ? Buffer.from(data) : data),
  );

/** SHA-256 in base64url: how AP2 refers to a mandate or a checkout. */
export const hashOf = async (text: string) => Buffer.from(await digest(text)).toString('base64url');

const sdJwt = (extra: ConstructorParameters<typeof SdJwtInstance>[0]) =>
  new SdJwtInstance({ hasher: digest, hashAlg: 'sha-256', signAlg: 'ES256', ...extra });

async function sign(key: JWK, header: object, claims: object, content: object): Promise<string> {
  const privateKey = (await importJWK(key, 'ES256')) as CryptoKey;
  const issuer = sdJwt({
    signer: async (data) =>
      Buffer.from(await crypto.subtle.sign(ECDSA, privateKey, Buffer.from(data))).toString(
        'base64url',
      ),
    saltGenerator: () =>
      Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('base64url'),
  });
  return issuer.issue(
    { ...claims, delegate_payload: [content] },
    { delegate_payload: { _sd: [0] } } as never,
    { header: { ...header, ...(key.kid && { kid: key.kid }) } },
  );
}

/** Signs an open mandate with the user's key. */
export const signOpenMandate = (key: JWK, content: object) =>
  sign(key, { typ: 'example+sd-jwt' }, {}, content);

/** Signs a closed mandate with the agent's key and joins it to the open mandate it relies on. */
export async function signClosedMandate(
  key: JWK,
  open: string,
  content: object,
  to: { audience: string; nonce: string; now?: number },
): Promise<string> {
  const closed = await sign(
    key,
    { typ: 'kb+sd-jwt' },
    {
      iat: to.now ?? Math.floor(Date.now() / 1000),
      aud: to.audience,
      nonce: to.nonce,
      sd_hash: await hashOf(open),
    },
    content,
  );
  return `${open.slice(0, -1)}~~${closed}`;
}

interface Hop {
  header: Record<string, unknown>;
  claims: Record<string, unknown>;
  content: Record<string, unknown>;
}

async function openHop(token: string, key: JWK, now: number, who: string): Promise<Hop> {
  const publicKey = (await importJWK(key, 'ES256')) as CryptoKey;
  const reader = sdJwt({
    verifier: (data, signature) =>
      crypto.subtle.verify(
        ECDSA,
        publicKey,
        Buffer.from(signature, 'base64url'),
        Buffer.from(data),
      ),
  });
  const result = await reader
    .verify(token, {
      currentDate: now,
      skewSeconds: SKEW_SECONDS,
      allowedIssuerAlgorithms: ['ES256'],
    })
    .catch(() => {
      throw new MandateError('invalid_credential', `${who} signature or contents are not valid.`);
    });
  const claims = result.payload as Record<string, unknown>;
  const items = claims['delegate_payload'];
  if (!Array.isArray(items) || items.length !== 1 || typeof items[0] !== 'object' || !items[0]) {
    throw new MandateError('invalid_mandate', `${who} does not carry exactly one mandate.`);
  }
  return { header: result.header ?? {}, claims, content: items[0] as Record<string, unknown> };
}

function parse<T extends z.ZodType>(shape: T, content: unknown, who: string): z.infer<T> {
  const parsed = shape.safeParse(content);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const where = issue?.path.join('.') ?? '';
  // A limit we do not know could be one that forbids this payment, so it is never skipped.
  const code = where.startsWith('constraints') ? 'unresolved_constraint' : 'invalid_mandate';
  throw new MandateError(code, `${who} is not usable: ${where} ${issue?.message ?? ''}`.trim());
}

function checkTimes(content: { iat?: number | undefined; exp?: number | undefined }, now: number) {
  if (content.exp !== undefined && now > content.exp + SKEW_SECONDS) {
    throw new MandateError('expired_mandate', 'The mandate has expired.');
  }
  if (content.iat !== undefined && content.iat > now + SKEW_SECONDS) {
    throw new MandateError('invalid_mandate', 'The mandate was issued in the future.');
  }
}

/** Finds a user's public key by its ID. Returns undefined when nobody has that key. */
export type FindKey = (kid: string) => Promise<PublicKey | undefined>;

export interface OpenMandate<T> {
  content: T;
  /** How a closed mandate or a payment refers to this mandate. */
  hash: string;
  /** Which of the user's keys signed it. */
  kid: string;
}

/** Checks a mandate that a user signed for an agent. */
export async function readOpenMandate<T extends z.ZodType>(
  token: string,
  shape: T,
  findKey: FindKey,
  now: number,
): Promise<OpenMandate<z.infer<T>>> {
  const kid = keyId(token);
  const key = await findKey(kid);
  if (!key) {
    throw new MandateError('invalid_credential', "The open mandate is not signed by a user's key.");
  }
  const { content } = await openHop(token, key, now, "The open mandate's");
  const parsed = parse(shape, content, 'The open mandate');
  checkTimes(parsed as { iat?: number; exp?: number }, now);
  return { content: parsed, hash: await hashOf(token), kid };
}

function keyId(token: string): string {
  try {
    const header = JSON.parse(
      Buffer.from(token.split('.', 1)[0] ?? '', 'base64url').toString(),
    ) as { kid?: unknown };
    if (typeof header.kid === 'string') return header.kid;
  } catch {
    throw new MandateError('invalid_credential', 'The mandate could not be read.');
  }
  throw new MandateError('invalid_credential', 'The open mandate does not name the key it uses.');
}

export interface Shapes<Open extends z.ZodType, Closed extends z.ZodType> {
  open: Open;
  closed: Closed;
}

export interface MandateChain<Open, Closed> {
  open: OpenMandate<Open>;
  closed: Closed;
  /** What a receipt refers to. */
  closedHash: string;
}

/**
 * Checks an open mandate and the closed mandate an agent made from it: the user's signature, the
 * agent's signature with the key the user named, the link between the two, who it is for, and when.
 * The closed mandate must be addressed to the shop and carry the checkout's ID as its nonce.
 * Whether it keeps to the user's limits is a separate question; see constraints.ts.
 */
export async function readMandateChain<Open extends z.ZodType, Closed extends z.ZodType>(
  chain: string,
  shapes: Shapes<Open, Closed>,
  findKey: FindKey,
  expected: { audience: string; nonce: string; now: number },
): Promise<MandateChain<z.infer<Open>, z.infer<Closed>>> {
  const parts = chain.split('~~');
  const [first, last] = parts;
  if (parts.length !== 2 || !first || !last) {
    throw new MandateError(
      'invalid_mandate',
      "Send the user's open mandate and one closed mandate that the agent made from it.",
    );
  }
  const openToken = `${first}~`;
  const open = await readOpenMandate(openToken, shapes.open, findKey, expected.now);
  const agentKey = (open.content as { cnf: { jwk: PublicKey } }).cnf.jwk;
  const hop = await openHop(last, agentKey, expected.now, "The closed mandate's");

  const problem = (text: string) => new MandateError('invalid_mandate', text);
  if (hop.header['typ'] !== 'kb+sd-jwt') throw problem('The closed mandate has the wrong type.');
  if (hop.claims['sd_hash'] !== open.hash) {
    throw problem('The closed mandate was made from a different open mandate.');
  }
  if (hop.claims['aud'] !== expected.audience) {
    throw problem('The closed mandate is addressed to someone else.');
  }
  if (hop.claims['nonce'] !== expected.nonce) {
    throw problem('The closed mandate answers a different request.');
  }
  if ('cnf' in hop.content) throw problem('The closed mandate may not name another agent.');
  const closed = parse(shapes.closed, hop.content, 'The closed mandate');
  checkTimes(closed as { iat?: number; exp?: number }, expected.now);
  return { open, closed, closedHash: await hashOf(last) };
}
