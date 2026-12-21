// Regressions for the crawl:
// (1) Jira does not trim a written field name: `"Severity " = x` and `Severity\u0020 = x` answer "Field 'Severity ' does
//     not exist" (strict jql/parse on the test site, 21 Dec 2026; the same for ' Severity', 'customfield_10114 ',
//     'cf[10114] ', 'filter ' and 'project '), so such a token is no reference to Severity;
// (2) finish() publishes (run status, ct:snap:latest) before it saves ct:crawl:current as done, so a KVS failure while
//     publishing leaves the run running and markRunFailed records it;
// (3) one record too big for one KVS value (a field scheme holding 13,000 fields) is stored in parts, each under
//     Forge's 240 KiB, and read back whole.
import { describe, expect, it } from 'vitest';
import { markRunFailed, publishFailedWarning, runCrawlEvent } from '../../src/crawl/consumer';
import type { CrawlEvent } from '../../src/crawl/consumer';
import { fieldSchemesStage } from '../../src/crawl/field-schemes';
import { findJqlFieldRefs, findJqlFilterInclusions } from '../../src/crawl/jql-refs';
import type { StageRunner } from '../../src/crawl/stage';
import type { JiraFetch } from '../../src/jira/fetch';
import type { AutomationImport, CrawlStatus, FieldRec, ProjectRec } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import type { KvsLike } from '../../src/store/kvs';
import { CHUNK_BYTES, SnapshotStore, autoKey, partKey, snapChunkKey, snapKey, splitText } from '../../src/store/snapshot-store';
import { RUN_ID, fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';

const FIELDS = [
  { id: 'customfield_10114', name: 'Severity', clauseNames: ['cf[10114]', 'Severity', 'Severity[Dropdown]'] },
  { id: 'customfield_10115', name: 'Customer impact', clauseNames: ['Customer impact[Dropdown]', 'cf[10115]', 'Customer impact'] },
];
const SYSTEM = [
  { id: 'project', name: 'Project', clauseNames: ['project'] },
  { id: 'summary', name: 'Summary', clauseNames: ['summary'] },
];

describe('written names are not trimmed', () => {
  it('"Severity " = x and Severity\\u0020 = x give no ref; Severity = x still does', () => {
    expect(findJqlFieldRefs('"Severity " = "S1 Critical"', FIELDS, SYSTEM)).toEqual([]);
    expect(findJqlFieldRefs('Severity\\u0020 = "S1 Critical"', FIELDS, SYSTEM)).toEqual([]);
    expect(findJqlFieldRefs('Severity\\  = "S1 Critical"', FIELDS, SYSTEM)).toEqual([]);
    expect(findJqlFieldRefs('" Severity" = "S1 Critical"', FIELDS, SYSTEM)).toEqual([]);
    expect(findJqlFieldRefs('project = APPS ORDER BY "Severity "', FIELDS, SYSTEM)).toEqual([]);
    expect(findJqlFieldRefs('Severity = "S1 Critical"', FIELDS, SYSTEM)).toEqual([{ fieldId: 'customfield_10114', form: 'NAME', asWritten: 'Severity', place: 'where' }]);
    // an escaped space inside the name is still the name
    expect(findJqlFieldRefs('Customer\\u0020impact = x', FIELDS, SYSTEM).map((r) => r.fieldId)).toEqual(['customfield_10115']);
  });

  it('a padded customfield_ id, cf[] in quotes or filter clause names nothing', () => {
    expect(findJqlFieldRefs('"customfield_10114 " = x', FIELDS, SYSTEM)).toEqual([]);
    expect(findJqlFieldRefs('" customfield_10114" = x', FIELDS, SYSTEM)).toEqual([]);
    expect(findJqlFieldRefs('"cf[10114] " = x', FIELDS, SYSTEM)).toEqual([]);
    expect(findJqlFieldRefs('"customfield_10114" = x', FIELDS, SYSTEM).map((r) => r.fieldId)).toEqual(['customfield_10114']);
    expect(findJqlFilterInclusions('"filter " = 10052')).toEqual([]);
    expect(findJqlFilterInclusions('"filter" = 10052').map((f) => f.values)).toEqual([['10052']]);
  });

  it('a clause name Jira lists with padding is still indexed trimmed', () => {
    const padded = [{ id: 'customfield_10114', name: 'Severity', clauseNames: [' Severity '] }];
    expect(findJqlFieldRefs('Severity = x', padded, SYSTEM).map((r) => r.fieldId)).toEqual(['customfield_10114']);
  });
});

function statusOf(runId: string): CrawlStatus {
  return { runId, startedAt: '2026-12-21T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
}

/** A memory KVS whose set throws on keys matching `failOn` (while armed). */
function failingKvs(failOn: RegExp): KvsLike & { arm: (on: boolean) => void } {
  const inner = memoryKvs();
  let armed = true;
  return {
    get: inner.get.bind(inner),
    delete: inner.delete.bind(inner),
    listKeys: inner.listKeys.bind(inner),
    async set(key, value) {
      if (armed && failOn.test(key)) throw new Error('KVS: transient failure');
      await inner.set(key, value);
    },
    arm: (on) => {
      armed = on;
    },
  };
}

const runners: StageRunner[] = STAGES.map((s) => ({ stage: s, needs: [], run: async () => ({ done: true, count: 1 }) }));
const noFetch: JiraFetch = async () => {
  throw new Error('no network');
};

async function runAndMark(kvs: KvsLike, runId: string) {
  const store = new SnapshotStore(kvs);
  await store.setCurrent(statusOf(runId));
  let thrown: unknown = null;
  try {
    await runCrawlEvent({ runId } as CrawlEvent, { store, fetch: noFetch, runners, enqueue: async () => undefined, now: () => new Date('2026-12-21T00:01:00.000Z') });
  } catch (e) {
    thrown = e;
  }
  // what src/index.ts does next
  const marked = await markRunFailed(store, runId, thrown, new Date('2026-12-21T00:01:01.000Z'));
  return { store, thrown, marked };
}

describe('finish(): published before it is marked done', () => {
  it('a KVS failure on ct:snap:<run>:status leaves the run running; markRunFailed marks it failed with the reason', async () => {
    const { store, thrown, marked } = await runAndMark(failingKvs(/^ct:snap:[^:]+:status$/), 'run-a');
    expect(String(thrown)).toMatch(/transient failure/);
    expect(marked).toBe(true);
    const current = await store.getCurrent();
    expect(current?.state).toBe('failed');
    expect(current?.finishedAt).toBe('2026-12-21T00:01:01.000Z');
    const last = STAGES[STAGES.length - 1]!;
    expect(current?.stages[last].warnings).toContain(publishFailedWarning(last, 'Error: KVS: transient failure'));
    // no stage is called failed: every stage did its work
    expect(STAGES.filter((s) => current?.stages[s].status === 'failed')).toEqual([]);
    expect(await store.getLatest()).toBeNull();
    expect(await store.readSnapshot()).toBeNull();
  });

  it('a KVS failure on ct:snap:latest does the same, and the earlier snapshot stays the latest', async () => {
    const kvs = failingKvs(/^ct:snap:latest$/);
    kvs.arm(false);
    const store = new SnapshotStore(kvs);
    await store.setLatest('run-old', '2026-12-20T00:00:00.000Z');
    kvs.arm(true);
    const { thrown, marked } = await runAndMark(kvs, 'run-b');
    expect(String(thrown)).toMatch(/transient failure/);
    expect(marked).toBe(true);
    expect((await store.getCurrent())?.state).toBe('failed');
    expect((await store.getLatest())?.runId).toBe('run-old');
  });

  it('a KVS failure on the last save of ct:crawl:current, after publishing: markRunFailed marks the run done', async () => {
    const inner = memoryKvs();
    let currentSaves = 0;
    const kvs: KvsLike = {
      get: inner.get.bind(inner),
      delete: inner.delete.bind(inner),
      listKeys: inner.listKeys.bind(inner),
      async set(key, value) {
        if (key === 'ct:crawl:current' && (value as CrawlStatus).state === 'done' && currentSaves++ === 0) throw new Error('KVS: transient failure');
        await inner.set(key, value);
      },
    };
    const { store, thrown, marked } = await runAndMark(kvs, 'run-c');
    expect(String(thrown)).toMatch(/transient failure/);
    expect(marked).toBe(true);
    const current = await store.getCurrent();
    expect(current?.state).toBe('done');
    expect(current?.finishedAt).toBe('2026-12-21T00:01:00.000Z');
    expect((await store.getLatest())?.runId).toBe('run-c');
    expect((await store.readSnapshot())?.runId).toBe('run-c');
  });

  it('with no failure, the run status, latest and current all say done', async () => {
    const { store, thrown, marked } = await runAndMark(memoryKvs(), 'run-d');
    expect(thrown).toBeNull();
    expect(marked).toBe(false);
    expect((await store.getCurrent())?.state).toBe('done');
    expect((await store.getRunStatus('run-d'))?.state).toBe('done');
    expect((await store.getLatest())?.runId).toBe('run-d');
  });
});

const KVS_LIMIT = 240 * 1024;

/** A memory KVS that refuses a value over Forge's 240 KiB, as @forge/kvs does. */
function cappedKvs(): KvsLike & { readonly map: Map<string, string>; biggest: () => number } {
  const inner = memoryKvs();
  let biggest = 0;
  return {
    map: inner.map,
    get: inner.get.bind(inner),
    delete: inner.delete.bind(inner),
    listKeys: inner.listKeys.bind(inner),
    async set(key, value) {
      const n = Buffer.byteLength(JSON.stringify(value), 'utf8');
      biggest = Math.max(biggest, n);
      if (n > KVS_LIMIT) throw new Error(`KVS value for ${key} is ${n} bytes, over 240 KiB`);
      await inner.set(key, value);
    },
    biggest: () => biggest,
  };
}

function field(n: number): FieldRec {
  return {
    id: `customfield_${10000 + n}`, name: `Field ${n}`, typeKey: null, schemaType: null, schemaItems: null, searcherKey: null, isLocked: false,
    lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: [],
  };
}

function project(n: number): ProjectRec {
  return { id: String(20000 + n), key: `P${n}`, name: `Project ${n}`, typeKey: 'software', simplified: false };
}

describe('one record too big for one KVS value', () => {
  it('fieldSchemes stage: a scheme holding 13,000 fields and 16,000 projects is stored in parts and read back whole', async () => {
    const fields = Array.from({ length: 13_000 }, (_, i) => field(i));
    const projects = Array.from({ length: 16_000 }, (_, i) => project(i));
    const fieldRows = fields.map((f) => ({ fieldId: f.id, allowedOperations: ['REMOVE', 'CHANGE_REQUIRED', 'CHANGE_DESCRIPTION'], parameters: { isRequired: false } }));
    const jira = fakeJira([
      { path: '/rest/api/3/config/fieldschemes', paged: { items: [{ id: 1, name: 'Default field scheme', isDefault: true, fieldsCount: fields.length }], style: 'offset', pageSize: 100 } },
      { path: '/rest/api/3/issuetype', body: [] },
      { path: /issuetypescheme\/project/, paged: { items: [], style: 'offset', pageSize: 50 } },
      { path: /issuetypescheme\/mapping/, paged: { items: [], style: 'offset', pageSize: 50 } },
      { path: '/rest/api/3/config/fieldschemes/1/projects', paged: { items: projects.map((p) => ({ id: p.id, key: p.key, deleted: false })), style: 'offset', pageSize: 100 } },
      { path: '/rest/api/3/config/fieldschemes/1/fields', paged: { items: fieldRows, style: 'offset', pageSize: 100 } },
    ] as Parameters<typeof fakeJira>[0]);
    const kvs = cappedKvs();
    const f = fakeCtx(jira.fetch, { kvs });
    await seed(f, 'projects', projects);
    await seed(f, 'fields', fields);
    await fieldSchemesStage.run(f.ctx);
    expect(kvs.biggest()).toBeLessThanOrEqual(KVS_LIMIT);
    const schemes = await f.store.readArray(RUN_ID, 'fieldSchemes');
    expect(schemes).toHaveLength(1);
    expect(schemes[0]?.fieldIds).toHaveLength(13_000);
    expect(schemes[0]?.projectIds).toHaveLength(16_000);
    // stored as parts of chunk 0, which the meta names
    const meta = await kvs.get<{ chunks: number; parts?: Record<string, number>; gen?: number }>(snapKey(RUN_ID, 'fieldSchemes', 'meta'));
    expect(meta?.parts?.['0']).toBeGreaterThan(1);
    const gen = meta?.gen ?? 0;
    expect(gen).toBeGreaterThan(0);
    expect(kvs.map.has(snapChunkKey(RUN_ID, 'fieldSchemes', gen, 0))).toBe(false);
    expect(kvs.map.has(partKey(snapChunkKey(RUN_ID, 'fieldSchemes', gen, 0), 0))).toBe(true);
  });

  it('writeArray: rewrites between plain and split chunks leave no stale keys, and deleteRun removes the parts', async () => {
    const kvs = cappedKvs();
    const store = new SnapshotStore(kvs);
    const big = { id: 'big', name: '"q\u00e9\ud83d\ude00'.repeat(60_000) };
    const small = (i: number) => ({ id: `s${i}`, name: 'x' });
    const keysOf = () => [...kvs.map.keys()].filter((k) => k.startsWith('ct:snap:r1:fields:')).sort();

    await store.writeArray('r1', 'fields', [small(0), big, small(1)] as unknown as FieldRec[]);
    expect(await store.readArray('r1', 'fields')).toEqual([small(0), big, small(1)]);
    expect(kvs.biggest()).toBeLessThanOrEqual(KVS_LIMIT);
    const splitKeys = keysOf();
    expect(splitKeys.some((k) => k.startsWith(`${snapChunkKey('r1', 'fields', 1, 1)}.`))).toBe(true);
    expect(splitKeys).not.toContain(snapChunkKey('r1', 'fields', 1, 1));

    // chunk 1 becomes a plain chunk: its parts go
    await store.writeArray('r1', 'fields', [small(0), small(1)] as unknown as FieldRec[]);
    expect(await store.readArray('r1', 'fields')).toEqual([small(0), small(1)]);
    expect(keysOf()).toEqual([snapChunkKey('r1', 'fields', 2, 0), snapKey('r1', 'fields', 'meta')].sort());

    // a plain chunk 0 becomes split: the plain key goes
    await store.writeArray('r1', 'fields', [big] as unknown as FieldRec[]);
    expect(await store.readArray('r1', 'fields')).toEqual([big]);
    expect(keysOf()).not.toContain(snapChunkKey('r1', 'fields', 2, 0));
    expect(keysOf()).not.toContain(snapChunkKey('r1', 'fields', 3, 0));
    expect(keysOf()).toContain(partKey(snapChunkKey('r1', 'fields', 3, 0), 0));

    await store.deleteRun('r1');
    expect(keysOf()).toEqual([]);
  });

  it('splitText: pieces join back, never split a surrogate pair, and each stored part stays under the limit', () => {
    const text = JSON.stringify({ s: '"\\\u0001\ud83d\ude00\u00e9a'.repeat(5_000) });
    const pieces = splitText(text, 1_000);
    expect(pieces.join('')).toBe(text);
    for (const p of pieces) {
      expect(Buffer.byteLength(JSON.stringify({ part: p }), 'utf8')).toBeLessThanOrEqual(1_000);
      const last = p.charCodeAt(p.length - 1);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
    expect(splitText('', 1_000)).toEqual([]);
    expect(CHUNK_BYTES).toBeLessThan(KVS_LIMIT);
  });

  it('automation import: an oversized ref is stored in parts, read back, and removed', async () => {
    const kvs = cappedKvs();
    const store = new SnapshotStore(kvs);
    const huge = { ruleId: 'r1', ruleName: 'x'.repeat(300_000) };
    const value = { importedAt: '2026-12-21T00:00:00.000Z', fileName: 'rules.json', ruleCount: 1, ruleIds: ['r1'], refs: [huge] } as unknown as AutomationImport;
    await store.setAutomation(value);
    expect(kvs.biggest()).toBeLessThanOrEqual(KVS_LIMIT);
    const back = await store.getAutomation();
    expect(back).toEqual(value);
    expect(Object.keys(back ?? {})).not.toContain('parts');
    expect(kvs.map.has(partKey(autoKey(0, 1), 0))).toBe(true);
    await store.setAutomation(null);
    expect([...kvs.map.keys()].filter((k) => k.startsWith('ct:auto:'))).toEqual([]);
  });
});
