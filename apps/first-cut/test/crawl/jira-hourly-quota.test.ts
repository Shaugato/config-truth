// Jira's hourly app quota (a 429 whose RateLimit-Reason starts with jira-quota, or any 429 with a Retry-After over a
// minute) refuses every call of the app until the time it names. The crawl makes no retry on it and starts no later
// stage: each would only wait and be refused again. The run waits and goes on from the stage's last checkpoint
// (test/crawl/quota-wait-resume.test.ts); only once it has waited as often as it may does it stop, and a run stopped
// this way never replaces the stored snapshot, and the stage that got the answer says when a new crawl can work.
import { describe, expect, it } from 'vitest';
import type { CrawlEvent } from '../../src/crawl/consumer';
import { longWaitStageError, runCrawlEvent } from '../../src/crawl/consumer';
import { fieldConfigsStage } from '../../src/crawl/field-configs';
import { MAX_WAITS } from '../../src/crawl/long-wait';
import { STAGE_RUNNERS } from '../../src/crawl/registry';
import { JiraHttpError, JiraLongWaitError, jiraJson, jiraLongWaitOf } from '../../src/jira/fetch';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { CrawlStatus, ProjectRec, Stage } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';
import { fakeCtx } from './fake-ctx';

const NOW = Date.parse('2026-12-22T00:10:00.000Z');

function answer(status: number, body: unknown, headers: Record<string, string> = {}): JiraResponse {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { status, headers: { get: (n) => lower.get(n.toLowerCase()) ?? null }, text: async () => JSON.stringify(body) };
}

const QUOTA_HEADERS = { 'Retry-After': '1800', 'RateLimit-Reason': 'jira-quota-tenant-based' };
const quota = () => answer(429, { errorMessages: ['Rate limit exceeded.'] }, QUOTA_HEADERS);

