// The Field, Fields and Automation pages rendered in jsdom over the fixture transport (with per-method delays and
// failures), for these page checks: a locked field never opens on Delete, the Remove from screen chip is disabled
// for a field on no screen, the reach wording waits for the field model, the rename box is debounced and refuses the
// current name, the report stays (dimmed) while the next one loads, and Not covered dates are readable.
//
// jsdom is a devDependency of this app, loaded with require (so typecheck does not need its types).
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Answer, MethodName } from '../../src/api';
import type { Snapshot } from '../../src/model/types';
import { STAGES } from '../../src/model/types';
import { CONFIG, F, P, quillbrookSnapshot } from '../fixtures/snapshot';
import { notCovered } from '../../src/impact/text';
import { impactOf } from '../../src/impact/engine';
import type { ChangeSpec } from '../../src/impact/types';
import { FIELD_NAME_MAX, LOCKED_CONTEXT_REFUSAL, LOCKED_FIELD_REFUSAL, NAME_TOO_LONG_REFUSAL, SAME_NAME_REFUSAL } from '../../src/resolver-deps';
import { readableDates } from '../../ui/src/format';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { FX_FIELD, FX_SCHEME, fixtureSnapshot } from '../../ui/src/fixture-snapshot';
import type { Transport } from '../../ui/src/transport';
import { createFixtureTransport } from '../../ui/src/transport-fixture';
import type { FixtureBackend, FixtureOptions } from '../../ui/src/transport-fixture';
import { FIELD_NOT_IN_SNAPSHOT, KEEP_NONE_NOTE } from '../../ui/src/pages/Field';
import { JIRA_QUOTA_NOTE } from '../../ui/src/pages/Overview';


type ReactMod = typeof import('react');
type ClientMod = typeof import('react-dom/client');
let React: ReactMod;
let client: ClientMod;
let win: Window & typeof globalThis;

beforeAll(async () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (html: string, o: { url: string }) => { window: Window & typeof globalThis } };
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
  win = dom.window;
  // Node has its own navigator (a getter), so every global is defined, not assigned
  const globals: Record<string, unknown> = { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node, Event: win.Event, FileReader: win.FileReader, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  React = await import('react');
  client = await import('react-dom/client');
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Mounted {
  el: HTMLElement;
  calls: { method: MethodName; payload: unknown }[];
  unmount: () => Promise<void>;
}
const mounted: Mounted[] = [];
afterEach(async () => {
  for (const m of mounted.splice(0)) await m.unmount();
});

/** An answer a test puts in place of the fixture's: the method, the payload, and the calls the page made before it. */
type AnswerOverride = (method: MethodName, payload: unknown, earlier: Mounted['calls']) => Answer<never> | undefined;

function delayedTransport(delays: Partial<Record<MethodName, number>>, fail: Partial<Record<MethodName, boolean>>, calls: Mounted['calls'], backend?: (b: FixtureBackend) => void, answer?: AnswerOverride, fixture?: FixtureOptions): Transport {
  const t = createFixtureTransport(fixture);
  backend?.(t.backend);
  return {
    ...t,
    async invoke(method, payload) {
      const earlier = calls.slice();
      calls.push({ method, payload });
      await sleep(delays[method] ?? 0);
      if (fail[method]) return { ok: false, error: { code: 'TRANSPORT', message: 'The call to the app failed.' } } as Answer<never>;
      const override = answer?.(method, payload, earlier);
      if (override) return override;
      return t.invoke(method, payload);
    },
    async open() {
      /* no tabs in a test */
    },
  };
}

async function act(fn: () => unknown | Promise<unknown>): Promise<void> {
  await React.act(async () => {
    await fn();
  });
}

async function mountPage(
  page: 'field' | 'fields' | 'automation' | 'overview' | 'app',
  o: { fieldId?: string; fieldName?: string; delays?: Partial<Record<MethodName, number>>; fail?: Partial<Record<MethodName, boolean>>; backend?: (b: FixtureBackend) => void; answer?: AnswerOverride; fixture?: FixtureOptions } = {},
): Promise<Mounted & { backend: FixtureBackend }> {
  const calls: Mounted['calls'] = [];
  let fixture: FixtureBackend | null = null;
  const transport = delayedTransport(o.delays ?? {}, o.fail ?? {}, calls, (b) => {
    fixture = b;
    o.backend?.(b);
  }, o.answer, o.fixture);
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const root = client.createRoot(el);
  let node: ReturnType<ReactMod['createElement']>;
  if (page === 'field') {
    const { FieldPage } = await import('../../ui/src/pages/Field');
    node = React.createElement(FieldPage, { transport, fieldId: o.fieldId ?? FX_FIELD.severity, ...(o.fieldName ? { fieldName: o.fieldName } : {}), baseUrl: 'https://quillbrook.example.com', onBack: () => {} });
  } else if (page === 'fields') {
    const { FieldsPage } = await import('../../ui/src/pages/Fields');
    node = React.createElement(FieldsPage, { transport, onOpenField: () => {} });
  } else if (page === 'overview') {
    const { OverviewPage } = await import('../../ui/src/pages/Overview');
    node = React.createElement(OverviewPage, { transport });
  } else if (page === 'app') {
    const { App } = await import('../../ui/src/App');
    node = React.createElement(App, { transport: { ...transport, kind: 'fixture' } });
  } else {
    const { AutomationPage } = await import('../../ui/src/pages/Automation');
    node = React.createElement(AutomationPage, { transport });
  }
  await act(() => root.render(node));
  const m: Mounted = {
    el,
    calls,
    unmount: async () => {
      await act(() => root.unmount());
      el.remove();
    },
  };
  mounted.push(m);
  if (!fixture) throw new Error('no fixture backend');
  return { ...m, backend: fixture };
}

const settle = (ms = 60) => act(() => sleep(ms));
/** Lets the page run until `pred` holds (the engine's first answers can take a few hundred ms in a cold worker). */
async function waitFor(pred: () => boolean, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await settle(20);
  }
}
const lede = (m: Mounted) => m.el.querySelector('.page-lede')?.textContent ?? '';
const headline = (m: Mounted) => m.el.querySelector('.headline')?.textContent ?? '';
/** The headline of a Restrict to projects that keeps no project: the engine words it as narrowing, or as removing the field from every project. */
const KEEP_NONE_HEADLINE = /^(Narrowing|Removing)/;
const chips = (el: HTMLElement) => [...el.querySelectorAll<HTMLButtonElement>('.radio-row button')];
const chip = (el: HTMLElement, label: string) => {
  const c = chips(el).find((b) => b.textContent === label);
  if (!c) throw new Error(`no chip ${label}: ${chips(el).map((b) => b.textContent).join(' | ')}`);
  return c;
};
const impactCalls = (m: Mounted, kind: string) => m.calls.filter((c) => c.method === 'field.impact' && (c.payload as { change?: { kind?: string } }).change?.kind === kind);

async function typeInto(input: HTMLInputElement, text: string) {
  const setter = Object.getOwnPropertyDescriptor(win.HTMLInputElement.prototype, 'value')?.set;
  await act(() => {
    setter?.call(input, text);
    input.dispatchEvent(new win.Event('input', { bubbles: true }));
  });
}

describe('Field page (jsdom, fixture transport)', () => {
  it('a locked field (Rank) never opens on Delete: no delete call, no report, one notice when no change applies', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.rank });
    await waitFor(() => /field scheme/.test(lede(m)), 'the field options');
    await settle(100);
    const del = chip(m.el, 'Delete');
    expect(del.disabled).toBe(true);
    expect(del.getAttribute('aria-pressed')).toBe('false');
    expect(chip(m.el, 'Rename').disabled).toBe(true);
    expect(m.el.querySelector('.headline')).toBeNull();
    expect(impactCalls(m, 'delete')).toHaveLength(0);
    const enabled = chips(m.el).filter((b) => !b.disabled);
    // Rank sits on no screen and Jira withholds REMOVE and CHANGE_REQUIRED in both schemes that hold it
    expect(enabled).toHaveLength(0);
    if (enabled.length === 0) {
      expect(m.el.textContent).toContain('Jira locks this field and none of these changes apply to it.');
      expect(m.el.textContent).not.toContain('the other changes still apply');
      expect(m.el.textContent).not.toContain('Evaluating:');
    } else {
      // whatever is enabled is what the locked note names, and the pressed chip is one of them
      expect(m.el.textContent).toContain(`still ${enabled.length === 1 ? 'applies' : 'apply'}`);
      expect(enabled.some((b) => b.getAttribute('aria-pressed') === 'true')).toBe(true);
    }
  });

  it('Remove from screen is disabled, with its reason, for a field on no screen (Target release date)', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.targetReleaseDate });
    await waitFor(() => /field scheme/.test(lede(m)), 'the field options');
    const rfs = chip(m.el, 'Remove from screen');
    expect(rfs.disabled).toBe(true);
    expect(rfs.title).toBe('The field sits on no screen in the snapshot.');
    expect(m.el.textContent).toContain('Remove from screen: The field sits on no screen in the snapshot.');
    // Severity sits on screen 10062: the chip is enabled
    const sev = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => /field scheme/.test(lede(sev)), 'the field options');
    expect(chip(sev.el, 'Remove from screen').disabled).toBe(false);
  });

  // With field.options slow, Rank showed Remove from screen pressed and the note
  // "... Remove from screen still applies.", then flipped to "none of these changes apply" once the options said Rank
  // sits on no screen.
  // The lock state now comes with field.options (its summary), so while it loads the page is reading the field.
  it('a locked field (Rank) while field.options loads: no chip pressed, no "still applies", Remove from screen waits for the screens', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.rank, fieldName: 'Rank', delays: { 'field.options': 1200 } });
    await waitFor(() => chips(m.el).length === 3, 'the chips');
    await settle(200);
    // the options have not answered yet
    expect(/field scheme/.test(lede(m))).toBe(false);
    expect(m.el.textContent).toContain('Reading the field…');
    const rfs = chip(m.el, 'Remove from screen');
    expect(rfs.disabled).toBe(true);
    expect(rfs.title).toBe('Reading the field’s screens…');
    expect(chips(m.el).some((b) => b.getAttribute('aria-pressed') === 'true')).toBe(false);
    expect(m.el.textContent).not.toContain('still applies');
    expect(m.el.textContent).not.toContain('still apply');
    expect(m.el.textContent).not.toContain('none of these changes apply');
    // the loading title is not a refusal: it is not listed with the blocked chips' reasons
    expect(m.el.textContent).not.toContain('Remove from screen: Reading');
    expect(m.calls.some((c) => c.method === 'fields.list')).toBe(false);
    expect(m.el.querySelector('.toolbar')).toBeNull();
    expect(m.el.textContent).not.toContain('Evaluating:');
    expect(m.calls.filter((c) => c.method === 'field.impact')).toHaveLength(0);
    // once the options answer: Rank sits on no screen, and the page says once that no change applies
    await waitFor(() => /field scheme/.test(lede(m)), 'the field options', 8000);
    await settle(100);
    expect(chips(m.el).every((b) => b.disabled)).toBe(true);
    expect(chip(m.el, 'Remove from screen').title).toBe('The field sits on no screen in the snapshot.');
    expect(m.el.textContent).toContain('Jira locks this field and none of these changes apply to it.');
    expect(m.el.textContent).not.toContain('still appl');
    expect(m.calls.filter((c) => c.method === 'field.impact')).toHaveLength(0);
  }, 15000);

  it('an unlocked field (Severity) while field.options loads: no chip pressed and no report asked for; then Delete is pressed and Remove from screen turns on', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, delays: { 'field.options': 1200 } });
    await waitFor(() => chips(m.el).length === 3, 'the chips');
    await settle(100);
    expect(/field scheme/.test(lede(m))).toBe(false);
    expect(m.el.textContent).toContain('Reading the field…');
    expect(chips(m.el).some((b) => b.getAttribute('aria-pressed') === 'true')).toBe(false);
    const rfs = chip(m.el, 'Remove from screen');
    expect(rfs.disabled).toBe(true);
    // clicking the waiting chip does nothing: no impact call at all until the field is read
    await act(() => rfs.click());
    await settle(50);
    expect(m.calls.filter((c) => c.method === 'field.impact')).toHaveLength(0);
    await waitFor(() => /field scheme/.test(lede(m)), 'the field options', 8000);
    await waitFor(() => chip(m.el, 'Delete').getAttribute('aria-pressed') === 'true', 'Delete pressed');
    expect(chip(m.el, 'Remove from screen').disabled).toBe(false);
    expect(chip(m.el, 'Remove from screen').title).toBe('');
    expect(m.calls.some((c) => c.method === 'fields.list')).toBe(false);
  }, 15000);

  it('the lede does not use context wording before field.options names the field model, nor after it fails', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, delays: { 'field.options': 300 } });
    await settle(50);
    const before = m.el.querySelector('.page-lede')?.textContent ?? '';
    expect(before).not.toMatch(/context/);
    // the field's row (type, reach, last use) comes with field.options: until it answers, the lede is the id
    expect(before).toBe(FX_FIELD.severity);
    await settle(400);
    expect(m.el.querySelector('.page-lede')?.textContent).toContain('available in APPS, ITS through 2 field schemes');

    // field.options failing: the field's details (its row of the list) come with it, so the lede is the id alone
    const f = await mountPage('field', { fieldId: FX_FIELD.targetReleaseDate, fail: { 'field.options': true } });
    await settle();
    const failed = f.el.querySelector('.page-lede')?.textContent ?? '';
    expect(failed).not.toMatch(/context/);
    expect(failed).toBe(FX_FIELD.targetReleaseDate);
  });

  it('typing a new name asks for one impact per pause, keeps the last report on screen (dimmed), and Enter evaluates at once', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, delays: { 'field.impact': 150 } });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    await act(() => chip(m.el, 'Rename').click());
    const input = m.el.querySelector<HTMLInputElement>('input[type=text]');
    if (!input) throw new Error('no rename box');
    const name = 'Incident severity';
    for (let i = 1; i <= name.length; i++) {
      await typeInto(input, name.slice(0, i));
      await settle(40);
    }
    expect(impactCalls(m, 'rename')).toHaveLength(0);
    await waitFor(() => headline(m).includes('"Incident severity"'), 'the rename report');
    expect(impactCalls(m, 'rename')).toHaveLength(1);

    // more typing: the report stays, marked busy, and only one more call follows the pause
    const more = ' level';
    let missing = 0;
    for (let i = 1; i <= more.length; i++) {
      await typeInto(input, name + more.slice(0, i));
      await settle(40);
      const section = m.el.querySelector('section[aria-label="Impact report"]');
      if (!section) missing += 1;
      // a trailing space changes nothing (the name is trimmed), so the report is current then
      else expect(section.getAttribute('aria-busy')).toBe(i === 1 ? 'false' : 'true');
    }
    expect(missing).toBe(0);
    await waitFor(() => headline(m).includes('"Incident severity level"'), 'the second rename report');
    expect(impactCalls(m, 'rename')).toHaveLength(2);
    expect(m.el.querySelector('section[aria-label="Impact report"]')?.getAttribute('aria-busy')).toBe('false');

    // Enter evaluates without waiting for the pause
    await typeInto(input, 'Sev');
    await act(() => {
      input.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await settle(50);
    // asked for well inside the 400 ms pause
    expect(impactCalls(m, 'rename').map((c) => (c.payload as { change: { newName: string } }).change.newName)).toContain('Sev');
  });

  it('the rename box refuses the current name and a case-only change, says so, and asks for nothing', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    await act(() => chip(m.el, 'Rename').click());
    const input = m.el.querySelector<HTMLInputElement>('input[type=text]');
    if (!input) throw new Error('no rename box');
    for (const typed of ['Severity', ' Severity ', 'severity']) {
      await typeInto(input, typed);
      await settle(600);
      expect(m.el.querySelector('.headline')).toBeNull();
      expect(m.el.textContent).not.toContain('Evaluating:');
    }
    expect(impactCalls(m, 'rename')).toHaveLength(0);
    expect(m.el.textContent).toContain('differs from "Severity" only in letter case');
    await typeInto(input, 'Severity');
    await settle(20);
    expect(m.el.textContent).toContain(SAME_NAME_REFUSAL);
  });

  it('Not covered shows the automation import date in words, not as an ISO timestamp', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => m.el.querySelectorAll('.not-covered li').length > 0, 'the Not covered list');
    const lines = [...m.el.querySelectorAll('.not-covered li')].map((li) => li.textContent ?? '');
    const auto = lines.find((l) => l.startsWith('Automation rules'));
    expect(auto).toBeDefined();
    expect(auto).not.toMatch(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/);
    expect(auto).toMatch(/2026/);
  });
});

describe('Fields page (jsdom, fixture transport)', () => {
  it('Reach says nothing about contexts until snapshot.coverage names the field model', async () => {
    const m = await mountPage('fields', { delays: { 'snapshot.coverage': 300 } });
    await settle(50);
    const reach = () => [...m.el.querySelectorAll('tbody tr')].map((tr) => tr.querySelectorAll('td')[3]?.textContent ?? '');
    expect(reach().length).toBeGreaterThan(0);
    expect(reach().every((r) => r === '…')).toBe(true);
    await settle(400);
    expect(reach().some((r) => r.includes('(field schemes)'))).toBe(true);
    expect(reach().join(' ')).not.toMatch(/context/);

    const f = await mountPage('fields', { fail: { 'snapshot.coverage': true } });
    await settle();
    const failed = [...f.el.querySelectorAll('tbody tr')].map((tr) => tr.querySelectorAll('td')[3]?.textContent ?? '');
    expect(failed.join(' ')).not.toMatch(/context|field schemes/);
  });
});

describe('Automation page (jsdom, fixture transport)', () => {
  it('tells the admin that each file adds to the current import, not that a second file is simply fine', async () => {
    const m = await mountPage('automation');
    await settle();
    const text = m.el.textContent ?? '';
    expect(text).not.toContain('split exports are fine, import each');
    expect(text).toContain('If the export is split, import each file: each import adds its rules to the current one.');
    expect(text).toContain('this is the time of the oldest one still in the import');
  });
});



const evaluating = (m: Mounted) => [...m.el.querySelectorAll('p')].map((p) => p.textContent ?? '').find((t) => t.startsWith('Evaluating:')) ?? '';
const lastImpact = (m: Mounted) => [...m.calls].reverse().find((c) => c.method === 'field.impact')?.payload as { change: Record<string, unknown> } | undefined;
const workTypeBox = (m: Mounted, name: string) => {
  const label = [...m.el.querySelectorAll<HTMLLabelElement>('.check-row label')].find((l) => l.textContent === name);
  const box = label?.querySelector('input');
  if (!box) throw new Error(`no work type box ${name}: ${[...m.el.querySelectorAll('.check-row label')].map((l) => l.textContent).join(', ')}`);
  return box;
};
async function selectValue(sel: HTMLSelectElement, value: string) {
  await act(() => {
    const setter = Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value')?.set;
    setter?.call(sel, value);
    sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  });
}
/** Story Points' scheme items with the given per-work-type flags (Epic 10000, Story 10014), in every scheme that holds it. */
const storyPointsFlags = (epic: boolean, story: boolean) => (b: FixtureBackend) => {
  for (const it of b.snapshot.fieldSchemeItems) {
    if (it.fieldId === FX_FIELD.storyPoints) it.workTypeRequired = [{ workTypeId: '10000', isRequired: epic }, { workTypeId: '10014', isRequired: story }];
  }
};

describe('Field page, field schemes', () => {
  it('Make required shows the live count of issues without a value in the data row (Severity, ITS scheme: 1)', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making'), 'the requirement report');
    const dataGroup = () => [...m.el.querySelectorAll('.group')].find((g) => (g.textContent ?? '').includes('without a value in "Severity"'));
    await waitFor(() => (dataGroup()?.textContent ?? '').includes('Issues without a value right now'), 'the live count');
    expect(dataGroup()?.querySelector('.live-count')?.textContent).toBe('Issues without a value right now: 1 (approximate; only issues the app can browse)');
    const counts = m.calls.filter((c) => c.method === 'field.valueCount');
    expect(counts.map((c) => c.payload)).toEqual([{ fieldId: FX_FIELD.severity }, { fieldId: FX_FIELD.severity, requiredIn: { schemeId: FX_SCHEME.its } }]);
    // the page sends no JQL: the resolver rebuilds it from the field, the scheme and the work types
    expect(JSON.stringify(counts)).not.toContain('EMPTY');
  });

  it('a field required on every work type it is limited to offers Make optional, and the card says required, not available', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.storyPoints, backend: storyPointsFlags(true, true) });
    await waitFor(() => chips(m.el).some((b) => /in field scheme$/.test(b.textContent ?? '') && /required|optional/.test(b.textContent ?? '')), 'the requirement chip');
    expect(chips(m.el).map((b) => b.textContent)).toContain('Make optional in field scheme');
    expect(chips(m.el).map((b) => b.textContent)).not.toContain('Make required in field scheme');
    expect(m.el.querySelectorAll('.card')[1]?.textContent).toContain('Default Field Scheme (PAPI, PDASH): required for Epic, Story only');
    expect(m.el.querySelectorAll('.card')[1]?.textContent).not.toContain('available');
    await act(() => chip(m.el, 'Make optional in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making'), 'the requirement report');
    expect(lastImpact(m)?.change).toEqual({ kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: false });
    // the real change, not the engine's "Already required ...; nothing changes"
    const rows = () => [...m.el.querySelectorAll('tbody tr')].map((tr) => tr.textContent ?? '').join(' | ');
    expect(rows()).toContain('"Story Points" becomes optional in "Default Field Scheme"');
    expect(rows()).not.toContain('nothing changes');
    expect(m.el.querySelector('.scheme-picker')?.textContent).toContain('holds it for Epic, Story only, required');
  });

  it('a field required on some work types and optional on others offers both directions, each limited to the work types it flips', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.storyPoints, backend: storyPointsFlags(true, false) });
    await waitFor(() => chips(m.el).some((b) => b.textContent === 'Make required in field scheme'), 'the requirement chip');
    expect(m.el.querySelectorAll('.card')[1]?.textContent).toContain('for Epic, Story only: required for Epic, optional for Story');
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making'), 'the requirement report');
    const dirs = () => [...m.el.querySelectorAll<HTMLButtonElement>('.direction-row button')];
    expect(dirs().map((b) => `${b.textContent}${b.getAttribute('aria-pressed') === 'true' ? ' [on]' : ''}`)).toEqual(['Make required for Story [on]', 'Make optional for Epic']);
    expect(lastImpact(m)?.change).toEqual({ kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: true, workTypeIds: ['10014'] });
    expect([...m.el.querySelectorAll('.check-row label')].map((l) => l.textContent)).toEqual(['Story']);
    await act(() => dirs()[1]?.click());
    await waitFor(() => headline(m).includes('optional'), 'the optional report');
    expect(chips(m.el).map((b) => b.textContent)).toContain('Make optional in field scheme');
    expect(lastImpact(m)?.change).toEqual({ kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: false, workTypeIds: ['10000'] });
    expect([...m.el.querySelectorAll('.check-row label')].map((l) => l.textContent)).toEqual(['Epic']);
  });

  it('work-type ticks do not carry over from one field-scheme change to the other', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making'), 'the requirement report');
    const sel = m.el.querySelector<HTMLSelectElement>('.scheme-picker select');
    if (!sel) throw new Error('no scheme selector');
    await selectValue(sel, FX_SCHEME.apps);
    await waitFor(() => /optional/.test(headline(m)), 'the optional report');
    await act(() => workTypeBox(m, 'Bug').click());
    await waitFor(() => evaluating(m).endsWith('for \u201cBug\u201d'), 'the Bug-only change');
    // the tick is asked for once the selectors have settled (SELECTION_DEBOUNCE_MS)
    await waitFor(() => lastImpact(m)?.change['workTypeIds'] !== undefined, 'the Bug-only impact call');
    expect(lastImpact(m)?.change).toEqual({ kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.apps, required: false, workTypeIds: ['10015'] });
    await act(() => chip(m.el, 'Remove from field scheme').click());
    await waitFor(() => headline(m).startsWith('Removing'), 'the removal report');
    expect(lastImpact(m)?.change).toEqual({ kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.apps });
    expect(evaluating(m)).not.toContain('Bug');
    expect(headline(m)).not.toContain('for Bug');
    expect(m.el.querySelectorAll<HTMLInputElement>('.check-row input:checked')).toHaveLength(0);
  });

  it('the fixture Values card has a count for Story Points (0)', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.storyPoints });
    await waitFor(() => (m.el.querySelector('.card')?.textContent ?? '').includes('Issues with a value'), 'the value count');
    const card = m.el.querySelector('.card')?.textContent ?? '';
    expect(card).toContain('Issues with a value0 (approximate; only issues the app can browse)');
    expect(card).not.toContain('unknown');
  });

  // Jira's JQL cannot use `is not EMPTY` on Rank (search counts it 0), so the card
  // shows no number and says why, as the deployed app does, and never a definite-looking 0 or the old fixture 23
  it('the fixture Values card shows Rank as unknown with the JQL check\'s reason, not a count', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.rank });
    await waitFor(() => (m.el.querySelector('.card')?.textContent ?? '').includes('Issues with a value'), 'the value count');
    const card = m.el.querySelector('.card')?.textContent ?? '';
    expect(card).toContain('Issues with a valueunknown');
    expect(card).not.toContain('(approximate');
    expect(card).toContain("Jira cannot count this field's values with JQL: The operator 'is not' is not supported by the 'cf[10019]' field.");
    expect(card).not.toMatch(/Issues with a value\d/);
  });
});

