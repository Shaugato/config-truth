// The Overview while a crawl waits out Jira's hourly limit on the app's calls (src/crawl/long-wait.ts): it says the run
// goes on by itself, reads crawl.status far less often (each read makes one Jira call, the admin check, against the
// same spent limit), and offers Continue crawl, not Restart, when the waiting run went silent (resolver crawl.start then
// goes on with that run).
//
// jsdom is loaded by path from the workspace's qa/integration package, as in pages.test.ts; the page tests are skipped
// where that package is not installed.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Answer, MethodName } from '../../src/api';
import type { CrawlStatus } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import type { Transport } from '../../ui/src/transport';
import { createFixtureTransport } from '../../ui/src/transport-fixture';
import { STALE_WAITING_NOTE, STALE_WAITING_OTHER_NOTE, WAITING_NOTE, WAITING_OTHER_NOTE, isWaitingRun, waitingCause } from '../../ui/src/pages/Overview';
import { waitingWarning } from '../../src/crawl/long-wait';
import { longWaitCause } from '../../src/jira/fetch';
import type { PollTiming } from '../../ui/src/pages/Overview';

const JSDOM_PATH = fileURLToPath(new URL('../../../../qa/integration/node_modules/jsdom/lib/api.js', import.meta.url));
const HAS_JSDOM = existsSync(JSDOM_PATH);

type ReactMod = typeof import('react');
type ClientMod = typeof import('react-dom/client');
let React: ReactMod;
let client: ClientMod;
let win: Window & typeof globalThis;

beforeAll(async () => {
  if (!HAS_JSDOM) return;
  const { JSDOM } = createRequire(import.meta.url)(JSDOM_PATH) as { JSDOM: new (html: string, o: { url: string }) => { window: Window & typeof globalThis } };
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

function overviewTransport(current: CrawlStatus, live: boolean) {
  const fx = createFixtureTransport();
  const calls: MethodName[] = [];
  const transport: Transport = {
    ...fx,
    kind: 'forge',
    async invoke(method: MethodName, payload: never) {
      calls.push(method);
      if (method === 'crawl.status') return { ok: true, value: { current, live, latestRunId: null, latestAsOf: null } } as Answer<never>;
      if (method === 'snapshot.coverage') return { ok: false, error: { code: 'NO_SNAPSHOT', message: 'No snapshot yet.' } } as Answer<never>;
      if (method === 'crawl.start') return { ok: true, value: { runId: RUN } } as Answer<never>;
      return fx.invoke(method, payload);
    },
    async open() {},
  } as Transport;
  return { transport, calls };
}

async function mountOverview(current: CrawlStatus, live: boolean, timing: PollTiming) {
  const t = overviewTransport(current, live);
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

describe.skipIf(!HAS_JSDOM)('Overview while a crawl waits because Jira asked the app to wait (not the hourly limit)', () => {
  it('a live run gets the neutral note, never the hourly-limit one', async () => {
    const m = await mountOverview(otherWaitStatus(), true, { firstMs: 20, maxMs: 40, fixtureMs: 20, waitingMs: 100_000 });
    await waitFor(() => (m.el.textContent ?? '').includes(WAITING_OTHER_NOTE), 'the neutral waiting note');
    expect(m.el.textContent).not.toContain(WAITING_NOTE);
    expect(m.el.textContent).not.toMatch(/waiting for Jira’s hourly limit/);
  }, 10000);

  it('a silent run gets the neutral stale note and Continue crawl', async () => {
    const m = await mountOverview(otherWaitStatus(), false, { firstMs: 20, maxMs: 40, fixtureMs: 20 });
    await waitFor(() => (m.el.textContent ?? '').includes(STALE_WAITING_OTHER_NOTE), 'the neutral stale note');
    expect(m.el.textContent).not.toContain(STALE_WAITING_NOTE);
    const button = [...m.el.querySelectorAll('button')].find((b) => /crawl/i.test(b.textContent ?? ''));
    expect(button?.textContent).toBe('Continue crawl');
  }, 10000);
});

describe.skipIf(!HAS_JSDOM)('Overview while a crawl waits for Jira’s hourly limit', () => {
  it('says the run goes on by itself and reads crawl.status at the waiting interval, not every few seconds', async () => {
    const m = await mountOverview(waitingStatus(), true, { firstMs: 20, maxMs: 40, fixtureMs: 20, waitingMs: 100_000 });
    await waitFor(() => (m.el.textContent ?? '').includes(WAITING_NOTE), 'the waiting note');
    await wait(400);
    // a running run that is not waiting would be read about every 40 ms here
    expect(m.count('crawl.status')).toBe(1);
    expect(m.el.textContent).toContain('Crawl running');
  }, 10000);

  it('a waiting run that went silent offers Continue crawl with its own note, not Restart', async () => {
    const m = await mountOverview(waitingStatus(), false, { firstMs: 20, maxMs: 40, fixtureMs: 20 });
    await waitFor(() => (m.el.textContent ?? '').includes(STALE_WAITING_NOTE), 'the stale waiting note');
    const button = [...m.el.querySelectorAll('button')].find((b) => /crawl/i.test(b.textContent ?? ''));
    expect(button?.textContent).toBe('Continue crawl');
    expect(m.el.textContent).not.toContain('Restart to run it again');
    expect(m.el.textContent).not.toContain(WAITING_NOTE);
  }, 10000);

  it('a silent run that was not waiting still offers Restart crawl', async () => {
    const st = waitingStatus();
    st.stages.fieldConfigs.warnings = [];
    const m = await mountOverview(st, false, { firstMs: 20, maxMs: 40, fixtureMs: 20 });
    await waitFor(() => (m.el.textContent ?? '').includes('Restart to run it again'), 'the stale note');
    const button = [...m.el.querySelectorAll('button')].find((b) => /crawl/i.test(b.textContent ?? ''));
    expect(button?.textContent).toBe('Restart crawl');
  }, 10000);
});
