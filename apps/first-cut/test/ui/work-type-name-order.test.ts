// Jira lists a field's work types in a field scheme in no fixed order (Story Points is held for [Epic, Story] in one
// scheme and [Story, Epic] in another), and an admin ticks work types in any order. The report sorts work-type names
// (workTypeWords in src/impact/dependents.ts), so the page must say them in the same order: the snapshot card's Field
// schemes row, the scheme picker, the sentence under it, the direction chips, the work-type boxes and the Evaluating
// line. The change sent is the same whatever order the boxes were ticked in.
//
// jsdom is a devDependency of this app, loaded with require (so typecheck does not need its types).
import { createRequire } from 'node:module';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { MethodName } from '../../src/api';
import { changeLabel, schemeChangeSentence, schemeHoldDetail, schemeOptionLabel, schemeState, sortWorkTypeIds } from '../../ui/src/format';
import type { SchemeOption } from '../../ui/src/format';
import { FX_FIELD, FX_SCHEME } from '../../ui/src/fixture-snapshot';
import type { Transport } from '../../ui/src/transport';
import { createFixtureTransport } from '../../ui/src/transport-fixture';
import type { FixtureBackend } from '../../ui/src/transport-fixture';

const NAMES = new Map([
  ['10000', 'Epic'],
  ['10012', 'Task'],
  ['10014', 'Story'],
  ['10015', 'Bug'],
  ['10049', 'Submit a request or incident'],
]);

const scheme = (over: Partial<SchemeOption>): SchemeOption => ({
  id: '36', name: 'Quillbrook Apps field scheme', isDefault: false, projectKeys: ['APPS'], holdsField: true, isRequired: null,
  workTypeIds: [], canRemove: true, canChangeRequired: true, ...over,
} as SchemeOption);

describe('the page helpers say work types sorted by name, as the report does', () => {
  it('sortWorkTypeIds: by name (letter case ignored), then ids with no name by number', () => {
    expect(sortWorkTypeIds(['10014', '10000'], NAMES)).toEqual(['10000', '10014']);
    expect(sortWorkTypeIds(['10012', '10015', '10014'], NAMES)).toEqual(['10015', '10014', '10012']);
    expect(sortWorkTypeIds(['99999', '10014', '10500'], NAMES)).toEqual(['10014', '10500', '99999']);
    const cased = new Map([['1', 'bug'], ['2', 'Alert'], ['3', 'Change']]);
    expect(sortWorkTypeIds(['3', '1', '2'], cased)).toEqual(['2', '1', '3']);
  });

  it('the Field schemes row, the picker option and the state line read the same for [Epic, Story] and [Story, Epic]', () => {
    for (const workTypeIds of [['10000', '10014'], ['10014', '10000']]) {
      const s = scheme({ workTypeIds });
      expect(schemeHoldDetail(s, NAMES)).toBe('optional for Epic, Story only');
      expect(schemeState(s, NAMES)).toBe('holds it for Epic, Story only, optional');
      expect(schemeOptionLabel(s, 'removeFromFieldScheme', NAMES)).toBe('Quillbrook Apps field scheme · APPS · holds it for Epic, Story only, optional');
      // a mixed requirement: each list sorted too
      const flags = [{ workTypeId: '10014', isRequired: true }, { workTypeId: '10000', isRequired: true }];
      const mixed = scheme({ workTypeIds: ['10015', ...workTypeIds], isRequired: false });
      expect(schemeHoldDetail(mixed, NAMES, flags)).toBe('for Bug, Epic, Story only: required for Epic, Story, optional for Bug');
    }
    // per-work-type exceptions on a scheme that holds the field for every work type
    const wide = scheme({ isRequired: false });
    expect(schemeHoldDetail(wide, NAMES, [{ workTypeId: '10012', isRequired: true }, { workTypeId: '10015', isRequired: true }])).toBe('optional, required for Bug, Task');
  });

  it('the Evaluating line and the sentence under the picker name ticked work types sorted, whatever order they came in', () => {
    const names = { schemes: new Map([['36', 'Quillbrook Apps field scheme']]), workTypes: NAMES };
    for (const workTypeIds of [['10012', '10015'], ['10015', '10012']]) {
      expect(changeLabel({ kind: 'removeFromFieldScheme', schemeId: '36', workTypeIds }, names)).toBe('Remove from field scheme \u201cQuillbrook Apps field scheme\u201d for \u201cBug\u201d and \u201cTask\u201d');
      expect(changeLabel({ kind: 'setRequiredInFieldScheme', schemeId: '36', required: true, workTypeIds }, names)).toBe('Make required in field scheme \u201cQuillbrook Apps field scheme\u201d for \u201cBug\u201d and \u201cTask\u201d');
      expect(schemeChangeSentence('removeFromFieldScheme', false, workTypeIds, NAMES)).toBe('The change takes it out of the scheme for \u201cBug\u201d and \u201cTask\u201d.');
    }
  });
});

// ---------- the Field page in jsdom over the fixture transport ----------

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
interface Mounted { el: HTMLElement; calls: { method: MethodName; payload: unknown }[]; unmount: () => Promise<void> }
const mounted: Mounted[] = [];
afterEach(async () => {
  for (const m of mounted.splice(0)) await m.unmount();
});

async function act(fn: () => unknown | Promise<unknown>): Promise<void> {
  await React.act(async () => {
    await fn();
  });
}

