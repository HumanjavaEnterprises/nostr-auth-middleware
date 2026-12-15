/**
 * @fileoverview Single-use storage for consumed challenge nonces.
 *
 * Challenges are stateless (see utils/challenge-token): issuing one stores nothing, so
 * nobody can fill a store or lock a user out by requesting challenges. A nonce is
 * written only when a correctly signed, origin-bound event for an unexpired challenge
 * is verified, and it is kept until the challenge expires.
 *
 * `consume()` must be atomic: when two callers race to consume the same nonce, exactly
 * one of them gets `true`. That is what makes a challenge single-use.
 * @module nonce-store
 */

/** Pluggable consumed-nonce storage. Implement this for Redis, SQL, KV, ... */
export interface ConsumedNonceStore {
  /**
   * Atomically records `nonce` as consumed until `expiresAt` (Unix ms).
   * Returns true if it was not consumed before, false if it was.
   * Throw `NonceStoreFullError` if it cannot be recorded (the login is refused).
   */
  consume(nonce: string, expiresAt: number): Promise<boolean>;
  /** Releases timers / connections. Optional. */
  destroy?(): void;
}

/** `VerificationResult.error` when the consumed-nonce store is full (HTTP 503). */
export const VERIFY_BUSY_ERROR = 'Too many recent logins, try again later';

/** Thrown when a nonce store is full of unexpired entries; the middleware answers 503. */
export class NonceStoreFullError extends Error {
  constructor(message = VERIFY_BUSY_ERROR) {
    super(message);
    this.name = 'NonceStoreFullError';
  }
}

export interface MemoryNonceStoreOptions {
  /** Maximum consumed nonces held (default 100000, roughly 15 MB). */
  maxEntries?: number;
  /** Sweep interval for expired nonces in ms (default 60000). The timer is unref()'d. */
  sweepIntervalMs?: number;
}

export const DEFAULT_MAX_CONSUMED_NONCES = 100000;

/**
 * Bounded in-memory store for ONE process. Several instances behind a load balancer
 * must share a store (Supabase or your own), otherwise each instance would accept the
 * same signed event once. Expired nonces are evicted by a background sweep and before
 * refusing; when the store is full of unexpired nonces, verifications (not challenge
 * requests) are refused until entries expire.
 */
export class MemoryNonceStore implements ConsumedNonceStore {
  private readonly entries = new Map<string, number>();
  private readonly maxEntries: number;
  private timer?: ReturnType<typeof setInterval>;

  constructor(options: MemoryNonceStoreOptions = {}) {
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_CONSUMED_NONCES;
    if (!(this.maxEntries > 0)) throw new Error('maxEntries must be positive');
    this.timer = setInterval(() => this.sweep(), options.sweepIntervalMs ?? 60000);
    this.timer.unref?.();
  }

  /** Number of nonces currently held. */
  get size(): number {
    return this.entries.size;
  }

  async consume(nonce: string, expiresAt: number): Promise<boolean> {
    const now = Date.now();
    const existing = this.entries.get(nonce);
    if (existing !== undefined && existing > now) return false;
    if (existing === undefined && this.entries.size >= this.maxEntries) {
      this.sweep(now);
      if (this.entries.size >= this.maxEntries) throw new NonceStoreFullError();
    }
    this.entries.set(nonce, expiresAt);
    return true;
  }

  destroy(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
    this.entries.clear();
  }

  private sweep(now: number = Date.now()): void {
    for (const [nonce, exp] of this.entries) {
      if (exp <= now) this.entries.delete(nonce);
    }
  }
}

/**
 * The subset of a supabase-js v2 client this package uses. Pass the object returned by
 * `createClient()` from `@supabase/supabase-js` (an optional peer dependency).
 */
export interface SupabaseLike {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  from(table: string): any;
}

export interface SupabaseNonceStoreOptions {
  /** Table name (default 'consumed_nonces') */
  table?: string;
  /** Minimum ms between expired-row sweeps (default 60000). */
  sweepIntervalMs?: number;
}

/**
 * Supabase / PostgREST store. Needs this table (the primary key is what makes a nonce
 * single-use across instances):
 *
 * ```sql
 * create table consumed_nonces (
 *   nonce      text primary key,
 *   expires_at bigint not null      -- Unix seconds
 * );
 * create index consumed_nonces_expires_at on consumed_nonces (expires_at);
 * ```
 *
 * `consume` is one INSERT: a unique violation (Postgres 23505) means already used.
 * Expired rows are deleted on write (at most once per `sweepIntervalMs` per instance).
 */
export class SupabaseNonceStore implements ConsumedNonceStore {
  private readonly table: string;
  private readonly sweepIntervalMs: number;
  private lastSweep = 0;

  constructor(private readonly client: SupabaseLike, options: SupabaseNonceStoreOptions = {}) {
    this.table = options.table ?? 'consumed_nonces';
    this.sweepIntervalMs = options.sweepIntervalMs ?? 60000;
  }

  async consume(nonce: string, expiresAt: number): Promise<boolean> {
    const now = Date.now();
    if (now - this.lastSweep >= this.sweepIntervalMs) {
      this.lastSweep = now;
      const swept = await this.client.from(this.table).delete().lt('expires_at', Math.floor(now / 1000));
      if (swept?.error) throw new Error(`Failed to sweep nonces: ${swept.error.message ?? swept.error}`);
    }
    const { error } = await this.client
      .from(this.table)
      .insert([{ nonce, expires_at: Math.ceil(expiresAt / 1000) }]);
    if (!error) return true;
    if (error.code === '23505') return false;
    throw new Error(`Failed to record nonce: ${error.message ?? error}`);
  }
}
