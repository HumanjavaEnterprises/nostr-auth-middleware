/**
 * Regression tests for the checker's findings on 0.7.0 (check-nostr-auth-middleware.md).
 * Real crypto, real express apps on ephemeral ports.
 */

import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import type { Server } from 'http';
import type { AddressInfo } from 'net';
import { readFileSync, existsSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import crypto from 'crypto';
import http from 'http';
import { generateKeyPair, getPublicKeySync, finalizeEvent } from 'nostr-crypto-utils';
import { createSession, connectRequest, wrapEvent, unwrapEvent, createRequest } from 'nostr-crypto-utils/nip46';
import type { Nip46Request, Nip46Response, Nip46Session, SignedNostrEvent } from 'nostr-crypto-utils';
import * as lib from '../index.js';
import { NostrAuthMiddleware, NostrService, Nip46SignerMiddleware } from '../index.js';
import type { NostrEvent, NostrAuthConfig, Nip46SignerConfig } from '../types.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const ORIGIN = 'https://app.example.com';
const SECRET = 'check-2026-11-secret-0123456789abcdef0123';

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

async function signChallenge(priv: string, challenge: string, createdAt = Math.floor(Date.now() / 1000)): Promise<NostrEvent> {
  return (await finalizeEvent(
    { kind: 22242, created_at: createdAt, content: '', tags: [['relay', ORIGIN], ['challenge', challenge]] },
    priv
  )) as unknown as NostrEvent;
}

async function listen(app: express.Express): Promise<{ base: string; close: () => Promise<void> }> {
  const server: Server = await new Promise((ok) => {
    const s = app.listen(0, '127.0.0.1', () => ok(s));
  });
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((ok) => {
        server.closeAllConnections?.();
        server.close(() => ok());
      }),
  };
}

async function startAuth(config: Partial<NostrAuthConfig> = {}) {
  const auth = new NostrAuthMiddleware({ ...baseConfig, ...config });
  const app = express();
  app.use(express.json());
  app.use('/auth', auth.getRouter());
  const l = await listen(app);
  return {
    auth,
    base: `${l.base}/auth`,
    stop: async () => {
      auth.destroy();
      await l.close();
    },
  };
}

/**
 * Request over one bounded keep-alive agent, for the high-volume tests: a fresh socket
 * per request exhausts ephemeral ports on macOS (EADDRNOTAVAIL).
 */
function agentRequest(agent: http.Agent, url: string, method = 'GET', body?: string): Promise<{ status: number; json: () => Promise<unknown> }> {
  return new Promise((ok, fail) => {
    const req = http.request(url, { method, agent, headers: body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {} }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        ok({ status: res.statusCode ?? 0, json: async () => JSON.parse(text) });
      });
      res.on('error', fail);
    });
    req.on('error', fail);
    req.end(body);
  });
}

function boundedAgent(): http.Agent {
  return new http.Agent({ keepAlive: true, maxSockets: 50 });
}

async function getChallenge(base: string, pub: string, agent?: http.Agent) {
  const res = agent ? await agentRequest(agent, `${base}/challenge/${pub}`) : await fetch(`${base}/challenge/${pub}`);
  const body = (await res.json()) as { challenge?: string };
  return { status: res.status, challenge: body.challenge };
}

async function verify(base: string, event: unknown, agent?: http.Agent) {
  if (agent) {
    const res = await agentRequest(agent, `${base}/verify`, 'POST', JSON.stringify({ event }));
    return { status: res.status, body: (await res.json()) as { success: boolean; token?: string; error?: string } };
  }
  const res = await fetch(`${base}/verify`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event }),
  });
  return { status: res.status, body: (await res.json()) as { success: boolean; token?: string; error?: string } };
}

// ── F3: stateless challenges ────────────────────────────────────────────────

