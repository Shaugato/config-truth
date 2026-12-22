// One installation's crawl keeps to its hourly share of Jira's app pool (src/crawl/long-wait.ts HOURLY_SHARE_POINTS).
//
// Jira's rule (developer.atlassian.com/cloud/jira/platform/rate-limiting/, read 22 Dec 2026): each read costs 1 point
// plus 1 per object it returns, and by default one pool of 65,000 points an hour is shared by every installation of the
// app; once it is spent, every call of every installation is refused until the next UTC hour. A crawl that called at
// full speed until Jira refused would spend the whole pool within minutes on a mid-size site, and every other site's
// pages (each makes an admin check) would be refused for the rest of the hour. With the share, one crawl spends at most
// about HOURLY_SHARE_POINTS an hour and waits for the next hour, and the other sites keep working.
import { describe, expect, it } from 'vitest';
import type { ConsumerDeps, CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { contextsStage } from '../../src/crawl/contexts';
import { fieldConfigsStage } from '../../src/crawl/field-configs';
import { fieldSchemesStage } from '../../src/crawl/field-schemes';
import { fieldsStage } from '../../src/crawl/fields';
import {
  APP_HOURLY_POOL_POINTS, HOURLY_SHARE_POINTS, MAX_EVENT_DELAY_S, MAX_WAITS, SHARE_WAIT_CAUSE, nextShareWait, parseWaitCursor, shareResumeTime, shareWaitingWarning,
  utcHourOf, waitCursor, waitedWarning,
} from '../../src/crawl/long-wait';
import { projectsStage } from '../../src/crawl/projects';
import type { StageRunner } from '../../src/crawl/stage';
import { callPoints } from '../../src/jira/fetch';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { CrawlStatus, Stage } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { STALE_RUN_MS } from '../../src/resolver';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';

const HOUR = 3_600_000;

function answer(status: number, body: unknown, headers: Record<string, string> = {}): JiraResponse {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { status, headers: { get: (n) => lower.get(n.toLowerCase()) ?? null }, text: async () => JSON.stringify(body) };
}

function running(runId: string, at: number): CrawlStatus {
  return { runId, startedAt: new Date(at).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
}

/** Forge's queue: events run one at a time in the order they are due; the clock jumps to a delayed event's time. */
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
// A mid-size field-configuration site (300 projects, 1,500 custom fields, 50 system fields, 40 field configurations)
// behind a fake Jira that enforces the app-wide pool, and a second installation that makes one admin check a minute.
// ---------------------------------------------------------------------------------------------------------------------

const P = 300;
const F = 1500;
const S = 50;
const C = 40;
const MS_PER_CALL = 300;

function pooledSite(clock: { t: number }) {
  const projects = Array.from({ length: P }, (_, i) => ({ id: String(10000 + i), key: `P${i}`, name: `Project ${i}`, projectTypeKey: 'software', simplified: false }));
  const custom = Array.from({ length: F }, (_, i) => ({
    id: `customfield_${11000 + i}`, name: `Field ${i}`, custom: true, clauseNames: [`cf[${11000 + i}]`],
    schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield' }, screensCount: 1, contextsCount: 1, isLocked: false,
  }));
  const system = Array.from({ length: S }, (_, i) => ({ id: `sys${i}`, name: `System ${i}`, custom: false, clauseNames: [`sys${i}`], schema: { type: 'string', system: `sys${i}` } }));
  const configs = Array.from({ length: C }, (_, i) => ({ id: String(10000 + i), name: `Config ${i}`, isDefault: i === 0 }));
  const items = [...custom, ...system].map((f, i) => ({ id: f.id, isHidden: i % 97 === 0, isRequired: false }));
  /** points spent per UTC hour by every installation, and by the crawl alone */
  const pool = new Map<number, number>();
  const crawl = new Map<number, number>();
  const log = { refused: 0 };
  const page = <T,>(all: readonly T[], url: URL, cap: number) => {
    const startAt = Number(url.searchParams.get('startAt') ?? 0);
    const max = Math.min(cap, Number(url.searchParams.get('maxResults') ?? 50));
    const values = all.slice(startAt, startAt + max);
    return { body: { startAt, maxResults: max, total: all.length, isLast: startAt + max >= all.length, values }, objects: values.length };
  };
  /** takes `cost` points from the hour's pool; false (and nothing taken) once the pool is spent */
  const take = (cost: number, own: boolean): boolean => {
    const h = Math.floor(clock.t / HOUR);
    const used = pool.get(h) ?? 0;
    if (used >= APP_HOURLY_POOL_POINTS) return false;
    pool.set(h, used + cost);
    if (own) crawl.set(h, (crawl.get(h) ?? 0) + cost);
    return true;
  };
  const fetch: JiraFetch = async (path) => {
    clock.t += MS_PER_CALL;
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
    if (!take(1 + out.objects, true)) {
      log.refused += 1;
      return answer(429, { errorMessages: ['Rate limit exceeded.'] }, { 'RateLimit-Reason': 'jira-quota-global-based' });
    }
    return answer(out.status, out.body);
  };
  return { fetch, pool, crawl, log, take };
}

const BIG_SITE_RUNNERS: readonly StageRunner[] = [projectsStage, fieldsStage, contextsStage, fieldSchemesStage, fieldConfigsStage];

describe('a crawl that costs more than its hourly share of Jira\'s app pool', () => {
  it('spends at most about its share each hour, so the pool is never spent and the other site is never refused; it finishes over several hours', async () => {
    const start = Date.parse('2026-12-22T09:00:00.000Z');
    const clock = { t: start };
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(running('r-big', start));
    const site = pooledSite(clock);
    const q = queueSim(clock);
    const deps: ConsumerDeps = { store, fetch: site.fetch, runners: BIG_SITE_RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t) };

    // another installation: one admin check a minute while the crawl runs, refused once the pool is spent
    let lastCheck = start - 60_000;
    let checks = 0;
    let refusedChecks = 0;
    const adminChecksUntil = (t: number) => {
      for (let at = lastCheck + 60_000; at <= t; at += 60_000) {
        const saved = clock.t;
        clock.t = at;
        checks += 1;
        if (!site.take(1, false)) refusedChecks += 1;
        clock.t = saved;
        lastCheck = at;
      }
    };

    await q.enqueue({ runId: 'r-big' });
    let invocations = 0;
    let shareWaitsSeen = 0;
    for (let e = q.next(); e !== null; e = q.next()) {
      adminChecksUntil(clock.t);
      invocations += 1;
      const before = await store.getCurrent();
      if (before?.state === 'running' && before.lastEventAt !== null) expect(clock.t - Date.parse(before.lastEventAt)).toBeLessThan(STALE_RUN_MS);
      await runCrawlEvent(e, deps);
      const wait = await store.getCrawlWait();
      if (wait?.share === true && parseWaitCursor(q.queue[0]?.event.cursor) !== null) shareWaitsSeen += 1;
      expect(invocations).toBeLessThan(400);
    }
    adminChecksUntil(clock.t);

    const st = await store.getCurrent();
    expect(st?.state).toBe('done');
    for (const s of ['projects', 'fields', 'contexts', 'fieldConfigs'] as Stage[]) expect(st?.stages[s].status, s).toBe('done');
    // Jira never refused a call: the app-wide pool was never spent, by the crawl or by the other site
    expect(site.log.refused).toBe(0);
    expect(refusedChecks).toBe(0);
    expect(checks).toBeGreaterThan(200);
    for (const [, used] of site.pool) expect(used).toBeLessThan(APP_HOURLY_POOL_POINTS);
    // each hour the crawl spent at most its share, plus at most what one item (or one stage that does not checkpoint,
    // here the fields stage: GET /field and field/search) costs past it
    for (const [h, used] of site.crawl) expect(used, new Date(h * HOUR).toISOString()).toBeLessThanOrEqual(HOURLY_SHARE_POINTS + 2 * (F + S) + 200);
    // a crawl of about 72,000 points: about five hours of the share
    const total = [...site.crawl.values()].reduce((a, b) => a + b, 0);
    expect(total).toBeGreaterThan(4 * HOURLY_SHARE_POINTS);
    expect(clock.t).toBeGreaterThan(start + 4 * HOUR);
    expect(shareWaitsSeen).toBeGreaterThanOrEqual(4);
    expect(Math.max(...q.delays)).toBeLessThanOrEqual(MAX_EVENT_DELAY_S);
    // what it read is whole, and nothing says it waits any more
    const snap = await store.readSnapshot();
    expect(snap?.contexts).toHaveLength(F);
    expect(new Set(snap?.fieldConfigItems.map((i) => i.configId)).size).toBe(C);
    for (const s of STAGES) expect(st?.stages[s].warnings.some((w) => w.includes(': waiting: ')), s).toBe(false);
    // a stage that waited at a checkpoint says it was read across a wait
    const acrossWait = STAGES.filter((s) => st?.stages[s].warnings.some((w) => w.startsWith(`${s}: read across `)));
    expect(acrossWait.length).toBeGreaterThanOrEqual(1);
    expect(await store.getCrawlWait()).toBeNull();
  }, 300_000);
});

// ---------------------------------------------------------------------------------------------------------------------
// The share wait itself, on a small site with a small share.
// ---------------------------------------------------------------------------------------------------------------------

const PROJECT = { id: '10036', key: 'APPS', name: 'Harbour Apps', projectTypeKey: 'software', simplified: false };
const NAMES = ['Severity', 'Customer impact', 'Affected service', 'Effort points', 'Target release date', 'Root cause'];
const FIELDS = NAMES.map((name, i) => ({ id: `customfield_${10114 + i}`, key: `customfield_${10114 + i}`, name, custom: true, schema: { type: 'string', custom: 'x:textfield' }, clauseNames: [`cf[${10114 + i}]`] }));

/** projects, fields and one context per field: projects 2 points, fields 14 (field/search and GET /field, 1 plus 6 each), each field's contexts 2. */
function smallSite(clock: { t: number }, fields = FIELDS) {
  const calls: string[] = [];
  const fetch: JiraFetch = async (path) => {
    clock.t += 1000;
    calls.push(path);
    if (path.startsWith('/rest/api/3/project/search')) return answer(200, { startAt: 0, maxResults: 100, total: 1, isLast: true, values: [PROJECT] });
    if (path.startsWith('/rest/api/3/field/search')) return answer(200, { startAt: 0, maxResults: 50, total: fields.length, isLast: true, values: fields });
    if (path === '/rest/api/3/field') return answer(200, fields);
    const m = /^\/rest\/api\/3\/field\/(customfield_\d+)\/context/.exec(path);
    if (m) return answer(200, { startAt: 0, maxResults: 50, total: 1, isLast: true, values: [{ id: `1${m[1]!.slice(12)}`, name: 'Default', isGlobalContext: true, isAnyIssueType: true }] });
    return answer(404, {});
  };
  return { fetch, calls };
}

const SMALL_RUNNERS: readonly StageRunner[] = [projectsStage, fieldsStage, contextsStage];

describe('a run that spends its hourly share', () => {
  it('checkpoints, waits for the next UTC hour with its own waiting line (not counted as a wait Jira asked for), then goes on from the checkpoint', async () => {
    const start = Date.parse('2026-12-22T09:20:00.000Z');
    const clock = { t: start };
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(running('r1', start));
    const site = smallSite(clock);
    const q = queueSim(clock);
    const logs: string[] = [];
    // projects 2, fields 14, then 2 per field's contexts: the share of 22 is spent after the third field's contexts
    const deps: ConsumerDeps = { store, fetch: site.fetch, runners: SMALL_RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t), log: (l) => void logs.push(l), hourlySharePoints: 22 };

    const first = await runCrawlEvent({ runId: 'r1' }, deps);
    expect(first).toEqual({ ran: ['projects', 'fields', 'contexts'], handedOver: true });
    const waiting = await store.getCurrent();
    expect(waiting?.stages.contexts.status).toBe('running');
    const line = 'contexts: waiting: this site’s share of Jira’s hourly limit on this app’s calls is used up (a crawl spends about 22 of the 65,000 points an hour that every site with the app installed shares); the crawl goes on from this stage\'s last checkpoint after 10:01 UTC';
    expect(waiting?.stages.contexts.warnings).toEqual([line]);
    expect(line.startsWith(`contexts: waiting: ${SHARE_WAIT_CAUSE}`)).toBe(true);
    const wait = await store.getCrawlWait();
    expect(wait).toMatchObject({ runId: 'r1', stage: 'contexts', cursor: '3', until: '2026-12-22T10:01:00.000Z', quota: true, pool: null, share: true, waits: 0, sameCursorWaits: 0, checkpointWaits: 1, checkpointWaitKinds: { share: 1, quota: 0, asked: 0 } });
    expect(await store.getHourPoints()).toEqual({ hour: '2026-12-22T09', points: 22 });
    expect(q.queue.map((x) => x.event)).toEqual([{ runId: 'r1', stage: 'contexts', cursor: waitCursor(0, '3') }]);
    expect(q.delays[q.delays.length - 1]).toBe(MAX_EVENT_DELAY_S);
    expect(logs.some((l) => /^contexts: this site's crawl spent about 22 points .* \(its share is 22\); waiting until 2026-12-22T10:01:00.000Z, then going on from checkpoint 3$/.test(l))).toBe(true);

    const callsBefore = site.calls.length;
    for (let e = q.next(); e !== null; e = q.next()) await runCrawlEvent(e, deps);
    const done = await store.getCurrent();
    expect(done?.state).toBe('done');
    // a wait for the app's own share, not one Jira asked for: the line says so
    expect(done?.stages.contexts.warnings).toEqual(['contexts: read across a wait for this site’s share of Jira’s hourly limit on this app’s calls, so what it read before and after the wait is from different times']);
    // after the wait: fields 4 to 6 only, read from 10:01
    const after = site.calls.slice(callsBefore);
    expect(after).toHaveLength(3);
    expect(after.every((p) => /customfield_1011[789]\/context/.test(p))).toBe(true);
    expect(clock.t).toBeGreaterThan(Date.parse('2026-12-22T10:01:00.000Z'));
    expect(await store.getHourPoints()).toEqual({ hour: '2026-12-22T10', points: 6 });
    expect((await store.readSnapshot())?.contexts).toHaveLength(6);
  });

  it('spent between two stages: the next stage is not started, it stays pending with a line that says it starts after the wait', async () => {
    const start = Date.parse('2026-12-22T09:20:00.000Z');
    const clock = { t: start };
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(running('r2', start));
    const site = smallSite(clock);
    const q = queueSim(clock);
    // projects 2 and fields 14: the share of 16 is spent when the fields stage ends
    const deps: ConsumerDeps = { store, fetch: site.fetch, runners: SMALL_RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t), hourlySharePoints: 16 };
    expect(await runCrawlEvent({ runId: 'r2' }, deps)).toEqual({ ran: ['projects', 'fields'], handedOver: true });
    const st = await store.getCurrent();
    expect(st?.stages.fields.status).toBe('done');
    expect(st?.stages.contexts.status).toBe('pending');
    expect(st?.stages.contexts.warnings).toEqual([shareWaitingWarning('contexts', 16, new Date('2026-12-22T10:01:00.000Z'), new Date(clock.t), false)]);
    expect(st?.stages.contexts.warnings[0]).toMatch(/; the crawl starts this stage after 10:01 UTC$/);
    expect(site.calls.some((c) => c.includes('/context'))).toBe(false);
    expect(await store.getCrawlWait()).toMatchObject({ stage: 'contexts', cursor: null, share: true, checkpointWaits: 0 });
    for (let e = q.next(); e !== null; e = q.next()) await runCrawlEvent(e, deps);
    const done = await store.getCurrent();
    expect(done?.state).toBe('done');
    // the stage started after the wait and read everything then: no line about reading across a wait
    expect(done?.stages.contexts.warnings).toEqual([]);
  });

  it('a new run in the same hour counts what an earlier run spent: it calls Jira only after the next hour starts', async () => {
    const start = Date.parse('2026-12-22T09:30:00.000Z');
    const clock = { t: start };
    const store = new SnapshotStore(memoryKvs());
    await store.setHourPoints({ hour: '2026-12-22T09', points: HOURLY_SHARE_POINTS });
    await store.setCurrent(running('r3', start));
    const site = smallSite(clock);
    const q = queueSim(clock);
    const deps: ConsumerDeps = { store, fetch: site.fetch, runners: SMALL_RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t) };
    expect(await runCrawlEvent({ runId: 'r3' }, deps)).toEqual({ ran: [], handedOver: true });
    expect(site.calls).toEqual([]);
    const st = await store.getCurrent();
    expect(st?.stages.projects.status).toBe('pending');
    expect(st?.stages.projects.warnings[0]).toBe(`projects: waiting: ${SHARE_WAIT_CAUSE} (a crawl spends about 15,000 of the 65,000 points an hour that every site with the app installed shares); the crawl starts this stage after 10:01 UTC`);
    for (let e = q.next(); e !== null; e = q.next()) await runCrawlEvent(e, deps);
    expect((await store.getCurrent())?.state).toBe('done');
    expect(site.calls.length).toBeGreaterThan(0);
    expect(clock.t).toBeGreaterThan(Date.parse('2026-12-22T10:01:00.000Z'));
  });

  it('points stored for an earlier hour do not count', async () => {
    const start = Date.parse('2026-12-22T09:30:00.000Z');
    const clock = { t: start };
    const store = new SnapshotStore(memoryKvs());
    await store.setHourPoints({ hour: '2026-12-22T08', points: 10 * HOURLY_SHARE_POINTS });
    await store.setCurrent(running('r4', start));
    const site = smallSite(clock);
    const q = queueSim(clock);
    await runCrawlEvent({ runId: 'r4' }, { store, fetch: site.fetch, runners: SMALL_RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t) });
    expect((await store.getCurrent())?.state).toBe('done');
    expect(q.queue).toEqual([]);
    expect(await store.getHourPoints()).toEqual({ hour: '2026-12-22T09', points: 2 + 14 + 6 * 2 });
  });

  it('an hour that ends during an invocation starts the count again: the points of the hour before do not stop the crawl', async () => {
    const start = Date.parse('2026-12-22T09:59:59.000Z');
    const clock = { t: start };
    const store = new SnapshotStore(memoryKvs());
    // 29 of a share of 30 are spent before 10:00; the projects stage passes the share as the hour ends, and the crawl's
    // calls from 10:00 on (fields 14, contexts 12) count toward the new hour only
    await store.setHourPoints({ hour: '2026-12-22T09', points: 29 });
    await store.setCurrent(running('r5', start));
    const site = smallSite(clock);
    const q = queueSim(clock);
    await runCrawlEvent({ runId: 'r5' }, { store, fetch: site.fetch, runners: SMALL_RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t), hourlySharePoints: 30 });
    expect((await store.getCurrent())?.state).toBe('done');
    expect(q.queue).toEqual([]);
    expect(await store.getHourPoints()).toEqual({ hour: '2026-12-22T10', points: 14 + 12 });
  });

  it(`share waits do not count toward MAX_WAITS (${MAX_WAITS}): a crawl that needs more hours than that still finishes`, async () => {
    const start = Date.parse('2026-12-22T09:00:00.000Z');
    const clock = { t: start };
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(running('r6', start));
    const many = Array.from({ length: 40 }, (_, i) => ({ id: `customfield_${12000 + i}`, key: `customfield_${12000 + i}`, name: `Field ${i}`, custom: true, schema: { type: 'string', custom: 'x:textfield' }, clauseNames: [`cf[${12000 + i}]`] }));
    const site = smallSite(clock, many);
    const q = queueSim(clock);
    // one field's contexts (2 points) an hour once projects and fields are read
    const deps: ConsumerDeps = { store, fetch: site.fetch, runners: SMALL_RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t), hourlySharePoints: 2 };
    await q.enqueue({ runId: 'r6' });
    let n = 0;
    for (let e = q.next(); e !== null; e = q.next()) {
      await runCrawlEvent(e, deps);
      expect(++n).toBeLessThan(400);
    }
    const st = await store.getCurrent();
    expect(st?.state).toBe('done');
    expect(st?.stages.contexts.status).toBe('done');
    expect(clock.t - start).toBeGreaterThan((MAX_WAITS + 2) * HOUR);
    expect((await store.readSnapshot())?.contexts).toHaveLength(40);
  });
});

