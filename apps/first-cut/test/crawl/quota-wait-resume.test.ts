// A crawl that Jira's hourly app quota stops goes on from its last checkpoint after the reset (src/crawl/long-wait.ts),
// instead of ending: a crawl that costs more than one hour of points then finishes over several hours, the stored
// snapshot stays published until it does, and the run never looks dead to the status page while it waits.
//
// Jira's rule (developer.atlassian.com/cloud/jira/platform/rate-limiting/): each read costs 1 point plus 1 per object
// it returns; the default pool is 65,000 points an hour, shared by every installation of the app, and resets at the
// top of each UTC hour.
import { describe, expect, it } from 'vitest';
import type { ConsumerDeps, CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { contextsStage } from '../../src/crawl/contexts';
import { fieldConfigsStage } from '../../src/crawl/field-configs';
import { fieldSchemesStage } from '../../src/crawl/field-schemes';
import { fieldsStage } from '../../src/crawl/fields';
import {
  CHECKPOINT_POINTS, MAX_EVENT_DELAY_S, MAX_SAME_CURSOR_WAITS, RESET_MARGIN_S, nextCrawlWait, parseWaitCursor, resumeWaitingRun, waitCursor, waitedWarning,
} from '../../src/crawl/long-wait';
import { projectsStage } from '../../src/crawl/projects';
import { fetchOpts } from '../../src/crawl/shared';
import type { StageRunner } from '../../src/crawl/stage';
import { callPoints, jiraJson } from '../../src/jira/fetch';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { CrawlStatus, ProjectRec, Stage } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { STALE_RUN_MS } from '../../src/resolver';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';

const HOUR = 3_600_000;
const POOL = 65_000;

function answer(status: number, body: unknown, headers: Record<string, string> = {}): JiraResponse {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { status, headers: { get: (n) => lower.get(n.toLowerCase()) ?? null }, text: async () => JSON.stringify(body) };
}

function running(runId: string, at: number): CrawlStatus {
  return { runId, startedAt: new Date(at).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
}

/** A stored, published snapshot of an earlier run, which must stay the latest until the new run finishes. */
async function storeOldSnapshot(store: SnapshotStore): Promise<void> {
  const old: ProjectRec[] = [{ id: '10036', key: 'APPS', name: 'Harbour Apps', typeKey: 'software', simplified: false }];
  await store.writeArray('r-old', 'projects', old);
  const done = running('r-old', Date.parse('2026-12-21T00:00:00.000Z'));
  for (const s of STAGES) done.stages[s].status = 'done';
  await store.setRunStatus({ ...done, state: 'done', finishedAt: '2026-12-21T01:00:00.000Z' });
  await store.setLatest('r-old', '2026-12-21T01:00:00.000Z');
}

/**
 * Forge's queue as the consumer sees it: events run one at a time in the order they are due; a delayed event is due
 * `delayInSeconds` later, and the clock jumps forward to it when nothing else is due. Records every invocation.
 */
function queueSim(clock: { t: number }) {
  const queue: { event: CrawlEvent; due: number; seq: number }[] = [];
  const delays: number[] = [];
  let seq = 0;
  const enqueue: ConsumerDeps['enqueue'] = async (event, options) => {
    const d = options?.delayInSeconds ?? 0;
    delays.push(d);
    queue.push({ event: { ...event }, due: clock.t + d * 1000, seq: seq++ });
  };
  const next = (): CrawlEvent | null => {
    if (queue.length === 0) return null;
    queue.sort((a, b) => a.due - b.due || a.seq - b.seq);
    const item = queue.shift()!;
    clock.t = Math.max(clock.t, item.due);
    return item.event;
  };
  return { enqueue, next, delays, queue };
}

// ---------------------------------------------------------------------------------------------------------------------
// A mid-size field-configuration site: 300 projects, 1,500 custom fields, 50 system fields, 40 field configurations.
// ---------------------------------------------------------------------------------------------------------------------

const P = 300;
const F = 1500;
const S = 50;
const C = 40;

function bigSite(clock: { t: number }) {
  const projects = Array.from({ length: P }, (_, i) => ({ id: String(10000 + i), key: `P${i}`, name: `Project ${i}`, projectTypeKey: 'software', simplified: false }));
  const custom = Array.from({ length: F }, (_, i) => ({
    id: `customfield_${11000 + i}`, name: `Field ${i}`, custom: true, clauseNames: [`cf[${11000 + i}]`],
    schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield' }, screensCount: 1, contextsCount: 1, isLocked: false,
  }));
  const system = Array.from({ length: S }, (_, i) => ({ id: `sys${i}`, name: `System ${i}`, custom: false, clauseNames: [`sys${i}`], schema: { type: 'string', system: `sys${i}` } }));
  const configs = Array.from({ length: C }, (_, i) => ({ id: String(10000 + i), name: `Config ${i}`, isDefault: i === 0 }));
  const items = [...custom, ...system].map((f, i) => ({ id: f.id, isHidden: i % 97 === 0, isRequired: false }));
  const spent = new Map<number, number>();
  const log = { calls: 0, points: 0, refused: 0, paths: [] as string[] };
  const page = <T,>(all: readonly T[], url: URL, cap: number) => {
    const startAt = Number(url.searchParams.get('startAt') ?? 0);
    const max = Math.min(cap, Number(url.searchParams.get('maxResults') ?? 50));
    const values = all.slice(startAt, startAt + max);
    return { body: { startAt, maxResults: max, total: all.length, isLast: startAt + max >= all.length, values }, objects: values.length };
  };
  const fetch: JiraFetch = async (path) => {
    clock.t += 50;
    log.calls += 1;
    log.paths.push(path);
    const hour = Math.floor(clock.t / HOUR);
    const used = spent.get(hour) ?? 0;
    if (used >= POOL) {
      log.refused += 1;
      return answer(429, { errorMessages: ['Rate limit exceeded.'] }, { 'RateLimit-Reason': 'jira-quota-global-based' });
    }
    const url = new URL('https://example.com' + path);
    const p = url.pathname;
    let out: { status: number; body: unknown; objects: number };
    let m: RegExpExecArray | null;
    if (p === '/rest/api/3/project/search') out = { status: 200, ...page(projects, url, 100) };
    else if (p === '/rest/api/3/field/search') {
      const ids = url.searchParams.getAll('id');
      out = { status: 200, ...page(ids.length ? custom.filter((f) => ids.includes(f.id)) : custom, url, 50) };
    } else if (p === '/rest/api/3/field') out = { status: 200, body: [...custom, ...system], objects: F + S };
    else if ((m = /^\/rest\/api\/3\/field\/(customfield_\d+)\/context$/.exec(p))) out = { status: 200, ...page([{ id: `1${m[1]!.slice(12)}`, name: 'Default', isGlobalContext: true, isAnyIssueType: true }], url, 100) };
    else if (p === '/rest/api/3/config/fieldschemes') out = { status: 404, body: {}, objects: 0 };
    else if (p === '/rest/api/3/fieldconfiguration') out = { status: 200, ...page(configs, url, 50) };
    else if (/^\/rest\/api\/3\/fieldconfiguration\/\d+\/fields$/.test(p)) out = { status: 200, ...page(items, url, 200) };
    else if (p.startsWith('/rest/api/3/fieldconfigurationscheme')) out = { status: 200, ...page([], url, 50) };
    else out = { status: 404, body: {}, objects: 0 };
    const cost = 1 + out.objects;
    spent.set(hour, used + cost);
    log.points += cost;
    return answer(out.status, out.body);
  };
  return { fetch, log, spent };
}

/** The stages this site exercises; the others have no runner here (skipped as "no stage runner"). */
const BIG_SITE_RUNNERS: readonly StageRunner[] = [projectsStage, fieldsStage, contextsStage, fieldSchemesStage, fieldConfigsStage];

describe('a crawl that costs more than one hour of Jira\'s app quota', () => {
  it('waits at the reset and goes on from its last checkpoint, so it finishes over two hours; the stored snapshot stays until then', async () => {
    const start = Date.parse('2026-12-22T09:00:00.000Z');
    const clock = { t: start };
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    await storeOldSnapshot(store);
    await store.setCurrent(running('r-big', start));
    const site = bigSite(clock);
    const q = queueSim(clock);
    const logs: string[] = [];
    // the run spends Jira's whole pool, as one with no hourly share would (test/crawl/hourly-share.test.ts keeps to the share)
    const deps: ConsumerDeps = { store, fetch: site.fetch, runners: BIG_SITE_RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t), log: (l) => void logs.push(l), hourlySharePoints: Number.POSITIVE_INFINITY };

    await q.enqueue({ runId: 'r-big' });
    let invocations = 0;
    let waitEvents = 0;
    let latestDuringRun = new Set<string>();
    for (let e = q.next(); e !== null; e = q.next()) {
      invocations += 1;
      if (parseWaitCursor(e.cursor) !== null) waitEvents += 1;
      const before = await store.getCurrent();
      // the status page never takes the waiting run for dead: its last sign of life is under 20 minutes old
      if (before?.state === 'running' && before.lastEventAt !== null) expect(clock.t - Date.parse(before.lastEventAt)).toBeLessThan(STALE_RUN_MS);
      await runCrawlEvent(e, deps);
      const cur = await store.getCurrent();
      if (cur?.state === 'running') latestDuringRun.add((await store.getLatest())?.runId ?? 'none');
      expect(invocations).toBeLessThan(200);
    }

    const st = await store.getCurrent();
    expect(st?.state).toBe('done');
    for (const s of ['projects', 'fields', 'contexts', 'fieldConfigs'] as Stage[]) expect(st?.stages[s].status, s).toBe('done');
    expect((await store.getLatest())?.runId).toBe('r-big');
    expect(latestDuringRun).toEqual(new Set(['r-old']));
    // it ran into the quota, waited for the reset, and finished in the next hour
    expect(site.log.refused).toBeGreaterThanOrEqual(1);
    expect(waitEvents).toBeGreaterThanOrEqual(4); // a wait of up to an hour is a chain of events delayed by at most 900 s
    expect(Math.max(...q.delays)).toBeLessThanOrEqual(MAX_EVENT_DELAY_S);
    expect(clock.t).toBeGreaterThan(start + HOUR);
    expect(clock.t).toBeLessThan(start + 2 * HOUR);
    // the stage that waited says so, once
    const waited = STAGES.filter((s) => st?.stages[s].warnings.some((w) => w.startsWith(`${s}: read across a wait`)));
    expect(waited).toHaveLength(1);
    for (const s of STAGES) expect(st?.stages[s].warnings.some((w) => w.includes(': waiting: '))).toBe(false);
    // what it read is whole: every configuration's hidden custom fields, every field's context
    const snap = await store.readSnapshot();
    expect(snap?.contexts).toHaveLength(F);
    expect(new Set(snap?.fieldConfigItems.map((i) => i.configId)).size).toBe(C);
    // what the wait cost: the reading since the last checkpoint is done again, at most CHECKPOINT_POINTS and one item
    const once = 1 + 1 + F + S + P + 3 + F * 2 + 1 + C + C * (1 + Math.ceil((F + S) / 200) + (F + S)) + 4;
    expect(site.log.points).toBeLessThan(once + CHECKPOINT_POINTS + 2 * (F + S) + 1000);
    expect(await store.getCrawlWait()).toBeNull();
  }, 120_000);
});

// ---------------------------------------------------------------------------------------------------------------------
// The wait itself, on a small site whose contexts stage gets the quota answer.
// ---------------------------------------------------------------------------------------------------------------------

const QUOTA = () => answer(429, { errorMessages: ['Rate limit exceeded.'] }, { 'RateLimit-Reason': 'jira-quota-global-based' });
const PROJECT = { id: '10036', key: 'APPS', name: 'Harbour Apps', projectTypeKey: 'software', simplified: false };
const FIELDS = Array.from({ length: 6 }, (_, i) => ({ id: `customfield_${10114 + i}`, key: `customfield_${10114 + i}`, name: ['Severity', 'Customer impact', 'Affected service', 'Effort points', 'Target release date', 'Root cause'][i], custom: true, schema: { type: 'string', custom: 'x:textfield' }, clauseNames: [`cf[${10114 + i}]`] }));

/** projects and fields answer; contexts of the fields answer until `refuse(path)` says the quota is spent. */
function smallSite(clock: { t: number }, refuse: (path: string) => boolean) {
  const calls: string[] = [];
  const fetch: JiraFetch = async (path) => {
    clock.t += 100;
    calls.push(path);
    if (path.startsWith('/rest/api/3/project/search')) return answer(200, { startAt: 0, maxResults: 100, total: 1, isLast: true, values: [PROJECT] });
    if (path.startsWith('/rest/api/3/field/search')) return answer(200, { startAt: 0, maxResults: 50, total: FIELDS.length, isLast: true, values: FIELDS });
    if (path === '/rest/api/3/field') return answer(200, FIELDS);
    if (refuse(path)) return QUOTA();
    const m = /^\/rest\/api\/3\/field\/(customfield_\d+)\/context/.exec(path);
    if (m) return answer(200, { startAt: 0, maxResults: 50, total: 1, isLast: true, values: [{ id: `1${m[1]!.slice(12)}`, name: 'Default', isGlobalContext: true, isAnyIssueType: true }] });
    return answer(404, {});
  };
  return { fetch, calls };
}

const SMALL_RUNNERS: readonly StageRunner[] = [projectsStage, fieldsStage, contextsStage];

describe('a run that waits for Jira', () => {
  it('chains wait events of at most 900 s until the reset, ignores a second copy of a hop, then goes on from the checkpoint', async () => {
    const start = Date.parse('2026-12-22T09:20:00.000Z');
    const clock = { t: start };
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(running('r1', start));
    // the 4th field's contexts get the quota answer until 10:00
    const site = smallSite(clock, (p) => p.startsWith('/rest/api/3/field/customfield_10117/context') && clock.t < Date.parse('2026-12-22T10:00:00.000Z'));
    const q = queueSim(clock);
    const logs: string[] = [];
    // contexts checkpoints after every field (a tiny points budget), so the wait goes on from field 4, not field 1
    const deps: ConsumerDeps = { store, fetch: site.fetch, runners: SMALL_RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t), log: (l) => void logs.push(l), checkpointPoints: 2 };

    await runCrawlEvent({ runId: 'r1' }, deps); // projects, fields, contexts field 1 (checkpoint)
    for (let i = 0; i < 3; i++) await runCrawlEvent(q.next()!, deps); // fields 2, 3, then 4 gets the quota
    const waiting = await store.getCurrent();
    expect(waiting?.state).toBe('running');
    expect(waiting?.stages.contexts.status).toBe('running');
    expect(waiting?.stages.contexts.warnings).toEqual(['contexts: waiting: Jira’s hourly limit on this app’s calls is used up (one limit for every site that has the app installed); the crawl goes on from this stage\'s last checkpoint after 10:01 UTC']);
    const wait = await store.getCrawlWait();
    expect(wait).toMatchObject({ runId: 'r1', stage: 'contexts', cursor: '3', until: '2026-12-22T10:01:00.000Z', quota: true, pool: 'global', waits: 1, sameCursorWaits: 1, stageWaits: 1 });
    expect(q.queue).toHaveLength(1);
    const hop0 = q.queue[0]!.event;
    expect(hop0).toEqual({ runId: 'r1', stage: 'contexts', cursor: waitCursor(0, '3') });
    expect(q.delays[q.delays.length - 1]).toBe(MAX_EVENT_DELAY_S);

    // hop 0 at 09:35: still waiting; it pushes hop 1 and refreshes lastEventAt
    const e0 = q.next()!;
    await runCrawlEvent(e0, deps);
    expect((await store.getCurrent())?.lastEventAt).toBe(new Date(clock.t).toISOString());
    expect(q.queue.map((x) => x.event.cursor)).toEqual([waitCursor(1, '3')]);
    // a second copy of hop 0 does nothing: the record now names hop 1
    const callsBefore = site.calls.length;
    expect(await runCrawlEvent(e0, deps)).toEqual({ ran: [], handedOver: false });
    expect(q.queue).toHaveLength(1);
    expect(logs.some((l) => l.includes('(hop 0) ignored'))).toBe(true);

    // the rest of the chain: 09:50 (hop 1), then 10:01 (hop 2, a shorter delay), when field 4 is read again
    for (let e = q.next(); e !== null; e = q.next()) await runCrawlEvent(e, deps);
    expect(q.delays.slice(-6).every((d) => d <= MAX_EVENT_DELAY_S)).toBe(true);
    const done = await store.getCurrent();
    expect(done?.state).toBe('done');
    expect(done?.stages.contexts.status).toBe('done');
    expect(done?.stages.contexts.warnings).toEqual([waitedWarning('contexts', 1, { share: 0, quota: 1, asked: 0 })]);
    expect(done?.stages.contexts.warnings[0]).toBe('contexts: read across a wait for Jira’s hourly limit on this app’s calls, so what it read before and after the wait is from different times');
    // after the wait the stage went on at field 4: fields 1-3 were not read again
    const after = site.calls.slice(callsBefore);
    expect(after.filter((p) => /customfield_1011[456]\/context/.test(p))).toEqual([]);
    expect(after.filter((p) => /customfield_1011[789]\/context/.test(p))).toHaveLength(3);
    expect(clock.t).toBeGreaterThanOrEqual(Date.parse('2026-12-22T10:01:00.000Z'));
    expect((await store.readSnapshot())?.contexts).toHaveLength(6);
  });

  it('puts the stage\'s warnings back as they were at its checkpoint, so a stage that runs again does not double them', async () => {
    const clock = { t: Date.parse('2026-12-22T09:59:00.000Z') };
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(running('r2', clock.t));
    let tries = 0;
    const flaky: StageRunner = {
      stage: 'projects',
      needs: [],
      run: async (ctx) => {
        tries += 1;
        ctx.warn('projects: 2 projects could not be read');
        if (tries === 1) await jiraJson(ctx.fetch, '/rest/api/3/project/search', {}, fetchOpts(ctx));
        await ctx.write('projects', []);
        return { done: true, count: 0 };
      },
    };
    const fetch: JiraFetch = async () => QUOTA();
    const q = queueSim(clock);
    const deps: ConsumerDeps = { store, fetch, runners: [flaky, { stage: 'fields', needs: [], run: async (ctx) => { await ctx.write('fields', []); await ctx.write('systemFields', []); return { done: true, count: 0 }; } }], enqueue: q.enqueue, now: () => new Date(clock.t) };
    await runCrawlEvent({ runId: 'r2' }, deps);
    // the stage has no checkpoint yet, so the line says it starts again, not that it goes on from a checkpoint
    expect((await store.getCurrent())?.stages.projects.warnings).toEqual(['projects: waiting: Jira’s hourly limit on this app’s calls is used up (one limit for every site that has the app installed); the crawl starts this stage again after 10:01 UTC']);
    for (let e = q.next(); e !== null; e = q.next()) await runCrawlEvent(e, deps);
    const st = await store.getCurrent();
    expect(tries).toBe(2);
    // the wait came before any checkpoint of the stage: it started over and kept nothing from before the wait, so it
    // gets no "read across a wait" line
    expect(st?.stages.projects.warnings).toEqual(['projects: 2 projects could not be read']);
    expect(st?.stages.projects.calls).toBe(1);
  });

  it(`stops for good after ${MAX_SAME_CURSOR_WAITS} waits in a row at the same place, and the stored snapshot stays`, async () => {
    const clock = { t: Date.parse('2026-12-22T09:30:00.000Z') };
    const store = new SnapshotStore(memoryKvs());
    await storeOldSnapshot(store);
    await store.setCurrent(running('r3', clock.t));
    // every hour the pool is spent (by other installations) before the stage gets past field 1
    const site = smallSite(clock, (p) => p.includes('/context'));
    const q = queueSim(clock);
    const deps: ConsumerDeps = { store, fetch: site.fetch, runners: SMALL_RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t) };
    await q.enqueue({ runId: 'r3' });
    let n = 0;
    for (let e = q.next(); e !== null; e = q.next()) {
      await runCrawlEvent(e, deps);
      expect(++n).toBeLessThan(60);
    }
    const st = await store.getCurrent();
    expect(st?.state).toBe('failed');
    expect(st?.stages.contexts.status).toBe('failed');
    expect(st?.stages.contexts.error).toMatch(new RegExp(`^Jira’s hourly limit on this app’s calls is used up, so the crawl stopped \\(it waited ${MAX_SAME_CURSOR_WAITS} times in a row at the start of this stage, and each time Jira stopped it again before the stage reached its first checkpoint\\)\\. Start a new crawl after \\d\\d:\\d\\d UTC$`));
    expect((await store.getLatest())?.runId).toBe('r-old');
    expect(await store.getCrawlWait()).toBeNull();
    // it waited MAX_SAME_CURSOR_WAITS times: 1 + MAX_SAME_CURSOR_WAITS refused calls
    expect(site.calls.filter((p) => p.includes('/context'))).toHaveLength(1 + MAX_SAME_CURSOR_WAITS);
  });

  it('a stage checkpoints once it has spent the points budget in an invocation, before its time budget', async () => {
    const clock = { t: Date.parse('2026-12-22T09:00:00.000Z') };
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(running('r4', clock.t));
    const site = smallSite(clock, () => false);
    const q = queueSim(clock);
    // each context read costs 2 points (1 call, 1 context): 5 points is spent on the 3rd field
    const deps: ConsumerDeps = { store, fetch: site.fetch, runners: SMALL_RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t), checkpointPoints: 5 };
    const r = await runCrawlEvent({ runId: 'r4' }, deps);
    expect(r).toEqual({ ran: ['projects', 'fields', 'contexts'], handedOver: true });
    expect(q.queue.map((x) => x.event)).toEqual([{ runId: 'r4', stage: 'contexts', cursor: '3' }]);
    expect(clock.t - Date.parse('2026-12-22T09:00:00.000Z')).toBeLessThan(10_000);
    expect(CHECKPOINT_POINTS).toBe(10_000);
  });
});

