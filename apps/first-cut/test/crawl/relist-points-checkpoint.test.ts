// The points checkpoint (CHECKPOINT_POINTS, src/crawl/long-wait.ts) and the stages that list their whole input before
// reading item by item. Jira charges 1 point per call plus 1 per object returned, so listing 10,500 boards costs about
// 10,700 points. Were that listing counted toward the checkpoint, and made again on every resume, each invocation
// would read one board and the stage would never finish. The boards stage stores its list at the first checkpoint and
// goes on from it, and starts the points count once the list is read (StageContext.startPointsCount). The workflows
// stage reads its search a page at a time and goes on from a list position, so it lists nothing again and its pages
// count toward the checkpoint like any other read.
import { describe, expect, it } from 'vitest';
import { boardsStage } from '../../src/crawl/boards';
import type { ConsumerDeps, CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { CHECKPOINT_POINTS } from '../../src/crawl/long-wait';
import type { StageRunner } from '../../src/crawl/stage';
import { workflowsStage } from '../../src/crawl/workflows';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import { jiraJson } from '../../src/jira/fetch';
import { fetchOpts } from '../../src/crawl/shared';
import type { CrawlStatus, FilterRec, ProjectRec, Stage } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';
import { FIELDS } from '../fixtures/jira/site';
import { WF1_PROJECT_USAGES_PAGE_1, WF1_PROJECT_USAGES_PAGE_2, WF1_SCHEME_USAGES, WORKFLOWS_V2_RAW, WORKFLOWS_V2_STATUSES_RAW, WORKFLOW_SCHEMES_RAW } from '../fixtures/jira/workflows';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

function ok(body: unknown): JiraResponse {
  return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) };
}

/** A site with `n` boards, each on a filter whose JQL names APPS (so /project is not read): 3 points per board. */
function boardSite(n: number) {
  let points = 0;
  let listCalls = 0;
  const fetch: JiraFetch = async (path) => {
    const u = new URL(path, 'https://example.com');
    const startAt = Number(u.searchParams.get('startAt') ?? 0);
    const max = Math.min(50, Number(u.searchParams.get('maxResults') ?? 50));
    let body: unknown;
    if (u.pathname === '/rest/agile/1.0/board' && u.searchParams.get('projectTypeLocation') === 'service_desk') {
      listCalls += 1;
      body = { values: [], startAt: 0, maxResults: 50, total: 0, isLast: true };
    } else if (u.pathname === '/rest/agile/1.0/board') {
      listCalls += 1;
      const values = [];
      for (let i = startAt; i < Math.min(n, startAt + max); i++) values.push({ id: 1000 + i, name: `Team board ${i}`, type: 'kanban', location: { projectId: 10036, projectKey: 'APPS' } });
      body = { values, startAt, maxResults: max, total: n, isLast: startAt + values.length >= n };
    } else if (/\/configuration$/.test(u.pathname)) {
      body = { id: 1, name: 'b', filter: { id: '100' }, location: { type: 'project', projectId: 10036, projectKey: 'APPS' } };
    } else if (/\/quickfilter$/.test(u.pathname)) {
      body = { values: [], startAt: 0, maxResults: 50, total: 0, isLast: true };
    } else {
      return { status: 404, headers: { get: () => null }, text: async () => '{}' };
    }
    const list = (body as { values?: unknown[] }).values;
    points += 1 + (Array.isArray(list) ? list.length : 1);
    return ok(body);
  };
  return { fetch, points: () => points, listCalls: () => listCalls };
}