describe('the share wait record and line', () => {
  it('nextShareWait keeps the run\'s count of waits Jira asked for, and counts a wait at a checkpoint for the waited line', () => {
    const until = new Date('2026-12-22T10:01:00.000Z');
    const prior = { runId: 'r1', stage: 'contexts' as Stage, cursor: '7', until: '2026-12-22T09:01:00.000Z', quota: true, pool: 'global' as const, waits: 3, sameCursorWaits: 2, stageWaits: 2, checkpointWaits: 1 };
    expect(nextShareWait(prior, 'r1', 'contexts', '12', until)).toEqual({
      runId: 'r1', stage: 'contexts', cursor: '12', until: until.toISOString(), quota: true, pool: null, waits: 3, sameCursorWaits: 0, stageWaits: 3, checkpointWaits: 2, share: true,
      // the prior record has no counts by kind: its one wait at a checkpoint is read as its own kind (Jira's quota)
      checkpointWaitKinds: { share: 1, quota: 1, asked: 0 },
    });
    // another run's record counts for nothing
    expect(nextShareWait({ ...prior, runId: 'r0' }, 'r1', 'boards', null, until)).toMatchObject({ waits: 0, sameCursorWaits: 0, stageWaits: 1, checkpointWaits: 0, checkpointWaitKinds: { share: 0, quota: 0, asked: 0 } });
  });

  it('the next hour, with the margin, and the hour names', () => {
    expect(shareResumeTime(new Date('2026-12-22T09:20:13.000Z')).toISOString()).toBe('2026-12-22T10:01:00.000Z');
    expect(shareResumeTime(new Date('2026-12-22T23:59:59.000Z')).toISOString()).toBe('2026-12-23T00:01:00.000Z');
    expect(utcHourOf(new Date('2026-12-22T09:59:59.999Z'))).toBe('2026-12-22T09');
    expect(HOURLY_SHARE_POINTS * 4).toBeLessThan(APP_HOURLY_POOL_POINTS);
  });
});

describe('points of identity and permission reads', () => {
  it('count 2 per object, as Jira charges them; other reads 1 per object', () => {
    const perms = { permissions: { ADMINISTER_PROJECTS: { id: '23', key: 'ADMINISTER_PROJECTS', havePermission: true } } };
    expect(callPoints(perms, '/rest/api/3/mypermissions?projectId=10039&permissions=ADMINISTER_PROJECTS')).toBe(3);
    expect(callPoints([{}, {}], '/rest/api/3/users/search?maxResults=2')).toBe(5);
    expect(callPoints({ values: [{}, {}, {}] }, '/rest/api/3/group/bulk')).toBe(7);
    // not a permission read: as before
    expect(callPoints(perms, '/rest/api/3/project/10039')).toBe(2);
    expect(callPoints({ values: [{}, {}, {}] }, '/rest/api/3/fieldconfiguration')).toBe(4);
    expect(callPoints(perms)).toBe(2);
  });
});
