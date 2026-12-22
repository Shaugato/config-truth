// The lines a stage keeps after waiting for Jira (src/crawl/long-wait.ts) say only what the crawl knows:
// - "read across a wait ... from different times" only when the stage kept records it read before a wait, i.e. some
//   wait of it came at a checkpoint. A stage that waited before its first checkpoint starts over and keeps only what
//   it read after the wait.
// - A stop after waits in a row at one place says that Jira stopped the stage again each time before its next
//   checkpoint, not that it "read nothing new" (it did read; it kept nothing).
// - A stage that failed (after its waits, or for any other reason) keeps neither line: its stored records are removed,
//   so there is nothing left that was read across a wait, and the crawl does not go on.
import { describe, expect, it } from 'vitest';
import type { ConsumerDeps, CrawlEvent } from '../../src/crawl/consumer';
import { markRunFailed, runCrawlEvent } from '../../src/crawl/consumer';
import { contextsStage } from '../../src/crawl/contexts';
import { fieldsStage } from '../../src/crawl/fields';
import { MAX_SAME_CURSOR_WAITS, checkpointWaitsOf, dropWaitLines, nextCrawlWait, showWaited, stoppedAfterWaitsError, waitedWarning } from '../../src/crawl/long-wait';
import { projectsStage } from '../../src/crawl/projects';
import type { StageRunner } from '../../src/crawl/stage';
import type { JiraFetch, JiraLongWait, JiraResponse } from '../../src/jira/fetch';
import type { CrawlStatus, StageMeta } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import type { CrawlWait } from '../../src/store/snapshot-store';
import { SnapshotStore } from '../../src/store/snapshot-store';

function answer(status: number, body: unknown, headers: Record<string, string> = {}): JiraResponse {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { status, headers: { get: (n) => lower.get(n.toLowerCase()) ?? null }, text: async () => JSON.stringify(body) };
}
const QUOTA = () => answer(429, { errorMessages: ['Rate limit exceeded.'] }, { 'RateLimit-Reason': 'jira-quota-tenant-based' });

