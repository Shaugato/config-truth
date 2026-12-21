// A field-schemes site whose field schemes the crawl could not read (the fieldSchemes stage failed, and fieldConfigs
// skipped itself as not used on this site): the field model reads 'unknown', the contexts say nothing of where a field
// is available (every field has a global context there), and the engine counts the company-managed projects, where the
// field may be available. The Fields page and the Field page say so, never "All projects (global context)".
//
// jsdom is not a dependency of this app; the workspace's qa/integration package has it. It is loaded by path at run time,
// and the suite is skipped where that package is not installed.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { MethodName } from '../../src/api';
import type { Snapshot } from '../../src/model/types';
import { NOT_USED_WARNING } from '../../src/crawl/field-configs';
import { SCHEMES_SEEN_LINE } from '../../src/crawl/field-schemes';
import { schemesUnreadReachLabel } from '../../ui/src/format';
import { FX_FIELD } from '../../ui/src/fixture-snapshot';
import type { Transport } from '../../ui/src/transport';
import { createFixtureTransport } from '../../ui/src/transport-fixture';
import type { FixtureBackend } from '../../ui/src/transport-fixture';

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

/** The fixture site after a failed fieldSchemes stage (the consumer drops what a failed stage stored). */
function schemesUnread(s: Snapshot): void {
  s.stages.fieldSchemes = { ...s.stages.fieldSchemes, status: 'failed', error: 'Jira answered 503 on /rest/api/3/config/fieldschemes/36/fields', warnings: [] };
  s.stages.fieldConfigs = { ...s.stages.fieldConfigs, status: 'skipped', error: null, warnings: [NOT_USED_WARNING] };
  s.fieldSchemes = [];
  s.fieldSchemeItems = [];
  s.workTypes = [];
  s.projectWorkTypes = [];
}

/**
 * A first crawl stopped by Jira's hourly limit in the fieldSchemes stage after it listed a scheme: the stage keeps the
 * line that the site runs field schemes, and every later stage is skipped, so fieldConfigs writes no marker.
 */
function quotaStopInFieldSchemes(s: Snapshot): void {
  schemesUnread(s);
  s.stages.fieldSchemes = { ...s.stages.fieldSchemes, error: "Jira's hourly limit on this app's calls is used up, so the crawl stopped. Start a new crawl after 10:00 UTC", warnings: [SCHEMES_SEEN_LINE] };
  s.stages.fieldConfigs = { ...s.stages.fieldConfigs, status: 'skipped', error: null, warnings: ["fieldConfigs: not read because Jira's hourly limit on this app's calls is used up"] };
}

/** A failed fieldSchemes stage with nothing saying the site runs field schemes: the field model is not known. */
function modelUnknown(s: Snapshot): void {
  schemesUnread(s);
  s.stages.fieldConfigs = { ...s.stages.fieldConfigs, status: 'failed', error: 'Jira answered 503 on /rest/api/3/fieldconfiguration', warnings: [] };
}

/** How the transport answers one call: undefined passes it to the fixture, else the wait (ms) before it does, or a refusal. */
type Hold = (method: MethodName) => { delayMs: number } | { refuse: string } | undefined;

async function mount(page: 'fields' | 'field', change?: (s: Snapshot) => void, hold?: Hold): Promise<{ el: HTMLElement; calls: MethodName[] }> {
  const t = createFixtureTransport();
  const backend: FixtureBackend = t.backend;
  change?.(backend.snapshot);
  const calls: MethodName[] = [];
  const transport: Transport = {
    ...t,
    async invoke(method, payload) {
      calls.push(method);
      const h = hold?.(method);
      if (h && 'refuse' in h) return { ok: false, error: { code: 'ADMIN_CHECK_FAILED', message: h.refuse } };
      if (h) await sleep(h.delayMs);
      return t.invoke(method, payload);
    },
    async open() {
      /* no tabs in a test */
    },
  };
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const root = client.createRoot(el);
  let node: ReturnType<ReactMod['createElement']>;
  if (page === 'fields') {
    const { FieldsPage } = await import('../../ui/src/pages/Fields');
    node = React.createElement(FieldsPage, { transport, onOpenField: () => {} });
  } else {
    const { FieldPage } = await import('../../ui/src/pages/Field');
    node = React.createElement(FieldPage, { transport, fieldId: FX_FIELD.severity, baseUrl: 'https://example.atlassian.net', onBack: () => {} });
  }
  await act(() => root.render(node));
  unmounts.push(async () => {
    await act(() => root.unmount());
    el.remove();
  });
  return { el, calls };
}

async function waitFor(pred: () => boolean, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(() => sleep(30));
  }
}

describe('schemesUnreadReachLabel', () => {
  it('says "may be available" in the company-managed projects, and why it is not known', () => {
    expect(schemesUnreadReachLabel(4)).toBe('May be available in 4 company-managed projects (field schemes not read)');
    expect(schemesUnreadReachLabel(1)).toBe('May be available in 1 company-managed project (field schemes not read)');
    expect(schemesUnreadReachLabel(-1)).toBe('May be available in every project (field schemes not read)');
    expect(schemesUnreadReachLabel(0)).toBe('No company-managed projects (field schemes not read)');
  });
});