describe('F3: challenge requests cannot lock anyone out (stateless challenges)', () => {
  it('many anonymous GET /challenge/<victim> do not block the victim', async () => {
    const srv = await startAuth();
    try {
      const victim = await makeKeys();
      for (let i = 0; i < 50; i++) expect((await getChallenge(srv.base, victim.pub)).status).toBe(200);
      const { status, challenge } = await getChallenge(srv.base, victim.pub);
      expect(status).toBe(200);
      expect((await verify(srv.base, await signChallenge(victim.priv, challenge!))).status).toBe(200);
    } finally {
      await srv.stop();
    }
  });

  it('10k random-pubkey challenge requests: all served, nothing stored, users still log in', async () => {
    const srv = await startAuth({ maxConsumedNonces: 100 });
    const agent = boundedAgent();
    try {
      const store = (srv.auth as unknown as { nostrService: { nonceStore: { size: number } } }).nostrService.nonceStore;
      let next = 0;
      const statuses: Record<number, number> = {};
      await Promise.all(
        Array.from({ length: 50 }, async () => {
          while (next < 10000) {
            next++;
            const { status } = await getChallenge(srv.base, crypto.randomBytes(32).toString('hex'), agent);
            statuses[status] = (statuses[status] ?? 0) + 1;
          }
        })
      );
      expect(statuses).toEqual({ 200: 10000 });
      expect(store.size).toBe(0);
      const user = await makeKeys();
      const { challenge } = await getChallenge(srv.base, user.pub);
      expect((await verify(srv.base, await signChallenge(user.priv, challenge!))).status).toBe(200);
      expect(store.size).toBe(1);
    } finally {
      agent.destroy();
      await srv.stop();
    }
  }, 60000);

  it('challenge integrity: tampered, other-pubkey, other-secret and expired challenges are refused', async () => {
    const service = new NostrService(baseConfig);
    const other = new NostrService({ ...baseConfig, jwtSecret: 'z'.repeat(40) });
    try {
      const a = await makeKeys();
      const b = await makeKeys();
      const ch = await service.createChallenge(a.pub);
      const flip = ch.slice(0, -2) + (ch.endsWith('AA') ? 'BB' : 'AA');
      expect((await service.verifyChallenge(await signChallenge(a.priv, flip))).success).toBe(false);
      // payload re-encoded for B with A's MAC
      const [signed, mac] = [ch.slice(0, ch.lastIndexOf('.')), ch.slice(ch.lastIndexOf('.') + 1)];
      const body = JSON.parse(Buffer.from(signed.split(' ').pop()!, 'base64url').toString());
      const forged = `${signed.split(' ')[0]} ${Buffer.from(JSON.stringify({ ...body, pk: b.pub })).toString('base64url')}.${mac}`;
      expect((await service.verifyChallenge(await signChallenge(b.priv, forged))).success).toBe(false);
      // A's challenge signed by B
      expect((await service.verifyChallenge(await signChallenge(b.priv, ch))).success).toBe(false);
      // issued by an instance with another secret
      expect((await service.verifyChallenge(await signChallenge(a.priv, await other.createChallenge(a.pub)))).success).toBe(false);
      // A can still use it afterwards
      expect((await service.verifyChallenge(await signChallenge(a.priv, ch))).success).toBe(true);

      const short = new NostrService({ ...baseConfig, eventTimeoutMs: 1000 });
      const old = await short.createChallenge(a.pub);
      vi.useFakeTimers({ now: Date.now() + 2000, toFake: ['Date'] });
      const r = await short.verifyChallenge(await signChallenge(a.priv, old));
      vi.useRealTimers();
      expect(r).toEqual({ success: false, error: 'Challenge expired' });
      short.destroy();
    } finally {
      vi.useRealTimers();
      service.destroy();
      other.destroy();
    }
  });

  it('50 concurrent verifies of one event over HTTP (memory store): exactly one JWT', async () => {
    const srv = await startAuth();
    const agent = boundedAgent();
    try {
      const u = await makeKeys();
      const { challenge } = await getChallenge(srv.base, u.pub);
      const ev = await signChallenge(u.priv, challenge!);
      const rs = await Promise.all(Array.from({ length: 50 }, () => verify(srv.base, ev, agent)));
      expect(rs.filter((r) => r.status === 200 && r.body.token).length).toBe(1);
      expect(rs.filter((r) => r.status === 401).length).toBe(49);
      // 50 distinct events on one challenge: also exactly one
      const { challenge: c2 } = await getChallenge(srv.base, u.pub);
      const evs = await Promise.all(Array.from({ length: 50 }, (_, i) => signChallenge(u.priv, c2!, Math.floor(Date.now() / 1000) - i)));
      const rs2 = await Promise.all(evs.map((e) => verify(srv.base, e, agent)));
      expect(rs2.filter((r) => r.status === 200).length).toBe(1);
    } finally {
      agent.destroy();
      await srv.stop();
    }
  });

  it('a full nonce store refuses verifies (503), never challenge issuance; expired nonces are evicted', async () => {
    const srv = await startAuth({ maxConsumedNonces: 2, eventTimeoutMs: 60000 });
    try {
      for (let i = 0; i < 2; i++) {
        const u = await makeKeys();
        const { challenge } = await getChallenge(srv.base, u.pub);
        expect((await verify(srv.base, await signChallenge(u.priv, challenge!))).status).toBe(200);
      }
      const u = await makeKeys();
      const { status, challenge } = await getChallenge(srv.base, u.pub);
      expect(status).toBe(200);
      const ev = await signChallenge(u.priv, challenge!);
      const full = await verify(srv.base, ev);
      expect(full.status).toBe(503);
      expect(full.body.token).toBeUndefined();
    } finally {
      await srv.stop();
    }
    const store = new lib.MemoryNonceStore({ maxEntries: 1 });
    try {
      expect(await store.consume('a', Date.now() + 1000)).toBe(true);
      expect(await store.consume('a', Date.now() + 1000)).toBe(false);
      await expect(store.consume('b', Date.now() + 1000)).rejects.toThrow(lib.NonceStoreFullError);
      vi.useFakeTimers({ now: Date.now() + 2000, toFake: ['Date'] });
      expect(await store.consume('b', Date.now() + 1000)).toBe(true);
      expect(store.size).toBe(1);
    } finally {
      vi.useRealTimers();
      store.destroy();
    }
  });

  it('the nonce store timer does not keep the process alive', () => {
    const store = new lib.MemoryNonceStore();
    expect((store as unknown as { timer: { hasRef(): boolean } }).timer.hasRef()).toBe(false);
    store.destroy();
  });

  it('old challenge-store API is gone', () => {
    const l = lib as Record<string, unknown>;
    expect(l.MemoryChallengeStore).toBeUndefined();
    expect(l.SupabaseChallengeStore).toBeUndefined();
  });
});

