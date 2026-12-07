/**
 * @fileoverview Configuration management for the Nostr Auth Middleware
 * Handles loading and managing configuration from environment variables and external sources
 * @module config
 */

import { createLogger } from '../utils/logger.js';
import { generateKeyPair, getPublicKey } from '../utils/crypto.utils.js';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { NostrConfig } from '../types/index.js';

const logger = createLogger('Config');

/**
 * Interface for key pair configuration
 * @interface KeyConfig
 */
export interface KeyConfig {
  /** Private key in hex format */
  privateKey: string;
  /** Public key in hex format */
  publicKey: string;
}

/**
 * Default configuration object
 * @type {NostrConfig}
 * @description
 * Contains default values for all configuration options.
 * Values can be overridden by environment variables.
 */
export const config: NostrConfig = {
  // Server config
  port: parseInt(process.env.PORT || '3002'),
  nodeEnv: process.env.NODE_ENV || 'development',
  // SECURITY: Do not default to '*' — require explicit CORS_ORIGINS configuration.
  corsOrigins: process.env.CORS_ORIGINS?.split(',') || undefined,
  security: {
    trustedProxies: process.env.TRUSTED_PROXIES?.split(',') || false,
    allowedIPs: process.env.ALLOWED_IPS?.split(',') || [],
    apiKeys: process.env.API_KEYS?.split(',') || [],
    rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000'),
    rateLimitMaxRequests: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '100'),
  },
  // Supabase config
  supabaseUrl: process.env.SUPABASE_URL,
  supabaseKey: process.env.SUPABASE_KEY,
  // Nostr config
  nostrRelays: process.env.NOSTR_RELAYS?.split(',') || [
    'wss://relay.maiqr.app',
    'wss://relay.damus.io',
    'wss://relay.nostr.band'
  ],
  privateKey: process.env.SERVER_PRIVATE_KEY,
  keyManagementMode: (process.env.KEY_MANAGEMENT_MODE as 'development' | 'production') || 'development',
  // Auth config
  // Checked when used, not when the package loads, so importing it never throws.
  get jwtSecret(): string {
    const secret = process.env.JWT_SECRET;
    if (!secret) throw new Error('FATAL: JWT_SECRET environment variable is required');
    return secret;
  },
  jwtExpiresIn: '1h',
  testMode: process.env.TEST_MODE === 'true',
  // Optional configs
  eventTimeoutMs: 5000,
  challengePrefix: 'nostr:auth:'
};

/**
 * Loads configuration from environment variables and external sources
 * @param {string} [envPath] - Optional path to .env file
 * @returns {Promise<NostrConfig>} Loaded configuration object
 * @throws {Error} If required configuration is missing or invalid
 * @description
 * Configuration loading process:
 * 1. Load environment variables from .env file if provided
 * 2. Load server keys from environment or generate new ones
 * 3. In production, attempt to load keys from Supabase
 * 4. Apply defaults for missing values
 * @security
 * - Ensure JWT_SECRET is properly set in production
 * - Never commit .env files or hard-coded secrets
 * - Use secure key management in production
 */
