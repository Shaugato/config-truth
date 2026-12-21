// The storage seam. In Forge it is @forge/kvs; in tests a Map. Values are JSON objects under 240 KiB each.
export interface KvsLike {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** every key with the prefix, in any order (the Forge query API pages at 20-100 keys; the adapter loops) */
  listKeys(prefix: string): Promise<string[]>;
  /**
   * One page of the keys with the prefix, in key order, from `cursor` (the page's own `cursor` when it is not the last;
   * null when it is), with how many bytes of values the page read: the Forge query answers each key with its value, and
   * Forge meters those reads per minute. Optional: without it a listing reads every key at once (listKeys).
   */
  listKeysPage?(prefix: string, page: { cursor: string | null; limit: number }): Promise<KeysPage>;
}

/** A page of listKeysPage. */
export interface KeysPage {
  keys: string[];
  /** UTF-8 bytes of the values the page read with its keys */
  bytes: number;
  /** where the next page starts; null when this page was the last */
  cursor: string | null;
}

export function memoryKvs(): KvsLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    async get<T>(key: string) {
      const v = map.get(key);
      return v === undefined ? undefined : (JSON.parse(v) as T);
    },
    async set(key, value) {
      map.set(key, JSON.stringify(value));
    },
    async delete(key) {
      map.delete(key);
    },
    async listKeys(prefix) {
      return [...map.keys()].filter((k) => k.startsWith(prefix));
    },
    async listKeysPage(prefix, page) {
      // the cursor is the last key the previous page gave; the next page starts after it
      const all = [...map.keys()].filter((k) => k.startsWith(prefix) && (page.cursor === null || k > page.cursor)).sort();
      const keys = all.slice(0, Math.max(1, page.limit));
      const bytes = keys.reduce((n, k) => n + Buffer.byteLength(map.get(k) ?? '', 'utf8'), 0);
      return { keys, bytes, cursor: keys.length < all.length ? (keys[keys.length - 1] ?? null) : null };
    },
  };
}
