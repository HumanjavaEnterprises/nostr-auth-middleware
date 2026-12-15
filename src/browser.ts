/**
 * Browser / client entry point: `import { NostrBrowserAuth } from 'nostr-auth-middleware/browser'`.
 *
 * Contains ONLY client code (NIP-07 and NIP-46 login helpers). No server code
 * (express, jsonwebtoken, Supabase), no environment reads, no JWT secret: the session
 * JWT is issued and verified by your server, never in the browser.
 */

export { NostrBrowserAuth } from './browser/nostr-browser-auth.js';
export type { NostrBrowserConfig } from './browser/nostr-browser-auth.js';
export { Nip46AuthHandler } from './browser/nip46-auth-handler.js';
export type { Nip46Transport } from './browser/nip46-auth-handler.js';
export type { NostrEvent, Nip46AuthConfig, Nip46AuthResult } from './types.js';