// ── F3 / F4: Supabase nonce store ───────────────────────────────────────────

type Row = Record<string, unknown>;

/** Fake PostgREST table with a primary key on `nonce`; every statement yields first. */
function makeFakeSupabase(opts: { failInsert?: boolean } = {}) {
  let rows: Row[] = [];
  const builder = () => {
    const st: { op?: string; values?: Row[]; filters: ((r: Row) => boolean)[] } = { filters: [] };
    const exec = async () => {
      await new Promise((r) => setImmediate(r));
      const match = (r: Row) => st.filters.every((f) => f(r));
      if (st.op === 'insert') {
        if (opts.failInsert) return { data: null, error: { message: 'insert failed', code: 'XX000' } };
        for (const v of st.values ?? []) {
          if (rows.some((r) => r.nonce === v.nonce)) {
            return { data: null, error: { message: 'duplicate key', code: '23505' } };
          }
        }
        rows.push(...(st.values ?? []).map((v) => ({ ...v })));
        return { data: null, error: null };
      }
      if (st.op === 'delete') {
        rows = rows.filter((r) => !match(r));
        return { data: null, error: null };
      }
      return { data: rows.filter(match), error: null };
    };
    const api: Record<string, unknown> = {
      insert(v: Row[]) { st.op = 'insert'; st.values = v; return api; },
      delete() { st.op = 'delete'; return api; },
      select() { st.op ??= 'select'; return api; },
      eq(c: string, v: unknown) { st.filters.push((r) => r[c] === v); return api; },
      lt(c: string, v: number) { st.filters.push((r) => (r[c] as number) < v); return api; },
      maybeSingle() { return exec(); },
      then(ok: (v: unknown) => unknown, ko: (e: unknown) => unknown) { return exec().then(ok, ko); },
    };
    return api;
  };
  return { client: { from: () => builder() }, rows: () => rows };
}