describe('Automation page matches references only against a known field list', () => {
  const EXPORT = readFileSync(fileURLToPath(new URL('../../scripts/out/automation-rule.json', import.meta.url)), 'utf8');
  async function chooseFile(m: Mounted, text: string) {
    const input = m.el.querySelector<HTMLInputElement>('input[type=file]');
    if (!input) throw new Error('no file input');
    const file = new win.File([text], 'automation-rule.json', { type: 'application/json' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(() => {
      input.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
  }
  const importButton = (m: Mounted) => [...m.el.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.textContent ?? '').startsWith('Import'));

  it('a file chosen while the field list loads is parsed again when it arrives; Import waits for it and stores every reference', async () => {
    const m = await mountPage('automation', { delays: { 'fields.list': 600 } });
    await settle();
    await chooseFile(m, EXPORT);
    await waitFor(() => (m.el.textContent ?? '').includes('Parsed automation-rule.json'), 'the parsed summary');
    expect(importButton(m)?.disabled).toBe(true);
    expect(m.el.textContent).toContain('not matched yet');
    expect(m.el.textContent).not.toContain('No rule in this file names a custom field.');
    await waitFor(() => importButton(m)?.disabled === false, 'the field list');
    // trigger by id, JQL condition by name, smart value by name: all three found once the field names are known
    expect(importButton(m)?.textContent).toBe('Import 3 references');
    await act(() => importButton(m)?.click());
    await waitFor(() => (m.el.textContent ?? '').includes('Imported 3 references'), 'the import');
    expect(m.backend.snapshot.automation?.refs.map((r) => r.asWritten).sort()).toEqual(['Severity', 'customfield_10114', '{{issue.Severity}}'].sort());
  });

  it('with no snapshot, Import is turned off and the page does not claim references by id are still matched', async () => {
    const m = await mountPage('automation', { backend: (b) => { b.latest = null; } });
    await settle();
    await chooseFile(m, EXPORT);
    await waitFor(() => (m.el.textContent ?? '').includes('Parsed automation-rule.json'), 'the parsed summary');
    const text = m.el.textContent ?? '';
    expect(text).not.toContain('References by id still are');
    expect(text).not.toContain('they are matched to fields once a crawl has completed');
    expect(text).toContain('references, by name or by id, cannot be matched until a crawl completes');
    expect(importButton(m)?.disabled).toBe(true);
    expect(m.calls.some((c) => c.method === 'automation.import')).toBe(false);
  });
});



describe('pages', () => {
  it('Overview Not covered shows the reports\' lines (no stage name twice, no info line) and says reports add change-specific lines', async () => {
    const m = await mountPage('overview');
    await waitFor(() => m.el.querySelectorAll('.not-covered li').length > 0, 'the Not covered list');
    const lines = [...m.el.querySelectorAll('.not-covered li')].map((li) => li.textContent ?? '');
    // shown only once coverage answered: never the never-read lines first
    expect(lines.some((l) => l.startsWith('JSM queues and SLAs'))).toBe(true);
    expect(lines).toEqual(notCovered(m.backend.snapshot).map(readableDates));
    expect(lines.join('\n')).not.toMatch(/: (fieldSchemes|fieldConfigs): /);
    expect(m.el.textContent).toContain('Every impact report lists these lines, and adds any that apply only to the change it judges');
    expect(m.el.textContent).not.toContain('It is listed here and on every impact report');
  });

  it('Automation: Clear import empties the file input, and the same file can be chosen and parsed again', async () => {
    const EXPORT = readFileSync(fileURLToPath(new URL('../../scripts/out/automation-rule.json', import.meta.url)), 'utf8');
    const m = await mountPage('automation');
    await waitFor(() => !(m.el.textContent ?? '').includes('Loading field names'), 'the field list');
    const choose = async () => {
      const input = m.el.querySelector<HTMLInputElement>('input[type=file]');
      if (!input) throw new Error('no file input');
      const sets: string[] = [];
      const file = new win.File([EXPORT], 'automation-rule.json', { type: 'application/json' });
      Object.defineProperty(input, 'files', { value: [file], configurable: true });
      Object.defineProperty(input, 'value', { get: () => (sets.at(-1) === '' ? '' : 'C:\\fakepath\\automation-rule.json'), set: (v: string) => sets.push(v), configurable: true });
      await act(() => {
        input.dispatchEvent(new win.Event('change', { bubbles: true }));
      });
      return { input, sets };
    };
    const first = await choose();
    // emptied as soon as the file is taken, so the browser fires change for the same file again
    expect(first.sets).toEqual(['']);
    await waitFor(() => (m.el.textContent ?? '').includes('Import 3 references'), 'the parsed summary');
    const clear = () => [...m.el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Clear import');
    await waitFor(() => clear() !== undefined, 'the Clear import button');
    await act(() => clear()?.click());
    await waitFor(() => !(m.el.textContent ?? '').includes('Import 3 references'), 'the cleared summary');
    const after = m.el.querySelector<HTMLInputElement>('input[type=file]');
    expect(after).not.toBe(first.input);
    expect(after?.value).toBe('');
    await choose();
    await waitFor(() => (m.el.textContent ?? '').includes('Import 3 references'), 'the summary of the same file again');
  });

  it('Make required with a work type ticked shows the fixture\'s live count, not "unknown" (Severity, ITS, Task: 0)', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => (m.el.querySelector('.live-count')?.textContent ?? '').includes('right now'), 'the live count');
    await act(() => workTypeBox(m, 'Task').click());
    // work type names are quoted in the Evaluating line: for “Task”
    await waitFor(() => evaluating(m).endsWith('for \u201cTask\u201d') || headline(m).includes('for Task'), 'the Task change');
    await waitFor(() => (m.el.querySelector('.live-count')?.textContent ?? '') === 'Issues without a value right now: 0 (approximate; only issues the app can browse)', 'the Task count');
    expect(m.el.textContent).not.toContain('No count for this JQL in the fixture');
  });

  it('a Field schemes row\'s disabled Open says the app has no Jira address for it, not that the site URL is unknown', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    const group = [...m.el.querySelectorAll('.group')].find((g) => g.querySelector('.group__title')?.textContent?.startsWith('Field schemes'));
    // the row's Open button (the Details toggle sits in What was found)
    const btn = group?.querySelector<HTMLButtonElement>('tbody tr td:last-child button');
    expect(btn?.disabled).toBe(true);
    expect(btn?.title).toBe('No link: this app has no Jira address for this object.');
  });

  it('the rename box stops at 255 characters, and a longer name (pasted past it) is refused and asks for nothing', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    await act(() => chip(m.el, 'Rename').click());
    const input = m.el.querySelector<HTMLInputElement>('input[type=text]');
    if (!input) throw new Error('no rename box');
    expect(input.maxLength).toBe(FIELD_NAME_MAX);
    await typeInto(input, 'x'.repeat(FIELD_NAME_MAX + 1));
    await settle(600);
    expect(m.el.textContent).toContain(NAME_TOO_LONG_REFUSAL);
    expect(impactCalls(m, 'rename')).toHaveLength(0);
    await typeInto(input, 'x'.repeat(FIELD_NAME_MAX));
    await waitFor(() => impactCalls(m, 'rename').length > 0, 'the 255-character rename');
    expect(m.el.textContent).not.toContain(NAME_TOO_LONG_REFUSAL);
  });

  it('the fixture header names the site and "Fixture data" only: no "vfixture", no FIXTURE badge', async () => {
    const m = await mountPage('app');
    await waitFor(() => (m.el.querySelector('.header__site')?.textContent ?? '').includes('quillbrook.example'), 'the header');
    const header = m.el.querySelector('.header__site')?.textContent ?? '';
    expect(header).toBe('quillbrook.example.comFixture data');
  });
});



describe('pages', () => {
  const pressed = (m: Mounted) => chips(m.el).filter((b) => b.getAttribute('aria-pressed') === 'true').map((b) => b.textContent);

  it('a locked field (Rank) whose field.options is slow opens with no change active and "Reading the field…", never Delete', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.rank, delays: { 'field.options': 800 } });
    await settle(250);
    // the lock comes with field.options, which has not answered
    expect(pressed(m)).toEqual([]);
    expect(chips(m.el).every((b) => b.disabled)).toBe(true);
    expect(m.el.textContent).toContain('Reading the field…');
    expect(m.el.textContent).not.toContain('Evaluating:');
    expect(m.el.textContent).not.toContain('Loading impact');
    expect(m.calls.some((c) => c.method === 'field.impact')).toBe(false);
    await waitFor(() => (m.el.textContent ?? '').includes('Jira locks this field and none of these changes apply to it.'), 'the locked notice');
    expect(m.el.textContent).not.toContain('Reading the field…');
    expect(chip(m.el, 'Delete').title).toBe(LOCKED_FIELD_REFUSAL);
    expect(m.calls.some((c) => c.method === 'field.impact')).toBe(false);
  });

  it('an unlocked field whose field.options is slow evaluates Delete once it answers', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, delays: { 'field.options': 500 } });
    await settle(150);
    expect(pressed(m)).toEqual([]);
    expect(m.el.textContent).toContain('Reading the field…');
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    expect(pressed(m)).toEqual(['Delete']);
    expect(evaluating(m)).toBe('Evaluating: Delete the field');
  });

  it('when field.options fails, Delete is still asked for (the page cannot know the lock)', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, fail: { 'field.options': true } });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    expect(m.el.textContent).not.toContain('Reading the field…');
  });

  it('the work-type legend says "all of these" when the scheme holds the field only for some work types (Story Points), "every work type" otherwise', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.storyPoints });
    await waitFor(() => chips(m.el).some((b) => b.textContent === 'Make required in field scheme' && !b.disabled), 'the requirement chip');
    await act(() => chip(m.el, 'Make required in field scheme').click());
    const sel = () => m.el.querySelector<HTMLSelectElement>('.scheme-picker select');
    await waitFor(() => sel() !== null, 'the scheme selector');
    await selectValue(sel() as HTMLSelectElement, FX_SCHEME.default);
    await waitFor(() => evaluating(m).includes('Default Field Scheme'), 'the Default Field Scheme change');
    const legend = () => m.el.querySelector('.check-group legend')?.textContent ?? '';
    expect([...m.el.querySelectorAll('.check-row label')].map((l) => l.textContent)).toEqual(['Epic', 'Story']);
    expect(legend()).toBe('Only for these work types (none or all ticked: all of these)');
    // Severity in ITS's scheme is held for every work type
    const s = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(s).startsWith('Deleting'), 'the Delete report');
    await act(() => chip(s.el, 'Make required in field scheme').click());
    await waitFor(() => headline(s).startsWith('Making'), 'the requirement report');
    expect(s.el.querySelector('.check-group legend')?.textContent).toBe('Only for these work types (none or all ticked: every work type)');
  });

  it('a report row whose link is an issue search opens that search on the site (the page joins any site path)', async () => {
    const opened: string[] = [];
    const base = createFixtureTransport();
    const transport: Transport = {
      ...base,
      async invoke(method, payload) {
        const a = await base.invoke(method, payload);
        if (method !== 'field.impact' || !a.ok) return a;
        // the engine owner's link for a "without a value" data row: /issues/?jql=<the row's evidence>
        const rep = structuredClone(a.value) as import('../../src/impact/types').ImpactReport;
        for (const g of rep.groups) for (const it of g.items) if (g.area === 'data' && it.evidence) it.link = `/issues/?jql=${encodeURIComponent(it.evidence)}`;
        return { ok: true, value: rep } as typeof a;
      },
      async open(url) {
        opened.push(url);
      },
    };
    const el = win.document.createElement('div');
    win.document.body.appendChild(el);
    const root = client.createRoot(el);
    const { FieldPage } = await import('../../ui/src/pages/Field');
    await act(() => root.render(React.createElement(FieldPage, { transport, fieldId: FX_FIELD.severity, baseUrl: 'https://quillbrook.example.com', onBack: () => {} })));
    const m: Mounted = { el, calls: [], unmount: async () => { await act(() => root.unmount()); el.remove(); } };
    mounted.push(m);
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    await act(() => chip(el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making'), 'the requirement report');
    const row = [...el.querySelectorAll('.group')].find((g) => (g.textContent ?? '').includes('without a value in "Severity"'));
    const open = [...(row?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) => (b.textContent ?? '').startsWith('Open'));
    if (!open) throw new Error('no Open button on the data row');
    await act(() => open.click());
    expect(opened).toEqual([`https://quillbrook.example.com/issues/?jql=${encodeURIComponent('project in (ITS) AND cf[10114] is EMPTY')}`]);
  });

  it('a report row whose issue search is too long for one Jira address has a disabled Open button that says why, and its JQL under Details', async () => {
    const opened: string[] = [];
    const base = createFixtureTransport();
    // 820 four-letter keys: the address is past the length at which Jira answers 414
    const keys = Array.from({ length: 820 }, (_, i) => `K${String(i).padStart(3, '0')}`.replace(/\d/g, (d) => String.fromCharCode(65 + Number(d))));
    const longJql = `project in (${keys.join(', ')}) AND cf[10114] is not EMPTY`;
    const transport: Transport = {
      ...base,
      async invoke(method, payload) {
        const a = await base.invoke(method, payload);
        if (method !== 'field.impact' || !a.ok) return a;
        // a "may hold values" row of a scheme with many projects: no evidence of its own, the search only in the link
        const rep = structuredClone(a.value) as import('../../src/impact/types').ImpactReport;
        for (const g of rep.groups) for (const it of g.items) if (g.area === 'data' && it.objectKind === 'issues') { it.evidence = null; it.link = `/issues/?jql=${encodeURIComponent(longJql)}`; }
        return { ok: true, value: rep } as typeof a;
      },
      async open(url) {
        opened.push(url);
      },
    };
    const el = win.document.createElement('div');
    win.document.body.appendChild(el);
    const root = client.createRoot(el);
    const { FieldPage } = await import('../../ui/src/pages/Field');
    await act(() => root.render(React.createElement(FieldPage, { transport, fieldId: FX_FIELD.severity, baseUrl: 'https://example.atlassian.net', onBack: () => {} })));
    const m: Mounted = { el, calls: [], unmount: async () => { await act(() => root.unmount()); el.remove(); } };
    mounted.push(m);
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    await act(() => chip(el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making'), 'the requirement report');
    const row = [...el.querySelectorAll('tr')].find((r) => (r.textContent ?? '').includes('without a value in "Severity"'));
    const open = [...(row?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) => (b.textContent ?? '').startsWith('Open'));
    if (!open) throw new Error('no Open button on the data row');
    expect(open.disabled).toBe(true);
    expect(open.title).toBe('No link: this search is too long for one Jira address. Its JQL is under Details.');
    await act(() => open.click());
    expect(opened).toEqual([]);
    const details = row?.querySelector('.row-details');
    expect(details?.textContent ?? '').toContain('Issue search (too long to open from here)');
    expect(details?.textContent ?? '').toContain(longJql);
  });

  it('the Automation page says what is sent: every rule id, and for each field reference the rule, the component and the text', async () => {
    const m = await mountPage('automation');
    await settle();
    const text = lede(m);
    expect(text).not.toContain('Nothing leaves your browser but the field references');
    expect(text).toContain('The app receives the id of every rule in the file');
    expect(text).toContain('the rule’s name, state and projects, the component, where it sits in the rule and the text that names the field');
    expect(text).toContain('The rest of the file stays in your browser.');
  });

  const SEEDED_RULE = (JSON.parse(readFileSync(fileURLToPath(new URL('../../scripts/out/automation-rule.json', import.meta.url)), 'utf8')) as { rule: Record<string, unknown> }).rule;
  const bigExport = (n: number) => JSON.stringify({ rules: Array.from({ length: n }, (_, i) => ({ ...SEEDED_RULE, uuid: `rule-${String(i).padStart(4, '0')}`, name: `Escalate S1 incidents ${i + 1}` })) });
  async function chooseExport(m: Mounted, text: string) {
    const input = m.el.querySelector<HTMLInputElement>('input[type=file]');
    if (!input) throw new Error('no file input');
    const file = new win.File([text], 'automation-rules.json', { type: 'application/json' });
    Object.defineProperty(input, 'files', { value: [file], configurable: true });
    await act(() => {
      input.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
  }
  const importBtn = (m: Mounted) => [...m.el.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.textContent ?? '').startsWith('Import'));

  it('a 2,100-reference export is imported in parts under 400 KB, each of whole rules, and every reference is stored', async () => {
    // no earlier import, so the store holds exactly what the parts carried
    const m = await mountPage('automation', { backend: (b) => { b.snapshot.automation = null; } });
    await waitFor(() => !(m.el.textContent ?? '').includes('Loading field names'), 'the field list');
    await chooseExport(m, bigExport(700));
    await waitFor(() => importBtn(m)?.textContent === 'Import 2100 references', 'the parsed summary', 15000);
    await act(() => importBtn(m)?.click());
    await waitFor(() => (m.el.textContent ?? '').includes('Imported 2'), 'the import', 15000);
    const sent = m.calls.filter((c) => c.method === 'automation.import').map((c) => c.payload as { ruleIds: string[]; refs: { ruleId: string }[] });
    expect(sent.length).toBeGreaterThan(1);
    for (const p of sent) {
      expect(new TextEncoder().encode(JSON.stringify(p)).length).toBeLessThanOrEqual(400_000);
      for (const r of p.refs) expect(p.ruleIds).toContain(r.ruleId);
    }
    expect(m.el.textContent).toContain(`in ${sent.length} parts`);
    expect(m.backend.snapshot.automation?.refs).toHaveLength(2100);
    expect(m.backend.snapshot.automation?.ruleCount).toBe(700);
  }, 30000);

  it('when a part before the last fails, the page says nothing of the file was imported (its parts are stored together) and names every rule', async () => {
    const calls: Mounted['calls'] = [];
    const base = createFixtureTransport();
    const storedImport = () => base.backend.snapshot.automation;
    base.backend.snapshot.automation = null;
    let n = 0;
    const transport: Transport = {
      ...base,
      async invoke(method, payload) {
        calls.push({ method, payload });
        if (method === 'automation.import' && ++n === 1) return { ok: false, error: { code: 'TRANSPORT', message: 'The call to the app failed.' } } as Answer<never>;
        return base.invoke(method, payload);
      },
      async open() {},
    };
    const el = win.document.createElement('div');
    win.document.body.appendChild(el);
    const root = client.createRoot(el);
    const { AutomationPage } = await import('../../ui/src/pages/Automation');
    await act(() => root.render(React.createElement(AutomationPage, { transport })));
    const m: Mounted = { el, calls, unmount: async () => { await act(() => root.unmount()); el.remove(); } };
    mounted.push(m);
    await waitFor(() => !(el.textContent ?? '').includes('Loading field names'), 'the field list');
    await chooseExport(m, bigExport(700));
    await waitFor(() => importBtn(m)?.textContent === 'Import 2100 references', 'the parsed summary', 15000);
    await act(() => importBtn(m)?.click());
    await waitFor(() => (el.textContent ?? '').includes('The import failed at part 1 of 2'), 'the failure', 15000);
    expect(calls.filter((c) => c.method === 'automation.import')).toHaveLength(1);
    const text = el.textContent ?? '';
    expect(text).toContain('Nothing from this file was imported: its parts are added to the import together, when the last one arrives.');
    expect(text).not.toContain('were imported (');
    expect(text).toContain('700 rules were not imported');
    expect([...el.querySelectorAll('.warnings li')].map((li) => li.textContent).slice(0, 2)).toEqual(['Escalate S1 incidents 1', 'Escalate S1 incidents 2']);
    expect([...el.querySelectorAll('.warnings li')].at(-1)?.textContent).toBe(`and ${700 - 20} more`);
    expect(text).not.toContain('may or may not');
    // nothing was staged or stored: the stored import is as it was (none)
    expect(storedImport()).toBeNull();
  }, 30000);
});

describe('page checks (jsdom, fixture transport)', () => {
  const crawlBtn = (m: Mounted) => [...m.el.querySelectorAll<HTMLButtonElement>('button')].find((b) => /crawl/i.test(b.textContent ?? ''));
  const statusCalls = (m: Mounted) => m.calls.filter((c) => c.method === 'crawl.status').length;

  it('Overview: the "queued … checks its progress" notice goes once the started run finishes, and says it finished', async () => {
    const m = await mountPage('overview');
    await waitFor(() => crawlBtn(m)?.textContent === 'Start crawl' && crawlBtn(m)?.disabled === false, 'the crawl status');
    await act(() => crawlBtn(m)?.click());
    await waitFor(() => (m.el.textContent ?? '').includes('queued. This page checks its progress while it runs.'), 'the queued notice');
    const runId = m.backend.current?.runId ?? '';
    // the run ends on the backend; the page sees it at its next poll
    for (let i = 0; i < 30 && m.backend.current?.state === 'running'; i++) m.backend.tick();
    expect(m.backend.current?.state).toBe('done');
    await waitFor(() => (m.el.textContent ?? '').includes(`Crawl ${runId} finished and stored its snapshot.`), 'the finished notice', 8000);
    expect(m.el.textContent).not.toContain('queued. This page checks its progress');
    expect(crawlBtn(m)?.textContent).toBe('Start crawl');
  }, 15000);

  it('Overview: Start crawl refused with CRAWL_RUNNING re-reads the status, shows the running run and polls it', async () => {
    const m = await mountPage('overview');
    await waitFor(() => crawlBtn(m)?.textContent === 'Start crawl' && crawlBtn(m)?.disabled === false, 'the crawl status');
    const before = statusCalls(m);
    // another tab or admin starts a run after this page loaded
    m.backend.start();
    await act(() => crawlBtn(m)?.click());
    await waitFor(() => (m.el.textContent ?? '').includes('The crawl did not start'), 'the refusal');
    await waitFor(() => crawlBtn(m)?.textContent === 'Crawl running…', 'the running run');
    expect(statusCalls(m)).toBeGreaterThan(before);
    const afterRefusal = statusCalls(m);
    // polling has started: another status read within the 3-second interval
    await waitFor(() => statusCalls(m) > afterRefusal, 'a poll', 4500);
    expect(m.el.textContent).not.toContain('queued. This page polls');
  }, 15000);

  it('Field: when field.options fails, Remove from screen is disabled with "The field’s screens could not be read."', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.targetReleaseDate, fail: { 'field.options': true } });
    await waitFor(() => (m.el.textContent ?? '').includes('Could not read the field'), 'the options failure');
    const rfs = chip(m.el, 'Remove from screen');
    expect(rfs.disabled).toBe(true);
    expect(rfs.title).toBe('The field’s screens could not be read.');
    expect(m.el.textContent).toContain('Remove from screen: The field’s screens could not be read.');
    // the page falls back to a change it can judge; the disabled chip does not become the active one
    await act(() => rfs.click());
    await waitFor(() => (m.el.textContent ?? '').includes('Evaluating: Delete the field'), 'the Delete report');
    expect([...m.el.querySelectorAll('.toolbar')].map((t) => t.textContent).join(' ')).not.toContain('screens could not be read');
    // Severity with options answering: the chip is enabled
    const sev = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => /field scheme/.test(lede(sev)), 'the field options');
    expect(chip(sev.el, 'Remove from screen').disabled).toBe(false);
  });

  it('Automation: the parts of one file name one import, and re-importing it moves the stored import time forward', async () => {
    const SEEDED_RULE = (JSON.parse(readFileSync(fileURLToPath(new URL('../../scripts/out/automation-rule.json', import.meta.url)), 'utf8')) as { rule: Record<string, unknown> }).rule;
    const text = JSON.stringify({ rules: Array.from({ length: 700 }, (_, i) => ({ ...SEEDED_RULE, uuid: `rule-${String(i).padStart(4, '0')}`, name: `Escalate S1 incidents ${i + 1}` })) });
    const OLD = '2026-12-19T00:00:00.000Z';
    const m = await mountPage('automation', { backend: (b) => { b.snapshot.automation = null; } });
    await waitFor(() => !(m.el.textContent ?? '').includes('Loading field names'), 'the field list');
    const choose = async () => {
      const input = m.el.querySelector<HTMLInputElement>('input[type=file]');
      if (!input) throw new Error('no file input');
      Object.defineProperty(input, 'files', { value: [new win.File([text], 'automation-rules.json', { type: 'application/json' })], configurable: true });
      await act(() => {
        input.dispatchEvent(new win.Event('change', { bubbles: true }));
      });
    };
    const importBtn = () => [...m.el.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.textContent ?? '').startsWith('Import'));
    const runImport = async () => {
      await choose();
      await waitFor(() => importBtn()?.textContent === 'Import 2100 references', 'the parsed summary', 15000);
      await act(() => importBtn()?.click());
      await waitFor(() => (m.el.textContent ?? '').includes('Imported 2'), 'the import', 15000);
    };
    await runImport();
    const sent = m.calls.filter((c) => c.method === 'automation.import').map((c) => (c.payload as { part?: { importId: string; index: number; count: number } }).part);
    expect(sent.length).toBeGreaterThan(1);
    expect(new Set(sent.map((p) => p?.importId)).size).toBe(1);
    expect(sent.map((p) => p?.index)).toEqual(sent.map((_, i) => i));
    expect(sent.every((p) => p?.count === sent.length)).toBe(true);
    // as if that import had been made on an earlier day; the same export is imported again
    const stored = m.backend.snapshot.automation;
    if (!stored) throw new Error('nothing stored');
    m.backend.snapshot.automation = { ...stored, importedAt: OLD };
    const firstCalls = m.calls.length;
    await runImport();
    const again = m.calls.slice(firstCalls).filter((c) => c.method === 'automation.import').map((c) => (c.payload as { part?: { importId: string } }).part?.importId);
    expect(again[0]).not.toBe(sent[0]?.importId);
    const now = m.backend.snapshot.automation?.importedAt ?? '';
    expect(now > OLD).toBe(true);
    expect(m.backend.snapshot.automation?.ruleCount).toBe(700);
  }, 45000);
});

