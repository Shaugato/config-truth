// The runs an earlier version stored have no ct:run: entry. The one ct:snap:latest names is put in the run index by
// name, so it goes when the next run is published, whatever a listing does. The others (failed or killed runs an
// earlier version could not remove) are found by listing ct:snap:. The Forge KVS query answers each key with its value
// and Forge meters reads per installation per minute, so on a site whose runs are large one whole listing is refused
// every time: the listing is read one bounded slice per crawl invocation, and goes on from where it stopped. These tests
// use a KVS whose listings are refused once the values read in the current minute pass a set number of bytes, as that
// meter does.
import { describe, expect, it } from 'vitest';
import type { CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import type { StageRunner } from '../../src/crawl/stage';
import type { JiraFetch } from '../../src/jira/fetch';
import type { CrawlStatus, ProjectRec, Stage } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import type { KvsLike } from '../../src/store/kvs';
import { LEGACY_LISTING_MAX_TRIES, SnapshotStore, runIndexKey } from '../../src/store/snapshot-store';

const noFetch: JiraFetch = async () => {
  throw new Error('no network in this test');
};

const PROJECTS: ProjectRec[] = Array.from({ length: 300 }, (_, i) => ({
  id: `${10000 + i}`, key: `P${i}`, name: `Product line ${i} ${'x'.repeat(600)}`, typeKey: 'software', simplified: false,
}));
const ONE_RUN_BYTES = Buffer.byteLength(JSON.stringify(PROJECTS), 'utf8');

/** A Forge-like refusal of the per-minute read limit. */
function readLimitError(bytes: number): Error {
  return Object.assign(new Error(`KVS query refused: TOO_MANY_REQUESTS (${bytes} bytes this minute)`), { code: 'TOO_MANY_REQUESTS' });
}

/**
 * A KVS whose listings (whole or by page) are refused once the values they read in the current minute would pass
 * `limit` bytes. `minute()` starts a new minute.
 */
function quotaKvs(limit: number) {
  const inner = memoryKvs();
  const state = { limit, used: 0, listings: [] as { prefix: string; bytes: number; refused: boolean }[], pageFailure: null as null | ((cursor: string | null) => Error | null) };
  const meter = (prefix: string, bytes: number) => {
    const refused = state.used + bytes > state.limit;
    state.listings.push({ prefix, bytes, refused });
    if (refused) throw readLimitError(state.used + bytes);
    state.used += bytes;
  };
  const kvs: KvsLike = {
    get: (k) => inner.get(k),
    set: (k, v) => inner.set(k, v),
    delete: (k) => inner.delete(k),
    listKeys: async (prefix) => {
      const keys = await inner.listKeys(prefix);
      meter(prefix, keys.reduce((n, k) => n + Buffer.byteLength(inner.map.get(k) ?? '', 'utf8'), 0));
      return keys;
    },
    listKeysPage: async (prefix, page) => {
      const fail = state.pageFailure?.(page.cursor) ?? null;
      if (fail) throw fail;
      const p = await inner.listKeysPage!(prefix, page);
      meter(prefix, p.bytes);
      return p;
    },
  };
  return { kvs, inner, state, minute: () => void (state.used = 0) };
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

/** One crawl, in one invocation, in a minute of its own. */
async function crawl(m: ReturnType<typeof quotaKvs>, runId: string, logs: string[], legacySliceBytes?: number): Promise<void> {
  m.minute();
  const store = new SnapshotStore(m.kvs);
  await store.setCurrent(status(runId));
  const deps = {
    store, fetch: noFetch, runners: runners(), enqueue: async (_e: CrawlEvent) => {}, now: () => new Date('2026-12-22T01:00:00.000Z'), budgetMs: 600_000, reserveMs: 0,
    log: (l: string) => logs.push(l), ...(legacySliceBytes === undefined ? {} : { legacySliceBytes }),
  };
  await runCrawlEvent({ runId }, deps);
}

/** The runs with keys under ct:snap: (ct:snap:latest is not a run). */
function runsStored(inner: ReturnType<typeof memoryKvs>): string[] {
  return [...new Set([...inner.map.keys()].filter((k) => k.startsWith('ct:snap:') && k !== 'ct:snap:latest').map((k) => k.split(':')[2] as string))].sort();
}

/** What an earlier version left: `latest` published, and `leftovers` (runs it could not remove), none in the run index. */
async function legacyStore(m: ReturnType<typeof quotaKvs>, latest: string, leftovers: string[] = []): Promise<void> {
  await crawl(m, latest, []);
  const store = new SnapshotStore(m.kvs);
  for (const r of leftovers) await store.writeArray(r, 'projects', PROJECTS);
  for (const r of [latest, ...leftovers]) m.inner.map.delete(runIndexKey(r));
  m.inner.map.delete('ct:runs:indexed');
  m.inner.map.delete('ct:runs:indexing');
  m.state.listings.length = 0;
}

describe('runs an earlier version stored, on a site whose runs are too large to list at once', () => {
  it('the snapshot an earlier version published goes when the next run is published, even when no listing of ct:snap: can be made', async () => {
    const m = quotaKvs(Math.round(ONE_RUN_BYTES * 1.5));
    await legacyStore(m, 'r-legacy');
    // the read limit is spent elsewhere this minute: not even one page can be listed
    m.state.pageFailure = () => readLimitError(0);
    const logs: string[] = [];

    await crawl(m, 'r1', logs);
    expect(runsStored(m.inner)).toEqual(['r1']);
    expect(logs.some((l) => l.startsWith('runs an earlier version of the app stored: r-legacy;'))).toBe(true);
    expect(logs.some((l) => l.includes('could not all be looked for now') && l.endsWith('the search goes on at the next invocation'))).toBe(true);
    expect(logs.every((l) => !l.includes('the next finished crawl removes'))).toBe(true);
    expect(m.inner.map.has('ct:runs:indexed')).toBe(false);

    // the listing can be made again: it ends, and every later finish removes the previous run by the index
    m.state.pageFailure = null;
    for (const r of ['r2', 'r3']) await crawl(m, r, logs);
    expect(runsStored(m.inner)).toEqual(['r3']);
    expect(m.inner.map.has('ct:runs:indexed')).toBe(true);
    expect([...m.inner.map.keys()].filter((k) => k.startsWith('ct:run:'))).toEqual([runIndexKey('r3')]);
  });

  it('runs an earlier version left behind are found by a listing read one slice per invocation, never past the read limit, and removed', async () => {
    // a minute's reads hold 14 runs (Forge: about 40 MB); 16 runs were left behind besides the latest snapshot, so one
    // whole listing would be refused; a slice reads 1 run's bytes and at most one page past it (20 keys, about 7 runs)
    const m = quotaKvs(ONE_RUN_BYTES * 14);
    const leftovers = Array.from({ length: 16 }, (_, i) => `l${String(i + 1).padStart(2, '0')}`);
    await legacyStore(m, 'r-legacy', leftovers);
    expect(runsStored(m.inner)).toEqual([...leftovers, 'r-legacy']);
    await expect(m.kvs.listKeys('ct:snap:')).rejects.toThrow(/TOO_MANY_REQUESTS/);
    m.state.listings.length = 0;
    const logs: string[] = [];

    const runs = ['r1', 'r2', 'r3', 'r4', 'r5', 'r6'];
    for (const r of runs) await crawl(m, r, logs, ONE_RUN_BYTES);
    expect(runsStored(m.inner)).toEqual(['r6']);
    expect(m.inner.map.has('ct:runs:indexed')).toBe(true);
    expect(m.inner.map.has('ct:runs:indexing')).toBe(false);
    // no listing was refused, each was one page, and the search took more than one invocation
    expect(m.state.listings.some((l) => l.refused)).toBe(false);
    const pages = m.state.listings.filter((l) => l.prefix === 'ct:snap:');
    expect(pages.length).toBeGreaterThan(1);
    expect(pages.every((l) => l.bytes <= ONE_RUN_BYTES * 8)).toBe(true);
    expect(logs.filter((l) => l === 'the search for runs an earlier version of the app stored goes on at the next invocation').length).toBeGreaterThan(0);
    for (const r of leftovers) expect(logs.some((l) => l.startsWith('runs an earlier version of the app stored:') && l.includes(r))).toBe(true);
  });

  it('a delete refused at the finish is logged as tried again after the next finished crawl, and the next finish removes the run', async () => {
    const m = quotaKvs(Number.MAX_SAFE_INTEGER);
    const logs: string[] = [];
    await crawl(m, 'r1', logs);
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
    await crawl(m, 'r2', logs);
    expect(runsStored(m.inner)).toEqual(['r1', 'r2']);
    expect(logs).toContain('the keys of earlier runs could not all be removed now (Error: KVS query refused: TOO_MANY_REQUESTS); they are tried again after the next finished crawl');
    await crawl(m, 'r3', logs);
    expect(runsStored(m.inner)).toEqual(['r3']);
  });
});

describe('indexLegacyRuns: where the listing goes on', () => {
  it('a listing refused by the read limit keeps its cursor; a saved cursor the query no longer takes is dropped, so the next call starts over', async () => {
    const m = quotaKvs(Number.MAX_SAFE_INTEGER);
    const leftovers = Array.from({ length: 10 }, (_, i) => `l${String(i + 1).padStart(2, '0')}`);
    await legacyStore(m, 'r-legacy', leftovers);
    const store = new SnapshotStore(m.kvs);

    const first = await store.indexLegacyRuns(1);
    expect(first.done).toBe(false);
    const saved = (await m.inner.get<{ cursor: string | null; tries: number }>('ct:runs:indexing'))!;
    expect(saved.cursor).not.toBeNull();
    expect(saved.tries).toBe(1);

    m.state.pageFailure = () => readLimitError(0);
    expect((await store.indexLegacyRuns(1)).error).toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(await m.inner.get('ct:runs:indexing')).toEqual({ cursor: saved.cursor, tries: 2 });

    m.state.pageFailure = (cursor) => (cursor === null ? null : new Error('invalid cursor'));
    expect(await store.indexLegacyRuns(1)).toMatchObject({ done: false, error: new Error('invalid cursor') });
    expect(await m.inner.get('ct:runs:indexing')).toEqual({ cursor: null, tries: 3 });

    m.state.pageFailure = null;
    const last = await store.indexLegacyRuns();
    expect(last.done).toBe(true);
    expect(await m.inner.get('ct:runs:indexed')).toEqual({ v: 1 });
    for (const r of ['r-legacy', ...leftovers]) expect(m.inner.map.has(runIndexKey(r))).toBe(true);
  });

  it('is given up after LEGACY_LISTING_MAX_TRIES invocations, and never lists again', async () => {
    const m = quotaKvs(Number.MAX_SAFE_INTEGER);
    await legacyStore(m, 'r-legacy', ['l1']);
    await m.kvs.set('ct:runs:indexing', { cursor: null, tries: LEGACY_LISTING_MAX_TRIES });
    const store = new SnapshotStore(m.kvs);
    expect(await store.indexLegacyRuns()).toEqual({ found: ['r-legacy'], done: true, gaveUp: true });
    expect(await m.inner.get('ct:runs:indexed')).toEqual({ v: 1, gaveUp: true });
    expect(m.state.listings).toEqual([]);
    expect(await store.indexLegacyRuns()).toEqual({ found: [], done: true, gaveUp: false });
    expect(m.state.listings).toEqual([]);
  });
});
