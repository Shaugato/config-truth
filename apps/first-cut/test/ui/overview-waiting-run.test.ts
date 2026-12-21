// The Overview while a crawl waits out Jira's hourly limit on the app's calls (src/crawl/long-wait.ts): it says the run
// goes on by itself, reads crawl.status far less often (each read makes one Jira call, the admin check, against the
// same spent limit), and offers Continue crawl, not Restart, when the waiting run went silent and crawl.status says
// Start crawl can still go on with it (`resumable`), with Start a new crawl next to it. A silent waiting run that can no
// longer be continued (silent for more than a day: RESUME_WAITING_RUN_MS) offers only Restart crawl, which asks for a
// new run (`fresh`).
//
// jsdom is a devDependency of this app, loaded with require (so typecheck does not need its types).
import { createRequire } from 'node:module';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Answer, MethodName } from '../../src/api';
import { RESUME_WAITING_RUN_MS } from '../../src/api';
import type { CrawlStatus } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import type { Transport } from '../../ui/src/transport';
import { createFixtureTransport } from '../../ui/src/transport-fixture';
import { JIRA_QUOTA_NOTE, STALE_WAITING_NOTE, STALE_WAITING_OTHER_NOTE, STALE_WAITING_SHARE_NOTE, WAITING_NOTE, WAITING_OTHER_NOTE, WAITING_SHARE_NOTE, isWaitingRun, staleWaitingEndedNote, waitingCause } from '../../ui/src/pages/Overview';
import { HOURLY_SHARE_POINTS, APP_HOURLY_POOL_POINTS, shareWaitingWarning, waitingWarning } from '../../src/crawl/long-wait';
import { longWaitCause } from '../../src/jira/fetch';
import type { PollTiming } from '../../ui/src/pages/Overview';


type ReactMod = typeof import('react');
type ClientMod = typeof import('react-dom/client');
let React: ReactMod;
let client: ClientMod;
let win: Window & typeof globalThis;

beforeAll(async () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (html: string, o: { url: string }) => { window: Window & typeof globalThis } };
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
  win = dom.window;
  const globals: Record<string, unknown> = { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node, Event: win.Event, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  React = await import('react');
  client = await import('react-dom/client');
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of unmounts.splice(0)) await u();
});

async function act(fn: () => unknown | Promise<unknown>): Promise<void> {
  await React.act(async () => {
    await fn();
  });
}

async function wait(ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) await act(() => sleep(10));
}

async function waitFor(pred: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(() => sleep(10));
  }
}

const RUN = '20261222T083000Z-wait';

