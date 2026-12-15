# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

- Minimum Node.js is now 24.24.0 (Node security release 2026-12-07); CI tests Node 24 and 26.

## [0.7.0] - 2026-12-09

Fixes from the 2026-11-10 external review. The core challenge check (kind 22242,
challenge tag, id recomputed, signature, time window, single use, HS256) is unchanged
and covered by new end-to-end tests against a real express server.

### Breaking
- **Node.js 22.12 or newer is required** (`engines`). Node 20 is past end of life. CI now runs on Node 22, 24 and 26.
- **The standalone server starts from `dist/esm/start.js`** (or `dist/cjs/start.js`), not
  `server.js`. `node dist/esm/server.js` now exits without listening: `server.js` only exports
  `start()` and has no side effects on import. Replace `node dist/esm/server.js` with
  `node dist/esm/start.js`; `ecosystem.config.cjs` and `npm run dev` already use it.
- **The standalone server requires `AUTH_ORIGINS`** (the origin or comma-separated origins
  your users log in on). Without it `start.js` exits 1 with
  "FATAL: AUTH_ORIGINS environment variable is required". It also exits 1, naming the port,
  when the port is in use (it used to log "running" and exit 0), and SIGTERM / SIGINT now
  close the server and exit 0. Its `/auth/nostr` routes need `X-API-Key` matching `API_KEYS`
  (unchanged, now documented).
- **Signed auth events must be bound to your origin.** New option `expectedOrigin`
  (string or list). `/verify` refuses an event without a `['relay', <origin>]` tag
  (NIP-42 semantics) whose origin matches. The constructor throws if `expectedOrigin`
  is missing. Opt out with `requireOriginTag: false` (old behaviour). The bundled
  `NostrBrowserAuth` / `Nip46AuthHandler` add the tag (page origin, or `origin` option).
- **`jwtSecret` must be at least 32 bytes**; there is no default secret.
- **`config` export removed** from the package entry. Importing the package no longer
  reads `process.env` or throws without `JWT_SECRET`. Pass all configuration in code.
- **`nostr-auth-middleware/browser` is client-only ESM** (`NostrBrowserAuth`,
  `Nip46AuthHandler` + types); it no longer re-exports the server API. The IIFE build
  moved to the `nostr-auth-middleware/browser.min.js` subpath; the top-level `browser`
  field is gone.
- **`verifySession(token)` verifies a session JWT** (signature, `exp`, alg, `iss`/`aud`).
  It used to take a pubkey and return `true` for any 64-hex string on the server.
- **Logging is silent by default and never writes files.** winston (and its
  `error.log` / `combined.log` in the working directory) is gone. Use `setLogger(console)`
  or any `debug/info/warn/error` logger.
- **Challenges are stateless.** A challenge is `<prefix> <base64url payload>.<HMAC>` with
  payload `{pubkey, iat, exp, nonce}`, MAC'd under a key derived from `jwtSecret`
  (`HMAC(jwtSecret, 'nostr-auth-middleware/challenge/v1')`). Issuing stores nothing, so
  requesting challenges can no longer exhaust a quota, lock a user out or cancel a pending
  login. Single use is enforced by recording the nonce in a **`ConsumedNonceStore`**
  (`consume(nonce, expiresAt) → boolean`, atomic) when a valid event is verified. This
  replaces the `challenges` table / pending-challenge store: `challengeStore`,
  `maxChallenges`, `maxChallengesPerPubkey`, `ChallengeStore`, `MemoryChallengeStore`,
  `SupabaseChallengeStore` and `ChallengeLimitError` are removed; use `nonceStore`,
  `maxConsumedNonces`, `MemoryNonceStore`, `SupabaseNonceStore` (table `consumed_nonces`,
  primary key `nonce`), `NonceStoreFullError`. The memory store is per process: several
  instances must share a store. A full memory store refuses `/verify` with 503, never
  `/challenge`. Changing `jwtSecret` invalidates outstanding challenges.
- **Pubkey must be 64 lowercase hex** (`/challenge/:pubkey` answers 400).
- **`GET /bunker-uri` removed from the NIP-46 router** (it served the connect secret to
  anyone). The operator gets it from `signer.getBunkerUri()` and delivers it out of band.
