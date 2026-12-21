// Start crawl on a waiting run whose wait events stopped (src/crawl/long-wait.ts resumeWaitingRun) refreshes the run's
// lastEventAt and pushes the expected wait event again. When the queue refuses the push, the run must not be left
// looking live for STALE_RUN_MS with nothing queued: its earlier lastEventAt is put back, so the next Start crawl tries
// again instead of answering CRAWL_RUNNING for 20 minutes.
import { describe, expect, it } from 'vitest';
import { nextCrawlWait, resumeWaitingRun, waitCursor } from '../../src/crawl/long-wait';
import type { CrawlStatus } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { isLiveRun } from '../../src/resolver';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';

const STALE_AT = '2026-12-22T09:10:00.000Z';

async function waitingRun(): Promise<SnapshotStore> {
  const store = new SnapshotStore(memoryKvs());
  const st: CrawlStatus = { runId: 'r-wait', startedAt: '2026-12-22T09:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot('r-wait', '').stages, lastEventAt: STALE_AT };
  st.stages.contexts.status = 'running';
  await store.setCurrent(st);
  await store.setCrawlWait(nextCrawlWait(null, 'r-wait', 'contexts', '3', { until: new Date('2026-12-22T10:00:00.000Z'), quota: true }));
  await store.setExpectedEvent({ runId: 'r-wait', stage: 'contexts', cursor: waitCursor(2, '3') });
  return store;
}

describe('resumeWaitingRun when the queue refuses the push', () => {
  it('puts the earlier lastEventAt back and rethrows, so the run still reads as stalled', async () => {
    const store = await waitingRun();
    const now = new Date('2026-12-22T09:40:00.000Z');
    expect(isLiveRun(await store.getCurrent(), now)).toBe(false);
    await expect(resumeWaitingRun(store, async () => { throw new Error('queue push refused (rate limit)'); }, now)).rejects.toThrow('queue push refused');
    const after = await store.getCurrent();
    expect(after?.state).toBe('running');
    expect(after?.lastEventAt).toBe(STALE_AT);
    expect(isLiveRun(after, now)).toBe(false);
    // the next Start crawl goes on with the same run
    const pushed: unknown[] = [];
    expect(await resumeWaitingRun(store, async (e) => void pushed.push(e), new Date('2026-12-22T09:41:00.000Z'))).toBe('r-wait');
    expect(pushed).toEqual([{ runId: 'r-wait', stage: 'contexts', cursor: waitCursor(2, '3') }]);
    expect((await store.getCurrent())?.lastEventAt).toBe('2026-12-22T09:41:00.000Z');
  });

  it('leaves the run alone when something else wrote it while the push was being refused', async () => {
    const store = await waitingRun();
    const now = new Date('2026-12-22T09:40:00.000Z');
    // a late copy of a wait event arrives during the push and moves lastEventAt on
    const refuse = async () => {
      const cur = (await store.getCurrent())!;
      cur.lastEventAt = '2026-12-22T09:40:30.000Z';
      await store.setCurrent(cur);
      throw new Error('queue push refused');
    };
    await expect(resumeWaitingRun(store, refuse, now)).rejects.toThrow('queue push refused');
    expect((await store.getCurrent())?.lastEventAt).toBe('2026-12-22T09:40:30.000Z');
  });
});
