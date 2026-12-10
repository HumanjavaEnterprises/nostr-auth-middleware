/**
 * Entry point for the standalone auth server. Run: node dist/esm/start.js (or dist/cjs/start.js).
 * This file starts the server when loaded, by any loader (node, pm2 fork or cluster, tsx).
 * It is not exported from the package; import { start } from server.js to start it yourself.
 */
import { start } from './server.js';
import { createLogger } from './utils/logger.js';

start().catch((error: unknown) => {
  createLogger('Server').error('Failed to start:', error instanceof Error ? error.message : String(error));
  process.exit(1);
});
