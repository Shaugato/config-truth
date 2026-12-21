// The Overview while Jira refuses the admin check because its hourly limit on the app's calls is used up: every
// crawl.status read is refused then (each one is the admin check), so the page shows the wait, not an error, and reads
// the status again only after the time Jira named (the refusal's retryAt), not every few seconds.
//
// jsdom is a devDependency of this app, loaded with require (so typecheck does not need its types).
import { createRequire } from 'node:module';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Answer, MethodName } from '../../src/api';
import type { CrawlStatus } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import type { Transport } from '../../ui/src/transport';
import { asAnswer } from '../../ui/src/transport';
import { createFixtureTransport } from '../../ui/src/transport-fixture';
import { QUOTA_READ_MARGIN_MS, QUOTA_READ_MAX_MS, STATUS_WAIT_NOTE, WAITING_POLL_MS, quotaDeadlineMs, retryReadMs } from '../../ui/src/pages/Overview';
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
  Object.defineProperty(win.document, 'visibilityState', { value: 'visible', configurable: true });
});

/** Hides or shows the tab as a browser does (usePageVisible listens for visibilitychange). */
function setHidden(hidden: boolean): void {
  Object.defineProperty(win.document, 'visibilityState', { value: hidden ? 'hidden' : 'visible', configurable: true });
  win.document.dispatchEvent(new win.Event('visibilitychange'));
}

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

const RUN = '20261222T083000Z-quota';
const QUOTA_MESSAGE = 'Config Truth could not check that you are a Jira admin: Jira’s hourly limit on this app’s calls is used up. Try again after 10:00 UTC.';