describe('resumeWaitingRun (Start crawl on a waiting run whose wait events stopped)', () => {
  it('pushes the event the record expects again, delayed until the wait is over, and refreshes lastEventAt', async () => {
    const now = new Date('2026-12-22T09:40:00.000Z');
    const store = new SnapshotStore(memoryKvs());
    const st = running('r5', Date.parse('2026-12-22T09:00:00.000Z'));
    st.lastEventAt = '2026-12-22T09:10:00.000Z';
    st.stages.contexts.status = 'running';
    await store.setCurrent(st);
    await store.setCrawlWait(nextCrawlWait(null, 'r5', 'contexts', '3', { until: new Date('2026-12-22T10:00:00.000Z'), quota: true }));
    await store.setExpectedEvent({ runId: 'r5', stage: 'contexts', cursor: waitCursor(2, '3') });
    const pushed: { event: unknown; options?: { delayInSeconds?: number } }[] = [];
    expect(await resumeWaitingRun(store, async (event, options) => void pushed.push({ event, options }), now)).toBe('r5');
    expect(pushed).toEqual([{ event: { runId: 'r5', stage: 'contexts', cursor: waitCursor(2, '3') }, options: { delayInSeconds: 20 * 60 + RESET_MARGIN_S > MAX_EVENT_DELAY_S ? MAX_EVENT_DELAY_S : 20 * 60 + RESET_MARGIN_S } }]);
    expect((await store.getCurrent())?.lastEventAt).toBe(now.toISOString());
  });

  it('answers null for a run that is not waiting, so a new crawl starts', async () => {
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(running('r6', Date.parse('2026-12-22T09:00:00.000Z')));
    await store.setExpectedEvent({ runId: 'r6', stage: 'contexts', cursor: '3' });
    const pushed: unknown[] = [];
    expect(await resumeWaitingRun(store, async (e) => void pushed.push(e), new Date('2026-12-22T09:40:00.000Z'))).toBeNull();
    expect(pushed).toEqual([]);
  });
});

describe('callPoints', () => {
  it('counts 1 for the call and 1 per record returned, as Jira\'s rate-limiting page describes', () => {
    expect(callPoints({ startAt: 0, maxResults: 50, total: 120, values: Array.from({ length: 50 }, () => ({})) })).toBe(51);
    expect(callPoints([{}, {}, {}])).toBe(4);
    expect(callPoints({ issues: [{}, {}] })).toBe(3);
    expect(callPoints({ id: '10000', name: 'Default Field Configuration' })).toBe(2);
    expect(callPoints(null)).toBe(1);
  });
});
