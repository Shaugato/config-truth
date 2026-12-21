// Removing earlier runs when a crawl finishes reads the run index (ct:run:<runId>), not a listing of ct:snap:.
// The Forge KVS query (@forge/kvs 2.1.2 query().getMany()) answers every key it lists with its value, and Forge meters
// reads by size, so a ct:snap: listing reads every chunk of the run just published and of the run it replaces.
// These tests count what a listing returns as values read, as Forge does.
import { describe, expect, it } from 'vitest';
import type { CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import type { StageRunner } from '../../src/crawl/stage';
import type { JiraFetch } from '../../src/jira/fetch';
import type { CrawlStatus, FilterRec, ProjectRec, Stage } from '../../src/model/types';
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
const FILTERS: FilterRec[] = [
  { id: '10052', name: 'Open S1 incidents', jql: 'project in (APPS, ITS) AND Severity = "S1 Critical"', sharing: 'project', sharedProjectIds: ['10036'], favouritedCount: 0, subscriptionCount: 0 },
];

/** A KVS that records every key read: a get, and every key a listing returns (Forge returns each with its value). */
function meteredKvs(inner = memoryKvs()) {
  const read: string[] = [];
  const listed: string[] = [];
  let failListing = false;
  const kvs: KvsLike = {
    get: async (k) => {
      read.push(k);
      return inner.get(k);
    },
    set: (k, v) => inner.set(k, v),
    delete: (k) => inner.delete(k),
    listKeys: async (prefix) => {
      if (failListing) throw new Error('KVS query refused (429)');
      listed.push(prefix);
      const keys = await inner.listKeys(prefix);
      read.push(...keys);
      return keys;
    },
  };
  return { kvs, inner, read, listed, failListing: (v: boolean) => (failListing = v) };
}

const chunkKey = (runId: string) => new RegExp(`^ct:snap:${runId}:[A-Za-z]+:(?:g\\d+:)?\\d+(?:\\.\\d+)?$`);

async function writeRun(store: SnapshotStore, runId: string): Promise<void> {
  await store.writeArray(runId, 'projects', PROJECTS);
  await store.writeArray(runId, 'filters', FILTERS);
}

function status(runId: string): CrawlStatus {
  return { runId, startedAt: '2026-12-22T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
}

/** Runners that write the projects and filters arrays, as real stages do, and finish every other stage. */
function writingRunners(): StageRunner[] {
  return STAGES.map((stage: Stage): StageRunner => ({
    stage,
    needs: [],
    run: async (ctx) => {
      if (stage === 'projects') await ctx.write('projects', PROJECTS);
      if (stage === 'filters') await ctx.write('filters', FILTERS);
      return { done: true, count: 1 };
    },
  }));
}

async function crawl(store: SnapshotStore, runId: string, logs: string[]): Promise<void> {
  await store.setCurrent(status(runId));
  const deps = { store, fetch: noFetch, runners: writingRunners(), enqueue: async (_e: CrawlEvent) => {}, now: () => new Date('2026-12-22T01:00:00.000Z'), budgetMs: 600_000, reserveMs: 0, log: (l: string) => logs.push(l) };
  await runCrawlEvent({ runId }, deps);
}

describe('run index: deleteRunsExcept', () => {
  it('reads no chunk of the run it keeps or of the run it removes, and never lists ct:snap:', async () => {
    const m = meteredKvs();
    const store = new SnapshotStore(m.kvs);
    await writeRun(store, 'r-old');
    await writeRun(store, 'r-new');
    await m.kvs.set('ct:runs:indexed', { v: 1 });
    expect(await m.inner.get(runIndexKey('r-old'))).toEqual({ runId: 'r-old', oldRecords: false });
    m.read.length = 0;

    const removed = await new SnapshotStore(m.kvs).deleteRunsExcept(['r-new']);
    expect(removed.runIds).toEqual(['r-old']);
    expect(m.listed).not.toContain('ct:snap:');
    expect(m.read.filter((k) => chunkKey('r-new').test(k) || chunkKey('r-old').test(k))).toEqual([]);
    expect([...m.inner.map.keys()].filter((k) => k.startsWith('ct:snap:r-old:') || k === runIndexKey('r-old'))).toEqual([]);
    expect(m.inner.map.has(runIndexKey('r-new'))).toBe(true);
    expect((await store.readArray('r-new', 'projects')).length).toBe(PROJECTS.length);
  });

  it('after an upgrade, indexLegacyRuns lists ct:snap: once and indexes the runs earlier versions left; deleteRunsExcept then removes them by the index', async () => {
    const m = meteredKvs();
    const store = new SnapshotStore(m.kvs);
    await writeRun(store, 'r-legacy');
    await writeRun(store, 'r-latest');
    // earlier versions kept no run index
    await m.kvs.delete(runIndexKey('r-legacy'));
    await m.kvs.delete(runIndexKey('r-latest'));

    expect((await new SnapshotStore(m.kvs).indexLegacyRuns()).found.sort()).toEqual(['r-latest', 'r-legacy']);
    expect(m.listed).toEqual(['ct:snap:']);
    expect(await m.inner.get('ct:runs:indexed')).toEqual({ v: 1 });
    // a run an earlier version wrote may hold records scrubRun cleans
    expect(await m.inner.get(runIndexKey('r-latest'))).toEqual({ runId: 'r-latest', oldRecords: true });

    m.listed.length = 0;
    const first = await new SnapshotStore(m.kvs).deleteRunsExcept(['r-latest']);
    expect(first.runIds).toEqual(['r-legacy']);
    expect(m.listed).not.toContain('ct:snap:');
    expect([...m.inner.map.keys()].some((k) => k.startsWith('ct:snap:r-legacy:'))).toBe(false);
    // once the index is complete, it never lists ct:snap: again
    expect(await new SnapshotStore(m.kvs).indexLegacyRuns()).toEqual({ found: [], done: true, gaveUp: false });
    expect(m.listed).not.toContain('ct:snap:');

    await writeRun(new SnapshotStore(m.kvs), 'r-next');
    const second = await new SnapshotStore(m.kvs).deleteRunsExcept(['r-next']);
    expect(second.runIds).toEqual(['r-latest']);
    expect(m.listed).not.toContain('ct:snap:');
  });

  it('deleteRunsExcept never lists ct:snap:, even before the runs earlier versions left are indexed', async () => {
    const m = meteredKvs();
    const store = new SnapshotStore(m.kvs);
    await writeRun(store, 'r-legacy');
    await m.kvs.delete(runIndexKey('r-legacy'));
    await writeRun(store, 'r-old');
    await writeRun(store, 'r-new');
    const removed = await new SnapshotStore(m.kvs).deleteRunsExcept(['r-new']);
    expect(removed.runIds).toEqual(['r-old']);
    expect(m.listed).not.toContain('ct:snap:');
    expect(m.inner.map.has('ct:runs:indexed')).toBe(false);
  });

  it('a run whose delete stopped part way stays in the index, so the next cleanup removes the rest', async () => {
    const m = meteredKvs();
    const store = new SnapshotStore(m.kvs);
    await writeRun(store, 'r-old');
    await m.kvs.set('ct:runs:indexed', { v: 1 });
    // a delete that stopped after the metas: the chunks are left, and so is the index entry
    await m.kvs.delete('ct:snap:r-old:projects:meta');
    await m.kvs.delete('ct:snap:r-old:filters:meta');
    expect([...m.inner.map.keys()].filter((k) => chunkKey('r-old').test(k)).length).toBeGreaterThan(0);
    const removed = await new SnapshotStore(m.kvs).deleteRunsExcept([]);
    expect(removed.runIds).toEqual(['r-old']);
    expect([...m.inner.map.keys()].filter((k) => k.startsWith('ct:snap:r-old:') || k.startsWith('ct:run:'))).toEqual([]);
  });
});

describe('run index: a finished crawl', () => {
  it('a run this version wrote is published without reading its arrays again (no scrub), and the previous run is removed by index', async () => {
    const m = meteredKvs();
    const logs: string[] = [];
    await crawl(new SnapshotStore(m.kvs), 'r1', logs);
    expect((await new SnapshotStore(m.kvs).getLatest())?.runId).toBe('r1');
    m.read.length = 0;
    m.listed.length = 0;

    await crawl(new SnapshotStore(m.kvs), 'r2', logs);
    expect((await new SnapshotStore(m.kvs).getLatest())?.runId).toBe('r2');
    expect(m.listed).not.toContain('ct:snap:');
    // the finish reads no chunk of the run it publishes (no scrub) nor of the run it removes
    expect(m.read.filter((k) => chunkKey('r1').test(k) || chunkKey('r2').test(k))).toEqual([]);
    expect([...m.inner.map.keys()].filter((k) => k.startsWith('ct:snap:r1:'))).toEqual([]);
    expect(logs.some((l) => l.startsWith('removed ') && l.includes('r1'))).toBe(true);
  });

  it('a failed cleanup is logged, the run stays done, and the next finished crawl removes what was left', async () => {
    const m = meteredKvs();
    const logs: string[] = [];
    await crawl(new SnapshotStore(m.kvs), 'r1', logs);
    m.failListing(true);
    await expect(crawl(new SnapshotStore(m.kvs), 'r2', logs)).resolves.toBeUndefined();
    const store = new SnapshotStore(m.kvs);
    expect((await store.getCurrent())?.state).toBe('done');
    expect((await store.getLatest())?.runId).toBe('r2');
    expect(logs.some((l) => l.includes('could not all be removed now') && l.includes('KVS query refused'))).toBe(true);
    expect([...m.inner.map.keys()].some((k) => k.startsWith('ct:snap:r1:'))).toBe(true);
    expect(m.inner.map.has(runIndexKey('r1'))).toBe(true);

    m.failListing(false);
    await crawl(new SnapshotStore(m.kvs), 'r3', logs);
    expect([...m.inner.map.keys()].filter((k) => k.startsWith('ct:snap:r1:') || k.startsWith('ct:snap:r2:'))).toEqual([]);
    expect([...m.inner.map.keys()].filter((k) => k.startsWith('ct:run:'))).toEqual([runIndexKey('r3')]);
  });
});