async function mountField(fieldId: string, backend?: (b: FixtureBackend) => void): Promise<Mounted> {
  const calls: Mounted['calls'] = [];
  const t = createFixtureTransport();
  backend?.(t.backend);
  const transport: Transport = {
    ...t,
    async invoke(method, payload) {
      calls.push({ method, payload });
      return t.invoke(method, payload);
    },
    async open() {
      /* no tabs in a test */
    },
  };
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const root = client.createRoot(el);
  const { FieldPage } = await import('../../ui/src/pages/Field');
  await act(() => root.render(React.createElement(FieldPage, { transport, fieldId, baseUrl: 'https://example.atlassian.net', onBack: () => {} })));
  const m: Mounted = { el, calls, unmount: async () => { await act(() => root.unmount()); el.remove(); } };
  mounted.push(m);
  return m;
}

async function waitFor(pred: () => boolean, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(() => sleep(20));
  }
}
const headline = (m: Mounted) => m.el.querySelector('.headline')?.textContent ?? '';
const evaluating = (m: Mounted) => [...m.el.querySelectorAll('p')].map((p) => p.textContent ?? '').find((t) => t.startsWith('Evaluating:')) ?? '';
const lastImpact = (m: Mounted) => [...m.calls].reverse().find((c) => c.method === 'field.impact')?.payload as { change: Record<string, unknown> } | undefined;
const chip = (m: Mounted, label: string) => {
  const c = [...m.el.querySelectorAll<HTMLButtonElement>('.radio-row button')].find((b) => b.textContent === label);
  if (!c) throw new Error(`no chip ${label}`);
  return c;
};
const boxLabels = (m: Mounted) => [...m.el.querySelectorAll('.check-row label')].map((l) => l.textContent ?? '');
const box = (m: Mounted, name: string) => {
  const input = [...m.el.querySelectorAll<HTMLLabelElement>('.check-row label')].find((l) => l.textContent === name)?.querySelector('input');
  if (!input) throw new Error(`no work type box ${name}: ${boxLabels(m).join(', ')}`);
  return input;
};
async function selectScheme(m: Mounted, id: string) {
  const sel = m.el.querySelector<HTMLSelectElement>('.scheme-picker select');
  if (!sel) throw new Error('no scheme selector');
  await act(() => {
    Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value')?.set?.call(sel, id);
    sel.dispatchEvent(new win.Event('change', { bubbles: true }));
  });
}

/** Story Points held for [Story, Epic] (Jira's order on one scheme of the test site) in the Apps scheme, [Epic, Story] in the default one. */
const storyPointsReversedInApps = (b: FixtureBackend) => {
  for (const it of b.snapshot.fieldSchemeItems) {
    if (it.fieldId === FX_FIELD.storyPoints && it.schemeId === FX_SCHEME.apps) {
      it.workTypeIds = ['10014', '10000'];
      it.workTypeRequired = [{ workTypeId: '10014', isRequired: false }, { workTypeId: '10000', isRequired: false }];
    }
  }
};

describe('the Field page says work types in the report\u2019s order', () => {
  it('Severity out of the Apps scheme, ticking Task then Bug: Evaluating line, sentence and the change all say Bug, Task like the headline', async () => {
    const m = await mountField(FX_FIELD.severity);
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    await act(() => chip(m, 'Remove from field scheme').click());
    await selectScheme(m, FX_SCHEME.apps);
    await waitFor(() => boxLabels(m).length > 0 && headline(m).startsWith('Removing'), 'the Apps scheme removal report');
    // the boxes in name order, not the project's work-type order (Task, Sub-task, Story, Bug, Epic)
    expect(boxLabels(m)).toEqual([...boxLabels(m)].sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' })));
    await act(() => box(m, 'Task').click());
    await act(() => box(m, 'Bug').click());
    await waitFor(() => evaluating(m).endsWith('for \u201cBug\u201d and \u201cTask\u201d'), 'the two-work-type Evaluating line');
    expect(m.el.querySelector('.scheme-picker')?.textContent).toContain('The change takes it out of the scheme for \u201cBug\u201d and \u201cTask\u201d.');
    await waitFor(() => Array.isArray(lastImpact(m)?.change['workTypeIds']) && headline(m).includes('"Bug" and "Task"'), 'the two-work-type report');
    // the ids in the order the page says them, so the change does not depend on the click order
    expect(lastImpact(m)?.change).toEqual({ kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.apps, workTypeIds: ['10015', '10012'] });
  });

  it('Story Points held for [Story, Epic] in one scheme and [Epic, Story] in another: the card, the picker and the boxes say Epic, Story in both', async () => {
    const m = await mountField(FX_FIELD.storyPoints, storyPointsReversedInApps);
    await waitFor(() => (m.el.querySelectorAll('.card')[1]?.textContent ?? '').includes('Quillbrook Apps field scheme'), 'the snapshot card');
    const card = m.el.querySelectorAll('.card')[1]?.textContent ?? '';
    expect(card).toContain('Default Field Scheme (PAPI, PDASH): optional for Epic, Story only');
    expect(card).toContain('Quillbrook Apps field scheme (APPS): optional for Epic, Story only');
    expect(card).not.toContain('Story, Epic');
    await waitFor(() => headline(m).startsWith('Deleting'), 'the Delete report');
    await act(() => chip(m, 'Remove from field scheme').click());
    await selectScheme(m, FX_SCHEME.apps);
    await waitFor(() => headline(m).startsWith('Removing') && boxLabels(m).length > 0, 'the removal report');
    const picker = m.el.querySelector('.scheme-picker')?.textContent ?? '';
    expect(picker).not.toContain('Story, Epic');
    expect([...m.el.querySelectorAll('.scheme-picker option')].map((o) => o.textContent ?? '').filter((t) => t.includes('holds it')).every((t) => t.includes('holds it for Epic, Story only'))).toBe(true);
    expect(boxLabels(m)).toEqual(['Epic', 'Story']);
  });
});