describe('F3/F4: Supabase nonce store', () => {
  it('issuing writes nothing; 50 concurrent verifies of one event: exactly one success', async () => {
    const fake = makeFakeSupabase();
    const service = new NostrService({ ...baseConfig, supabase: fake.client });
    const u = await makeKeys();
    for (let i = 0; i < 20; i++) await service.createChallenge(crypto.randomBytes(32).toString('hex'));
    expect(fake.rows().length).toBe(0);
    const ev = await signChallenge(u.priv, await service.createChallenge(u.pub));
    const rs = await Promise.all(Array.from({ length: 50 }, () => service.verifyChallenge(ev)));
    expect(rs.filter((r) => r.success).length).toBe(1);
    expect(fake.rows().length).toBe(1);
  });

  it('deletes expired rows on write (bounded)', async () => {
    const fake = makeFakeSupabase();
    const store = new lib.SupabaseNonceStore(fake.client, { sweepIntervalMs: 0 });
    const now = Date.now();
    for (let i = 0; i < 100; i++) await store.consume(`n${i}`, now + 1000);
    expect(fake.rows().length).toBe(100);
    vi.useFakeTimers({ now: now + 5000, toFake: ['Date'] });
    try {
      expect(await store.consume('fresh', Date.now() + 1000)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
    expect(fake.rows().map((r) => r.nonce)).toEqual(['fresh']);
  });

  it('a store error refuses the login (no JWT), not a silent success', async () => {
    const service = new NostrService({ ...baseConfig, supabase: makeFakeSupabase({ failInsert: true }).client });
    const u = await makeKeys();
    const r = await service.verifyChallenge(await signChallenge(u.priv, await service.createChallenge(u.pub)));
    expect(r.success).toBe(false);
  });
});

// ── N1 / N3 ─────────────────────────────────────────────────────────────────

describe('N1/N3: request handling', () => {
  it('POST /verify with an unparsed body answers 400, not 500', async () => {
    const srv = await startAuth();
    try {
      const res = await fetch(`${srv.base}/verify`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' });
      expect(res.status).toBe(400);
    } finally {
      await srv.stop();
    }
  });

  it('a getter that changes pubkey after verification cannot log in as someone else', async () => {
    const service = new NostrService(baseConfig);
    try {
      const attacker = await makeKeys();
      const victim = await makeKeys();
      for (let k = 1; k <= 12; k++) {
        const ev = await signChallenge(attacker.priv, await service.createChallenge(attacker.pub));
        let reads = 0;
        const tricky = { ...ev } as Record<string, unknown>;
        Object.defineProperty(tricky, 'pubkey', {
          enumerable: true,
          get: () => (++reads <= k ? attacker.pub : victim.pub),
        });
        const r = await service.verifyChallenge(tricky as unknown as NostrEvent);
        if (r.success) expect(r.pubkey).toBe(attacker.pub);
      }
    } finally {
      service.destroy();
    }
  });
});

// ── F1 / F2: NIP-46 signer ──────────────────────────────────────────────────

describe('F1/F2: NIP-46 signer', () => {
  const calls: string[] = [];
  const handlers = { getPublicKey: () => 'ab'.repeat(32), signEvent: (e: string) => { calls.push(e); return e; } };

  async function startSigner(config: Partial<Nip46SignerConfig> = {}) {
    const { priv } = await makeKeys();
    const signer = new Nip46SignerMiddleware({ signerSecretKey: priv, relays: ['wss://r.example'], secret: 's3cret', ...config } as Nip46SignerConfig, handlers);
    const app = express();
    app.use(express.json());
    app.use('/nip46', signer.getRouter());
    const l = await listen(app);
    const base = `${l.base}/nip46`;
    const info = (await (await fetch(`${base}/info`)).json()) as { pubkey: string };
    const post = async (event: SignedNostrEvent) => {
      const res = await fetch(`${base}/request`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ event }) });
      return { status: res.status, body: (await res.json()) as { event?: SignedNostrEvent; error?: string } };
    };
    const send = async (session: Nip46Session, req: Nip46Request) => {
      const ev = await wrapEvent(req, session, info.pubkey);
      const r = await post(ev);
      return { ev, status: r.status, response: r.body.event ? (unwrapEvent(r.body.event, session) as Nip46Response) : undefined };
    };
    return {
      signer, base, signerPubkey: info.pubkey, post, send,
      stop: async () => { signer.destroy(); await l.close(); },
    };
  }

  it('GET /bunker-uri is gone; getBunkerUri() is for the operator', async () => {
    const s = await startSigner();
    try {
      const res = await fetch(`${s.base}/bunker-uri`);
      expect(res.status).toBe(404);
      expect(await res.text()).not.toContain('s3cret');
      expect(s.signer.getBunkerUri()).toContain('secret=s3cret');
    } finally {
      await s.stop();
    }
  });

  it('the connect secret is one-time by default', async () => {
    const s = await startSigner();
    try {
      const c1 = createSession(s.signerPubkey);
      expect((await s.send(c1, connectRequest(s.signerPubkey, 's3cret'))).response?.result).toBe('ack');
      const c2 = createSession(s.signerPubkey);
      const second = await s.send(c2, connectRequest(s.signerPubkey, 's3cret'));
      expect(second.response?.result).not.toBe('ack');
      calls.length = 0;
      const sign = await s.send(c2, createRequest('sign_event', [JSON.stringify({ kind: 1, content: 'x', tags: [], created_at: 1 })]));
      expect(sign.response?.error).toBeTruthy();
      expect(calls.length).toBe(0);
    } finally {
      await s.stop();
    }
  });

  it('concurrent connects with one secret: only one client is authenticated', async () => {
    const s = await startSigner({ onConnect: async () => { await new Promise((r) => setTimeout(r, 20)); return true; } });
    try {
      const rs = await Promise.all(
        Array.from({ length: 5 }, () => s.send(createSession(s.signerPubkey), connectRequest(s.signerPubkey, 's3cret')))
      );
      expect(rs.filter((r) => r.response?.result === 'ack').length).toBe(1);
    } finally {
      await s.stop();
    }
  });

  it('reusableSecret: true allows several clients', async () => {
    const s = await startSigner({ reusableSecret: true });
    try {
      for (let i = 0; i < 2; i++) {
        expect((await s.send(createSession(s.signerPubkey), connectRequest(s.signerPubkey, 's3cret'))).response?.result).toBe('ack');
      }
    } finally {
      await s.stop();
    }
  });

  it('a replayed request event is refused', async () => {
    const s = await startSigner();
    try {
      const c = createSession(s.signerPubkey);
      await s.send(c, connectRequest(s.signerPubkey, 's3cret'));
      calls.length = 0;
      const first = await s.send(c, createRequest('sign_event', [JSON.stringify({ kind: 1, content: 'y', tags: [], created_at: 1 })]));
      expect(first.response?.error).toBeFalsy();
      const replay = await s.post(first.ev);
      expect(replay.status).toBe(400);
      expect(calls.length).toBe(1);
    } finally {
      await s.stop();
    }
  });

  it('POST /request with an unparsed body answers 400', async () => {
    const s = await startSigner();
    try {
      const res = await fetch(`${s.base}/request`, { method: 'POST', headers: { 'Content-Type': 'text/plain' }, body: 'x' });
      expect(res.status).toBe(400);
    } finally {
      await s.stop();
    }
  });
});

