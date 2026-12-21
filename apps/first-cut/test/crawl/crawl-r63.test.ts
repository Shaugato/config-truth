// Regressions for the store: the full warnings a status keeps outside its own value are put back
// whole or the read fails. A KVS error while reading them is thrown, never answered as the 4 KiB short copy, so the
// consumer's next save can never make the short copy the stage's warnings and a snapshot is never judged on it. Only
// when the full list is not stored for the run (its meta gone) does getCurrent answer the short copy, marked
// (hasShortWarnings): no save stores it except a failed run's, and readSnapshot never serves it.
import { describe, expect, it } from 'vitest';
import { markRunFailed, runCrawlEvent } from '../../src/crawl/consumer';
import type { CrawlEvent } from '../../src/crawl/consumer';
import { screensStage } from '../../src/crawl/screens';
import { addWarning } from '../../src/crawl/shared';
import type { StageRunner } from '../../src/crawl/stage';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { CrawlStatus, FieldRec } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import type { KvsLike } from '../../src/store/kvs';
import { STATUS_INLINE_BYTES, ShortWarningsSaveError, SnapshotStore, StoredValueIncompleteError, hasShortWarnings, inlineWarnings, warningsKey } from '../../src/store/snapshot-store';

const res = (status: number, body: unknown): JiraResponse => ({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) });

function field(n: number): FieldRec {
  return {
    id: `customfield_${10000 + n}`, name: `Field ${n}`, typeKey: null, schemaType: null, schemaItems: null, searcherKey: null, isLocked: false,
    lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: [],
  };
}

/** A KVS whose next get of a key matching `failNext` throws once (a rate limit or transient platform error). */
function flakyKvs() {
  const inner = memoryKvs();
  let failNext: RegExp | null = null;
  const kvs: KvsLike = {
    async get(key) {
      if (failNext && failNext.test(key)) {
        failNext = null;
        throw new Error('KVS: 429 too many requests');
      }
      return inner.get(key);
    },
    set: inner.set.bind(inner),
    delete: inner.delete.bind(inner),
    listKeys: inner.listKeys.bind(inner),
  };
  return { inner, kvs, failOnce: (re: RegExp) => void (failNext = re) };
}

const unreadScreens = (i: number) => `screens: 400 on /rest/api/3/field/customfield_${10000 + i}/screens; the screens of customfield_${10000 + i} could not be listed (locked or unsupported field)`;
const markedIn = (w: readonly string[], i: number) => w.some((x) => x.includes(`/field/customfield_${10000 + i}/screens;`));

