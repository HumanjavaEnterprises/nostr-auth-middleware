import { build } from 'esbuild';

// Script-tag (IIFE) build of the CLIENT-ONLY browser entry, exposed as
// `nostr-auth-middleware/browser.min.js` with the global `NostrAuthMiddleware`.
// Bundlers should use the ESM entry `nostr-auth-middleware/browser` instead.
// No Node builtins are stubbed and nothing is marked external: if server code ever
// leaks into src/browser.ts, this build fails instead of shipping a broken bundle.
const result = await build({
  entryPoints: ['src/browser.ts'],
  bundle: true,
  minify: true,
  sourcemap: false,
  format: 'iife',
  globalName: 'NostrAuthMiddleware',
  outfile: 'dist/browser/nostr-auth-middleware.min.js',
  target: ['es2020'],
  platform: 'browser',
  metafile: true,
});

const forbidden = /node_modules\/(express|jsonwebtoken|winston|@supabase|dotenv|cors|helmet)\//;
const leaked = Object.keys(result.metafile.inputs).filter((f) => forbidden.test(f));
if (leaked.length) {
  throw new Error(`Server code leaked into the browser bundle:\n${leaked.join('\n')}`);
}

const output = Object.entries(result.metafile.outputs)
  .filter(([k]) => k.endsWith('.js'))
  .map(([k, v]) => `${k}: ${(v.bytes / 1024).toFixed(1)}KB`);
console.log('Browser bundle built:', output.join(', '));
