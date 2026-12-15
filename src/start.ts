/**
 * Entry point for the standalone auth server. Run: node dist/esm/start.js (or dist/cjs/start.js).
 * This file starts the server when loaded, by any loader (node, pm2 fork or cluster, tsx).
 * It is not exported from the package; import { start } from server.js to start it yourself.
 * SIGTERM and SIGINT close the server (which destroys the middleware) and exit 0; if open
 * connections keep it from closing within SHUTDOWN_TIMEOUT_MS, the process exits 1.
 */
import { start } from './server.js';
import { createLogger } from './utils/logger.js';

const SHUTDOWN_TIMEOUT_MS = 5000;
const logger = createLogger('Server');

start().then(
  (server) => {
    let stopping = false;
    const shutdown = (signal: string) => {
      if (stopping) return;
      stopping = true;
      logger.info(`${signal} received, shutting down`);
      setTimeout(() => {
        logger.error(`Connections still open after ${SHUTDOWN_TIMEOUT_MS} ms, forcing exit`);
        process.exit(1);
      }, SHUTDOWN_TIMEOUT_MS).unref();
      server.close(() => process.exit(0));
      server.closeIdleConnections();
    };
    process.once('SIGTERM', () => shutdown('SIGTERM'));
    process.once('SIGINT', () => shutdown('SIGINT'));
  },
  (error: unknown) => {
    logger.error('Failed to start:', error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
);