export async function loadConfig(envPath?: string): Promise<NostrConfig> {
  // Load environment variables
  if (envPath) {
    dotenv.config({ path: envPath, quiet: true });
  } else {
    dotenv.config({ quiet: true });
  }

  const loadedConfig: NostrConfig = {
    // Server config
    port: parseInt(process.env.PORT || '3002'),
    nodeEnv: process.env.NODE_ENV || 'development',
    // SECURITY: Do not default to '*' — require explicit CORS_ORIGINS configuration.
    corsOrigins: process.env.CORS_ORIGINS?.split(',') || undefined,
    security: {
      trustedProxies: process.env.TRUSTED_PROXIES?.split(',') || false,
      allowedIPs: process.env.ALLOWED_IPS?.split(',') || [],
      apiKeys: process.env.API_KEYS?.split(',') || [],
      rateLimitWindowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000'),
      rateLimitMaxRequests: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '100'),
    },
    // Supabase config
    supabaseUrl: process.env.SUPABASE_URL,
    supabaseKey: process.env.SUPABASE_KEY,
    // Nostr config
    nostrRelays: process.env.NOSTR_RELAYS?.split(',') || [
      'wss://relay.maiqr.app',
      'wss://relay.damus.io',
      'wss://relay.nostr.band'
    ],
    privateKey: process.env.SERVER_PRIVATE_KEY,
    publicKey: process.env.SERVER_PUBLIC_KEY,
    keyManagementMode: process.env.KEY_MANAGEMENT_MODE as 'development' | 'production',
    // Auth config
    jwtSecret: (() => {
      const secret = process.env.JWT_SECRET;
      if (!secret) throw new Error('FATAL: JWT_SECRET environment variable is required');
      return secret;
    })(),
    jwtExpiresIn: process.env.JWT_EXPIRES_IN || '24h',
    testMode: process.env.NODE_ENV !== 'production',
    // Optional configs
    eventTimeoutMs: parseInt(process.env.EVENT_TIMEOUT_MS || '5000'),
    challengePrefix: process.env.CHALLENGE_PREFIX || 'nostr:auth:'
  };

  // SECURITY: Prefer loading server keys from environment variables (SERVER_PRIVATE_KEY).
  // This avoids storing private keys as plaintext in Supabase.
  if (process.env.SERVER_PRIVATE_KEY) {
    loadedConfig.privateKey = process.env.SERVER_PRIVATE_KEY;
    loadedConfig.publicKey = getPublicKey(process.env.SERVER_PRIVATE_KEY);
    logger.info('Loaded server keys from environment (recommended for production)');
    return loadedConfig;
  }

  // If in production, try to load from Supabase
  // SECURITY WARNING: Keys in Supabase server_keys table are stored as plaintext.
  // For production deployments, use SERVER_PRIVATE_KEY env var or a secrets manager (e.g., AWS KMS, HashiCorp Vault).
  if (!loadedConfig.testMode && loadedConfig.supabaseUrl && loadedConfig.supabaseKey) {
    const supabase = createClient(loadedConfig.supabaseUrl, loadedConfig.supabaseKey);
    try {
      const { data: keys } = await supabase
        .from('server_keys')
        .select()
        .single();

      if (keys) {
        loadedConfig.privateKey = keys.private_key;
        loadedConfig.publicKey = keys.public_key;
        logger.info('Loaded server keys from Supabase');
        logger.warn('[nostr-auth] WARNING: Server private key loaded from Supabase without encryption. Set SERVER_PRIVATE_KEY env var or use a secrets manager for production.');
      }
    } catch (error) {
      logger.warn('Failed to load server keys from Supabase:', error);
    }
  }

  // Generate new keys if not found
  if (!loadedConfig.privateKey || !loadedConfig.publicKey) {
    logger.info('Generating new server keys');
    const { privateKey, publicKey } = await generateKeyPair();
    loadedConfig.privateKey = privateKey;
    loadedConfig.publicKey = publicKey;

    // SECURITY WARNING: Storing private key as plaintext in Supabase.
    // For production, set SERVER_PRIVATE_KEY env var or use a secrets manager instead.
    if (!loadedConfig.testMode && loadedConfig.supabaseUrl && loadedConfig.supabaseKey) {
      logger.warn('[nostr-auth] WARNING: Server private key will be stored in Supabase without encryption. Consider using a secrets manager for production.');
      const supabase = createClient(loadedConfig.supabaseUrl, loadedConfig.supabaseKey);
      try {
        await supabase
          .from('server_keys')
          .insert([{ private_key: loadedConfig.privateKey, public_key: loadedConfig.publicKey }]);
        logger.info('Saved new server keys to Supabase');
      } catch (error) {
        logger.error('Failed to save keys to Supabase:', error);
      }
    }
  }

  return loadedConfig;
}
