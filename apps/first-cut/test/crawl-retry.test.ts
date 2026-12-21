// A crawl event Forge delivers again after it stopped the invocation (timeout, memory) must
// end the run, not be ignored as a duplicate while the run stays `running` with no consumer.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { CrawlEvent } from '../src/crawl/consumer';
import { runCrawlEvent } from '../src/crawl/consumer';
import type { StageRunner } from '../src/crawl/stage';
import { handleRetriedCrawlEvent, killedInvocationError } from '../src/crawl-retry';
import type { CrawlStatus, Stage } from '../src/model/types';
import { STAGES, emptySnapshot } from '../src/model/types';
import { isLiveRun } from '../src/resolver';
import { memoryKvs } from '../src/store/kvs';
import { SnapshotStore } from '../src/store/snapshot-store';

const RUN = '20261220T100000Z-abcd';
const T0 = new Date('2026-12-20T10:00:00.000Z');
const LATER = new Date(T0.getTime() + 16 * 60 * 1000);
const KILLED = { retryCount: 1, retryReason: 'FUNCTION_TIME_OUT' };

/** What a kill at 900 s leaves: every stage before `at` done, `at` running, its event's record taken up. */
function killedAt(at: Stage): CrawlStatus {
  const stages = emptySnapshot(RUN, '').stages;
  for (const s of STAGES) {
    if (s === at) break;
    stages[s] = { ...stages[s], status: 'done', startedAt: T0.toISOString(), finishedAt: T0.toISOString(), count: 1, calls: 1 };
  }
  stages[at] = { ...stages[at], status: 'running', startedAt: T0.toISOString() };
  return { runId: RUN, startedAt: T0.toISOString(), finishedAt: null, state: 'running', stages, lastEventAt: T0.toISOString() };
}

function harness() {
  const store = new SnapshotStore(memoryKvs());
  const logs: string[] = [];
  return { store, logs, log: (l: string) => logs.push(l) };
}

