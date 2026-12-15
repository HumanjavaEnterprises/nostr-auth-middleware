/**
 * Regression tests for the 2026-11-10 review. Real crypto, real express app on an
 * ephemeral port, no mocks of the service or the crypto layer.
 */

import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { spawnSync } from 'child_process';
import { mkdtempSync, readdirSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import jwt from 'jsonwebtoken';
import { generateKeyPair, getPublicKeySync, finalizeEvent } from 'nostr-crypto-utils';
import {
  createSession,
  connectRequest,
  wrapEvent,
  unwrapEvent,
} from 'nostr-crypto-utils/nip46';
import type { Nip46Response, SignedNostrEvent } from 'nostr-crypto-utils';
import {
  NostrAuthMiddleware,
  NostrService,
  Nip46SignerMiddleware,
  setLogger,
  verifyJWT,
} from '../index.js';
import type { NostrEvent, NostrAuthConfig } from '../types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'https://app.example.com';
const SECRET = 'review-2026-11-secret-0123456789abcdef';

const baseConfig: NostrAuthConfig = {
  jwtSecret: SECRET,
  jwtExpiresIn: '1h',
  eventTimeoutMs: 300000,
  keyManagementMode: 'development',
  expectedOrigin: ORIGIN,
};

async function makeKeys(): Promise<{ priv: string; pub: string }> {
  const kp = await generateKeyPair();
  return { priv: kp.privateKey, pub: getPublicKeySync(kp.privateKey) };
}

async function signChallenge(
  priv: string,
  pub: string,
  challenge: string,
  origin: string | null = ORIGIN
): Promise<NostrEvent> {
  const tags = [['p', pub], ['challenge', challenge]];
  if (origin !== null) tags.unshift(['relay', origin]);
  return (await finalizeEvent(
    {
      kind: 22242,
      created_at: Math.floor(Date.now() / 1000),
      content: `Sign this message to authenticate: ${challenge}`,
      tags,
    },
    priv
  )) as unknown as NostrEvent;
}

/** Starts an express app with the auth router on an ephemeral port. */
async function startServer(config: Partial<NostrAuthConfig> = {}) {
  const auth = new NostrAuthMiddleware({ ...baseConfig, ...config });
  const app = express();
  app.use(express.json());
  app.use('/auth', auth.getRouter());
  const server: Server = await new Promise((ok) => {
    const s = app.listen(0, '127.0.0.1', () => ok(s));
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/auth`;
  const stop = () =>
    new Promise<void>((ok) => {
      auth.destroy();
      server.closeAllConnections?.();
      server.close(() => ok());
    });
  return { auth, base, stop };
}

async function getChallenge(base: string, pub: string): Promise<{ status: number; challenge?: string }> {
  const res = await fetch(`${base}/challenge/${pub}`);
  const body = (await res.json()) as { challenge?: string };
  return { status: res.status, challenge: body.challenge };
}

async function verify(base: string, event: NostrEvent) {
  const res = await fetch(`${base}/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event }),
  });
  return { status: res.status, body: (await res.json()) as { success: boolean; token?: string; error?: string } };
}

