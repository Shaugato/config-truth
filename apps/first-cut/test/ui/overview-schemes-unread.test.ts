// The Overview on a field-schemes site whose field schemes the crawl could not read: the Field schemes stage failed, and
// the Field configurations stage found the site runs Jira's field schemes and skipped itself as not used. The stage row
// and the activity trace must not say the previous stage read the field schemes, and the Field model row says what the
// Fields and Field pages say: field schemes, not read.
//
// jsdom is loaded by path from the workspace's qa/integration package, as in pages.test.ts; the page tests are skipped
// where that package is not installed.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Answer, MethodName } from '../../src/api';
import { NOT_USED_WARNING } from '../../src/crawl/field-configs';
import type { CrawlStatus, Snapshot } from '../../src/model/types';
import type { Transport } from '../../ui/src/transport';
import { createFixtureTransport } from '../../ui/src/transport-fixture';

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

async function waitFor(pred: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(() => sleep(10));
  }
}

const UNREAD_NOTE = 'Not used on this site: it runs Jira’s field schemes, but the Field schemes stage did not finish, so they were not read.';

/** The fixture site after a failed fieldSchemes stage (the consumer drops what a failed stage stored). */
function schemesUnread(s: Snapshot): void {
  s.stages.fieldSchemes = { ...s.stages.fieldSchemes, status: 'failed', error: 'Jira answered 503 on /rest/api/3/config/fieldschemes/36/fields', warnings: [] };
  s.stages.fieldConfigs = { ...s.stages.fieldConfigs, status: 'skipped', error: null, warnings: [NOT_USED_WARNING] };
  s.fieldSchemes = [];
  s.fieldSchemeItems = [];
  s.workTypes = [];
  s.projectWorkTypes = [];
}

async function mountOverview(change?: (s: Snapshot) => void) {
  const fx = createFixtureTransport();
  change?.(fx.backend.snapshot);
  const snap = fx.backend.snapshot;
  const current: CrawlStatus = { runId: snap.runId, startedAt: snap.asOf, finishedAt: snap.asOf, state: 'done', stages: snap.stages, lastEventAt: snap.asOf };
  const transport: Transport = {
    ...fx,
    kind: 'forge',
    async invoke(method: MethodName, payload: never) {
      if (method === 'crawl.status') return { ok: true, value: { current, live: false, latestRunId: snap.runId, latestAsOf: snap.asOf } } as Answer<never>;
      return fx.invoke(method, payload);
    },
    async open() {},
  } as Transport;
  const { OverviewPage } = await import('../../ui/src/pages/Overview');
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const root = client.createRoot(el);
  await act(() => root.render(React.createElement(OverviewPage, { transport })));
  unmounts.push(async () => {
    await act(() => root.unmount());
    el.remove();
  });
  return el;
}

/** The Field model row's value. */
function modelRow(el: HTMLElement): string {
  const dts = [...el.querySelectorAll('dt')];
  const dt = dts.find((d) => d.textContent === 'Field model');
  return dt?.nextElementSibling?.textContent ?? '';
}

describe.skipIf(!HAS_JSDOM)('Overview: field schemes not read on a field-schemes site', () => {
  it('the Field configurations row and the trace say the field schemes were not read, and the Field model row says field schemes, not read', async () => {
    const el = await mountOverview(schemesUnread);
    await waitFor(() => modelRow(el) !== '', 'the Field model row');
    expect(modelRow(el)).toBe('Field schemes (not read: the Field schemes stage did not finish)');
    const rows = [...el.querySelectorAll('tbody tr')].map((tr) => tr.textContent ?? '');
    const fc = rows.find((r) => r.startsWith('Field configurations'));
    expect(fc).toContain(UNREAD_NOTE);
    const text = el.textContent ?? '';
    expect(text).toContain('Field configurations: not used on this site: it runs Jira’s field schemes, but the Field schemes stage did not finish, so they were not read.');
    expect(text).not.toContain('which the previous stage read');
    expect(text).not.toContain('not known: the Field schemes stage did not finish');
  });

  it('with the field schemes read, the row keeps saying the previous stage read them', async () => {
    const el = await mountOverview();
    await waitFor(() => modelRow(el) !== '', 'the Field model row');
    expect(modelRow(el)).toBe('Field schemes (where a field is available and required is set per field scheme)');
    expect(el.textContent).toContain('Not used on this site: it uses field schemes, which the previous stage read.');
    expect(el.textContent).not.toContain(UNREAD_NOTE);
  });
});