describe('a retried event of a killed consumer invocation', () => {
  it('marks the run failed with the reason on the stopped stage, where the consumer alone ignored it', async () => {
    const h = harness();
    await h.store.setCurrent(killedAt('workflows'));
    const event: CrawlEvent = { runId: RUN, stage: 'workflows', cursor: null };

    // without the check: the consumer turns the retry away and the run stays running (the reported reproduction)
    const runners: StageRunner[] = [];
    const deps = { store: h.store, fetch: async () => { throw new Error('no network'); }, runners, enqueue: async () => undefined, now: () => LATER, log: h.log };
    expect(await runCrawlEvent(event, deps)).toEqual({ ran: [], handedOver: false });
    expect((await h.store.getCurrent())?.state).toBe('running');
    expect(isLiveRun(await h.store.getCurrent(), new Date(T0.getTime() + 19 * 60 * 1000))).toBe(true);

    // with it: the run ends failed, the stopped stage carries the reason, later stages stay pending
    expect(await handleRetriedCrawlEvent(event, KILLED, h.store, LATER, h.log)).toBe('marked-failed');
    const st = await h.store.getCurrent();
    expect(st?.state).toBe('failed');
    expect(st?.finishedAt).toBe(LATER.toISOString());
    expect(st?.stages.workflows.status).toBe('failed');
    expect(st?.stages.workflows.error).toBe(killedInvocationError('FUNCTION_TIME_OUT'));
    expect(st?.stages.workflows.error).toBe('Forge stopped the crawl at this stage (it ran past the 900-second limit) and delivered its event again; the stage did not finish. Start a new crawl.');
    expect(st?.stages.filters.status).toBe('pending');
    expect(isLiveRun(st ?? null, LATER)).toBe(false);
    expect(h.logs.at(-1)).toBe('crawl event at workflows delivered again after Forge stopped its invocation (FUNCTION_TIME_OUT); run marked failed at workflows');
  });

  it('also ends the run when the killed invocation had moved past the event\'s stage, or for an out-of-memory kill', async () => {
    const h = harness();
    // the event named contexts; the invocation finished it and was killed in workflows
    await h.store.setCurrent(killedAt('workflows'));
    expect(await handleRetriedCrawlEvent({ runId: RUN, stage: 'contexts', cursor: null }, { retryCount: 2, retryReason: 'FUNCTION_OUT_OF_MEMORY' }, h.store, LATER, h.log)).toBe('marked-failed');
    const st = await h.store.getCurrent();
    expect(st?.stages.workflows.error).toBe(killedInvocationError('FUNCTION_OUT_OF_MEMORY'));
    expect(st?.stages.workflows.error).toMatch(/it ran out of memory/);
    // the first event of a run (no stage), killed after a stage started
    const h2 = harness();
    await h2.store.setCurrent(killedAt('fields'));
    expect(await handleRetriedCrawlEvent({ runId: RUN, cursor: null }, KILLED, h2.store, LATER, h2.log)).toBe('marked-failed');
    expect((await h2.store.getCurrent())?.stages.fields.status).toBe('failed');
  });

  it('leaves to the consumer: no retry, another run, a run no longer running, a run with its record (any reason), and a retry the consumer accepts', async () => {
    const h = harness();
    await h.store.setCurrent(killedAt('workflows'));
    const event: CrawlEvent = { runId: RUN, stage: 'workflows', cursor: null };
    expect(await handleRetriedCrawlEvent(event, undefined, h.store, LATER, h.log)).toBe('run');
    expect(await handleRetriedCrawlEvent({ ...event, runId: 'other' }, KILLED, h.store, LATER, h.log)).toBe('run');
    // a record of this run: a handover happened (or the event was never taken up, as when Forge rate-limited the
    // invocation before it ran), so the chain is not lost
    await h.store.setExpectedEvent({ runId: RUN, stage: 'workflows', cursor: 'page-2' });
    expect(await handleRetriedCrawlEvent(event, KILLED, h.store, LATER, h.log)).toBe('run');
    expect(await handleRetriedCrawlEvent(event, { retryCount: 1, retryReason: 'FUNCTION_PLATFORM_RATE_LIMITED' }, h.store, LATER, h.log)).toBe('run');
    expect((await h.store.getCurrent())?.state).toBe('running');
    await h.store.clearExpectedEvent();
    // the run already ended
    const done = killedAt('workflows');
    done.state = 'failed';
    await h.store.setCurrent(done);
    expect(await handleRetriedCrawlEvent(event, KILLED, h.store, LATER, h.log)).toBe('run');
    // the invocation died before any stage started: the consumer runs the retry as the first event
    const fresh = killedAt('projects');
    fresh.stages.projects.status = 'pending';
    await h.store.setCurrent(fresh);
    expect(await handleRetriedCrawlEvent({ runId: RUN, cursor: null }, KILLED, h.store, LATER, h.log)).toBe('run');
    expect((await h.store.getCurrent())?.state).toBe('running');
  });
});

/** Every stage ended (done), as finish() sees the run before it publishes. */
function allEnded(): CrawlStatus {
  const st = killedAt('workflows');
  for (const s of STAGES) st.stages[s] = { ...st.stages[s], status: 'done', startedAt: T0.toISOString(), finishedAt: T0.toISOString(), count: 1, calls: 1 };
  return st;
}