describe('import has no side effects (finding 1, 3)', () => {
  it('imports without JWT_SECRET, writes no log files, prints nothing', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nam-import-'));
    try {
      const entry = resolve(HERE, '../index.ts');
      const env = { ...process.env };
      delete env.JWT_SECRET;
      delete env.VITEST;
      delete env.NODE_ENV;
      const r = spawnSync(
        process.execPath,
        ['--import', pathToFileURL(resolve(HERE, '../../node_modules/tsx/dist/loader.mjs')).href, '-e', `await import(${JSON.stringify(entry)}); console.log('IMPORTED');`],
        { cwd: dir, env, encoding: 'utf8', timeout: 60000 }
      );
      expect(r.stderr).toBe('');
      expect(r.stdout.trim()).toBe('IMPORTED');
      expect(readdirSync(dir)).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('JWT secret (finding 10)', () => {
  it('refuses a missing or short secret, accepts a 32-byte one', () => {
    expect(() => new NostrAuthMiddleware({ ...baseConfig, jwtSecret: '' })).toThrow(/jwtSecret is required/);
    expect(() => new NostrAuthMiddleware({ ...baseConfig, jwtSecret: 'short' })).toThrow(/at least 32 bytes/);
    expect(() => new NostrService({ ...baseConfig, jwtSecret: undefined as unknown as string })).toThrow();
    new NostrAuthMiddleware({ ...baseConfig, jwtSecret: 'x'.repeat(32) }).destroy();
  });

  it('refuses to start with the origin binding on and no expectedOrigin', () => {
    expect(() => new NostrService({ ...baseConfig, expectedOrigin: undefined })).toThrow(/expectedOrigin is required/);
    expect(() => new NostrService({ ...baseConfig, expectedOrigin: 'not a url' })).toThrow(/Invalid expectedOrigin/);
    new NostrService({ ...baseConfig, expectedOrigin: undefined, requireOriginTag: false }).destroy();
  });
});

describe('challenge/verify over HTTP (real express app)', () => {
  let srv: Awaited<ReturnType<typeof startServer>>;
  beforeAll(async () => {
    srv = await startServer();
  });
  afterAll(async () => {
    await srv.stop();
  });

  it('core check still holds: happy path returns a verifiable JWT', async () => {
    const { priv, pub } = await makeKeys();
    const { challenge } = await getChallenge(srv.base, pub);
    const r = await verify(srv.base, await signChallenge(priv, pub, challenge!));
    expect(r.status).toBe(200);
    expect(r.body.success).toBe(true);
    const payload = srv.auth.verifyToken(r.body.token!);
    expect(payload.pubkey).toBe(pub);
    expect(payload.sub).toBe(pub);
    expect(typeof payload.exp).toBe('number');
    expect(typeof payload.jti).toBe('string');
    expect(jwt.decode(r.body.token!, { complete: true })?.header.alg).toBe('HS256');
  });

  it('core check still holds: wrong kind, missing tag, bad sig, stale time, replay', async () => {
    const { priv, pub } = await makeKeys();
    const { challenge } = await getChallenge(srv.base, pub);
    const good = await signChallenge(priv, pub, challenge!);

    const kind1 = (await finalizeEvent({ ...good, kind: 1, id: undefined, sig: undefined } as never, priv)) as unknown as NostrEvent;
    expect((await verify(srv.base, kind1)).status).toBe(401);
    const noTag = (await finalizeEvent(
      { kind: 22242, created_at: good.created_at, content: '', tags: [['relay', ORIGIN]] },
      priv
    )) as unknown as NostrEvent;
    expect((await verify(srv.base, noTag)).status).toBe(401);
    expect((await verify(srv.base, { ...good, sig: 'a'.repeat(128) })).status).toBe(401);
    expect((await verify(srv.base, { ...good, content: 'tampered' })).status).toBe(401); // id recomputed
    const stale = (await finalizeEvent(
      { kind: 22242, created_at: good.created_at - 600, content: '', tags: good.tags },
      priv
    )) as unknown as NostrEvent;
    expect((await verify(srv.base, stale)).status).toBe(401);

    expect((await verify(srv.base, good)).status).toBe(200);
    const replay = await verify(srv.base, good);
    expect(replay.status).toBe(401);
    expect(replay.body.error).toBe('Challenge not found');
  });

  it('two concurrent verifies of one challenge: exactly one JWT (finding 6)', async () => {
    const { priv, pub } = await makeKeys();
    const { challenge } = await getChallenge(srv.base, pub);
    const event = await signChallenge(priv, pub, challenge!);
    const results = await Promise.all([verify(srv.base, event), verify(srv.base, event)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 401]);
    expect(results.filter((r) => r.body.token).length).toBe(1);
  });

  it('attacker requesting a challenge for the victim mid-login does not cancel it (finding 4)', async () => {
    const victim = await makeKeys();
    const { challenge } = await getChallenge(srv.base, victim.pub);
    // attacker (unauthenticated) asks for challenges for the victim's pubkey
    for (let i = 0; i < 3; i++) {
      expect((await getChallenge(srv.base, victim.pub)).status).toBe(200);
    }
    const r = await verify(srv.base, await signChallenge(victim.priv, victim.pub, challenge!));
    expect(r.status).toBe(200);
    expect(r.body.token).toBeTruthy();
  });

  it('event signed for a different origin is refused, missing relay tag too (finding 7)', async () => {
    const { priv, pub } = await makeKeys();
    const { challenge } = await getChallenge(srv.base, pub);
    const phished = await verify(srv.base, await signChallenge(priv, pub, challenge!, 'https://evil.example'));
    expect(phished.status).toBe(401);
    expect(phished.body.error).toBe('Event not bound to this origin');
    const untagged = await verify(srv.base, await signChallenge(priv, pub, challenge!, null));
    expect(untagged.status).toBe(401);
    const lookalike = await verify(
      srv.base,
      await signChallenge(priv, pub, challenge!, 'https://app.example.com.evil.example')
    );
    expect(lookalike.status).toBe(401);
    // the refused attempts did not burn the user's challenge
    expect((await verify(srv.base, await signChallenge(priv, pub, challenge!))).status).toBe(200);
  });

  it('rejects malformed pubkeys with 400 (finding 5)', async () => {
    for (const bad of ['x'.repeat(10000), 'AB'.repeat(32), 'ab'.repeat(31), 'ab'.repeat(33), 'zz'.repeat(32)]) {
      expect((await getChallenge(srv.base, bad)).status).toBe(400);
    }
  });

  it('verifySession checks the JWT, not the pubkey shape (finding 8)', async () => {
    const { priv, pub } = await makeKeys();
    const { challenge } = await getChallenge(srv.base, pub);
    const { body } = await verify(srv.base, await signChallenge(priv, pub, challenge!));
    expect(await srv.auth.verifySession(body.token!)).toBe(true);
    expect(await srv.auth.verifySession('a'.repeat(64))).toBe(false);
    expect(await srv.auth.verifySession(body.token!.slice(0, -2) + 'xx')).toBe(false);
    const otherSecret = jwt.sign({ pubkey: pub }, 'y'.repeat(40), { algorithm: 'HS256', expiresIn: '1h' });
    expect(await srv.auth.verifySession(otherSecret)).toBe(false);
    const hs512 = jwt.sign({ pubkey: pub }, SECRET, { algorithm: 'HS512', expiresIn: '1h' });
    expect(await srv.auth.verifySession(hs512)).toBe(false);
    const noExp = jwt.sign({ pubkey: pub }, SECRET, { algorithm: 'HS256' });
    expect(await srv.auth.verifySession(noExp)).toBe(false);
    const expired = jwt.sign({ pubkey: pub, exp: Math.floor(Date.now() / 1000) - 10 }, SECRET, { algorithm: 'HS256' });
    expect(await srv.auth.verifySession(expired)).toBe(false);
    const unsigned = `${Buffer.from('{"alg":"none","typ":"JWT"}').toString('base64url')}.${Buffer.from(
      JSON.stringify({ pubkey: pub, exp: 9999999999 })
    ).toString('base64url')}.`;
    expect(await srv.auth.verifySession(unsigned)).toBe(false);
  });
});

// ── JWT ─────────────────────────────────────────────────────────────────────

describe('verifyJWT (finding 10)', () => {
  it('enforces iss / aud when configured', async () => {
    const service = new NostrService({ ...baseConfig, jwtIssuer: 'https://auth.example.com', jwtAudience: 'app' });
    try {
      const pub = 'ab'.repeat(32);
      const token = await service.generateToken(pub);
      expect(service.verifyToken(token).pubkey).toBe(pub);
      expect(() => verifyJWT(token, SECRET, { issuer: 'https://other.example' })).toThrow('Invalid JWT');
      expect(() => verifyJWT(token, SECRET, { audience: 'other' })).toThrow('Invalid JWT');
      const foreign = jwt.sign({ pubkey: pub }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
      expect(() => service.verifyToken(foreign)).toThrow('Invalid JWT');
    } finally {
      service.destroy();
    }
  });
});

// ── Logging ─────────────────────────────────────────────────────────────────

describe('logging (finding 3)', () => {
  afterEach(() => {
    setLogger(null);
    vi.restoreAllMocks();
  });

  it('is silent by default and forwards to an injected logger', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((m) => vi.spyOn(console, m));
    const service = new NostrService({ ...baseConfig, nonceStore: { consume: async () => { throw new Error('boom'); } } });
    const { priv, pub } = await makeKeys();
    const ev = await signChallenge(priv, pub, await service.createChallenge(pub));
    expect((await service.verifyChallenge(ev)).error).toBe('Internal verification error');
    for (const s of spies) expect(s).not.toHaveBeenCalled();

    const seen: string[] = [];
    setLogger({ debug: () => {}, info: () => {}, warn: () => {}, error: (m: string) => seen.push(m) });
    await service.verifyChallenge(ev);
    expect(seen.some((m) => m.includes('[NostrService] Error verifying challenge'))).toBe(true);
  });
});

// ── NIP-46 signer ───────────────────────────────────────────────────────────

describe('Nip46SignerMiddleware with real nostr-crypto-utils 0.10 (finding 9 + connect gate)', () => {
  const handlers = { getPublicKey: () => 'ab'.repeat(32), signEvent: (e: string) => e };

  async function connectOverHttp(signerConfig: ConstructorParameters<typeof Nip46SignerMiddleware>[0], secret?: string) {
    const signer = new Nip46SignerMiddleware(signerConfig, handlers);
    const app = express();
    app.use(express.json());
    app.use('/nip46', signer.getRouter());
    const server: Server = await new Promise((ok) => {
      const s = app.listen(0, '127.0.0.1', () => ok(s));
    });
    try {
      const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/nip46`;
      const info = (await (await fetch(`${base}/info`)).json()) as { pubkey: string };
      const session = createSession(info.pubkey);
      const req = connectRequest(info.pubkey, secret);
      const event = await wrapEvent(req, session, info.pubkey);
      const res = await fetch(`${base}/request`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ event }),
      });
      const body = (await res.json()) as { event: SignedNostrEvent };
      return { signerPubkey: info.pubkey, response: unwrapEvent(body.event, session) as Nip46Response };
    } finally {
      signer.destroy();
      server.closeAllConnections?.();
      await new Promise<void>((ok) => server.close(() => ok()));
    }
  }

  it('connects over HTTP with signerPubkey derived from signerSecretKey', async () => {
    const { priv, pub } = await makeKeys();
    const { signerPubkey } = await connectOverHttp({ signerSecretKey: priv, relays: ['wss://r.example'], secret: 's3cret' }, 's3cret');
    expect(signerPubkey).toBe(pub);
  });

  it('derives signerPubkey under plain Node ESM (no CommonJS require available)', async () => {
    const { priv, pub } = await makeKeys();
    const entry = resolve(HERE, '../middleware/nip46-signer.middleware.ts');
    const code =
      `const { Nip46SignerMiddleware } = await import(${JSON.stringify(entry)});` +
      `const s = new Nip46SignerMiddleware({ signerSecretKey: process.env.SK, relays: ['wss://r.example'], secret: 'x' },` +
      ` { getPublicKey: () => '', signEvent: (e) => e });` +
      `console.log(s.getRequestFilter()['#p'][0]); s.destroy();`;
    const r = spawnSync(
      process.execPath,
      ['--import', pathToFileURL(resolve(HERE, '../../node_modules/tsx/dist/loader.mjs')).href, '-e', code],
      { env: { ...process.env, SK: priv }, encoding: 'utf8', timeout: 60000 }
    );
    expect(r.stderr).toBe('');
    expect(r.stdout.trim()).toBe(pub);
  });

  it('fails closed: no secret, no onConnect, no allowOpenConnect → constructor throws', async () => {
    const { priv } = await makeKeys();
    expect(() => new Nip46SignerMiddleware({ signerSecretKey: priv, relays: ['wss://r.example'] }, handlers)).toThrow(
      /secret.*onConnect/
    );
  });

  it('secret: right secret connects, wrong secret is refused', async () => {
    const { priv } = await makeKeys();
    const ok = await connectOverHttp({ signerSecretKey: priv, relays: ['wss://r.example'], secret: 's3cret' }, 's3cret');
    expect(ok.response.error).toBeFalsy();
    expect(ok.response.result).toBe('ack');
    const bad = await connectOverHttp({ signerSecretKey: priv, relays: ['wss://r.example'], secret: 's3cret' }, 'nope');
    expect(bad.response.error).toBeTruthy();
  });

  it('onConnect gates connect when there is no secret', async () => {
    const { priv } = await makeKeys();
    const seen: string[] = [];
    const denied = await connectOverHttp({
      signerSecretKey: priv,
      relays: ['wss://r.example'],
      onConnect: (client) => { seen.push(client); return false; },
    });
    expect(denied.response.error).toBeTruthy();
    expect(seen.length).toBe(1);
    const allowed = await connectOverHttp({ signerSecretKey: priv, relays: ['wss://r.example'], onConnect: async () => true });
    expect(allowed.response.result).toBe('ack');
  });

  it('allowOpenConnect: true is an explicit opt-in', async () => {
    const { priv } = await makeKeys();
    const open = await connectOverHttp({ signerSecretKey: priv, relays: ['wss://r.example'], allowOpenConnect: true });
    expect(open.response.result).toBe('ack');
  });
});

// ── Browser entry ───────────────────────────────────────────────────────────

describe('browser entry (finding 2)', () => {
  it('bundles for the browser as ESM with no server code and defined exports', async () => {
    const { build } = await import('esbuild');
    const result = await build({
      entryPoints: [resolve(HERE, '../browser.ts')],
      bundle: true,
      write: false,
      format: 'esm',
      platform: 'browser',
      metafile: true,
      logLevel: 'silent',
    });
    const inputs = Object.keys(result.metafile!.inputs).join('\n');
    expect(inputs).not.toMatch(/node_modules\/(express|jsonwebtoken|winston|@supabase|dotenv)\//);
    expect(inputs).not.toMatch(/src\/(server|config|middleware|services)\//);
    const code = result.outputFiles[0].text;
    expect(code).not.toMatch(/process\.env/);
    const mod = await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`);
    expect(typeof mod.NostrBrowserAuth).toBe('function');
    expect(typeof mod.Nip46AuthHandler).toBe('function');
  });

  it('NostrBrowserAuth signs an event bound to the page origin, which the server checks', async () => {
    const srv = await startServer({ expectedOrigin: 'https://app.example.com' });
    const g = globalThis as unknown as { window?: unknown };
    try {
      const { priv, pub } = await makeKeys();
      const setPage = (href: string) => {
        g.window = {
          location: { href },
          nostr: {
            getPublicKey: async () => pub,
            signEvent: async (e: NostrEvent) => (await finalizeEvent(e, priv)) as unknown as NostrEvent,
          },
        };
      };
      const { NostrBrowserAuth } = await import('../browser.js');

      setPage('https://app.example.com/login');
      const { signedEvent } = await new NostrBrowserAuth({ serverUrl: srv.base }).authenticate();
      expect(signedEvent.tags).toContainEqual(['relay', 'https://app.example.com']);
      const r = await verify(srv.base, signedEvent);
      expect(r.status).toBe(200);
      expect(r.body.token).toBeTruthy();

      // the same flow run from another site (calling the real server) is refused
      setPage('https://evil.example/login');
      const { signedEvent: evil } = await new NostrBrowserAuth({ serverUrl: srv.base }).authenticate();
      const refused = await verify(srv.base, evil);
      expect(refused.status).toBe(401);
      expect(refused.body.error).toBe('Event not bound to this origin');
    } finally {
      delete g.window;
      await srv.stop();
    }
  });
});