describe('more page checks (jsdom, fixture transport)', () => {
  const crawlBtn = (m: Mounted) => [...m.el.querySelectorAll<HTMLButtonElement>('button')].find((b) => /crawl/i.test(b.textContent ?? ''));
  const traceText = (m: Mounted) => [...m.el.querySelectorAll('.trace__text')].map((n) => n.textContent ?? '');
  const FAILED_RUN = '20261220T090000Z-ab12';
  /** what a fields-stage 503 leaves: projects done, fields failed, the run failed */
  const failRun = (b: FixtureBackend, runId: string) => {
    const c = b.current;
    if (!c || c.runId !== runId) throw new Error('no such run');
    c.stages.projects = { ...c.stages.projects, status: 'done', finishedAt: '2026-12-20T09:00:01.000Z', count: 4, calls: 1 };
    c.stages.fields = { ...c.stages.fields, status: 'failed', startedAt: '2026-12-20T09:00:01.000Z', finishedAt: '2026-12-20T09:00:02.000Z', error: 'Error: Jira answered 503' };
    c.state = 'failed';
    c.finishedAt = '2026-12-20T09:00:05.000Z';
  };

  it('Overview: after a site\'s first crawl fails, the trace says no snapshot is stored, not that an earlier one stays', async () => {
    const m = await mountPage('overview', {
      backend: (b) => {
        b.latest = null;
        b.current = { runId: FAILED_RUN, startedAt: '2026-12-20T09:00:00.000Z', finishedAt: null, state: 'running', stages: { ...b.current!.stages }, lastEventAt: '2026-12-20T09:00:05.000Z' };
        for (const k of Object.keys(b.current.stages) as (keyof typeof b.current.stages)[]) b.current.stages[k] = { ...b.current.stages[k], status: 'pending', warnings: [], error: null, count: 0, calls: 0 };
        failRun(b, FAILED_RUN);
      },
    });
    await waitFor(() => traceText(m).length > 0, 'the trace');
    expect(m.el.textContent).toContain('No completed crawl yet');
    expect(traceText(m).at(-1)).toBe(`run ${FAILED_RUN} failed; no snapshot is stored yet. Start a new crawl`);
    expect(m.el.textContent).not.toContain('earlier snapshot stays');
  });

  it('Overview: a crawl this page started that fails says what stays, from crawl.status latestRunId', async () => {
    for (const stored of [false, true]) {
      const m = await mountPage('overview', { backend: (b) => { if (!stored) { b.latest = null; b.current = null; } } });
      await waitFor(() => crawlBtn(m)?.textContent === 'Start crawl' && crawlBtn(m)?.disabled === false, 'the crawl status');
      await act(() => crawlBtn(m)?.click());
      await waitFor(() => (m.el.textContent ?? '').includes('queued.'), 'the queued notice');
      const runId = m.backend.current?.runId ?? '';
      failRun(m.backend, runId);
      const want = stored
        ? `Crawl ${runId} failed; the earlier snapshot stays. The stages below show which one stopped and why.`
        : `Crawl ${runId} failed; no snapshot is stored yet. Start a new crawl. The stages below show which one stopped and why.`;
      await waitFor(() => (m.el.textContent ?? '').includes(want), `the failed notice (snapshot stored: ${stored})`, 8000);
      expect(traceText(m).at(-1)).toBe(stored ? `run ${runId} failed; the earlier snapshot stays` : `run ${runId} failed; no snapshot is stored yet. Start a new crawl`);
      await m.unmount();
      mounted.splice(mounted.indexOf(m), 1);
    }
  }, 20000);

  it('Field: the header counts only the field schemes that make the field available ("held by 3 field schemes; available in APPS, PAPI, PDASH")', async () => {
    // the ITS scheme holds Target release date only for Epic, which ITS does not use (as scheme 35 holds Epic Name on the site)
    const m = await mountPage('field', {
      fieldId: FX_FIELD.targetReleaseDate,
      backend: (b) => {
        const its = b.snapshot.fieldSchemes.find((s) => s.id === FX_SCHEME.its);
        if (!its) throw new Error('no ITS scheme');
        if (!its.fieldIds.includes(FX_FIELD.targetReleaseDate)) its.fieldIds = [...its.fieldIds, FX_FIELD.targetReleaseDate];
        b.snapshot.fieldSchemeItems = [
          ...b.snapshot.fieldSchemeItems.filter((i) => !(i.schemeId === FX_SCHEME.its && i.fieldId === FX_FIELD.targetReleaseDate)),
          { schemeId: FX_SCHEME.its, fieldId: FX_FIELD.targetReleaseDate, isRequired: null, workTypeIds: ['10000'], workTypeRequired: [], canRemove: true, canChangeRequired: true },
        ];
      },
    });
    await waitFor(() => /field scheme/.test(lede(m)), 'the field options');
    // held by the Default, APPS and ITS schemes; ITS grants it on no work type ITS uses, so ITS is not in the list
    expect(lede(m)).toContain('held by 3 field schemes; available in APPS, PAPI, PDASH');
    expect(lede(m)).not.toContain('through 3 field schemes');
    expect(lede(m)).not.toContain('ITS');
    // a field whose every holding scheme grants it keeps the "through" wording (Severity: ITS and APPS schemes)
    const sev = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => /field scheme/.test(lede(sev)), 'the field options');
    expect(lede(sev)).toContain('available in APPS, ITS through 2 field schemes');
  });
});



describe('pages', () => {
  const title = (m: Mounted) => m.el.querySelector('h1.page-title')?.textContent ?? '';

  it('the Field page title is the field name from the route while field.options is still reading, never the raw id', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, fieldName: 'Severity', delays: { 'field.options': 1500 } });
    await settle(600);
    expect(title(m)).toBe('Severity');
    expect(title(m)).not.toBe(FX_FIELD.severity);
    await waitFor(() => (m.calls.some((c) => c.method === 'field.options') && lede(m).includes('last used')), 'the field details', 10000);
    expect(title(m)).toBe('Severity');
  });

  it('the Field page with no name in the route says it is loading the field, then shows the name; the id stays in the lede', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, delays: { 'field.options': 800 } });
    await settle(300);
    expect(title(m)).toBe('Loading field\u2026');
    expect(lede(m)).toContain(FX_FIELD.severity);
    await waitFor(() => title(m) === 'Severity', 'the field name', 10000);
  });

  it('opening a field from the Fields page carries its name: the title is "Severity" before the Field page\u2019s field.options answers, and the Field page asks for no field list', async () => {
    const m = await mountPage('app', { delays: { 'fields.list': 400, 'field.options': 400 } });
    const nav = [...m.el.querySelectorAll<HTMLButtonElement>('.nav__item')].find((b) => b.textContent === 'Custom fields');
    if (!nav) throw new Error('no Custom fields nav');
    await act(() => nav.click());
    await waitFor(() => [...m.el.querySelectorAll('.row-link')].some((b) => b.textContent === 'Severity'), 'the Fields list', 10000);
    const row = [...m.el.querySelectorAll<HTMLButtonElement>('.row-link')].find((b) => b.textContent === 'Severity');
    const listCalls = m.calls.filter((c) => c.method === 'fields.list').length;
    await act(() => row?.click());
    await settle(100);
    // the Field page's own details (field.options) have not answered yet; it never asks for the whole list
    expect(m.calls.filter((c) => c.method === 'fields.list').length).toBe(listCalls);
    expect(title(m)).toBe('Severity');
    await waitFor(() => lede(m).includes('last used'), 'the field details', 10000);
    expect(m.calls.filter((c) => c.method === 'fields.list').length).toBe(listCalls);
  });
});

// The Projects column of an impact report wraps its keys inside a capped box (styles.css
// .cell-keys__list); a table cell ignores max-width, so the keys must sit in that inner box, not straight in the cell.
describe('report Projects column', () => {
  it('report Projects cells put the project keys in a .cell-keys__list box (Target release date, Delete)', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.targetReleaseDate });
    await waitFor(() => (m.el.textContent ?? '').includes('Evaluating: Delete the field') && m.el.querySelectorAll('td.cell-keys').length > 0, 'the Delete report rows');
    const cells = [...m.el.querySelectorAll<HTMLElement>('td.cell-keys')];
    const withKeys = cells.filter((td) => !td.querySelector('.muted'));
    expect(withKeys.length).toBeGreaterThan(0);
    for (const td of withKeys) {
      const list = td.querySelector('.cell-keys__list');
      expect(list).not.toBeNull();
      expect(list?.textContent).toBe(td.textContent);
      // A row that reaches every live project says "all projects" (every key in its title)
      expect(list?.textContent).toMatch(/^([A-Z][A-Z0-9_]*(, [A-Z][A-Z0-9_]*)*|all projects)$/);
    }
    // a row with no project keeps its dash, with no list box
    for (const td of cells.filter((c) => c.querySelector('.muted'))) expect(td.querySelector('.cell-keys__list')).toBeNull();
  });
});

// Impact rows show the short summary first and keep the full consequence and the evidence behind
// one Details toggle; request type evidence names its work type; backticked operators never show as literal backticks.
describe('impact rows', () => {
  type Report = import('../../src/impact/types').ImpactReport;
  /** The Field page over the fixture, with every field.impact answer passed through `edit` (a copy of the engine's report). */
  async function mountFieldWith(fieldId: string, edit: (r: Report) => void): Promise<Mounted> {
    const base = createFixtureTransport();
    const calls: Mounted['calls'] = [];
    const transport: Transport = {
      ...base,
      async invoke(method, payload) {
        calls.push({ method, payload });
        const a = await base.invoke(method, payload);
        if (method !== 'field.impact' || !a.ok) return a;
        const rep = structuredClone(a.value) as Report;
        edit(rep);
        return { ok: true, value: rep } as typeof a;
      },
      async open() {
        /* no tabs in a test */
      },
    };
    const el = win.document.createElement('div');
    win.document.body.appendChild(el);
    const root = client.createRoot(el);
    const { FieldPage } = await import('../../ui/src/pages/Field');
    await act(() => root.render(React.createElement(FieldPage, { transport, fieldId, baseUrl: 'https://quillbrook.example.com', onBack: () => {} })));
    const m: Mounted = { el, calls, unmount: async () => { await act(() => root.unmount()); el.remove(); } };
    mounted.push(m);
    return m;
  }
  const rows = (m: Mounted) => [...m.el.querySelectorAll<HTMLTableRowElement>('section[aria-label="Impact report"] tbody tr')];
  const toggleOf = (tr: Element) => tr.querySelector<HTMLButtonElement>('button.details-toggle');
  const detailsOf = (tr: Element) => {
    const id = toggleOf(tr)?.getAttribute('aria-controls');
    return id ? (tr.ownerDocument.getElementById(id) as HTMLElement | null) : null;
  };

  it('a row shows what was found, then the summary; Details (a button with aria-expanded) reveals the consequence and the evidence', async () => {
    const m = await mountFieldWith(FX_FIELD.severity, (r) => {
      for (const g of r.groups) for (const it of g.items) it.summary = `Short outcome for ${it.objectKind} ${it.objectId}`;
    });
    await waitFor(() => headline(m).startsWith('Deleting') && rows(m).length > 0, 'the Delete report rows');
    const rep = (await createFixtureTransport().invoke('field.impact', { fieldId: FX_FIELD.severity, change: { kind: 'delete' } })) as { ok: true; value: Report };
    const items = rep.value.groups.flatMap((g) => g.items);
    expect(rows(m)).toHaveLength(items.length);
    rows(m).forEach((tr, i) => {
      const it = items[i]!;
      const cell = tr.querySelector('td.cell-what')!;
      // what was found, then the summary as the main line; the consequence is not shown until Details opens
      expect(cell.children[0]?.className).toBe('row-what');
      expect(cell.children[0]?.textContent).toBe(it.what.replace(/`/g, ''));
      expect(cell.children[1]?.className).toBe('row-summary');
      expect(cell.children[1]?.textContent).toBe(`Short outcome for ${it.objectKind} ${it.objectId}`);
      const toggle = toggleOf(tr);
      expect(toggle?.tagName).toBe('BUTTON');
      expect(toggle?.type).toBe('button');
      expect(toggle?.textContent).toBe('Details');
      expect(toggle?.getAttribute('aria-expanded')).toBe('false');
      const details = detailsOf(tr);
      expect(details?.hidden).toBe(true);
      expect(details?.querySelector('.consequence')?.textContent).toBe(it.consequence.replace(/`/g, ''));
      // one toggle per row: the old separate Evidence disclosure is gone
      expect(tr.querySelectorAll('details')).toHaveLength(0);
      expect(tr.querySelectorAll('button.details-toggle')).toHaveLength(1);
    });
    // expanding the first row with evidence shows its consequence and its evidence; a second press closes it
    const i = items.findIndex((it) => it.evidence !== null);
    const tr = rows(m)[i]!;
    await act(() => toggleOf(tr)?.click());
    expect(toggleOf(tr)?.getAttribute('aria-expanded')).toBe('true');
    const details = detailsOf(tr)!;
    expect(details.hidden).toBe(false);
    expect(details.querySelector('.consequence')?.textContent).toBe(items[i]!.consequence.replace(/`/g, ''));
    expect(details.querySelector('.row-details__label')?.textContent).toBe('Evidence');
    expect(details.querySelector('pre.evidence__body')?.textContent).toBe(items[i]!.evidence);
    // the other rows stay collapsed
    expect(rows(m).filter((r) => toggleOf(r)?.getAttribute('aria-expanded') === 'true')).toHaveLength(1);
    await act(() => toggleOf(tr)?.click());
    expect(toggleOf(tr)?.getAttribute('aria-expanded')).toBe('false');
    expect(detailsOf(tr)?.hidden).toBe(true);
  });

  it('a row with no summary (a report stored before summaries) shows its consequence in the row; Details holds only the evidence', async () => {
    const m = await mountFieldWith(FX_FIELD.severity, (r) => {
      for (const g of r.groups) for (const it of g.items) (it as { summary?: string }).summary = g.area === 'data' ? '' : undefined;
    });
    await waitFor(() => headline(m).startsWith('Deleting') && rows(m).length > 0, 'the Delete report rows');
    for (const tr of rows(m)) {
      const cell = tr.querySelector('td.cell-what')!;
      expect(cell.querySelector('.row-summary')).toBeNull();
      expect(cell.children[1]?.className).toBe('consequence');
      expect((cell.children[1]?.textContent ?? '').length).toBeGreaterThan(0);
      const details = detailsOf(tr);
      if (!details) continue;
      expect(details.querySelector('.consequence')).toBeNull();
      expect(details.querySelector('pre.evidence__body')).not.toBeNull();
    }
  });

  it('switching to another change starts every row of the new report collapsed', async () => {
    const m = await mountFieldWith(FX_FIELD.severity, (r) => {
      for (const g of r.groups) for (const it of g.items) it.summary = 'Outcome';
    });
    await waitFor(() => headline(m).startsWith('Deleting') && rows(m).length > 0, 'the Delete report rows');
    await act(() => toggleOf(rows(m)[0]!)?.click());
    expect(toggleOf(rows(m)[0]!)?.getAttribute('aria-expanded')).toBe('true');
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making') && rows(m).length > 0, 'the requirement report');
    expect(rows(m).every((tr) => toggleOf(tr)?.getAttribute('aria-expanded') === 'false')).toBe(true);
  });

  it('request type evidence names the work type with its id after it: work type "Ask a question" (10050)', async () => {
    const m = await mountFieldWith(FX_FIELD.severity, () => {});
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making') && (m.el.textContent ?? '').includes('Request type "Ask a question"'), 'the requirement report with request types');
    const evidence = (name: string) => {
      const tr = rows(m).find((r) => (r.querySelector('.row-what')?.textContent ?? '').startsWith(`Request type "${name}"`));
      if (!tr) throw new Error(`no row for request type ${name}`);
      return detailsOf(tr)?.querySelector('pre.evidence__body')?.textContent ?? '';
    };
    expect(evidence('Ask a question')).toContain('work type "Ask a question" (10050)');
    expect(evidence('Submit a request or incident')).toContain('work type "Submit a request or incident" (10049)');
    expect(evidence('Report an incident')).toContain('work type "Submit a request or incident" (10049)');
    expect(evidence('Emailed request')).toContain('work type "Emailed request" (10051)');
    for (const name of ['Ask a question', 'Submit a request or incident', 'Report an incident', 'Emailed request']) expect(evidence(name)).not.toMatch(/work type \d/);
  });

  it('backticked operators in a headline, what, summary or consequence show as inline code, never as literal backticks', async () => {
    const m = await mountFieldWith(FX_FIELD.severity, (r) => {
      r.headline = `${r.headline} (an \`is EMPTY\` clause)`;
      const it = r.groups.find((g) => g.items.length > 0)!.items[0]!;
      it.what = `${it.what} by a \`~\` clause`;
      it.summary = 'Matches no issue, `is EMPTY` included';
      it.consequence = 'a `~` clause by cf[N] still returned the stored values; whether its `is not EMPTY` clause matches was not tested';
    });
    await waitFor(() => headline(m).startsWith('Deleting') && rows(m).length > 0, 'the Delete report rows');
    const section = m.el.querySelector('section[aria-label="Impact report"]')!;
    expect(section.textContent).not.toContain('`');
    expect(headline(m)).toContain('(an is EMPTY clause)');
    expect([...section.querySelectorAll('.headline code.inline-code')].map((c) => c.textContent)).toEqual(['is EMPTY']);
    const tr = rows(m)[0]!;
    expect([...tr.querySelectorAll('.row-what code.inline-code')].map((c) => c.textContent)).toEqual(['~']);
    expect([...tr.querySelectorAll('.row-summary code.inline-code')].map((c) => c.textContent)).toEqual(['is EMPTY']);
    expect([...(detailsOf(tr)?.querySelectorAll('.consequence code.inline-code') ?? [])].map((c) => c.textContent)).toEqual(['~', 'is not EMPTY']);
  });

  it('the engine\u2019s own Severity reports (Delete and Make required) render with no literal backtick anywhere in the report', async () => {
    const m = await mountFieldWith(FX_FIELD.severity, () => {});
    await waitFor(() => headline(m).startsWith('Deleting') && rows(m).length > 0, 'the Delete report rows');
    expect(m.el.querySelector('section[aria-label="Impact report"]')?.textContent).not.toContain('`');
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making') && rows(m).length > 0, 'the requirement report');
    expect(m.el.querySelector('section[aria-label="Impact report"]')?.textContent).not.toContain('`');
  });

  // The "Issues may hold values" BREAKS rows have no evidence of their own (evidence null); Details
  // shows the issue search behind their Open link, and the page no longer claims every verdict shows evidence.
  it('a BREAKS data row with no evidence opens Details on the issue search behind Open (Severity, Delete)', async () => {
    const links: (string | null)[] = [];
    const m = await mountFieldWith(FX_FIELD.severity, (r) => {
      // the engine may later give these rows their JQL as evidence; this test pins the no-evidence case
      for (const g of r.groups) for (const it of g.items) if (it.objectKind === 'issues' && it.effect === 'BREAKS') {
        it.evidence = null;
        links.push(it.link);
      }
    });
    await waitFor(() => headline(m).startsWith('Deleting') && rows(m).length > 0, 'the Delete report rows');
    const tr = rows(m).find((r) => (r.querySelector('.row-what')?.textContent ?? '').startsWith('Issues may hold values'));
    if (!tr) throw new Error('no "Issues may hold values" row');
    expect(tr.querySelector('.effect, [class*="badge"]')?.textContent ?? tr.textContent).toMatch(/BREAKS|Breaks/i);
    await act(() => toggleOf(tr)?.click());
    const details = detailsOf(tr)!;
    expect(details.hidden).toBe(false);
    const labels = [...details.querySelectorAll('.row-details__label')].map((l) => l.textContent);
    expect(labels).toEqual(['Issue search behind Open']);
    expect(details.querySelector('pre.evidence__body')?.textContent).toBe('cf[10114] is not EMPTY');
    // the Open link searches exactly that JQL
    expect(links).toContain(`/issues/?jql=${encodeURIComponent('cf[10114] is not EMPTY')}`);
    // a row with its own evidence keeps the Evidence label and shows no search block
    const withEvidence = rows(m).find((r) => r !== tr && [...(detailsOf(r)?.querySelectorAll('.row-details__label') ?? [])].some((l) => l.textContent === 'Evidence'));
    expect(withEvidence).toBeDefined();
    expect([...detailsOf(withEvidence!)!.querySelectorAll('.row-details__label')].map((l) => l.textContent)).toEqual(['Evidence']);
  });

  it('Remove from field scheme puts the scoped issue search behind its BREAKS data row\u2019s Details', async () => {
    const m = await mountFieldWith(FX_FIELD.severity, (r) => {
      for (const g of r.groups) for (const it of g.items) if (it.objectKind === 'issues' && it.effect === 'BREAKS') it.evidence = null;
    });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    await act(() => chip(m.el, 'Remove from field scheme').click());
    await waitFor(() => headline(m).startsWith('Removing') && rows(m).some((r) => (r.querySelector('.row-what')?.textContent ?? '').startsWith('Issues in')), 'the field scheme removal report');
    const tr = rows(m).find((r) => (r.querySelector('.row-what')?.textContent ?? '').startsWith('Issues in'))!;
    const details = detailsOf(tr)!;
    expect([...details.querySelectorAll('.row-details__label')].map((l) => l.textContent)).toEqual(['Issue search behind Open']);
    expect(details.querySelector('pre.evidence__body')?.textContent).toMatch(/^project in \(.+\).* AND cf\[10114\] is not EMPTY$/);
  });

  it('the report lede and the nav hint claim evidence only where there is one', async () => {
    const m = await mountFieldWith(FX_FIELD.severity, () => {});
    await waitFor(() => headline(m).startsWith('Deleting') && rows(m).length > 0, 'the Delete report rows');
    const reportLede = m.el.querySelector('section[aria-label="Impact report"] p.muted.small')?.textContent ?? '';
    expect(reportLede).toContain('Details gives the full consequence and, where there is one, the evidence.');
    const app = await mountPage('app');
    await waitFor(() => app.el.querySelector('.nav__hint') !== null, 'the nav hint');
    const hint = app.el.querySelector('.nav__hint')?.textContent ?? '';
    expect(hint).toBe('Read-only. The app writes nothing to Jira; every verdict names the rule that judged it.');
    expect(hint).not.toMatch(/evidence/);
  });
});

describe('report tiles and the dimmed report while the next loads', () => {
  const tiles = (m: Mounted) =>
    Object.fromEntries([...m.el.querySelectorAll('.total')].map((t) => [t.querySelectorAll('span')[1]?.textContent ?? '', Number(t.querySelector('.total__n')?.textContent ?? 'NaN')]));
  const tileNote = (m: Mounted) => m.el.querySelector('.total--may .total__note')?.textContent ?? null;
  const evaluating = (m: Mounted) => [...m.el.querySelectorAll('p')].map((p) => p.textContent ?? '').find((t) => t.startsWith('Evaluating:')) ?? '';
  const mayCount = (h: string) => Number(/(\d+) things? may change/.exec(h)?.[1] ?? '0');

  it('Make required (Severity, ITS): the May change tile shows the headline\'s count, with "plus any issues without a value" under it', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting'), 'delete');
    // a Delete report has no issues-without-a-value row: no caption
    expect(tileNote(m)).toBeNull();
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making') && !m.el.querySelector('.report--stale'), 'make required');
    const h = headline(m);
    expect(h).toContain('(and any issues without a value in 1 project)');
    expect(tiles(m)['May change']).toBe(mayCount(h));
    expect(tiles(m)['May change']).toBe(4);
    expect(tileNote(m)).toBe('plus any issues without a value');
    // the other tiles still count every row of their effect
    expect(tiles(m)['Breaks']).toBe(Number(/breaks (\d+) things?/.exec(h)?.[1] ?? 'NaN'));
  });

  it('Remove from field scheme -> Delete -> Make required: while Make required loads, the dimmed report is the Delete report that was on screen', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, delays: { 'field.impact': 300 } });
    await waitFor(() => headline(m).startsWith('Deleting'), 'delete', 15000);
    await act(() => chip(m.el, 'Remove from field scheme').click());
    await waitFor(() => headline(m).startsWith('Removing') && !m.el.querySelector('.report--stale'), 'remove', 15000);
    await act(() => chip(m.el, 'Delete').click());
    await waitFor(() => headline(m).startsWith('Deleting') && !m.el.querySelector('.report--stale'), 'delete again', 15000);
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await settle(50);
    expect(evaluating(m)).toContain('Make required');
    expect(m.el.querySelector('.report--stale')).not.toBeNull();
    expect(headline(m).startsWith('Deleting')).toBe(true);
    await waitFor(() => headline(m).startsWith('Making') && !m.el.querySelector('.report--stale'), 'make required', 15000);
    // and back: Remove's report was answered before, but while it is asked for again the Make required report stays dimmed
    await act(() => chip(m.el, 'Delete').click());
    await waitFor(() => headline(m).startsWith('Deleting') && !m.el.querySelector('.report--stale'), 'delete third', 15000);
    await act(() => chip(m.el, 'Remove from field scheme').click());
    await settle(50);
    expect(headline(m).startsWith('Deleting')).toBe(true);
    expect(m.el.querySelector('.report--stale')).not.toBeNull();
    await waitFor(() => headline(m).startsWith('Removing') && !m.el.querySelector('.report--stale'), 'remove again', 15000);
  });
});