describe('a re-delivery for any retry reason, and one after the invocation stopped inside finish()', () => {
  it('a platform error other than a kill (FUNCTION_PLATFORM_UNKNOWN_ERROR, a rate limit) also ends the run, with the reason on the stopped stage', async () => {
    for (const reason of ['FUNCTION_PLATFORM_UNKNOWN_ERROR', 'FUNCTION_PLATFORM_RATE_LIMITED', 'FUNCTION_UPSTREAM_RATE_LIMITED']) {
      const h = harness();
      await h.store.setCurrent(killedAt('workflows'));
      expect(await handleRetriedCrawlEvent({ runId: RUN, stage: 'workflows', cursor: null }, { retryCount: 1, retryReason: reason }, h.store, LATER, h.log)).toBe('marked-failed');
      const st = await h.store.getCurrent();
      expect(st?.state).toBe('failed');
      expect(st?.stages.workflows.status).toBe('failed');
      expect(st?.stages.workflows.error).toBe(`Forge stopped the crawl at this stage (Forge's reason: ${reason}) and delivered its event again; the stage did not finish. Start a new crawl.`);
      expect(st?.stages.filters.status).toBe('pending');
    }
  });

  it('stopped after ct:snap:latest named the run (before current was saved done): the run is marked done, not failed', async () => {
    const h = harness();
    const st = allEnded();
    await h.store.setCurrent(st);
    const finishedAt = LATER.toISOString();
    await h.store.setRunStatus({ ...st, state: 'done', finishedAt });
    await h.store.setLatest(RUN, finishedAt);
    const later = new Date(LATER.getTime() + 60_000);
    expect(await handleRetriedCrawlEvent({ runId: RUN, stage: 'requestTypes', cursor: null }, KILLED, h.store, later, h.log)).toBe('marked-done');
    const cur = await h.store.getCurrent();
    expect(cur?.state).toBe('done');
    expect(cur?.finishedAt).toBe(finishedAt);
    expect(STAGES.every((s) => cur?.stages[s].status === 'done')).toBe(true);
    expect(STAGES.every((s) => (cur?.stages[s].warnings ?? []).length === 0)).toBe(true);
    expect((await h.store.getLatest())?.runId).toBe(RUN);
  });

  it('stopped before ct:snap:latest named the run: failed, with the reason as a warning on the last stage and no stage failed', async () => {
    const h = harness();
    await h.store.setCurrent(allEnded());
    await h.store.setLatest('20261219T100000Z-prev', '2026-12-19T10:00:00.000Z');
    expect(await handleRetriedCrawlEvent({ runId: RUN, cursor: null }, KILLED, h.store, LATER, h.log)).toBe('marked-failed');
    const cur = await h.store.getCurrent();
    expect(cur?.state).toBe('failed');
    expect(STAGES.every((s) => cur?.stages[s].status === 'done')).toBe(true);
    const last = STAGES[STAGES.length - 1]!;
    expect(cur?.stages[last].warnings).toEqual([`${last}: every stage ended, but the snapshot could not be stored (Forge stopped the invocation: FUNCTION_TIME_OUT)`]);
    expect((await h.store.getLatest())?.runId).toBe('20261219T100000Z-prev');
  });

  it('a run whose core stage failed is marked failed without the "could not be stored" warning', async () => {
    const h = harness();
    const st = allEnded();
    st.stages.fields = { ...st.stages.fields, status: 'failed', error: 'boom' };
    await h.store.setCurrent(st);
    expect(await handleRetriedCrawlEvent({ runId: RUN, cursor: null }, KILLED, h.store, LATER, h.log)).toBe('marked-failed');
    const cur = await h.store.getCurrent();
    expect(cur?.state).toBe('failed');
    expect(STAGES.every((s) => (cur?.stages[s].warnings ?? []).length === 0)).toBe(true);
  });
});

// the wiring: src/index.ts crawlConsumer reads the event's retryContext before runCrawlEvent
const shared = vi.hoisted(() => ({ kvs: null as unknown }));
vi.mock('../src/forge/kvs', () => ({ forgeKvs: () => shared.kvs }));
vi.mock('../src/forge/jira', () => ({ forgeJiraFetch: () => async () => { throw new Error('no network'); }, forgeAppInfo: () => ({ appVersion: null, environment: null }) }));
vi.mock('../src/forge/queue', () => ({ enqueueCrawlEvent: async () => undefined }));

describe('crawlConsumer hands the retryContext to the check', () => {
  beforeEach(() => {
    shared.kvs = memoryKvs();
  });

  it('a retried event after a timeout ends the run; the same event without retryContext is ignored as before', async () => {
    const { crawlConsumer } = await import('../src/index');
    const store = new SnapshotStore(shared.kvs as ReturnType<typeof memoryKvs>);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await store.setCurrent(killedAt('workflows'));
      await crawlConsumer({ body: { runId: RUN, stage: 'workflows', cursor: null } });
      expect((await store.getCurrent())?.state).toBe('running');
      await crawlConsumer({ body: { runId: RUN, stage: 'workflows', cursor: null }, retryContext: KILLED });
      const st = await store.getCurrent();
      expect(st?.state).toBe('failed');
      expect(st?.stages.workflows.error).toBe(killedInvocationError('FUNCTION_TIME_OUT'));
    } finally {
      log.mockRestore();
    }
  });
});
