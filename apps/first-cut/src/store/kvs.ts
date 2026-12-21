// The storage seam. In Forge it is @forge/kvs; in tests a Map. Values are JSON objects under 240 KiB each.
export interface KvsLike {
  get<T = unknown>(key: string): Promise<T | undefined>;
  set(key: string, value: unknown): Promise<void>;
  delete(key: string): Promise<void>;
  /** every key with the prefix, in any order (the Forge query API pages at 20-100 keys; the adapter loops) */
  listKeys(prefix: string): Promise<string[]>;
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
  };
}