describe('Field page reports, retries and report columns', () => {
  const evaluating = (m: Mounted) => [...m.el.querySelectorAll('p')].map((p) => p.textContent ?? '').find((t) => t.startsWith('Evaluating:')) ?? '';
  const renameBox = (m: Mounted) => {
    const input = m.el.querySelector<HTMLInputElement>('input[type=text]');
    if (!input) throw new Error('no rename box');
    return input;
  };
  const tryAgain = (m: Mounted) => [...m.el.querySelectorAll<HTMLButtonElement>('.notice--error button')].filter((b) => b.textContent === 'Try again');
  const snapshotChanged = { ok: false, error: { code: 'SNAPSHOT_CHANGED', message: 'A crawl replaced the snapshot while it was being read. Try again in a moment.' } } as Answer<never>;
  /** answers SNAPSHOT_CHANGED to the first call of `method` (of the change kind, for field.impact), and the fixture's answer after */
  const failFirst = (method: MethodName, kind?: string): AnswerOverride => (called, payload, earlier) => {
    if (called !== method) return undefined;
    const sameKind = (p: unknown) => kind === undefined || (p as { change?: { kind?: string } }).change?.kind === kind;
    if (!sameKind(payload)) return undefined;
    return earlier.some((c) => c.method === method && sameKind(c.payload)) ? undefined : snapshotChanged;
  };

  it('Delete -> Rename -> a typed name: while the rename loads, the Delete report the page had hidden does not come back', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, delays: { 'field.impact': 600 } });
    await waitFor(() => headline(m).startsWith('Deleting') && !m.el.querySelector('.report--stale'), 'the Delete report', 15000);
    await act(() => chip(m.el, 'Rename').click());
    // the empty box: no change, no report
    expect(headline(m)).toBe('');
    await typeInto(renameBox(m), 'Incident severity');
    await waitFor(() => evaluating(m).includes('Incident severity'), 'the rename to be asked for');
    expect(impactCalls(m, 'rename')).toHaveLength(1);
    // while it loads: no Delete headline under "Evaluating: Rename ...", just the loading line
    expect(headline(m)).toBe('');
    expect(m.el.querySelector('.report--stale')).toBeNull();
    expect(m.el.textContent).toContain('Loading impact…');
    await waitFor(() => headline(m).includes('"Incident severity"'), 'the rename report', 15000);
  });

  it('Make required -> Rename -> a typed name: the hidden Make required report does not come back either', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, delays: { 'field.impact': 600 } });
    await waitFor(() => headline(m).startsWith('Deleting') && !m.el.querySelector('.report--stale'), 'the Delete report', 15000);
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making') && !m.el.querySelector('.report--stale'), 'the Make required report', 15000);
    await act(() => chip(m.el, 'Rename').click());
    expect(headline(m)).toBe('');
    await typeInto(renameBox(m), 'Incident severity');
    await waitFor(() => evaluating(m).includes('Incident severity'), 'the rename to be asked for');
    expect(headline(m)).toBe('');
    await waitFor(() => headline(m).includes('"Incident severity"'), 'the rename report', 15000);
  });

  it('a refused name between two names: the first name\u2019s report, hidden while the name was refused, does not come back', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, delays: { 'field.impact': 600 } });
    await waitFor(() => headline(m).startsWith('Deleting') && !m.el.querySelector('.report--stale'), 'the Delete report', 15000);
    await act(() => chip(m.el, 'Rename').click());
    await typeInto(renameBox(m), 'Incident severity');
    await waitFor(() => headline(m).includes('"Incident severity"') && !m.el.querySelector('.report--stale'), 'the first rename report', 15000);
    // the current name: refused, nothing on screen
    await typeInto(renameBox(m), 'Severity');
    await settle(500);
    expect(headline(m)).toBe('');
    await typeInto(renameBox(m), 'Severity level');
    await waitFor(() => evaluating(m).includes('Severity level'), 'the second rename to be asked for');
    expect(headline(m)).toBe('');
    await waitFor(() => headline(m).includes('"Severity level"'), 'the second rename report', 15000);
    // a report the page did show stays while the next one loads (dimmed), as before
    await typeInto(renameBox(m), 'Severity tier');
    await waitFor(() => evaluating(m).includes('Severity tier'), 'the third rename to be asked for');
    expect(headline(m)).toContain('"Severity level"');
    expect(m.el.querySelector('.report--stale')).not.toBeNull();
    await waitFor(() => headline(m).includes('"Severity tier"') && !m.el.querySelector('.report--stale'), 'the third rename report', 15000);
  });

  it('a failed Delete report has Try again, which asks again and shows the report', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, answer: failFirst('field.impact', 'delete') });
    await waitFor(() => (m.el.textContent ?? '').includes('The impact could not be computed'), 'the error');
    expect(m.el.textContent).toContain('SNAPSHOT_CHANGED');
    expect(impactCalls(m, 'delete')).toHaveLength(1);
    expect(tryAgain(m)).toHaveLength(1);
    await act(() => tryAgain(m)[0]!.click());
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report after Try again', 15000);
    expect(impactCalls(m, 'delete')).toHaveLength(2);
    expect(m.el.textContent).not.toContain('The impact could not be computed');
  });

  it('a failed Delete report is asked for again when Delete is clicked again after another change', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, answer: failFirst('field.impact', 'delete') });
    await waitFor(() => (m.el.textContent ?? '').includes('The impact could not be computed'), 'the error');
    await act(() => chip(m.el, 'Remove from screen').click());
    await waitFor(() => headline(m).startsWith('Removing') && !m.el.querySelector('.report--stale'), 'the Remove from screen report', 15000);
    expect(impactCalls(m, 'delete')).toHaveLength(1);
    await act(() => chip(m.el, 'Delete').click());
    await waitFor(() => headline(m).startsWith('Deleting') && !m.el.querySelector('.report--stale'), 'the Delete report', 15000);
    expect(impactCalls(m, 'delete')).toHaveLength(2);
    expect(m.el.textContent).not.toContain('The impact could not be computed');
  });

  it('a failed report of another change is asked for again when its active chip is clicked', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, answer: failFirst('field.impact', 'removeFromScreen') });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await act(() => chip(m.el, 'Remove from screen').click());
    await waitFor(() => (m.el.textContent ?? '').includes('The impact could not be computed'), 'the error');
    // the error belongs to Remove from screen: the Delete report is not shown under it
    expect(headline(m)).toBe('');
    expect(impactCalls(m, 'removeFromScreen')).toHaveLength(1);
    await act(() => chip(m.el, 'Remove from screen').click());
    await waitFor(() => headline(m).startsWith('Removing'), 'the Remove from screen report', 15000);
    expect(impactCalls(m, 'removeFromScreen')).toHaveLength(2);
  });

  it('a failed field.options has Try again: the field-scheme chips and Remove from screen come back', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, answer: failFirst('field.options') });
    await waitFor(() => (m.el.textContent ?? '').includes('Could not read the field'), 'the options error');
    expect(chip(m.el, 'Remove from screen').disabled).toBe(true);
    expect(chips(m.el).some((b) => b.textContent === 'Remove from field scheme')).toBe(false);
    const retry = tryAgain(m);
    expect(retry.length).toBeGreaterThan(0);
    await act(() => retry[0]!.click());
    await waitFor(() => chips(m.el).some((b) => b.textContent === 'Remove from field scheme'), 'the field-scheme chips', 15000);
    expect(chip(m.el, 'Remove from screen').disabled).toBe(false);
    expect(m.calls.filter((c) => c.method === 'field.options')).toHaveLength(2);
    expect(m.el.textContent).not.toContain('Could not read the field');
  });

  it('a failed value count has Try again, which counts again', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, answer: failFirst('field.valueCount') });
    await waitFor(() => (m.el.textContent ?? '').includes('Could not count the values'), 'the count error');
    await act(() => tryAgain(m)[0]!.click());
    await waitFor(() => (m.el.textContent ?? '').includes('Issues with a value'), 'the count', 15000);
    expect(m.calls.filter((c) => c.method === 'field.valueCount' && !(c.payload as { requiredIn?: unknown }).requiredIn)).toHaveLength(2);
    expect(m.el.textContent).not.toContain('Could not count the values');
  });

  it('every impact table has the same fixed columns (colgroup: effect, what, keys, rule, link), so the groups line up', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting') && m.el.querySelectorAll('.group table').length > 1, 'the Delete report groups', 15000);
    const tables = [...m.el.querySelectorAll('.group table')];
    expect(tables.length).toBeGreaterThan(1);
    for (const t of tables) {
      expect(t.className).toBe('table table--impact');
      expect([...t.querySelectorAll('colgroup col')].map((c) => c.className)).toEqual(['col-effect', 'col-what', 'col-keys', 'col-rule', 'col-link']);
      expect([...t.querySelectorAll('thead th')].map((th) => th.textContent)).toEqual(['Effect', 'What was found', 'Projects', 'Rule', 'Link']);
    }
  });
});

// Every answer that says "Try again" has a way to ask again, and the report's Projects column is
// as wide as the report's longest project list (shared by every group).
describe('retries everywhere, Projects column width, quoted work types', () => {
  const tryAgainButtons = (el: Element | null | undefined) => [...(el?.querySelectorAll<HTMLButtonElement>('button') ?? [])].filter((b) => b.textContent === 'Try again');
  const snapshotChanged = { ok: false, error: { code: 'SNAPSHOT_CHANGED', message: 'A crawl replaced the snapshot while it was being read. Try again in a moment.' } } as Answer<never>;
  const rateLimited = (jql: string) => ({ ok: true, value: { count: null, approximate: true, jql, note: 'Jira rate-limited the count (429). Try again in a moment.' } }) as unknown as Answer<never>;
  const isRequiredIn = (p: unknown) => (p as { requiredIn?: unknown }).requiredIn !== undefined;
  const requiredInCalls = (m: Mounted) => m.calls.filter((c) => c.method === 'field.valueCount' && isRequiredIn(c.payload));
  const plainCountCalls = (m: Mounted) => m.calls.filter((c) => c.method === 'field.valueCount' && !isRequiredIn(c.payload));
  /** the first call of `method` (with or without requiredIn, for field.valueCount) answers `first`; later calls the fixture's */
  const firstAnswer = (method: MethodName, first: (payload: unknown) => Answer<never>, requiredIn?: boolean): AnswerOverride => (called, payload, earlier) => {
    if (called !== method) return undefined;
    const match = (p: unknown) => requiredIn === undefined || isRequiredIn(p) === requiredIn;
    if (!match(payload)) return undefined;
    return earlier.some((c) => c.method === method && match(c.payload)) ? undefined : first(payload);
  };
  const SEV_ITS_EMPTY_JQL = 'project in (ITS) AND cf[10114] is EMPTY';
  const liveCount = (m: Mounted) => m.el.querySelector('.live-count');

  async function openMakeRequired(m: Mounted) {
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making') && !m.el.querySelector('.report--stale'), 'the requirement report', 15000);
  }

  it('the live count of issues without a value that failed (SNAPSHOT_CHANGED) has Try again, which counts again', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, answer: firstAnswer('field.valueCount', () => snapshotChanged, true) });
    await openMakeRequired(m);
    await waitFor(() => (liveCount(m)?.textContent ?? '').includes('could not be read'), 'the live count error');
    expect(liveCount(m)?.textContent).toContain('The live count could not be read: A crawl replaced the snapshot while it was being read. Try again in a moment.');
    expect(tryAgainButtons(liveCount(m))).toHaveLength(1);
    expect(requiredInCalls(m)).toHaveLength(1);
    await act(() => tryAgainButtons(liveCount(m))[0]!.click());
    await waitFor(() => (liveCount(m)?.textContent ?? '').startsWith('Issues without a value right now: 1'), 'the live count after Try again', 15000);
    expect(requiredInCalls(m)).toHaveLength(2);
    expect(tryAgainButtons(liveCount(m))).toHaveLength(0);
  });

  it('clicking the active Make required chip asks again for a live count that failed', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, answer: firstAnswer('field.valueCount', () => snapshotChanged, true) });
    await openMakeRequired(m);
    await waitFor(() => (liveCount(m)?.textContent ?? '').includes('could not be read'), 'the live count error');
    const impactBefore = impactCalls(m, 'setRequiredInFieldScheme').length;
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => (liveCount(m)?.textContent ?? '').startsWith('Issues without a value right now: 1'), 'the live count after the chip click', 15000);
    expect(requiredInCalls(m)).toHaveLength(2);
    // the report itself answered: it is not asked again
    expect(impactCalls(m, 'setRequiredInFieldScheme')).toHaveLength(impactBefore);
  });

  it('a live count answered with no number and a "Try again in a moment." note (429) has Try again', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, answer: firstAnswer('field.valueCount', () => rateLimited(SEV_ITS_EMPTY_JQL), true) });
    await openMakeRequired(m);
    await waitFor(() => (liveCount(m)?.textContent ?? '').includes('rate-limited'), 'the rate-limited live count');
    expect(liveCount(m)?.textContent).toContain('Issues without a value right now: unknown (Jira rate-limited the count (429). Try again in a moment.)');
    expect(tryAgainButtons(liveCount(m))).toHaveLength(1);
    await act(() => tryAgainButtons(liveCount(m))[0]!.click());
    await waitFor(() => (liveCount(m)?.textContent ?? '') === 'Issues without a value right now: 1 (approximate; only issues the app can browse)', 'the live count after Try again', 15000);
    expect(requiredInCalls(m)).toHaveLength(2);
  });

  it('the Values card: a count with no number and a "Try again in a moment." note (429) has Try again, which counts again', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, answer: firstAnswer('field.valueCount', () => rateLimited('cf[10114] is not EMPTY'), false) });
    const card = () => m.el.querySelector('.card');
    await waitFor(() => (card()?.textContent ?? '').includes('rate-limited'), 'the rate-limited count');
    expect(card()?.textContent).toContain('Issues with a valueunknown');
    expect(tryAgainButtons(card())).toHaveLength(1);
    await act(() => tryAgainButtons(card())[0]!.click());
    await waitFor(() => !(card()?.textContent ?? '').includes('rate-limited'), 'the count after Try again', 15000);
    expect(card()?.textContent).not.toContain('unknown');
    expect(tryAgainButtons(card())).toHaveLength(0);
    expect(plainCountCalls(m)).toHaveLength(2);
  });

  it('a count note that asking again cannot change (an operator the field does not support) has no Try again', async () => {
    const m = await mountPage('field', {
      fieldId: FX_FIELD.severity,
      answer: (method, payload) => (method === 'field.valueCount' && !isRequiredIn(payload) ? ({ ok: true, value: { count: null, approximate: true, jql: 'cf[10114] is not EMPTY', note: 'Jira answered 403 to the count request.' } } as unknown as Answer<never>) : undefined),
    });
    const card = () => m.el.querySelector('.card');
    await waitFor(() => (card()?.textContent ?? '').includes('403'), 'the refused count');
    expect(tryAgainButtons(card())).toHaveLength(0);
  });

  it('Custom fields: "Could not list the fields" (SNAPSHOT_CHANGED) has Try again, which lists the fields', async () => {
    const m = await mountPage('fields', { answer: firstAnswer('fields.list', () => snapshotChanged) });
    await waitFor(() => (m.el.textContent ?? '').includes('Could not list the fields'), 'the list error');
    const retry = tryAgainButtons(m.el.querySelector('.notice--error'));
    expect(retry).toHaveLength(1);
    await act(() => retry[0]!.click());
    await waitFor(() => m.el.querySelectorAll('.row-link').length > 0, 'the field rows', 15000);
    expect(m.calls.filter((c) => c.method === 'fields.list')).toHaveLength(2);
    expect(m.el.textContent).not.toContain('Could not list the fields');
  });

  it('App: clicking the Custom fields nav item on the Custom fields page asks for the list again', async () => {
    const m = await mountPage('app', { answer: firstAnswer('fields.list', () => snapshotChanged) });
    const nav = (label: string) => [...m.el.querySelectorAll<HTMLButtonElement>('.nav__item')].find((b) => b.textContent === label)!;
    await waitFor(() => nav('Custom fields') !== undefined, 'the nav');
    await act(() => nav('Custom fields').click());
    await waitFor(() => (m.el.textContent ?? '').includes('Could not list the fields'), 'the list error');
    const before = m.calls.filter((c) => c.method === 'fields.list').length;
    await act(() => nav('Custom fields').click());
    await waitFor(() => m.el.querySelectorAll('.row-link').length > 0, 'the field rows after the nav click', 15000);
    expect(m.calls.filter((c) => c.method === 'fields.list').length).toBe(before + 1);
    expect(m.el.textContent).not.toContain('Could not list the fields');
  });

  it('Overview: a failed crawl status and a failed coverage each have Try again', async () => {
    const m = await mountPage('overview', {
      answer: (method, payload, earlier) => {
        const once = firstAnswer('crawl.status', () => snapshotChanged)(method, payload, earlier) ?? firstAnswer('snapshot.coverage', () => snapshotChanged)(method, payload, earlier);
        return once;
      },
    });
    await waitFor(() => (m.el.textContent ?? '').includes('Could not read the crawl status') && (m.el.textContent ?? '').includes('Could not read the coverage'), 'both errors');
    const notices = () => [...m.el.querySelectorAll('.notice--error')];
    expect(notices().map((n) => tryAgainButtons(n).length)).toEqual([1, 1]);
    for (const n of notices()) await act(() => tryAgainButtons(n)[0]!.click());
    await waitFor(() => notices().length === 0, 'the status and the coverage after Try again', 15000);
    expect(m.calls.filter((c) => c.method === 'crawl.status').length).toBeGreaterThanOrEqual(2);
    // the first read and Try again: a refused read about the snapshot the status names is not repeated by itself
    expect(m.calls.filter((c) => c.method === 'snapshot.coverage').length).toBe(2);
  });

  it('Automation: a failed import state and a failed field list each have Try again', async () => {
    const m = await mountPage('automation', {
      answer: (method, payload, earlier) => firstAnswer('snapshot.coverage', () => snapshotChanged)(method, payload, earlier) ?? firstAnswer('fields.list', () => snapshotChanged)(method, payload, earlier),
    });
    // the field list is asked for once a file is chosen
    const input = m.el.querySelector<HTMLInputElement>('input[type=file]');
    if (!input) throw new Error('no file input');
    const exportText = readFileSync(fileURLToPath(new URL('../../scripts/out/automation-rule.json', import.meta.url)), 'utf8');
    Object.defineProperty(input, 'files', { value: [new win.File([exportText], 'automation-rule.json', { type: 'application/json' })], configurable: true });
    await act(() => {
      input.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    await waitFor(() => (m.el.textContent ?? '').includes('Could not read the import state') && (m.el.textContent ?? '').includes('The field list could not be read (SNAPSHOT_CHANGED)'), 'both errors');
    const retry = tryAgainButtons(m.el);
    expect(retry).toHaveLength(2);
    for (const b of retry) await act(() => b.click());
    await waitFor(() => !(m.el.textContent ?? '').includes('Could not read the import state') && !(m.el.textContent ?? '').includes('The field list could not be read'), 'both answers after Try again', 15000);
    expect(m.calls.filter((c) => c.method === 'snapshot.coverage')).toHaveLength(2);
    expect(m.calls.filter((c) => c.method === 'fields.list')).toHaveLength(2);
  });

  it('the report\u2019s Projects column width class follows its longest project list, the same for every group', async () => {
    // Severity: every row lists at most "APPS, ITS" (9 characters) -> 7em
    const sev = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(sev).startsWith('Deleting') && !sev.el.querySelector('.report--stale'), 'the Severity Delete report', 15000);
    const longest = (m: Mounted) => Math.max(...[...m.el.querySelectorAll('.cell-keys')].map((c) => (c.textContent ?? '').length));
    expect(longest(sev)).toBeLessThanOrEqual(10);
    expect(sev.el.querySelector('section.report')?.className).toBe('report report--keys-s');
    // Target release date: rows list up to "APPS, ITS, PAPI, PDASH" (22 characters) -> 10em
    const trd = await mountPage('field', { fieldId: FX_FIELD.targetReleaseDate });
    await waitFor(() => headline(trd).startsWith('Deleting') && !trd.el.querySelector('.report--stale'), 'the Target release date Delete report', 15000);
    expect(longest(trd)).toBeGreaterThan(10);
    expect(longest(trd)).toBeLessThanOrEqual(32);
    expect(trd.el.querySelector('section.report')?.className).toBe('report report--keys-m');
  });

  it('the Evaluating line quotes each work type and joins them with "and" (a name can hold "or")', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await openMakeRequired(m);
    const boxes = [...m.el.querySelectorAll<HTMLInputElement>('.check-row input')];
    expect(boxes.length).toBeGreaterThanOrEqual(2);
    await act(() => boxes[0]!.click());
    await act(() => boxes[1]!.click());
    const line = () => [...m.el.querySelectorAll('p')].map((p) => p.textContent ?? '').find((t) => t.startsWith('Evaluating:')) ?? '';
    await waitFor(() => / for \u201c[^\u201d]+\u201d and \u201c[^\u201d]+\u201d$/.test(line()), 'the two-work-type change');
  });
});

