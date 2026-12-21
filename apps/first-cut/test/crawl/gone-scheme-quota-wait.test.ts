// fieldSchemes: a scheme left out on a 404 keeps the "in no field scheme" count from being claimed (checkConsistency's
// noneLeftOut), even when Jira's hourly limit stops the stage in its closing availability reads. The stored list no
// longer holds the left-out scheme, so the stage checkpoints before that closing check with a cursor that says a scheme
// was left out (`:gone`); a wait then goes on from that cursor, with the 404 warning kept.
import { describe, expect, it } from 'vitest';
import type { ConsumerDeps, CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { fieldSchemesStage } from '../../src/crawl/field-schemes';
import { fieldsStage } from '../../src/crawl/fields';
import { projectsStage } from '../../src/crawl/projects';
import type { StageRunner } from '../../src/crawl/stage';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { CrawlStatus } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';

function answer(status: number, body: unknown, headers: Record<string, string> = {}): JiraResponse {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { status, headers: { get: (n) => lower.get(n.toLowerCase()) ?? null }, text: async () => JSON.stringify(body) };
}
const QUOTA = () => answer(429, { errorMessages: ['Rate limit exceeded.'] }, { 'RateLimit-Reason': 'jira-quota-tenant-based' });
const page = (values: unknown[]) => answer(200, { startAt: 0, maxResults: 100, total: values.length, isLast: true, values });

const PROJECT = { id: '10036', key: 'APPS', name: 'Harbour Apps', projectTypeKey: 'software', simplified: false };
const NAMES = ['Severity', 'Customer impact', 'Affected service', 'Effort points', 'Target release date', 'Root cause'];
const FIELDS = NAMES.map((name, i) => ({ id: `customfield_${10114 + i}`, key: `customfield_${10114 + i}`, name, custom: true, schema: { type: 'string', custom: 'x:textfield' }, clauseNames: [`cf[${10114 + i}]`] }));
const item = (fieldId: string) => ({ fieldId, allowedOperations: ['ADD', 'REMOVE', 'CHANGE_REQUIRED'], parameters: { isRequired: false } });
const LEFT_OUT = 'fieldSchemes: 404 on /rest/api/3/config/fieldschemes/3/projects; scheme 3 (Old scheme) was not found, so it is left out (it was probably deleted during the crawl)';

/**
 * Scheme 1 holds 10114-10117 and is used by APPS; scheme 2 has no project and holds 10118, and 10119 as ADD only; scheme
 * 3 answers 404 (deleted during the crawl). With `quota`, the first availability read (field/search with projectIds)
 * answers Jira's hourly limit.
 */
function site(clock: { t: number }, quota: boolean) {
  let availabilityReads = 0;
  const fetch: JiraFetch = async (path) => {
    clock.t += 100;
    if (path.startsWith('/rest/api/3/project/search')) return page([PROJECT]);
    if (path.startsWith('/rest/api/3/field/search') && path.includes('projectIds=')) {
      availabilityReads += 1;
      if (quota && availabilityReads === 1) return QUOTA();
      return page([]);
    }
    if (path.startsWith('/rest/api/3/field/search')) return page(FIELDS);
    if (path === '/rest/api/3/field') return answer(200, FIELDS);
    if (path.startsWith('/rest/api/3/config/fieldschemes?')) return page([{ id: 1, name: 'Default Field Scheme', isDefault: true }, { id: 2, name: 'Spare scheme', isDefault: false }, { id: 3, name: 'Old scheme', isDefault: false }]);
    if (path === '/rest/api/3/issuetype') return answer(200, [{ id: '10001', name: 'Task', subtask: false }]);
    if (path.startsWith('/rest/api/3/issuetypescheme/project')) return page([]);
    if (path.startsWith('/rest/api/3/issuetypescheme/mapping')) return page([{ issueTypeSchemeId: '10000', issueTypeId: '10001' }]);
    if (path.startsWith('/rest/api/3/config/fieldschemes/1/projects')) return page([{ id: 10036, key: 'APPS', deleted: false }]);
    if (path.startsWith('/rest/api/3/config/fieldschemes/1/fields')) return page(['customfield_10114', 'customfield_10115', 'customfield_10116', 'customfield_10117'].map(item));
    if (path.startsWith('/rest/api/3/config/fieldschemes/2/projects')) return page([]);
    if (path.startsWith('/rest/api/3/config/fieldschemes/2/fields')) return page([item('customfield_10118'), { fieldId: 'customfield_10119', allowedOperations: ['ADD'], parameters: { isRequired: false } }]);
    if (path.startsWith('/rest/api/3/config/fieldschemes/3/')) return answer(404, { errorMessages: ['not found'] });
    return answer(404, {});
  };
  return { fetch, reads: () => availabilityReads };
}

const RUNNERS: readonly StageRunner[] = [projectsStage, fieldsStage, fieldSchemesStage];

async function crawl(quota: boolean, checkpointPoints: number) {
  const clock = { t: Date.parse('2026-12-22T09:30:00.000Z') };
  const store = new SnapshotStore(memoryKvs());
  const runId = quota ? 'r-quota' : 'r-plain';
  const st: CrawlStatus = { runId, startedAt: new Date(clock.t).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
  await store.setCurrent(st);
  const queue: { e: CrawlEvent; due: number; seq: number }[] = [];
  let seq = 0;
  const s = site(clock, quota);
  const deps: ConsumerDeps = {
    store, fetch: s.fetch, runners: RUNNERS, now: () => new Date(clock.t), checkpointPoints,
    enqueue: async (e, o) => void queue.push({ e: { ...e }, due: clock.t + (o?.delayInSeconds ?? 0) * 1000, seq: seq++ }),
  };
  queue.push({ e: { runId }, due: clock.t, seq: seq++ });
  let waited = false;
  for (let n = 0; queue.length > 0; n++) {
    expect(n).toBeLessThan(200);
    queue.sort((a, b) => a.due - b.due || a.seq - b.seq);
    const it = queue.shift()!;
    clock.t = Math.max(clock.t, it.due);
    await runCrawlEvent(it.e, deps);
    if ((await store.getCrawlWait()) !== null) waited = true;
  }
  return { meta: (await store.getCurrent())?.stages.fieldSchemes, waited, reads: s.reads(), schemes: await store.readArray(runId, 'fieldSchemes') };
}

const claims = (w: readonly string[] | undefined) => (w ?? []).some((x) => /custom fields? (?:is|are) (?:in no field scheme|only in field schemes no project uses)/.test(x));

describe('fieldSchemes: a scheme left out on a 404, then Jira\'s hourly limit in the closing reads', () => {
  it.each([
    ['one checkpoint per scheme', 1],
    ['no checkpoint before the last scheme', 10_000],
  ])('%s: the run that waited keeps the 404 warning and withholds the count, as the run that did not wait does', async (_name, checkpointPoints) => {
    const plain = await crawl(false, checkpointPoints);
    const waited = await crawl(true, checkpointPoints);
    expect(plain.meta?.status).toBe('done');
    expect(waited.meta?.status).toBe('done');
    expect(waited.waited).toBe(true);
    for (const r of [plain, waited]) {
      expect(r.meta?.warnings).toContain(LEFT_OUT);
      expect(claims(r.meta?.warnings)).toBe(false);
      expect(r.schemes.map((x) => x.id)).toEqual(['1', '2']);
    }
    // the closing check asked Jira only about the product field 10119 that scheme 2 holds as one it will not remove,
    // in APPS, whose scheme leaves it out; the count of fields in no scheme was not looked up
    expect(plain.reads).toBe(1);
  });
});
