/**
 * Standalone server lifecycle: listen failures reject, a second start() on the same port
 * rejects, closing the server destroys the middleware, start.js exits non-zero when the
 * port is taken and exits 0 on SIGTERM / SIGINT. Child-process tests run against dist.
 */

import { describe, it, expect, afterEach, vi } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import { existsSync, mkdtempSync, rmSync } from 'fs';
import { createServer, type Server as NetServer, type AddressInfo } from 'net';
import type { Server } from 'http';
import { tmpdir } from 'os';
import { dirname, join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { start } from '../server.js';
import { NostrAuthMiddleware } from '../middleware/nostr-auth.middleware.js';
import { setLogger } from '../utils/logger.js';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const dist = (p: string) => resolve(ROOT, 'dist', p);
const built = ['esm/start.js', 'cjs/start.js'].every((p) => existsSync(dist(p)));
const SECRET = 'lifecycle-test-secret-0123456789abcdef';
const ORIGIN = 'https://lifecycle.example';

const cleanup: Array<() => unknown> = [];
afterEach(async () => {
  for (const f of cleanup.splice(0).reverse()) await f();
  setLogger(null);
  vi.restoreAllMocks();
});

function blocker(): Promise<number> {
  return new Promise((ok) => {
    const s: NetServer = createServer().listen(0, '::', () => ok((s.address() as AddressInfo).port));
    cleanup.push(() => new Promise((r) => s.close(r)));
  });
}

function setEnv(port: number) {
  const saved = { PORT: process.env.PORT, JWT_SECRET: process.env.JWT_SECRET, AUTH_ORIGINS: process.env.AUTH_ORIGINS };
  Object.assign(process.env, { PORT: String(port), JWT_SECRET: SECRET, AUTH_ORIGINS: ORIGIN });
  cleanup.push(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

const closeLater = (s: Server) => cleanup.push(() => new Promise((r) => s.close(r)));

describe('start() in process', () => {
  it('importing server.js installs no signal handlers', () => {
    expect(process.listenerCount('SIGTERM')).toBe(0);
    expect(process.listenerCount('SIGINT')).toBe(0);
  });

  it('rejects when the port is in use and never logs running', async () => {
    const port = await blocker();
    setEnv(port);
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(start()).rejects.toThrow(`port ${port} is already in use`);
    expect(info.mock.calls.flat().join(' ')).not.toContain('running');
  });

  it('a second start() on the same port rejects; the first server keeps listening', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    setEnv(0);
    const first = await start();
    closeLater(first);
    const port = (first.address() as AddressInfo).port;
    process.env.PORT = String(port);
    await expect(start()).rejects.toThrow(/already in use/);
    expect(first.listening).toBe(true);
    expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
  });

  it('closing the server destroys the middleware', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {});
    const destroy = vi.spyOn(NostrAuthMiddleware.prototype, 'destroy');
    setEnv(0);
    const server = await start();
    expect(server.listening).toBe(true);
    expect(destroy).not.toHaveBeenCalled();
    await new Promise((r) => server.close(r));
    expect(destroy).toHaveBeenCalledTimes(1);
  });

  it('missing AUTH_ORIGINS rejects with a message naming the env var', async () => {
    setEnv(0);
    delete process.env.AUTH_ORIGINS;
    await expect(start()).rejects.toThrow('AUTH_ORIGINS environment variable is required');
  });
});

type Run = { child: ChildProcess; out: () => string; exit: Promise<{ code: number | null; signal: string | null }> };
function run(file: string, port: number): Run {
  const cwd = mkdtempSync(join(tmpdir(), 'nam-life-'));
  cleanup.push(() => rmSync(cwd, { recursive: true, force: true }));
  const env: Record<string, string | undefined> = { ...process.env, PORT: String(port), JWT_SECRET: SECRET, AUTH_ORIGINS: ORIGIN };
  delete env.API_KEYS;
  const child = spawn(process.execPath, [dist(file)], { cwd, env, stdio: ['ignore', 'pipe', 'pipe'] });
  cleanup.push(() => child.exitCode === null && child.signalCode === null && child.kill('SIGKILL'));
  let out = '';
  child.stdout!.on('data', (b) => (out += b));
  child.stderr!.on('data', (b) => (out += b));
  const exit = new Promise<{ code: number | null; signal: string | null }>((ok) => child.on('exit', (code, signal) => ok({ code, signal })));
  return { child, out: () => out, exit };
}

async function waitFor(r: Run, re: RegExp): Promise<RegExpMatchArray> {
  for (let i = 0; i < 200; i++) {
    const m = r.out().match(re);
    if (m) return m;
    await new Promise((ok) => setTimeout(ok, 50));
  }
  throw new Error(`timed out waiting for ${re}:\n${r.out()}`);
}

describe.skipIf(!built)('start.js process lifecycle', () => {
  for (const file of ['esm/start.js', 'cjs/start.js']) {
    it(`${file} exits 1 naming the port when the port is in use`, async () => {
      const port = await blocker();
      const r = run(file, port);
      const { code } = await r.exit;
      expect(code).toBe(1);
      expect(r.out()).toContain(`Failed to start: port ${port} is already in use`);
      expect(r.out()).not.toContain('running on port');
    }, 15000);

    for (const sig of ['SIGTERM', 'SIGINT'] as const) {
      it(`${file} exits 0 on ${sig}`, async () => {
        const r = run(file, 0);
        const port = Number((await waitFor(r, /running on port (\d+)/))[1]);
        expect((await fetch(`http://127.0.0.1:${port}/health`)).status).toBe(200);
        r.child.kill(sig);
        expect(await r.exit).toEqual({ code: 0, signal: null });
      }, 15000);
    }
  }
});
