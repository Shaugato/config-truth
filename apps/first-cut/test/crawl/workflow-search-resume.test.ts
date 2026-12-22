// The workflows stage on a site with many workflows. GET /rest/api/3/workflows/search costs about one point per workflow
// it lists, so a stage that searched from the start again on every resume paid for the whole search in every invocation:
// once that search alone cost this installation's hourly share (HOURLY_SHARE_POINTS, src/crawl/long-wait.ts), each hour
// read one more workflow and the run never ended (share waits do not count toward MAX_WAITS). The stage now reads the
// search a page at a time and goes on from a list position (src/crawl/workflows-v2.ts walkWorkflowsV2), checking on a
// resume that the list did not move up under it. And a stage that still lists its input again in every hour's share
// fails after MAX_RELIST_BOUND_SHARE_WAITS such waits in a row rather than wait without end (relistBound).
import { describe, expect, it } from 'vitest';
import type { ConsumerDeps, CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { fieldsStage } from '../../src/crawl/fields';
import { HOURLY_SHARE_POINTS, MAX_RELIST_BOUND_SHARE_WAITS, nextShareWait, relistBound, relistBoundError, relistBoundWaitsOf } from '../../src/crawl/long-wait';
import { projectsStage } from '../../src/crawl/projects';
import { fetchOpts } from '../../src/crawl/shared';
import type { StageRunner } from '../../src/crawl/stage';
import { deletedWhileReadWarning, workflowCheckpointOf, workflowsStage } from '../../src/crawl/workflows';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import { jiraJson } from '../../src/jira/fetch';
import type { CrawlStatus, Stage } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';
import { FIELDS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const SEARCH = '/rest/api/3/workflows/search?expand=values.transitions&orderBy=created';
const answer = (status: number, body: unknown): JiraResponse => ({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) });
const wf = (n: number) => ({ id: `wf-${n}`, name: `Support workflow ${n}`, transitions: [] });
const range = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => from + i);

/** Runs queued events in simulated time (a delayed event is due its delay later) until the queue is empty or `max` ran. */
async function drainTimed(first: CrawlEvent, deps: Omit<ConsumerDeps, 'enqueue' | 'now'>, clock: { t: number }, max: number): Promise<number> {
  const queue: { e: CrawlEvent; due: number }[] = [{ e: first, due: clock.t }];
  const full: ConsumerDeps = {
    ...deps,
    now: () => new Date(clock.t),
    enqueue: async (e, o) => void queue.push({ e: { ...e }, due: clock.t + (o?.delayInSeconds ?? 0) * 1000 }),
  };
  let ran = 0;
  while (queue.length > 0 && ran < max) {
    queue.sort((a, b) => a.due - b.due);
    const next = queue.shift()!;
    clock.t = Math.max(clock.t, next.due);
    await runCrawlEvent(next.e, full);
    ran += 1;
  }
  return ran;
}

