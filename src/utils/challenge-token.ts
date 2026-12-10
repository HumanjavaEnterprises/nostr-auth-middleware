/**
 * @fileoverview Stateless login challenges.
 *
 * A challenge is `<prefix> <base64url(payload)>.<base64url(HMAC-SHA256(key, prefix + ' ' + base64url(payload)))>`
 * with payload `{ v: 1, pk, iat, exp, n }` (pubkey, issued-at and expiry in Unix ms, 16-byte
 * random nonce). The HMAC key is derived from the JWT secret with a distinct label, so a
 * challenge can never be confused with a JWT. Issuing a challenge stores nothing; the
 * nonce is recorded only when a correctly signed event consumes it.
 * @module challenge-token
 */

import crypto from 'crypto';

const KEY_LABEL = 'nostr-auth-middleware/challenge/v1';

/** Decoded challenge payload. Times are Unix milliseconds. */
export interface ChallengePayload {
  /** 64-hex pubkey the challenge was issued to */
  pubkey: string;
  issuedAt: number;
  expiresAt: number;
  /** 32-hex random nonce (the single-use key) */
  nonce: string;
}

/** Derives the challenge MAC key from the JWT secret (domain-separated). */
export function deriveChallengeKey(jwtSecret: string): Buffer {
  return crypto.createHmac('sha256', jwtSecret).update(KEY_LABEL).digest();
}

function mac(key: Buffer, signedPart: string): Buffer {
  return crypto.createHmac('sha256', key).update(signedPart).digest();
}

/** Creates a challenge string for `pubkey` valid for `ttlMs`. */
export function createChallengeToken(key: Buffer, prefix: string, pubkey: string, ttlMs: number, now = Date.now()): string {
  const payload = { v: 1, pk: pubkey, iat: now, exp: now + ttlMs, n: crypto.randomBytes(16).toString('hex') };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const signedPart = `${prefix} ${body}`;
  return `${signedPart}.${mac(key, signedPart).toString('base64url')}`;
}

/**
 * Checks a challenge string's MAC (constant time) and shape. Does NOT check expiry or
 * the pubkey binding; the caller does. Returns null for anything not issued by `key`.
 */
export function parseChallengeToken(key: Buffer, prefix: string, challenge: unknown): ChallengePayload | null {
  if (typeof challenge !== 'string' || challenge.length > 1024) return null;
  const dot = challenge.lastIndexOf('.');
  if (dot < 0) return null;
  const signedPart = challenge.slice(0, dot);
  const tag = challenge.slice(dot + 1);
  if (!signedPart.startsWith(`${prefix} `) || !/^[A-Za-z0-9_-]{43}$/.test(tag)) return null;
  const expected = mac(key, signedPart);
  const given = Buffer.from(tag, 'base64url');
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return null;

  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(signedPart.slice(prefix.length + 1), 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  const p = payload as Record<string, unknown>;
  if (
    !p || typeof p !== 'object' || p.v !== 1 ||
    typeof p.pk !== 'string' || !/^[0-9a-f]{64}$/.test(p.pk) ||
    typeof p.iat !== 'number' || typeof p.exp !== 'number' ||
    typeof p.n !== 'string' || !/^[0-9a-f]{32}$/.test(p.n)
  ) {
    return null;
  }
  return { pubkey: p.pk, issuedAt: p.iat, expiresAt: p.exp, nonce: p.n };
}
