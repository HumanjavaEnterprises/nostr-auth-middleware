# Nostr Auth Middleware

Express middleware for "log in with Nostr": the server issues a one-time challenge, the
user signs it with a NIP-07 browser extension or a NIP-46 remote signer, and the server
returns a session JWT. It also includes an Express NIP-46 signer endpoint.

- Server entry: `nostr-auth-middleware` (ESM and CommonJS, needs `express` as a peer).
- Client entry: `nostr-auth-middleware/browser` (ESM, no server code).
- Script-tag build: `nostr-auth-middleware/browser.min.js` (global `NostrAuthMiddleware`).

Importing the package has no side effects: it reads no environment variables, writes no
files and logs nothing. Everything is configured in code.

## Requirements

- Node.js >= 24.24
- `express` 4 or 5 (peer dependency)
- Optional: `@supabase/supabase-js` 2.x, only if you store challenges in Supabase

```bash
npm install nostr-auth-middleware express
```

## How the login works

1. The client asks `GET /challenge/:pubkey` (pubkey = 64 lowercase hex characters). The
   challenge is stateless: it carries the pubkey, an expiry and a random nonce, protected
   by an HMAC under a key derived from `jwtSecret`. Issuing one stores nothing.
2. The client signs a **kind 22242** event with these tags:
   - `['challenge', <challenge>]`, the challenge from step 1;
   - `['relay', <origin>]`, the origin of the site the user is logging in to (NIP-42 style).
3. The client POSTs `{ event }` to `/verify`. The server checks the kind, the challenge tag,
   the event id, the signature, the timestamp (-300 s / +60 s), and that the `relay` tag's
   origin is one of its `expectedOrigin` values, then checks the challenge's HMAC, expiry and
   pubkey. Finally it records the nonce as consumed (single use) and returns
   `{ success: true, pubkey, token }`.

Because issuing a challenge stores nothing, requesting challenges (for your pubkey or for
millions of random ones) cannot use up a quota, lock anyone out or cancel a login in
progress. Only a correctly signed, origin-bound event for an unexpired challenge writes to
the consumed-nonce store. If an event carries several `relay` or `challenge` tags, the
first one is used. Changing `jwtSecret` invalidates all outstanding challenges.

## Server

```js
import express from 'express';
import { NostrAuthMiddleware } from 'nostr-auth-middleware';

const auth = new NostrAuthMiddleware({
  jwtSecret: process.env.JWT_SECRET,          // required, at least 32 bytes, server-side only
  jwtExpiresIn: '1h',
  eventTimeoutMs: 300000,                     // challenge lifetime (5 min)
  keyManagementMode: 'production',
  expectedOrigin: 'https://app.example.com',  // the site your users log in on
});

const app = express();
app.use(express.json());
app.use('/auth/nostr', auth.getRouter());
// GET  /auth/nostr/challenge/:pubkey   -> { challenge }        (400 bad pubkey)
// POST /auth/nostr/verify  { event }   -> { success, pubkey, token }; 400 no event, 401 refused,
//                                         503 consumed-nonce store full
// GET  /auth/nostr/profile/:pubkey     -> profile (Supabase only) or 404

// Protect your own routes with the issued token
app.get('/me', (req, res) => {
  const token = (req.headers.authorization || '').replace(/^Bearer /, '');
  try {
    const { pubkey } = auth.verifyToken(token);   // HS256 signature, exp, iss/aud if set
    res.json({ pubkey });
  } catch {
    res.status(401).json({ error: 'Invalid token' });
  }
});
```

The constructor throws if `jwtSecret` is missing or shorter than 32 bytes (there is no
default secret), or if `expectedOrigin` is missing. Call `auth.destroy()` on shutdown.

### Options

