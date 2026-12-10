import { expect, describe, it } from 'vitest';
import { NostrAuthMiddleware, createNostrAuth, Nip46SignerMiddleware, createNip46Signer } from '../index.js';
import type { NostrAuthConfig } from '../types.js';

describe('Module exports', () => {
  it('should export NostrAuthMiddleware class', () => {
    expect(NostrAuthMiddleware).toBeDefined();
    expect(typeof NostrAuthMiddleware).toBe('function');
  });

  it('should export createNostrAuth factory function', () => {
    expect(createNostrAuth).toBeDefined();
    expect(typeof createNostrAuth).toBe('function');
  });

  it('should create a valid middleware instance', () => {
    const config: Partial<NostrAuthConfig> = {
      jwtSecret: 'test-secret-key-0123456789abcdef0123456789',
      jwtExpiresIn: '24h' as const,
      eventTimeoutMs: 5000,
      keyManagementMode: 'development' as const,
      expectedOrigin: 'https://app.example.com'
    };

    const middleware = createNostrAuth(config as NostrAuthConfig);
    middleware.destroy();
    expect(middleware).toBeInstanceOf(NostrAuthMiddleware);
    expect(middleware.getRouter).toBeDefined();
    expect(typeof middleware.getRouter).toBe('function');
  });

  it('should export Nip46SignerMiddleware class', () => {
    expect(Nip46SignerMiddleware).toBeDefined();
    expect(typeof Nip46SignerMiddleware).toBe('function');
  });

  it('should export createNip46Signer factory function', () => {
    expect(createNip46Signer).toBeDefined();
    expect(typeof createNip46Signer).toBe('function');
  });
});
