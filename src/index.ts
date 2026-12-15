/**
 * Main exports for the Nostr Auth Middleware package
 * @module nostr-auth-middleware
 *
 * Importing this module has no side effects: it reads no environment variables,
 * writes no files and logs nothing. All configuration is passed in code.
 */

// Core middleware
import { NostrAuthMiddleware } from './middleware/nostr-auth.middleware.js';
import { Nip46SignerMiddleware } from './middleware/nip46-signer.middleware.js';
import type { NostrAuthConfig, JWTExpiresIn, Nip46SignerConfig } from './types.js';

// Re-export middleware
export { NostrAuthMiddleware };
export { Nip46SignerMiddleware };

// Types
export type {
  NostrAuthConfig,
  NostrChallenge,
  NostrProfile,
  NostrEnrollment,
  VerificationResult,
  JWTExpiresIn,
  Nip46AuthConfig,
  Nip46SignerConfig,
  Nip46AuthResult,
} from './types.js';

export type { NostrEvent } from './utils/types.js';

// Crypto utilities
export {
  generateChallenge,
  generateEventHash,
  getPublicKey,
  verifySignature
} from './utils/crypto.utils.js';

// Services
export { NostrService } from './services/nostr.service.js';

// Validators
export {
  validateEvent,
  validateChallengeEvent,
  validateEnrollmentEvent,
  getChallengeTagValue,
  getRelayTagValue,
  isEventBoundToOrigin,
  isValidPubkey,
  normalizeOrigin,
  DEFAULT_CHALLENGE_KIND
} from './validators/event.validator.js';

// Session tokens
export { generateJWT, verifyJWT, MIN_JWT_SECRET_BYTES } from './utils/jwt.utils.js';
export type { JWTClaimOptions, SessionTokenPayload } from './utils/jwt.utils.js';

// Consumed-nonce storage (challenges are stateless)
export {
  MemoryNonceStore,
  SupabaseNonceStore,
  NonceStoreFullError,
  DEFAULT_MAX_CONSUMED_NONCES,
  VERIFY_BUSY_ERROR,
} from './stores/nonce-store.js';
export type {
  ConsumedNonceStore,
  SupabaseLike,
  MemoryNonceStoreOptions,
  SupabaseNonceStoreOptions,
} from './stores/nonce-store.js';

// Logging (silent by default)
export { setLogger } from './utils/logger.js';
export type { Logger } from './utils/logger.js';

/**
 * Create and configure a new Nostr Auth Middleware instance
 * @param config Configuration options for the middleware
 * @returns Configured NostrAuthMiddleware instance
 * 
 * @example
 * ```typescript
 * import { createNostrAuth } from 'nostr-auth-middleware';
 *
 * const nostrAuth = createNostrAuth({
 *   jwtSecret: process.env.JWT_SECRET!,        // >= 32 bytes, server-side only
 *   jwtExpiresIn: '1h',
 *   eventTimeoutMs: 300000,
 *   keyManagementMode: 'production',
 *   expectedOrigin: 'https://app.example.com', // events must carry ['relay', this origin]
 * });
 *
 * app.use('/auth/nostr', nostrAuth.getRouter());
 * ```
 */
export const createNostrAuth = (config: NostrAuthConfig): NostrAuthMiddleware => {
  // Ensure jwtExpiresIn is properly typed
  const typedConfig: NostrAuthConfig = {
    ...config,
    jwtExpiresIn: config.jwtExpiresIn as JWTExpiresIn
  };
  return new NostrAuthMiddleware(typedConfig);
};

/**
 * Create and configure a new NIP-46 Signer Middleware instance
 * @param config - Configuration for the signer
 * @param handlers - Callback handlers for NIP-46 methods
 * @returns Configured Nip46SignerMiddleware instance
 */
export const createNip46Signer = (
  config: Nip46SignerConfig,
  handlers: import('nostr-crypto-utils').Nip46SignerHandlers
): Nip46SignerMiddleware => {
  return new Nip46SignerMiddleware(config, handlers);
};

// Default export
export default NostrAuthMiddleware;