- **NIP-46 connect secret is one-time by default** (first successful `connect` consumes
  it; `reusableSecret: true` opts out), and request events are replay-protected
  (signature + `requestMaxAgeSeconds` 300 + bounded seen-id cache `maxSeenRequests`).
- **`Nip46SignerMiddleware` fails closed on `connect`** (follows nostr-crypto-utils
  0.10): it needs `secret` and/or an `onConnect(clientPubkey, params)` callback; the
  constructor throws without one unless `allowOpenConnect: true`. `signerSecretKey`
  must be 64 lowercase hex.
- **`@supabase/supabase-js` is an optional peer dependency.** Pass a client as
  `supabase`, or install it to keep using `supabaseUrl` + `supabaseKey`.
- Standalone server `loadConfig()` no longer loads `.env` itself, never generates a
  server key and never stores a private key in Supabase (`server_keys`).
- Requires Node >= 20 and `nostr-crypto-utils` ^0.10.0.

### Security
- Single use is atomic in both stores (memory: synchronous check-and-set; Supabase: one
  INSERT against the primary key). 50 concurrent `/verify` calls with one event give
  exactly one JWT. Supabase `{ error }` results are checked; expired rows are deleted on
  write.
- `verifyChallenge` reads the event's own data properties once into a plain copy, so a
  getter cannot change `pubkey` after the signature check.
- `POST /verify` and `POST /nip46/request` answer 400 (not 500) when the body is missing or
  was not parsed as JSON.
- Standalone server: the per-IP rate limiter is built after `.env` is loaded (it ignored
  `RATE_LIMIT_*` from `.env` before).
- Session JWTs carry `sub` and a random `jti`; optional `iss` / `aud` (`jwtIssuer`,
  `jwtAudience`). `verifyJWT` (now exported) pins HS256 and requires `exp`.
- The NIP-46 signer passes `signerPubkey` to the connect check.

### Fixed
- NIP-46 signer works in ESM when `signerPubkey` is omitted (bare `require` removed).
- Cleanup timers are `unref()`'d and no longer keep the process alive.

### Added
- `ConsumedNonceStore` interface, `MemoryNonceStore`, `SupabaseNonceStore`,
  `NonceStoreFullError`, `VERIFY_BUSY_ERROR`, `Nip46SignerMiddleware.getBunkerUri()`,
  `verifyToken()` / `destroy()` on `NostrAuthMiddleware`,
  `isEventBoundToOrigin`, `getRelayTagValue`, `isValidPubkey`, `normalizeOrigin`,
  `setLogger`, `generateJWT` / `verifyJWT` exports.

### Packaging
- Tarball ships only `dist` JS + `.d.ts`, README, LICENSE, CHANGELOG, SECURITY.md (no
  source maps, docs, examples). `dist/cjs/package.json` marks the CommonJS build. Added `license`,
  `sideEffects: false`, `exports["./package.json"]`.
- Removed runtime deps `winston`, `dotenv`, `@types/jsonwebtoken` (now dev).
- README rewritten to the real API; it no longer suggests a JWT secret in a Vite env var.
- Importing `dist/esm/server.js` or `dist/cjs/server.js` does nothing (no `.env` read, no
  listen, no `process.exit`). The server starts only from the explicit entry
  `dist/{esm,cjs}/start.js` (not reachable through `exports`; listed in `sideEffects`), so it
  works the same under node, pm2 (fork or cluster) and `--stack-trace-limit=0`.
- `ecosystem.config.cjs` points at `dist/esm/start.js` (the old `dist/src/server.js` did not
  exist) and drops `node_args` flags that do nothing on Node >= 20. `SERVER_PRIVATE_KEY` is
  still read from the environment only.
- Standalone server default `CHALLENGE_PREFIX` is now `nostr-auth:`, the same as the library
  default (was `nostr:auth:`). Set `CHALLENGE_PREFIX` to keep the old value.
- README: the NIP-46 signer example uses an allow-list in `onConnect`; it says to use a
  separate jwtSecret per service and points to SECURITY.md for dependency status.
- Tests: the 10k-request and 50-concurrent-verify HTTP tests use one bounded keep-alive
  agent (fresh sockets exhausted local ports on macOS); a test proves importing the built
  server file with `JWT_SECRET` unset neither exits nor listens.