describe('workflows: a site whose workflow search alone costs the hourly share', () => {
  it('finishes in a few hours, reading each search page about once, instead of one workflow an hour', async () => {
    const W = 15_100; // e.g. about 3,000 team-managed projects with five workflows each
    const workflows = range(0, W).map(wf);
    const clock = { t: Date.parse('2026-12-22T10:00:30.000Z') };
    let searchPages = 0;
    const fetch: JiraFetch = async (path) => {
      clock.t += 20;
      const url = new URL(path, 'https://example.com');
      const startAt = Number(url.searchParams.get('startAt') ?? 0);
      const max = Number(url.searchParams.get('maxResults') ?? 50);
      const page = (all: unknown[]) => ({ startAt, maxResults: max, total: all.length, isLast: startAt + max >= all.length, values: all.slice(startAt, startAt + max) });
      if (url.pathname === '/rest/api/3/project/search') return answer(200, page([{ id: '10001', key: 'HELP', name: 'Help desk', projectTypeKey: 'software', simplified: false }]));
      if (url.pathname === '/rest/api/3/field/search') return answer(200, page([{ id: 'customfield_20000', name: 'Severity', schema: { type: 'string' }, screensCount: 0 }]));
      if (url.pathname === '/rest/api/3/field') return answer(200, [{ id: 'customfield_20000', name: 'Severity', custom: true, clauseNames: ['cf[20000]'] }]);
      if (url.pathname === '/rest/api/3/workflows/search') {
        expect(url.searchParams.get('orderBy')).toBe('created');
        searchPages += 1;
        return answer(200, { ...page(workflows), statuses: [] });
      }
      return answer(404, {});
    };
    const store = new SnapshotStore(memoryKvs());
    const runId = 'r-many-workflows';
    const status: CrawlStatus = { runId, startedAt: new Date(clock.t).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
    await store.setCurrent(status);
    const start = clock.t;
    const invocations = await drainTimed({ runId }, { store, fetch, runners: [projectsStage, fieldsStage, workflowsStage] }, clock, 200);

    const cur = (await store.getCurrent())!;
    expect(cur.stages.workflows.status).toBe('done');
    expect(cur.stages.workflows.count).toBe(W);
    expect(cur.state).not.toBe('running');
    expect((await store.readArray(runId, 'workflows')).length).toBe(W);
    // one page per 49 new workflows (each page starts at the last workflow of the page before), plus at most one page
    // read again per resume (the page from the last workflow read)
    expect(searchPages).toBeLessThanOrEqual(Math.ceil(W / 49) + invocations);
    // about 15,400 points: one share wait, so the run ends within the next hour
    expect(clock.t - start).toBeLessThan(2 * 3_600_000);
    expect(clock.t - start).toBeGreaterThan(3_600_000 / 2);
    expect(cur.stages.workflows.warnings.some((w) => w.startsWith('workflows: waiting'))).toBe(false);
    expect(cur.stages.workflows.warnings.some((w) => w.startsWith("workflows: read across a wait for this site’s share"))).toBe(true);
    expect(searchPages).toBeGreaterThanOrEqual(Math.ceil(W / 50));
  }, 120_000);
});

describe('workflows: a resume goes on from its list position', () => {
  const routes = (list: unknown[]): Route[] => [
    { path: SEARCH, paged: { items: list, style: 'offset', pageSize: 50, extra: () => ({ statuses: [] }) } },
  ];

  it('reads the page from the last workflow read, not the whole search again', async () => {
    const list = range(0, 200).map(wf);
    const jira1 = fakeJira(routes(list));
    const f1 = fakeCtx(jira1.fetch, { outOfTimeAfter: 120 });
    await seed(f1, 'fields', []);
    expect(await workflowsStage.run(f1.ctx)).toEqual({ done: false, cursor: '1:120:wf-119', count: 120 });
    expect(jira1.calls.map((c) => new URL(c, 'https://example.com').searchParams.get('startAt'))).toEqual(['0', '49', '98']);

    const jira2 = fakeJira(routes(list));
    const f2 = fakeCtx(jira2.fetch, { store: f1.store, cursor: '1:120:wf-119' });
    expect(await workflowsStage.run(f2.ctx)).toEqual({ done: true, count: 200 });
    expect(jira2.calls.map((c) => new URL(c, 'https://example.com').searchParams.get('startAt'))).toEqual(['119', '168']);
    expect((await f2.ctx.read('workflows')).map((w) => w.id)).toEqual(list.map((w) => w.id));
    expect(f2.warnings).toEqual([]);
  });

  it('steps back when workflows before the position were deleted, so none that moved up is skipped', async () => {
    const list = range(0, 150).map(wf);
    const f1 = fakeCtx(fakeJira(routes(list)).fetch, { outOfTimeAfter: 120 });
    await seed(f1, 'fields', []);
    expect(await workflowsStage.run(f1.ctx)).toEqual({ done: false, cursor: '1:120:wf-119', count: 120 });

    // 70 workflows the crawl read are deleted: wf-120 to wf-149 (not read yet) move up to positions 50 to 79
    const after = list.filter((_, i) => i < 10 || i >= 80);
    const jira2 = fakeJira(routes(after));
    const f2 = fakeCtx(jira2.fetch, { store: f1.store, cursor: '1:120:wf-119' });
    expect(await workflowsStage.run(f2.ctx)).toEqual({ done: true, count: 150 });
    // 119: past the end; 69: wf-139 on, none read yet; 19: holds wf-89 to wf-119, read before, so the walk goes on from
    // there; 68: from that page's last workflow (wf-138) on
    expect(jira2.calls.map((c) => new URL(c, 'https://example.com').searchParams.get('startAt'))).toEqual(['119', '69', '19', '68']);
    const ids = new Set((await f2.ctx.read('workflows')).map((w) => w.id));
    for (const n of range(120, 150)) expect(ids.has(`wf-${n}`)).toBe(true);
    expect(f2.logs.filter((l) => l.includes('were deleted since'))).toHaveLength(2);
    // the 70 deleted ones stay, and the stage says so
    expect(f2.warnings).toEqual([deletedWhileReadWarning(150, 80)]);
    expect(deletedWhileReadWarning(150, 80)).toBe(
      'workflows: the search now lists 80 workflows, 70 fewer than this crawl read, so 70 workflows were deleted while the crawl ran; they are still in this snapshot (which ones is not known). Start a new crawl to leave them out',
    );
  });

  it('reads a workflow created during the crawl: it is listed at the end', async () => {
    const list = range(0, 60).map(wf);
    const f1 = fakeCtx(fakeJira(routes(list)).fetch, { outOfTimeAfter: 55 });
    await seed(f1, 'fields', []);
    expect(await workflowsStage.run(f1.ctx)).toEqual({ done: false, cursor: '1:55:wf-54', count: 55 });
    const f2 = fakeCtx(fakeJira(routes([...list, wf(900)])).fetch, { store: f1.store, cursor: '1:55:wf-54' });
    expect(await workflowsStage.run(f2.ctx)).toEqual({ done: true, count: 61 });
    expect((await f2.ctx.read('workflows')).at(-1)?.id).toBe('wf-900');
    expect(f2.warnings).toEqual([]);
  });

  it('starts again from the start on a checkpoint of the earlier form, which names no list position', async () => {
    const list = range(0, 3).map(wf);
    const f1 = fakeCtx(fakeJira(routes(list)).fetch);
    await seed(f1, 'fields', []);
    // an earlier invocation stored a workflow that no longer exists; the earlier form of the cursor named only an id
    await seed(f1, 'workflows', [{ id: 'wf-gone', name: 'Old workflow', isDefault: false, schemeIds: [], projectIds: [], transitionCount: 0 }]);
    const jira = fakeJira(routes(list));
    const f2 = fakeCtx(jira.fetch, { store: f1.store, cursor: '4:wf-gone' });
    expect(await workflowsStage.run(f2.ctx)).toEqual({ done: true, count: 3 });
    expect((await f2.ctx.read('workflows')).map((w) => w.id)).toEqual(['wf-0', 'wf-1', 'wf-2']);
    expect(jira.calls[0]).toContain('startAt=0');
    expect(f2.logs).toContain('workflows: checkpoint 4:wf-gone is of an earlier form that names no list position; reading the workflows again from the start');
  });

  it('reads the cursor forms', () => {
    expect(workflowCheckpointOf(null)).toBeNull();
    expect(workflowCheckpointOf('3:wf-7')).toBeNull();
    expect(workflowCheckpointOf('3:120:3a1b2c3d-0000-4000-8000-000000000001')).toEqual({ next: 120, lastId: '3a1b2c3d-0000-4000-8000-000000000001' });
    expect(workflowCheckpointOf('3:0:wf-1')).toBeNull();
  });
});

describe('workflows: a deletion between two page reads of one invocation', () => {
  // wf-50 has a transition validator that requires Severity; an admin deletes workflows from a page the walk read
  // already while it reads that page's workflows, which moves every later workflow up the list
  const severity = FIELDS[0]!;
  const site = (removeBeforeSecondPage: string[]) => {
    const list: { id: string; name: string; transitions: unknown[] }[] = range(0, 80).map((n) => ({
      ...wf(n),
      transitions: n === 50
        ? [{ id: '11', name: 'Start work', toStatusReference: 's1', validators: [{ ruleKey: 'system:validate-field-value', parameters: { fieldsRequired: severity.id } }] }]
        : [],
    }));
    let searches = 0;
    const starts: string[] = [];
    const fetch: JiraFetch = async (path) => {
      const url = new URL(path, 'https://example.com');
      if (url.pathname === '/rest/api/3/workflows/search') {
        searches += 1;
        if (searches === 2) for (const id of removeBeforeSecondPage) list.splice(list.findIndex((w) => w.id === id), 1);
        const startAt = Number(url.searchParams.get('startAt'));
        const max = Number(url.searchParams.get('maxResults'));
        starts.push(String(startAt));
        const values = list.slice(startAt, startAt + max);
        return answer(200, { startAt, maxResults: max, total: list.length, isLast: startAt + values.length >= list.length, values, statuses: [] });
      }
      if (url.pathname.endsWith('/projectUsages')) return answer(200, { projects: { values: [{ id: '10001' }] } });
      if (url.pathname.endsWith('/workflowSchemes')) return answer(200, { workflowSchemes: { values: [] } });
      if (url.pathname === '/rest/api/3/workflowscheme') return answer(200, { startAt: 0, maxResults: 50, total: 0, isLast: true, values: [] });
      return answer(404, {});
    };
    return { fetch, starts };
  };

  it('reads the workflow that moved up onto the page read already, and its rule', async () => {
    const { fetch, starts } = site(['wf-5']);
    const f = fakeCtx(fetch);
    await seed(f, 'fields', [severity]);
    expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 80 });
    // 49 now starts at wf-50 (wf-49 moved up to 48), so it holds no workflow read: the walk reads the page from 0 again,
    // reads wf-50 there (the only one not read), and goes on from that page's last workflow
    expect(starts).toEqual(['0', '49', '0', '49']);
    expect(f.logs.filter((l) => l.includes('were deleted since'))).toHaveLength(1);
    const ids = (await f.ctx.read('workflows')).map((w) => w.id);
    expect(ids).toContain('wf-50');
    expect((await f.ctx.read('workflowRuleRefs')).map((r) => [r.workflowId, r.fieldId, r.transitionName])).toEqual([['wf-50', severity.id, 'Start work']]);
    // the deleted one stays, and the stage says so
    expect(f.warnings).toEqual([deletedWhileReadWarning(80, 79)]);
  });

  it('steps back when the last workflow of the page read was deleted too', async () => {
    const { fetch, starts } = site(['wf-48', 'wf-49']);
    const f = fakeCtx(fetch);
    await seed(f, 'fields', [severity]);
    expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 80 });
    // 49 now starts at wf-51 (none read), so the walk reads the page from 0 again, reads wf-50 and wf-51 there, and goes on
    expect(starts).toEqual(['0', '49', '0', '49']);
    const ids = new Set((await f.ctx.read('workflows')).map((w) => w.id));
    for (const n of range(0, 80)) expect(ids.has(`wf-${n}`)).toBe(true);
    expect((await f.ctx.read('workflowRuleRefs')).map((r) => r.workflowId)).toEqual(['wf-50']);
    expect(f.logs.filter((l) => l.includes('were deleted since'))).toHaveLength(1);
    expect(f.warnings).toEqual([deletedWhileReadWarning(80, 78)]);
  });

  it('moves on past a page of a single workflow, which has no overlap to give', async () => {
    const list = range(0, 3).map(wf);
    const jira = fakeJira([{ path: SEARCH, paged: { items: list, style: 'offset', pageSize: 1, extra: () => ({ statuses: [] }) } }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', []);
    expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 3 });
    expect(jira.calls.map((c) => new URL(c, 'https://example.com').searchParams.get('startAt'))).toEqual(['0', '1', '2']);
  });
});

