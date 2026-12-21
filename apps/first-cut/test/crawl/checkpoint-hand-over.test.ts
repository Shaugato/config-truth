// A stage that checkpoints hands over to the next queue event. When that queue push is refused (Forge's Queue.push
// throws on a rate limit or a 5xx from the events service), the stage did not fail: Jira answered every call. The
// error must leave runCrawlEvent, so that the caller marks the run failed and unpublished (markRunFailed) and the
// snapshot stored before stays, as a refused push between two stages already does.
import { describe, expect, it } from 'vitest';
import type { CrawlEvent } from '../../src/crawl/consumer';
import { markRunFailed, runCrawlEvent } from '../../src/crawl/consumer';
import type { StageContext, StageResult, StageRunner } from '../../src/crawl/stage';
import type { JiraFetch } from '../../src/jira/fetch';
import type { CrawlStatus, FilterRec, Stage } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';

const noFetch: JiraFetch = async () => {
  throw new Error('no network in this test');
};

const FILTER: FilterRec = {
  id: '10052', name: 'Open S1 incidents', jql: 'project = APPS AND Severity = "S1 Critical"', sharing: 'project', sharedProjectIds: ['10036'], favouritedCount: 0, subscriptionCount: 0,
};

function runner(stage: Stage, run: (ctx: StageContext) => Promise<StageResult>, needs: Stage[] = []): StageRunner {
  return { stage, needs, run };
}

function setup(failPushes: number) {
  const store = new SnapshotStore(memoryKvs());
  const logs: string[] = [];
  const events: CrawlEvent[] = [];
  let refusals = failPushes;
  let t = Date.parse('2026-12-20T00:00:00.000Z');
  const runners: StageRunner[] = [
    // the filters stage stores what it read, then spends the budget and checkpoints
    runner('filters', async (ctx) => {
      ctx.counter.calls += 3;
      await ctx.write('filters', [FILTER]);
      return { done: false, cursor: '1:100', count: 1 };
    }),
    runner('boards', async () => ({ done: true, count: 0 }), ['filters']),
    runner('requestTypes', async () => ({ done: true, count: 0 })),
  ];
  const deps = {
    store,
    fetch: noFetch,
    runners,
    enqueue: async (e: CrawlEvent) => {
      if (refusals > 0) {
        refusals--;
        throw new Error('queue push refused (rate limit)');
      }
      events.push(e);
    },
    now: () => new Date((t += 10)),
    budgetMs: 600_000,
    reserveMs: 0,
    log: (l: string) => logs.push(l),
  };
  return { store, logs, events, deps };
}

async function startAtFilters(store: SnapshotStore, runId: string): Promise<void> {
  const s: CrawlStatus = { runId, startedAt: '2026-12-20T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
  for (const st of STAGES.slice(0, STAGES.indexOf('filters'))) s.stages[st].status = 'done';
  await store.setCurrent(s);
}

describe('a refused queue push at a checkpoint hand-over', () => {
  it('fails the run unpublished, keeps the stored snapshot and does not report the stage as a Jira failure', async () => {
    const h = setup(1);
    await h.store.writeArray('old-run', 'filters', [FILTER]);
    await h.store.setLatest('old-run', '2026-12-19T00:00:00.000Z');
    await startAtFilters(h.store, 'run-q');

    let thrown: unknown = null;
    try {
      await runCrawlEvent({ runId: 'run-q', stage: 'filters' }, h.deps);
    } catch (e) {
      thrown = e;
    }
    expect(String(thrown)).toBe('Error: queue push refused (rate limit)');
    // nothing went on past the checkpoint: no later stage ran or was skipped, no push got through
    expect(h.events).toEqual([]);
    expect(h.logs.some((l) => /^filters: failed/.test(l))).toBe(false);
    expect(h.logs.some((l) => /records it stored before it failed were removed/.test(l))).toBe(false);
    const mid = (await h.store.getCurrent())!;
    expect(mid.stages.filters.status).toBe('running');
    expect(mid.stages.boards.status).toBe('pending');

    // the caller (src/index.ts) marks the run failed, with the queue error on the stage that was handing over
    expect(await markRunFailed(h.store, 'run-q', thrown, new Date('2026-12-20T00:05:00.000Z'))).toBe(true);
    const end = (await h.store.getCurrent())!;
    expect(end.state).toBe('failed');
    expect(end.stages.filters).toMatchObject({ status: 'failed', error: 'Error: queue push refused (rate limit)' });
    expect(end.stages.boards.status).toBe('pending');
    expect((await h.store.getLatest())?.runId).toBe('old-run');
    expect(await h.store.readArray('old-run', 'filters')).toEqual([FILTER]);
  });

  it('still hands over at the checkpoint when the push works', async () => {
    const h = setup(0);
    await startAtFilters(h.store, 'run-ok');
    const r = await runCrawlEvent({ runId: 'run-ok', stage: 'filters' }, h.deps);
    expect(r).toEqual({ ran: ['filters'], handedOver: true });
    expect(h.events).toEqual([{ runId: 'run-ok', stage: 'filters', cursor: '1:100' }]);
    expect(await h.store.getExpectedEvent()).toEqual({ runId: 'run-ok', stage: 'filters', cursor: '1:100' });
    const s = (await h.store.getCurrent())!;
    expect(s.stages.filters).toMatchObject({ status: 'running', count: 1, calls: 3 });
    expect(await h.store.readArray('run-ok', 'filters')).toEqual([FILTER]);
  });

  it('records a stage that throws as failed and goes on, as before', async () => {
    const h = setup(0);
    h.deps.runners[0] = runner('filters', async (ctx) => {
      await ctx.write('filters', [FILTER]);
      throw new Error('Jira answered 500');
    });
    await startAtFilters(h.store, 'run-x');
    await runCrawlEvent({ runId: 'run-x', stage: 'filters' }, h.deps);
    const s = (await h.store.getCurrent())!;
    expect(s.stages.filters).toMatchObject({ status: 'failed', error: 'Error: Jira answered 500', count: 0 });
    expect(s.stages.boards.status).toBe('skipped');
    expect(await h.store.readArray('run-x', 'filters')).toEqual([]);
  });
});
