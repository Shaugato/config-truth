// Start a new crawl replaces a run that only waits on this site's hourly share (src/resolver.ts crawl.start): it clears
// the run's expected-event and wait records and writes the new run as current. A wait event of the replaced run that
// read its status before the replace must not write that status back afterwards, or the new run's first event finds
// the old run current and does nothing. The consumer reads the current run again before it writes anything.
import { describe, expect, it } from 'vitest';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { HOURLY_SHARE_POINTS, nextShareWait, shareWaitingWarning, waitCursor } from '../../src/crawl/long-wait';
import type { JiraFetch } from '../../src/jira/fetch';
import { pendingStatus } from '../../src/resolver';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';

const STARTED = '2026-12-22T18:40:00.000Z';
const UNTIL = new Date('2026-12-22T20:01:00.000Z');
const NOW = new Date('2026-12-22T19:20:00.000Z');
const EVENT = { runId: 'r-long', stage: 'fieldConfigs' as const, cursor: waitCursor(3, '12') };
const noFetch: JiraFetch = async () => {
  throw new Error('no Jira call is expected');
};

async function shareWaitingRun(store: SnapshotStore, until = UNTIL): Promise<void> {
  const st = pendingStatus('r-long', STARTED);
  st.lastEventAt = '2026-12-22T19:05:00.000Z';
  for (const s of ['projects', 'fields', 'contexts', 'screens', 'fieldSchemes'] as const) st.stages[s].status = 'done';
  st.stages.fieldConfigs.status = 'running';
  st.stages.fieldConfigs.warnings = [shareWaitingWarning('fieldConfigs', HOURLY_SHARE_POINTS, until, new Date(st.lastEventAt), true)];
  await store.setCurrent(st);
  await store.setCrawlWait(nextShareWait(null, 'r-long', 'fieldConfigs', '12', until));
  await store.setExpectedEvent(EVENT);
}

/** What crawl.start { fresh: true } writes when it replaces the waiting run. */
async function replace(store: SnapshotStore): Promise<void> {
  await store.clearExpectedEvent();
  await store.clearCrawlWait();
  await store.setCurrent(pendingStatus('r-new', NOW.toISOString()));
}

/** A store whose `method` runs the replace right after its first call reads. */
function replacedAfter(store: SnapshotStore, method: 'getExpectedEvent' | 'getCrawlWait'): SnapshotStore {
  let done = false;
  return new Proxy(store, {
    get(target, key, receiver) {
      if (key === method && !done) {
        return async () => {
          done = true;
          const v = await (target[method] as () => Promise<unknown>).call(target);
          await replace(target);
          return v;
        };
      }
      const v = Reflect.get(target, key, receiver);
      return typeof v === 'function' ? v.bind(target) : v;
    },
  });
}

describe('a wait event of a run that Start a new crawl replaced while the event ran', () => {
  it('still in its wait: writes nothing and pushes no next hop; the new run stays current', async () => {
    const store = new SnapshotStore(memoryKvs());
    await shareWaitingRun(store);
    const pushed: unknown[] = [];
    const out = await runCrawlEvent(EVENT, { store: replacedAfter(store, 'getCrawlWait'), fetch: noFetch, runners: [], enqueue: async (e) => void pushed.push(e), now: () => NOW });
    expect(out).toEqual({ ran: [], handedOver: false });
    expect(pushed).toEqual([]);
    expect((await store.getCurrent())?.runId).toBe('r-new');
    expect(await store.getExpectedEvent()).toBeNull();
    expect((await store.getCurrent())?.stages.fieldConfigs.status).toBe('pending');
  });

  it('at the end of its wait: does not wake the stage, so nothing of the old run is written over the new one', async () => {
    const store = new SnapshotStore(memoryKvs());
    await shareWaitingRun(store, new Date('2026-12-22T19:00:00.000Z'));
    const pushed: unknown[] = [];
    const out = await runCrawlEvent(EVENT, { store: replacedAfter(store, 'getCrawlWait'), fetch: noFetch, runners: [], enqueue: async (e) => void pushed.push(e), now: () => NOW });
    expect(out).toEqual({ ran: [], handedOver: false });
    expect(pushed).toEqual([]);
    const cur = await store.getCurrent();
    expect(cur?.runId).toBe('r-new');
    expect(cur?.stages.fieldConfigs.status).toBe('pending');
  });

  it('the replace cleared the wait record before the event read it: the event is ignored, not woken as if its wait were over', async () => {
    const store = new SnapshotStore(memoryKvs());
    await shareWaitingRun(store);
    const out = await runCrawlEvent(EVENT, { store: replacedAfter(store, 'getExpectedEvent'), fetch: noFetch, runners: [], enqueue: async () => undefined, now: () => NOW });
    expect(out).toEqual({ ran: [], handedOver: false });
    expect((await store.getCurrent())?.runId).toBe('r-new');
  });

  it('control: with no replace the event keeps waiting and pushes its next hop', async () => {
    const store = new SnapshotStore(memoryKvs());
    await shareWaitingRun(store);
    const pushed: unknown[] = [];
    const out = await runCrawlEvent(EVENT, { store, fetch: noFetch, runners: [], enqueue: async (e) => void pushed.push(e), now: () => NOW });
    expect(out).toEqual({ ran: [], handedOver: true });
    expect(pushed).toHaveLength(1);
    expect((await store.getCurrent())?.runId).toBe('r-long');
    expect((await store.getCurrent())?.lastEventAt).toBe(NOW.toISOString());
  });
});
