/**
 * @fileoverview JSON Web Token (JWT) utilities for authentication
 * Session tokens are HS256 JWTs carrying `{ pubkey, sub, jti, iat, exp[, iss, aud] }`.
 * @module jwt-utils
 */

import crypto from 'crypto';
import jwt from 'jsonwebtoken';

/**
 * Type for JWT expiration time format
 * @example
 * const expiresIn: JWTExpiresIn = '24h'; // 24 hours
 * const expiresIn: JWTExpiresIn = '30m'; // 30 minutes
 * const expiresIn: JWTExpiresIn = '7d';  // 7 days
 */
type JWTExpiresIn = `${number}h` | `${number}m` | `${number}s` | `${number}d`;

/** Minimum JWT secret length in bytes (HS256 key should be at least the hash size). */
export const MIN_JWT_SECRET_BYTES = 32;

/** Optional claims bound into / required from a session token. */
export interface JWTClaimOptions {
  /** `iss` claim: set on sign, required on verify */
  issuer?: string;
  /** `aud` claim: set on sign, required on verify */
  audience?: string;
}

/** Verified session token payload. */
export interface SessionTokenPayload {
  pubkey: string;
  sub: string;
  jti?: string;
  iat: number;
  exp: number;
  iss?: string;
  aud?: string | string[];
}

/**
 * Throws unless `secret` is a string of at least MIN_JWT_SECRET_BYTES bytes (UTF-8).
 * There is no default secret: a missing or short secret is a configuration error.
 * @param {unknown} secret - The configured JWT secret
 */
export function assertJwtSecret(secret: unknown): asserts secret is string {
  if (typeof secret !== 'string' || secret.length === 0) {
    throw new Error('jwtSecret is required (no default secret is provided)');
  }
  if (Buffer.byteLength(secret, 'utf8') < MIN_JWT_SECRET_BYTES) {
    throw new Error(`jwtSecret must be at least ${MIN_JWT_SECRET_BYTES} bytes long`);
  }
}

/**
 * Generates an HS256 session JWT for a public key.
 * @param {string} pubkey - 64-char hex Nostr public key
 * @param {string} secret - Signing secret (>= 32 bytes)
 * @param {JWTExpiresIn} expiresIn - Token lifetime (e.g. '1h')
 * @param {JWTClaimOptions} [options] - Optional `iss` / `aud`
 * @returns {string} The signed token
 */
export function generateJWT(
  pubkey: string,
  secret: string,
  expiresIn: JWTExpiresIn,
  options: JWTClaimOptions = {}
): string {
  assertJwtSecret(secret);
  return jwt.sign({ pubkey }, secret, {
    expiresIn,
    algorithm: 'HS256',
    subject: pubkey,
    jwtid: crypto.randomBytes(16).toString('hex'),
    ...(options.issuer ? { issuer: options.issuer } : {}),
    ...(options.audience ? { audience: options.audience } : {}),
  });
}

/**
 * Verifies a session JWT: HS256 signature (no other algorithm accepted), `exp` present
 * and not passed, `iss` / `aud` when configured, and a 64-hex `pubkey` claim.
 * @param {string} token - The JWT
 * @param {string} secret - The signing secret
 * @param {JWTClaimOptions} [options] - Required `iss` / `aud`
 * @returns {SessionTokenPayload} The verified payload
 * @throws {Error} 'Invalid JWT' on any failure
 */
export function verifyJWT(token: string, secret: string, options: JWTClaimOptions = {}): SessionTokenPayload {
  assertJwtSecret(secret);
  let decoded: unknown;
  try {
    decoded = jwt.verify(token, secret, {
      algorithms: ['HS256'],
      ...(options.issuer ? { issuer: options.issuer } : {}),
      ...(options.audience ? { audience: options.audience } : {}),
    });
  } catch {
    throw new Error('Invalid JWT');
  }
  const payload = decoded as Partial<SessionTokenPayload> | string;
  if (
    typeof payload !== 'object' ||
    payload === null ||
    typeof payload.exp !== 'number' ||
    typeof payload.pubkey !== 'string' ||
    !/^[0-9a-f]{64}$/.test(payload.pubkey) ||
    (payload.sub !== undefined && payload.sub !== payload.pubkey)
  ) {
    throw new Error('Invalid JWT');
  }
  return payload as SessionTokenPayload;
}