describe('the site URL, a running import and the field list survive what they did not before', () => {
  const tryAgainButtons = (el: Element | null | undefined) => [...(el?.querySelectorAll<HTMLButtonElement>('button') ?? [])].filter((b) => b.textContent === 'Try again');
  const snapshotChanged = { ok: false, error: { code: 'SNAPSHOT_CHANGED', message: 'A crawl replaced the snapshot while it was being read. Try again in a moment.' } } as Answer<never>;
  const adminCheckFailed = { ok: false, error: { code: 'ADMIN_CHECK_FAILED', message: 'Config Truth could not check that you are a Jira admin. Try again in a moment.' } } as Answer<never>;
  /** the first `n` calls of `method` answer `answer`; later calls the fixture's */
  const firstN = (method: MethodName, n: number, answer: Answer<never>): AnswerOverride => (called, _payload, earlier) =>
    called === method && earlier.filter((c) => c.method === method).length < n ? answer : undefined;
  const header = (m: Mounted) => m.el.querySelector('.header__site');
  const nav = (m: Mounted, label: string) => {
    const b = [...m.el.querySelectorAll<HTMLButtonElement>('.nav__item')].find((x) => x.textContent === label);
    if (!b) throw new Error(`no nav item ${label}`);
    return b;
  };
  const siteCalls = (m: Mounted) => m.calls.filter((c) => c.method === 'site.info').length;
  const reportOpen = (m: Mounted) => [...m.el.querySelectorAll<HTMLButtonElement>('.report button.btn--small')].filter((b) => (b.textContent ?? '').startsWith('Open'));

  async function openSeverity(m: Mounted) {
    await act(() => nav(m, 'Custom fields').click());
    await waitFor(() => m.el.querySelectorAll('.row-link').length > 0, 'the field rows', 15000);
    const sev = [...m.el.querySelectorAll<HTMLButtonElement>('.row-link')].find((b) => b.textContent === 'Severity');
    await act(() => sev?.click());
    await waitFor(() => headline(m).startsWith('Deleting') && !m.el.querySelector('.report--stale'), 'the Severity Delete report', 15000);
  }

  it('site.info failing once (ADMIN_CHECK_FAILED): the header shows the message with Try again, and a nav click asks again', async () => {
    const m = await mountPage('app', { answer: firstN('site.info', 1, adminCheckFailed) });
    await waitFor(() => (header(m)?.textContent ?? '').includes('Site URL unknown'), 'the header error');
    expect(header(m)?.textContent).toContain('Site URL unknown: Config Truth could not check that you are a Jira admin. Try again in a moment.');
    expect(header(m)?.textContent).not.toContain('ADMIN_CHECK_FAILED');
    expect(tryAgainButtons(header(m))).toHaveLength(1);
    expect(siteCalls(m)).toBe(1);
    await act(() => nav(m, 'Overview').click());
    await waitFor(() => (header(m)?.textContent ?? '').includes('quillbrook.example.com'), 'the site URL after the nav click', 15000);
    expect(siteCalls(m)).toBe(2);
    expect(tryAgainButtons(header(m))).toHaveLength(0);
    // known now: later nav clicks do not ask again, and the report rows open on the site
    await openSeverity(m);
    expect(siteCalls(m)).toBe(2);
    const open = reportOpen(m);
    expect(open.filter((b) => !b.disabled).length).toBeGreaterThan(0);
    // the only rows still off are those the app has no Jira address for (field schemes)
    expect(open.filter((b) => b.disabled).map((b) => b.title)).toEqual(open.filter((b) => b.disabled).map(() => 'No link: this app has no Jira address for this object.'));
  }, 30000);

  it('the header Try again asks site.info again; while it is not known the Open buttons say it could not be read, not "yet"', async () => {
    let failing = true;
    const m = await mountPage('app', { answer: (method) => (method === 'site.info' && failing ? adminCheckFailed : undefined) });
    const headerFailed = () => (header(m)?.textContent ?? '').includes('Site URL unknown: Config Truth could not check');
    await waitFor(headerFailed, 'the header error');
    await act(() => nav(m, 'Custom fields').click());
    await waitFor(() => headerFailed() && m.el.querySelectorAll('.row-link').length > 0, 'the field rows and the header error again', 15000);
    const sev = [...m.el.querySelectorAll<HTMLButtonElement>('.row-link')].find((b) => b.textContent === 'Severity');
    await act(() => sev?.click());
    await waitFor(() => headerFailed() && headline(m).startsWith('Deleting') && !m.el.querySelector('.report--stale'), 'the Severity Delete report', 15000);
    const siteOff = (b: HTMLButtonElement) => b.disabled && b.title === 'No link: the site URL could not be read. Try again from the page header.';
    const open = reportOpen(m);
    const offForSite = open.filter(siteOff).length;
    expect(offForSite).toBeGreaterThan(5);
    expect(open.filter((b) => !b.disabled)).toHaveLength(0);
    expect(open.filter((b) => b.title.includes('yet'))).toHaveLength(0);
    const fieldAdmin = [...m.el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent === 'Open field in Jira');
    expect(fieldAdmin?.disabled).toBe(true);
    expect(fieldAdmin?.title).toBe('No link: the site URL could not be read. Try again from the page header.');
    // the field page was opened by two nav clicks, each of which asked again
    expect(siteCalls(m)).toBe(3);
    failing = false;
    await act(() => tryAgainButtons(header(m))[0]!.click());
    await waitFor(() => (header(m)?.textContent ?? '').includes('quillbrook.example.com'), 'the site URL after Try again', 15000);
    expect(siteCalls(m)).toBe(4);
    expect(reportOpen(m).filter((b) => b.title.includes('site URL'))).toHaveLength(0);
    expect(reportOpen(m).filter((b) => !b.disabled).length).toBe(offForSite);
    expect([...m.el.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.textContent ?? '').startsWith('Open field in Jira'))?.disabled).toBe(false);
  }, 30000);

  it('site.info answering ok with no URL is asked again on a nav click, and the header offers Try again', async () => {
    const noUrl = { ok: true, value: { baseUrl: null, appVersion: '3.2.0', environment: 'development' } } as unknown as Answer<never>;
    const m = await mountPage('app', { answer: firstN('site.info', 1, noUrl) });
    await waitFor(() => (header(m)?.textContent ?? '').includes('Site URL unknown'), 'the header');
    expect(header(m)?.textContent).toContain('Site URL unknown: it could not be read from Jira.');
    expect(tryAgainButtons(header(m))).toHaveLength(1);
    await act(() => nav(m, 'Custom fields').click());
    await waitFor(() => (header(m)?.textContent ?? '').includes('quillbrook.example.com'), 'the site URL after the nav click', 15000);
    expect(siteCalls(m)).toBe(2);
  });

  it('noLinkReason says the site URL is being read only while it is', async () => {
    const { noLinkReason } = await import('../../ui/src/format');
    expect(noLinkReason(null, '/browse/ITS', true)).toBe('No link: the site URL is still being read.');
    expect(noLinkReason(null, '/browse/ITS')).toBe('No link: the site URL could not be read. Try again from the page header.');
    expect(noLinkReason(null, null, true)).toBe('No link: this app has no Jira address for this object.');
  });

  const SEEDED_RULE = (JSON.parse(readFileSync(fileURLToPath(new URL('../../scripts/out/automation-rule.json', import.meta.url)), 'utf8')) as { rule: Record<string, unknown> }).rule;
  const bigExport = (n: number) => JSON.stringify({ rules: Array.from({ length: n }, (_, i) => ({ ...SEEDED_RULE, uuid: `rule-${String(i).padStart(4, '0')}`, name: `Escalate S1 incidents ${i + 1}` })) });
  const importBtn = (m: Mounted) => [...m.el.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.textContent ?? '').startsWith('Import'));
  const importCard = (m: Mounted) => m.el.querySelector('.card')?.textContent ?? '';

  it('clicking "Automation rules" while a split import runs keeps its progress, the file and the input off; the card is read again when it ends', async () => {
    const m = await mountPage('app', { delays: { 'automation.import': 700 }, backend: (b) => { b.snapshot.automation = null; } });
    await act(() => nav(m, 'Automation rules').click());
    await waitFor(() => !(m.el.textContent ?? '').includes('Loading field names'), 'the field list', 15000);
    const input = m.el.querySelector<HTMLInputElement>('input[type=file]');
    if (!input) throw new Error('no file input');
    Object.defineProperty(input, 'files', { value: [new win.File([bigExport(700)], 'automation-rules.json', { type: 'application/json' })], configurable: true });
    await act(() => { input.dispatchEvent(new win.Event('change', { bubbles: true })); });
    await waitFor(() => importBtn(m)?.textContent === 'Import 2100 references', 'the parsed summary', 15000);
    await act(() => importBtn(m)?.click());
    await waitFor(() => (m.el.textContent ?? '').includes('Sending part 2 of 2'), 'part 2', 15000);
    await act(() => nav(m, 'Automation rules').click());
    await settle(150);
    expect(m.el.textContent).toContain('Sending part 2 of 2');
    expect(m.el.textContent).toContain('Parsed automation-rules.json');
    expect(m.el.querySelector<HTMLInputElement>('input[type=file]')?.disabled).toBe(true);
    expect(importBtn(m)?.textContent).toBe('Importing…');
    expect(importBtn(m)?.disabled).toBe(true);
    // the remounted page read the stored import: the file's first part is only staged, so the card never shows part of it
    await waitFor(() => /No rules export imported|700 rules/.test(importCard(m)), 'the import card', 15000);
    expect(importCard(m)).not.toMatch(/\b(?!700 )\d+ rules?\b/);
    await waitFor(() => (m.el.textContent ?? '').includes('Imported 2100 references'), 'the done notice', 15000);
    await waitFor(() => importCard(m).includes('700 rules'), 'the card after the import', 15000);
    expect(importCard(m)).not.toContain('An import is running');
    expect(m.backend.snapshot.automation?.ruleCount).toBe(700);
    expect(m.calls.filter((c) => c.method === 'automation.import')).toHaveLength(2);
    expect(m.el.querySelector<HTMLInputElement>('input[type=file]')?.disabled).toBe(false);
  }, 60000);

  it('leaving the Automation page while an import runs and coming back shows it still running, then done', async () => {
    const m = await mountPage('app', { delays: { 'automation.import': 600 }, backend: (b) => { b.snapshot.automation = null; } });
    await act(() => nav(m, 'Automation rules').click());
    await waitFor(() => !(m.el.textContent ?? '').includes('Loading field names'), 'the field list', 15000);
    const input = m.el.querySelector<HTMLInputElement>('input[type=file]');
    if (!input) throw new Error('no file input');
    Object.defineProperty(input, 'files', { value: [new win.File([bigExport(700)], 'automation-rules.json', { type: 'application/json' })], configurable: true });
    await act(() => { input.dispatchEvent(new win.Event('change', { bubbles: true })); });
    await waitFor(() => importBtn(m)?.textContent === 'Import 2100 references', 'the parsed summary', 15000);
    await act(() => importBtn(m)?.click());
    await waitFor(() => (m.el.textContent ?? '').includes('Sending part 1 of 2'), 'part 1', 15000);
    await act(() => nav(m, 'Overview').click());
    await settle(100);
    await act(() => nav(m, 'Automation rules').click());
    await settle(100);
    expect(m.el.textContent).toMatch(/Sending part [12] of 2/);
    expect(m.el.querySelector<HTMLInputElement>('input[type=file]')?.disabled).toBe(true);
    await waitFor(() => (m.el.textContent ?? '').includes('Imported 2100 references'), 'the done notice', 15000);
    await waitFor(() => importCard(m).includes('700 rules'), 'the card after the import', 15000);
  }, 60000);

  it('Field page: field.options failing while the Delete report answers shows "Could not read the field’s details" with Try again, which reads the field', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, fieldName: 'Severity', answer: firstN('field.options', 1, snapshotChanged) });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await settle(100);
    const notice = m.el.querySelector('.notice--error');
    expect(notice?.textContent).toContain('Could not read the field’s details');
    expect(notice?.textContent).toContain('A crawl replaced the snapshot while it was being read.');
    const snapshotCard = () => [...m.el.querySelectorAll('.card')].map((c) => c.textContent ?? '').find((t) => t.startsWith('In the snapshot')) ?? '';
    expect(snapshotCard()).toContain('Not read: the field’s details could not be read. Use Try again above.');
    expect(snapshotCard()).not.toContain('Field summary not available');
    const retry = tryAgainButtons(notice);
    expect(retry).toHaveLength(1);
    await act(() => retry[0]!.click());
    await waitFor(() => snapshotCard().includes('Dependents'), 'the field summary after Try again', 15000);
    expect(m.calls.filter((c) => c.method === 'field.options')).toHaveLength(2);
    expect(m.calls.filter((c) => c.method === 'fields.list')).toHaveLength(0);
    expect(m.el.querySelector('.notice--error')).toBeNull();
    expect(lede(m)).toContain('Select list');
  }, 30000);

  it('Field page: field.options failing before anything answered keeps the "Could not read the field" title', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, delays: { 'field.impact': 2000 }, answer: firstN('field.options', 1, snapshotChanged) });
    await waitFor(() => m.el.querySelector('.notice--error') !== null, 'the list error');
    expect(m.el.querySelector('.notice--error')?.textContent).toContain('Could not read the field');
    expect(m.el.querySelector('.notice--error')?.textContent).not.toContain('details');
  });
});


describe('field scheme picker, a locked field without options, long project lists', () => {
  const picker = (m: Mounted) => m.el.querySelector('.scheme-picker p')?.textContent ?? '';
  const schemeSelect = (m: Mounted) => m.el.querySelector<HTMLSelectElement>('.scheme-picker select');
  const fresh = (m: Mounted) => !m.el.querySelector('.report--stale') && headline(m) !== '';
  const reportRows = (m: Mounted) => [...m.el.querySelectorAll('.table--impact tbody tr')].map((tr) => tr.textContent ?? '').join('\n');
  const tickAll = async (m: Mounted) => {
    for (const box of [...m.el.querySelectorAll<HTMLInputElement>('.check-row input')]) {
      if (!box.checked) await act(() => box.click());
    }
  };

  it('r7.2 picker sentence: names the ticked work types ("takes it out of the scheme for “Task”"), the whole scheme when none is ticked', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await act(() => chip(m.el, 'Remove from field scheme').click());
    await waitFor(() => headline(m).startsWith('Removing') && fresh(m), 'the removal report', 15000);
    expect(picker(m)).toContain('The change takes it out of the scheme.');
    await act(() => workTypeBox(m, 'Task').click());
    await waitFor(() => headline(m).includes('Task') && fresh(m), 'the Task removal report', 15000);
    expect(evaluating(m)).toContain('for \u201cTask\u201d');
    expect(picker(m)).toContain('The change takes it out of the scheme for \u201cTask\u201d.');
    expect(picker(m)).not.toContain('out of the scheme.');
    await act(() => workTypeBox(m, 'Submit a request or incident').click());
    await waitFor(() => evaluating(m).includes('Submit a request'), 'the two-work-type change', 15000);
    expect(picker(m)).toMatch(/The change takes it out of the scheme for \u201c(Task|Submit a request or incident)\u201d and \u201c(Task|Submit a request or incident)\u201d\./);
    // the requirement change names its ticked work types too
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making') && fresh(m), 'the requirement report', 15000);
    expect(picker(m)).toContain('The change makes it required there.');
    await act(() => workTypeBox(m, 'Task').click());
    await waitFor(() => evaluating(m).includes('Task'), 'the Task requirement change', 15000);
    expect(picker(m)).toContain('The change makes it required there for \u201cTask\u201d.');
  }, 60000);

  it('r7.2 all ticked = none ticked: Make optional in the APPS scheme with every work type ticked sends no workTypeIds and never says "some work types"', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making') && fresh(m), 'the requirement report', 15000);
    await selectValue(schemeSelect(m) as HTMLSelectElement, FX_SCHEME.apps);
    await waitFor(() => headline(m).includes('Quillbrook Apps') && fresh(m), 'the APPS report', 15000);
    expect(chip(m.el, 'Make optional in field scheme').getAttribute('aria-pressed')).toBe('true');
    const noneTicked = { headline: headline(m), evaluating: evaluating(m), rows: reportRows(m) };
    expect(noneTicked.rows).not.toContain('some work types');
    // one ticked: a per-work-type change
    await act(() => workTypeBox(m, 'Task').click());
    await waitFor(() => evaluating(m).includes('Task') && fresh(m), 'the Task change', 15000);
    expect(lastImpact(m)?.change['workTypeIds']).toHaveLength(1);
    // every one ticked: the whole-scheme change, as with none ticked
    await tickAll(m);
    const boxes = [...m.el.querySelectorAll<HTMLInputElement>('.check-row input')];
    expect(boxes.length).toBeGreaterThan(1);
    expect(boxes.every((b) => b.checked)).toBe(true);
    await waitFor(() => !evaluating(m).includes(' for ') && fresh(m), 'the whole-scheme change', 15000);
    await settle(100);
    expect(lastImpact(m)?.change['workTypeIds']).toBeUndefined();
    expect(evaluating(m)).toBe(noneTicked.evaluating);
    expect(headline(m)).toBe(noneTicked.headline);
    expect(reportRows(m)).toBe(noneTicked.rows);
    expect(reportRows(m)).not.toContain('some work types');
    expect(reportRows(m)).not.toContain('fewer work types');
    expect(picker(m)).toContain('The change makes it optional there.');
    expect(m.el.querySelector('.check-group legend')?.textContent).toBe('Only for these work types (none or all ticked: every work type)');
  }, 60000);

  it('r7.2 all ticked = none ticked for Remove from field scheme too: no workTypeIds, the whole-scheme sentence', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await act(() => chip(m.el, 'Remove from field scheme').click());
    await waitFor(() => headline(m).startsWith('Removing') && fresh(m), 'the removal report', 15000);
    const noneTicked = headline(m);
    await tickAll(m);
    await waitFor(() => fresh(m), 'the report', 15000);
    await settle(100);
    expect(lastImpact(m)?.change['workTypeIds']).toBeUndefined();
    expect(headline(m)).toBe(noneTicked);
    expect(picker(m)).toContain('The change takes it out of the scheme.');
  }, 60000);

  // the lock comes with field.options (its summary): when that call fails the page cannot know the lock, asks for
  // Delete anyway, and the resolver's lock refusal is shown as an info notice, never as a report
  it('r7.2 a locked field whose field.options failed: no "none of these changes apply", Delete is refused plainly, the options keep Try again', async () => {
    const m = await mountPage('field', {
      fieldId: FX_FIELD.severity,
      fail: { 'field.options': true },
      backend: (b) => {
        const f = b.snapshot.fields.find((x) => x.id === FX_FIELD.severity);
        if (!f) throw new Error('no Severity');
        f.isLocked = true;
      },
    });
    await waitFor(() => (m.el.textContent ?? '').includes('Could not read the field'), 'the options error', 15000);
    await waitFor(() => (m.el.textContent ?? '').includes(LOCKED_FIELD_REFUSAL), 'the lock refusal', 15000);
    await settle(100);
    expect(chip(m.el, 'Remove from screen').title).toBe('The field’s screens could not be read.');
    expect(m.el.textContent).not.toContain('none of these changes apply');
    expect(m.el.textContent).toContain('This change is not evaluated.');
    expect(m.el.querySelector('.headline')).toBeNull();
    const err = [...m.el.querySelectorAll('.notice--error')].find((n) => (n.textContent ?? '').includes('Could not read the field'));
    expect(err).toBeDefined();
    expect([...(err?.querySelectorAll('button') ?? [])].some((b) => b.textContent === 'Try again')).toBe(true);
  }, 30000);

  /** 150 extra projects on the Default Field Scheme (as on a site where most projects use it). */
  const manyProjects = (n: number) => (b: FixtureBackend) => {
    const scheme = b.snapshot.fieldSchemes.find((x) => x.id === FX_SCHEME.default);
    if (!scheme) throw new Error('no default scheme');
    for (let i = 0; i < n; i++) {
      const id = String(20000 + i);
      b.snapshot.projects.push({ id, key: `PRJ${i}`, name: `Project ${i}`, typeKey: 'software', simplified: false } as (typeof b.snapshot.projects)[number]);
      b.snapshot.projectWorkTypes.push({ projectId: id, workTypeIds: ['10012', '10013'] });
      scheme.projectIds.push(id);
    }
  };

  it('r7.2 a field in every project (Target release date, 154 projects): the lede says "all projects"; the snapshot card, picker sentence and option labels shorten the keys', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.targetReleaseDate, backend: manyProjects(150) });
    await waitFor(() => headline(m).startsWith('Deleting') && /field scheme/.test(lede(m)), 'the Delete report', 20000);
    expect(lede(m)).toContain('available in all projects through 3 field schemes');
    expect(lede(m).length).toBeLessThan(200);
    const card = [...m.el.querySelectorAll('.card')].map((c) => c.textContent ?? '').find((t) => t.startsWith('In the snapshot')) ?? '';
    expect(card.length).toBeLessThan(600);
    expect(card).toContain('and 144 more projects');
    // the full list stays one hover away
    const titled = [...m.el.querySelectorAll<HTMLElement>('.card [title]')].map((e) => e.title).find((t) => t.includes('PRJ149'));
    expect(titled?.split(', ')).toHaveLength(152);
    await act(() => chip(m.el, 'Remove from field scheme').click());
    await waitFor(() => headline(m).startsWith('Removing') && fresh(m), 'the removal report', 20000);
    expect(picker(m).length).toBeLessThan(300);
    const opts = [...m.el.querySelectorAll<HTMLOptionElement>('.scheme-picker select option')];
    for (const o of opts) expect((o.textContent ?? '').length).toBeLessThan(300);
    const def = opts.find((o) => o.value === FX_SCHEME.default);
    expect(def?.textContent).toContain('and 144 more projects');
    expect(def?.title.split(', ')).toHaveLength(152);
    // the Fields page says the same reach in its own words
    const list = await m.backend.call('fields.list', {} as never);
    expect(list.ok && (list.value as { fields: { field: { id: string }; projectReach: number }[] }).fields.find((f) => f.field.id === FX_FIELD.targetReleaseDate)?.projectReach).toBe(-1);
  }, 60000);

  it('r7.2 a field in many but not all projects: the lede lists the first keys and "and N more projects", with every key in its title', async () => {
    // Severity: APPS and ITS schemes; 150 more projects on the APPS scheme
    const m = await mountPage('field', {
      fieldId: FX_FIELD.severity,
      backend: (b) => {
        const scheme = b.snapshot.fieldSchemes.find((x) => x.id === FX_SCHEME.apps);
        if (!scheme) throw new Error('no APPS scheme');
        for (let i = 0; i < 150; i++) {
          const id = String(30000 + i);
          b.snapshot.projects.push({ id, key: `APP${String(i).padStart(3, '0')}`, name: `App ${i}`, typeKey: 'software', simplified: false } as (typeof b.snapshot.projects)[number]);
          b.snapshot.projectWorkTypes.push({ projectId: id, workTypeIds: ['10012', '10013'] });
          scheme.projectIds.push(id);
        }
      },
    });
    await waitFor(() => /field scheme/.test(lede(m)), 'the field options', 20000);
    expect(lede(m)).toContain('and 144 more projects through 2 field schemes');
    expect(lede(m)).not.toContain('all projects');
    expect(lede(m).length).toBeLessThan(250);
    const span = [...m.el.querySelectorAll<HTMLElement>('.page-lede [title]')][0];
    expect(span?.title.split(', ')).toHaveLength(152);
  }, 60000);

  it('r7.2 the demo-sized fixture keeps every key in the lede, the card and the picker (no "more projects")', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting') && /field scheme/.test(lede(m)), 'the Delete report', 15000);
    expect(lede(m)).toContain('available in APPS, ITS through 2 field schemes');
    expect(m.el.textContent).not.toContain('more project');
  }, 30000);
});

