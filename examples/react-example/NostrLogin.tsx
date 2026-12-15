import React, { useState, useCallback } from 'react';

interface NostrLoginProps {
  onLoginSuccess?: (token: string, pubkey: string) => void;
  onLoginError?: (error: Error) => void;
  apiUrl?: string;
  /**
   * Sent as X-API-Key. The bundled standalone server (node dist/esm/start.js) refuses every
   * /auth/nostr request without one of its API_KEYS. Not needed for the library router.
   * A key shipped in browser code is not a secret: anyone who loads the page can read it.
   */
  apiKey?: string;
}

export const NostrLogin: React.FC<NostrLoginProps> = ({
  onLoginSuccess,
  onLoginError,
  apiUrl = 'http://localhost:3000',
  apiKey,
}) => {
  const keyHeader: Record<string, string> = apiKey ? { 'X-API-Key': apiKey } : {};
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const checkNostrAvailability = async () => {
    if (typeof window.nostr === 'undefined') {
      throw new Error('Nostr extension not found. Please install a Nostr signer extension like nos2x or Alby.');
    }
  };

  const requestChallenge = async (pubkey: string): Promise<string> => {
    const response = await fetch(`${apiUrl}/auth/nostr/challenge/${pubkey}`, { headers: keyHeader });
    if (!response.ok) {
      throw new Error('Failed to get challenge');
    }
    const { challenge } = await response.json();
    return challenge;
  };

  // 0.7.0 requires a ['relay', <origin>] tag that matches the server's expectedOrigin.
  const signChallenge = async (challenge: string) => {
    return window.nostr.signEvent({
      kind: 22242,
      created_at: Math.floor(Date.now() / 1000),
      tags: [
        ['challenge', challenge],
        ['relay', window.location.origin],
      ],
      content: '',
    });
  };

  const verifySignature = async (event: any) => {
    const response = await fetch(`${apiUrl}/auth/nostr/verify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...keyHeader },
      body: JSON.stringify({ event }),
    });
    const result = await response.json();
    if (!response.ok || !result.success) {
      throw new Error(result.error || 'Failed to verify signature');
    }
    return result as { success: true; pubkey: string; token: string };
  };

  const handleLogin = useCallback(async () => {
    setLoading(true);
    setError(null);

    try {
      await checkNostrAvailability();
      const pubkey = await window.nostr.getPublicKey();
      const challenge = await requestChallenge(pubkey);
      const signedEvent = await signChallenge(challenge);
      const { token } = await verifySignature(signedEvent);

      // Store token in localStorage
      localStorage.setItem('authToken', token);

      // Call success callback
      onLoginSuccess?.(token, pubkey);
    } catch (err: any) {
      const errorMessage = err.message || 'Failed to login with Nostr';
      setError(errorMessage);
      onLoginError?.(err);
    } finally {
      setLoading(false);
    }
  }, [apiUrl, onLoginSuccess, onLoginError]);

  return (
    <div className="nostr-login">
      <button
        onClick={handleLogin}
        disabled={loading}
        className="nostr-login-button"
      >
        {loading ? 'Connecting...' : 'Login with Nostr'}
      </button>
      {error && <div className="nostr-login-error">{error}</div>}

      <style jsx>{`
        .nostr-login {
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 1rem;
        }

        .nostr-login-button {
          background: #7b3fe4;
          color: white;
          border: none;
          padding: 12px 24px;
          border-radius: 8px;
          font-size: 1rem;
          cursor: pointer;
          transition: background 0.2s ease;
        }

        .nostr-login-button:hover {
          background: #6032b0;
        }

        .nostr-login-button:disabled {
          background: #ccc;
          cursor: not-allowed;
        }

        .nostr-login-error {
          color: #e44242;
          font-size: 0.9rem;
        }
      `}</style>
    </div>
  );
};

// Add TypeScript declarations for the Nostr window object
declare global {
  interface Window {
    nostr?: {
      getPublicKey: () => Promise<string>;
      signEvent: (event: any) => Promise<any>;
    };
  }
}
