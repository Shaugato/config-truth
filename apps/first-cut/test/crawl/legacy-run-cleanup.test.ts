// The runs an earlier version stored (no ct:run: entry) are found by one listing of ct:snap:, made when a crawl starts,
// before the new run writes anything. The Forge KVS query answers each key with its value and Forge meters reads per
// installation per minute, so a listing made at the finish (the run just published plus every run left behind) is refused
// on a site whose runs are large, every time. These tests use a KVS that refuses a listing reading more than a set number
// of bytes, as that meter does.
import { describe, expect, it } from 'vitest';
import type { CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import type { StageRunner } from '../../src/crawl/stage';
import type { JiraFetch } from '../../src/jira/fetch';
import type { CrawlStatus, ProjectRec, Stage } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import type { KvsLike } from '../../src/store/kvs';
import { SnapshotStore, runIndexKey } from '../../src/store/snapshot-store';

const noFetch: JiraFetch = async () => {
  throw new Error('no network in this test');
};

const PROJECTS: ProjectRec[] = Array.from({ length: 300 }, (_, i) => ({
  id: `${10000 + i}`, key: `P${i}`, name: `Product line ${i} ${'x'.repeat(600)}`, typeKey: 'software', simplified: false,
}));
const ONE_RUN_BYTES = Buffer.byteLength(JSON.stringify(PROJECTS), 'utf8');

/** A KVS whose listing is refused when the values it would return add up to more than `limit` bytes. */
function quotaKvs(limit: number) {
  const inner = memoryKvs();
  const state = { limit, listings: [] as { prefix: string; bytes: number; refused: boolean }[] };
  const kvs: KvsLike = {
    get: (k) => inner.get(k),
    set: (k, v) => inner.set(k, v),
    delete: (k) => inner.delete(k),
    listKeys: async (prefix) => {
      const keys = await inner.listKeys(prefix);
      const bytes = keys.reduce((n, k) => n + Buffer.byteLength(inner.map.get(k) ?? '', 'utf8'), 0);
      const refused = bytes > state.limit;
      state.listings.push({ prefix, bytes, refused });
      if (refused) throw new Error(`KVS query refused: TOO_MANY_REQUESTS (${bytes} bytes)`);
      return keys;
    },
  };
  return { kvs, inner, state };
}

function runners(): StageRunner[] {
  return STAGES.map((stage: Stage): StageRunner => ({
    stage,
    needs: [],
    run: async (ctx) => {
      if (stage === 'projects') await ctx.write('projects', PROJECTS);
      return { done: true, count: 1 };
    },
  }));
}

function status(runId: string): CrawlStatus {
  return { runId, startedAt: '2026-12-22T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
}

async function crawl(kvs: KvsLike, runId: string, logs: string[]): Promise<void> {
  const store = new SnapshotStore(kvs);
  await store.setCurrent(status(runId));
  const deps = { store, fetch: noFetch, runners: runners(), enqueue: async (_e: CrawlEvent) => {}, now: () => new Date('2026-12-22T01:00:00.000Z'), budgetMs: 600_000, reserveMs: 0, log: (l: string) => logs.push(l) };
  await runCrawlEvent({ runId }, deps);
}

/** The runs with keys under ct:snap: (ct:snap:latest is not a run). */
function runsStored(inner: ReturnType<typeof memoryKvs>): string[] {
  return [...new Set([...inner.map.keys()].filter((k) => k.startsWith('ct:snap:') && k !== 'ct:snap:latest').map((k) => k.split(':')[2] as string))].sort();
}

/** A snapshot an earlier version published: stored and latest, with no run index entry and no ct:runs:indexed. */
async function legacyRun(m: ReturnType<typeof quotaKvs>, runId: string): Promise<void> {
  await crawl(m.kvs, runId, []);
  m.inner.map.delete(runIndexKey(runId));
  m.inner.map.delete('ct:runs:indexed');
  m.state.listings.length = 0;
}

describe('runs an earlier version stored, on a site whose runs are too large to list two at once', () => {
  it('the first crawl after the upgrade finds the old run at its start and removes it at its finish; every later finish removes the previous run by the index', async () => {
    const m = quotaKvs(Math.round(ONE_RUN_BYTES * 1.5));
    await legacyRun(m, 'r-legacy');
    const logs: string[] = [];

    await crawl(m.kvs, 'r1', logs);
    expect(runsStored(m.inner)).toEqual(['r1']);
    expect(m.inner.map.has('ct:runs:indexed')).toBe(true);
    // one listing of ct:snap:, made before r1 wrote anything: it read the old run only
    expect(m.state.listings.filter((l) => l.prefix === 'ct:snap:')).toEqual([{ prefix: 'ct:snap:', bytes: expect.any(Number), refused: false }]);
    expect(m.state.listings.find((l) => l.prefix === 'ct:snap:')!.bytes).toBeLessThan(ONE_RUN_BYTES * 1.2);

    for (const r of ['r2', 'r3', 'r4']) await crawl(m.kvs, r, logs);
    expect(runsStored(m.inner)).toEqual(['r4']);
    expect([...m.inner.map.keys()].filter((k) => k.startsWith('ct:run:'))).toEqual([runIndexKey('r4')]);
    expect(m.state.listings.filter((l) => l.prefix === 'ct:snap:')).toHaveLength(1);
    expect(m.state.listings.some((l) => l.refused)).toBe(false);
    expect(logs.some((l) => l.includes('could not'))).toBe(false);
  });

  it('a start listing that is refused does not stop the runs in the index from going, and is tried again at the next start', async () => {
    const m = quotaKvs(Math.round(ONE_RUN_BYTES * 1.5));
    await legacyRun(m, 'r-legacy');
    // the read limit is spent elsewhere this minute: even the old run alone cannot be listed
    m.state.limit = Math.round(ONE_RUN_BYTES * 0.5);
    const logs: string[] = [];

    await crawl(m.kvs, 'r1', logs);
    await crawl(m.kvs, 'r2', logs);
    // r1 was in the index, so r2's finish removed it; the old run is left, and nothing claims it is gone
    expect(runsStored(m.inner)).toEqual(['r-legacy', 'r2']);
    expect(m.inner.map.has('ct:runs:indexed')).toBe(false);
    expect(logs.filter((l) => l.includes('could not be looked for now'))).toHaveLength(2);
    expect(logs.every((l) => !l.includes('the next finished crawl removes'))).toBe(true);
    expect(logs.some((l) => l.startsWith('removed ') && l.includes('r1'))).toBe(true);
    // every refused listing was made at a start, so it never held the run being published
    expect(m.state.listings.filter((l) => l.refused).every((l) => l.bytes < ONE_RUN_BYTES * 2.2)).toBe(true);

    m.state.limit = Math.round(ONE_RUN_BYTES * 2.5);
    await crawl(m.kvs, 'r3', logs);
    expect(runsStored(m.inner)).toEqual(['r3']);
    expect(m.inner.map.has('ct:runs:indexed')).toBe(true);
  });

  it('a delete refused at the finish is logged as tried again after the next finished crawl, and the next finish removes the run', async () => {
    const m = quotaKvs(Number.MAX_SAFE_INTEGER);
    const logs: string[] = [];
    await crawl(m.kvs, 'r1', logs);
    // the run index listing is refused once
    const listKeys = m.kvs.listKeys;
    let refuse = true;
    m.kvs.listKeys = async (prefix) => {
      if (refuse && prefix === 'ct:run:') {
        refuse = false;
        throw new Error('KVS query refused: TOO_MANY_REQUESTS');
      }
      return listKeys(prefix);
    };
    await crawl(m.kvs, 'r2', logs);
    expect(runsStored(m.inner)).toEqual(['r1', 'r2']);
    expect(logs).toContain('the keys of earlier runs could not all be removed now (Error: KVS query refused: TOO_MANY_REQUESTS); they are tried again after the next finished crawl');
    await crawl(m.kvs, 'r3', logs);
    expect(runsStored(m.inner)).toEqual(['r3']);
  });
});
