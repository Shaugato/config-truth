// The Forge adapter for the storage seam. Nothing else in src/ imports @forge/kvs.
import { kvs, WhereConditions } from '@forge/kvs';
import type { KvsLike } from '../store/kvs';

export function forgeKvs(): KvsLike {
  return {
    async get<T>(key: string) {
      return (await kvs.get(key)) as T | undefined;
    },
    async set(key, value) {
      await kvs.set(key, value as never);
    },
    async delete(key) {
      await kvs.delete(key);
    },
    async listKeys(prefix) {
      const keys: string[] = [];
      let cursor: string | undefined;
      for (;;) {
        let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
        if (cursor) q = q.cursor(cursor);
        const page = await q.getMany();
        for (const r of page.results) keys.push(r.key);
        if (!page.nextCursor || page.results.length === 0) return keys;
        cursor = page.nextCursor;
      }
    },
  };
}