describe.skipIf(!HAS_JSDOM)('field schemes not read on a field-schemes site: the reach the pages show', () => {
  it('Fields page: every Reach cell says the field schemes were not read, none names a context', async () => {
    const m = await mount('fields', schemesUnread);
    const reach = () => [...m.el.querySelectorAll('tbody tr')].map((tr) => tr.querySelectorAll('td')[3]?.textContent ?? '');
    await waitFor(() => reach().length > 0 && reach().every((r) => r !== '…'), 'the Reach column');
    expect(reach().every((r) => r.endsWith('(field schemes not read)'))).toBe(true);
    expect(reach().join(' ')).not.toMatch(/context/);
  });

  it('Field page: the lede and the notice say the site runs field schemes that were not read', async () => {
    const m = await mount('field', schemesUnread);
    await waitFor(() => (m.el.textContent ?? '').includes('(field schemes not read)'), 'the reach in the lede');
    const lede = m.el.querySelector('.page-lede')?.textContent ?? '';
    expect(lede).toContain('May be available in ');
    expect(lede).not.toMatch(/global context|through \d+ contexts?/);
    expect(m.el.textContent).toContain("This site runs Jira's field schemes, but the last crawl could not read them");
    expect(m.el.textContent).not.toContain('The snapshot does not say whether this site uses field schemes');
  });

  it('Field page: from first render to answer, no lede or notice names the contexts or an unknown model, and no coverage is read', async () => {
    // field.options carries schemesUnread itself, so there is no moment when the model is 'unknown' but the reason is
    // not yet known; the page reads no snapshot.coverage, which on Forge would be one more admin check
    const m = await mount('field', schemesUnread, (method) => (method === 'field.options' ? { delayMs: 300 } : method === 'snapshot.coverage' ? { refuse: 'Config Truth could not check that you are a Jira admin: Jira answered 503 to the permission check. Try again in a moment.' } : undefined));
    const ledes = new Set<string>();
    const notices = new Set<string>();
    const seen = () => {
      ledes.add(m.el.querySelector('.page-lede')?.textContent ?? '');
      for (const n of m.el.querySelectorAll('.notice')) notices.add(n.textContent ?? '');
    };
    const end = Date.now() + 8000;
    while (!(m.el.querySelector('.page-lede')?.textContent ?? '').includes('(field schemes not read)')) {
      if (Date.now() > end) throw new Error('timed out waiting for the reach in the lede');
      seen();
      await act(() => sleep(10));
    }
    for (let i = 0; i < 20; i++) {
      seen();
      await act(() => sleep(10));
    }
    const all = [...ledes];
    expect(all.length).toBeGreaterThan(1);
    for (const l of all) expect(l).not.toMatch(/global context|through \d+ contexts?/);
    for (const n of notices) expect(n).not.toContain('The snapshot does not say whether this site uses field schemes');
    expect([...notices].some((n) => n.includes("This site runs Jira's field schemes, but the last crawl could not read them"))).toBe(true);
    expect(m.calls).not.toContain('snapshot.coverage');
    expect(m.el.textContent).not.toContain('Jira answered 503 to the permission check');
  });

  it('Field page: field.options refused on such a site gives the error and Try again, and the lede names no context', async () => {
    let refuse = true;
    const m = await mount('field', schemesUnread, (method) => (method === 'field.options' && refuse ? { refuse: 'Config Truth could not check that you are a Jira admin: Jira answered 503 to the permission check. Try again in a moment.' } : undefined));
    await waitFor(() => (m.el.textContent ?? '').includes('Jira answered 503 to the permission check'), 'the field.options error');
    expect(m.el.querySelector('.page-lede')?.textContent ?? '').not.toMatch(/global context|through \d+ contexts?/);
    refuse = false;
    const retry = [...m.el.querySelectorAll('button')].find((b) => b.textContent === 'Try again');
    expect(retry).toBeDefined();
    await act(() => retry?.click());
    await waitFor(() => (m.el.querySelector('.page-lede')?.textContent ?? '').includes('(field schemes not read)'), 'the reach after Try again');
    expect(m.calls).not.toContain('snapshot.coverage');
  });

  it('a first crawl stopped by the hourly limit in the Field schemes stage: both pages say the field schemes were not read', async () => {
    const list = await mount('fields', quotaStopInFieldSchemes);
    const reach = () => [...list.el.querySelectorAll('tbody tr')].map((tr) => tr.querySelectorAll('td')[3]?.textContent ?? '');
    await waitFor(() => reach().length > 0 && reach().every((r) => r !== '…'), 'the Reach column');
    expect(reach().every((r) => r.endsWith('(field schemes not read)'))).toBe(true);
    const one = await mount('field', quotaStopInFieldSchemes);
    await waitFor(() => (one.el.querySelector('.page-lede')?.textContent ?? '').includes('(field schemes not read)'), 'the reach in the lede');
    expect(one.el.querySelector('.page-lede')?.textContent ?? '').not.toMatch(/global context/);
  });

  it('field model not known (nothing says the site runs field schemes): the reach is the contexts\', said with the model left open', async () => {
    const list = await mount('fields', modelUnknown);
    const reach = () => [...list.el.querySelectorAll('tbody tr')].map((tr) => tr.querySelectorAll('td')[3]?.textContent ?? '');
    await waitFor(() => reach().length > 0 && reach().every((r) => r !== '…'), 'the Reach column');
    expect(reach().join(' ')).not.toMatch(/global context/);
    expect(reach().filter((r) => r.endsWith('(field model not known)')).length).toBeGreaterThan(0);
    const one = await mount('field', modelUnknown);
    await waitFor(() => (one.el.querySelector('.page-lede')?.textContent ?? '').includes('(field model not known)'), 'the reach in the lede');
    expect(one.el.querySelector('.page-lede')?.textContent ?? '').not.toMatch(/global context|field schemes not read/);
  });

  it('Field page on a snapshot whose field model is known reads no coverage', async () => {
    const m = await mount('field');
    await waitFor(() => (m.el.querySelector('.page-lede')?.textContent ?? '').includes('(field schemes)') || (m.el.textContent ?? '').includes('available in'), 'the lede');
    await act(() => sleep(100));
    expect(m.calls).not.toContain('snapshot.coverage');
  });
});
