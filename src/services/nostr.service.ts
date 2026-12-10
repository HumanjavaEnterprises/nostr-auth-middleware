/**
 * @fileoverview Service for handling Nostr authentication operations
 */

import { NostrEvent, NostrProfile, VerificationResult, NostrAuthConfig } from '../types.js';
import {
  validateChallengeEvent,
  getChallengeTagValue,
  isEventBoundToOrigin,
  isValidPubkey,
  normalizeOrigin,
} from '../validators/event.validator.js';
import { createLogger } from '../utils/logger.js';
import { assertJwtSecret, generateJWT, verifyJWT, type SessionTokenPayload } from '../utils/jwt.utils.js';
import { createChallengeToken, deriveChallengeKey, parseChallengeToken } from '../utils/challenge-token.js';
import {
  MemoryNonceStore,
  NonceStoreFullError,
  VERIFY_BUSY_ERROR,
  SupabaseNonceStore,
  type ConsumedNonceStore,
  type SupabaseLike,
} from '../stores/nonce-store.js';

const logger = createLogger('NostrService');

const DEFAULT_EVENT_TIMEOUT_MS = 300000; // 5 minutes
const DEFAULT_JWT_EXPIRES_IN = '1h' as const;

/**
 * Lazily creates a supabase-js client from url + key. `@supabase/supabase-js` is an
 * OPTIONAL peer dependency and is only imported when this path is actually used.
 */
function lazySupabase(url: string, key: string): () => Promise<SupabaseLike> {
  let client: Promise<SupabaseLike> | undefined;
  return () => {
    // Variable specifier: keeps bundlers and tsc from requiring the optional peer.
    const specifier = '@supabase/supabase-js';
    client ??= (import(specifier) as Promise<{ createClient(u: string, k: string): unknown }>).then(
      (mod) => mod.createClient(url, key) as SupabaseLike,
      () => {
        throw new Error('supabaseUrl/supabaseKey need the optional peer dependency @supabase/supabase-js');
      }
    );
    return client;
  };
}

/** A nonce store that resolves its Supabase client on first use. */
class DeferredSupabaseNonceStore implements ConsumedNonceStore {
  private store?: Promise<SupabaseNonceStore>;
  constructor(private readonly getClient: () => Promise<SupabaseLike>) {}
  async consume(nonce: string, expiresAt: number): Promise<boolean> {
    this.store ??= this.getClient().then((c) => new SupabaseNonceStore(c));
    return (await this.store).consume(nonce, expiresAt);
  }
}

/**
 * Copies the event's fields once into a plain object, so later reads cannot observe
 * different values (getters, proxies). Only own data properties are used.
 */
function snapshotEvent(event: unknown): NostrEvent | null {
  if (!event || typeof event !== 'object') return null;
  const read = (key: string): unknown => {
    const d = Object.getOwnPropertyDescriptor(event, key);
    return d && 'value' in d ? d.value : undefined;
  };
  const tags = read('tags');
  if (!Array.isArray(tags)) return null;
  const copiedTags: string[][] = [];
  for (const tag of tags) {
    if (!Array.isArray(tag) || !tag.every((v) => typeof v === 'string')) return null;
    copiedTags.push([...tag]);
  }
  return {
    id: read('id') as string,
    pubkey: read('pubkey') as string,
    created_at: read('created_at') as number,
    kind: read('kind') as number,
    tags: copiedTags,
    content: read('content') as string,
    sig: read('sig') as string,
  };
}

export class NostrService {
  private readonly config: NostrAuthConfig;
  private readonly nonceStore: ConsumedNonceStore;
  private readonly ownsStore: boolean;
  private readonly getSupabase?: () => Promise<SupabaseLike>;
  private readonly expectedOrigins: string[];
  private readonly requireOriginTag: boolean;
  private readonly challengeKey: Buffer;
  private readonly challengePrefix: string;

  /**
   * @throws {Error} If `jwtSecret` is missing or shorter than 32 bytes, or if the origin
   *   binding is on (default) and `expectedOrigin` is missing/invalid.
   */
  constructor(config: NostrAuthConfig) {
    assertJwtSecret(config?.jwtSecret);

    this.config = {
      ...config,
      eventTimeoutMs: config.eventTimeoutMs || DEFAULT_EVENT_TIMEOUT_MS,
      jwtExpiresIn: config.jwtExpiresIn || DEFAULT_JWT_EXPIRES_IN,
    };
    this.challengeKey = deriveChallengeKey(config.jwtSecret);
    this.challengePrefix = config.challengePrefix || 'nostr-auth:';
    if (/[\s.]/.test(this.challengePrefix)) {
      throw new Error('challengePrefix must not contain whitespace or dots');
    }

    this.requireOriginTag = config.requireOriginTag !== false;
    const origins = config.expectedOrigin === undefined
      ? []
      : Array.isArray(config.expectedOrigin) ? config.expectedOrigin : [config.expectedOrigin];
    this.expectedOrigins = origins.map((o) => {
      const n = typeof o === 'string' ? normalizeOrigin(o) : null;
      if (!n) throw new Error(`Invalid expectedOrigin: ${String(o)}`);
      return n;
    });
    if (this.requireOriginTag && this.expectedOrigins.length === 0) {
      throw new Error(
        "expectedOrigin is required (e.g. 'https://app.example.com'): signed auth events must be bound " +
        'to this service with a [\'relay\', <origin>] tag. Set requireOriginTag: false to opt out.'
      );
    }

    if (config.supabase) {
      const client = config.supabase;
      this.getSupabase = async () => client;
    } else if (config.supabaseUrl && config.supabaseKey) {
      this.getSupabase = lazySupabase(config.supabaseUrl, config.supabaseKey);
    }

    if (config.nonceStore) {
      this.nonceStore = config.nonceStore;
      this.ownsStore = false;
    } else if (config.supabase) {
      this.nonceStore = new SupabaseNonceStore(config.supabase);
      this.ownsStore = true;
    } else if (this.getSupabase) {
      this.nonceStore = new DeferredSupabaseNonceStore(this.getSupabase);
      this.ownsStore = true;
    } else {
      this.nonceStore = new MemoryNonceStore({ maxEntries: config.maxConsumedNonces });
      this.ownsStore = true;
    }
  }

