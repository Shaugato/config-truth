// Regressions for the crawl and its store:
// (1) jiraJson reads a 2xx body inside the retried section, so a connection that drops while the body is read (undici's
//     "terminated") is retried like a call that got no answer; a non-2xx whose body cannot be read is still a
//     JiraHttpError with its status (a 4xx stays a warning or a skip);
// (2) a chunked value is answered whole or not at all: a chunk its meta names that is gone throws
//     StoredValueIncompleteError; a read that overlapped a replace (the old generation's keys removed between the meta
//     get and the chunk gets) is repeated on the new meta, so getAutomation answers the old import or the new one, never
//     the old summary with no refs; readSnapshot re-reads the latest run when the run it read was replaced and deleted.
import { describe, expect, it } from 'vitest';
import { fieldsStage } from '../../src/crawl/fields';
import { JiraHttpError, jiraJson } from '../../src/jira/fetch';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { AutomationImport, AutomationRef, CrawlStatus, ProjectRec } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import type { KvsLike } from '../../src/store/kvs';
import { STATUS_INLINE_BYTES, SnapshotStore, StoredValueIncompleteError, warningsKey } from '../../src/store/snapshot-store';
import { fakeCtx } from './fake-ctx';

const okBody = JSON.stringify({ startAt: 0, maxResults: 50, total: 0, isLast: true, values: [] });
const noSleep = { sleep: async () => undefined };

/** A seam whose answers come in order; `bodyFails` makes that answer's text() reject (the body read drops). */
function scripted(answers: { status: number; body?: string; bodyFails?: boolean }[]) {
  let n = 0;
  const fetch: JiraFetch = async () => {
    const a = answers[Math.min(n, answers.length - 1)]!;
    n += 1;
    const r: JiraResponse = {
      status: a.status,
      headers: { get: () => null },
      text: async () => {
        if (a.bodyFails) throw new TypeError('terminated');
        return a.body ?? '';
      },
    };
    return r;
  };
  return { fetch, calls: () => n };
}

describe('jiraJson retries a body read that drops', () => {
  it('a 200 whose body read rejects once ("terminated") is sent again and answers the second body', async () => {
    const s = scripted([{ status: 200, bodyFails: true }, { status: 200, body: okBody }]);
    const logs: string[] = [];
    await expect(jiraJson(s.fetch, '/rest/api/3/field', {}, { ...noSleep, log: (l) => logs.push(l) })).resolves.toMatchObject({ isLast: true });
    expect(s.calls()).toBe(2);
    expect(logs).toEqual(['retry 1/4 after a network error on /rest/api/3/field: waiting 1000 ms']);
  });

  it('a body read that keeps dropping is retried `retries` times, then the last rejection is thrown', async () => {
    const s = scripted([{ status: 200, bodyFails: true }]);
    await expect(jiraJson(s.fetch, '/rest/api/3/field', {}, { ...noSleep, retries: 2 })).rejects.toThrow('terminated');
    expect(s.calls()).toBe(3);
  });

  it('a 200 to a POST that may change something is not sent again when its body read drops', async () => {
    const s = scripted([{ status: 200, bodyFails: true }, { status: 200, body: okBody }]);
    await expect(jiraJson(s.fetch, '/rest/api/3/permissions/check', { method: 'POST', body: '{}' }, noSleep)).rejects.toThrow('terminated');
    expect(s.calls()).toBe(1);
  });

  it('a 404 whose body read rejects is a JiraHttpError with status 404 (one call), so the caller can warn or skip', async () => {
    const s = scripted([{ status: 404, bodyFails: true }]);
    const err = await jiraJson(s.fetch, '/rest/api/3/field/customfield_1/context', {}, noSleep).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JiraHttpError);
    expect((err as JiraHttpError).status).toBe(404);
    expect((err as JiraHttpError).bodyText).toBe('');
    expect(s.calls()).toBe(1);
  });

  it('a 503 that is retried and whose last body read rejects is still a JiraHttpError with status 503', async () => {
    const s = scripted([{ status: 503, bodyFails: true }]);
    const err = await jiraJson(s.fetch, '/rest/api/3/field', {}, { ...noSleep, retries: 1 }).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(JiraHttpError);
    expect((err as JiraHttpError).status).toBe(503);
    expect(s.calls()).toBe(2);
  });

  it('the fields stage (a core stage) completes when the body of its first page drops once', async () => {
    const s = scripted([{ status: 200, bodyFails: true }, { status: 200, body: okBody }]);
    const f = fakeCtx(s.fetch);
    // the stage passes no sleep, so the real 1 s backoff runs
    const result = await fieldsStage.run(f.ctx);
    expect(result.done).toBe(true);
    expect(f.logs.some((l) => l.startsWith('retry 1/4 after a network error on '))).toBe(true);
  });
});

