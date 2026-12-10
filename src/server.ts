/**
 * Standalone auth server (an application, not part of the library API).
 * Run: node dist/esm/start.js   (or dist/cjs/start.js; reads .env from the working directory if present)
 * Importing this file does nothing: it only exports start(). start.ts is the entry that calls it.
 */
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import { createLogger, setLogger } from './utils/logger.js';
import { NostrAuthMiddleware } from './middleware/nostr-auth.middleware.js';
import { validateApiKey, ipWhitelist, createRateLimiter, securityHeaders } from './middleware/security.middleware.js';
import { loadConfig } from './config/index.js';
import { NostrAuthConfig, JWTExpiresIn } from './types.js';

const logger = createLogger('Server');

async function main(): Promise<import('http').Server> {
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
  const server = app.listen(PORT, () => {
    const address = server.address();
    const port = address && typeof address === 'object' ? address.port : PORT;
    logger.info(`Nostr Auth Middleware running on port ${port}`);
    logger.info(`Challenge store: ${config.supabaseUrl ? 'Supabase' : 'in-memory'}`);
  });
  return server;
}

/**
 * Start the standalone server: console logging, `.env` from the working directory
 * (Node >= 20.12 built-in loader, no dotenv), then listen on the configured port.
 * Resolves with the listening http.Server; rejects if the configuration is invalid.
 */
export async function start(): Promise<import('http').Server> {
  // The application opts in to console logging; the library itself is silent.
  setLogger(console);
  try {
    process.loadEnvFile?.();
  } catch {
    // no .env file: use the process environment as-is
  }
  return main();
}
