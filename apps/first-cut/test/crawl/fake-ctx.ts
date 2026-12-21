// A StageContext over the real SnapshotStore on an in-memory KVS, so a stage's read/write really round-trip.
import type { JiraFetch } from '../../src/jira/fetch';
import type { ArrayKey, StageContext } from '../../src/crawl/stage';
import type { Snapshot, Stage, StageMeta } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import type { KvsLike } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';

export const RUN_ID = 'run-test-1';

export interface FakeCtx {
  ctx: StageContext;
  warnings: string[];
  logs: string[];
  store: SnapshotStore;
  kvs: KvsLike;
  /** how often outOfTime() was asked */
  timeChecks: () => number;
}

export interface FakeCtxOptions {
  /** outOfTime() answers true from this many calls on (1 = after the first item) */
  outOfTimeAfter?: number;
  cursor?: string | null;
  /** reuse a store (and its KVS) from an earlier invocation, to test resuming */
  store?: SnapshotStore;
  kvs?: KvsLike;
  /** the run's stage metas, as the consumer hands them over (absent by default, as outside the consumer) */
  stages?: Record<Stage, StageMeta>;
}

export function fakeCtx(fetch: JiraFetch, o: FakeCtxOptions = {}): FakeCtx {
  const kvs = o.kvs ?? memoryKvs();
  const store = o.store ?? new SnapshotStore(kvs);
  const warnings: string[] = [];
  const logs: string[] = [];
  let checks = 0;
  const ctx: StageContext = {
    runId: RUN_ID,
    fetch,
    store,
    counter: { calls: 0 },
    warn: (m) => {
      warnings.push(m);
    },
    log: (l) => {
      logs.push(l);
    },
    outOfTime: () => {
      checks += 1;
      return o.outOfTimeAfter !== undefined && checks >= o.outOfTimeAfter;
    },
    read: <K extends ArrayKey>(key: K): Promise<Snapshot[K]> => store.readArray(RUN_ID, key),
    write: async <K extends ArrayKey>(key: K, records: Snapshot[K]): Promise<void> => {
      await store.writeArray(RUN_ID, key, records);
    },
    cursor: o.cursor ?? null,
    ...(o.stages ? { stages: o.stages } : {}),
  };
  return { ctx, warnings, logs, store, kvs, timeChecks: () => checks };
}

/** Seeds an earlier stage's array, the way the consumer would have left it. */
export async function seed<K extends ArrayKey>(f: FakeCtx, key: K, records: Snapshot[K]): Promise<void> {
  await f.store.writeArray(RUN_ID, key, records);
}