/** 9,000 fields whose screens all answer 400; the screens stage checkpoints after ~8,000 of them (1 ms per call, 8 s budget). */
async function checkpointedRun(store: SnapshotStore, raw: KvsLike) {
  const runId = 'rA';
  const fields = Array.from({ length: 9000 }, (_, i) => field(i));
  const status: CrawlStatus = { runId, startedAt: '2026-12-21T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
  await store.setCurrent(status);
  await store.writeArray(runId, 'projects', []);
  await store.writeArray(runId, 'fields', fields);
  let t = Date.parse('2026-12-21T00:01:00.000Z');
  const fetch: JiraFetch = async (path) => {
    t += 1;
    if (/\/field\/customfield_\d+\/screens/.test(path)) return res(400, { errorMessages: ['not supported'] });
    if (path.startsWith('/rest/api/3/screens')) return res(200, { startAt: 0, maxResults: 100, total: 1, isLast: true, values: [{ id: 1, name: 'Default Screen' }] });
    return res(200, { startAt: 0, maxResults: 100, total: 0, isLast: true, values: [] });
  };
  const events: CrawlEvent[] = [];
  const runners: StageRunner[] = STAGES.map((s) => (s === 'screens' ? screensStage : { stage: s, needs: [], run: async () => ({ done: true, count: 1 }) }));
  const deps = { store, fetch, runners, enqueue: async (e: CrawlEvent) => void events.push(e), now: () => new Date(t), budgetMs: 8000, reserveMs: 0 };
  const first = await runCrawlEvent({ runId } as CrawlEvent, deps);
  expect(first.handedOver).toBe(true);
  expect((await raw.get<{ warningsOutside?: string[] }>('ct:crawl:current'))?.warningsOutside).toContain('screens');
  const mid = await store.getCurrent();
  for (const i of [100, 2000, 5000, 7000]) expect(markedIn(mid?.stages.screens.warnings ?? [], i)).toBe(true);
  return { runId, deps, events, now: () => new Date(t) };
}

describe('a failed KVS read of the kept-outside warnings is never answered as the short copy', () => {
  it('a KVS error as a resumed invocation reads ct:crawl:current fails the invocation and stores nothing; delivered again, the run publishes every per-field mark', async () => {
    const f = flakyKvs();
    const store = new SnapshotStore(f.kvs);
    const run = await checkpointedRun(store, f.inner);
    const storedBefore = JSON.stringify(await f.inner.get('ct:crawl:current'));

    f.failOnce(/^ct:crawl:current:warnings:screens:meta$/);
    await expect(runCrawlEvent(run.events[0]!, run.deps)).rejects.toThrow('KVS: 429 too many requests');
    // nothing was saved from the short copy: the status and its kept-outside list are as the first invocation left them
    expect(JSON.stringify(await f.inner.get('ct:crawl:current'))).toBe(storedBefore);

    const again = await runCrawlEvent(run.events[0]!, run.deps);
    expect(again.handedOver).toBe(false);
    const end = await store.getCurrent();
    expect(end?.state).toBe('done');
    expect(end?.stages.screens.status).toBe('done');
    const snap = await store.readSnapshot();
    const w = snap?.stages.screens.warnings ?? [];
    expect([100, 2000, 5000, 7000, 8999].filter((i) => !markedIn(w, i))).toEqual([]);
  });

  it('the same KVS error, handled as src/index.ts does (markRunFailed), ends the run failed with the error and every per-field mark kept', async () => {
    const f = flakyKvs();
    const store = new SnapshotStore(f.kvs);
    const run = await checkpointedRun(store, f.inner);
    f.failOnce(/^ct:crawl:current:warnings:screens:meta$/);
    const err = await runCrawlEvent(run.events[0]!, run.deps).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(await markRunFailed(store, run.runId, err, run.now())).toBe(true);
    const end = await store.getCurrent();
    expect(end?.state).toBe('failed');
    expect(end?.stages.screens.status).toBe('failed');
    expect(end?.stages.screens.error).toBe('Error: KVS: 429 too many requests');
    expect(hasShortWarnings(end?.stages.screens)).toBe(false);
    expect([100, 2000, 5000, 7000].filter((i) => !markedIn(end?.stages.screens.warnings ?? [], i))).toEqual([]);
    expect(await f.inner.get('ct:snap:latest')).toBeUndefined();
  });

  it('readSnapshot throws a KVS error on the run\'s kept-outside warnings (no snapshot judged on the short copy); the next read is whole', async () => {
    const f = flakyKvs();
    const store = new SnapshotStore(f.kvs);
    const status: CrawlStatus = { runId: 'rB', startedAt: '2026-12-21T00:00:00.000Z', finishedAt: '2026-12-21T01:00:00.000Z', state: 'done', stages: emptySnapshot('rB', '').stages, lastEventAt: null };
    for (let i = 0; i < 9000; i++) addWarning(status.stages.screens.warnings, unreadScreens(i));
    status.stages.screens.status = 'done';
    await store.setRunStatus(status);
    await store.setLatest('rB', status.finishedAt!);
    expect(markedIn((await store.readSnapshot())?.stages.screens.warnings ?? [], 7000)).toBe(true);

    f.failOnce(/^ct:snap:rB:warnings:screens:meta$/);
    await expect(store.readSnapshot()).rejects.toThrow('KVS: 429 too many requests');
    f.failOnce(/^ct:snap:rB:warnings:screens:meta$/);
    await expect(store.getRunStatus('rB')).rejects.toThrow('KVS: 429 too many requests');
    expect(markedIn((await store.readSnapshot())?.stages.screens.warnings ?? [], 7000)).toBe(true);
  });

  it('a chunk of the current status\'s kept-outside warnings gone under an unchanged meta throws StoredValueIncompleteError from getCurrent', async () => {
    const f = flakyKvs();
    const store = new SnapshotStore(f.kvs);
    const status: CrawlStatus = { runId: 'rC', startedAt: '2026-12-21T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot('rC', '').stages, lastEventAt: null };
    for (let i = 0; i < 9000; i++) addWarning(status.stages.screens.warnings, unreadScreens(i));
    await store.setCurrent(status);
    const chunk = [...f.inner.map.keys()].find((k) => k.startsWith(`${warningsKey('current', 'screens')}:g`))!;
    expect(chunk).toBeDefined();
    await f.inner.delete(chunk);
    await expect(store.getCurrent()).rejects.toBeInstanceOf(StoredValueIncompleteError);
  });

  it('full warnings no longer stored for the run: getCurrent answers the short copy marked, no save stores it as the warnings (a failed run may), getRunStatus and readSnapshot throw', async () => {
    const f = flakyKvs();
    const store = new SnapshotStore(f.kvs);
    const status: CrawlStatus = { runId: 'rD', startedAt: '2026-12-21T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot('rD', '').stages, lastEventAt: null };
    for (let i = 0; i < 9000; i++) addWarning(status.stages.screens.warnings, unreadScreens(i));
    status.stages.screens.status = 'running';
    await store.setCurrent(status);
    await store.setRunStatus({ ...status, state: 'done', finishedAt: '2026-12-21T01:00:00.000Z' });
    for (const k of [...f.inner.map.keys()]) if (k.includes(':warnings:screens')) await f.inner.delete(k);

    const back = await store.getCurrent();
    expect(back?.stages.screens.warnings).toEqual(inlineWarnings(status.stages.screens.warnings));
    expect(hasShortWarnings(back?.stages.screens)).toBe(true);
    expect(hasShortWarnings(back?.stages.contexts)).toBe(false);
    // the consumer's save, finish's run status: refused, so the cut copy never becomes the stage's warnings
    await expect(store.setCurrent(back!)).rejects.toBeInstanceOf(ShortWarningsSaveError);
    await expect(store.setRunStatus({ ...back!, state: 'done', finishedAt: '2026-12-21T02:00:00.000Z' })).rejects.toBeInstanceOf(ShortWarningsSaveError);
    // the run's own status and a snapshot built on it: never the short copy
    await expect(store.getRunStatus('rD')).rejects.toBeInstanceOf(StoredValueIncompleteError);
    await f.inner.set('ct:snap:latest', { runId: 'rD', asOf: '2026-12-21T01:00:00.000Z' });
    await expect(store.readSnapshot()).rejects.toBeInstanceOf(StoredValueIncompleteError);
    await f.inner.delete('ct:snap:rD:status');
    // only ct:crawl:current is left to give the stage metas: still never the short copy
    await expect(store.readSnapshot()).rejects.toBeInstanceOf(StoredValueIncompleteError);

    // the consumer's invocation fails on the refused save, and markRunFailed ends the run failed with the reason
    const runners: StageRunner[] = STAGES.map((s) => ({ stage: s, needs: [], run: async () => ({ done: true, count: 1 }) }));
    await f.inner.set('ct:crawl:next', { runId: 'rD', stage: 'screens', cursor: null });
    const deps = { store, fetch: (async () => res(200, {})) as JiraFetch, runners, enqueue: async () => undefined, now: () => new Date('2026-12-21T03:00:00.000Z') };
    const err = await runCrawlEvent({ runId: 'rD', stage: 'screens', cursor: null }, deps).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ShortWarningsSaveError);
    expect(await markRunFailed(store, 'rD', err, new Date('2026-12-21T03:00:00.000Z'))).toBe(true);
    const failed = await store.getCurrent();
    expect(failed?.state).toBe('failed');
    expect(failed?.stages.screens.error).toBe('ShortWarningsSaveError: the full warnings of the screens stage could not be read back from storage, so the crawl status was not saved with only their first lines');
    expect(failed?.stages.screens.warnings[failed.stages.screens.warnings.length - 1]).toMatch(/^… and \d+ more warnings not kept$/);
  });

  it('a status replaced between its read and the read of its warnings (their meta now names the new run) is read again, not answered as the short copy', async () => {
    const inner = memoryKvs();
    const writer = new SnapshotStore(inner);
    const statusOf = (runId: string): CrawlStatus => {
      const s: CrawlStatus = { runId, startedAt: '2026-12-21T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
      for (let i = 0; i < 9000; i++) addWarning(s.stages.screens.warnings, unreadScreens(runId === 'rE1' ? i : i + 20000));
      return s;
    };
    const a = statusOf('rE1');
    const b = statusOf('rE2');
    expect(Buffer.byteLength(JSON.stringify(a), 'utf8')).toBeGreaterThan(STATUS_INLINE_BYTES);
    await writer.setCurrent(a);
    let hooked = false;
    const racing: KvsLike = {
      get: async <T,>(k: string) => {
        const v = await inner.get<T>(k);
        if (!hooked && k === 'ct:crawl:current') {
          hooked = true;
          await writer.setCurrent(b);
        }
        return v;
      },
      set: inner.set.bind(inner),
      delete: inner.delete.bind(inner),
      listKeys: inner.listKeys.bind(inner),
    };
    const back = await new SnapshotStore(racing).getCurrent();
    expect(back).toEqual(b);
    expect(hasShortWarnings(back?.stages.screens)).toBe(false);
  });
});
