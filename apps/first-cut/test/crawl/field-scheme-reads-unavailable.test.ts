// fieldSchemes: a 404 on the per-scheme reads (/config/fieldschemes/{id}/projects and /fields) that cannot mean a scheme
// deleted during the crawl fails the stage instead of leaving schemes out. Jira does not let anyone delete the default
// scheme, and its API documents a 404 on /config/fieldschemes/{id}/fields when the feature is switched off. Before,
// a list whose every scheme answered 404 stored an empty list at the checkpoint before the closing check; the resume
// took that for "no stored list", listed the schemes again, left them all out again and checkpointed again, without end
// (the run stayed live, so no new crawl could start, and it spent this site's hourly share of Jira's app pool each hour).
import { describe, expect, it } from 'vitest';
import type { ConsumerDeps, CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { ALL_SCHEMES_GONE_WHAT, fieldSchemesStage } from '../../src/crawl/field-schemes';
import { fieldsStage } from '../../src/crawl/fields';
import { projectsStage } from '../../src/crawl/projects';
import type { StageRunner } from '../../src/crawl/stage';
import { fieldModelOf } from '../../src/impact/field-model';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { CrawlStatus } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';

function answer(status: number, body: unknown): JiraResponse {
  return { status, headers: { get: () => null }, text: async () => JSON.stringify(body) };
}
const page = (values: unknown[]) => answer(200, { startAt: 0, maxResults: 100, total: values.length, isLast: true, values });
const PROJECT = { id: '10036', key: 'APPS', name: 'Harbour Apps', projectTypeKey: 'software', simplified: false };
const FIELDS = [{ id: 'customfield_10114', key: 'customfield_10114', name: 'Severity', custom: true, schema: { type: 'string', custom: 'x:select' }, clauseNames: ['cf[10114]'] }];
const item = (fieldId: string) => ({ fieldId, allowedOperations: ['ADD', 'REMOVE', 'CHANGE_REQUIRED'], parameters: { isRequired: false } });
const LIST = '/rest/api/3/config/fieldschemes';

interface Scheme {
  id: number;
  name: string;
  isDefault?: boolean;
  /** answers 404 on its own reads */
  missing?: boolean;
}

function site(clock: { t: number }, schemes: readonly Scheme[]) {
  let listCalls = 0;
  const fetch: JiraFetch = async (path) => {
    clock.t += 100;
    if (path.startsWith('/rest/api/3/project/search')) return page([PROJECT]);
    if (path.startsWith('/rest/api/3/field/search') && path.includes('projectIds=')) return page([]);
    if (path.startsWith('/rest/api/3/field/search')) return page(FIELDS);
    if (path === '/rest/api/3/field') return answer(200, FIELDS);
    if (path.startsWith(`${LIST}?`)) {
      listCalls += 1;
      return page(schemes.map((s) => ({ id: s.id, name: s.name, isDefault: s.isDefault === true })));
    }
    if (path === '/rest/api/3/issuetype') return answer(200, [{ id: '10001', name: 'Task', subtask: false }]);
    if (path.startsWith('/rest/api/3/issuetypescheme/project')) return page([]);
    if (path.startsWith('/rest/api/3/issuetypescheme/mapping')) return page([{ issueTypeSchemeId: '10000', issueTypeId: '10001' }]);
    for (const s of schemes) {
      if (!path.startsWith(`${LIST}/${s.id}/`)) continue;
      if (s.missing) return answer(404, { errorMessages: ['not found'] });
      if (path.startsWith(`${LIST}/${s.id}/projects`)) return page(s.isDefault ? [{ id: 10036, key: 'APPS', deleted: false }] : []);
      return page([item('customfield_10114')]);
    }
    return answer(404, {});
  };
  return { fetch, listCalls: () => listCalls };
}

const RUNNERS: readonly StageRunner[] = [projectsStage, fieldsStage, fieldSchemesStage];
const MAX_EVENTS = 200;

/** Runs a crawl of the three stages through the consumer, event by event, with at most MAX_EVENTS events. */
async function crawl(schemes: readonly Scheme[], opts: { hourlySharePoints?: number; checkpointPoints?: number } = {}) {
  const clock = { t: Date.parse('2026-12-22T09:30:00.000Z') };
  const store = new SnapshotStore(memoryKvs());
  const runId = 'r-scheme-reads';
  const st: CrawlStatus = { runId, startedAt: new Date(clock.t).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
  await store.setCurrent(st);
  const queue: { e: CrawlEvent; due: number; seq: number }[] = [];
  let seq = 0;
  const s = site(clock, schemes);
  const deps: ConsumerDeps = {
    store, fetch: s.fetch, runners: RUNNERS, now: () => new Date(clock.t), ...opts,
    enqueue: async (e, o) => void queue.push({ e: { ...e }, due: clock.t + (o?.delayInSeconds ?? 0) * 1000, seq: seq++ }),
  };
  queue.push({ e: { runId }, due: clock.t, seq: seq++ });
  const cursors: string[] = [];
  let events = 0;
  for (; queue.length > 0 && events < MAX_EVENTS; events++) {
    queue.sort((a, b) => a.due - b.due || a.seq - b.seq);
    const it = queue.shift()!;
    clock.t = Math.max(clock.t, it.due);
    if (it.e.stage === 'fieldSchemes' && it.e.cursor) cursors.push(it.e.cursor);
    await runCrawlEvent(it.e, deps);
  }
  const status = await store.getCurrent();
  return { status, meta: status?.stages.fieldSchemes, queueLeft: queue.length, events, cursors, listCalls: s.listCalls(), store, runId };
}

const LEFT_OUT_AS_DELETED = /was not found, so it is left out \(it was probably deleted during the crawl\)/;

describe('fieldSchemes: per-scheme reads that answer 404 for a scheme that cannot have been deleted', () => {
  it('every listed scheme, the default one included, answers 404: the stage fails once and the run ends', async () => {
    const r = await crawl([{ id: 1, name: 'Default Field Scheme', isDefault: true, missing: true }]);
    expect(r.queueLeft).toBe(0);
    expect(r.events).toBeLessThan(10);
    expect(r.status?.state).not.toBe('running');
    expect(r.meta?.status).toBe('failed');
    expect(r.meta?.error).toContain('answered 404 for the default field scheme 1 (Default Field Scheme), which Jira does not let anyone delete');
    expect(r.meta?.error).toContain("Jira's per-scheme field scheme reads are not available to the app");
    // listed once, never again; no scheme is left out as deleted
    expect(r.listCalls).toBe(1);
    expect(r.meta?.warnings.some((w) => LEFT_OUT_AS_DELETED.test(w))).toBe(false);
    expect(fieldModelOf(r.status!)).toBe('unknown');
  });

  it('the same site with a small hourly share and one checkpoint per scheme still ends, without waiting for the next hour', async () => {
    const r = await crawl([{ id: 1, name: 'Default Field Scheme', isDefault: true, missing: true }, { id: 7, name: 'Harbour field scheme', missing: true }], { hourlySharePoints: 40, checkpointPoints: 1 });
    expect(r.queueLeft).toBe(0);
    expect(r.meta?.status).toBe('failed');
    expect(r.listCalls).toBe(1);
    expect(await r.store.getCrawlWait()).toBeNull();
  });

  it('the default scheme is read first and fails the stage even when Jira lists it last, before any other scheme is left out', async () => {
    const r = await crawl([{ id: 7, name: 'Harbour field scheme', missing: true }, { id: 8, name: 'Support field scheme' }, { id: 1, name: 'Default Field Scheme', isDefault: true, missing: true }]);
    expect(r.meta?.status).toBe('failed');
    expect(r.meta?.error).toContain('/rest/api/3/config/fieldschemes/1/projects answered 404 for the default field scheme 1');
    expect(r.meta?.warnings.some((w) => LEFT_OUT_AS_DELETED.test(w))).toBe(false);
    expect(fieldModelOf(r.status!)).toBe('unknown');
  });

  it('every listed scheme answers 404 and none is marked default: the stage fails, with one checkpoint per scheme too', async () => {
    for (const checkpointPoints of [1, 10_000]) {
      const r = await crawl([{ id: 7, name: 'Harbour field scheme', missing: true }, { id: 8, name: 'Support field scheme', missing: true }], { checkpointPoints });
      expect(r.queueLeft).toBe(0);
      expect(r.meta?.status).toBe('failed');
      expect(r.meta?.error).toContain(ALL_SCHEMES_GONE_WHAT);
      expect(r.listCalls).toBe(1);
    }
  });

  it('a resume from a cursor that says a scheme was left out reads no list again, even with an empty stored list', async () => {
    // what a run in flight under the earlier version holds: every scheme left out, the list stored empty, cursor `0:gone`
    const clock = { t: Date.parse('2026-12-22T09:30:00.000Z') };
    const s = site(clock, [{ id: 1, name: 'Default Field Scheme', isDefault: true, missing: true }]);
    const store = new SnapshotStore(memoryKvs());
    const runId = 'r-old-cursor';
    const st: CrawlStatus = { runId, startedAt: new Date(clock.t).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
    st.stages.projects.status = 'done';
    st.stages.fields.status = 'done';
    st.stages.fieldSchemes.status = 'running';
    await store.setCurrent(st);
    await store.writeArray(runId, 'projects', [{ id: '10036', key: 'APPS', name: 'Harbour Apps', typeKey: 'software', simplified: false }]);
    await store.writeArray(runId, 'fieldSchemes', []);
    await store.writeArray(runId, 'fieldSchemeItems', []);
    await store.setExpectedEvent({ runId, stage: 'fieldSchemes', cursor: '0:gone' });
    const pushed: CrawlEvent[] = [];
    await runCrawlEvent({ runId, stage: 'fieldSchemes', cursor: '0:gone' }, {
      store, fetch: s.fetch, runners: RUNNERS, now: () => new Date(clock.t), enqueue: async (e) => void pushed.push(e),
    });
    const after = await store.getCurrent();
    expect(s.listCalls()).toBe(0);
    expect(pushed.filter((e) => e.stage === 'fieldSchemes')).toEqual([]);
    expect(after?.stages.fieldSchemes.status).toBe('failed');
    expect(after?.stages.fieldSchemes.error).toContain(ALL_SCHEMES_GONE_WHAT);
  });

  it('schemes deleted during the crawl, one per invocation, still make every checkpoint differ and the stage finishes', async () => {
    const r = await crawl([
      { id: 1, name: 'Default Field Scheme', isDefault: true },
      { id: 7, name: 'Harbour field scheme', missing: true },
      { id: 8, name: 'Support field scheme', missing: true },
      { id: 9, name: 'Design field scheme' },
    ], { checkpointPoints: 1 });
    expect(r.queueLeft).toBe(0);
    expect(r.meta?.status).toBe('done');
    // the index stays at 1 while schemes 7 and 8 are left out; the count of left-out schemes moves the cursor on
    expect(r.cursors).toEqual(['1', '1:gone=1', '1:gone=2']);
    expect(new Set(r.cursors).size).toBe(r.cursors.length);
    expect(r.meta?.warnings.filter((w) => LEFT_OUT_AS_DELETED.test(w))).toHaveLength(2);
    expect((await r.store.readArray(r.runId, 'fieldSchemes')).map((x) => x.id)).toEqual(['1', '9']);
  });
});
