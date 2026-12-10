/**
 * @fileoverview Logging for the Nostr Auth Middleware.
 *
 * The library is SILENT by default: it never writes to the console or to files.
 * To see its logs, inject a logger once at startup:
 *
 * ```ts
 * import { setLogger } from 'nostr-auth-middleware';
 * setLogger(console);            // or a pino / winston / bunyan instance
 * ```
 *
 * @module logger
 */

/** Minimal logger shape. `console`, pino, winston and bunyan all satisfy it. */
export interface Logger {
  debug(message: string, ...meta: unknown[]): void;
  info(message: string, ...meta: unknown[]): void;
  warn(message: string, ...meta: unknown[]): void;
  error(message: string, ...meta: unknown[]): void;
}

const noop = (): void => {};
const silentLogger: Logger = { debug: noop, info: noop, warn: noop, error: noop };

let sink: Logger = silentLogger;

/**
 * Sets the logger used by every module of this library.
 * Pass `null` (or nothing) to go back to silent.
 */
export function setLogger(logger?: Logger | null): void {
  sink = logger ?? silentLogger;
}

/**
 * Returns a logger that prefixes messages with `[context]` and forwards them to the
 * injected sink at call time (so `setLogger` after import still takes effect).
 */
export const createLogger = (context: string): Logger => ({
  debug: (message, ...meta) => sink.debug(`[${context}] ${message}`, ...meta),
  info: (message, ...meta) => sink.info(`[${context}] ${message}`, ...meta),
  warn: (message, ...meta) => sink.warn(`[${context}] ${message}`, ...meta),
  error: (message, ...meta) => sink.error(`[${context}] ${message}`, ...meta),
});