const aref = (i: number, tag: string): AutomationRef => ({
  ruleId: `${tag}${i}`,
  ruleName: `Rule ${tag}${i} ${'r'.repeat(400)}`,
  state: 'ENABLED',
  componentKind: 'condition',
  componentType: 'jira.jql.condition',
  fieldId: 'customfield_10114',
  form: 'NAME',
  asWritten: 'Severity',
  path: `components[${i}].value.jql`,
  projectIds: [],
});
const importOf = (tag: string, n: number, at: string): AutomationImport => {
  const refs = Array.from({ length: n }, (_, i) => aref(i, tag));
  return { importedAt: at, ruleCount: n, ruleIds: refs.map((r) => r.ruleId), refs };
};
const A_AT = '2026-12-21T01:00:00.000Z';
const B_AT = '2026-12-21T02:00:00.000Z';

/** A KVS that runs `hook` once, right after the first get of `key` has read its value (before the caller sees it). */
function racingKvs(inner: KvsLike, key: string | RegExp, hook: () => Promise<void>): KvsLike {
  let hooked = false;
  return {
    get: async <T,>(k: string) => {
      const v = await inner.get<T>(k);
      if (!hooked && (typeof key === 'string' ? k === key : key.test(k))) {
        hooked = true;
        await hook();
      }
      return v;
    },
    set: inner.set.bind(inner),
    delete: inner.delete.bind(inner),
    listKeys: inner.listKeys.bind(inner),
  };
}

const project = (i: number): ProjectRec => ({ id: `${10000 + i}`, key: `K${i}`, name: `Project ${i} ${'x'.repeat(100)}`, typeKey: 'software', simplified: false });

