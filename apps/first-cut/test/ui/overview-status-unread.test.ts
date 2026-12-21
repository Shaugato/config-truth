// The Overview when crawl.status (and snapshot.coverage) cannot be read: Jira's hourly app quota spent (every call fails
// its admin check with ADMIN_CHECK_FAILED), STORAGE_BUSY, or a transport error. Whether a run exists is then not known,
// so the page must not say "No crawl has run yet" or "Nothing read yet", must not offer Start crawl, and must not list
// the never-read Not covered lines under a coverage error as if they were the whole answer.
//
// jsdom is loaded by path from the workspace's qa/integration package, as in pages.test.ts; the page tests are skipped
// where that package is not installed.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Answer, MethodName } from '../../src/api';
import type { Transport } from '../../ui/src/transport';
import { createFixtureTransport } from '../../ui/src/transport-fixture';
import { NEVER_READ } from '../../ui/src/format';
import { STATUS_UNREAD_ACTIVITY, STATUS_UNREAD_STAGES, STATUS_UNREAD_START } from '../../ui/src/pages/Overview';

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

const QUOTA = { code: 'ADMIN_CHECK_FAILED', message: 'Config Truth could not check that you are a Jira admin: Jira’s hourly limit on this app’s calls is used up. Try again after 16:00 UTC.' };

/**
 * The Overview over the fixture, with crawl.status and snapshot.coverage answering `fail(method)` (an error) while it
 * returns one; every other method, and those two once `fail` returns undefined, go to the fixture.
 */
async function mountOverview(fail: (method: MethodName) => { code: string; message: string } | undefined) {
  const fx = createFixtureTransport();
  const transport: Transport = {
    ...fx,
    async invoke(method: MethodName, payload: never) {
      const error = method === 'crawl.status' || method === 'snapshot.coverage' ? fail(method) : undefined;
      if (error) return { ok: false, error } as Answer<never>;
      return fx.invoke(method, payload);
    },
    async open() {},
  } as Transport;
  const { OverviewPage } = await import('../../ui/src/pages/Overview');
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const root = client.createRoot(el);
  await act(() => root.render(React.createElement(OverviewPage, { transport })));
  await act(() => sleep(30));
  unmounts.push(async () => {
    await act(() => root.unmount());
    el.remove();
  });
  return el;
}

const startButton = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => /crawl/i.test(b.textContent ?? ''));

describe.skipIf(!HAS_JSDOM)('Overview when the crawl status cannot be read', () => {
  it('says the status could not be read, not that no crawl has run; Start crawl is disabled with the reason; no never-read lines under the coverage error', async () => {
    const el = await mountOverview(() => QUOTA);
    const text = el.textContent ?? '';
    expect(text).toContain('Could not read the crawl status');
    expect(text).toContain('Try again after 16:00 UTC.');
    expect(text).not.toContain('No crawl has run yet');
    expect(text).not.toContain('Nothing read yet');
    expect(text).toContain(STATUS_UNREAD_STAGES);
    expect(text).toContain(STATUS_UNREAD_ACTIVITY);
    const btn = startButton(el);
    expect(btn?.disabled).toBe(true);
    expect(btn?.title).toBe(STATUS_UNREAD_START);
    // the coverage error is shown, and none of the never-read lines below it
    expect(text).toContain('Could not read the coverage');
    expect(el.querySelector('ul.not-covered')).toBeNull();
    for (const line of NEVER_READ) expect(text).not.toContain(line);
  });

  it('once the status reads (Try again), the page shows the real state and Start crawl is enabled again', async () => {
    let failing = true;
    const el = await mountOverview((m) => (failing && m === 'crawl.status' ? QUOTA : undefined));
    expect(startButton(el)?.disabled).toBe(true);
    failing = false;
    const retry = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Try again');
    await act(() => retry?.click());
    await act(() => sleep(30));
    const text = el.textContent ?? '';
    // the fixture's stored run: its stage table and its trace
    expect(el.querySelector('table.table')).not.toBeNull();
    expect(el.querySelector('ol.trace')).not.toBeNull();
    expect(text).not.toContain(STATUS_UNREAD_ACTIVITY);
    expect(text).not.toContain(STATUS_UNREAD_STAGES);
    expect(startButton(el)?.disabled).toBe(false);
    expect(startButton(el)?.title).toBe('');
  });

  it('with no snapshot at all (NO_SNAPSHOT) the never-read lines are the whole answer and are listed', async () => {
    const el = await mountOverview((m) => (m === 'snapshot.coverage' ? { code: 'NO_SNAPSHOT', message: 'No snapshot yet.' } : undefined));
    expect(el.querySelector('ul.not-covered')).not.toBeNull();
    expect(el.textContent).toContain(NEVER_READ[0]);
  });
});