## [0.6.1] - 2026-12-07

### Fixed
- Importing the package no longer throws when `JWT_SECRET` is unset. The check now runs
  when the secret is first used (`config.jwtSecret`), with the same FATAL error, so the
  package can be loaded by tools, tests and apps that configure it later.

### Security
- Removed the built-in test placeholder secret. A server started with `NODE_ENV=test`
  and no `JWT_SECRET` used to sign tokens with a known string; it now refuses like any
  other start without a secret.
- nostr-crypto-utils updated to ^0.9.1.

- Development tools updated (vitest 5).

### Documentation
- The README no longer suggests putting the JWT secret in Vite or Create React App
  variables, which would ship it to every visitor's browser.

### Build
- The build clears `dist` first and writes `dist/cjs/package.json` itself, so `require()`
  works from a clean build (it used to rely on a file left over from an older build).

## [0.6.0] - 2026-07-17

### Security
- **CRITICAL — account-takeover / auth-bypass fixed.** `NostrService.verifyChallenge`
  never bound the signed event to the issued challenge. The Supabase branch only ran a
  generic signature/timestamp check and then looked up *any* pending challenge for the
  pubkey — it never compared the signed challenge, never checked the event kind, and
  never checked the challenge tag. An attacker could request a challenge for a victim's
  pubkey, grab **any** recently-signed public event from that victim off a relay (e.g. a
  kind-1 note within the freshness window), POST it to `/verify`, and receive a valid JWT
  for the victim — full account takeover with no access to the victim's key. Verification
  now enforces the full challenge-event contract (kind 22242, a `['challenge', nonce]`
  tag, event-id/hash integrity, valid signature, fresh timestamp) via `validateChallengeEvent`,
  and binds the signed event to the exact issued challenge nonce in **both** the in-memory
  and Supabase storage branches before deleting the row and returning success.
- **`generateChallenge()` no longer replayable.** The exported helper used the (public,
  constant) pubkey as the challenge value with fixed content, providing zero freshness.
  It now generates a cryptographically-random 32-byte nonce in the `['challenge', nonce]`
  tag, binds the target pubkey via a separate `['p', pubkey]` tag, and returns the nonce
  alongside the signed event so callers can enforce single-use.

### Fixed
- In-memory challenge verification matched the raw stored challenge against the templated
  event `content`, so the bundled `NostrBrowserAuth` / `Nip46AuthHandler` clients could
  **never** authenticate in the default (no-Supabase) deployment ("Challenge not found").
  Both branches now match on the canonical `['challenge', nonce]` tag.
- `verifyChallenge` accepted any event kind — a non-challenge event (kind 1/0, DM, ...)
  signed by the target was treated as a valid response. Kind 22242 (or configured
  `customKind`) is now enforced on the verification path.
- `generateEventHash()` returned a Promise while being typed `string`, so every event-id
  integrity check (`validateChallengeEvent` / `validateEnrollmentEvent`) compared a Promise
  against a string and **always** reported a hash mismatch. It is now `async` and awaited.
- Client/server HTTP method mismatch: clients fetch `GET /challenge/:pubkey` but the router
  only registered `POST`. `GET` is now registered (POST kept for compatibility).
- Supabase `createChallenge` never cleared prior rows and `verifyChallenge` used `.single()`,
  so a second challenge request (reload/retry/double-click) left multiple rows and locked
  the user out. Prior rows are now cleared on issue, and lookup uses
  `.order().limit(1).maybeSingle()`.
- `Nip46AuthHandler.authenticate()` discarded the server-issued JWT; it now parses the
  `/verify` response body and returns `token` (added to `Nip46AuthResult`).
- `validateEvent` rejected validly-signed events with empty `content` (spec-legal per
  NIP-01) as "Missing required fields"; it now only requires `content` to be a string.

### Changed (breaking)
- Challenge/verification contract standardized on the `['challenge', nonce]` tag. Clients
  MUST sign a kind-22242 event carrying `['challenge', <issued challenge>]`; events whose
  id is not the canonical hash, whose kind is not 22242, or which are not bound to the
  issued challenge are now rejected.