describe('jiraJson on a long wait', () => {
  it('a quota 429 is sent once, with no wait, and throws JiraLongWaitError naming the time', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const fetch: JiraFetch = async () => {
      calls += 1;
      return quota();
    };
    const err = await jiraJson(fetch, '/rest/api/3/field/customfield_10114/context', {}, { sleep: async (ms) => void sleeps.push(ms), now: () => NOW }).catch((e: unknown) => e);
    expect(calls).toBe(1);
    expect(sleeps).toEqual([]);
    expect(err).toBeInstanceOf(JiraLongWaitError);
    expect(err).toBeInstanceOf(JiraHttpError);
    const e = err as JiraLongWaitError;
    expect(e.status).toBe(429);
    expect(e.wait).toEqual({ until: new Date('2026-12-22T00:40:00.000Z'), quota: true, pool: 'tenant' });
    expect(e.message).toBe('Jira’s hourly limit on this app’s calls is used up: Jira answered 429 for /rest/api/3/field/customfield_10114/context and asks for no call before 00:40 UTC');
  });

  it('a quota 429 without Retry-After waits for the next full UTC hour; a 429 with Retry-After over 60 s is a long wait too', () => {
    const at = new Date(NOW);
    expect(jiraLongWaitOf(answer(429, {}, { 'RateLimit-Reason': 'jira-quota-global-based' }), at)).toEqual({ until: new Date('2026-12-22T01:00:00.000Z'), quota: true });
    expect(jiraLongWaitOf(answer(429, {}, { 'Retry-After': '120' }), at)).toEqual({ until: new Date('2026-12-22T00:12:00.000Z'), quota: false });
    expect(jiraLongWaitOf(answer(429, {}, { 'Retry-After': '5' }), at)).toBeNull();
    expect(jiraLongWaitOf(answer(503, {}, QUOTA_HEADERS), at)).toBeNull();
  });

  it('a short burst 429 is still retried after its Retry-After, and a quota 429 on a retry stops the retries', async () => {
    const answers = [answer(429, {}, { 'Retry-After': '2' }), quota()];
    const sleeps: number[] = [];
    let calls = 0;
    const fetch: JiraFetch = async () => answers[Math.min(calls++, answers.length - 1)]!;
    await expect(jiraJson(fetch, '/rest/api/3/project/search', {}, { sleep: async (ms) => void sleeps.push(ms), now: () => NOW })).rejects.toBeInstanceOf(JiraLongWaitError);
    expect(sleeps).toEqual([2000]);
    expect(calls).toBe(2);
  });

  it('the field-configs stage does not read a quota 429 on its field-schemes probe as "no field schemes"', async () => {
    const f = fakeCtx(async () => quota());
    await expect(fieldConfigsStage.run(f.ctx)).rejects.toBeInstanceOf(JiraLongWaitError);
    expect(f.logs.some((l) => l.includes('reading the legacy field configurations'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The whole chain, with the real stage runners: projects and fields answer, every later call gets the quota 429.
// ---------------------------------------------------------------------------------------------------------------------

const PROJECT = { id: '10036', key: 'APPS', name: 'Harbour Apps', projectTypeKey: 'software', simplified: false };
const SEVERITY = { id: 'customfield_10114', key: 'customfield_10114', name: 'Severity', custom: true, schema: { type: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select', customId: 10114 }, clauseNames: ['cf[10114]', 'Severity'] };

function siteOverQuota() {
  const refused: string[] = [];
  const fetch: JiraFetch = async (path) => {
    if (path.startsWith('/rest/api/3/project/search')) return answer(200, { startAt: 0, maxResults: 100, total: 1, isLast: true, values: [PROJECT] });
    if (path.startsWith('/rest/api/3/field/search')) return answer(200, { startAt: 0, maxResults: 50, total: 1, isLast: true, values: [SEVERITY] });
    if (path === '/rest/api/3/field') return answer(200, [SEVERITY, { id: 'project', key: 'project', name: 'Project', custom: false, clauseNames: ['project'] }]);
    refused.push(path);
    return quota();
  };
  return { fetch, refused };
}

function running(runId: string): CrawlStatus {
  return { runId, startedAt: new Date(NOW).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
}

async function harness(withStoredSnapshot: boolean, waitsSpent = true) {
  const kvs = memoryKvs();
  const store = new SnapshotStore(kvs);
  // the run has waited as often as it may, so this quota answer stops it (before that, it waits: see below)
  if (waitsSpent) await store.setCrawlWait({ runId: 'r-new', stage: 'contexts', cursor: null, until: '2026-12-21T23:01:00.000Z', quota: true, pool: 'tenant', waits: MAX_WAITS, sameCursorWaits: 1, stageWaits: MAX_WAITS });
  const site = siteOverQuota();
  const events: CrawlEvent[] = [];
  const logs: string[] = [];
  if (withStoredSnapshot) {
    const old: ProjectRec[] = [{ id: '10036', key: 'APPS', name: 'Harbour Apps', typeKey: 'software', simplified: false }];
    await store.writeArray('r-old', 'projects', old);
    const done = running('r-old');
    for (const s of STAGES) done.stages[s].status = 'done';
    await store.setRunStatus({ ...done, state: 'done', finishedAt: '2026-12-21T23:00:00.000Z' });
    await store.setLatest('r-old', '2026-12-21T23:00:00.000Z');
  }
  await store.setCurrent(running('r-new'));
  const deps = {
    store, fetch: site.fetch, runners: STAGE_RUNNERS, enqueue: async (e: CrawlEvent) => void events.push(e),
    now: () => new Date(NOW), budgetMs: 600_000, reserveMs: 0, log: (l: string) => void logs.push(l),
  };
  const result = await runCrawlEvent({ runId: 'r-new' }, deps);
  return { kvs, store, site, events, logs, result };
}

const AFTER_CONTEXTS = STAGES.slice(STAGES.indexOf('contexts') + 1);

describe('a crawl that runs into Jira\'s hourly app quota', () => {
  it('waits at the stage that got it, after one refused call: the stage stays running with a waiting line, nothing is skipped, and a wait event is pushed', async () => {
    const h = await harness(true, false);
    expect(h.result).toEqual({ ran: ['projects', 'fields', 'contexts'], handedOver: true });
    expect(h.site.refused).toEqual(['/rest/api/3/field/customfield_10114/context?startAt=0&maxResults=50']);
    expect(h.events).toEqual([{ runId: 'r-new', stage: 'contexts', cursor: 'wait:0:-' }]);
    const st = await h.store.getCurrent();
    expect(st?.state).toBe('running');
    expect(st?.stages.contexts.status).toBe('running');
    expect(st?.stages.contexts.error).toBeNull();
    // the first context read got the answer: the stage has no checkpoint, so it starts again after the wait
    expect(st?.stages.contexts.warnings).toEqual(['contexts: waiting: Jira’s hourly limit on this app’s calls is used up; the crawl starts this stage again after 00:41 UTC']);
    for (const s of AFTER_CONTEXTS) expect(st?.stages[s].status).toBe('pending');
    expect((await h.store.getLatest())?.runId).toBe('r-old');
  });

  it('once the run has waited MAX_WAITS times, stops at the stage that got it, after one refused call, and leaves the stored snapshot in place', async () => {
    const h = await harness(true);
    expect(h.result).toEqual({ ran: ['projects', 'fields', 'contexts'], handedOver: false });
    expect(h.events).toEqual([]);
    expect(h.site.refused).toEqual(['/rest/api/3/field/customfield_10114/context?startAt=0&maxResults=50']);

    const st = await h.store.getCurrent();
    expect(st?.state).toBe('failed');
    expect(st?.stages.projects.status).toBe('done');
    expect(st?.stages.fields.status).toBe('done');
    expect(st?.stages.contexts.status).toBe('failed');
    expect(st?.stages.contexts.error).toBe(`Jira’s hourly limit on this app’s calls is used up, so the crawl stopped (it had waited ${MAX_WAITS} times without finishing). Start a new crawl after 00:40 UTC`);
    expect(await h.store.getCrawlWait()).toBeNull();
    for (const s of AFTER_CONTEXTS) {
      expect(st?.stages[s].status).toBe('skipped');
      expect(st?.stages[s].warnings).toEqual([`${s}: not read because Jira’s hourly limit on this app’s calls is used up`]);
    }

    // the stored snapshot is still the latest, whole; the stopped run's keys are gone
    expect((await h.store.getLatest())?.runId).toBe('r-old');
    expect((await h.store.readSnapshot())?.projects.map((p) => p.key)).toEqual(['APPS']);
    expect([...h.kvs.map.keys()].filter((k) => k.startsWith('ct:snap:r-new:'))).toEqual([]);
    expect(h.logs).toContain('run r-new failed: the snapshot of run r-old stays');
  });

  it('with no snapshot stored yet, a stop after the waits publishes the stages read before it and skips the rest', async () => {
    const h = await harness(false);
    expect(h.site.refused).toHaveLength(1);
    const st = await h.store.getCurrent();
    expect(st?.state).toBe('done');
    expect((await h.store.getLatest())?.runId).toBe('r-new');
    const snap = await h.store.readSnapshot();
    if (!snap) throw new Error('no snapshot was published');
    expect(snap.fields.map((f) => f.id)).toEqual(['customfield_10114']);
    expect(snap.stages.contexts.status).toBe('failed');
    expect(AFTER_CONTEXTS.every((s: Stage) => snap.stages[s].status === 'skipped')).toBe(true);
  });

  it('a long wait that is not the quota says Jira asked the app to wait', () => {
    const e = new JiraLongWaitError('/rest/api/3/screens', '', { until: new Date('2026-12-22T00:12:00.000Z'), quota: false }, new Date(NOW));
    expect(longWaitStageError(e)).toBe('Jira asked the app to wait before calling again, so the crawl stopped. Start a new crawl after 00:12 UTC');
  });
});
