import { rateLimit, TOO_MANY_REQUESTS } from '@agentpe/client/rate-limit';
import { NextResponse, type NextRequest } from 'next/server';

const wait = rateLimit(process.env);
const MAX_BODY_BYTES = 64 * 1024;

/** Runs before every page and call, and keeps one visitor of a public shop from using it all up. */
export function proxy(request: NextRequest) {
  const seconds = wait((name) => request.headers.get(name));
  if (seconds) {
    const headers = { 'Retry-After': String(seconds) };
    return refuse(429, 'too_many_requests', TOO_MANY_REQUESTS, headers);
  }
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) {
    return refuse(413, 'too_large', 'The request is too large.');
  }
  return NextResponse.next();
}

export const config = { matcher: '/((?!_next/).*)' };

const refuse = (status: number, code: string, message: string, headers = {}) =>
  Response.json({ error: { code, message } }, { status, headers });
