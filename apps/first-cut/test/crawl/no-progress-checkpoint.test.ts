// The consumer stops a stage that hands back the checkpoint it started from: the next invocation would make the same
// calls and reach the same checkpoint, without end. Each hop kept the run live (so Start crawl was refused for good) and
// spent this site's hourly share of Jira's app pool every hour. The stage fails once; the run goes on to the next stage
// and ends.
import { describe, expect, it } from 'vitest';
import type { ConsumerDeps, CrawlEvent } from '../../src/crawl/consumer';
import { NO_PROGRESS_ERROR_START, runCrawlEvent } from '../../src/crawl/consumer';
import type { StageRunner } from '../../src/crawl/stage';
import type { JiraFetch } from '../../src/jira/fetch';
import { jiraJson } from '../../src/jira/fetch';
import type { CrawlStatus } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';

const fetch: JiraFetch = async () => ({ status: 200, headers: { get: () => null }, text: async () => '{}' });

function runners(contexts: StageRunner['run']): StageRunner[] {
  return [
    { stage: 'projects', needs: [], run: async () => ({ done: true, count: 0 }) },
    { stage: 'fields', needs: [], run: async () => ({ done: true, count: 0 }) },
    { stage: 'contexts', needs: ['fields'], run: contexts },
  ];
}

async function crawl(rs: readonly StageRunner[]) {
  let t = Date.parse('2026-12-22T09:30:00.000Z');
  const store = new SnapshotStore(memoryKvs());
  const runId = 'r-no-progress';
  const st: CrawlStatus = { runId, startedAt: new Date(t).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
  await store.setCurrent(st);
  const queue: CrawlEvent[] = [{ runId }];
  const deps: ConsumerDeps = { store, fetch, runners: rs, now: () => new Date((t += 1000)), enqueue: async (e) => void queue.push({ ...e }) };
  let events = 0;
  for (; queue.length > 0 && events < 50; events++) await runCrawlEvent(queue.shift()!, deps);
  return { status: await store.getCurrent(), events, queueLeft: queue.length };
}

describe('consumer: a stage that hands back the checkpoint it started from', () => {
  it('fails once, with its calls counted once, and the run ends', async () => {
    let runs = 0;
    const r = await crawl(runners(async (ctx) => {
      runs += 1;
      await jiraJson(ctx.fetch, '/rest/api/3/field/customfield_10114/context', {}, { counter: ctx.counter });
      // the first invocation moves from no cursor to `2`; every later one gives `2` back
      return { done: false, cursor: '2', count: 0 };
    }));
    expect(r.queueLeft).toBe(0);
    expect(r.events).toBeLessThan(10);
    expect(runs).toBe(2);
    const meta = r.status?.stages.contexts;
    expect(meta?.status).toBe('failed');
    expect(meta?.error).toContain(`${NO_PROGRESS_ERROR_START} (2)`);
    expect(meta?.calls).toBe(2);
    expect(r.status?.state).not.toBe('running');
  });

  it('a stage whose cursor moves on is handed over as before', async () => {
    const r = await crawl(runners(async (ctx) => {
      const n = ctx.cursor === null ? 0 : Number(ctx.cursor);
      return n >= 3 ? { done: true, count: n } : { done: false, cursor: String(n + 1), count: n };
    }));
    expect(r.status?.stages.contexts.status).toBe('done');
    expect(r.status?.stages.contexts.count).toBe(3);
  });
});