function running(runId: string, at: number): CrawlStatus {
  return { runId, startedAt: new Date(at).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
}

function queueSim(clock: { t: number }) {
  const queue: { event: CrawlEvent; due: number; seq: number }[] = [];
  let seq = 0;
  const enqueue: ConsumerDeps['enqueue'] = async (event, options) => {
    queue.push({ event: { ...event }, due: clock.t + (options?.delayInSeconds ?? 0) * 1000, seq: seq++ });
  };
  const next = (): CrawlEvent | null => {
    if (queue.length === 0) return null;
    queue.sort((a, b) => a.due - b.due || a.seq - b.seq);
    const item = queue.shift()!;
    clock.t = Math.max(clock.t, item.due);
    return item.event;
  };
  return { enqueue, next };
}

const PROJECT = { id: '10036', key: 'APPS', name: 'Harbour Apps', projectTypeKey: 'software', simplified: false };
const NAMES = ['Severity', 'Customer impact', 'Affected service', 'Effort points', 'Target release date', 'Root cause'];
const FIELDS = NAMES.map((name, i) => ({ id: `customfield_${10114 + i}`, key: `customfield_${10114 + i}`, name, custom: true, schema: { type: 'string', custom: 'x:textfield' }, clauseNames: [`cf[${10114 + i}]`] }));

/** projects, fields and each field's one context; `refuse(path)` answers Jira's quota 429 instead. */
function site(clock: { t: number }, refuse: (path: string) => boolean) {
  const calls: string[] = [];
  const fetch: JiraFetch = async (path) => {
    clock.t += 100;
    calls.push(path);
    if (refuse(path)) return QUOTA();
    if (path.startsWith('/rest/api/3/project/search')) return answer(200, { startAt: 0, maxResults: 100, total: 1, isLast: true, values: [PROJECT] });
    if (path.startsWith('/rest/api/3/field/search')) return answer(200, { startAt: 0, maxResults: 50, total: FIELDS.length, isLast: true, values: FIELDS });
    if (path === '/rest/api/3/field') return answer(200, FIELDS);
    const m = /^\/rest\/api\/3\/field\/(customfield_\d+)\/context/.exec(path);
    if (m) return answer(200, { startAt: 0, maxResults: 50, total: 1, isLast: true, values: [{ id: `1${m[1]!.slice(12)}`, name: 'Default', isGlobalContext: true, isAnyIssueType: true }] });
    return answer(404, {});
  };
  return { fetch, calls };
}

const RUNNERS: readonly StageRunner[] = [projectsStage, fieldsStage, contextsStage];
const DIFFERENT_TIMES = /^contexts: read across /;
/** a line about reading across a wait, or about waiting */
const WAIT_LINE = /^contexts: (read across |waiting: )/;

async function runAll(deps: ConsumerDeps, q: ReturnType<typeof queueSim>, max = 80): Promise<void> {
  let n = 0;
  for (let e = q.next(); e !== null; e = q.next()) {
    await runCrawlEvent(e, deps);
    if (++n > max) throw new Error('the chain did not end');
  }
}

describe('the waited line', () => {
  it('a stage that waited before its first checkpoint starts over and gets no "read across a wait" line', async () => {
    const clock = { t: Date.parse('2026-12-22T09:30:00.000Z') };
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(running('r-start', clock.t));
    // the first field's contexts get the quota answer until the reset
    const s = site(clock, (p) => p.startsWith('/rest/api/3/field/customfield_10114/context') && clock.t < Date.parse('2026-12-22T10:00:00.000Z'));
    const q = queueSim(clock);
    await q.enqueue({ runId: 'r-start' });
    await runAll({ store, fetch: s.fetch, runners: RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t) }, q);
    const st = await store.getCurrent();
    expect(st?.state).toBe('done');
    expect(st?.stages.contexts.warnings.filter((w) => DIFFERENT_TIMES.test(w) || w.includes(': waiting: '))).toEqual([]);
  });

  it('a stage that waited at a checkpoint says so, counting only the waits that came at a checkpoint', async () => {
    const clock = { t: Date.parse('2026-12-22T09:30:00.000Z') };
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(running('r-mid', clock.t));
    // field 1 is refused until 10:00 (a wait before any checkpoint); field 4 until 11:00 (a wait at a checkpoint)
    const s = site(clock, (p) =>
      (p.startsWith('/rest/api/3/field/customfield_10114/context') && clock.t < Date.parse('2026-12-22T10:00:00.000Z')) ||
      (p.startsWith('/rest/api/3/field/customfield_10117/context') && clock.t < Date.parse('2026-12-22T11:00:00.000Z')));
    const q = queueSim(clock);
    await q.enqueue({ runId: 'r-mid' });
    // a checkpoint after every field
    await runAll({ store, fetch: s.fetch, runners: RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t), checkpointPoints: 2 }, q);
    const st = await store.getCurrent();
    expect(st?.state).toBe('done');
    expect(st?.stages.contexts.warnings.filter((w) => DIFFERENT_TIMES.test(w))).toEqual([waitedWarning('contexts', 1, { share: 0, quota: 1, asked: 0 })]);
  });

  it('showWaited with no wait at a checkpoint drops the waiting line and adds nothing', () => {
    const meta: StageMeta = { ...emptySnapshot('r', '').stages.projects, warnings: ['projects: waiting: Jira’s hourly limit ...', 'projects: 2 projects could not be read'] };
    showWaited(meta, 0, { share: 0, quota: 1, asked: 0 });
    expect(meta.warnings).toEqual(['projects: 2 projects could not be read']);
    showWaited(meta, 2, { share: 0, quota: 0, asked: 2 });
    expect(meta.warnings).toEqual(['projects: 2 projects could not be read', 'projects: read across 2 waits for Jira, which asked the app to wait, so what it read before and after a wait is from different times']);
  });

  it('nextCrawlWait counts the waits at a checkpoint per stage; a record without the count is read from its cursor', () => {
    const wait: JiraLongWait = { until: new Date('2026-12-22T10:00:00.000Z'), quota: true, pool: 'tenant' };
    const w1 = nextCrawlWait(null, 'r', 'contexts', null, wait);
    expect(checkpointWaitsOf(w1)).toBe(0);
    const w2 = nextCrawlWait(w1, 'r', 'contexts', '3', wait);
    expect(checkpointWaitsOf(w2)).toBe(1);
    const w3 = nextCrawlWait(w2, 'r', 'contexts', '3', wait);
    expect(checkpointWaitsOf(w3)).toBe(2);
    // another stage counts from 0
    expect(checkpointWaitsOf(nextCrawlWait(w3, 'r', 'fieldConfigs', null, wait))).toBe(0);
    // a record an earlier version wrote
    const legacy: CrawlWait = { runId: 'r', stage: 'contexts', cursor: '3', until: '2026-12-22T10:01:00.000Z', quota: true, pool: null, waits: 2, sameCursorWaits: 1, stageWaits: 2 };
    expect(checkpointWaitsOf(legacy)).toBe(2);
    expect(checkpointWaitsOf({ ...legacy, cursor: null })).toBe(0);
  });
});

