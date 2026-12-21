// Regressions for the crawl and its store:
// (1) a chunked value is written atomically (a new write generation, then the meta, then the old generation removed), so
//     a KVS set refused half-way through leaves the previous array whole, never a mix of two writes;
// (2) ct:crawl:current (and a run's status) stays one KVS value under Forge's 240 KiB however many fields the folded
//     per-field warning lines list: the warnings of the biggest stages go into a chunked value of their own, and every
//     read gives them back whole; adding a field to a folded line costs the same at 10 as at 10,000 fields;
// (3) jiraJson retries a call that got no answer (the seam rejected) when sending it again cannot change anything.
import { describe, expect, it } from 'vitest';
import { runCrawlEvent } from '../../src/crawl/consumer';
import type { CrawlEvent } from '../../src/crawl/consumer';
import { contextsStage } from '../../src/crawl/contexts';
import { fieldsStage } from '../../src/crawl/fields';
import { screensStage } from '../../src/crawl/screens';
import { addWarning } from '../../src/crawl/shared';
import type { StageRunner } from '../../src/crawl/stage';
import { JiraHttpError, isRepeatableCall, jiraJson } from '../../src/jira/fetch';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import { READ_ONLY_POST_PATHS } from '../../src/jira/node-fetch';
import type { CrawlStatus, FieldRec, FieldSchemeRec } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import type { KvsLike } from '../../src/store/kvs';
import { CHUNK_BYTES, STATUS_INLINE_BYTES, SnapshotStore, inlineWarnings, snapChunkKey, snapKey, warningsKey } from '../../src/store/snapshot-store';
import { fakeCtx, seed } from './fake-ctx';

const KVS_LIMIT = 240 * 1024;

/** A KVS that refuses a value over 240 KiB (as Forge does), records the biggest value, and can refuse chosen keys. */
function testKvs() {
  const inner = memoryKvs();
  let refuse: RegExp | null = null;
  let biggest = 0;
  let sets = 0;
  const kvs: KvsLike & { map: Map<string, string> } = {
    map: inner.map,
    get: inner.get.bind(inner),
    delete: inner.delete.bind(inner),
    listKeys: inner.listKeys.bind(inner),
    async set(key, value) {
      if (refuse && refuse.test(key)) throw new Error(`KVS: rate limited on ${key}`);
      const bytes = Buffer.byteLength(JSON.stringify(value), 'utf8');
      if (bytes > KVS_LIMIT) throw new Error(`KVS: the value of ${key} is ${bytes} bytes, over 240 KiB`);
      biggest = Math.max(biggest, bytes);
      sets += 1;
      await inner.set(key, value);
    },
  };
  return {
    kvs,
    refuseKeys: (re: RegExp | null) => {
      refuse = re;
    },
    biggest: () => biggest,
    sets: () => sets,
  };
}

function scheme(n: number, tag: string): FieldSchemeRec {
  return { id: '1', name: `Default ${tag}`, description: null, isDefault: true, projectIds: [], fieldIds: Array.from({ length: n }, (_, i) => `customfield_${10000 + i}`), reportedFieldsCount: n };
}

function field(n: number): FieldRec {
  return {
    id: `customfield_${10000 + n}`, name: `Field ${n}`, typeKey: null, schemaType: null, schemaItems: null, searcherKey: null, isLocked: false,
    lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: [],
  };
}

