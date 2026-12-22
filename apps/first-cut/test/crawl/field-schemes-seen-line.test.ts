// A fieldSchemes stage that listed a field scheme and then did not finish keeps a line saying the site runs field
// schemes (src/crawl/field-schemes.ts SCHEMES_SEEN_LINE, a stop line: src/crawl/stage.ts StageContext.stopLine), so
// the engine does not judge the published snapshot as if contexts decided where each field is available
// (src/impact/schemes-site.ts schemesUnreadOnSchemesSite). The line:
// - stays when the stage fails for any reason, and when the crawl stops for good after waiting for Jira (a first crawl
//   stopped by the hourly limit is published with every later stage skipped, so fieldConfigs never writes its marker);
// - stays through a wait for Jira even when, after the wake, the list call itself is refused again;
// - is removed when the stage finishes, and never written on a site whose scheme list answers 404.
// A crawl event Forge delivers again after it stopped the invocation (src/crawl-retry.ts) drops the stopped stage's
// waiting and waited lines, as a failed stage does in the consumer: the crawl does not go on.
import { describe, expect, it } from 'vitest';
import type { ConsumerDeps, CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { contextsStage } from '../../src/crawl/contexts';
import { SCHEMES_SEEN_LINE, fieldSchemesStage } from '../../src/crawl/field-schemes';
import { fieldsStage } from '../../src/crawl/fields';
import { waitedWarning, waitingWarning } from '../../src/crawl/long-wait';
import { projectsStage } from '../../src/crawl/projects';
import type { StageRunner } from '../../src/crawl/stage';
import { handleRetriedCrawlEvent } from '../../src/crawl-retry';
import { fieldModelOf } from '../../src/impact/field-model';
import { FIELD_SCHEMES_SEEN_WARNING_START, schemesUnreadOnSchemesSite } from '../../src/impact/schemes-site';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { CrawlStatus } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';

function answer(status: number, body: unknown, headers: Record<string, string> = {}): JiraResponse {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { status, headers: { get: (n) => lower.get(n.toLowerCase()) ?? null }, text: async () => JSON.stringify(body) };
}
const QUOTA = () => answer(429, { errorMessages: ['Rate limit exceeded.'] }, { 'RateLimit-Reason': 'jira-quota-tenant-based' });
const page = (values: unknown[], isLast = true, startAt = 0, total = startAt + values.length) => answer(200, { startAt, maxResults: 100, total, isLast, values });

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

const LIST = '/rest/api/3/config/fieldschemes';
const PROJECT = { id: '10036', key: 'APPS', name: 'Harbour Apps', projectTypeKey: 'software', simplified: false };
const NAMES = ['Severity', 'Customer impact', 'Affected service', 'Effort points', 'Target release date', 'Root cause'];
const FIELDS = NAMES.map((name, i) => ({ id: `customfield_${10114 + i}`, key: `customfield_${10114 + i}`, name, custom: true, schema: { type: 'string', custom: 'x:textfield' }, clauseNames: [`cf[${10114 + i}]`] }));
const removable = (fieldId: string) => ({ fieldId, allowedOperations: ['ADD', 'REMOVE', 'CHANGE_REQUIRED'], parameters: { isRequired: fieldId === 'customfield_10114' } });

/**
 * A field-schemes site: one project (APPS) on scheme 36, which holds the six fields; the default scheme 1 has no project.
 * `answerOf(path)` may answer first (a refusal); `listPages` splits the scheme list over two pages.
 */
function site(clock: { t: number }, answerOf: (path: string) => JiraResponse | null, opts: { listPages?: 2; noSchemes?: boolean } = {}) {
  const calls: string[] = [];
  const fetch: JiraFetch = async (path) => {
    clock.t += 100;
    calls.push(path);
    const first = answerOf(path);
    if (first) return first;
    const url = new URL(path, 'https://example.com');
    const p = url.pathname;
    if (p === '/rest/api/3/project/search') return page([PROJECT]);
    if (p === '/rest/api/3/field/search') return answer(200, { startAt: 0, maxResults: 50, total: FIELDS.length, isLast: true, values: FIELDS });
    if (p === '/rest/api/3/field') return answer(200, FIELDS);
    const m = /^\/rest\/api\/3\/field\/(customfield_\d+)\/context$/.exec(p);
    if (m) return page([{ id: `1${m[1]!.slice(12)}`, name: 'Default', isGlobalContext: true, isAnyIssueType: true }]);
    if (p === LIST) {
      if (opts.noSchemes) return answer(404, {});
      const all = [{ id: 1, name: 'Default Field Scheme', isDefault: true }, { id: 36, name: 'Apps field scheme', isDefault: false }];
      if (opts.listPages !== 2) return page(all);
      return Number(url.searchParams.get('startAt') ?? 0) === 0 ? page(all.slice(0, 1), false, 0, 2) : page(all.slice(1), true, 1, 2);
    }
    if (p === '/rest/api/3/issuetype') return answer(200, []);
    if (p.startsWith('/rest/api/3/issuetypescheme/')) return page([]);
    if (p === `${LIST}/1/projects` || p === `${LIST}/1/fields`) return page([]);
    if (p === `${LIST}/36/projects`) return page([{ id: '10036', key: 'APPS', deleted: false }]);
    if (p === `${LIST}/36/fields`) return page(FIELDS.map((f) => removable(f.id)));
    return answer(404, {});
  };
  return { fetch, calls };
}

const RUNNERS: readonly StageRunner[] = [projectsStage, fieldsStage, contextsStage, fieldSchemesStage];
const START = Date.parse('2026-12-22T09:30:00.000Z');

async function crawl(fetch: JiraFetch, clock: { t: number }, runId: string): Promise<SnapshotStore> {
  const store = new SnapshotStore(memoryKvs());
  await store.setCurrent(running(runId, clock.t));
  const q = queueSim(clock);
  await q.enqueue({ runId });
  const deps: ConsumerDeps = { store, fetch, runners: RUNNERS, enqueue: q.enqueue, now: () => new Date(clock.t) };
  let n = 0;
  for (let e = q.next(); e !== null; e = q.next()) {
    await runCrawlEvent(e, deps);
    if (++n > 60) throw new Error('the chain did not end');
  }
  return store;
}

const seenLines = (warnings: readonly string[]) => warnings.filter((w) => w.startsWith(FIELD_SCHEMES_SEEN_WARNING_START));

describe('the fieldSchemes stage\'s line that the site runs field schemes', () => {
  it('the line starts with the text the engine reads', () => {
    expect(SCHEMES_SEEN_LINE.startsWith(FIELD_SCHEMES_SEEN_WARNING_START)).toBe(true);
  });

  it('a stage that fails after listing the schemes keeps the line; the published snapshot reads as a field-schemes site not read', async () => {
    const clock = { t: START };
    const s = site(clock, (p) => (p.startsWith(`${LIST}/36/fields`) ? answer(400, { errorMessages: ['bad'] }) : null));
    const store = await crawl(s.fetch, clock, 'r-fail');
    expect((await store.getCurrent())?.state).toBe('done');
    const snap = await store.readSnapshot();
    expect(snap?.stages.fieldSchemes.status).toBe('failed');
    expect(seenLines(snap?.stages.fieldSchemes.warnings ?? [])).toEqual([SCHEMES_SEEN_LINE]);
    expect(fieldModelOf(snap!)).toBe('unknown');
    expect(schemesUnreadOnSchemesSite(snap!)).toBe(true);
  });

  it('a first crawl stopped for good by the hourly limit in this stage is published with the line, and no waiting line', async () => {
    const clock = { t: START };
    const s = site(clock, (p) => (p.startsWith(`${LIST}/36/fields`) ? QUOTA() : null));
    const store = await crawl(s.fetch, clock, 'r-quota');
    const snap = await store.readSnapshot();
    expect(snap?.runId).toBe('r-quota');
    const meta = snap!.stages.fieldSchemes;
    expect(meta.status).toBe('failed');
    expect(meta.error).toMatch(/hourly limit/);
    expect(seenLines(meta.warnings)).toEqual([SCHEMES_SEEN_LINE]);
    expect(meta.warnings.filter((w) => /^fieldSchemes: (waiting: |read across )/.test(w))).toEqual([]);
    expect(schemesUnreadOnSchemesSite(snap!)).toBe(true);
  });

  it('kept through a wait: after the wake the list call itself is refused until the crawl stops, and the line is still there', async () => {
    const clock = { t: START };
    let listed = 0;
    const s = site(clock, (p) => {
      if (p.startsWith(`${LIST}/36/fields`)) return QUOTA();
      // the first list call answers; every later one gets the quota answer
      if (new URL(p, 'https://example.com').pathname === LIST && listed++ > 0) return QUOTA();
      return null;
    });
    const store = await crawl(s.fetch, clock, 'r-relist');
    const snap = await store.readSnapshot();
    expect(listed).toBeGreaterThan(1);
    expect(snap?.stages.fieldSchemes.status).toBe('failed');
    expect(seenLines(snap?.stages.fieldSchemes.warnings ?? [])).toEqual([SCHEMES_SEEN_LINE]);
    expect(schemesUnreadOnSchemesSite(snap!)).toBe(true);
  });

  it('a list whose first page named a scheme and whose second page fails keeps the line', async () => {
    const clock = { t: START };
    const s = site(clock, (p) => {
      const url = new URL(p, 'https://example.com');
      return url.pathname === LIST && Number(url.searchParams.get('startAt') ?? 0) > 0 ? answer(400, { errorMessages: ['bad'] }) : null;
    }, { listPages: 2 });
    const store = await crawl(s.fetch, clock, 'r-page2');
    const snap = await store.readSnapshot();
    expect(snap?.stages.fieldSchemes.status).toBe('failed');
    expect(seenLines(snap?.stages.fieldSchemes.warnings ?? [])).toEqual([SCHEMES_SEEN_LINE]);
  });

  it('a stage that finishes, after a wait or not, keeps no such line', async () => {
    const clock = { t: START };
    // refused until the next hour: the stage waits once, then finishes
    const s = site(clock, (p) => (p.startsWith(`${LIST}/36/fields`) && clock.t < Date.parse('2026-12-22T10:00:00.000Z') ? QUOTA() : null));
    const store = await crawl(s.fetch, clock, 'r-done');
    const snap = await store.readSnapshot();
    expect(snap?.stages.fieldSchemes.status).toBe('done');
    expect(seenLines(snap?.stages.fieldSchemes.warnings ?? [])).toEqual([]);
    expect(fieldModelOf(snap!)).toBe('fieldSchemes');

    const clock2 = { t: START };
    const plain = await crawl(site(clock2, () => null).fetch, clock2, 'r-plain');
    expect(seenLines((await plain.readSnapshot())?.stages.fieldSchemes.warnings ?? [])).toEqual([]);
  });

  it('a site whose scheme list answers 404 (field configurations) gets no such line', async () => {
    const clock = { t: START };
    const store = await crawl(site(clock, () => null, { noSchemes: true }).fetch, clock, 'r-404');
    const snap = await store.readSnapshot();
    expect(snap?.stages.fieldSchemes.status).toBe('skipped');
    expect(seenLines(snap?.stages.fieldSchemes.warnings ?? [])).toEqual([]);
    expect(fieldModelOf(snap!)).toBe('fieldConfigurations');
  });
});

describe('a crawl event Forge delivers again after it stopped the invocation', () => {
  it('the stopped stage loses its waiting and waited lines and keeps the others', async () => {
    const store = new SnapshotStore(memoryKvs());
    const t0 = Date.parse('2026-12-22T10:01:00.000Z');
    const status = running('r-killed', t0);
    for (const s of STAGES) {
      if (s === 'contexts') break;
      status.stages[s] = { ...status.stages[s], status: 'done', startedAt: new Date(t0).toISOString(), finishedAt: new Date(t0).toISOString() };
    }
    const wait = { until: new Date('2026-12-22T11:00:00.000Z'), quota: true, pool: 'tenant' as const };
    const other = 'contexts: 2 fields could not be read';
    status.stages.contexts = {
      ...status.stages.contexts,
      status: 'running',
      startedAt: new Date(t0).toISOString(),
      warnings: [other, waitedWarning('contexts', 1, { share: 0, quota: 1, asked: 0 }), waitingWarning('contexts', wait, wait.until, new Date(t0))],
    };
    await store.setCurrent(status);
    const out = await handleRetriedCrawlEvent({ runId: 'r-killed', stage: 'contexts', cursor: '3' }, { retryCount: 1, retryReason: 'FUNCTION_TIME_OUT' }, store, new Date(t0 + 1000), () => undefined);
    expect(out).toBe('marked-failed');
    const st = await store.getCurrent();
    expect(st?.stages.contexts.status).toBe('failed');
    expect(st?.stages.contexts.warnings).toEqual([other]);
  });
});
