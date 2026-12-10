/**
 * The standalone server starts only from the explicit entry dist/{esm,cjs}/start.js.
 * Importing server.js has no side effects. Runs against the built dist (skipped if not built).
 * Optional: set PM2_CONTAINER to pm2's lib/ProcessContainerFork.js to run the pm2 fork repro.
 */

import { describe, it, expect, afterEach } from 'vitest';
import { spawn, execFile, type ChildProcess } from 'child_process';
import { existsSync, mkdtempSync, writeFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import { generateKeyPair, getPublicKeySync, finalizeEvent } from 'nostr-crypto-utils';
import { NostrService } from '../index.js';
import type { NostrEvent } from '../types.js';

type Env = Record<string, string | undefined>;
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dist = (p: string) => resolve(ROOT, 'dist', p);
const built = ['esm/server.js', 'cjs/server.js', 'esm/start.js', 'cjs/start.js'].every((p) => existsSync(dist(p)));
const ORIGIN = 'https://interop.example';
const SECRET = 'start-entry-test-secret-0123456789abcdef';

const children: ChildProcess[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const c of children.splice(0)) c.kill('SIGKILL');
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

function emptyDir(): string {
  const d = mkdtempSync(join(tmpdir(), 'nam-start-'));
  dirs.push(d);
  return d;
}

function serverEnv(extra: Record<string, string> = {}): Env {
  const env: Env = { ...process.env };
  delete env.CHALLENGE_PREFIX;
  delete env.API_KEYS;
  return { ...env, PORT: '0', JWT_SECRET: SECRET, AUTH_ORIGINS: ORIGIN, ...extra };
}

/** Spawn a process and resolve with the port once it logs "running on port N". */
function startChild(args: string[], env: Env, cwd: string): Promise<number> {
  return new Promise((ok, fail) => {
    const child = spawn(process.execPath, args, { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
    children.push(child);
    let out = '';
    const timer = setTimeout(() => fail(new Error(`did not listen within 10 s:\n${out}`)), 10000);
    const onData = (b: Buffer) => {
      out += b.toString();
      const m = out.match(/running on port (\d+)/);
      if (m) {
        clearTimeout(timer);
        ok(Number(m[1]));
      }
    };
    child.stdout!.on('data', onData);
    child.stderr!.on('data', onData);
    child.on('exit', (code) => {
      clearTimeout(timer);
      fail(new Error(`exited with ${code} before listening:\n${out}`));
    });
  });
}

describe.skipIf(!built)('server.js is inert, start.js starts the server', () => {
  for (const [kind, file, code] of [
    ['ESM import', 'esm/server.js', (p: string) => `await import(${JSON.stringify(pathToFileURL(p).href)});`],
    ['CJS require', 'cjs/server.js', (p: string) => `require(${JSON.stringify(p)});`],
  ] as const) {
    it(`${kind} of server.js does not listen, read .env or exit (JWT_SECRET unset)`, async () => {
      const cwd = emptyDir();
      writeFileSync(join(cwd, '.env'), 'NAM_DOTENV_MARKER=read\n');
      const env = { ...process.env, PORT: '0' };
      delete env.JWT_SECRET;
      const probe =
        "setTimeout(() => { const n = process._getActiveHandles().filter((h) => h && h.constructor && h.constructor.name === 'Server').length; console.log('servers=' + n + ' dotenv=' + (process.env.NAM_DOTENV_MARKER || 'none')); }, 300);";
      const type = file.startsWith('esm') ? 'module' : 'commonjs';
      const r = await new Promise<{ code: number; out: string }>((ok) =>
        execFile(process.execPath, [`--input-type=${type}`, '-e', code(dist(file)) + probe], { cwd, env, timeout: 15000 }, (err, stdout, stderr) =>
          ok({ code: err ? 1 : 0, out: stdout + stderr })
        )
      );
      expect(r.out).toContain('servers=0 dotenv=none');
      expect(r.code).toBe(0);
    }, 20000);
  }

  it('node dist/esm/start.js listens', async () => {
    const port = await startChild([dist('esm/start.js')], serverEnv(), emptyDir());
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    expect(res.status).toBe(200);
  }, 15000);

  it('node dist/cjs/start.js listens', async () => {
    const port = await startChild([dist('cjs/start.js')], serverEnv(), emptyDir());
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
  }, 15000);

  it('start.js listens with --stack-trace-limit=0', async () => {
    const port = await startChild(['--stack-trace-limit=0', dist('esm/start.js')], serverEnv(), emptyDir());
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
  }, 15000);

  const container = process.env.PM2_CONTAINER;
  it.skipIf(!container || !existsSync(container))('start.js listens under the pm2 fork container', async () => {
    const env = serverEnv({ pm_exec_path: dist('esm/start.js') });
    const port = await startChild([container!], env, emptyDir());
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
  }, 15000);

  it('a challenge from the library (defaults) is accepted by the standalone server (defaults), and the reverse', async () => {
    const apiKey = 'interop-api-key';
    const port = await startChild([dist('esm/start.js')], serverEnv({ API_KEYS: apiKey }), emptyDir());
    const base = `http://127.0.0.1:${port}/auth/nostr`;
    const headers = { 'Content-Type': 'application/json', 'X-API-Key': apiKey };
    const lib = new NostrService({ jwtSecret: SECRET, expectedOrigin: ORIGIN });
    const kp = await generateKeyPair();
    const pub = getPublicKeySync(kp.privateKey);
    const sign = async (challenge: string) =>
      (await finalizeEvent(
        { kind: 22242, created_at: Math.floor(Date.now() / 1000), content: '', tags: [['challenge', challenge], ['relay', ORIGIN]] },
        kp.privateKey
      )) as unknown as NostrEvent;

    // library issues, server verifies
    const libChallenge = await lib.createChallenge(pub);
    const v1 = await fetch(`${base}/verify`, { method: 'POST', headers, body: JSON.stringify({ event: await sign(libChallenge) }) });
    const r1 = (await v1.json()) as { success?: boolean; error?: string };
    expect(r1.error).toBeUndefined();
    expect(r1.success).toBe(true);

    // server issues, library verifies
    const c = await fetch(`${base}/challenge/${pub}`, { headers });
    const { challenge } = (await c.json()) as { challenge: string };
    const r2 = await lib.verifyChallenge(await sign(challenge));
    expect(r2.error).toBeUndefined();
    expect(r2.success).toBe(true);
  }, 20000);
});