describe('the consumer: a stage held back by listing its input again in every hour', () => {
  const SHARE = 1_000;

  async function setUp(runId: string): Promise<SnapshotStore> {
    const store = new SnapshotStore(memoryKvs());
    const status: CrawlStatus = { runId, startedAt: '2026-12-22T10:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
    for (const s of STAGES) if (s !== 'boards') status.stages[s].status = 'done';
    await store.setCurrent(status);
    return store;
  }
  // every call costs 1 point plus its `n` objects
  const fetch: JiraFetch = async (path) => {
    const k = Number(new URL(path, 'https://example.com').searchParams.get('n') ?? 0);
    return answer(200, { values: Array.from({ length: k }, (_, i) => i) });
  };
  /** A stage that lists `listCost(invocation)` objects, marks the list read, then reads items of 2 points until told to stop. */
  const lister = (listCost: (invocation: number) => number, perInvocation: number[]): StageRunner => ({
    stage: 'boards' as Stage,
    needs: [],
    run: async (ctx) => {
      const cost = listCost(perInvocation.length);
      if (cost > 0) await jiraJson(ctx.fetch, `/list?n=${cost - 1}`, {}, fetchOpts(ctx));
      ctx.startPointsCount?.();
      const from = Number(ctx.cursor ?? 0);
      let next = from;
      while (next < 5000) {
        await jiraJson(ctx.fetch, '/item?n=1', {}, fetchOpts(ctx));
        next += 1;
        if (ctx.outOfTime() && next < 5000) break;
      }
      perInvocation.push(next - from);
      return next < 5000 ? { done: false, cursor: String(next), count: next } : { done: true, count: 5000 };
    },
  });

  it(`fails after ${MAX_RELIST_BOUND_SHARE_WAITS} share waits in a row in which the list took about the whole share`, async () => {
    const runId = 'r-relist';
    const store = await setUp(runId);
    const perInvocation: number[] = [];
    const clock = { t: Date.parse('2026-12-22T10:00:30.000Z') };
    await drainTimed({ runId, stage: 'boards' }, { store, fetch, runners: [lister(() => 990, perInvocation)], hourlySharePoints: SHARE }, clock, 20);
    const cur = (await store.getCurrent())!;
    expect(perInvocation).toEqual([5, 5]);
    expect(cur.stages.boards.status).toBe('failed');
    expect(cur.stages.boards.error).toBe(relistBoundError(990, SHARE, 2));
    expect(cur.stages.boards.error).toBe(
      "the stage lists all of its input again each time it goes on, and in 2 hours in a row that list alone cost about 990 of the 1,000 points this site's crawl spends an hour, so it read almost nothing past the list; it was stopped rather than left waiting without end",
    );
    expect(cur.stages.boards.warnings.some((w) => w.startsWith('boards: waiting') || w.startsWith('boards: read across'))).toBe(false);
    expect(await store.readArray(runId, 'boards')).toEqual([]);
    expect(cur.state).not.toBe('running');
  });

  it('keeps waiting when only the first invocation lists (the list is kept after it), and finishes', async () => {
    const runId = 'r-list-once';
    const store = await setUp(runId);
    const perInvocation: number[] = [];
    const clock = { t: Date.parse('2026-12-22T10:00:30.000Z') };
    await drainTimed({ runId, stage: 'boards' }, { store, fetch, runners: [lister((i) => (i === 0 ? 990 : 0), perInvocation)], hourlySharePoints: SHARE }, clock, 200);
    const cur = (await store.getCurrent())!;
    expect(cur.stages.boards.status).toBe('done');
    expect(perInvocation[0]).toBe(5);
    expect(perInvocation.slice(1).every((n) => n >= 400)).toBe(true);
  });

  it('counts held-back share waits only in a row, for one run and stage', () => {
    expect(relistBound(HOURLY_SHARE_POINTS, HOURLY_SHARE_POINTS + 10, HOURLY_SHARE_POINTS)).toBe(true);
    expect(relistBound(HOURLY_SHARE_POINTS / 2, HOURLY_SHARE_POINTS, HOURLY_SHARE_POINTS)).toBe(false);
    expect(relistBound(HOURLY_SHARE_POINTS / 4, HOURLY_SHARE_POINTS / 4 + 10, HOURLY_SHARE_POINTS)).toBe(false);
    const until = new Date('2026-12-22T11:01:00.000Z');
    const one = nextShareWait(null, 'r1', 'boards', '5', until, 1);
    expect(one.relistBoundWaits).toBe(1);
    expect(relistBoundWaitsOf(one, 'r1', 'boards')).toBe(1);
    expect(relistBoundWaitsOf(one, 'r1', 'workflows')).toBe(0);
    expect(relistBoundWaitsOf(one, 'r2', 'boards')).toBe(0);
    // a wait before the stage runs keeps the count; one after an invocation that was not held back resets it
    expect(nextShareWait(one, 'r1', 'boards', '5', until).relistBoundWaits).toBe(1);
    expect(nextShareWait(one, 'r1', 'boards', '9', until, 0).relistBoundWaits).toBeUndefined();
  });
});
