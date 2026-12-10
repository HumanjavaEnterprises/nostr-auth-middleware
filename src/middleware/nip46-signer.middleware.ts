/**
 * Express middleware for NIP-46 remote signing
 * Accepts incoming NIP-46 requests, dispatches to consumer-provided handlers,
 * and returns encrypted responses.
 */

import { Request, Response, NextFunction, Router } from 'express';
import type { Nip46SignerConfig } from '../types.js';
import { createLogger } from '../utils/logger.js';
import {
  unwrapRequest,
  wrapResponse,
  handleSignerRequest,
  createBunkerURI,
  createRequestFilter,
  createResponse,
} from 'nostr-crypto-utils/nip46';
import { TtlSet } from '../utils/ttl-set.js';
import { getPublicKeySync } from 'nostr-crypto-utils';
import type {
  Nip46SignerHandlers,
  Nip46HandleOptions,
  SignedNostrEvent,
} from 'nostr-crypto-utils';

// Re-export for consumer convenience
export type { Nip46SignerHandlers };

const logger = createLogger('Nip46SignerMiddleware');

const DEFAULT_SESSION_TIMEOUT_MS = 3600000; // 1 hour

export class Nip46SignerMiddleware {
  private readonly router: Router;
  private readonly config: Required<Pick<Nip46SignerConfig, 'signerSecretKey' | 'signerPubkey' | 'relays' | 'requireAuth' | 'sessionTimeoutMs'>> &
    Pick<Nip46SignerConfig, 'secret' | 'onConnect' | 'allowOpenConnect' | 'reusableSecret'> & { requestMaxAgeSeconds: number };
  private readonly handlers: Nip46SignerHandlers;
  private readonly authenticatedClients = new Set<string>();
  private readonly sessionTimestamps = new Map<string, number>();
  /** Connect secrets already consumed (one-time unless `reusableSecret`). */
  private readonly usedSecrets = new Set<string>();
  /** Replay cache of `<client pubkey>:<request id>`, bounded by size and age. */
  private readonly seenIds: TtlSet;
  private cleanupInterval: ReturnType<typeof setInterval> | null = null;

  constructor(config: Nip46SignerConfig, handlers: Nip46SignerHandlers) {
    if (!config?.signerSecretKey || !/^[0-9a-f]{64}$/.test(config.signerSecretKey)) {
      throw new Error('signerSecretKey is required (64 lowercase hex characters)');
    }
    if (!config.relays?.length) {
      throw new Error('At least one relay is required');
    }
    if (config.onConnect !== undefined && typeof config.onConnect !== 'function') {
      throw new Error('onConnect must be a function');
    }
    // Fail closed: `connect` must be gated by a secret and/or an approval callback,
    // unless the caller explicitly opts in to accepting any client.
    if (!config.secret && !config.onConnect && config.allowOpenConnect !== true) {
      throw new Error(
        'NIP-46 signer needs a connection `secret` and/or an `onConnect` approval callback ' +
        '(or `allowOpenConnect: true` to accept any client, which is dangerous)'
      );
    }

    // Derive pubkey from secret key if not provided
    const signerPubkey: string = config.signerPubkey || getPublicKeySync(config.signerSecretKey);

    this.config = {
      signerSecretKey: config.signerSecretKey,
      signerPubkey,
      relays: config.relays,
      secret: config.secret,
      onConnect: config.onConnect,
      allowOpenConnect: config.allowOpenConnect === true,
      reusableSecret: config.reusableSecret === true,
      requestMaxAgeSeconds: config.requestMaxAgeSeconds ?? 300,
      requireAuth: config.requireAuth !== false,
      sessionTimeoutMs: config.sessionTimeoutMs || DEFAULT_SESSION_TIMEOUT_MS,
    };

    // Remember ids for twice the accepted clock window, so a replay is either seen or too old.
    this.seenIds = new TtlSet(this.config.requestMaxAgeSeconds * 2000, config.maxSeenRequests ?? 10000);
    this.handlers = handlers;
    this.router = Router();
    this.setupRoutes();
    this.startCleanup();
  }

  private setupRoutes(): void {
    this.router.post('/request', this.handleRequest.bind(this));
    this.router.get('/info', this.handleInfo.bind(this));
  }