/** A run going at fieldConfigs, before its consumer met the limit (no waiting line yet). */
function runningStatus(): CrawlStatus {
  const st: CrawlStatus = { runId: RUN, startedAt: '2026-12-22T08:30:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(RUN, '').stages, lastEventAt: '2026-12-22T09:15:00.000Z' };
  for (const s of ['projects', 'fields', 'contexts', 'fieldSchemes'] as const) st.stages[s].status = 'done';
  st.stages.fieldConfigs.status = 'running';
  return st;
}

/**
 * crawl.status answers the running run first; then each read answers what `later(n)` gives for the n-th read after the
 * first (an error with or without retryAt, or the running run again).
 */
function overviewTransport(later: (n: number) => Answer<never>, firstLive = true) {
  const fx = createFixtureTransport();
  const calls: MethodName[] = [];
  let statusReads = 0;
  const transport: Transport = {
    ...fx,
    kind: 'forge',
    async invoke(method: MethodName, payload: never) {
      calls.push(method);
      if (method === 'crawl.status') {
        statusReads++;
        if (statusReads === 1) return { ok: true, value: { current: runningStatus(), live: firstLive, latestRunId: null, latestAsOf: null } } as Answer<never>;
        return later(statusReads - 1);
      }
      if (method === 'snapshot.coverage') return { ok: false, error: { code: 'NO_SNAPSHOT', message: 'No snapshot yet.' } } as Answer<never>;
      return fx.invoke(method, payload);
    },
    async open() {},
  } as Transport;
  return { transport, calls };
}

async function mountOverview(later: (n: number) => Answer<never>, timing: PollTiming, firstLive = true) {
  const t = overviewTransport(later, firstLive);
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

const quotaRefusal = (retryAt: string): Answer<never> => ({ ok: false, error: { code: 'ADMIN_CHECK_FAILED', message: QUOTA_MESSAGE, retryAt } });
const running = (): Answer<never> => ({ ok: true, value: { current: runningStatus(), live: true, latestRunId: null, latestAsOf: null } }) as Answer<never>;

describe('retryReadMs: the wait before reading again after a long-wait refusal', () => {
  const t: PollTiming = { firstMs: 5000, maxMs: 30000, fixtureMs: 3000 };
  const now = Date.parse('2026-12-22T09:20:00.000Z');
  it('waits until the time Jira named plus the margin', () => {
    expect(retryReadMs('2026-12-22T10:00:00.000Z', now, t)).toBe(40 * 60_000 + QUOTA_READ_MARGIN_MS);
  });
  it('at least firstMs, at most QUOTA_READ_MAX_MS', () => {
    expect(retryReadMs('2026-12-22T09:20:00.000Z', now, { ...t, quotaMarginMs: 1 })).toBe(5000);
    expect(retryReadMs('2026-12-22T15:00:00.000Z', now, t)).toBe(QUOTA_READ_MAX_MS);
  });
  it('a time already passed with the margin, or no time, waits waitingMs (never every few seconds)', () => {
    expect(retryReadMs('2026-12-22T09:00:00.000Z', now, t)).toBe(WAITING_POLL_MS);
    expect(retryReadMs(undefined, now, { ...t, waitingMs: 1234 })).toBe(1234);
    expect(retryReadMs('not a time', now, t)).toBe(WAITING_POLL_MS);
  });
});

describe('asAnswer keeps the refusal’s retryAt', () => {
  it('keeps a time, drops anything else', () => {
    expect(asAnswer({ ok: false, error: { code: 'ADMIN_CHECK_FAILED', message: 'm', retryAt: '2026-12-22T10:00:00.000Z' } })).toEqual({ ok: false, error: { code: 'ADMIN_CHECK_FAILED', message: 'm', retryAt: '2026-12-22T10:00:00.000Z' } });
    expect(asAnswer({ ok: false, error: { code: 'ADMIN_CHECK_FAILED', message: 'm', retryAt: 'soon' } })).toEqual({ ok: false, error: { code: 'ADMIN_CHECK_FAILED', message: 'm' } });
    expect(asAnswer({ ok: false, error: { code: 'ADMIN_CHECK_FAILED', message: 'm', retryAt: 3 } })).toEqual({ ok: false, error: { code: 'ADMIN_CHECK_FAILED', message: 'm' } });
  });
});

describe('Overview while Jira’s hourly limit refuses every crawl.status read', () => {
  it('shows the wait (not an error) and makes no further read before the time Jira named', async () => {
    const retryAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const m = await mountOverview(() => quotaRefusal(retryAt), { firstMs: 20, maxMs: 40, fixtureMs: 20, waitingMs: 100_000 });
    await waitFor(() => (m.el.textContent ?? '').includes(STATUS_WAIT_NOTE), 'the status wait note');
    await wait(1200);
    // the first read (running) and one refused read; every maxMs (40 ms) would be about 30 reads
    expect(m.count('crawl.status')).toBe(2);
    const text = m.el.textContent ?? '';
    expect(text).toContain(QUOTA_MESSAGE);
    expect(text).not.toContain('Could not read the crawl status');
    expect([...m.el.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Try again');
    // the stages of the last read stay, and the run is still shown as running
    expect(text).toContain('Crawl running');
  }, 10000);

  it('reads again after the time Jira named, and the wait note goes once a read is answered', async () => {
    const retryAt = new Date(Date.now() + 300).toISOString();
    const m = await mountOverview((n) => (n === 1 ? quotaRefusal(retryAt) : running()), { firstMs: 20, maxMs: 40, fixtureMs: 20, waitingMs: 100_000, quotaMarginMs: 0 });
    await waitFor(() => (m.el.textContent ?? '').includes(STATUS_WAIT_NOTE), 'the status wait note');
    expect(m.count('crawl.status')).toBe(2);
    await waitFor(() => !(m.el.textContent ?? '').includes(STATUS_WAIT_NOTE), 'the note to go after the next read', 3000);
    expect(m.count('crawl.status')).toBeGreaterThanOrEqual(3);
  }, 10000);

  it('a stale run whose status read is refused for the hourly limit gets the error with Try again, not a promise to read by itself', async () => {
    // the page does not poll a run the last read showed as silent (live false), so it would never read again by itself
    const retryAt = new Date(Date.now() + 300).toISOString();
    let refuse = true;
    const m = await mountOverview(() => (refuse ? quotaRefusal(retryAt) : ({ ok: true, value: { current: runningStatus(), live: false, latestRunId: null, latestAsOf: null } } as Answer<never>)), { firstMs: 20, maxMs: 40, fixtureMs: 20, waitingMs: 100_000, quotaMarginMs: 50 }, false);
    await waitFor(() => /Restart crawl/.test(m.el.textContent ?? ''), 'the stale run');
    const restart = [...m.el.querySelectorAll('button')].find((b) => b.textContent === 'Restart crawl');
    await act(() => restart?.click());
    await waitFor(() => (m.el.textContent ?? '').includes('Could not read the crawl status'), 'the status error');
    const text = m.el.textContent ?? '';
    expect(text).toContain(QUOTA_MESSAGE);
    expect(text).not.toContain(STATUS_WAIT_NOTE);
    const tryAgain = [...m.el.querySelectorAll('button')].find((b) => b.textContent === 'Try again');
    expect(tryAgain).toBeDefined();
    const reads = m.count('crawl.status');
    refuse = false;
    await act(() => tryAgain?.click());
    await waitFor(() => m.count('crawl.status') === reads + 1 && !(m.el.textContent ?? '').includes('Could not read the crawl status'), 'the read after Try again');
  }, 10000);

  it('a refusal without retryAt (a burst limit, an outage) is still the error with Try again', async () => {
    const m = await mountOverview(() => ({ ok: false, error: { code: 'ADMIN_CHECK_FAILED', message: 'Config Truth could not check that you are a Jira admin: Jira answered 503 to the permission check. Try again in a moment.' } }), { firstMs: 20, maxMs: 40, fixtureMs: 20, waitingMs: 100_000 });
    await waitFor(() => (m.el.textContent ?? '').includes('Could not read the crawl status'), 'the error');
    expect(m.el.textContent).not.toContain(STATUS_WAIT_NOTE);
  }, 10000);
});

describe('quotaDeadlineMs: the time before which a refused read is not repeated', () => {
  it('is the time Jira named plus the margin, never the time the next read was timed for', () => {
    expect(quotaDeadlineMs('2026-12-22T10:00:00.000Z', { firstMs: 5000, maxMs: 30000, fixtureMs: 3000 })).toBe(Date.parse('2026-12-22T10:00:00.000Z') + QUOTA_READ_MARGIN_MS);
    expect(quotaDeadlineMs('2026-12-22T10:00:00.000Z', { firstMs: 5000, maxMs: 30000, fixtureMs: 3000, quotaMarginMs: 50 })).toBe(Date.parse('2026-12-22T10:00:00.000Z') + 50);
    expect(quotaDeadlineMs(undefined)).toBe(0);
    expect(quotaDeadlineMs('not a time')).toBe(0);
  });
});

describe('Overview: a tab hidden while Jira’s hourly limit refuses the status read', () => {
  it('hidden through the time Jira named, then shown: reads crawl.status at once, not waitingMs later', async () => {
    const retryAt = new Date(Date.now() + 300).toISOString();
    // waitingMs is far longer than the test: only the read on being shown can happen
    const m = await mountOverview((n) => (n === 1 ? quotaRefusal(retryAt) : running()), { firstMs: 20, maxMs: 40, fixtureMs: 20, waitingMs: 60_000, quotaMarginMs: 50 });
    await waitFor(() => (m.el.textContent ?? '').includes(STATUS_WAIT_NOTE), 'the status wait note');
    expect(m.count('crawl.status')).toBe(2);
    await act(() => setHidden(true));
    // past retryAt plus the margin while hidden: nothing is read
    await wait(700);
    expect(m.count('crawl.status')).toBe(2);
    await act(() => setHidden(false));
    await waitFor(() => m.count('crawl.status') >= 3, 'the read on being shown', 1000);
    await waitFor(() => !(m.el.textContent ?? '').includes(STATUS_WAIT_NOTE), 'the wait note to go once the read is answered', 1000);
  }, 10000);

  it('shown again before the time Jira named: no read (it would be refused the same way)', async () => {
    const retryAt = new Date(Date.now() + 60 * 60_000).toISOString();
    const m = await mountOverview(() => quotaRefusal(retryAt), { firstMs: 20, maxMs: 40, fixtureMs: 20, waitingMs: 60_000 });
    await waitFor(() => (m.el.textContent ?? '').includes(STATUS_WAIT_NOTE), 'the status wait note');
    expect(m.count('crawl.status')).toBe(2);
    await act(() => setHidden(true));
    await wait(100);
    await act(() => setHidden(false));
    await wait(300);
    expect(m.count('crawl.status')).toBe(2);
    expect(m.el.textContent).toContain(STATUS_WAIT_NOTE);
  }, 10000);
});
