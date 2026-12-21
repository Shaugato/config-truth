// A stage that fails after a checkpoint (a resume that Jira answers 400, 5xx or with a timeout, or the hourly quota
// running out part way) leaves nothing in the run: the run is still published when its core stages are done, and every
// report says that stage's area "were not read", so no row may come from the part read before the failure.
import { describe, expect, it } from 'vitest';
import { CORE_STAGES, dropFailedStageRecords, runCrawlEvent } from '../../src/crawl/consumer';
import type { CrawlEvent, ConsumerDeps } from '../../src/crawl/consumer';
import { filtersStage } from '../../src/crawl/filters';
import { MAX_WAITS } from '../../src/crawl/long-wait';
import type { StageContext, StageRunner } from '../../src/crawl/stage';
import { impactOf } from '../../src/impact/engine';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { CrawlStatus, FieldRec, JqlFieldRef, Snapshot, Stage } from '../../src/model/types';
import { STAGES, STAGE_OUTPUTS, emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';

const RUN = 'run-failed-stage';
const severity: FieldRec = {
  id: 'customfield_10114', name: 'Severity', typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:select', schemaType: 'option', schemaItems: null,
  searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:multiselectsearcher', isLocked: false, lastUsedType: null, lastUsedAt: null,
  screensCount: 1, contextsCount: 1, description: null, clauseNames: ['cf[10114]', 'Severity'],
};

function res(status: number, body: unknown, headers: Record<string, string> = {}): JiraResponse {
  const t = JSON.stringify(body);
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { status, headers: { get: (n) => lower.get(n.toLowerCase()) ?? null }, text: async () => t };
}

/**
 * What filter/search answers on the resume: a 400, or Jira's hourly quota (a 429 the crawl does not retry) once the run
 * has waited as often as it may (src/crawl/long-wait.ts MAX_WAITS; before that the run waits and goes on instead).
 */
const RESUME_ANSWERS: { label: string; answer: () => JiraResponse; inError: RegExp; waitsSpent?: boolean }[] = [
  { label: 'a 400', answer: () => res(400, { errorMessages: ['The request could not be completed.'] }), inError: /400/ },
  {
    label: 'the hourly quota (429) after the run waited MAX_WAITS times',
    waitsSpent: true,
    answer: () => res(429, { errorMessages: ['Rate limit exceeded.'] }, { 'Retry-After': '1800', 'RateLimit-Reason': 'jira-quota-tenant-based' }),
    inError: /hourly limit/,
  },
];

const doneStage = (stage: Stage, write: (ctx: StageContext) => Promise<number>): StageRunner =>
  ({ stage, needs: [], run: async (ctx) => ({ done: true, count: await write(ctx) }) });

function running(): CrawlStatus {
  return { runId: RUN, startedAt: '2026-12-22T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(RUN, '').stages, lastEventAt: null };
}

/**
 * Projects and fields finish; the filters stage reads one page (100 of 300 filters, the first naming Severity), runs out
 * of time and checkpoints; on the resume filter/search answers `resumeAnswer`.
 */
async function crawlWithFailedFilters(resumeAnswer: () => JiraResponse, waitsSpent = false) {
  const store = new SnapshotStore(memoryKvs());
  await store.setCurrent(running());
  const runners: StageRunner[] = [
    doneStage('projects', async (ctx) => {
      await ctx.write('projects', [{ id: '10036', key: 'APPS', name: 'Harbour Apps', typeKey: 'software', simplified: false }]);
      return 1;
    }),
    doneStage('fields', async (ctx) => {
      await ctx.write('fields', [severity]);
      await ctx.write('systemFields', []);
      return 1;
    }),
    filtersStage,
  ];
  let filterCalls = 0;
  const fetch: JiraFetch = async (path) => {
    if (!path.startsWith('/rest/api/3/filter/search')) return res(404, {});
    filterCalls += 1;
    if (filterCalls > 1) return resumeAnswer();
    const startAt = Number(new URL(path, 'https://example.com').searchParams.get('startAt'));
    const values = Array.from({ length: 100 }, (_, i) => ({ id: String(20000 + i), name: `Team filter ${i}`, jql: i === 0 ? 'Severity = "S1 Critical"' : 'project = APPS', sharePermissions: [] }));
    return res(200, { startAt, maxResults: 100, total: 300, isLast: false, values });
  };
  const events: CrawlEvent[] = [];
  const logs: string[] = [];
  const start = Date.parse('2026-12-22T00:00:00.000Z');
  let clock = start;
  const deps: ConsumerDeps = {
    store, fetch, runners, enqueue: async (e) => void events.push(e), now: () => new Date(clock), log: (l) => void logs.push(l),
    budgetMs: 600_000, reserveMs: 0, hardLimitMs: 10_000_000,
  };
  // the first invocation runs out of time once the first filters page is read
  const timed: ConsumerDeps = { ...deps, now: () => new Date(filterCalls >= 1 ? start + 700_000 : start) };
  await runCrawlEvent({ runId: RUN }, timed);
  const afterCheckpoint = { filters: (await store.readArray(RUN, 'filters')).length, refs: (await store.readArray(RUN, 'jqlFieldRefs')).length };
  expect(events).toHaveLength(1);
  clock = start + 1_000_000;
  if (waitsSpent) {
    await store.setCrawlWait({ runId: RUN, stage: 'filters', cursor: null, until: '2026-12-21T23:01:00.000Z', quota: true, pool: 'tenant', waits: MAX_WAITS, sameCursorWaits: 1, stageWaits: 1 });
  }
  await runCrawlEvent(events[0]!, deps);
  return { store, logs, afterCheckpoint };
}

describe('a stage that fails after a checkpoint leaves nothing in the published run', () => {
  for (const { label, answer, inError, waitsSpent } of RESUME_ANSWERS) {
    it(`filters: ${label} on the resume fails the stage; the run is published without the 100 filters read before it`, async () => {
      const { store, logs, afterCheckpoint } = await crawlWithFailedFilters(answer, waitsSpent);
      expect(afterCheckpoint.filters).toBe(100);
      expect(afterCheckpoint.refs).toBe(1);

      const cur = await store.getCurrent();
      expect(cur?.state).toBe('done');
      expect(cur?.stages.filters.status).toBe('failed');
      expect(cur?.stages.filters.error).toMatch(inError);
      expect(cur?.stages.filters.count).toBe(0);
      expect(logs).toContain('filters: 101 records it stored before it failed were removed from the run, so reports show the stage as not read');

      const snap = await store.readSnapshot();
      if (!snap) throw new Error('the run was not published');
      expect(snap.runId).toBe(RUN);
      expect(snap.filters).toEqual([]);
      expect(snap.jqlFieldRefs).toEqual([]);
      expect(snap.stages.filters.status).toBe('failed');

      // the report and its Not covered line agree: no filter row, and filters "were not read"
      const rep = impactOf(snap, severity.id, { kind: 'delete' });
      const rows = rep.groups.flatMap((g) => g.items);
      expect(rows.filter((i) => i.objectKind === 'filter')).toEqual([]);
      expect(rep.notCovered.some((l) => l.startsWith('Filters were not read: ') && inError.test(l))).toBe(true);
    });
  }
});

describe('dropFailedStageRecords', () => {
  const ref = (sourceKind: JqlFieldRef['sourceKind'], sourceId: string): JqlFieldRef =>
    ({ sourceKind, sourceId, subId: sourceKind === 'board_quick_filter' ? '7' : null, fieldId: severity.id, form: 'NAME', asWritten: 'Severity', place: 'where' });
  const meta = (stage: Stage, count: number) => ({ ...emptySnapshot(RUN, '').stages[stage], status: 'failed' as const, count });

  async function seeded() {
    const store = new SnapshotStore(memoryKvs());
    await store.writeArray(RUN, 'projects', [{ id: '10036', key: 'APPS', name: 'Harbour Apps', typeKey: 'software', simplified: false }]);
    await store.writeArray(RUN, 'filters', [{ id: '10052', name: 'Open S1 incidents', jql: 'Severity = "S1 Critical"', sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 }]);
    await store.writeArray(RUN, 'boards', [{ id: '42', name: 'Incidents', type: 'kanban', filterId: '10052', projectKey: 'APPS', projectId: '10036', projectIds: ['10036'], quickFilters: [], subFilterJql: null } as unknown as Snapshot['boards'][number]]);
    await store.writeArray(RUN, 'jqlFieldRefs', [ref('filter', '10052'), ref('board_quick_filter', '42'), ref('board_sub_filter', '42')]);
    return store;
  }

  it('a failed boards stage loses its boards and its own quick filter and sub-filter rows; the filter rows stay', async () => {
    const store = await seeded();
    const m = meta('boards', 1);
    const logs: string[] = [];
    expect(await dropFailedStageRecords(store, RUN, 'boards', m, (l) => void logs.push(l))).toBe(3);
    expect(await store.readArray(RUN, 'boards')).toEqual([]);
    expect(await store.readArray(RUN, 'jqlFieldRefs')).toEqual([ref('filter', '10052')]);
    expect((await store.readArray(RUN, 'filters')).map((f) => f.id)).toEqual(['10052']);
    expect(m.count).toBe(0);
    expect(logs).toEqual(['boards: 3 records it stored before it failed were removed from the run, so reports show the stage as not read']);
  });

  it('a failed filters stage loses its filters and the filter rows; the board rows stay', async () => {
    const store = await seeded();
    expect(await dropFailedStageRecords(store, RUN, 'filters', meta('filters', 1), () => undefined)).toBe(2);
    expect(await store.readArray(RUN, 'filters')).toEqual([]);
    expect((await store.readArray(RUN, 'jqlFieldRefs')).map((r) => r.sourceKind)).toEqual(['board_quick_filter', 'board_sub_filter']);
    expect((await store.readArray(RUN, 'boards')).map((b) => b.id)).toEqual(['42']);
  });

  it('a stage that stored nothing writes nothing and logs nothing', async () => {
    const store = await seeded();
    const logs: string[] = [];
    expect(await dropFailedStageRecords(store, RUN, 'requestTypes', meta('requestTypes', 0), (l) => void logs.push(l))).toBe(0);
    expect(await store.arrayCount(RUN, 'requestTypes')).toBe(0);
    expect(logs).toEqual([]);
  });

  it('a core stage keeps its records: its failure fails the run, which is never published', async () => {
    const store = await seeded();
    for (const s of CORE_STAGES) expect(await dropFailedStageRecords(store, RUN, s, meta(s, 1), () => undefined)).toBe(0);
    expect(await store.arrayCount(RUN, 'projects')).toBe(1);
  });

  it('jqlFieldRefs is the only array two stages share, and each sharer has an owner rule', async () => {
    const owners = new Map<string, Stage[]>();
    for (const s of STAGES) for (const k of STAGE_OUTPUTS[s]) owners.set(k, [...(owners.get(k) ?? []), s]);
    const shared = [...owners].filter(([, stages]) => stages.length > 1);
    expect(shared).toEqual([['jqlFieldRefs', ['filters', 'boards']]]);
  });
});