describe('store reads that race a replace answer a whole value or an error', () => {
  it('getAutomation that read the meta just before setAutomation(B) answers B whole, not A\'s summary with no refs', async () => {
    const inner = memoryKvs();
    const writer = new SnapshotStore(inner);
    const a = importOf('A', 3, A_AT);
    const b = importOf('B', 4, B_AT);
    await writer.setAutomation(a);
    const reader = new SnapshotStore(racingKvs(inner, 'ct:auto:import', () => writer.setAutomation(b)));
    expect(await reader.getAutomation()).toEqual(b);
  });

  it('a multi-chunk import replaced during the read is answered whole (the new one)', async () => {
    const inner = memoryKvs();
    const writer = new SnapshotStore(inner);
    const a = importOf('A', 1200, A_AT);
    const b = importOf('B', 900, B_AT);
    await writer.setAutomation(a);
    const reader = new SnapshotStore(racingKvs(inner, 'ct:auto:import', () => writer.setAutomation(b)));
    const got = await reader.getAutomation();
    expect(got?.importedAt).toBe(B_AT);
    expect(got?.refs).toHaveLength(900);
    expect(got).toEqual(b);
  });

  it('getAutomation that read the meta just before setAutomation(null) answers null', async () => {
    const inner = memoryKvs();
    const writer = new SnapshotStore(inner);
    await writer.setAutomation(importOf('A', 3, A_AT));
    const reader = new SnapshotStore(racingKvs(inner, 'ct:auto:import', () => writer.setAutomation(null)));
    expect(await reader.getAutomation()).toBeNull();
  });

  it('a chunk of the import missing under an unchanged meta throws StoredValueIncompleteError, never refs []', async () => {
    const inner = memoryKvs();
    const store = new SnapshotStore(inner);
    await store.setAutomation(importOf('A', 3, A_AT));
    const refsChunk = [...inner.map.keys()].find((k) => /^ct:auto:import:g\d+:0$/.test(k))!;
    await inner.delete(refsChunk);
    await expect(store.getAutomation()).rejects.toBeInstanceOf(StoredValueIncompleteError);
  });

  it('readArray throws StoredValueIncompleteError when a plain chunk its meta names is gone (a 3000-record array)', async () => {
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    const big = Array.from({ length: 3000 }, (_, i) => project(i));
    await store.writeArray('r1', 'projects', big);
    const chunkKeys = [...kvs.map.keys()].filter((k) => k.startsWith('ct:snap:r1:projects:g'));
    expect(chunkKeys.length).toBeGreaterThan(1);
    await kvs.delete(chunkKeys[1]!);
    const err = await store.readArray('r1', 'projects').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StoredValueIncompleteError);
    expect((err as Error).message).toContain(chunkKeys[1]!);
  });

  it('readArray that read the meta just before a rewrite of the same array answers the rewrite whole', async () => {
    const inner = memoryKvs();
    const writer = new SnapshotStore(inner);
    const first = Array.from({ length: 3000 }, (_, i) => project(i));
    const second = Array.from({ length: 2000 }, (_, i) => project(i + 5000));
    await writer.writeArray('r1', 'projects', first);
    const reader = new SnapshotStore(racingKvs(inner, 'ct:snap:r1:projects:meta', async () => void (await writer.writeArray('r1', 'projects', second))));
    expect(await reader.readArray('r1', 'projects')).toEqual(second);
  });

  it('readSnapshot that read run A while a finishing crawl named run B and deleted A reads B whole', async () => {
    const inner = memoryKvs();
    const writer = new SnapshotStore(inner);
    const a = Array.from({ length: 3000 }, (_, i) => project(i));
    const b = Array.from({ length: 2500 }, (_, i) => project(i + 7000));
    await writer.writeArray('runA', 'projects', a);
    await writer.setLatest('runA', '2026-12-21T00:00:00.000Z');
    await writer.writeArray('runB', 'projects', b);
    // the consumer's finish: name B, then delete A (meta first, then its chunks)
    const reader = new SnapshotStore(
      racingKvs(inner, 'ct:snap:runA:projects:meta', async () => {
        await writer.setLatest('runB', '2026-12-21T01:00:00.000Z');
        await writer.deleteRun('runA');
      }),
    );
    const snap = await reader.readSnapshot();
    expect(snap?.runId).toBe('runB');
    expect(snap?.projects).toEqual(b);
  });

  it('readSnapshot of a run whose chunk is gone under an unchanged ct:snap:latest throws, never a partial snapshot', async () => {
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    await store.writeArray('r1', 'projects', Array.from({ length: 3000 }, (_, i) => project(i)));
    await store.setLatest('r1', '2026-12-21T00:00:00.000Z');
    const chunk = [...kvs.map.keys()].find((k) => k.startsWith('ct:snap:r1:projects:g'))!;
    await kvs.delete(chunk);
    await expect(store.readSnapshot()).rejects.toBeInstanceOf(StoredValueIncompleteError);
    await expect(store.readSnapshot('r1')).rejects.toBeInstanceOf(StoredValueIncompleteError);
  });

  it('deleteRun and setAutomation(null) remove the meta before the chunks, so a delete that stops part way leaves no meta naming gone chunks', async () => {
    const inner = memoryKvs();
    const order: string[] = [];
    let failAfter = -1;
    const kvs: KvsLike = {
      get: inner.get.bind(inner),
      set: inner.set.bind(inner),
      listKeys: inner.listKeys.bind(inner),
      async delete(k) {
        if (failAfter >= 0 && order.length >= failAfter) throw new Error('KVS: rate limited');
        order.push(k);
        await inner.delete(k);
      },
    };
    const store = new SnapshotStore(kvs);
    await store.writeArray('old', 'projects', Array.from({ length: 3000 }, (_, i) => project(i)));
    failAfter = 1;
    await expect(store.deleteRun('old')).rejects.toThrow('rate limited');
    expect(order).toEqual(['ct:snap:old:projects:meta']);
    expect(await store.readArray('old', 'projects')).toEqual([]);
    failAfter = -1;
    order.length = 0;
    await store.deleteRun('old');
    expect([...inner.map.keys()].filter((k) => k.startsWith('ct:snap:old:'))).toEqual([]);

    await store.setAutomation(importOf('A', 1200, A_AT));
    order.length = 0;
    failAfter = 1;
    await expect(store.setAutomation(null)).rejects.toThrow('rate limited');
    expect(order).toEqual(['ct:auto:import']);
    expect(await store.getAutomation()).toBeNull();
    failAfter = -1;
    await store.setAutomation(null);
    expect([...inner.map.keys()].filter((k) => k.startsWith('ct:auto:'))).toEqual([]);
  });

  it('a status whose kept-outside warnings are rewritten during getCurrent gives the new full list, not an empty list or the short copy', async () => {
    const inner = memoryKvs();
    const writer = new SnapshotStore(inner);
    const statusWith = (tag: string): CrawlStatus => {
      const stages = emptySnapshot('rx', '').stages;
      stages.screens.status = 'done';
      stages.screens.warnings = Array.from({ length: 3000 }, (_, i) => `screens: ${tag} warning ${i} ${'w'.repeat(60)}`);
      return { runId: 'rx', startedAt: 'x', finishedAt: null, state: 'running', stages, lastEventAt: null };
    };
    const first = statusWith('first');
    const second = statusWith('second');
    expect(Buffer.byteLength(JSON.stringify(first), 'utf8')).toBeGreaterThan(STATUS_INLINE_BYTES);
    await writer.setCurrent(first);
    const metaKey = `${warningsKey('current', 'screens')}:meta`;
    expect(inner.map.has(metaKey)).toBe(true);
    const reader = new SnapshotStore(racingKvs(inner, metaKey, () => writer.setCurrent(second)));
    const back = await reader.getCurrent();
    // the status value was read before the rewrite; its warnings come back whole from the list stored by then
    expect(back?.stages.screens.warnings).toEqual(second.stages.screens.warnings);
    expect(back?.stages.screens.warnings.length).toBe(3000);
  });
});