const runningStatus = (runId: string): CrawlStatus => ({ runId, startedAt: '2026-12-21T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null });

describe('a KVS write refused half-way through an array leaves the previous array whole', () => {
  it('parts: the second write of a scheme stored in parts is refused at part 1; readArray returns the first write exactly', async () => {
    const t = testKvs();
    const store = new SnapshotStore(t.kvs);
    const first = [scheme(12_000, 'first write')];
    await store.writeArray('r', 'fieldSchemes', first);
    t.refuseKeys(/:fieldSchemes:g2:0\.1$/);
    await expect(store.writeArray('r', 'fieldSchemes', [scheme(11_000, 'second write')])).rejects.toThrow(/rate limited/);
    expect(await store.readArray('r', 'fieldSchemes')).toEqual(first);
    // the next write goes through and reads back whole; no key of generation 1 is left
    t.refuseKeys(null);
    const third = [scheme(11_500, 'third write')];
    await store.writeArray('r', 'fieldSchemes', third);
    expect(await store.readArray('r', 'fieldSchemes')).toEqual(third);
    expect([...t.kvs.map.keys()].filter((k) => k.startsWith('ct:snap:r:fieldSchemes:g1:'))).toEqual([]);
    await store.deleteRun('r');
    expect([...t.kvs.map.keys()].filter((k) => k.startsWith('ct:snap:r:'))).toEqual([]);
  });

  it('plain chunks: a rewrite refused at chunk 1 leaves every record of the previous write, none duplicated or missing', async () => {
    const t = testKvs();
    const store = new SnapshotStore(t.kvs);
    const fields = Array.from({ length: 3000 }, (_, i) => ({ ...field(i), typeKey: 'd'.repeat(100) }));
    expect((await store.writeArray('r', 'fields', fields)).chunks).toBeGreaterThan(2);
    const renamed = fields.map((f) => ({ ...f, name: `${f.name} renamed` }));
    t.refuseKeys(/:fields:g2:1$/);
    await expect(store.writeArray('r', 'fields', renamed)).rejects.toThrow(/rate limited/);
    expect(await store.readArray('r', 'fields')).toEqual(fields);
  });

  it('a value stored before generations (chunks under <key>:<n>) is read, and the next write removes its keys', async () => {
    const t = testKvs();
    const store = new SnapshotStore(t.kvs);
    const old = [field(1), field(2)];
    await t.kvs.set(snapKey('r', 'fields', 0), old);
    await t.kvs.set(snapKey('r', 'fields', 'meta'), { chunks: 1, count: 2 });
    expect(await store.readArray('r', 'fields')).toEqual(old);
    await store.writeArray('r', 'fields', [field(3)]);
    expect(t.kvs.map.has(snapKey('r', 'fields', 0))).toBe(false);
    expect(t.kvs.map.has(snapChunkKey('r', 'fields', 1, 0))).toBe(true);
    expect(await store.readArray('r', 'fields')).toEqual([field(3)]);
  });

  it('a run whose fieldSchemes stage failed on its second checkpoint reads back whole, without the failed stage\'s records', async () => {
    const t = testKvs();
    const store = new SnapshotStore(t.kvs);
    const runId = 'run-x';
    await store.setCurrent(runningStatus(runId));
    const runners: StageRunner[] = STAGES.map((s) => ({
      stage: s,
      needs: [],
      run: async (ctx) => {
        if (s !== 'fieldSchemes') return { done: true, count: 1 };
        await ctx.write('fieldSchemes', [scheme(12_000, 'first write')]);
        t.refuseKeys(/:fieldSchemes:g2:0\.1$/);
        await ctx.write('fieldSchemes', [scheme(11_000, 'second write')]);
        return { done: true, count: 1 };
      },
    }));
    await runCrawlEvent({ runId } as CrawlEvent, {
      store,
      fetch: async () => {
        throw new Error('no network');
      },
      runners,
      enqueue: async () => undefined,
      now: () => new Date('2026-12-21T00:01:00.000Z'),
    });
    t.refuseKeys(null);
    const current = await store.getCurrent();
    expect(current?.stages.fieldSchemes.status).toBe('failed');
    expect(current?.stages.fieldSchemes.error).toMatch(/rate limited/);
    // the snapshot reads back (no torn array); the failed stage's first write is removed with the rest of what it stored
    // (dropFailedStageRecords: a published run never serves part of a stage the reports say was not read)
    const snap = await store.readSnapshot();
    expect(snap?.runId).toBe(runId);
    expect(snap?.fieldSchemes).toEqual([]);
    expect(current?.stages.fieldSchemes.count).toBe(0);
  });
});

/** Every per-field read answers 400; every site-wide list is empty. */
const res = (status: number, body: unknown): JiraResponse => ({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) });
const per400: JiraFetch = async (path) => {
  if (/\/field\/customfield_\d+\/(screens|context)/.test(path)) return res(400, { errorMessages: ['not supported'] });
  return res(200, { startAt: 0, maxResults: 100, total: 0, isLast: true, values: [] });
};

/** A status whose contexts and screens stages list `n` unread fields each, built by the real stages. */
async function statusWithUnread(runId: string, n: number): Promise<CrawlStatus> {
  const fields = Array.from({ length: n }, (_, i) => field(i));
  const status = runningStatus(runId);
  const f = fakeCtx(per400);
  await seed(f, 'projects', []);
  await seed(f, 'fields', fields);
  f.ctx.warn = (m) => addWarning(status.stages.screens.warnings, m);
  await screensStage.run(f.ctx);
  const g = fakeCtx(per400);
  await seed(g, 'fields', fields);
  g.ctx.warn = (m) => addWarning(status.stages.contexts.warnings, m);
  await contextsStage.run(g.ctx);
  status.stages.screens.status = 'done';
  status.stages.contexts.status = 'done';
  return status;
}

describe('the folded per-field warning lines never push a status over 240 KiB', () => {
  it('a status with 10,000 unread fields per kind stays under 240 KiB, and getCurrent, getRunStatus and readSnapshot give every field back', async () => {
    const started = Date.now();
    const status = await statusWithUnread('r10k', 10_000);
    // the fold is no longer quadratic: two stages over 10,000 fields each in a few seconds at most
    expect(Date.now() - started).toBeLessThan(15_000);
    const full = Buffer.byteLength(JSON.stringify(status), 'utf8');
    expect(full).toBeGreaterThan(KVS_LIMIT);
    const last = 'customfield_19999';
    expect(status.stages.contexts.warnings.some((w) => w.includes(` of ${last};`))).toBe(true);
    expect(status.stages.screens.warnings.some((w) => w.includes(`/field/${last}/screens;`))).toBe(true);

    const t = testKvs();
    const store = new SnapshotStore(t.kvs);
    await store.setCurrent(status);
    expect(t.biggest()).toBeLessThanOrEqual(KVS_LIMIT);
    expect(Buffer.byteLength(t.kvs.map.get('ct:crawl:current') ?? '', 'utf8')).toBeLessThanOrEqual(STATUS_INLINE_BYTES);
    for (const v of t.kvs.map.values()) expect(Buffer.byteLength(v, 'utf8')).toBeLessThanOrEqual(CHUNK_BYTES);
    expect(await store.getCurrent()).toEqual(status);

    // saving the same status again writes no warnings chunk again (only ct:crawl:current)
    const before = t.sets();
    await store.setCurrent(status);
    expect(t.sets() - before).toBe(1);

    // the status a run finishes with, and the snapshot a reader gets, hold the full lists too
    const done = { ...status, state: 'done' as const, finishedAt: '2026-12-21T01:00:00.000Z' };
    await store.setRunStatus(done);
    await store.setLatest('r10k', done.finishedAt);
    expect(await store.getRunStatus('r10k')).toEqual(done);
    const snap = await store.readSnapshot();
    expect(snap?.stages.contexts.warnings.some((w) => w.includes(` of ${last};`))).toBe(true);
    expect(snap?.stages.screens.warnings.some((w) => w.includes(`/field/${last}/screens;`))).toBe(true);

    // removing the run removes its kept-outside warnings; ct:crawl:current keeps its own copy
    await store.deleteRun('r10k');
    expect([...t.kvs.map.keys()].filter((k) => k.startsWith('ct:snap:r10k:'))).toEqual([]);
    expect(await store.getCurrent()).toEqual(status);
  });

  it('the consumer saves a run whose screens stage leaves 8,000 fields unread, and the next invocation adds to the full line', async () => {
    const t = testKvs();
    const store = new SnapshotStore(t.kvs);
    const runId = 'r8k';
    const fields = Array.from({ length: 8000 }, (_, i) => field(i));
    await store.setCurrent(runningStatus(runId));
    await store.writeArray(runId, 'projects', []);
    await store.writeArray(runId, 'fields', fields);
    const runners: StageRunner[] = STAGES.map((s) => (s === 'screens' ? screensStage : { stage: s, needs: [], run: async () => ({ done: true, count: 0 }) }));
    await runCrawlEvent({ runId } as CrawlEvent, { store, fetch: per400, runners, enqueue: async () => undefined, now: () => new Date('2026-12-21T00:01:00.000Z') });
    expect(t.biggest()).toBeLessThanOrEqual(KVS_LIMIT);
    const current = await store.getCurrent();
    expect(current?.state).toBe('done');
    // every screen list refused and none read: the stage counts as skipped (wasSkipped), not failed
    expect(current?.stages.screens.status).toBe('skipped');
    expect(current?.stages.screens.error).toBeNull();
    for (const i of [0, 4000, 7999]) expect(current?.stages.screens.warnings.some((w) => w.includes(`/field/customfield_${10000 + i}/screens;`))).toBe(true);
    // the folded line read back is the full one, so a further field is appended to it, not to the short copy
    const warnings = [...(current?.stages.screens.warnings ?? [])];
    addWarning(warnings, 'screens: 400 on /rest/api/3/field/customfield_99999/screens; the screens of customfield_99999 could not be listed (locked or unsupported field)');
    const folded = warnings.find((w) => w.startsWith('screens: the screens of '));
    expect(folded).toMatch(/^screens: the screens of 7951 more fields could not be listed \(400\)/);
    expect(folded).toContain(' /field/customfield_17999/screens;');
    expect(folded?.endsWith(' /field/customfield_99999/screens;')).toBe(true);
  });

  it('when the kept-outside warnings cannot be read back, the short copy stays inline and says how many lines it left out', async () => {
    const t = testKvs();
    const store = new SnapshotStore(t.kvs);
    const status = await statusWithUnread('rx', 6000);
    await store.setCurrent(status);
    const outside = ((await t.kvs.get<{ warningsOutside?: string[] }>('ct:crawl:current'))?.warningsOutside ?? []) as ('contexts' | 'screens')[];
    expect(outside.length).toBeGreaterThan(0);
    for (const stage of outside) for (const k of [...t.kvs.map.keys()]) if (k.startsWith(`${warningsKey('current', stage)}:`)) await t.kvs.delete(k);
    const back = await store.getCurrent();
    for (const stage of outside) {
      const w = back?.stages[stage].warnings ?? [];
      expect(w).toEqual(inlineWarnings(status.stages[stage].warnings));
      expect(Buffer.byteLength(JSON.stringify(w), 'utf8')).toBeLessThanOrEqual(4 * 1024);
    }
    const counting = inlineWarnings(['a: one', 'a: two', '… and 5 more warnings not kept']);
    expect(counting).toEqual(['a: one', 'a: two', '… and 5 more warnings not kept']);
    const long = inlineWarnings(Array.from({ length: 100 }, (_, i) => `a: warning ${i} ${'x'.repeat(200)}`));
    expect(long[long.length - 1]).toMatch(/^… and \d+ more warnings not kept$/);
  });

  it('addWarning folds 10,000 fields per kind in linear time (an earlier version took ~45 s for this), and a line read back from KVS keeps folding', () => {
    const w: string[] = [];
    const started = Date.now();
    for (let i = 0; i < 10_000; i++) addWarning(w, `screens: 400 on /rest/api/3/field/customfield_${10000 + i}/screens; the screens of customfield_${10000 + i} could not be listed (x)`);
    for (let i = 0; i < 10_000; i++) addWarning(w, `contexts: 400 on the context list of customfield_${10000 + i}; its contexts could not be read`);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(w).toHaveLength(52);
    expect(w[50]).toMatch(/^screens: the screens of 9950 more fields could not be listed \(400\)/);
    expect(w[51]).toMatch(/^contexts: the contexts of 10000 more fields could not be read \(400\)/);
    // a new invocation gets a fresh array (no cache): the line is parsed once, a repeat is not added, a new field is
    const again: string[] = JSON.parse(JSON.stringify(w));
    addWarning(again, 'contexts: 404 on the project mapping of customfield_10005; its contexts could not be read');
    expect(again).toEqual(w);
    addWarning(again, 'contexts: 404 on the project mapping of customfield_30000; its contexts could not be read');
    expect(again[51]).toMatch(/^contexts: the contexts of 10001 more fields could not be read \(400, 404\), so where they apply is unknown: of customfield_10000;/);
    expect(again[51]?.endsWith(' of customfield_19999; of customfield_30000;')).toBe(true);
  });

  it('a status under the bound is stored as it is', async () => {
    const t = testKvs();
    const store = new SnapshotStore(t.kvs);
    const status = await statusWithUnread('rs', 100);
    await store.setCurrent(status);
    expect(await t.kvs.get('ct:crawl:current')).toEqual(status);
    expect([...t.kvs.map.keys()].filter((k) => k.includes(':warnings:'))).toEqual([]);
  });
});

describe('jiraJson retries a call that got no answer', () => {
  const ok = res(200, { startAt: 0, maxResults: 50, total: 0, isLast: true, values: [] });

  it('the first fetch rejects (socket hang up) and the second answers 200: jiraJson answers, after a logged 1 s wait', async () => {
    let n = 0;
    const waits: number[] = [];
    const logs: string[] = [];
    const flaky: JiraFetch = async () => {
      n += 1;
      if (n === 1) throw new Error('FetchError: request failed, reason: socket hang up');
      return ok;
    };
    const body = await jiraJson(flaky, '/rest/api/3/field', {}, { sleep: async (ms) => void waits.push(ms), log: (l) => void logs.push(l) });
    expect(body).toMatchObject({ isLast: true });
    expect(n).toBe(2);
    expect(waits).toEqual([1000]);
    expect(logs).toEqual(['retry 1/4 after a network error on /rest/api/3/field: waiting 1000 ms']);
  });

  it('a fetch that keeps rejecting is tried 5 times (1, 2, 4, 8 s apart) and its last error is thrown', async () => {
    let n = 0;
    const waits: number[] = [];
    const down: JiraFetch = async () => {
      n += 1;
      throw new Error(`socket hang up ${n}`);
    };
    await expect(jiraJson(down, '/rest/api/3/field', {}, { sleep: async (ms) => void waits.push(ms) })).rejects.toThrow('socket hang up 5');
    expect(n).toBe(5);
    expect(waits).toEqual([1000, 2000, 4000, 8000]);
  });

  it('a POST that may change something is never sent again; a read-only search is', async () => {
    let n = 0;
    const once: JiraFetch = async () => {
      n += 1;
      if (n === 1) throw new Error('socket hang up');
      return ok;
    };
    const init = { method: 'POST' as const, body: '{}' };
    await expect(jiraJson(once, '/rest/api/3/permissions/check', init, { sleep: async () => undefined })).rejects.toThrow('socket hang up');
    expect(n).toBe(1);
    n = 0;
    await expect(jiraJson(once, '/rest/api/3/search/jql?x=1', init, { sleep: async () => undefined })).resolves.toMatchObject({ isLast: true });
    expect(n).toBe(2);
    expect(isRepeatableCall('/rest/api/3/jql/parse', init)).toBe(true);
    expect(isRepeatableCall('/rest/api/3/field', {})).toBe(true);
    expect(READ_ONLY_POST_PATHS).toContain('/rest/api/3/search/approximate-count');
  });

  it('an answered 4xx is still not retried', async () => {
    let n = 0;
    const refused: JiraFetch = async () => {
      n += 1;
      return res(403, { errorMessages: ['no'] });
    };
    await expect(jiraJson(refused, '/rest/api/3/field', {}, { sleep: async () => undefined })).rejects.toBeInstanceOf(JiraHttpError);
    expect(n).toBe(1);
  });

  it('the fields stage (a core stage) completes when its first call drops the connection once', async () => {
    let n = 0;
    const flaky: JiraFetch = async () => {
      n += 1;
      if (n === 1) throw new Error('FetchError: request failed, reason: socket hang up');
      return ok;
    };
    const f = fakeCtx(flaky);
    // the stage passes no sleep, so the real 1 s backoff runs
    const result = await fieldsStage.run(f.ctx);
    expect(result.done).toBe(true);
    expect(f.logs.some((l) => l.startsWith('retry 1/4 after a network error on '))).toBe(true);
  });
});
