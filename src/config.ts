import { NostrAuthConfig, JWTExpiresIn } from './types.js';
import { createLogger } from './utils/logger.js';

const logger = createLogger('Config');

function getEnvWithWarning(key: string): string {
  const value = process.env[key];
  if (!value) {
    logger.warn(`${key} not set in environment variables`);
    return '';
  }
  return value;
}

function validatePrivateKey(privateKey?: string): string | undefined {
  if (!privateKey) {
    return undefined;
  }

  try {
    // Validate hex format
    if (!/^[0-9a-f]{64}$/.test(privateKey)) {
      throw new Error('Invalid private key format');
    }
    return privateKey;
  } catch (error) {
    logger.error('Invalid SERVER_PRIVATE_KEY:', error);
    throw error;
  }
}

export const config: NostrAuthConfig = {
  keyManagementMode: process.env.KEY_MANAGEMENT_MODE === 'production' ? 'production' : 'development',
  port: parseInt(process.env.PORT || '3002', 10),
  nodeEnv: process.env.NODE_ENV || 'development',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  corsCredentials: process.env.CORS_CREDENTIALS === 'true',
  eventTimeoutMs: parseInt(process.env.EVENT_TIMEOUT_MS || '5000', 10),
  challengePrefix: process.env.CHALLENGE_PREFIX || 'nostr:auth:',
  testMode: process.env.TEST_MODE === 'true',
  logLevel: process.env.LOG_LEVEL || 'info',
  // Checked when used, not when the package loads, so importing it never throws.
  get jwtSecret(): string {
    // No fallback, not even for tests: a known placeholder would let anyone forge tokens
    // if a server were started with NODE_ENV=test. The test runner sets its own secret.
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('FATAL: JWT_SECRET environment variable is required');
    return secret;
  },
  jwtExpiresIn: (process.env.JWT_EXPIRES_IN || '24h') as JWTExpiresIn,
  supabaseUrl: getEnvWithWarning('SUPABASE_URL'),
  supabaseKey: getEnvWithWarning('SUPABASE_KEY'),
  privateKey: validatePrivateKey(process.env.SERVER_PRIVATE_KEY),
  publicKey: process.env.SERVER_PUBLIC_KEY
};

export function validateConfig(config: NostrAuthConfig): void {
  if (!config) {
    throw new Error('Config is required');
  }

  if (!config.keyManagementMode) {
    throw new Error('keyManagementMode is required in config');
  }

  if (config.keyManagementMode === 'production') {
    if (!config.privateKey) {
      throw new Error('privateKey is required in production mode');
    }

    // Validate private key format
    if (!/^[0-9a-f]{64}$/.test(config.privateKey)) {
      throw new Error('Invalid private key format');
    }
  }

  // Log config (excluding sensitive values)
  // Read plain values only: spreading the config would call the jwtSecret getter, which
  // throws when JWT_SECRET is unset, and that check belongs to when the secret is used.
  const sanitizedConfig: Record<string, unknown> = {};
  for (const [key, desc] of Object.entries(Object.getOwnPropertyDescriptors(config))) {
    const value = 'value' in desc ? desc.value : undefined;
    if (key === 'jwtSecret') sanitizedConfig[key] = process.env.JWT_SECRET ? '***' : 'not set';
    else if (key === 'privateKey' || key === 'supabaseKey') sanitizedConfig[key] = value ? '***' : undefined;
    else sanitizedConfig[key] = value;
  }

  logger.info('Config validated:', sanitizedConfig);
}

validateConfig(config);
