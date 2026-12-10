/**
 * Resolves the origin a signed auth event is bound to (the ['relay', <origin>] tag the
 * server checks against its `expectedOrigin`).
 *
 * Order: `explicit` → the page origin (`window.location`) in a browser → the origin of
 * an absolute `serverUrl` elsewhere (e.g. NIP-46 from Node).
 * @param explicit - Configured origin, e.g. 'https://app.example.com'
 * @param serverUrl - Auth server URL
 * @throws {Error} If no absolute origin can be determined
 */
export function resolveServiceOrigin(explicit: string | undefined, serverUrl: string): string {
  const page = typeof window !== 'undefined' && window.location ? window.location.href : undefined;
  for (const candidate of [explicit, page, serverUrl]) {
    if (!candidate) continue;
    try {
      const url = new URL(candidate);
      if (url.host && url.origin !== 'null') return url.origin;
    } catch {
      // try the next candidate
    }
  }
  throw new Error('Cannot determine the service origin: set `origin` or an absolute `serverUrl`');
}