describe('report Projects cell shortened, a locked field says it is reading what applies', () => {
  /** n extra projects on the Default Field Scheme (as on a site where most projects use it). */
  const manyProjects = (n: number) => (b: FixtureBackend) => {
    const scheme = b.snapshot.fieldSchemes.find((x) => x.id === FX_SCHEME.default);
    if (!scheme) throw new Error('no default scheme');
    for (let i = 0; i < n; i++) {
      const id = String(20000 + i);
      b.snapshot.projects.push({ id, key: `PRJ${i}`, name: `Project ${i}`, typeKey: 'software', simplified: false } as (typeof b.snapshot.projects)[number]);
      b.snapshot.projectWorkTypes.push({ projectId: id, workTypeIds: ['10012', '10013'] });
      scheme.projectIds.push(id);
    }
  };
  const keyCells = (m: Mounted) => [...m.el.querySelectorAll<HTMLElement>('.table--impact tbody .cell-keys__list')];

  it('r7.3 Projects cell: Target release date in 154 projects, Delete: no cell lists every key; "all projects" or the first 8 and "and N more projects", every key in the title', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.targetReleaseDate, backend: manyProjects(150) });
    await waitFor(() => headline(m).startsWith('Deleting') && /field scheme/.test(lede(m)) && keyCells(m).some((c) => c.textContent === 'all projects'), 'the Delete report with the live project list', 20000);
    const cells = keyCells(m);
    expect(cells.length).toBeGreaterThan(3);
    for (const c of cells) expect((c.textContent ?? '').length).toBeLessThan(80);
    // the rows that reach every live project (154) say so, with every key one hover away
    const all = cells.filter((c) => c.textContent === 'all projects');
    expect(all.length).toBeGreaterThan(0);
    for (const c of all) expect(c.title.split(', ')).toHaveLength(154);
    // a long list that is not every project keeps its first 8 keys and says how many more
    for (const c of cells.filter((x) => x.textContent !== 'all projects' && x.title !== '')) {
      expect(c.textContent).toMatch(/^([A-Z][A-Z0-9]*, ){7}[A-Z][A-Z0-9]* and \d+ more projects?$/);
      expect(c.title.split(', ').length).toBeGreaterThan(8);
    }
    // the Default Field Scheme row (152 projects: every one but APPS and ITS)
    expect(cells.some((c) => /and 144 more projects$/.test(c.textContent ?? '') && c.title.split(', ').length === 152)).toBe(true);
    // no cell holds the whole list in its text
    expect(m.el.querySelector('.table--impact')?.textContent).not.toContain('PRJ149');
    // the Projects column is sized from what the cells show (the "and N more projects" text needs the widest column)
    expect(m.el.querySelector('section.report')?.className).not.toMatch(/report--keys-[sm]/);
  }, 60000);

  it('r7.3 Projects cell on the demo-sized fixture: short lists stay as they were (every key, no title, no "all projects")', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting') && /field scheme/.test(lede(m)), 'the Delete report', 15000);
    const cells = keyCells(m);
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.map((c) => c.textContent)).toContain('APPS, ITS');
    for (const c of cells) {
      expect(c.title).toBe('');
      expect(c.textContent).not.toContain('more project');
    }
  }, 30000);

  it('r7.3 a locked field while field.options loads: a status line says the page is reading the field; the disabled chips point at it', async () => {
    const m = await mountPage('field', {
      fieldId: FX_FIELD.severity,
      delays: { 'field.options': 2500 },
      backend: (b) => {
        const f = b.snapshot.fields.find((x) => x.id === FX_FIELD.severity);
        if (!f) throw new Error('no Severity');
        f.isLocked = true;
      },
    });
    await waitFor(() => chips(m.el).length > 0 && m.calls.some((c) => c.method === 'field.options'), 'the chips', 15000);
    await settle(200);
    // the options (and with them the lock) have not answered: every chip is off, and the section says why
    expect(chips(m.el).every((b) => b.disabled)).toBe(true);
    // the snapshot card's own loading line is there too; the section's line is the one the chips point at
    const status = [...m.el.querySelectorAll<HTMLElement>('p.loading[role="status"]')].filter((p) => p.textContent === 'Reading the field…');
    expect(status).toHaveLength(1);
    const id = status[0]?.id ?? '';
    expect(id).not.toBe('');
    for (const b of chips(m.el)) expect(b.getAttribute('aria-describedby')).toBe(id);
    expect(m.el.textContent).not.toContain('Jira locks this field');
    // once the options answer, the line goes and the locked note says what still applies
    await waitFor(() => (m.el.textContent ?? '').includes('Jira locks this field, so it cannot be deleted or renamed.'), 'the locked note', 15000);
    expect(m.el.textContent).not.toContain('Reading the field…');
    expect(m.calls.some((c) => c.method === 'field.impact' && (c.payload as { change?: { kind?: string } }).change?.kind === 'delete')).toBe(false);
    expect(chip(m.el, 'Remove from screen').getAttribute('aria-pressed')).toBe('true');
    for (const b of chips(m.el)) expect(b.getAttribute('aria-describedby')).toBeNull();
  }, 30000);

  it('r7.3 an unlocked field while field.options loads: no "Reading which changes apply" line (Delete is evaluated at once)', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity, delays: { 'field.options': 1500 } });
    await waitFor(() => !(m.el.textContent ?? '').includes('Reading the field…') && lede(m) !== '', 'the field list', 15000);
    expect(m.el.textContent).not.toContain('Reading which changes apply…');
    expect(chip(m.el, 'Delete').getAttribute('aria-pressed')).toBe('true');
  }, 30000);
});

// ---------- direction chips, changes that change nothing, and refused changes ----------

describe('Field page: direction chips with long work-type lists, schemes holding a field only for unused work types, refused changes', () => {
  const dirs = (m: Mounted) => [...m.el.querySelectorAll<HTMLButtonElement>('.direction-row button')];
  const schemeSelect = (m: Mounted) => {
    const sel = m.el.querySelector<HTMLSelectElement>('.scheme-picker select');
    if (!sel) throw new Error('no scheme selector');
    return sel;
  };
  const requirementChip = (m: Mounted) => {
    const c = chips(m.el).find((b) => /^Make (required|optional) in field scheme$/.test(b.textContent ?? ''));
    if (!c) throw new Error('no requirement chip');
    return c;
  };
  /** Story Points also in the ITS scheme (35), whose projects use neither Epic nor Story, for Epic and Story only, with these flags. */
  const storyPointsInIts = (epic: boolean, story: boolean) => (b: FixtureBackend) => {
    const sc = b.snapshot.fieldSchemes.find((s) => s.id === FX_SCHEME.its);
    if (!sc) throw new Error('no ITS scheme');
    sc.fieldIds.push(FX_FIELD.storyPoints);
    b.snapshot.fieldSchemeItems.push({
      schemeId: FX_SCHEME.its, fieldId: FX_FIELD.storyPoints, isRequired: null, workTypeIds: ['10000', '10014'],
      workTypeRequired: [{ workTypeId: '10000', isRequired: epic }, { workTypeId: '10014', isRequired: story }], canRemove: true, canChangeRequired: true,
    });
  };

  it('a direction chip that flips many work types names the first three and "and N more work types", every name in its title, and grows with its text', async () => {
    const extra = ['Service request', 'Service request with approvals', 'Major incident', 'Problem', 'Change', 'Post-incident review', 'Report a system problem', 'Request a new account', 'Fix an account problem', 'Get IT help', 'Request new hardware', 'Request new software', 'Onboard new employees', 'Offboard employees', 'Raise a security concern'];
    const m = await mountPage('field', {
      fieldId: FX_FIELD.severity,
      backend: (b) => {
        const ids = extra.map((_, i) => String(30000 + i));
        extra.forEach((name, i) => b.snapshot.workTypes.push({ id: ids[i] ?? '', name, subtask: false }));
        b.snapshot.projectWorkTypes.find((p) => p.projectId === '10039')?.workTypeIds.push(...ids);
        // required in the ITS scheme for Major incident only, optional for every other work type
        b.snapshot.fieldSchemeItems.push({ schemeId: FX_SCHEME.its, fieldId: FX_FIELD.severity, isRequired: false, workTypeIds: [], workTypeRequired: [{ workTypeId: '30002', isRequired: true }], canRemove: true, canChangeRequired: true });
      },
    });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => dirs(m).length === 2, 'the direction chips');
    const [req, opt] = dirs(m);
    // sorted by name, as the report and the sentence under the selector list them
    expect(req?.textContent).toBe('Make required for Ask a question, Change, Emailed request and 16 more work types');
    expect(req?.title.split(', ')).toHaveLength(19);
    expect(req?.title).toContain('Raise a security concern');
    expect(req?.title).toContain('Task');
    expect(opt?.textContent).toBe('Make optional for Major incident');
    expect(opt?.title).toBe('');
    for (const b of dirs(m)) expect(b.className.split(' ')).toContain('chip--wrap');
  });

  it('a scheme that holds the field only for work types its projects do not use, required for each: Make optional, never a refused Make required', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.storyPoints, backend: storyPointsInIts(true, true) });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await act(() => requirementChip(m).click());
    await waitFor(() => m.el.querySelector('.scheme-picker select') !== null, 'the scheme selector');
    await selectValue(schemeSelect(m), FX_SCHEME.its);
    await waitFor(() => (lastImpact(m)?.change as { schemeId?: string } | undefined)?.schemeId === FX_SCHEME.its && headline(m).startsWith('Making') && !m.el.querySelector('.report--stale'), 'the ITS report');
    expect(requirementChip(m).textContent).toBe('Make optional in field scheme');
    expect(lastImpact(m)?.change).toEqual({ kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.its, required: false });
    expect(m.el.querySelector('.notice--error')).toBeNull();
    expect(m.el.querySelectorAll('.check-row input')).toHaveLength(0);
    expect(dirs(m)).toHaveLength(0);
    // no Make required for the ITS scheme was ever asked for
    expect(m.calls.some((c) => c.method === 'field.impact' && JSON.stringify(c.payload).includes(`"schemeId":"${FX_SCHEME.its}","required":true`))).toBe(false);
  });

  it('the same scheme with Epic required and Story optional offers both directions; each is the whole scheme\'s change (no work type ticked or sent), and both are judged', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.storyPoints, backend: storyPointsInIts(true, false) });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await act(() => requirementChip(m).click());
    await waitFor(() => m.el.querySelector('.scheme-picker select') !== null, 'the scheme selector');
    await selectValue(schemeSelect(m), FX_SCHEME.its);
    await waitFor(() => dirs(m).length === 2 && (lastImpact(m)?.change as { schemeId?: string } | undefined)?.schemeId === FX_SCHEME.its && headline(m).startsWith('Making'), 'the ITS report');
    expect(dirs(m).map((b) => b.textContent)).toEqual(['Make required for Story', 'Make optional for Epic']);
    expect(lastImpact(m)?.change).toEqual({ kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.its, required: true });
    expect(m.el.querySelectorAll('.check-row input')).toHaveLength(0);
    expect(m.el.querySelector('.notice--error')).toBeNull();
    await act(() => dirs(m)[1]?.click());
    await waitFor(() => (lastImpact(m)?.change as { required?: boolean } | undefined)?.required === false && headline(m).includes('optional') && !m.el.querySelector('.report--stale'), 'the optional report');
    expect(lastImpact(m)?.change).toEqual({ kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.its, required: false });
    expect(m.el.querySelector('.notice--error')).toBeNull();
  });

  it('a change the resolver refuses (BAD_REQUEST) is an info notice with its reason and no Try again', async () => {
    const reason = '"Severity" is not on screen "Quillbrook incident screen", so there is nothing to remove.';
    const m = await mountPage('field', {
      fieldId: FX_FIELD.severity,
      answer: (method, payload) =>
        method === 'field.impact' && (payload as { change?: { kind?: string } }).change?.kind === 'removeFromScreen' ? ({ ok: false, error: { code: 'BAD_REQUEST', message: reason } } as Answer<never>) : undefined,
    });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await waitFor(() => !chip(m.el, 'Remove from screen').disabled, 'the screens');
    await act(() => chip(m.el, 'Remove from screen').click());
    await waitFor(() => (m.el.querySelector('.notice--info')?.textContent ?? '').includes(reason), 'the refusal');
    const notice = m.el.querySelector('.notice--info');
    expect(notice?.textContent).toBe(`This change is not evaluated.${reason}`);
    expect(notice?.querySelector('button')).toBeNull();
    expect(m.el.querySelector('.notice--error')).toBeNull();
    expect([...m.el.querySelectorAll('button')].some((b) => b.textContent === 'Try again')).toBe(false);
    expect(headline(m)).toBe('');
  });
});

