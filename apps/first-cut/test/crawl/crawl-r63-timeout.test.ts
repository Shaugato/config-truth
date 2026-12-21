// Regression: a Jira call that runs into a request timeout is not sent again.
// jiraJson retries a repeatable call that got no answer (a reset connection). A call that hits Forge's
// 180 s request timeout was then sent 5 times in a row, so one slow endpoint ran the consumer past Forge's 900 s limit
// and the whole run failed. Now a rejection that came after SLOW_REJECTION_MS or more is not retried. (An earlier version also
// stopped every retry once the stage's budget was spent; that was replaced with a guard on the hard limit only:
// no retry whose wait leaves less than RETRY_RESERVE_MS before the invocation is stopped, see crawl-r71.test.ts.)
import { describe, expect, it } from 'vitest';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { STAGE_RUNNERS } from '../../src/crawl/registry';
import { fetchOpts } from '../../src/crawl/shared';
import { RETRY_RESERVE_MS, SLOW_REJECTION_MS, jiraJson } from '../../src/jira/fetch';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import { pendingStatus } from '../../src/resolver';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';
import { FIELD_LIST_RAW, FIELD_SEARCH_RAW, PROJECTS_RAW } from '../fixtures/jira/site';
import { fakeCtx } from './fake-ctx';
import { fakeJira } from './fake-jira';

const okBody = JSON.stringify({ isLast: true, values: [] });
const okRes = (): JiraResponse => ({ status: 200, headers: { get: () => null }, text: async () => okBody });

/** A seam whose first `fails` calls reject after `takesMs` on a fake clock, then answer 200. */
function slowSeam(fails: number, takesMs: number) {
  let t = 0;
  let n = 0;
  const fetch: JiraFetch = async () => {
    n += 1;
    if (n <= fails) {
      t += takesMs;
      throw new Error('FetchError: network timeout');
    }
    t += 10;
    return okRes();
  };
  return { fetch, now: () => t, calls: () => n, sleep: async (ms: number) => void (t += ms) };
}

describe('jiraJson does not send again a call that ran into a timeout', () => {
  it('a GET that got no answer after 180 s is not sent again: one call, the rejection is thrown, the log says why', async () => {
    const s = slowSeam(5, 180_000);
    const logs: string[] = [];
    await expect(jiraJson(s.fetch, '/rest/api/3/workflows/search', {}, { now: s.now, sleep: s.sleep, log: (l) => logs.push(l) })).rejects.toThrow('network timeout');
    expect(s.calls()).toBe(1);
    expect(logs).toEqual(['no retry on /rest/api/3/workflows/search: it got no answer after 180 s (a timeout)']);
  });

  it('a GET rejected at once (a reset connection) is still sent again and answers', async () => {
    const s = slowSeam(2, 50);
    await expect(jiraJson(s.fetch, '/rest/api/3/field', {}, { now: s.now, sleep: s.sleep })).resolves.toMatchObject({ isLast: true });
    expect(s.calls()).toBe(3);
  });

  it('a rejection just under SLOW_REJECTION_MS is retried, one at it is not', async () => {
    const under = slowSeam(1, SLOW_REJECTION_MS - 1);
    await expect(jiraJson(under.fetch, '/rest/api/3/field', {}, { now: under.now, sleep: under.sleep })).resolves.toMatchObject({ isLast: true });
    expect(under.calls()).toBe(2);
    const at = slowSeam(1, SLOW_REJECTION_MS);
    await expect(jiraJson(at.fetch, '/rest/api/3/field', {}, { now: at.now, sleep: at.sleep })).rejects.toThrow('network timeout');
    expect(at.calls()).toBe(1);
  });

  it('too little time left before the hard limit stops the retries of a quick rejection and of a 5xx', async () => {
    const s = slowSeam(3, 50);
    await expect(jiraJson(s.fetch, '/rest/api/3/field', {}, { now: s.now, sleep: s.sleep, msLeft: () => RETRY_RESERVE_MS })).rejects.toThrow('network timeout');
    expect(s.calls()).toBe(1);
    let n = 0;
    const fiveHundredOnce: JiraFetch = async () => {
      n += 1;
      return n === 1 ? { status: 503, headers: { get: () => null }, text: async () => '' } : okRes();
    };
    await expect(jiraJson(fiveHundredOnce, '/rest/api/3/field', {}, { sleep: async () => undefined, msLeft: () => RETRY_RESERVE_MS })).rejects.toMatchObject({ status: 503 });
    expect(n).toBe(1);
  });

  it("fetchOpts(ctx) passes the invocation's time left and the stage's clock", async () => {
    const { ctx } = fakeCtx(async () => okRes());
    const o = fetchOpts({ ...ctx, msLeft: () => 123_000, now: () => 42 });
    expect(o.msLeft?.()).toBe(123_000);
    expect(o.now?.()).toBe(42);
    expect(fetchOpts({ ...ctx }).msLeft).toBeUndefined();
  });
});

class Killed extends Error {}

describe('one endpoint that always times out, in a Forge-shaped consumer (900 s limit, 180 s request timeout)', () => {
  it('only the workflows stage fails; the invocation ends in time and the run is published', async () => {
    const FORGE_LIMIT_MS = 900_000;
    let t = Date.parse('2026-12-21T00:00:00Z');
    const start = t;
    const now = () => new Date(t);
    const runId = '20261221T000000Z-abcd';
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent(pendingStatus(runId, now().toISOString()));
    const jira = fakeJira([
      { path: /\/rest\/api\/3\/project\/search/, paged: { items: PROJECTS_RAW, style: 'offset', pageSize: 100 } },
      { path: /\/rest\/api\/3\/field\/search/, paged: { items: FIELD_SEARCH_RAW, style: 'offset', pageSize: 50 } },
      { path: /\/rest\/api\/3\/field$/, body: FIELD_LIST_RAW },
    ]);
    let workflowCalls = 0;
    const fetch: JiraFetch = async (path, init) => {
      if (t - start > FORGE_LIMIT_MS) throw new Killed('Forge stopped the invocation at 900 s');
      if (/\/rest\/api\/3\/workflows?\/search/.test(path)) {
        workflowCalls += 1;
        t += 180_000;
        throw new Error('FetchError: network timeout');
      }
      t += 50;
      return jira.fetch(path, init);
    };
    // jiraJson's default sleep is a real setTimeout; make it advance the fake clock instead
    const realSetTimeout = globalThis.setTimeout;
    (globalThis as { setTimeout: unknown }).setTimeout = ((fn: () => void, ms: number) => {
      t += ms;
      return realSetTimeout(fn, 0);
    }) as never;
    const queue: unknown[] = [];
    try {
      // the consumer hands over between events; run the chain until it stops, as Forge's queue would
      let event: { runId: string; stage?: never; cursor?: string } = { runId };
      for (let i = 0; i < 20; i++) {
        const before = queue.length;
        const invocationStart = t;
        await runCrawlEvent(event as never, { store, fetch, runners: STAGE_RUNNERS, enqueue: async (e) => void queue.push(e), now });
        expect(t - invocationStart).toBeLessThan(FORGE_LIMIT_MS);
        if (queue.length === before) break;
        event = queue[queue.length - 1] as typeof event;
      }
    } finally {
      (globalThis as { setTimeout: unknown }).setTimeout = realSetTimeout;
    }
    const cur = await store.getCurrent();
    expect(workflowCalls).toBe(1);
    expect(cur?.stages.workflows.status).toBe('failed');
    expect(cur?.state).toBe('done');
    expect((await store.getLatest())?.runId).toBe(runId);
  });
});