async function boardsRun(store: SnapshotStore, runId: string): Promise<void> {
  const projects: ProjectRec[] = [{ id: '10036', key: 'APPS', name: 'Harbour Apps', typeKey: 'software', simplified: false }];
  const filters: FilterRec[] = [{ id: '100', name: 'Team filter', jql: 'project = APPS ORDER BY Rank', sharing: 'project', sharedProjectIds: ['10036'], favouritedCount: 0, subscriptionCount: 0 }];
  await store.writeArray(runId, 'projects', projects);
  await store.writeArray(runId, 'fields', []);
  await store.writeArray(runId, 'systemFields', []);
  await store.writeArray(runId, 'filters', filters);
  await store.writeArray(runId, 'jqlFieldRefs', []);
  const status: CrawlStatus = { runId, startedAt: '2026-12-22T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
  for (const s of STAGES) if (s !== 'boards' && s !== 'requestTypes') status.stages[s].status = 'done';
  await store.setCurrent(status);
}

/** These runs test the points checkpoint alone; the hourly share (test/crawl/hourly-share.test.ts) would make them wait. */
const NO_SHARE = Number.POSITIVE_INFINITY;

/** Runs the chain to its end (at most `max` invocations); answers the invocations made. */
async function drain(first: CrawlEvent, deps: Omit<ConsumerDeps, 'enqueue'>, max: number): Promise<number> {
  const queue: CrawlEvent[] = [];
  const full: ConsumerDeps = { ...deps, enqueue: async (e) => void queue.push({ ...e }) };
  let n = 0;
  for (let ev: CrawlEvent | undefined = first; ev && n < max; ev = queue.shift()) {
    await runCrawlEvent(ev, full);
    n += 1;
  }
  return n;
}

describe('boards: a list that alone costs the points checkpoint', () => {
  it.each([
    [10_500, 8],
    [6_000, 5],
  ])('%i boards finish in at most %i invocations, for about one listing plus each board\'s own reads', async (n, maxInvocations) => {
    const store = new SnapshotStore(memoryKvs());
    const runId = `r-boards-${n}`;
    await boardsRun(store, runId);
    const site = boardSite(n);
    let t = Date.parse('2026-12-22T00:00:00.000Z');
    const invocations = await drain({ runId, stage: 'boards' }, { store, fetch: site.fetch, runners: [boardsStage], hourlySharePoints: NO_SHARE, now: () => new Date((t += 10)) }, 200);
    const st = await store.getCurrent();
    expect(st?.stages.boards.status).toBe('done');
    expect(st?.stages.boards.count).toBe(n);
    expect((await store.readArray(runId, 'boards')).filter((b) => b.filterId === '100')).toHaveLength(n);
    expect(invocations).toBeLessThanOrEqual(maxInvocations);
    // the software list (pages of 50, each after the first starting at the last board of the page before) and the
    // service-desk list, once
    const listPages = 1 + Math.ceil((n - 50) / 49);
    expect(site.listCalls()).toBe(listPages + 1);
    // (a list page costs 1 point plus 1 per board on it: the overlapping board costs one more point per page)
    const onePass = listPages + n + (listPages - 1) + 1 + 3 * n;
    expect(site.points()).toBe(onePass);
    // and each invocation after the first read about CHECKPOINT_POINTS of boards, not one board
    expect(invocations).toBeGreaterThan(1);
  });
});

describe('the consumer: points spent before startPointsCount do not count toward the checkpoint', () => {
  it('a stage whose list costs more than the checkpoint still reads many items per invocation', async () => {
    const store = new SnapshotStore(memoryKvs());
    const runId = 'r-list';
    const status: CrawlStatus = { runId, startedAt: '2026-12-22T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
    for (const s of STAGES) if (s !== 'boards' && s !== 'requestTypes') status.stages[s].status = 'done';
    await store.setCurrent(status);
    // every call costs 1 point plus its `n` objects
    const fetch: JiraFetch = async (path) => {
      const k = Number(new URL(path, 'https://example.com').searchParams.get('n') ?? 0);
      return ok({ values: Array.from({ length: k }, (_, i) => i) });
    };
    const perInvocation: number[] = [];
    const lister = (callStart: boolean): StageRunner => ({
      stage: 'boards' as Stage,
      needs: [],
      run: async (ctx) => {
        await jiraJson(ctx.fetch, `/list?n=${CHECKPOINT_POINTS + 500}`, {}, fetchOpts(ctx));
        if (callStart) ctx.startPointsCount?.();
        const from = Number(ctx.cursor ?? 0);
        let next = from;
        while (next < 1000) {
          await jiraJson(ctx.fetch, '/item?n=1', {}, fetchOpts(ctx));
          next += 1;
          if (ctx.outOfTime() && next < 1000) break;
        }
        perInvocation.push(next - from);
        return next < 1000 ? { done: false, cursor: String(next), count: next } : { done: true, count: 1000 };
      },
    });
    let t = Date.parse('2026-12-22T00:00:00.000Z');
    await drain({ runId, stage: 'boards' }, { store, fetch, runners: [lister(true)], hourlySharePoints: NO_SHARE, now: () => new Date((t += 1)) }, 50);
    // 1,000 items of 2 points each: one invocation
    expect(perInvocation).toEqual([1000]);

    // without it, the list alone trips the checkpoint and each invocation reads one item
    perInvocation.length = 0;
    const st = await store.getCurrent();
    st!.state = 'running';
    st!.stages.boards = emptySnapshot(runId, '').stages.boards;
    await store.setCurrent(st!);
    await drain({ runId, stage: 'boards' }, { store, fetch, runners: [lister(false)], hourlySharePoints: NO_SHARE, now: () => new Date((t += 1)) }, 3);
    expect(perInvocation).toEqual([1, 1, 1]);
  });
});

describe('workflows: the search pages count toward the points checkpoint', () => {
  const V2_PATH = '/rest/api/3/workflows/search?expand=values.transitions&orderBy=created';
  const WF1 = '/rest/api/3/workflow/3a1b2c3d-0000-4000-8000-000000000001';
  const WF2 = '/rest/api/3/workflow/3a1b2c3d-0000-4000-8000-000000000002';
  const statusesOf = (values: readonly unknown[]) => {
    const refs = new Set(values.flatMap((w) => ((w as { statuses: { statusReference: string }[] }).statuses ?? []).map((s) => s.statusReference)));
    return { statuses: WORKFLOWS_V2_STATUSES_RAW.filter((s) => refs.has(s.statusReference)) };
  };
  const routes: Route[] = [
    { path: V2_PATH, paged: { items: WORKFLOWS_V2_RAW, style: 'offset', pageSize: 1, extra: statusesOf } },
    { path: `${WF1}/projectUsages`, body: WF1_PROJECT_USAGES_PAGE_1 },
    { path: `${WF1}/projectUsages?nextPageToken=pu-2`, body: WF1_PROJECT_USAGES_PAGE_2 },
    { path: `${WF1}/workflowSchemes`, body: WF1_SCHEME_USAGES },
    { path: `${WF2}/projectUsages`, body: { workflowId: '3a1b2c3d-0000-4000-8000-000000000002', projects: { values: [] } } },
    { path: `${WF2}/workflowSchemes`, body: { workflowId: '3a1b2c3d-0000-4000-8000-000000000002', workflowSchemes: { values: [] } } },
    { path: '/rest/api/3/workflowscheme', paged: { items: WORKFLOW_SCHEMES_RAW, style: 'offset', pageSize: 1 } },
  ];

  it('does not mark a list to leave out of the count: the search is read a page at a time between the workflows', async () => {
    const jira = fakeJira(routes);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    const marks: string[][] = [];
    f.ctx.startPointsCount = () => void marks.push([...jira.calls]);
    expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    expect(marks).toEqual([]);
    // the second search page is read after the first workflow's usage reads
    const second = jira.calls.findIndex((c) => c.startsWith(`${V2_PATH}&startAt=1`));
    expect(jira.calls.slice(0, second).some((c) => c.startsWith(`${WF1}/projectUsages`))).toBe(true);
  });
});