- `generateChallenge()` return type changed from `Promise<NostrEvent>` to
  `Promise<{ event: NostrEvent; challenge: string }>`.
- `generateEventHash()` is now `async` (`Promise<string>`) and must be awaited.

### Added
- End-to-end tests that run `createChallenge -> construct/sign the exact client event ->
  verifyChallenge` with real crypto and **no** NostrService mock, for both the in-memory
  and stubbed-Supabase branches (happy path, account-takeover rejection, nonce uniqueness,
  replay rejection, tamper/lockout).
- Exported `getChallengeTagValue()` and `DEFAULT_CHALLENGE_KIND` (the canonical contract).

## [0.5.0] - 2026-03-08

### Added
- **NIP-46 Remote Signer Support** — full client and server-side NIP-46 authentication
- `Nip46SignerMiddleware` — Express middleware that acts as a NIP-46 signer
  - `POST /request` — receive and respond to kind 24133 events
  - `GET /info` — signer metadata (pubkey, relays, supported methods)
  - `GET /bunker-uri` — generate bunker:// connection URI
  - In-memory session tracking with configurable timeout and periodic cleanup
- `Nip46AuthHandler` — browser-side handler for authenticating via remote signers (bunkers)
  - Transport-agnostic via `Nip46Transport` interface (consumer provides relay I/O)
  - `connect()` / `authenticate()` / `validateSession()` / `destroy()` lifecycle
- `createNip46Signer()` factory function (mirrors `createNostrAuth()` pattern)
- New types: `Nip46AuthConfig`, `Nip46SignerConfig`, `Nip46AuthResult`
- `nostr-crypto-utils/nip46` subpath module declaration in type definitions
- esbuild alias for `nostr-crypto-utils/nip46` in browser bundle
- 25 new tests (13 signer middleware, 12 auth handler)
- Updated documentation: README, API reference, authentication flow, browser auth guide

### Changed
- `nostr-crypto-utils` dependency upgraded from ^0.6.0 to ^0.7.0

## [0.4.0] - 2026-03-06

### Changed
- Migrated build system from webpack to esbuild
- Upgraded to Noble 2.0 (`@noble/curves` ^2.0.1, `@noble/hashes` ^2.0.1)
- Upgraded to vitest 4, ESLint 10
- Zero production vulnerabilities

## [0.3.5] - 2025-02-19

### Changed
- Updated dependencies to latest within major versions

## [0.3.4] - 2025-02-09

### Added
- Session verification support for browser environments
- TypeScript definitions for window.nostr interface
- Improved error handling for session verification

### Changed
- Enhanced browser compatibility checks
- Better error messages for session-related operations

## [0.3.3] - 2025-02-01

### Added
- JWT secret validation at startup

## [0.3.2] - 2025-01-25

### Added
- Comprehensive JWT configuration and browser compatibility documentation

## [0.3.1] - 2025-01-20

### Changed
- Included documentation in npm package

## [0.3.0] - 2025-01-15

### Changed
- Major codebase improvements and documentation updates
- Removed Node.js 16.x support, upgraded GitHub Actions to v4
- Prepared for npm publish

## [0.2.6] - 2024-01-09

### Added
- New TypeScript interfaces in `interfaces/nostr.interface.ts` for better type safety
- More comprehensive event validation with detailed error messages

### Changed
- Improved event validation with stricter type checking
- Better error handling and logging in event validator
- Updated to use latest crypto utilities

## [0.2.5] - 2023-12-08

### Changed
- Updated to use published versions of nostr-crypto-utils and nostr-nsec-seedphrase
- Updated key generation to use new generateKeyPairWithSeed function

## [0.2.3] - 2023-12-06

### Added
- Comprehensive test suite with 94.8% coverage
- Tests for challenge generation and verification
- Tests for profile fetching
- Tests for enrollment and verification
- Tests for error handling
- Tests for router integration

### Changed
- Updated README with testing documentation
- Improved error handling in middleware
- Enhanced TypeScript type safety

## [0.2.2] - 2023-12-01

### Added
- Initial implementation of Nostr authentication middleware
- NIP-07 compatible authentication
- Secure user enrollment with Nostr
- Comprehensive event validation
- Advanced cryptographic operations
- Supabase integration for data persistence
- JWT-based session management