describe('Field page on a field-configuration site: Hide and Restrict to projects offer only changes that change something', () => {
  /** The test fixture's field-configuration snapshot in place of the page fixture's field-schemes one. */
  const fieldConfigSite = (edit?: (s: Snapshot) => void) => (b: FixtureBackend) => {
    const snap = quillbrookSnapshot();
    edit?.(snap);
    b.snapshot = snap;
    b.latest = { runId: snap.runId, asOf: snap.asOf };
  };
  const toolbarSelect = (m: Mounted) => {
    const sel = m.el.querySelector<HTMLSelectElement>('.toolbar select');
    if (!sel) throw new Error('no toolbar selector');
    return sel;
  };
  const selectProjects = async (m: Mounted, ids: readonly string[]) => {
    const sel = toolbarSelect(m);
    await act(() => {
      for (const o of [...sel.options]) o.selected = ids.includes(o.value);
      sel.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
  };
  const smalls = (m: Mounted) => [...m.el.querySelectorAll('.muted.small')].map((e) => e.textContent ?? '');

  it('Hide opens on a configuration that does not hide the field yet; the one that hides it is listed but cannot be picked (Due by, with a global context)', async () => {
    // a global context: every configuration's projects have the field, so the configuration APPS uses is one to hide it in
    const m = await mountPage('field', {
      fieldId: F.dueBy,
      backend: fieldConfigSite((s) => {
        for (const c of s.contexts) if (c.fieldId === F.dueBy) Object.assign(c, { isGlobalContext: true, projectIds: [] });
      }),
    });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await act(() => chip(m.el, 'Hide in field configuration').click());
    await waitFor(() => headline(m).startsWith('Hiding') && !m.el.querySelector('.report--stale'), 'the hide report');
    const sel = toolbarSelect(m);
    expect(sel.value).toBe(CONFIG.defaultConfig);
    const hiding = [...sel.options].find((o) => o.value === CONFIG.itsIncident);
    expect(hiding?.disabled).toBe(true);
    expect(hiding?.textContent).toContain('hides it today');
    expect(impactCalls(m, 'hide').map((c) => (c.payload as { change: { configId: string } }).change.configId)).toEqual([CONFIG.defaultConfig]);
    // never the configuration that hides it already ("Not affected: already hidden in this configuration")
    expect(m.el.querySelector('.report')?.textContent).not.toContain('already hidden');
  });

  it('Hide is disabled, with its reason, when every configuration in use already hides the field', async () => {
    const m = await mountPage('field', {
      fieldId: F.dueBy,
      backend: fieldConfigSite((s) => s.fieldConfigItems.push({ configId: CONFIG.defaultConfig, fieldId: F.dueBy, isHidden: true, isRequired: false, renderer: null })),
    });
    await waitFor(() => headline(m).startsWith('Deleting') && !chip(m.el, 'Restrict to projects').disabled, 'the Delete report and the options', 15000);
    expect(chip(m.el, 'Hide in field configuration').disabled).toBe(true);
    expect(smalls(m)).toContain('Hide in field configuration: Every field configuration that a project uses already hides the field, so there is nothing to hide.');
    expect(impactCalls(m, 'hide')).toHaveLength(0);
  });

  it('Restrict to projects with every project the field reaches selected says nothing changes and asks for nothing; with a global context it is a change', async () => {
    const m = await mountPage('field', { fieldId: F.dueBy, backend: fieldConfigSite() });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await act(() => chip(m.el, 'Restrict to projects').click());
    await waitFor(() => KEEP_NONE_HEADLINE.test(headline(m)) && !m.el.querySelector('.report--stale'), 'the keep-none report');
    expect(smalls(m)).toContain(`Nothing selected: every project loses the field. ${KEEP_NONE_NOTE}`);
    await selectProjects(m, [P.ITS]);
    await settle(300);
    expect(smalls(m)).toContain('Every project the field reaches today is selected, so nothing changes. Leave out at least one project to see what it loses.');
    expect(smalls(m).some((t) => t.startsWith('Nothing selected'))).toBe(false);
    expect(impactCalls(m, 'narrowContext').map((c) => (c.payload as { change: { keepProjectIds: string[] } }).change.keepProjectIds)).toEqual([[]]);
    expect(headline(m)).toBe('');
    expect(evaluating(m)).toBe('');

    // Severity has a global context: keeping every project makes it a context for those projects only
    const sev = await mountPage('field', { fieldId: F.severity, backend: fieldConfigSite() });
    await waitFor(() => headline(sev).startsWith('Deleting'), 'the Severity Delete report', 15000);
    await act(() => chip(sev.el, 'Restrict to projects').click());
    await waitFor(() => KEEP_NONE_HEADLINE.test(headline(sev)) && !sev.el.querySelector('.report--stale'), 'the Severity keep-none report');
    // every project the global context reaches: PDASH is team-managed in this fixture, so it is not one of them
    const every = [P.ITS, P.APPS, P.PAPI];
    await selectProjects(sev, every);
    await waitFor(() => impactCalls(sev, 'narrowContext').length === 2 && !sev.el.querySelector('.report--stale') && headline(sev).startsWith('Narrowing'), 'the keep-all report');
    expect([...((impactCalls(sev, 'narrowContext')[1]?.payload as { change: { keepProjectIds: string[] } }).change.keepProjectIds)].sort()).toEqual([...every].sort());
    expect(sev.el.querySelector('.notice--error')).toBeNull();
  });

  it('Restrict to projects with nothing selected says Jira reaches that outcome only by deleting the contexts, and names the change so, never "Restrict to no project"', async () => {
    // a context left with no project applies to every project (Jira's POST /field/{fieldId}/context/{contextId}/project/remove)
    for (const fieldId of [F.customerImpact, F.severity]) {
      const m = await mountPage('field', { fieldId, backend: fieldConfigSite() });
      await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
      await act(() => chip(m.el, 'Restrict to projects').click());
      await waitFor(() => KEEP_NONE_HEADLINE.test(headline(m)) && !m.el.querySelector('.report--stale'), 'the keep-none report');
      expect(smalls(m)).toContain("Nothing selected: every project loses the field. In Jira that means deleting the field's contexts: a context left with no project applies to every project.");
      expect(evaluating(m)).toBe('Evaluating: Remove from every project (delete its contexts)');
      expect(m.el.textContent).not.toContain('Restrict to no project');
      expect(impactCalls(m, 'narrowContext').map((c) => (c.payload as { change: { keepProjectIds: string[] } }).change.keepProjectIds)).toEqual([[]]);
    }
  });

  it('with no field configuration in the snapshot and no context reaching a project, Hide and Restrict are disabled with their reasons, and no line claims every project loses the field', async () => {
    const m = await mountPage('field', {
      fieldId: F.dueBy,
      backend: fieldConfigSite((s) => {
        s.fieldConfigs = [];
        s.fieldConfigItems = [];
        s.fieldConfigSchemes = [];
        s.stages.fieldConfigs = { ...s.stages.fieldConfigs, status: 'failed', error: 'fieldConfigs: 500' };
        s.contexts = s.contexts.filter((c) => c.fieldId !== F.dueBy);
      }),
    });
    await waitFor(() => headline(m).startsWith('Deleting') && !chip(m.el, 'Remove from screen').title.startsWith('Reading'), 'the Delete report and the options', 15000);
    expect(chip(m.el, 'Hide in field configuration').disabled).toBe(true);
    expect(chip(m.el, 'Restrict to projects').disabled).toBe(true);
    expect(smalls(m)).toContain('Hide in field configuration: The snapshot lists no field configuration that a project uses (the field configurations stage may not have completed).');
    expect(smalls(m)).toContain('Restrict to projects: No context of this field reaches a project in the snapshot, so there is nothing to restrict.');
    expect(m.el.textContent).not.toContain('every project loses the field');
    expect(chip(m.el, 'Delete').getAttribute('aria-pressed')).toBe('true');
  });

  it('a field Jira locks (Rank): Restrict to projects is disabled with the lock reason, the lock note names the contexts, and no context change is asked for', async () => {
    const m = await mountPage('field', { fieldId: F.rank, backend: fieldConfigSite() });
    await waitFor(() => !chip(m.el, 'Remove from screen').title.startsWith('Reading') && !(m.el.textContent ?? '').includes('Reading the field…'), 'the options', 15000);
    await settle(300);
    const restrict = chip(m.el, 'Restrict to projects');
    expect(restrict.disabled).toBe(true);
    expect(restrict.title).toBe(LOCKED_CONTEXT_REFUSAL);
    expect(chip(m.el, 'Delete').title).toBe(LOCKED_FIELD_REFUSAL);
    const text = m.el.textContent ?? '';
    expect(text).toContain('Jira locks this field, so it cannot be deleted or renamed, and its contexts cannot be changed.');
    expect(text).not.toMatch(/Restrict to projects[^.]*still appl/);
    expect(smalls(m).some((s) => s.startsWith('Restrict to projects:'))).toBe(false);
    expect(impactCalls(m, 'narrowContext')).toEqual([]);
  });
});

describe('Field page, Restrict to projects: unread contexts are never read as no project or every project, and long key lists are shortened', () => {
  const fieldConfigSite = (edit?: (s: Snapshot) => void) => (b: FixtureBackend) => {
    const snap = quillbrookSnapshot();
    edit?.(snap);
    b.snapshot = snap;
    b.latest = { runId: snap.runId, asOf: snap.asOf };
  };
  const selectProjects = async (m: Mounted, ids: readonly string[]) => {
    const sel = m.el.querySelector<HTMLSelectElement>('.toolbar select');
    if (!sel) throw new Error('no toolbar selector');
    await act(() => {
      for (const o of [...sel.options]) o.selected = ids.includes(o.value);
      sel.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
  };
  const smalls = (m: Mounted) => [...m.el.querySelectorAll('.muted.small')].map((e) => e.textContent ?? '');
  const UNREAD = 'The last crawl could not read all of this field’s contexts, so the projects it reaches are not known. Run a new crawl.';
  const PARTLY = 'The last crawl could not read all of this field’s contexts, so this list may miss projects that have the field.';
  const optionsSettled = (m: Mounted) => m.calls.some((c) => c.method === 'field.options') && !chip(m.el, 'Remove from screen').title.startsWith('Reading');

  it('a field whose context list could not be read: Restrict is disabled because its contexts are not known, not because it reaches no project; the lede says the reach is not known', async () => {
    const m = await mountPage('field', {
      fieldId: F.affectedService,
      backend: fieldConfigSite((s) => {
        s.contexts = s.contexts.filter((c) => c.fieldId !== F.affectedService);
        s.stages.contexts = { ...s.stages.contexts, warnings: [`contexts: 403 on the context list of ${F.affectedService}; its contexts could not be read`] };
      }),
    });
    await waitFor(() => headline(m).startsWith('Deleting') && optionsSettled(m), 'the Delete report and the options', 15000);
    expect(chip(m.el, 'Restrict to projects').disabled).toBe(true);
    expect(chip(m.el, 'Restrict to projects').title).toBe(UNREAD);
    expect(smalls(m)).toContain(`Restrict to projects: ${UNREAD}`);
    expect(m.el.textContent).not.toContain('nothing to restrict');
    expect(lede(m)).toContain('the projects it reaches are not known (its contexts could not all be read)');
    expect(lede(m)).not.toContain('No projects');
  });

  it('the contexts stage failed: every field\'s Restrict with no listed project gives the unread reason', async () => {
    const m = await mountPage('field', {
      fieldId: F.dueBy,
      backend: fieldConfigSite((s) => {
        s.contexts = [];
        s.stages.contexts = { ...s.stages.contexts, status: 'failed', error: 'contexts: 500' };
      }),
    });
    await waitFor(() => headline(m).startsWith('Deleting') && optionsSettled(m), 'the Delete report and the options', 15000);
    expect(chip(m.el, 'Restrict to projects').disabled).toBe(true);
    expect(chip(m.el, 'Restrict to projects').title).toBe(UNREAD);
    expect(lede(m)).not.toContain('No projects');
  });

  it('a field whose global context was not read: keeping every listed project is sent and judged, never "nothing changes", and the list is said to be partial', async () => {
    const m = await mountPage('field', {
      fieldId: F.severity,
      backend: fieldConfigSite((s) => {
        s.contexts = s.contexts.filter((c) => !(c.fieldId === F.severity && c.isGlobalContext));
        s.stages.contexts = { ...s.stages.contexts, warnings: [`contexts: 500 on the context list of ${F.severity}; its contexts could not be read`] };
      }),
    });
    await waitFor(() => headline(m).startsWith('Deleting') && optionsSettled(m), 'the Delete report and the options', 15000);
    await act(() => chip(m.el, 'Restrict to projects').click());
    await waitFor(() => KEEP_NONE_HEADLINE.test(headline(m)) && !m.el.querySelector('.report--stale'), 'the keep-none report');
    expect(smalls(m)).toContain(`Nothing selected: every listed project loses the field. ${KEEP_NONE_NOTE}`);
    expect(smalls(m)).toContain(PARTLY);
    await selectProjects(m, [P.ITS]);
    await waitFor(() => impactCalls(m, 'narrowContext').length === 2 && headline(m).startsWith('Narrowing') && !m.el.querySelector('.report--stale'), 'the keep-ITS report');
    expect((impactCalls(m, 'narrowContext')[1]?.payload as { change: { keepProjectIds: string[] } }).change.keepProjectIds).toEqual([P.ITS]);
    expect(m.el.textContent).not.toContain('so nothing changes');
    expect(smalls(m)).toContain('Keeping ITS.');
    expect(m.el.querySelector('.notice--error')).toBeNull();
    expect(lede(m)).toContain('not known');
  });

  it('keeping 55 of 59 projects: the Keeping line and the Evaluating line name 8 keys and "and N more projects", every key in a title', async () => {
    const extra = Array.from({ length: 56 }, (_, i) => ({ id: String(20001 + i), key: `PRJ${i + 1}`, name: `Project ${i + 1}`, typeKey: 'software', simplified: false }));
    const m = await mountPage('field', {
      fieldId: F.storyPoints,
      backend: fieldConfigSite((s) => {
        s.projects = [...s.projects, ...extra];
        // the fixture's Story points estimate is locked, and Jira does not let an admin change a locked field's contexts
        // (Restrict to projects is refused for it): unlocked here, since this test is about the long key lists
        for (const f of s.fields) if (f.id === F.storyPoints) f.isLocked = false;
      }),
    });
    await waitFor(() => optionsSettled(m) && !chip(m.el, 'Restrict to projects').disabled, 'the options', 15000);
    await act(() => chip(m.el, 'Restrict to projects').click());
    await waitFor(() => KEEP_NONE_HEADLINE.test(headline(m)) && !m.el.querySelector('.report--stale'), 'the keep-none report');
    const keep = extra.slice(0, 55).map((p) => p.id);
    await selectProjects(m, keep);
    await waitFor(() => impactCalls(m, 'narrowContext').length === 2 && !m.el.querySelector('.report--stale'), 'the keep-55 report');
    const keepingLine = smalls(m).find((t) => t.startsWith('Keeping')) ?? '';
    // 59 listed: the fixture's 4 projects and the 56 added, less PDASH (team-managed: the global context does not reach it)
    expect(keepingLine).toMatch(/^Keeping 55 of the 59 projects listed: (PRJ\d+, ){7}PRJ\d+ and 47 more projects\.$/);
    const keepingEl = [...m.el.querySelectorAll<HTMLElement>('.muted.small')].find((e) => (e.textContent ?? '').startsWith('Keeping'));
    expect(keepingEl?.title.split(', ')).toHaveLength(55);
    const evalEl = [...m.el.querySelectorAll<HTMLElement>('p.evaluating')][0];
    expect(evalEl?.textContent).toMatch(/^Evaluating: Restrict to (PRJ\d+, ){7}PRJ\d+ and 47 more projects$/);
    expect(evalEl?.title.startsWith('Restrict to ')).toBe(true);
    expect(evalEl?.title.replace('Restrict to ', '').split(', ')).toHaveLength(55);
    expect((evalEl?.textContent ?? '').length).toBeLessThan(120);
  });

  it('the lede says what Jira gave for the field\'s last use in words that read after a middle dot', async () => {
    const cases: [string | null, string | null, string][] = [
      ['NO_INFORMATION', null, 'Jira has no last-use date for it'],
      ['NOT_TRACKED', null, 'last use not tracked by Jira'],
      ['TRACKED', null, 'last use tracked by Jira, but no date given'],
      [null, null, 'last use not known'],
    ];
    for (const [type, at, words] of cases) {
      const m = await mountPage('field', {
        fieldId: F.dueBy,
        backend: fieldConfigSite((s) => {
          s.fields = s.fields.map((f) => (f.id === F.dueBy ? { ...f, lastUsedType: type, lastUsedAt: at } : f));
        }),
      });
      await waitFor(() => lede(m).includes(words), `the lede for ${String(type)}`, 15000);
      expect(lede(m).endsWith(` · ${words}`)).toBe(true);
      expect(lede(m)).not.toMatch(/last used (no information|not tracked|tracked, no date|unknown)/);
    }
  });
});

describe('field-configuration sites: Hide only where the field is, unread reach on the Fields page, projects the app cannot see', () => {
  const fieldConfigSite = (edit?: (s: Snapshot) => void) => (b: FixtureBackend) => {
    const snap = quillbrookSnapshot();
    edit?.(snap);
    b.snapshot = snap;
    b.latest = { runId: snap.runId, asOf: snap.asOf };
  };
  const toolbarSelect = (m: Mounted) => {
    const sel = m.el.querySelector<HTMLSelectElement>('.toolbar select');
    if (!sel) throw new Error('no toolbar selector');
    return sel;
  };
  const selectProjects = async (m: Mounted, ids: readonly string[]) => {
    const sel = toolbarSelect(m);
    await act(() => {
      for (const o of [...sel.options]) o.selected = ids.includes(o.value);
      sel.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
  };
  const smalls = (m: Mounted) => [...m.el.querySelectorAll('.muted.small')].map((e) => e.textContent ?? '');
  const optionsSettled = (m: Mounted) => m.calls.some((c) => c.method === 'field.options') && !chip(m.el, 'Remove from screen').title.startsWith('Reading');
  const hideConfigIds = (m: Mounted) => impactCalls(m, 'hide').map((c) => (c.payload as { change: { configId: string } }).change.configId);

  it('Affected service (context: ITS only): Hide opens on ITS incident fields; Default Field Configuration (APPS only) is listed but cannot be picked, and is never asked about', async () => {
    const { CONFIG_UNREACHED_TITLE } = await import('../../ui/src/pages/Field');
    const m = await mountPage('field', { fieldId: F.affectedService, backend: fieldConfigSite() });
    await waitFor(() => headline(m).startsWith('Deleting') && optionsSettled(m), 'the Delete report and the options', 15000);
    await act(() => chip(m.el, 'Hide in field configuration').click());
    await waitFor(() => headline(m).startsWith('Hiding') && !m.el.querySelector('.report--stale'), 'the hide report');
    const sel = toolbarSelect(m);
    expect(sel.value).toBe(CONFIG.itsIncident);
    const unreached = [...sel.options].find((o) => o.value === CONFIG.defaultConfig);
    expect(unreached?.disabled).toBe(true);
    expect(unreached?.title).toBe(CONFIG_UNREACHED_TITLE);
    expect(unreached?.title).toBe('No project that uses this configuration has the field, so hiding it here changes nothing.');
    expect(hideConfigIds(m)).toEqual([CONFIG.itsIncident]);
    expect(headline(m)).toContain('ITS incident fields');
    expect(m.el.querySelector('.notice--error')).toBeNull();
  });

  it('Due by: its ITS configuration hides it already and APPS\'s configuration is not reached, so Hide is disabled with that reason and nothing is asked', async () => {
    const { NOTHING_TO_HIDE_REASON } = await import('../../ui/src/pages/Field');
    const m = await mountPage('field', { fieldId: F.dueBy, backend: fieldConfigSite() });
    await waitFor(() => headline(m).startsWith('Deleting') && optionsSettled(m), 'the Delete report and the options', 15000);
    expect(chip(m.el, 'Hide in field configuration').disabled).toBe(true);
    expect(chip(m.el, 'Hide in field configuration').title).toBe(NOTHING_TO_HIDE_REASON);
    expect(smalls(m)).toContain(`Hide in field configuration: ${NOTHING_TO_HIDE_REASON}`);
    expect(hideConfigIds(m)).toEqual([]);
  });

  it('a field no configuration of which is used by a project it reaches: Hide is disabled with that reason', async () => {
    const { NO_REACHED_CONFIG_REASON } = await import('../../ui/src/pages/Field');
    // Affected service, with its ITS context moved to PAPI (no field configuration scheme): neither configuration is reached
    const m = await mountPage('field', {
      fieldId: F.affectedService,
      backend: fieldConfigSite((s) => {
        for (const c of s.contexts) if (c.fieldId === F.affectedService) c.projectIds = [P.PAPI];
      }),
    });
    await waitFor(() => headline(m).startsWith('Deleting') && optionsSettled(m), 'the Delete report and the options', 15000);
    expect(chip(m.el, 'Hide in field configuration').disabled).toBe(true);
    expect(chip(m.el, 'Hide in field configuration').title).toBe(NO_REACHED_CONFIG_REASON);
    expect(hideConfigIds(m)).toEqual([]);
  });

  it('a context that also lists a project the app cannot see: the lede counts it, and keeping every listed project is sent and shows what that project loses', async () => {
    const { unlistedProjectsNote } = await import('../../ui/src/pages/Field');
    const m = await mountPage('field', {
      fieldId: F.customerImpact,
      backend: fieldConfigSite((s) => {
        for (const c of s.contexts) if (c.fieldId === F.customerImpact) c.projectIds = [...c.projectIds, '10099'];
      }),
    });
    await waitFor(() => headline(m).startsWith('Deleting') && optionsSettled(m) && lede(m).includes('last used'), 'the Delete report, the options and the field', 15000);
    expect(lede(m)).toContain('3 projects (1 the app cannot see)');
    await act(() => chip(m.el, 'Restrict to projects').click());
    await waitFor(() => KEEP_NONE_HEADLINE.test(headline(m)) && !m.el.querySelector('.report--stale'), 'the keep-none report');
    expect([...toolbarSelect(m).options].map((o) => o.value).sort()).toEqual([P.APPS, P.ITS].sort());
    expect(smalls(m)).toContain(unlistedProjectsNote(1));
    expect(unlistedProjectsNote(1)).toBe(
      'Its contexts also list 1 project the app cannot see (archived, deleted, or not browsable by the app); restricting to the projects listed here removes the field from that one.',
    );
    await selectProjects(m, [P.APPS, P.ITS]);
    await waitFor(() => impactCalls(m, 'narrowContext').length === 2 && headline(m).startsWith('Narrowing') && !m.el.querySelector('.report--stale'), 'the keep-all report');
    expect(smalls(m).some((t) => t.includes('so nothing changes'))).toBe(false);
    expect([...((impactCalls(m, 'narrowContext')[1]?.payload as { change: { keepProjectIds: string[] } }).change.keepProjectIds)].sort()).toEqual([P.APPS, P.ITS].sort());
    expect(m.el.querySelector('.report')?.textContent).toContain('10099');
    expect(m.el.querySelector('.notice--error')).toBeNull();
  });

  const reachCell = (m: Mounted, name: string) => {
    const row = [...m.el.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('.row-link')?.textContent === name);
    return row?.querySelectorAll('td')[3]?.textContent ?? null;
  };

  it('Fields page: a field whose contexts were not read says its reach is not known, not "No projects"; the others keep theirs', async () => {
    const { REACH_NOT_KNOWN } = await import('../../ui/src/pages/Fields');
    const m = await mountPage('fields', {
      backend: fieldConfigSite((s) => {
        s.contexts = s.contexts.filter((c) => c.fieldId !== F.affectedService);
        s.stages.contexts = { ...s.stages.contexts, warnings: [`contexts: 403 on the context list of ${F.affectedService}; its contexts could not be read`] };
      }),
    });
    await waitFor(() => reachCell(m, 'Affected service') !== null && reachCell(m, 'Affected service') !== '…', 'the field list and the coverage', 15000);
    expect(reachCell(m, 'Affected service')).toBe(REACH_NOT_KNOWN);
    expect(REACH_NOT_KNOWN).toBe('Not known (contexts not read)');
    expect(reachCell(m, 'Customer impact')).toBe('2 projects');
    // PDASH is team-managed in this snapshot: the global context reaches the company-managed projects only
    expect(reachCell(m, 'Severity')).toBe('All company-managed projects (global context)');
  });

  it('Fields page: with the contexts stage failed, no field says "No projects"', async () => {
    const { REACH_NOT_KNOWN } = await import('../../ui/src/pages/Fields');
    const m = await mountPage('fields', {
      backend: fieldConfigSite((s) => {
        s.contexts = [];
        s.stages.contexts = { ...s.stages.contexts, status: 'failed', error: 'contexts: 500' };
      }),
    });
    await waitFor(() => reachCell(m, 'Severity') !== null && reachCell(m, 'Severity') !== '…', 'the field list and the coverage', 15000);
    const cells = [...m.el.querySelectorAll('tbody tr')].map((tr) => tr.querySelectorAll('td')[3]?.textContent ?? '');
    expect(cells.length).toBeGreaterThan(3);
    expect(cells.every((c) => c === REACH_NOT_KNOWN)).toBe(true);
    expect(m.el.textContent).not.toContain('No projects');
  });
});

describe('Field page: a burst of picks sends one impact call; the description is read live', () => {
  const fieldConfigSite = (b: FixtureBackend) => {
    const snap = quillbrookSnapshot();
    b.snapshot = snap;
    b.latest = { runId: snap.runId, asOf: snap.asOf };
  };
  const selectProjects = async (m: Mounted, ids: readonly string[]) => {
    const sel = m.el.querySelector<HTMLSelectElement>('.toolbar select');
    if (!sel) throw new Error('no project selector');
    await act(() => {
      for (const o of [...sel.options]) o.selected = ids.includes(o.value);
      sel.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
  };
  const stale = (m: Mounted) => m.el.querySelector('.report--stale') !== null;

  it('six picks in Restrict to projects, 40 ms apart, send one field.impact call (the last pick); the report on screen waits dimmed', async () => {
    const { SELECTION_DEBOUNCE_MS } = await import('../../ui/src/pages/Field');
    expect(SELECTION_DEBOUNCE_MS).toBeGreaterThanOrEqual(300);
    const m = await mountPage('field', { fieldId: F.severity, backend: fieldConfigSite });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await act(() => chip(m.el, 'Restrict to projects').click());
    await waitFor(() => KEEP_NONE_HEADLINE.test(headline(m)) && !stale(m), 'the keep-none report');
    const before = impactCalls(m, 'narrowContext').length;
    for (const ids of [[P.ITS], [P.APPS], [P.PAPI], [P.PDASH], [P.ITS, P.APPS], [P.APPS, P.PAPI]]) {
      await selectProjects(m, ids);
      await settle(40);
    }
    // the picks are shown at once; the report is the previous one, dimmed, until the picks stop
    expect(evaluating(m)).toContain('APPS');
    expect(stale(m)).toBe(true);
    expect(impactCalls(m, 'narrowContext')).toHaveLength(before);
    await waitFor(() => impactCalls(m, 'narrowContext').length > before && !stale(m), 'the settled report');
    await settle(SELECTION_DEBOUNCE_MS + 150);
    const sent = impactCalls(m, 'narrowContext').slice(before).map((c) => [...(c.payload as { change: { keepProjectIds: string[] } }).change.keepProjectIds].sort());
    expect(sent).toEqual([[P.APPS, P.PAPI].sort()]);
  });

  it('a click on another chip is asked for at once, not after the pause', async () => {
    const m = await mountPage('field', { fieldId: F.severity, backend: fieldConfigSite });
    await waitFor(() => headline(m).startsWith('Deleting') && !chip(m.el, 'Remove from screen').disabled, 'the Delete report and the options', 15000);
    await act(() => chip(m.el, 'Remove from screen').click());
    await settle(60);
    expect(impactCalls(m, 'removeFromScreen')).toHaveLength(1);
  });

  it('ticking work types in a row sends one field.impact call and at most one count of issues without a value', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.severity });
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    await act(() => chip(m.el, 'Make required in field scheme').click());
    await waitFor(() => headline(m).startsWith('Making') && !stale(m), 'the requirement report');
    const boxes = [...m.el.querySelectorAll<HTMLInputElement>('.check-row input')];
    expect(boxes.length).toBeGreaterThanOrEqual(3);
    const impactsBefore = impactCalls(m, 'setRequiredInFieldScheme').length;
    const countsBefore = m.calls.filter((c) => c.method === 'field.valueCount').length;
    for (const box of boxes.slice(0, 2)) {
      await act(() => box.click());
      await settle(30);
    }
    await waitFor(() => impactCalls(m, 'setRequiredInFieldScheme').length > impactsBefore && !stale(m), 'the two-work-type report');
    await settle(800);
    const sent = impactCalls(m, 'setRequiredInFieldScheme').slice(impactsBefore).map((c) => (c.payload as { change: { workTypeIds?: string[] } }).change.workTypeIds);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toHaveLength(2);
    expect(m.calls.filter((c) => c.method === 'field.valueCount').length - countsBefore).toBeLessThanOrEqual(1);
  });

  const snapshotCard = (m: Mounted) => m.el.querySelectorAll('.card')[1]?.textContent ?? '';

  it('the description shown is the one field.options read from Jira, marked as read now; never one a snapshot stored', async () => {
    const { FIXTURE_FIELD_DESCRIPTIONS } = await import('../../ui/src/fixture-snapshot');
    const m = await mountPage('field', {
      fieldId: FX_FIELD.severity,
      backend: (b) => {
        for (const f of b.snapshot.fields) f.description = 'Stored text from an earlier crawl';
      },
    });
    await waitFor(() => snapshotCard(m).includes('Description'), 'the description');
    expect(snapshotCard(m)).toContain(`Description${FIXTURE_FIELD_DESCRIPTIONS[FX_FIELD.severity]} (read from Jira now)`);
    expect(m.el.textContent).not.toContain('Stored text from an earlier crawl');
  });

  it('when the description could not be read, the card has no Description row and everything else is shown', async () => {
    const m = await mountPage('field', {
      fieldId: FX_FIELD.severity,
      backend: (b) => {
        const call = b.call.bind(b);
        b.call = (async (method: MethodName, payload: unknown) => {
          const a = await call(method, payload as never);
          if (method === 'field.options' && a.ok) delete (a.value as { liveDescription?: unknown }).liveDescription;
          return a;
        }) as typeof b.call;
      },
    });
    await waitFor(() => /field scheme/.test(lede(m)) && snapshotCard(m).includes('JQL names'), 'the field options and the card');
    expect(snapshotCard(m)).not.toContain('Description');
    expect(snapshotCard(m)).toContain('Dependents');
    expect(chip(m.el, 'Remove from screen').disabled).toBe(false);
  });
});

describe('Automation page: a part Forge refuses for the storage limit is sent again after a wait', () => {
  const SEEDED_RULE = (JSON.parse(readFileSync(fileURLToPath(new URL('../../scripts/out/automation-rule.json', import.meta.url)), 'utf8')) as { rule: Record<string, unknown> }).rule;
  const bigExport = (n: number) => JSON.stringify({ rules: Array.from({ length: n }, (_, i) => ({ ...SEEDED_RULE, uuid: `rule-${String(i).padStart(4, '0')}`, name: `Escalate S1 incidents ${i + 1}` })) });
  const BUSY = { ok: false, error: { code: 'STORAGE_BUSY', message: "Forge refused the app's storage call: the app used up its storage calls for this minute. Wait a minute and try again." } } as Answer<never>;

  async function mountAutomation(busyCalls: (n: number) => boolean) {
    const calls: Mounted['calls'] = [];
    const base = createFixtureTransport();
    base.backend.snapshot.automation = null;
    let n = 0;
    const transport: Transport = {
      ...base,
      async invoke(method, payload) {
        calls.push({ method, payload });
        if (method === 'automation.import' && busyCalls(++n)) return BUSY;
        return base.invoke(method, payload);
      },
      async open() {},
    };
    const el = win.document.createElement('div');
    win.document.body.appendChild(el);
    const root = client.createRoot(el);
    const { AutomationPage } = await import('../../ui/src/pages/Automation');
    await act(() => root.render(React.createElement(AutomationPage, { transport, storageRetryMs: 300 })));
    const m: Mounted = { el, calls, unmount: async () => { await act(() => root.unmount()); el.remove(); } };
    mounted.push(m);
    await waitFor(() => !(el.textContent ?? '').includes('Loading field names'), 'the field list');
    const input = el.querySelector<HTMLInputElement>('input[type=file]');
    if (!input) throw new Error('no file input');
    Object.defineProperty(input, 'files', { value: [new win.File([bigExport(700)], 'automation-rules.json', { type: 'application/json' })], configurable: true });
    await act(() => { input.dispatchEvent(new win.Event('change', { bubbles: true })); });
    const importBtn = () => [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.textContent ?? '').startsWith('Import'));
    await waitFor(() => importBtn()?.textContent === 'Import 2100 references', 'the parsed summary', 15000);
    await act(() => importBtn()?.click());
    return { m, backend: base.backend, imports: () => calls.filter((c) => c.method === 'automation.import') };
  }

  it('STORAGE_BUSY on part 2: the page says it waits, sends part 2 again and the file is imported whole', async () => {
    const { m, backend, imports } = await mountAutomation((n) => n === 2);
    await waitFor(() => (m.el.textContent ?? '').includes('Forge refused part 2 of 2: the app used up its storage calls for this minute. It is sent again in a minute.'), 'the wait notice', 15000);
    await waitFor(() => (m.el.textContent ?? '').includes('Imported 2100 references'), 'the import', 15000);
    const parts = imports().map((c) => (c.payload as { part?: { index: number } }).part?.index);
    expect(parts).toEqual([0, 1, 1]);
    expect(backend.snapshot.automation?.ruleCount).toBe(700);
    expect(m.el.textContent).not.toContain('The import failed');
  }, 30000);

  it('the last part refused every time stops the import after two more tries; the page says the file may or may not be in the import (the last part is the storing call)', async () => {
    const { IMPORT_PART_RETRIES } = await import('../../ui/src/pages/Automation');
    const { m, backend, imports } = await mountAutomation((n) => n >= 2);
    await waitFor(() => (m.el.textContent ?? '').includes('The import failed at part 2 of 2'), 'the failure', 15000);
    expect(imports()).toHaveLength(2 + IMPORT_PART_RETRIES);
    expect(m.el.textContent).toContain('The last part is where the parts are added to the import together, and this error does not show whether that happened, so the file’s 700 rules may or may not be in the import. Current import above has been read again.');
    expect(m.el.textContent).toContain('Import the same file again to be sure');
    expect(m.el.textContent).not.toContain('Nothing from this file was imported');
    expect(m.el.textContent).not.toContain('were not imported');
    expect(backend.snapshot.automation).toBeNull();
  }, 30000);

  it('the last part stores the file and the staging cleanup then fails once: the page says the file was imported, as the card does', async () => {
    const { IMPORT_STAGING_KEY } = await import('../../src/resolver-deps');
    const calls: Mounted['calls'] = [];
    const base = createFixtureTransport();
    base.backend.snapshot.automation = null;
    const staging = base.backend.importStaging;
    const del = staging.delete.bind(staging);
    let thrown = 0;
    staging.delete = async (key: string) => {
      if (key === IMPORT_STAGING_KEY && thrown === 0) {
        thrown += 1;
        throw new Error('KVS delete failed');
      }
      await del(key);
    };
    const transport: Transport = { ...base, invoke: (method, payload) => { calls.push({ method, payload }); return base.invoke(method, payload); }, async open() {} };
    const el = win.document.createElement('div');
    win.document.body.appendChild(el);
    const root = client.createRoot(el);
    const { AutomationPage } = await import('../../ui/src/pages/Automation');
    await act(() => root.render(React.createElement(AutomationPage, { transport, storageRetryMs: 300 })));
    const m: Mounted = { el, calls, unmount: async () => { await act(() => root.unmount()); el.remove(); } };
    mounted.push(m);
    await waitFor(() => !(el.textContent ?? '').includes('Loading field names'), 'the field list');
    const input = el.querySelector<HTMLInputElement>('input[type=file]');
    if (!input) throw new Error('no file input');
    Object.defineProperty(input, 'files', { value: [new win.File([bigExport(700)], 'automation-rules.json', { type: 'application/json' })], configurable: true });
    await act(() => { input.dispatchEvent(new win.Event('change', { bubbles: true })); });
    const importBtn = () => [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.textContent ?? '').startsWith('Import'));
    await waitFor(() => importBtn()?.textContent === 'Import 2100 references', 'the parsed summary', 15000);
    await act(() => importBtn()?.click());
    await waitFor(() => (el.textContent ?? '').includes('Imported 2100 references'), 'the import', 15000);
    expect(thrown).toBe(1);
    expect(el.textContent).not.toContain('The import failed');
    expect(el.textContent).not.toContain('Nothing from this file was imported');
    const stored = (b: FixtureBackend) => b.snapshot.automation;
    expect(stored(base.backend)?.ruleCount).toBe(700);
    expect(stored(base.backend)?.refs).toHaveLength(2100);
    await waitFor(() => (el.textContent ?? '').includes('700 rules'), 'the Current import card');
  }, 30000);
});

describe('field schemes no listed project uses: the Field page and the Fields list never say "in no field scheme" for a field such a scheme holds', () => {
  /** Customer impact moved out of every scheme a project uses, into a scheme whose projects were deleted. */
  const onlyInIdleScheme = (extra?: (s: Snapshot) => void) => (b: FixtureBackend) => {
    for (const s of b.snapshot.fieldSchemes) s.fieldIds = s.fieldIds.filter((f) => f !== FX_FIELD.customerImpact);
    b.snapshot.fieldSchemeItems = b.snapshot.fieldSchemeItems.filter((i) => i.fieldId !== FX_FIELD.customerImpact);
    b.snapshot.fieldSchemes.push({ id: '2', name: 'Service desk lab field scheme', description: null, isDefault: false, projectIds: [], fieldIds: [FX_FIELD.customerImpact], reportedFieldsCount: 31 });
    extra?.(b.snapshot);
  };
  const reachCell = (m: Mounted, name: string) => {
    const row = [...m.el.querySelectorAll('tbody tr')].find((tr) => (tr.querySelector('td')?.textContent ?? '').includes(name));
    return [...(row?.querySelectorAll('td') ?? [])].map((td) => td.textContent ?? '').find((t) => t.startsWith('No projects') || /project/.test(t)) ?? '';
  };

  it('a field only in a scheme no project uses: the lede names the scheme, the scheme chips say why they are off, and the Fields list says the same', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.customerImpact, backend: onlyInIdleScheme() });
    await waitFor(() => /field scheme/.test(lede(m)), 'the field options', 15000);
    expect(lede(m)).toContain('only in field scheme “Service desk lab field scheme”, which no project uses, so available in no project');
    expect(lede(m)).not.toContain('in no field scheme');
    await waitFor(() => chips(m.el).length > 0 && !(m.el.textContent ?? '').includes('Reading which changes apply'), 'the chips', 15000);
    const remove = chips(m.el).find((b) => (b.textContent ?? '').startsWith('Remove from field scheme'));
    if (remove) {
      expect(remove.disabled).toBe(true);
      expect(remove.title).toBe('Only a field scheme that no project uses holds this field.');
    }
    expect(m.el.textContent).not.toContain('No field scheme holds this field.');

    const list = await mountPage('fields', { backend: onlyInIdleScheme() });
    await waitFor(() => reachCell(list, 'Customer impact') !== '' && !reachCell(list, 'Customer impact').includes('…'), 'the Fields list', 15000);
    expect(reachCell(list, 'Customer impact')).toBe('No projects (only in field schemes no project uses)');
  }, 60000);

  it('a scheme only a project the app cannot see uses: "available in no project the app can see", never "in no field scheme"', async () => {
    const { unseenProjectWarning } = await import('../../src/crawl/field-schemes');
    const unseen = onlyInIdleScheme((s) => {
      s.stages.fieldSchemes.warnings.push(unseenProjectWarning({ id: '2', name: 'Service desk lab field scheme' }, '10099', 'LAB'));
    });
    const m = await mountPage('field', { fieldId: FX_FIELD.customerImpact, backend: unseen });
    await waitFor(() => /field scheme/.test(lede(m)), 'the field options', 15000);
    expect(lede(m)).toContain('only in field scheme “Service desk lab field scheme”, which a project the app cannot see uses, so available in no project the app can see');
    const list = await mountPage('fields', { backend: unseen });
    await waitFor(() => reachCell(list, 'Customer impact') !== '' && !reachCell(list, 'Customer impact').includes('…'), 'the Fields list', 15000);
    expect(reachCell(list, 'Customer impact')).toBe('No projects the app can see (in a field scheme a project the app cannot see uses)');
  }, 60000);

  /** The "Field schemes" row of the "In the snapshot" card. */
  const schemesRow = (m: Mounted) => {
    const card = [...m.el.querySelectorAll('.card')].find((c) => (c.textContent ?? '').startsWith('In the snapshot'));
    const dt = [...(card?.querySelectorAll('dt') ?? [])].find((d) => d.textContent === 'Field schemes');
    return dt?.nextElementSibling?.textContent ?? '';
  };

  it('the "In the snapshot" card lists a scheme no listed project uses with how it is used, never "none holds it" (none, unseen and maybeUnseen)', async () => {
    const { unseenProjectWarning } = await import('../../src/crawl/field-schemes');
    const none = await mountPage('field', { fieldId: FX_FIELD.customerImpact, backend: onlyInIdleScheme() });
    await waitFor(() => schemesRow(none) !== '', 'the Field schemes row', 15000);
    expect(schemesRow(none)).toBe('Service desk lab field scheme (used by no project)');
    expect(schemesRow(none)).not.toContain('none holds it');

    const unseen = await mountPage('field', {
      fieldId: FX_FIELD.customerImpact,
      backend: onlyInIdleScheme((s) => {
        s.stages.fieldSchemes.warnings.push(unseenProjectWarning({ id: '2', name: 'Service desk lab field scheme' }, '10099', 'LAB'));
      }),
    });
    await waitFor(() => schemesRow(unseen) !== '', 'the Field schemes row', 15000);
    expect(schemesRow(unseen)).toBe('Service desk lab field scheme (used by a project the app cannot see)');

    const maybe = await mountPage('field', {
      fieldId: FX_FIELD.customerImpact,
      backend: onlyInIdleScheme((s) => {
        s.fieldSchemes.push({ id: '3', name: 'Old lab field scheme', description: null, isDefault: false, projectIds: [], fieldIds: [], reportedFieldsCount: 0 });
        s.stages.fieldSchemes.warnings.push(unseenProjectWarning({ id: '2', name: 'Service desk lab field scheme' }, '10099', 'LAB'));
        s.stages.fieldSchemes.warnings.push(unseenProjectWarning({ id: '3', name: 'Old lab field scheme' }, '10099', 'LAB'));
      }),
    });
    await waitFor(() => schemesRow(maybe) !== '', 'the Field schemes row', 15000);
    expect(schemesRow(maybe)).toBe('Service desk lab field scheme (a project the app cannot see may use it)');
  }, 60000);

  it('the card lists an idle scheme after the schemes a listed project uses, and says "none holds it" only when no scheme holds the field', async () => {
    const alsoIdle = (b: FixtureBackend) => {
      b.snapshot.fieldSchemes.push({ id: '2', name: 'Service desk lab field scheme', description: null, isDefault: false, projectIds: [], fieldIds: [FX_FIELD.customerImpact], reportedFieldsCount: 31 });
    };
    const m = await mountPage('field', { fieldId: FX_FIELD.customerImpact, backend: alsoIdle });
    await waitFor(() => schemesRow(m) !== '', 'the Field schemes row', 15000);
    expect(schemesRow(m)).toContain('Service desk lab field scheme (used by no project)');
    expect(schemesRow(m).indexOf('Service desk lab field scheme')).toBeGreaterThan(0);

    const inNone = await mountPage('field', {
      fieldId: FX_FIELD.customerImpact,
      backend: (b: FixtureBackend) => {
        for (const s of b.snapshot.fieldSchemes) s.fieldIds = s.fieldIds.filter((f) => f !== FX_FIELD.customerImpact);
        b.snapshot.fieldSchemeItems = b.snapshot.fieldSchemeItems.filter((i) => i.fieldId !== FX_FIELD.customerImpact);
      },
    });
    await waitFor(() => schemesRow(inNone) !== '', 'the Field schemes row', 15000);
    expect(schemesRow(inNone)).toBe('none holds it');
  }, 60000);
});