| Option | Default | Meaning |
| --- | --- | --- |
| `jwtSecret` | required | HMAC secret for session JWTs, >= 32 bytes. Never ship it to a browser. Use a separate jwtSecret per service. |
| `jwtExpiresIn` | `'1h'` | Token lifetime (`'30m'`, `'1h'`, `'7d'`, ...). |
| `jwtIssuer`, `jwtAudience` | none | Set `iss` / `aud` on tokens and require them in `verifyToken`. |
| `expectedOrigin` | required | Origin or list of origins accepted in the event's `['relay', ...]` tag. |
| `requireOriginTag` | `true` | `false` turns the origin check off (not recommended). |
| `eventTimeoutMs` | `300000` | Challenge lifetime. |
| `customKind` | `22242` | Event kind of the signed challenge. |
| `challengePrefix` | `'nostr-auth:'` | Text before the random part of the challenge. |
| `nonceStore` | in-memory | Your own `ConsumedNonceStore` (Redis, SQL, KV, ...). |
| `maxConsumedNonces` | `100000` | In-memory nonce store size. When full of unexpired nonces, `/verify` answers 503. |
| `supabase` | none | A supabase-js client: consumed nonces go in the `consumed_nonces` table. |

Session tokens are HS256 JWTs with `{ pubkey, sub, jti, iat, exp }` (+ `iss` / `aud` when
set). `auth.verifySession(token)` returns `true` / `false`; `verifyJWT(token, secret, { issuer, audience })`
is exported for code that does not hold the middleware instance.

### Single use: the consumed-nonce store

The default store is in memory, bounded (`maxConsumedNonces`), and valid for ONE process:
expired nonces are evicted, and when it is full of unexpired ones, verifications (never
challenge requests) are refused with 503 until entries expire. Run several instances, or
restart within a challenge's lifetime and still want replay protection? Then all instances
must share a store: Supabase, or your own `ConsumedNonceStore` whose
`consume(nonce, expiresAt)` atomically returns `true` the first time and `false` after.

```js
import { createClient } from '@supabase/supabase-js';
import { NostrAuthMiddleware } from 'nostr-auth-middleware';

const auth = new NostrAuthMiddleware({
  jwtSecret: process.env.JWT_SECRET,
  jwtExpiresIn: '1h',
  eventTimeoutMs: 300000,
  keyManagementMode: 'production',
  expectedOrigin: 'https://app.example.com',
  supabase: createClient(process.env.SUPABASE_URL, process.env.SUPABASE_KEY),
});
```

Required table (the primary key is what makes a nonce single-use across instances):

```sql
create table consumed_nonces (
  nonce      text primary key,
  expires_at bigint not null      -- Unix seconds
);
create index consumed_nonces_expires_at on consumed_nonces (expires_at);
```

A nonce is consumed with one `INSERT` (a unique violation means "already used"). Expired
rows are deleted on write, at most once a minute per instance, so the table stays bounded
by the logins of the last `eventTimeoutMs`.

### Logging

The library logs nothing by default. To see its logs, pass any logger with
`debug/info/warn/error` methods:

```js
import { setLogger } from 'nostr-auth-middleware';
setLogger(console);
```

## Browser (NIP-07 extension)

```js
import { NostrBrowserAuth } from 'nostr-auth-middleware/browser';

const client = new NostrBrowserAuth({ serverUrl: 'https://app.example.com/auth/nostr' });
const { signedEvent } = await client.authenticate();   // asks the extension to sign

const res = await fetch('https://app.example.com/auth/nostr/verify', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ event: signedEvent }),
});
const { token } = await res.json();
```

`authenticate()` puts the page origin (`window.location`) in the `['relay', ...]` tag. Pass
`origin` to the constructor to set it explicitly. The browser never sees the JWT secret.

Script tag:

```html
<script src="https://unpkg.com/nostr-auth-middleware/dist/browser/nostr-auth-middleware.min.js"></script>
<script>
  const client = new NostrAuthMiddleware.NostrBrowserAuth({ serverUrl: '/auth/nostr' });
</script>
```

## NIP-46 remote signer (client side)

