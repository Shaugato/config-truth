// How often the Overview reads snapshot.coverage. Every snapshot.coverage call on Forge makes one Jira call (the admin
// check, which counts against Jira's hourly quota on the app's calls) and a few KVS reads. The page reads it once when it
// opens, and again only when that answer is not about the snapshot crawl.status names (latestRunId): a crawl that
// finishes while the page is open, or one published between the page's two first reads. Opening the page on a finished
// run reads it once, not twice.
//
// jsdom is loaded by path from the workspace's qa/integration package, as in pages.test.ts; the page tests are skipped
// where that package is not installed.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Answer, AnswerOf, MethodName } from '../../src/api';
import type { CrawlStatus } from '../../src/model/types';
import type { Transport } from '../../ui/src/transport';
import { createFixtureTransport } from '../../ui/src/transport-fixture';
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

/** Waits `ms` in short steps inside act, so React applies the page's state updates as they come. */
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

const R0 = '20261220T010000Z-aaaa';
const R1 = '20261221T020000Z-bbbb';

/** The fixture's finished run, renamed. */
function doneStatus(runId: string): CrawlStatus {
  const t = createFixtureTransport();
  const c = JSON.parse(JSON.stringify(t.backend.current)) as CrawlStatus;
  return { ...c, runId, state: 'done', finishedAt: '2026-12-21T02:10:00.000Z', lastEventAt: '2026-12-21T02:10:00.000Z' };
}

/** A running crawl as the fixture reports it once started. */
function runningStatus(runId: string): CrawlStatus {
  const t = createFixtureTransport();
  t.backend.start();
  const c = JSON.parse(JSON.stringify(t.backend.current)) as CrawlStatus;
  return { ...c, runId };
}

function failedStatus(runId: string): CrawlStatus {
  return { ...runningStatus(runId), state: 'failed', finishedAt: '2026-12-21T02:10:00.000Z' };
}

/** What crawl.status answers on its n-th call (0-based): the current run and the run the stored snapshot is from. */
type StatusScript = (n: number) => { current: CrawlStatus | null; latestRunId: string | null };
/** What snapshot.coverage answers on its n-th call: the run its snapshot is from, null for NO_SNAPSHOT, or an error code. */
type CoverageScript = (n: number) => { runId: string | null } | { error: string };

const timing: PollTiming = { firstMs: 30, maxMs: 60, fixtureMs: 30 };

/** A transport that counts every call: crawl.status and snapshot.coverage follow the scripts, the rest the fixture. */
function scriptedTransport(statusAt: StatusScript, coverageAt: CoverageScript, kind: Transport['kind'] = 'forge') {
  const fx = createFixtureTransport();
  const calls: MethodName[] = [];
  const coverageRuns: (string | null)[] = [];
  let statusN = 0;
  let coverageN = 0;
  const transport: Transport = {
    ...fx,
    kind,
    async invoke(method: MethodName, payload: never) {
      calls.push(method);
      if (method === 'crawl.status') {
        const s = statusAt(statusN++);
        return { ok: true, value: { current: s.current, live: s.current?.state === 'running', latestRunId: s.latestRunId, latestAsOf: s.latestRunId ? '2026-12-21T02:10:00.000Z' : null } } as Answer<never>;
      }
      if (method === 'snapshot.coverage') {
        const c = coverageAt(coverageN++);
        if ('error' in c) return { ok: false, error: { code: c.error, message: 'Jira refused the call.' } } as Answer<never>;
        if (c.runId === null) return { ok: false, error: { code: 'NO_SNAPSHOT', message: 'No snapshot yet.' } } as Answer<never>;
        const base = await fx.invoke('snapshot.coverage', {});
        if (!base.ok) throw new Error('the fixture has no coverage');
        coverageRuns.push(c.runId);
        return { ok: true, value: { ...base.value, runId: c.runId } as AnswerOf<'snapshot.coverage'> } as Answer<never>;
      }
      return fx.invoke(method, payload);
    },
    async open() {},
  } as Transport;
  return { transport, calls, coverageRuns };
}

async function mount(node: ReturnType<ReactMod['createElement']>): Promise<HTMLElement> {
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const root = client.createRoot(el);
  await act(() => root.render(node));
  unmounts.push(async () => {
    await act(() => root.unmount());
    el.remove();
  });
  return el;
}

async function mountOverview(statusAt: StatusScript, coverageAt: CoverageScript) {
  const t = scriptedTransport(statusAt, coverageAt);
  const { OverviewPage } = await import('../../ui/src/pages/Overview');
  const el = await mount(React.createElement(OverviewPage, { transport: t.transport, pollTiming: timing }));
  return { ...t, el, count: (m: MethodName) => t.calls.filter((c) => c === m).length };
}