describe('the stop after waits in a row at one place', () => {
  it(`at a checkpoint: "${MAX_SAME_CURSOR_WAITS} times in a row at the same checkpoint", not "read nothing new"`, async () => {
    const clock = { t: Date.parse('2026-12-22T09:30:00.000Z') };
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(running('r-stuck', clock.t));
    // field 3 always gets the quota answer; fields 1 and 2 are read (and checkpointed) first
    const s = site(clock, (p) => p.startsWith('/rest/api/3/field/customfield_10116/context'));
    const q = queueSim(clock);
    await q.enqueue({ runId: 'r-stuck' });
    await runAll({ store, fetch: s.fetch, runners: RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t), checkpointPoints: 2 }, q);
    const st = await store.getCurrent();
    expect(st?.stages.contexts.status).toBe('failed');
    expect(st?.stages.contexts.error).toMatch(new RegExp(`^Jira’s hourly limit on this app’s calls is used up, so the crawl stopped \\(it waited ${MAX_SAME_CURSOR_WAITS} times in a row at the same checkpoint of this stage, and each time Jira stopped it again before the stage reached its next checkpoint\\)\\. Start a new crawl after \\d\\d:\\d\\d UTC$`));
    expect(st?.stages.contexts.error).not.toContain('read nothing new');
  });

  it('a stage that stops for good after waits keeps no line about reading across a wait: its records were removed', async () => {
    const clock = { t: Date.parse('2026-12-22T09:30:00.000Z') };
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(running('r-stuck', clock.t));
    const s = site(clock, (p) => p.startsWith('/rest/api/3/field/customfield_10116/context'));
    const q = queueSim(clock);
    await q.enqueue({ runId: 'r-stuck' });
    await runAll({ store, fetch: s.fetch, runners: RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t), checkpointPoints: 2 }, q);
    const st = await store.getCurrent();
    expect(st?.state).toBe('done');
    expect((await store.getLatest())?.runId).toBe('r-stuck');
    const meta = st!.stages.contexts;
    expect(meta.status).toBe('failed');
    expect(meta.count).toBe(0);
    expect(await store.readArray('r-stuck', 'contexts')).toEqual([]);
    expect(meta.warnings.filter((w) => WAIT_LINE.test(w))).toEqual([]);
    expect(meta.error).toContain('so the crawl stopped');
  });

  it('the three forms of the stop text', () => {
    const wait: JiraLongWait = { until: new Date('2026-12-22T10:00:00.000Z'), quota: true, pool: 'tenant' };
    const at = new Date('2026-12-22T09:30:00.000Z');
    expect(stoppedAfterWaitsError(wait, at, { waits: 3, sameCursor: true, atStart: true })).toContain('it waited 3 times in a row at the start of this stage, and each time Jira stopped it again before the stage reached its first checkpoint');
    expect(stoppedAfterWaitsError(wait, at, { waits: 3, sameCursor: true })).toContain('it waited 3 times in a row at the same checkpoint of this stage, and each time Jira stopped it again before the stage reached its next checkpoint');
    expect(stoppedAfterWaitsError(wait, at, { waits: 24, sameCursor: false })).toContain('it had waited 24 times without finishing');
  });
});

describe('a failed stage keeps no waiting or waited line', () => {
  it('a stage that fails for another reason after a wait drops its "read across a wait" line with its records', async () => {
    const clock = { t: Date.parse('2026-12-22T09:30:00.000Z') };
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(running('r-broke', clock.t));
    // field 3 is refused until 10:00 (a wait at a checkpoint); after the wake the stage fails for another reason
    const reset = Date.parse('2026-12-22T10:00:00.000Z');
    const s = site(clock, (p) => p.startsWith('/rest/api/3/field/customfield_10116/context') && clock.t < reset);
    const breaking: StageRunner = {
      ...contextsStage,
      run: async (ctx) => {
        if (clock.t >= reset) throw new Error('the stored contexts could not be read');
        return contextsStage.run(ctx);
      },
    };
    const q = queueSim(clock);
    await q.enqueue({ runId: 'r-broke' });
    await runAll({ store, fetch: s.fetch, runners: [projectsStage, fieldsStage, breaking], enqueue: q.enqueue, now: () => new Date(clock.t), checkpointPoints: 2 }, q);
    const st = await store.getCurrent();
    const meta = st!.stages.contexts;
    expect(meta.status).toBe('failed');
    expect(meta.error).toContain('the stored contexts could not be read');
    expect(await store.readArray('r-broke', 'contexts')).toEqual([]);
    expect(meta.warnings.filter((w) => WAIT_LINE.test(w))).toEqual([]);
  });

  it('a run marked failed while a stage waits drops the stage\'s waiting line (the crawl does not go on)', async () => {
    const store = new SnapshotStore(memoryKvs());
    const status = running('r-lost', Date.parse('2026-12-22T09:30:00.000Z'));
    status.stages.projects.status = 'done';
    status.stages.fields.status = 'done';
    status.stages.contexts.status = 'running';
    status.stages.contexts.warnings = [
      'contexts: read across a wait for Jira’s hourly limit on this app’s calls, so what it read before and after the wait is from different times',
      'contexts: waiting: Jira’s hourly limit on this app’s calls is used up; the crawl goes on from this stage\'s last checkpoint after 10:01 UTC',
      'contexts: 1 field could not be read',
    ];
    await store.setCurrent(status);
    expect(await markRunFailed(store, 'r-lost', new Error('queue push refused'), new Date('2026-12-22T09:45:00.000Z'))).toBe(true);
    const meta = (await store.getCurrent())!.stages.contexts;
    expect(meta.status).toBe('failed');
    expect(meta.warnings).toEqual(['contexts: 1 field could not be read']);
  });

  it('dropWaitLines keeps every other line, including another stage\'s', () => {
    const meta: StageMeta = {
      ...emptySnapshot('r', '').stages.contexts,
      warnings: ['contexts: waiting: x', 'contexts: read across 2 waits for y', 'fields: read across a wait for z', 'contexts: 2 fields could not be read'],
    };
    dropWaitLines(meta);
    expect(meta.warnings).toEqual(['fields: read across a wait for z', 'contexts: 2 fields could not be read']);
  });
});