```js
import { Nip46AuthHandler } from 'nostr-auth-middleware/browser';

const handler = new Nip46AuthHandler({
  bunkerUri: 'bunker://<remote-pubkey>?relay=wss://relay.example.com&secret=<secret>',
  serverUrl: 'https://app.example.com/auth/nostr',
});

// You provide the relay I/O
handler.setTransport({
  sendEvent: async (event) => { /* publish to your relays */ },
  subscribe: (filter, onEvent) => { /* subscribe, call onEvent(event) */ return () => {}; },
});

await handler.connect();
const { pubkey, token } = await handler.authenticate();   // fetches challenge, signs, verifies
```

## NIP-46 signer endpoint (server side)

```js
import express from 'express';
import { createNip46Signer } from 'nostr-auth-middleware';

// Client pubkeys (64 hex) you have approved, e.g. loaded from your admin settings.
const allowedClients = new Set(process.env.NIP46_ALLOWED_CLIENTS.split(','));

const signer = createNip46Signer(
  {
    signerSecretKey: process.env.SIGNER_SECRET_KEY,       // 64 hex
    relays: ['wss://relay.example.com'],
    secret: process.env.NIP46_CONNECT_SECRET,             // and/or onConnect
    onConnect: async (clientPubkey) => allowedClients.has(clientPubkey), // refuse unknown clients
  },
  {
    getPublicKey: () => process.env.SIGNER_PUBKEY,
    signEvent: async (eventJson) => eventJson,            // return the signed event JSON
  }
);

const app = express();
app.use(express.json());
app.use('/nip46', signer.getRouter());
// POST /nip46/request, GET /nip46/info

// Give the bunker URI (it contains the secret) to ONE client out of band,
// e.g. as a QR code in your admin UI or via a password manager. It is not served over HTTP.
console.log(signer.getBunkerUri());
```

`connect` is refused unless a gate passes: the client presents the `secret`, or `onConnect` returns `true`. When both are set, both must pass.
Without `secret` and `onConnect` the constructor throws, unless you pass
`allowOpenConnect: true` (accept any client; dangerous). The secret is one-time: the first
successful `connect` consumes it (pass `reusableSecret: true` to let several clients use
it). Request events are signature- and age-checked (`requestMaxAgeSeconds`, default 300) and
a replayed request is refused (bounded cache, `maxSeenRequests`, default 10000).

## Security notes

- The `['relay', origin]` check stops a signed event made for another site from being
  accepted here. It depends on the user's signer showing which site the event is for; a
  page that writes its own client code can still put any origin in the tag.
- The library router has no rate limiting; add your own per-IP limit (for example
  `express-rate-limit`) in front of `/verify`.
- The bundled standalone server (`node dist/esm/start.js`, configured by env) has a per-IP
  limit (`RATE_LIMIT_WINDOW_MS`, `RATE_LIMIT_MAX_REQUESTS`). Importing `dist/*/server.js` no longer
  starts anything; start the server with `node dist/esm/start.js` (or `dist/cjs/start.js`, or pm2 via
  `ecosystem.config.cjs`). It needs `JWT_SECRET` and `AUTH_ORIGINS` (the origin or
  comma-separated origins your users log in on) and will not start without them. Every `/auth/nostr`
  request to it must send an `X-API-Key` header matching one of the comma-separated `API_KEYS`; if
  `API_KEYS` is unset the server starts but answers 401 "Invalid API key" to every `/auth/nostr`
  request (`/health` is open). An API key in browser code is not a secret: anyone who loads the page
  can read it, so treat it as an app identifier, not as authentication. The library router has no API
  key. On SIGTERM or SIGINT it closes the server and exits 0. Behind a proxy or tunnel
  (e.g. cloudflared) set `TRUSTED_PROXIES`, otherwise every client shares one bucket.
- Keep `jwtSecret` on the server only. Use a separate jwtSecret per service.
- Dependency status: `npm audit` reports 0 vulnerabilities for 0.7.0. Report security issues
  as described in [SECURITY.md](SECURITY.md).

## License

MIT. See [LICENSE](LICENSE). Security reports: see [SECURITY.md](SECURITY.md).

## Support

☕ If this project saved you time or taught you something, you can [buy me a coffee](https://buymeacoffee.com/vveerrgg). Built and shared freely by [@vveerrgg](https://github.com/vveerrgg).
