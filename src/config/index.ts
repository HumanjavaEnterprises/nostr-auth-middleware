/**
 * @fileoverview Environment configuration for the bundled standalone server (`dist/{esm,cjs}/start.js`).
 *
 * This module is NOT part of the library API and has no import-time side effects:
 * nothing is read from `process.env` until `loadConfig()` is called. The library
 * classes (`NostrAuthMiddleware`, `NostrService`, ...) take their configuration in
 * code and never read the environment.
 * @module config
 */

import { getPublicKey } from '../utils/crypto.utils.js';
import { NostrConfig } from '../types/index.js';

/**
 * Interface for key pair configuration
 * @interface KeyConfig
 */
export interface KeyConfig {
  /** Private key in hex format */
  privateKey: string;
  /** Public key in hex format */
  publicKey: string;
}

/**
 * Builds the standalone server's configuration from `process.env`.
 *
 * The caller is responsible for loading any `.env` file first (the bundled server
 * uses Node's built-in `process.loadEnvFile()`); this function does not touch the
 * file system.
 *
 * The server key is taken from `SERVER_PRIVATE_KEY` only. It is never generated
 * and never written anywhere (pre-0.7 versions generated one and stored the private
 * key in plaintext in a Supabase `server_keys` table).
 *
 * @throws {Error} If `JWT_SECRET` or `AUTH_ORIGINS` is missing
 */
export async function loadConfig(): Promise<NostrConfig> {
  const jwtSecret = process.env.JWT_SECRET;
  if (!jwtSecret) {
    throw new Error('FATAL: JWT_SECRET environment variable is required');
  }

  const privateKey = process.env.SERVER_PRIVATE_KEY || undefined;
  if (privateKey && !/^[0-9a-f]{64}$/.test(privateKey)) {
    throw new Error('SERVER_PRIVATE_KEY must be 64 lowercase hex characters');
  }

  const origins = process.env.AUTH_ORIGINS?.split(',').map(s => s.trim()).filter(Boolean);
  if (!origins || origins.length === 0) {
    throw new Error('FATAL: AUTH_ORIGINS environment variable is required (the origin or comma-separated origins your users log in on)');
  }

  return {
    // Server config
    port: parseInt(process.env.PORT || '3002', 10),
    nodeEnv: process.env.NODE_ENV || 'development',
    // SECURITY: Do not default to '*' — require explicit CORS_ORIGINS configuration.
    corsOrigins: process.env.CORS_ORIGINS?.split(',') || undefined,
    security: {
      trustedProxies: process.env.TRUSTED_PROXIES?.split(',') || false,
      allowedIPs: process.env.ALLOWED_IPS?.split(',') || [],
      apiKeys: process.env.API_KEYS?.split(',') || [],
      rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000', 10),
      rateLimitMaxRequests: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '100', 10),
    },
    // Supabase config (optional; requires the optional peer @supabase/supabase-js)
    supabaseUrl: process.env.SUPABASE_URL,
    supabaseKey: process.env.SUPABASE_KEY,
    // Nostr config
    nostrRelays: process.env.NOSTR_RELAYS?.split(',') || [],
    privateKey,
    publicKey: privateKey ? getPublicKey(privateKey) : undefined,
    keyManagementMode: process.env.KEY_MANAGEMENT_MODE === 'production' ? 'production' : 'development',
    // Auth config
    jwtSecret,
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '1h',
    jwtIssuer: process.env.JWT_ISSUER || undefined,
    jwtAudience: process.env.JWT_AUDIENCE || undefined,
    expectedOrigin: origins,
    testMode: process.env.TEST_MODE === 'true',
    // Optional configs
    eventTimeoutMs: parseInt(process.env.EVENT_TIMEOUT_MS || '300000', 10),
    challengePrefix: process.env.CHALLENGE_PREFIX || 'nostr-auth:'
  };
}