describe.skipIf(!HAS_JSDOM)('Overview: snapshot.coverage is read once per open, and again only for a newer snapshot', () => {
  it('opening the Overview on a finished run reads snapshot.coverage once (one admin check, not two)', async () => {
    const m = await mountOverview(() => ({ current: doneStatus(R1), latestRunId: R1 }), () => ({ runId: R1 }));
    await waitFor(() => (m.el.textContent ?? '').includes('Field model'), 'the coverage answer');
    await wait(300);
    expect(m.count('crawl.status')).toBe(1);
    expect(m.count('snapshot.coverage')).toBe(1);
  }, 10000);

  it('a crawl that finishes while the page is open reads snapshot.coverage once more, and the page shows the new run', async () => {
    let published = R0;
    const m = await mountOverview(
      (n) => {
        if (n < 2) return { current: runningStatus(R1), latestRunId: R0 };
        published = R1;
        return { current: doneStatus(R1), latestRunId: R1 };
      },
      () => ({ runId: published }),
    );
    await waitFor(() => m.coverageRuns.includes(R1), 'the coverage of the new run');
    await wait(300);
    expect(m.count('snapshot.coverage')).toBe(2);
    expect(m.coverageRuns).toEqual([R0, R1]);
  }, 10000);

  it('a run published between the first status read and the first coverage read: the coverage is read once more', async () => {
    const m = await mountOverview(() => ({ current: doneStatus(R1), latestRunId: R1 }), (n) => ({ runId: n === 0 ? R0 : R1 }));
    await waitFor(() => m.coverageRuns.includes(R1), 'the coverage of the new run');
    await wait(300);
    expect(m.count('snapshot.coverage')).toBe(2);
  }, 10000);

  it('the first crawl on a site with no snapshot: NO_SNAPSHOT, then one more read once the status names the new snapshot', async () => {
    let published: string | null = null;
    const m = await mountOverview(
      (n) => {
        if (n < 2) return { current: runningStatus(R1), latestRunId: null };
        published = R1;
        return { current: doneStatus(R1), latestRunId: R1 };
      },
      () => ({ runId: published }),
    );
    await waitFor(() => (m.el.textContent ?? '').includes('No snapshot yet'), 'the no-snapshot line');
    await waitFor(() => m.coverageRuns.includes(R1), 'the coverage of the first snapshot');
    await wait(300);
    expect(m.count('snapshot.coverage')).toBe(2);
    expect(m.el.textContent).not.toContain('No snapshot yet');
  }, 10000);

  it('a run that fails while the page is open stores no snapshot, so snapshot.coverage is not read again', async () => {
    const m = await mountOverview((n) => ({ current: n < 2 ? runningStatus(R1) : failedStatus(R1), latestRunId: R0 }), () => ({ runId: R0 }));
    await waitFor(() => m.count('crawl.status') >= 3, 'the failed status');
    await wait(300);
    expect(m.count('snapshot.coverage')).toBe(1);
  }, 10000);

  it('a refused coverage read about the snapshot the status names is not repeated by itself: Try again does that', async () => {
    const m = await mountOverview(() => ({ current: doneStatus(R1), latestRunId: R1 }), (n) => (n === 0 ? { error: 'RATE_LIMITED' } : { runId: R1 }));
    await waitFor(() => (m.el.textContent ?? '').includes('Could not read the coverage'), 'the coverage error');
    await wait(300);
    expect(m.count('snapshot.coverage')).toBe(1);
  }, 10000);

  it('App: opening the app reads snapshot.coverage once; a click on Overview reads it once more, not twice', async () => {
    const t = scriptedTransport(() => ({ current: doneStatus(R1), latestRunId: R1 }), () => ({ runId: R1 }), 'fixture');
    const { App } = await import('../../ui/src/App');
    const el = await mount(React.createElement(App, { transport: t.transport }));
    const count = (m: MethodName) => t.calls.filter((c) => c === m).length;
    await waitFor(() => (el.textContent ?? '').includes('Field model'), 'the Overview coverage');
    await wait(300);
    expect(count('crawl.status')).toBe(1);
    expect(count('snapshot.coverage')).toBe(1);
    const nav = [...el.querySelectorAll<HTMLButtonElement>('.nav__item')].find((b) => b.textContent === 'Overview');
    if (!nav) throw new Error('no Overview nav item');
    await act(() => nav.click());
    await waitFor(() => count('crawl.status') === 2, 'the second status read');
    await wait(300);
    expect(count('snapshot.coverage')).toBe(2);
  }, 10000);
});