describe('Field page: a field.impact answer packed to stay under Forge\'s 5 MB limit', () => {
  const tiles = (m: Mounted) =>
    Object.fromEntries([...m.el.querySelectorAll('.total')].map((t) => [t.querySelectorAll('span')[1]?.textContent ?? '', Number(t.querySelector('.total__n')?.textContent ?? 'NaN')]));
  const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8');

  /** 30 more projects on the APPS field scheme, so Severity's rows list 32 keys (a list worth sending once). */
  const withProjects = (snap: Snapshot): Snapshot => {
    const scheme = snap.fieldSchemes.find((x) => x.id === FX_SCHEME.apps);
    if (!scheme) throw new Error('no APPS scheme');
    for (let i = 0; i < 30; i++) {
      const id = String(30000 + i);
      snap.projects.push({ id, key: `APP${String(i).padStart(3, '0')}`, name: `App ${i}`, typeKey: 'software', simplified: false } as (typeof snap.projects)[number]);
      snap.projectWorkTypes.push({ projectId: id, workTypeIds: ['10012', '10013'] });
      scheme.projectIds.push(id);
    }
    return snap;
  };
  const bigReport = () => impactOf(withProjects(fixtureSnapshot()), FX_FIELD.severity, { kind: 'delete' });

  async function mountWithBudget(budget: (report: ReturnType<typeof impactOf>) => number) {
    const { packImpactReport } = await import('../../src/resolver-deps');
    return mountPage('field', {
      fieldId: FX_FIELD.severity,
      backend: (b) => {
        withProjects(b.snapshot);
      },
      answer: (method, payload) => {
        if (method !== 'field.impact') return undefined;
        const report = impactOf(withProjects(fixtureSnapshot()), FX_FIELD.severity, (payload as { change: ChangeSpec }).change);
        return { ok: true, value: packImpactReport(report, budget(report)) } as Answer<never>;
      },
    });
  }

  it('shared project key lists: every row shows its own keys, and no notice', async () => {
    const { packImpactReport } = await import('../../src/resolver-deps');
    const report = bigReport();
    const packed = packImpactReport(report, bytes(report) - 1);
    expect(packed.projectKeyLists?.length).toBeGreaterThan(0);
    expect(packed.trimmed).toBeUndefined();
    const m = await mountWithBudget((r) => bytes(r) - 1);
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    // the cells show the first keys and "and N more projects", every key in the title: the keys came back from the shared list
    const titles = [...m.el.querySelectorAll<HTMLElement>('.table--impact tbody [title]')].map((c) => c.title).filter((t) => t.includes('APP029'));
    expect(titles.length).toBeGreaterThan(0);
    expect(titles[0]?.split(', ')).toContain('APPS');
    expect(m.el.textContent).not.toContain('too large to send');
    expect(tiles(m)['Breaks']).toBe(report.totals.BREAKS);
  }, 30000);

  it('rows left out: the notice says how many by effect, and the counts still include them', async () => {
    const { packImpactReport, unpackImpactReport } = await import('../../src/resolver-deps');
    const { reportTiles } = await import('../../ui/src/format');
    const budgetOf = (r: ReturnType<typeof impactOf>) => bytes(packImpactReport(r, bytes(r) - 1)) - 1500;
    const report = bigReport();
    const cut = unpackImpactReport(packImpactReport(report, budgetOf(report)));
    const leftOut = cut.trimmed?.leftOut;
    expect(leftOut).toBeDefined();
    const m = await mountWithBudget(budgetOf);
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report', 15000);
    expect(m.el.textContent).toContain('This report is too large to send to the page at once (Forge allows 5 MB per answer)');
    const whole = reportTiles(report).counts;
    expect(tiles(m)).toMatchObject({ Breaks: whole.BREAKS, 'May change': whole.MAY_CHANGE, Cosmetic: whole.COSMETIC, Unaffected: whole.NONE });
    const rows = m.el.querySelectorAll('.table--impact tbody tr.impact-row, .table--impact tbody > tr').length;
    expect(rows).toBeGreaterThan(0);
  }, 30000);
});

describe('a field a used scheme holds only for work types its projects do not use, and that a scheme a project the app cannot see uses also holds', () => {
  /**
   * Customer impact out of the ITS scheme, held by the Quillbrook Apps scheme only for "General request" (which APPS does
   * not use), and by scheme 2, which only a project the app cannot see (LAB) uses, or (maybe) may use.
   */
  const workTypesAndUnseen = (maybe: boolean) => (b: FixtureBackend) => {
    const s = b.snapshot;
    const ci = FX_FIELD.customerImpact;
    for (const sc of s.fieldSchemes) if (sc.id === FX_SCHEME.its) sc.fieldIds = sc.fieldIds.filter((f) => f !== ci);
    s.fieldSchemeItems = s.fieldSchemeItems.filter((i) => i.fieldId !== ci);
    s.fieldSchemeItems.push({ schemeId: FX_SCHEME.apps, fieldId: ci, isRequired: false, workTypeIds: ['10016'], workTypeRequired: [{ workTypeId: '10016', isRequired: false }], canRemove: true, canChangeRequired: true });
    s.fieldSchemes.push({ id: '2', name: 'Service desk lab field scheme', description: null, isDefault: false, projectIds: [], fieldIds: [ci], reportedFieldsCount: 31 });
    s.stages.fieldSchemes.warnings.push(unseenProjectWarning({ id: '2', name: 'Service desk lab field scheme' }, '10099', 'LAB'));
    if (maybe) {
      // LAB warned under two schemes: which one it uses is not known
      s.fieldSchemes.push({ id: '3', name: 'Old lab field scheme', description: null, isDefault: false, projectIds: [], fieldIds: [], reportedFieldsCount: 0 });
      s.stages.fieldSchemes.warnings.push(unseenProjectWarning({ id: '3', name: 'Old lab field scheme' }, '10099', 'LAB'));
    }
  };
  const reachCell = (m: Mounted, name: string) => {
    const row = [...m.el.querySelectorAll('tbody tr')].find((tr) => (tr.querySelector('td')?.textContent ?? '').includes(name));
    return [...(row?.querySelectorAll('td') ?? [])].map((td) => td.textContent ?? '').find((t) => t.startsWith('No projects') || /project/.test(t)) ?? '';
  };

  it('the Field page lede counts both schemes and says "available in no project the app can see"; the Fields Reach cell does not blame work types', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.customerImpact, backend: workTypesAndUnseen(false) });
    await waitFor(() => /field scheme/.test(lede(m)), 'the field options', 15000);
    expect(lede(m)).toContain('held by 2 field schemes; available in no project the app can see');
    expect(lede(m)).not.toMatch(/available in no project(?! the app can see)/);

    const list = await mountPage('fields', { backend: workTypesAndUnseen(false) });
    await waitFor(() => reachCell(list, 'Customer impact') !== '' && !reachCell(list, 'Customer impact').includes('…'), 'the Fields list', 15000);
    expect(reachCell(list, 'Customer impact')).toBe('No projects the app can see (in a field scheme a project the app cannot see uses)');
  }, 60000);

  it('when that project only may use the scheme: the same lede, and the Reach cell says a project the app cannot see may use one of its field schemes', async () => {
    const m = await mountPage('field', { fieldId: FX_FIELD.customerImpact, backend: workTypesAndUnseen(true) });
    await waitFor(() => /field scheme/.test(lede(m)), 'the field options', 15000);
    expect(lede(m)).toContain('held by 2 field schemes; available in no project the app can see');

    const list = await mountPage('fields', { backend: workTypesAndUnseen(true) });
    await waitFor(() => reachCell(list, 'Customer impact') !== '' && !reachCell(list, 'Customer impact').includes('…'), 'the Fields list', 15000);
    expect(reachCell(list, 'Customer impact')).toBe('No projects the app can see (a project the app cannot see may use one of its field schemes)');
  }, 60000);

  it('a scheme that no project uses at all also counts in "held by N", and the field is then "available in no project"', async () => {
    const m = await mountPage('field', {
      fieldId: FX_FIELD.customerImpact,
      backend: (b: FixtureBackend) => {
        const s = b.snapshot;
        const ci = FX_FIELD.customerImpact;
        for (const sc of s.fieldSchemes) if (sc.id === FX_SCHEME.its) sc.fieldIds = sc.fieldIds.filter((f) => f !== ci);
        s.fieldSchemeItems = s.fieldSchemeItems.filter((i) => i.fieldId !== ci);
        s.fieldSchemeItems.push({ schemeId: FX_SCHEME.apps, fieldId: ci, isRequired: false, workTypeIds: ['10016'], workTypeRequired: [{ workTypeId: '10016', isRequired: false }], canRemove: true, canChangeRequired: true });
        s.fieldSchemes.push({ id: '2', name: 'Service desk lab field scheme', description: null, isDefault: false, projectIds: [], fieldIds: [ci], reportedFieldsCount: 31 });
      },
    });
    await waitFor(() => /field scheme/.test(lede(m)), 'the field options', 15000);
    expect(lede(m)).toContain('held by 2 field schemes; available in no project ·');
  }, 60000);
});

describe('the field list in pages: the Fields page joins every fields.list page', () => {
  it('with a page budget that fits two fields, the page asks for every page and lists every field', async () => {
    const all = fixtureSnapshot().fields.length;
    const m = await mountPage('fields', { fixture: { fieldsListBudget: 1500 } });
    await waitFor(() => m.el.querySelectorAll('tbody tr').length === all, 'every field', 15000);
    const listCalls = m.calls.filter((c) => c.method === 'fields.list');
    expect(listCalls.length).toBeGreaterThan(2);
    expect(listCalls[0]?.payload).toEqual({});
    expect(listCalls.slice(1).map((c) => (c.payload as { offset: number }).offset)).toEqual([...listCalls.slice(1).map((c) => (c.payload as { offset: number }).offset)].sort((a, b) => a - b));
    expect(m.el.textContent).toContain(`${all} fields`);
  }, 60000);

  it('a page that fails fails the list, with Try again', async () => {
    const m = await mountPage('fields', {
      fixture: { fieldsListBudget: 1500 },
      answer: (method, payload) => (method === 'fields.list' && (payload as { offset?: number }).offset !== undefined ? ({ ok: false, error: { code: 'STORAGE_BUSY', message: 'Busy.' } } as Answer<never>) : undefined),
    });
    await waitFor(() => (m.el.textContent ?? '').includes('Could not list the fields'), 'the error', 15000);
    expect(m.el.querySelectorAll('tbody tr').length).toBe(0);
  }, 60000);
});

describe('a field the latest snapshot does not hold, and pages that ask for the field list only when they need it', () => {
  const MISSING = 'customfield_19999';

  it('the Field page for a field not in the snapshot: one info notice, no change chip on, no Delete report, no red error or Try again', async () => {
    const m = await mountPage('field', { fieldId: MISSING, fieldName: 'Old field' });
    await waitFor(() => (m.el.textContent ?? '').includes(FIELD_NOT_IN_SNAPSHOT), 'the notice', 15000);
    await settle(200);
    expect(m.el.querySelector('.notice--info')?.textContent).toBe(FIELD_NOT_IN_SNAPSHOT);
    expect(chips(m.el).length).toBeGreaterThan(0);
    expect(chips(m.el).every((b) => b.disabled && b.getAttribute('aria-pressed') === 'false')).toBe(true);
    expect(m.el.textContent).not.toContain('Evaluating:');
    expect(m.el.textContent).not.toContain('FIELD_NOT_FOUND');
    expect(m.el.textContent).not.toContain('None of these changes applies');
    expect(m.el.querySelector('.notice--error')).toBeNull();
    expect([...m.el.querySelectorAll('button')].some((b) => b.textContent === 'Try again')).toBe(false);
    expect(m.calls.some((c) => c.method === 'field.impact')).toBe(false);
    expect(m.calls.some((c) => c.method === 'fields.list')).toBe(false);
    const card = [...m.el.querySelectorAll('.card')].map((c) => c.textContent ?? '').find((t) => t.startsWith('In the snapshot')) ?? '';
    expect(card).toContain('This field is not in the latest snapshot.');
    expect(m.el.querySelector('h1.page-title')?.textContent).toBe('Old field');
  }, 30000);

  it('a crawl that dropped the field between field.options and field.impact: the report\u2019s FIELD_NOT_FOUND is the same info notice, with no Try again', async () => {
    const m = await mountPage('field', {
      fieldId: FX_FIELD.severity,
      answer: (method) => (method === 'field.impact' ? ({ ok: false, error: { code: 'FIELD_NOT_FOUND', message: 'That field is not in the latest snapshot. It may have been deleted, or the snapshot may predate it.' } } as Answer<never>) : undefined),
    });
    await waitFor(() => (m.el.textContent ?? '').includes(FIELD_NOT_IN_SNAPSHOT), 'the notice', 15000);
    expect(m.el.querySelector('.notice--error')).toBeNull();
    expect([...m.el.querySelectorAll('button')].some((b) => b.textContent === 'Try again')).toBe(false);
  }, 30000);

  it('the Automation page asks for the field list only once a file is chosen', async () => {
    const m = await mountPage('automation');
    await waitFor(() => m.calls.some((c) => c.method === 'snapshot.coverage'), 'the import state');
    await settle(300);
    expect(m.calls.some((c) => c.method === 'fields.list')).toBe(false);
    expect(m.el.textContent).not.toContain('Loading field names');
    const input = m.el.querySelector<HTMLInputElement>('input[type=file]');
    if (!input) throw new Error('no file input');
    const exportText = readFileSync(fileURLToPath(new URL('../../scripts/out/automation-rule.json', import.meta.url)), 'utf8');
    Object.defineProperty(input, 'files', { value: [new win.File([exportText], 'automation-rule.json', { type: 'application/json' })], configurable: true });
    await act(() => {
      input.dispatchEvent(new win.Event('change', { bubbles: true }));
    });
    const importButton = () => [...m.el.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.textContent ?? '').startsWith('Import'));
    await waitFor(() => importButton()?.disabled === false, 'the field list', 15000);
    expect(importButton()?.textContent).toBe('Import 3 references');
    expect(m.calls.filter((c) => c.method === 'fields.list')).toHaveLength(1);
  }, 30000);

  it('the Overview names Jira\u2019s hourly limit on the app\u2019s calls', async () => {
    const m = await mountPage('overview');
    await waitFor(() => (m.el.textContent ?? '').includes('Start crawl'), 'the crawl card');
    expect(m.el.textContent).toContain(JIRA_QUOTA_NOTE);
  });

  it('a crawl that stopped because Jira\u2019s hourly limit is used up: the Overview shows the stage\u2019s time to start again and why each later stage was not read', async () => {
    const { JiraLongWaitError, jiraLongWaitOf } = await import('../../src/jira/fetch');
    const { longWaitStageError, longWaitSkipWarning } = await import('../../src/crawl/consumer');
    const at = new Date('2026-12-20T14:29:13.000Z');
    const headers: Record<string, string> = { 'ratelimit-reason': 'jira-quota-global-based', 'retry-after': '1847' };
    const wait = jiraLongWaitOf({ status: 429, headers: { get: (h: string) => headers[h.toLowerCase()] ?? null } }, at);
    if (!wait) throw new Error('no long wait');
    const e = new JiraLongWaitError('/rest/api/3/field/customfield_10114/context', '', wait, at);
    const m = await mountPage('overview', {
      backend: (b) => {
        b.start();
        const c = b.current;
        if (!c) throw new Error('no run');
        c.state = 'failed';
        c.finishedAt = at.toISOString();
        for (const s of STAGES) {
          const meta = c.stages[s];
          if (s === 'projects' || s === 'fields') Object.assign(meta, { status: 'done', startedAt: at.toISOString(), finishedAt: at.toISOString() });
          else if (s === 'contexts') Object.assign(meta, { status: 'failed', error: longWaitStageError(e), startedAt: at.toISOString(), finishedAt: at.toISOString() });
          else Object.assign(meta, { status: 'skipped', finishedAt: at.toISOString(), warnings: [longWaitSkipWarning(s, e)] });
        }
      },
    });
    await waitFor(() => (m.el.textContent ?? '').includes('Start a new crawl after 15:00 UTC'), 'the stopped stage', 15000);
    const rows = [...m.el.querySelectorAll('tbody tr')].map((r) => r.textContent ?? '');
    expect(rows.find((r) => r.startsWith('Screens'))).toContain('not read because Jira\u2019s hourly limit on this app\u2019s calls is used up');
    // a skipped stage here is not the field-model skip ("Not used on this site")
    expect(m.el.textContent).not.toContain('Not used on this site');
    expect(m.el.textContent).not.toContain('Jira answered 429 for');
  });
});