  /**
   * Releases the nonce store's timer (if this service created the store)
   */
  destroy(): void {
    if (this.ownsStore) {
      this.nonceStore.destroy?.();
    }
  }

  /**
   * Creates a stateless, HMAC-protected challenge for a public key. Nothing is stored,
   * so challenge requests cannot fill a store or cancel anyone's login.
   * @param {string} pubkey - 64-char lowercase hex public key
   * @returns {Promise<string>} Challenge string
   * @throws {Error} 'Invalid pubkey' for a malformed key
   */
  async createChallenge(pubkey: string): Promise<string> {
    if (!isValidPubkey(pubkey)) {
      throw new Error('Invalid pubkey');
    }
    return createChallengeToken(this.challengeKey, this.challengePrefix, pubkey, this.config.eventTimeoutMs);
  }

  /**
   * Verifies a signed challenge event and consumes its nonce (single use).
   * @param {NostrEvent} input - Signed event containing the challenge
   * @returns {Promise<VerificationResult>} Verification result
   */
  async verifyChallenge(input: NostrEvent): Promise<VerificationResult> {
    try {
      // Read every field exactly once; everything below uses this copy.
      const event = snapshotEvent(input);
      if (!event) {
        return { success: false, error: 'Invalid challenge event' };
      }

      // SECURITY: Enforce the full challenge-event contract before trusting the
      // event — correct kind (default 22242), a ['challenge', ...] tag, id/hash
      // integrity, valid signature, and a fresh timestamp.
      const expectedKind = this.config.customKind ?? 22242;
      const isValidChallengeEvent = await validateChallengeEvent(event, expectedKind);
      if (!isValidChallengeEvent) {
        return { success: false, error: 'Invalid challenge event' };
      }

      // SECURITY: the event must be bound to THIS service (NIP-42 ['relay', <origin>] tag),
      // so a challenge relayed by another site and signed there is not accepted here.
      if (this.requireOriginTag && !isEventBoundToOrigin(event, this.expectedOrigins)) {
        return { success: false, error: 'Event not bound to this origin' };
      }

      // The challenge must carry our MAC and be issued to the signing pubkey.
      const issued = parseChallengeToken(this.challengeKey, this.challengePrefix, getChallengeTagValue(event));
      if (!issued || issued.pubkey !== event.pubkey) {
        return { success: false, error: 'Challenge not found' };
      }
      if (issued.expiresAt <= Date.now()) {
        return { success: false, error: 'Challenge expired' };
      }

      // Atomic single use: of concurrent verifications only one records the nonce.
      let first: boolean;
      try {
        first = await this.nonceStore.consume(issued.nonce, issued.expiresAt);
      } catch (error) {
        if (error instanceof NonceStoreFullError) {
          return { success: false, error: VERIFY_BUSY_ERROR };
        }
        throw error;
      }
      if (!first) {
        return { success: false, error: 'Challenge not found' };
      }

      return {
        success: true,
        pubkey: event.pubkey
      };
    } catch (error) {
      logger.error('Error verifying challenge:', error);
      return {
        success: false,
        error: 'Internal verification error'
      };
    }
  }

  /**
   * Generates a session JWT for a verified public key
   * @param {string} pubkey - Public key to generate token for
   * @returns {Promise<string>} JWT token
   */
  async generateToken(pubkey: string): Promise<string> {
    const expiresIn = this.config.jwtExpiresIn as `${number}h` | `${number}m` | `${number}s` | `${number}d`;
    return generateJWT(pubkey, this.config.jwtSecret, expiresIn, {
      issuer: this.config.jwtIssuer,
      audience: this.config.jwtAudience,
    });
  }

  /**
   * Verifies a session JWT issued by this service (HS256 signature, exp, iss/aud if configured)
   * @param {string} token - The JWT
   * @returns {SessionTokenPayload} The verified payload
   * @throws {Error} 'Invalid JWT'
   */
  verifyToken(token: string): SessionTokenPayload {
    return verifyJWT(token, this.config.jwtSecret, {
      issuer: this.config.jwtIssuer,
      audience: this.config.jwtAudience,
    });
  }

  /**
   * Retrieves a user's profile from the Supabase `profiles` table (if Supabase is configured)
   * @param {string} pubkey - Public key to fetch profile for
   * @returns {Promise<NostrProfile | null>} User profile or null if not found
   */
  async getProfile(pubkey: string): Promise<NostrProfile | null> {
    if (!this.getSupabase || !isValidPubkey(pubkey)) {
      return null;
    }

    try {
      const supabase = await this.getSupabase();
      const { data, error } = await supabase
        .from('profiles')
        .select('*')
        .eq('pubkey', pubkey)
        .maybeSingle();

      if (error || !data) {
        return null;
      }

      return {
        id: data.id,
        pubkey: data.pubkey,
        name: data.name,
        about: data.about,
        picture: data.picture,
        created_at: data.created_at,
        updated_at: data.updated_at
      } as NostrProfile;
    } catch (error) {
      logger.error('Error fetching profile:', error);
      return null;
    }
  }
}
