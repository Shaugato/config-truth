// crawl.start on a run that was waiting out Jira's hourly limit when its chain of delayed wait events stopped: the run
// goes on from its last checkpoint (src/crawl/long-wait.ts resumeWaitingRun) instead of a new run starting over.
import { describe, expect, it } from 'vitest';
import type { Answer } from '../src/api';
import { MAX_EVENT_DELAY_S, nextCrawlWait, waitCursor } from '../src/crawl/long-wait';
import { emptySnapshot } from '../src/model/types';
import type { CrawlStatus } from '../src/model/types';
import { STALE_RUN_MS, buildResolverMethods, pendingStatus } from '../src/resolver';
import type { ResolverDeps } from '../src/resolver';
import { memoryKvs } from '../src/store/kvs';
import { SnapshotStore } from '../src/store/snapshot-store';

const NOW = new Date('2026-12-22T09:40:00.000Z');

function harness(withEventQueue = true) {
  const store = new SnapshotStore(memoryKvs());
  const newRuns: string[] = [];
  const events: { event: unknown; options?: { delayInSeconds?: number } }[] = [];
  const deps: ResolverDeps = {
    store,
    fetch: async () => {
      throw new Error('no Jira call expected');
    },
    enqueueCrawl: async (runId) => void newRuns.push(runId),
    ...(withEventQueue ? { enqueueCrawlEvent: async (event, options) => void events.push({ event, options }) } : {}),
    appInfo: () => ({ appVersion: null, environment: null }),
    now: () => NOW,
    baseUrl: async () => null,
    random: () => 0.5,
  };
  return { store, newRuns, events, methods: buildResolverMethods(deps) };
}

function ok<T>(a: Answer<T>): T {
  if (!a.ok) throw new Error(`expected ok, got ${a.error.code}: ${a.error.message}`);
  return a.value;
}

/** A run that waited at contexts (checkpoint 3) until 10:01, and went silent at 09:10 (its delayed event was lost). */
async function staleWaitingRun(store: SnapshotStore): Promise<CrawlStatus> {
  const st: CrawlStatus = { ...pendingStatus('r-wait', '2026-12-22T08:30:00.000Z'), stages: emptySnapshot('r-wait', '').stages };
  st.lastEventAt = new Date(NOW.getTime() - STALE_RUN_MS - 10 * 60_000).toISOString();
  st.stages.contexts.status = 'running';
  await store.setCurrent(st);
  await store.setCrawlWait(nextCrawlWait(null, 'r-wait', 'contexts', '3', { until: new Date('2026-12-22T10:00:00.000Z'), quota: true }));
  await store.setExpectedEvent({ runId: 'r-wait', stage: 'contexts', cursor: waitCursor(2, '3') });
  return st;
}

describe('crawl.start on a waiting run whose wait events stopped', () => {
  it('goes on with the same run from its last checkpoint, delayed until the reset, and starts no new run', async () => {
    const h = harness();
    await staleWaitingRun(h.store);
    expect(ok(await h.methods['crawl.start']({})).runId).toBe('r-wait');
    expect(h.newRuns).toEqual([]);
    expect(h.events).toEqual([{ event: { runId: 'r-wait', stage: 'contexts', cursor: waitCursor(2, '3') }, options: { delayInSeconds: MAX_EVENT_DELAY_S } }]);
    const cur = await h.store.getCurrent();
    expect(cur?.runId).toBe('r-wait');
    expect(cur?.lastEventAt).toBe(NOW.toISOString());
    // the run is live again, so a second press is refused rather than pushing another event
    expect((await h.methods['crawl.start']({})).ok).toBe(false);
    expect(h.events).toHaveLength(1);
  });

  it('a stale run that was not waiting is replaced by a new run, as before', async () => {
    const h = harness();
    const st = pendingStatus('r-dead', '2026-12-22T08:30:00.000Z');
    st.lastEventAt = new Date(NOW.getTime() - STALE_RUN_MS - 1000).toISOString();
    await h.store.setCurrent(st);
    await h.store.setExpectedEvent({ runId: 'r-dead', stage: 'contexts', cursor: '3' });
    const { runId } = ok(await h.methods['crawl.start']({}));
    expect(runId).not.toBe('r-dead');
    expect(h.newRuns).toEqual([runId]);
    expect(h.events).toEqual([]);
  });

  it('without the event queue seam (the local runner), a new run starts', async () => {
    const h = harness(false);
    await staleWaitingRun(h.store);
    const { runId } = ok(await h.methods['crawl.start']({}));
    expect(runId).not.toBe('r-wait');
    expect(h.newRuns).toEqual([runId]);
  });
});