// ── F5 / N2 / N5 (repo checks) ──────────────────────────────────────────────

describe('F5/N2/N5: repo hygiene', () => {
  const root = resolve(HERE, '../..');
  it('ecosystem.config.cjs holds no literal key', () => {
    const src = readFileSync(resolve(root, 'ecosystem.config.cjs'), 'utf8');
    expect(src).not.toMatch(/['"][0-9a-f]{64}['"]/);
  });
  it('standalone server builds the rate limiter after loading env', () => {
    const src = readFileSync(resolve(root, 'src/middleware/security.middleware.ts'), 'utf8');
    expect(src).not.toMatch(/^export const rateLimiter = rateLimit\(/m);
  });
  it('SECURITY.md is shipped if README links it', () => {
    const pkg = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'));
    const readme = readFileSync(resolve(root, 'README.md'), 'utf8');
    if (readme.includes('SECURITY.md')) expect(pkg.files).toContain('SECURITY.md');
  });
});

// ── Packaging: importing the built server file has no side effects ──────────

describe('built dist/{esm,cjs}/server.js is inert when imported', () => {
  const ROOT = resolve(HERE, '../..');
  const esm = resolve(ROOT, 'dist/esm/server.js');
  const cjs = resolve(ROOT, 'dist/cjs/server.js');
  const built = existsSync(esm) && existsSync(cjs);

  async function runChild(code: string, type: 'module' | 'commonjs') {
    const { execFile } = await import('child_process');
    const env = { ...process.env, PORT: '0' };
    delete env.JWT_SECRET;
    return new Promise<{ code: number | null; stdout: string; stderr: string }>((ok) => {
      execFile(process.execPath, [`--input-type=${type}`, '-e', code], { cwd: ROOT, env, timeout: 15000 }, (err, stdout, stderr) =>
        ok({ code: err ? ((err as { code?: number }).code ?? 1) : 0, stdout, stderr })
      );
    });
  }

  // If the file listened, the child would not exit on its own and execFile would time out;
  // if it exited early, IMPORTED would not be printed.
  const probe = "setTimeout(() => { const h = process._getActiveHandles().filter((x) => x && x.constructor && x.constructor.name === 'Server'); console.log('IMPORTED servers=' + h.length); }, 300);";

  it.skipIf(!built)('ESM import with JWT_SECRET unset neither exits nor listens', async () => {
    const r = await runChild(`await import(${JSON.stringify(pathToFileURL(esm).href)}); ${probe}`, 'module');
    expect(r.stderr).not.toMatch(/Failed to start/);
    expect(r.stdout).toContain('IMPORTED servers=0');
    expect(r.code).toBe(0);
  }, 20000);

  it.skipIf(!built)('CJS require with JWT_SECRET unset neither exits nor listens', async () => {
    const r = await runChild(`require(${JSON.stringify(cjs)}); ${probe}`, 'commonjs');
    expect(r.stderr).not.toMatch(/Failed to start/);
    expect(r.stdout).toContain('IMPORTED servers=0');
    expect(r.code).toBe(0);
  }, 20000);
});
