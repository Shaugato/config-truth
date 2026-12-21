// How often the Overview reads crawl.status while a crawl runs. Every crawl.status call on Forge makes one Jira call
// (the admin check), and that call counts against Jira's hourly quota on the app's calls, which by default every site
// that installs the app shares. So the page backs off while the stage table says the same, starts again from the short
// wait when it changes, and does not read at all while its tab is hidden. The fixture keeps its fixed 3 s demo pace.
//
// jsdom is loaded by path from the workspace's qa/integration package, as in pages.test.ts; the page tests are skipped
// where that package is not installed.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Answer, MethodName } from '../../src/api';
import type { CrawlStatus } from '../../src/model/types';
import type { Transport } from '../../ui/src/transport';
import { createFixtureTransport } from '../../ui/src/transport-fixture';
import { POLL_TIMING, nextPollMs } from '../../ui/src/pages/Overview';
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
  if (HAS_JSDOM) setHidden(false);
});

async function act(fn: () => unknown | Promise<unknown>): Promise<void> {
  await React.act(async () => {
    await fn();
  });
}

function setHidden(hidden: boolean): void {
  Object.defineProperty(win.document, 'visibilityState', { value: hidden ? 'hidden' : 'visible', configurable: true });
  win.document.dispatchEvent(new win.Event('visibilitychange'));
}

/** A running crawl as the fixture reports it once started. */
function runningStatus(): CrawlStatus {
  const t = createFixtureTransport();
  t.backend.start();
  return JSON.parse(JSON.stringify(t.backend.current)) as CrawlStatus;
}

/**
 * The Overview over a transport of the given kind. crawl.status answers `statusAt(n)` for the n-th call (0-based) and
 * every call's time is recorded; other methods go to the fixture.
 */
async function mountOverview(kind: Transport['kind'], statusAt: (n: number) => CrawlStatus, timing: PollTiming) {
  const fx = createFixtureTransport();
  const statusTimes: number[] = [];
  const transport: Transport = {
    ...fx,
    kind,
    async invoke(method: MethodName, payload: never) {
      if (method === 'crawl.status') {
        const n = statusTimes.length;
        statusTimes.push(Date.now());
        return { ok: true, value: { current: statusAt(n), live: true, latestRunId: null, latestAsOf: null } } as Answer<never>;
      }
      return fx.invoke(method, payload);
    },
    async open() {},
  } as Transport;
  const { OverviewPage } = await import('../../ui/src/pages/Overview');
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const root = client.createRoot(el);
  await act(() => root.render(React.createElement(OverviewPage, { transport, pollTiming: timing })));
  unmounts.push(async () => {
    await act(() => root.unmount());
    el.remove();
  });
  return { el, statusTimes };
}

/** Waits `ms` in short steps inside act, so React applies the page's state updates as they come. */
async function wait(ms: number): Promise<void> {
  const end = Date.now() + ms;
  while (Date.now() < end) await act(() => sleep(10));
}

const gaps = (times: readonly number[]) => times.slice(1).map((t, i) => t - (times[i] ?? t));

describe('the Overview reads crawl.status less often while nothing changes', () => {
  it('nextPollMs: 5 s, then twice as long while nothing changes, at most 30 s; a change starts again at 5 s', () => {
    expect(POLL_TIMING).toEqual({ firstMs: 5000, maxMs: 30000, fixtureMs: 3000 });
    const waits: number[] = [POLL_TIMING.firstMs];
    for (let i = 0; i < 5; i++) waits.push(nextPollMs(waits.at(-1) ?? 0, false));
    expect(waits).toEqual([5000, 10000, 20000, 30000, 30000, 30000]);
    expect(nextPollMs(30000, true)).toBe(5000);
  });

  it('an hour-long crawl whose stage table stays the same costs about 120 status reads (one admin check each), not 1,200', () => {
    let ms = POLL_TIMING.firstMs;
    let at = 0;
    let reads = 0;
    while (at + ms <= 3600_000) {
      at += ms;
      reads++;
      ms = nextPollMs(ms, false);
    }
    expect(reads).toBeLessThan(130);
    // the old fixed 3-second poll made 1,200
    expect(3600_000 / 3000).toBe(1200);
  });
});

describe.skipIf(!HAS_JSDOM)('Overview page: the crawl.status poll backs off, resets on a change, and stops while the tab is hidden', () => {
  const timing: PollTiming = { firstMs: 60, maxMs: 240, fixtureMs: 60 };

  it('in Jira: while the status says the same, each wait is twice the one before, up to the cap', async () => {
    const same = runningStatus();
    const slow: PollTiming = { firstMs: 80, maxMs: 320, fixtureMs: 80 };
    const m = await mountOverview('forge', () => same, slow);
    await wait(2000);
    const g = gaps(m.statusTimes);
    // the first read is the mount; then waits of about 80, 160, 320, 320, ... ms (timers may run a little late)
    expect(g.length).toBeGreaterThanOrEqual(5);
    expect(g[1]!).toBeGreaterThanOrEqual(150);
    expect(g[2]!).toBeGreaterThanOrEqual(300);
    for (const x of g.slice(2)) {
      expect(x).toBeGreaterThanOrEqual(300);
      expect(x).toBeLessThan(320 * 1.5);
    }
    // a fixed 80 ms poll would have made about 25 reads in that time
    expect(m.statusTimes.length).toBeLessThanOrEqual(10);
  }, 10000);

  it('in Jira: a status that changes on every read keeps the short wait', async () => {
    const base = runningStatus();
    const m = await mountOverview('forge', (n) => ({ ...base, lastEventAt: new Date(Date.UTC(2026, 11, 22, 0, 0, n)).toISOString() }), timing);
    await wait(800);
    // about one read every 60 ms (plus render time): many more than the backed-off case
    expect(m.statusTimes.length).toBeGreaterThanOrEqual(7);
    for (const x of gaps(m.statusTimes).slice(1)) expect(x).toBeLessThan(60 * 2 + 60);
  }, 10000);

  it('in Jira: no read while the tab is hidden; one at once when it is shown again', async () => {
    const same = runningStatus();
    const m = await mountOverview('forge', () => same, timing);
    await wait(150);
    setHidden(true);
    await wait(50);
    const hiddenAt = m.statusTimes.length;
    await wait(700);
    expect(m.statusTimes.length).toBe(hiddenAt);
    const shownAt = Date.now();
    await act(() => setHidden(false));
    await wait(30);
    expect(m.statusTimes.length).toBe(hiddenAt + 1);
    expect((m.statusTimes.at(-1) ?? 0) - shownAt).toBeLessThan(30);
  }, 10000);

  it('fixture mode keeps its fixed demo pace (no Jira call is made), even when the status says the same', async () => {
    const same = runningStatus();
    const m = await mountOverview('fixture', () => same, timing);
    await wait(800);
    expect(m.statusTimes.length).toBeGreaterThanOrEqual(7);
    for (const x of gaps(m.statusTimes).slice(1)) expect(x).toBeLessThan(60 * 2 + 60);
  }, 10000);
});