/** A run whose fieldConfigs stage waits out the hourly limit (the line src/crawl/long-wait.ts waitingWarning writes). */
function waitingStatus(): CrawlStatus {
  const st: CrawlStatus = { runId: RUN, startedAt: '2026-12-22T08:30:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(RUN, '').stages, lastEventAt: '2026-12-22T09:15:00.000Z' };
  for (const s of ['projects', 'fields', 'contexts', 'fieldSchemes'] as const) st.stages[s].status = 'done';
  st.stages.fieldConfigs.status = 'running';
  st.stages.fieldConfigs.warnings = ['fieldConfigs: waiting: Jira’s hourly limit on this app’s calls is used up; the crawl goes on from this stage’s last checkpoint after 10:01 UTC'];
  return st;
}

/** `resumable`: crawl.status's answer for a stalled run (absent: not sent, as for a live run) */
function overviewTransport(current: CrawlStatus, live: boolean, resumable?: boolean) {
  const fx = createFixtureTransport();
  const calls: MethodName[] = [];
  const starts: unknown[] = [];
  const transport: Transport = {
    ...fx,
    kind: 'forge',
    async invoke(method: MethodName, payload: never) {
      calls.push(method);
      if (method === 'crawl.status') return { ok: true, value: { current, live, latestRunId: null, latestAsOf: null, ...(resumable === undefined ? {} : { resumable }) } } as Answer<never>;
      if (method === 'snapshot.coverage') return { ok: false, error: { code: 'NO_SNAPSHOT', message: 'No snapshot yet.' } } as Answer<never>;
      if (method === 'crawl.start') {
        starts.push(payload);
        return { ok: true, value: { runId: RUN } } as Answer<never>;
      }
      return fx.invoke(method, payload);
    },
    async open() {},
  } as Transport;
  return { transport, calls, starts };
}

async function mountOverview(current: CrawlStatus, live: boolean, timing: PollTiming, resumable?: boolean) {
  const t = overviewTransport(current, live, resumable);
  const { OverviewPage } = await import('../../ui/src/pages/Overview');
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const root = client.createRoot(el);
  await act(() => root.render(React.createElement(OverviewPage, { transport: t.transport, pollTiming: timing })));
  unmounts.push(async () => {
    await act(() => root.unmount());
    el.remove();
  });
  return { ...t, el, count: (m: MethodName) => t.calls.filter((c) => c === m).length };
}

describe('isWaitingRun', () => {
  it('is true only for a running run with a stage waiting line', () => {
    expect(isWaitingRun(waitingStatus())).toBe(true);
    expect(isWaitingRun({ ...waitingStatus(), state: 'failed' })).toBe(false);
    const st = waitingStatus();
    st.stages.fieldConfigs.warnings = ['fieldConfigs: read across a wait for Jira’s hourly limit on this app’s calls, so what it read before and after the wait is from different times'];
    expect(isWaitingRun(st)).toBe(false);
    expect(isWaitingRun(null)).toBe(false);
  });
});

/** waitingStatus with the fieldConfigs line the crawl writes for a long Retry-After that is not the hourly limit. */
function otherWaitStatus(): CrawlStatus {
  const st = waitingStatus();
  st.stages.fieldConfigs.warnings = [waitingWarning('fieldConfigs', { until: new Date('2026-12-22T09:20:00Z'), quota: false }, new Date('2026-12-22T09:21:00Z'), new Date('2026-12-22T09:15:00Z'))];
  return st;
}

describe('waitingCause: the note names only the cause the stage line names', () => {
  it('the hourly limit for a quota wait, "Jira asked the app to wait" for any other long wait', () => {
    expect(longWaitCause({ until: new Date(0), quota: true })).toMatch(/hourly limit/);
    expect(longWaitCause({ until: new Date(0), quota: false })).not.toMatch(/hourly limit/);
    expect(waitingCause(waitingStatus())).toBe('quota');
    const real = waitingStatus();
    real.stages.fieldConfigs.warnings = [waitingWarning('fieldConfigs', { until: new Date('2026-12-22T10:00:00Z'), quota: true, pool: 'global' }, new Date('2026-12-22T10:01:00Z'), new Date('2026-12-22T09:15:00Z'))];
    expect(waitingCause(real)).toBe('quota');
    expect(waitingCause(otherWaitStatus())).toBe('other');
    expect(isWaitingRun(otherWaitStatus())).toBe(true);
    expect(waitingCause(null)).toBe(null);
    for (const note of [WAITING_OTHER_NOTE, STALE_WAITING_OTHER_NOTE]) expect(note).not.toMatch(/hourly limit/);
  });
});

describe('Overview while a crawl waits because Jira asked the app to wait (not the hourly limit)', () => {
  it('a live run gets the neutral note, never the hourly-limit one', async () => {
    const m = await mountOverview(otherWaitStatus(), true, { firstMs: 20, maxMs: 40, fixtureMs: 20, waitingMs: 100_000 });
    await waitFor(() => (m.el.textContent ?? '').includes(WAITING_OTHER_NOTE), 'the neutral waiting note');
    expect(m.el.textContent).not.toContain(WAITING_NOTE);
    expect(m.el.textContent).not.toMatch(/waiting for Jira’s hourly limit/);
  }, 10000);

  it('a silent run gets the neutral stale note and Continue crawl', async () => {
    const m = await mountOverview(otherWaitStatus(), false, { firstMs: 20, maxMs: 40, fixtureMs: 20 }, true);
    await waitFor(() => (m.el.textContent ?? '').includes(STALE_WAITING_OTHER_NOTE), 'the neutral stale note');
    expect(m.el.textContent).not.toContain(STALE_WAITING_NOTE);
    const button = [...m.el.querySelectorAll('button')].find((b) => /crawl/i.test(b.textContent ?? ''));
    expect(button?.textContent).toBe('Continue crawl');
  }, 10000);
});

describe('Overview while a crawl waits for Jira’s hourly limit', () => {
  it('says the run goes on by itself and reads crawl.status at the waiting interval, not every few seconds', async () => {
    const m = await mountOverview(waitingStatus(), true, { firstMs: 20, maxMs: 40, fixtureMs: 20, waitingMs: 100_000 });
    await waitFor(() => (m.el.textContent ?? '').includes(WAITING_NOTE), 'the waiting note');
    await wait(400);
    // a running run that is not waiting would be read about every 40 ms here
    expect(m.count('crawl.status')).toBe(1);
    expect(m.el.textContent).toContain('Crawl running');
  }, 10000);

  it('a waiting run that went silent offers Continue crawl with its own note, not Restart', async () => {
    const m = await mountOverview(waitingStatus(), false, { firstMs: 20, maxMs: 40, fixtureMs: 20 }, true);
    await waitFor(() => (m.el.textContent ?? '').includes(STALE_WAITING_NOTE), 'the stale waiting note');
    const button = [...m.el.querySelectorAll('button')].find((b) => /crawl/i.test(b.textContent ?? ''));
    expect(button?.textContent).toBe('Continue crawl');
    expect(m.el.textContent).not.toContain('Restart to run it again');
    expect(m.el.textContent).not.toContain(WAITING_NOTE);
  }, 10000);

  it('a silent run that was not waiting still offers Restart crawl', async () => {
    const st = waitingStatus();
    st.stages.fieldConfigs.warnings = [];
    const m = await mountOverview(st, false, { firstMs: 20, maxMs: 40, fixtureMs: 20 }, false);
    await waitFor(() => (m.el.textContent ?? '').includes('Restart to run it again'), 'the stale note');
    const button = [...m.el.querySelectorAll('button')].find((b) => /crawl/i.test(b.textContent ?? ''));
    expect(button?.textContent).toBe('Restart crawl');
  }, 10000);
});

const buttons = (el: HTMLElement) => [...el.querySelectorAll('button')];

describe('a waiting run that went silent: continue it, or start a new crawl', () => {
  it('Start crawl can go on with it: Continue crawl sends {} and Start a new crawl sends { fresh: true }', async () => {
    const m = await mountOverview(waitingStatus(), false, { firstMs: 20, maxMs: 40, fixtureMs: 20 }, true);
    await waitFor(() => (m.el.textContent ?? '').includes(STALE_WAITING_NOTE), 'the stale waiting note');
    expect(STALE_WAITING_NOTE).toContain('Start a new crawl reads everything again');
    const labels = buttons(m.el).map((b) => b.textContent);
    expect(labels).toContain('Continue crawl');
    expect(labels).toContain('Start a new crawl');
    await act(() => buttons(m.el).find((b) => b.textContent === 'Start a new crawl')?.click());
    await waitFor(() => m.starts.length === 1, 'the start call');
    expect(m.starts[0]).toEqual({ fresh: true });
    await act(() => buttons(m.el).find((b) => b.textContent === 'Continue crawl')?.click());
    await waitFor(() => m.starts.length === 2, 'the second start call');
    expect(m.starts[1]).toEqual({});
  }, 10000);

  it('silent for more than a day (crawl.status resumable false): only Restart crawl, which asks for a new run, and a note that says why', async () => {
    const st = waitingStatus();
    st.lastEventAt = new Date(Date.now() - RESUME_WAITING_RUN_MS - 60_000).toISOString();
    const m = await mountOverview(st, false, { firstMs: 20, maxMs: 40, fixtureMs: 20 }, false);
    const note = staleWaitingEndedNote('quota', true);
    await waitFor(() => (m.el.textContent ?? '').includes(note), 'the note that the run is not continued');
    expect(note).toBe('The crawl was waiting for Jira’s hourly limit, and has been silent for more than a day, so it is not continued: the stages it finished were read too long ago. Restart crawl reads everything again.');
    const labels = buttons(m.el).map((b) => b.textContent);
    expect(labels).not.toContain('Continue crawl');
    expect(labels).not.toContain('Start a new crawl');
    expect(m.el.textContent).not.toContain(STALE_WAITING_NOTE);
    await act(() => buttons(m.el).find((b) => b.textContent === 'Restart crawl')?.click());
    await waitFor(() => m.starts.length === 1, 'the start call');
    expect(m.starts[0]).toEqual({ fresh: true });
  }, 10000);

  it('silent for less than a day but its wait record is gone (resumable false): Restart crawl, with that reason', async () => {
    const st = waitingStatus();
    st.lastEventAt = new Date(Date.now() - 60 * 60_000).toISOString();
    const m = await mountOverview(st, false, { firstMs: 20, maxMs: 40, fixtureMs: 20 }, false);
    await waitFor(() => (m.el.textContent ?? '').includes(staleWaitingEndedNote('quota', false)), 'the note');
    expect(staleWaitingEndedNote('quota', false)).toContain('the record of where it would go on from is gone');
    expect(buttons(m.el).map((b) => b.textContent)).toContain('Restart crawl');
  }, 10000);
});

/** waitingStatus with the line a stage writes when this site's crawl spent its hourly share (src/crawl/long-wait.ts). */
function shareWaitStatus(): CrawlStatus {
  const st = waitingStatus();
  st.stages.fieldConfigs.warnings = [shareWaitingWarning('fieldConfigs', HOURLY_SHARE_POINTS, new Date('2026-12-22T10:01:00Z'), new Date('2026-12-22T09:15:00Z'), true)];
  return st;
}

describe('a crawl that waits because it spent this site’s share of the hourly limit', () => {
  it('waitingCause reads it as its own cause, not as Jira refusing the app', () => {
    expect(waitingCause(shareWaitStatus())).toBe('share');
    expect(isWaitingRun(shareWaitStatus())).toBe(true);
    expect(waitingCause(waitingStatus())).toBe('quota');
    expect(HOURLY_SHARE_POINTS / APP_HOURLY_POOL_POINTS).toBeLessThanOrEqual(0.25);
    // a stage that does not checkpoint can run past the share, so the note claims no hard bound
    expect(JIRA_QUOTA_NOTE).toContain('about a quarter of that limit in an hour');
    expect(JIRA_QUOTA_NOTE).not.toContain('at most');
  });

  it('a live run gets the share note, never the note that Jira’s limit is used up', async () => {
    const m = await mountOverview(shareWaitStatus(), true, { firstMs: 20, maxMs: 40, fixtureMs: 20, waitingMs: 100_000 });
    await waitFor(() => (m.el.textContent ?? '').includes(WAITING_SHARE_NOTE), 'the share note');
    expect(m.el.textContent).not.toContain(WAITING_NOTE);
    await wait(300);
    // a waiting run is read at the waiting interval, not every few seconds
    expect(m.count('crawl.status')).toBe(1);
  }, 10000);

  it('a silent one that can be continued gets the share stale note', async () => {
    const m = await mountOverview(shareWaitStatus(), false, { firstMs: 20, maxMs: 40, fixtureMs: 20 }, true);
    await waitFor(() => (m.el.textContent ?? '').includes(STALE_WAITING_SHARE_NOTE), 'the share stale note');
    expect(m.el.textContent).not.toContain(STALE_WAITING_NOTE);
  }, 10000);
});
