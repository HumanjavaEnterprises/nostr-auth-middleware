/**
 * Standalone auth server (an application, not part of the library API).
 * Run: node dist/esm/server.js   (reads .env from the working directory if present)
 * Importing this file does nothing: it only starts when it is the process entry point.
 */
import { realpathSync } from 'fs';
import { fileURLToPath } from 'url';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createLogger, setLogger } from './utils/logger.js';
import { NostrAuthMiddleware } from './middleware/nostr-auth.middleware.js';
import { validateApiKey, ipWhitelist, createRateLimiter, securityHeaders } from './middleware/security.middleware.js';
import { loadConfig } from './config/index.js';
import { NostrAuthConfig, JWTExpiresIn } from './types.js';

const logger = createLogger('Server');

/** Path of this module file, in both the ESM and the CJS build (V8 call site API). */
function ownFilePath(): string | undefined {
  const original = Error.prepareStackTrace;
  try {
    Error.prepareStackTrace = (_e, sites) => sites;
    const sites = new Error().stack as unknown as Array<{ getFileName?: () => string | null | undefined }>;
    const name = sites?.[0]?.getFileName?.();
    if (!name) return undefined;
    return name.startsWith('file:') ? fileURLToPath(name) : name;
  } catch {
    return undefined;
  } finally {
    Error.prepareStackTrace = original;
  }
}

function isProcessEntryPoint(): boolean {
  const entry = process.argv[1];
  const self = ownFilePath();
  if (!entry || !self) return false;
  try {
    return realpathSync(entry) === realpathSync(self);
  } catch {
    return false;
  }
}

async function main(): Promise<void> {
  const config = await loadConfig();
  const app = express();
  const PORT = config.port;

  // Trust proxy if behind a reverse proxy
  app.set('trust proxy', config.security?.trustedProxies || false);

  // Security Middleware
  app.use(helmet());
  app.use(securityHeaders);
  app.use(ipWhitelist);
  app.use(createRateLimiter(config.security));

  // CORS configuration
  // SECURITY: Never combine wildcard origin ('*') with credentials: true.
  // If no explicit origins are configured, CORS is disabled (origin: false).
  app.use(cors({
    origin: config.corsOrigins && config.corsOrigins !== '*' ? config.corsOrigins : false,
    methods: ['GET', 'POST', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-API-Key'],
    credentials: !!(config.corsOrigins && config.corsOrigins !== '*')
  }));

  app.use(express.json());

  // Request logging
  app.use((req, res, next) => {
    logger.info(`${req.method} ${req.url} from ${req.ip}`);
    next();
  });

  // Health check endpoint (no API key required)
  app.get('/health', (req, res) => {
    res.json({ status: 'ok', timestamp: new Date().toISOString() });
  });

  // Initialize Nostr auth middleware
  const nostrConfig: NostrAuthConfig = {
    port: config.port,
    nodeEnv: config.nodeEnv,
    eventTimeoutMs: config.eventTimeoutMs ?? 300000,
    challengePrefix: config.challengePrefix,
    supabaseUrl: config.supabaseUrl,
    supabaseKey: config.supabaseKey,
    jwtSecret: config.jwtSecret,
    jwtExpiresIn: config.jwtExpiresIn as JWTExpiresIn,
    jwtIssuer: config.jwtIssuer,
    jwtAudience: config.jwtAudience,
    expectedOrigin: config.expectedOrigin,
    testMode: config.testMode,
    privateKey: config.privateKey,
    publicKey: config.publicKey,
    keyManagementMode: config.keyManagementMode
  };

  const nostrAuth = new NostrAuthMiddleware(nostrConfig);

  // Mount Nostr auth routes with API key validation
  app.use('/auth/nostr', validateApiKey, nostrAuth.getRouter());

  // Error handling
  app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    logger.error('Unhandled error:', err);
    res.status(500).json({ error: 'Internal server error' });
  });

  // Start server
  app.listen(PORT, () => {
    logger.info(`Nostr Auth Middleware running on port ${PORT}`);
    logger.info(`Challenge store: ${config.supabaseUrl ? 'Supabase' : 'in-memory'}`);
  });
}

if (isProcessEntryPoint()) {
  // The application opts in to console logging; the library itself is silent.
  setLogger(console);
  // Node >= 20.12 built-in .env loader (no dotenv dependency).
  try {
    process.loadEnvFile?.();
  } catch {
    // no .env file: use the process environment as-is
  }
  main().catch((error: unknown) => {
    logger.error('Failed to start:', error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
