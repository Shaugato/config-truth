// The waiting line of a stage says where the crawl goes on after a wait for Jira: from the stage's last checkpoint when
// it has one, and from the start of the stage when the wait came before its first checkpoint (the stage then keeps
// nothing it read before the wait; src/crawl/long-wait.ts).
import { describe, expect, it } from 'vitest';
import type { ConsumerDeps, CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { contextsStage } from '../../src/crawl/contexts';
import { fieldsStage } from '../../src/crawl/fields';
import { waitingWarning } from '../../src/crawl/long-wait';
import { projectsStage } from '../../src/crawl/projects';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { CrawlStatus } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';

function answer(status: number, body: unknown, headers: Record<string, string> = {}): JiraResponse {
  const lower = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  return { status, headers: { get: (n) => lower.get(n.toLowerCase()) ?? null }, text: async () => JSON.stringify(body) };
}
const page = (values: unknown[]) => answer(200, { startAt: 0, maxResults: 100, total: values.length, isLast: true, values });
const FIELDS = ['Severity', 'Customer impact', 'Affected service'].map((name, i) => ({ id: `customfield_${10114 + i}`, key: `customfield_${10114 + i}`, name, custom: true, schema: { type: 'option' }, clauseNames: [`cf[${10114 + i}]`] }));

/** `refuseFrom`: the first context read (1-based) that gets Jira's hourly limit; every later one does too. */
async function waitAt(refuseFrom: number) {
  const clock = { t: Date.parse('2026-12-22T09:30:00.000Z') };
  let contextReads = 0;
  const fetch: JiraFetch = async (path) => {
    clock.t += 100;
    if (path.startsWith('/rest/api/3/project/search')) return page([{ id: '10036', key: 'APPS', name: 'Harbour Apps', projectTypeKey: 'software', simplified: false }]);
    if (path.startsWith('/rest/api/3/field/search')) return page(FIELDS);
    if (path === '/rest/api/3/field') return answer(200, FIELDS);
    if (path.includes('/context')) {
      contextReads += 1;
      if (contextReads >= refuseFrom) return answer(429, {}, { 'RateLimit-Reason': 'jira-quota-global-based' });
      return page([{ id: '1', name: 'Default', isGlobalContext: true, isAnyIssueType: true }]);
    }
    return answer(404, {});
  };
  const store = new SnapshotStore(memoryKvs());
  const st: CrawlStatus = { runId: 'r1', startedAt: new Date(clock.t).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot('r1', '').stages, lastEventAt: null };
  await store.setCurrent(st);
  const logs: string[] = [];
  const queue: CrawlEvent[] = [];
  // contexts checkpoints after every field (a tiny points budget), so a refusal at the second read comes at a checkpoint
  const deps: ConsumerDeps = { store, fetch, runners: [projectsStage, fieldsStage, contextsStage], now: () => new Date(clock.t), log: (l) => void logs.push(l), enqueue: async (e) => void queue.push(e), checkpointPoints: 2 };
  await runCrawlEvent({ runId: 'r1' }, deps);
  for (let n = 0; n < 10 && queue.length > 0 && (await store.getCrawlWait()) === null; n++) await runCrawlEvent(queue.shift()!, deps);
  return { warnings: (await store.getCurrent())?.stages.contexts.warnings, wait: await store.getCrawlWait(), logs };
}

describe('the waiting line of a stage', () => {
  it('before the stage\'s first checkpoint: says the crawl starts the stage again, as the log does', async () => {
    const r = await waitAt(1);
    expect(r.wait?.cursor).toBeNull();
    expect(r.warnings).toEqual(['contexts: waiting: Jira’s hourly limit on this app’s calls is used up (one limit for every site that has the app installed); the crawl starts this stage again after 10:01 UTC']);
    expect(r.logs.some((l) => l.includes('then going on from the start of the stage'))).toBe(true);
  });

  it('at a checkpoint: says the crawl goes on from the stage\'s last checkpoint', async () => {
    const r = await waitAt(2);
    expect(r.wait?.cursor).toBe('1');
    expect(r.warnings).toEqual(['contexts: waiting: Jira’s hourly limit on this app’s calls is used up (one limit for every site that has the app installed); the crawl goes on from this stage\'s last checkpoint after 10:01 UTC']);
    expect(r.logs.some((l) => l.includes('then going on from checkpoint 1'))).toBe(true);
  });

  it('waitingWarning: a wait Jira asked for, both forms', () => {
    const wait = { until: new Date('2026-12-22T09:40:00.000Z'), quota: false };
    const at = new Date('2026-12-22T09:41:00.000Z');
    const now = new Date('2026-12-22T09:30:00.000Z');
    expect(waitingWarning('boards', wait, at, now, false)).toBe('boards: waiting: Jira asked the app to wait before calling again; the crawl starts this stage again after 09:41 UTC');
    expect(waitingWarning('boards', wait, at, now)).toBe('boards: waiting: Jira asked the app to wait before calling again; the crawl goes on from this stage\'s last checkpoint after 09:41 UTC');
  });
});
