/**
 * Core type definitions for Nostr authentication
 */

import type { ConsumedNonceStore, SupabaseLike } from './stores/nonce-store.js';

/**
 * Base Nostr event interface
 */
export interface NostrEvent {
  id?: string;
  pubkey?: string;
  created_at: number;
  kind: number;
  tags: string[][];
  content: string;
  sig?: string;
}

/**
 * Public key details interface
 */
export interface PublicKeyDetails {
  key: string;
  algorithm: string;
  format: string;
}

/**
 * Type for JWT expiration time format
 * @example
 * const expiresIn: JWTExpiresIn = '24h'; // 24 hours
 * const expiresIn: JWTExpiresIn = '30m'; // 30 minutes
 * const expiresIn: JWTExpiresIn = '7d';  // 7 days
 */
export type JWTExpiresIn = `${number}h` | `${number}m` | `${number}s` | `${number}d`;

/**
 * Configuration interface for Nostr authentication middleware
 */
export interface NostrAuthConfig {
  // Required properties
  jwtSecret: string;
  jwtExpiresIn: JWTExpiresIn;
  eventTimeoutMs: number;
  keyManagementMode: 'development' | 'production';

  // Optional properties with defaults
  port?: number;
  nodeEnv?: string;
  corsOrigin?: string;
  corsCredentials?: boolean;
  challengePrefix?: string;
  testMode?: boolean;
  logLevel?: string;
  supabaseUrl?: string;
  supabaseKey?: string;
  privateKey?: string;
  publicKey?: string | PublicKeyDetails;
  customKind?: number;
  jwtExpiry?: number;
  challengeTemplate?: string;
  timeout?: number;

  /**
   * Origin(s) of this service, e.g. 'https://app.example.com'. A signed auth event is
   * accepted only if it carries a ['relay', <url>] tag (NIP-42 semantics) whose origin
   * is one of these. Required while `requireOriginTag` is on (the default).
   */
  expectedOrigin?: string | string[];
  /**
   * Require the ['relay', <origin>] binding tag (default: true). Setting this to false
   * restores the pre-0.7 behaviour, where a challenge relayed by another site is valid.
   */
  requireOriginTag?: boolean;
  /** JWT `iss` claim: set on issued tokens and required by verifyToken() */
  jwtIssuer?: string;
  /** JWT `aud` claim: set on issued tokens and required by verifyToken() */
  jwtAudience?: string;
  /**
   * Where consumed challenge nonces are recorded (challenges themselves are stateless).
   * Defaults to a bounded in-memory store (one process only), or to a Supabase store
   * when `supabase` (or `supabaseUrl` + `supabaseKey`) is given. Several instances
   * must share one store.
   */
  nonceStore?: ConsumedNonceStore;
  /** A supabase-js v2 client (from the optional peer @supabase/supabase-js) */
  supabase?: SupabaseLike;
  /** In-memory nonce store: maximum consumed nonces held (default 100000) */
  maxConsumedNonces?: number;
}

/**
 * Challenge interface for Nostr authentication
 */
export interface NostrChallenge {
  id: string;
  pubkey: string;
  challenge: string;
  event?: NostrEvent;
  created_at: number;
  expires_at: number;
}

/**
 * Profile interface for Nostr users
 */
export interface NostrProfile {
  id: string;
  pubkey: string;
  name?: string;
  about?: string;
  picture?: string;
  created_at: number;
  updated_at: number;
}

/**
 * Enrollment interface for Nostr users
 */
export interface NostrEnrollment {
  id: string;
  pubkey: string;
  profile: NostrProfile;
  challenge?: string;
  status: 'pending' | 'completed' | 'failed';
  created_at: number;
  updated_at: number;
}

/**
 * Result interface for verification operations
 */
export interface VerificationResult {
  success: boolean;
  error?: string;
  pubkey?: string;
  data?: Record<string, unknown>;
}

// ─── NIP-46 Types ───────────────────────────────────────────────────────────

/**
 * Configuration for client-side NIP-46 authentication
 */
export interface Nip46AuthConfig {
  /** bunker:// URI (if provided, remotePubkey/relays/secret are extracted from it) */
  bunkerUri?: string;
  /** Remote signer's public key (hex) — alternative to bunkerUri */
  remotePubkey?: string;
  /** Relay URLs for NIP-46 communication */
  relays?: string[];
  /** Connection secret */
  secret?: string;
  /** Custom kind for challenge events (default: 22242) */
  customKind?: number;
  /** Timeout in ms for remote signer responses (default: 30000) */
  timeout?: number;
  /** Server URL for challenge/verify endpoints */
  serverUrl?: string;
  /** Requested permissions (comma-separated) */
  permissions?: string;
  /**
   * Origin of the service being logged in to, sent in the ['relay', <origin>] tag the
   * server checks. Default: the page origin (`window.location`),
   * or the origin of an absolute `serverUrl` outside a browser.
   */
  origin?: string;
}

/**
 * Configuration for server-side NIP-46 signer middleware
 */
export interface Nip46SignerConfig {
  /** Signer's secret key (hex) */
  signerSecretKey: string;
  /** Signer's public key (hex) — derived from signerSecretKey if not provided */
  signerPubkey?: string;
  /** Expected connection secret (compared in constant time) */
  secret?: string;
  /**
   * Approval callback for `connect`; the client is authenticated only if it returns
   * true. Called after any `secret` check passes. With no `secret`, this is the gate.
   */
  onConnect?: (clientPubkey: string, params: string[]) => boolean | Promise<boolean>;
  /**
   * Accept ANY `connect` when neither `secret` nor `onConnect` is set. Dangerous;
   * default false. Without one of the three the constructor throws (fail closed).
   */
  allowOpenConnect?: boolean;
  /**
   * Let the connect `secret` be used by more than one client (default false: the first
   * successful connect consumes it, as NIP-46 intends).
   */
  reusableSecret?: boolean;
  /** Reject request events older/newer than this many seconds (default 300). */
  requestMaxAgeSeconds?: number;
  /** Maximum remembered request ids for replay protection (default 10000). */
  maxSeenRequests?: number;
  /** Relay URLs to advertise */
  relays: string[];
  /** Require connect handshake before other methods (default: true) */
  requireAuth?: boolean;
  /** Session timeout in ms (default: 3600000 = 1 hour) */
  sessionTimeoutMs?: number;
}

/**
 * Result of a NIP-46 authentication flow
 */
export interface Nip46AuthResult {
  /** Authenticated user's public key (hex) */
  pubkey: string;
  /** The signed challenge event */
  signedEvent: NostrEvent;
  /** Session info (clientPubkey, remotePubkey) */
  sessionInfo: { clientPubkey: string; remotePubkey: string };
  /** Timestamp of authentication */
  timestamp: number;
  /** JWT issued by the server's /verify endpoint on success (if returned) */
  token?: string;
}

// Extend Window interface to include Nostr
declare global {
  interface Window {
    nostr?: {
      getPublicKey(): Promise<string>;
      signEvent(event: NostrEvent): Promise<NostrEvent>;
      getRelays?(): Promise<{ [url: string]: { read: boolean; write: boolean; } }>;
      nip04?: {
        encrypt(pubkey: string, plaintext: string): Promise<string>;
        decrypt(pubkey: string, ciphertext: string): Promise<string>;
      };
    };
  }
}