  /**
   * Handle incoming NIP-46 request (kind 24133 event)
   */
  async handleRequest(req: Request, res: Response, next: NextFunction): Promise<void> {
    try {
      const event = (req.body as { event?: SignedNostrEvent } | undefined)?.event;
      if (!event || typeof event !== 'object') {
        res.status(400).json({ error: 'Missing event' });
        return;
      }

      if (event.kind !== 24133) {
        res.status(400).json({ error: 'Expected kind 24133 event' });
        return;
      }

      // Unwrap the encrypted request
      let unwrapped;
      try {
        // Signature + freshness checked, and a repeated (pubkey, request id) refused.
        unwrapped = unwrapRequest(event, this.config.signerSecretKey, {
          seenIds: this.seenIds,
          maxAgeSeconds: this.config.requestMaxAgeSeconds,
        });
      } catch {
        res.status(400).json({ error: 'Failed to decrypt request' });
        return;
      }

      const { request, clientPubkey, conversationKey } = unwrapped;

      // Build handle options
      const opts: Nip46HandleOptions = { signerPubkey: this.config.signerPubkey };
      if (this.config.secret) {
        opts.secret = this.config.secret;
        if (!this.config.reusableSecret) opts.usedSecrets = this.usedSecrets;
      }
      if (this.config.onConnect) {
        opts.onConnect = this.config.onConnect;
      }
      if (this.config.allowOpenConnect) {
        opts.allowOpenConnect = true;
      }
      if (this.config.requireAuth) {
        opts.authenticatedClients = this.authenticatedClients;
      }

      // Dispatch to handlers
      const result = await handleSignerRequest(request, clientPubkey, this.handlers, opts);

      // One-time secret: claim it synchronously; a concurrent connect that also passed
      // the check (e.g. while an async onConnect ran) loses and is not authenticated.
      if (result.consumedSecret && !this.config.reusableSecret) {
        if (this.usedSecrets.has(result.consumedSecret)) {
          result.response = createResponse(request.id, undefined, 'secret already used');
          delete result.newlyAuthenticated;
        } else {
          this.usedSecrets.add(result.consumedSecret);
        }
      }

      // Track newly authenticated clients
      if (result.newlyAuthenticated) {
        this.authenticatedClients.add(result.newlyAuthenticated);
        this.sessionTimestamps.set(result.newlyAuthenticated, Date.now());
      }

      // Update session timestamp for authenticated requests
      if (this.authenticatedClients.has(clientPubkey)) {
        this.sessionTimestamps.set(clientPubkey, Date.now());
      }

      // Wrap response
      const responseEvent = await wrapResponse(
        result.response,
        this.config.signerSecretKey,
        this.config.signerPubkey,
        clientPubkey,
        conversationKey
      );

      res.json({ event: responseEvent });
    } catch (error) {
      logger.error('Error handling NIP-46 request:', { error: error instanceof Error ? error.message : String(error) });
      next(error);
    }
  }

  /**
   * Return signer metadata
   */
  handleInfo(_req: Request, res: Response): void {
    res.json({
      pubkey: this.config.signerPubkey,
      relays: this.config.relays,
      supportedMethods: [
        'connect', 'ping', 'get_public_key', 'sign_event',
        'nip04_encrypt', 'nip04_decrypt',
        'nip44_encrypt', 'nip44_decrypt',
        'get_relays',
      ],
    });
  }

  /**
   * Returns the bunker:// URI (including the connect secret) for the OPERATOR to hand to
   * one client out of band (QR code, password manager, ...). It is deliberately not
   * served over HTTP: anyone holding it can connect.
   */
  getBunkerUri(): string {
    return createBunkerURI(this.config.signerPubkey, this.config.relays, this.config.secret);
  }

  /**
   * Get the request filter for subscribing to incoming NIP-46 events
   */
  getRequestFilter(since?: number): { kinds: number[]; '#p': string[]; since?: number } {
    return createRequestFilter(this.config.signerPubkey, since);
  }

  /**
   * Get the Express router
   */
  getRouter(): Router {
    return this.router;
  }

  /**
   * Clean up resources
   */
  destroy(): void {
    if (this.cleanupInterval) {
      clearInterval(this.cleanupInterval);
      this.cleanupInterval = null;
    }
    this.authenticatedClients.clear();
    this.sessionTimestamps.clear();
    this.seenIds.clear();
  }

  /**
   * Start periodic cleanup of expired sessions
   */
  private startCleanup(): void {
    this.cleanupInterval = setInterval(() => {
      const now = Date.now();
      this.seenIds.sweep(now);
      for (const [pubkey, timestamp] of this.sessionTimestamps) {
        if (now - timestamp > this.config.sessionTimeoutMs) {
          this.authenticatedClients.delete(pubkey);
          this.sessionTimestamps.delete(pubkey);
        }
      }
    }, 60000); // Check every minute
    this.cleanupInterval.unref?.();
  }
}
