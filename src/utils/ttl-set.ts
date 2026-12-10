/**
 * A `Set<string>` whose entries expire after `ttlMs` and whose size is capped.
 * Used as the NIP-46 `seenIds` replay cache, which nostr-crypto-utils reads with
 * `has()` and fills with `add()`. When full of unexpired entries, `add()` throws
 * (the request is refused) rather than forgetting an entry that could be replayed.
 */
export class TtlSet extends Set<string> {
  private readonly expiries = new Map<string, number>();

  constructor(private readonly ttlMs: number, private readonly maxEntries: number) {
    super();
  }

  override has(key: string): boolean {
    const exp = this.expiries?.get(key);
    if (exp === undefined) return false;
    if (exp <= Date.now()) {
      this.expiries.delete(key);
      return false;
    }
    return true;
  }

  override add(key: string): this {
    // Set's constructor may call add() before our fields exist; nothing to record then.
    if (!this.expiries) return this;
    if (!this.expiries.has(key) && this.expiries.size >= this.maxEntries) {
      this.sweep();
      if (this.expiries.size >= this.maxEntries) throw new Error('replay cache full');
    }
    this.expiries.set(key, Date.now() + this.ttlMs);
    return this;
  }

  override delete(key: string): boolean {
    return this.expiries.delete(key);
  }

  override clear(): void {
    this.expiries?.clear();
  }

  override get size(): number {
    return this.expiries?.size ?? 0;
  }

  /** Removes expired entries. */
  sweep(now: number = Date.now()): void {
    for (const [key, exp] of this.expiries) {
      if (exp <= now) this.expiries.delete(key);
    }
  }
}
