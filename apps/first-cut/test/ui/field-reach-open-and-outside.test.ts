// Where a field is available on a field-schemes site, as the Fields page and the Field page say it, in two cases the
// field schemes alone do not settle:
// - a custom field that no field scheme a project uses holds, and whose availability outside the field schemes the crawl
//   left open: Jira lists it as available in a company-managed project without the crawl recording which ('listed'), or
//   the crawl could not tell whether Jira does ('unsettled': the availability reads hit their cap, or one was refused,
//   which a site with more than 100 company-managed projects and one orphan field always gets). The engine counts every
//   company-managed project for such a field (each may have it); the pages must not call that "All projects (field
//   schemes)", nor say "available in no project";
// - a product field Jira lists in a project although that project's field scheme does not hold it (Incident manager in a
//   service project): the pages must not credit the field schemes with that project.
//
// jsdom is a devDependency of this app, loaded with require (so typecheck does not need its types).
import { createRequire } from 'node:module';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Snapshot } from '../../src/model/types';
import { fieldOptionsAnswerOf, fieldsListAnswerOf, pageFieldSummaries } from '../../src/resolver-deps';
import { outsideReachLabel, reachLabel, unplacedFieldNote, unplacedReachLabel } from '../../ui/src/format';
import { FX_PROJECT, FX_SCHEME, FX_FIELD } from '../../ui/src/fixture-snapshot';
import { createFixtureTransport } from '../../ui/src/transport-fixture';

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

async function waitFor(pred: () => boolean, what: string, ms = 8000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(() => sleep(20));
  }
}

const DESIGN = 'customfield_10040';
const INCIDENT_MANAGER = 'customfield_10044';

/** The three forms of the fieldSchemes stage's line about Design, a custom field in no field scheme. */
const DESIGN_LINES = {
  // every company-managed project was asked: available in none
  nowhere: 'fieldSchemes: 1 custom field is in no field scheme and is available in no company-managed project: Design (customfield_10040)',
  // the reads hit their cap, or one was refused: not settled
  unsettled: 'fieldSchemes: 1 custom field is in no field scheme: Design (customfield_10040)',
  // Jira lists it in some company-managed project (which one is not recorded)
  listed: 'fieldSchemes: 1 custom field is in no field scheme that a project uses, yet Jira lists it as available in a company-managed project (Jira makes some product fields available outside field schemes): Design (customfield_10040)',
} as const;

/** The fixture with Design (in no field scheme) and the fieldSchemes line `form`. */
function withDesign(s: Snapshot, form: keyof typeof DESIGN_LINES): void {
  const base = s.fields.find((f) => f.id === FX_FIELD.storyPoints) as Snapshot['fields'][number];
  s.fields.push({ ...base, id: DESIGN, name: 'Design', isLocked: true, lastUsedType: 'NOT_TRACKED', lastUsedAt: null, screensCount: 0, clauseNames: ['cf[10040]', 'Design'] });
  s.stages.fieldSchemes.warnings.push(DESIGN_LINES[form]);
}

/**
 * The fixture with Incident manager held by the Default field scheme (PAPI, PDASH) and the Apps field scheme (APPS), and
 * listed by Jira in ITS although ITS's field scheme does not hold it (the crawl's own line).
 */
function withIncidentManager(s: Snapshot): void {
  const base = s.fields.find((f) => f.id === FX_FIELD.storyPoints) as Snapshot['fields'][number];
  s.fields.push({ ...base, id: INCIDENT_MANAGER, name: 'Incident manager', isLocked: true, clauseNames: ['cf[10044]', 'Incident manager'] });
  for (const scheme of s.fieldSchemes) if (scheme.id === FX_SCHEME.default || scheme.id === FX_SCHEME.apps) scheme.fieldIds.push(INCIDENT_MANAGER);
  s.stages.fieldSchemes.warnings.push(
    'fieldSchemes: Jira lists 1 custom field as available in a project whose field scheme does not hold it (Jira makes some product fields available outside field schemes): Incident manager (customfield_10044) in ITS',
  );
}

async function mount(page: 'fields' | 'field', change: (s: Snapshot) => void, fieldId = DESIGN): Promise<HTMLElement> {
  const t = createFixtureTransport();
  change(t.backend.snapshot);
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const root = client.createRoot(el);
  let node: ReturnType<ReactMod['createElement']>;
  if (page === 'fields') {
    const { FieldsPage } = await import('../../ui/src/pages/Fields');
    node = React.createElement(FieldsPage, { transport: t, onOpenField: () => {} });
  } else {
    const { FieldPage } = await import('../../ui/src/pages/Field');
    node = React.createElement(FieldPage, { transport: t, fieldId, baseUrl: 'https://example.atlassian.net', onBack: () => {} });
  }
  await act(() => root.render(node));
  unmounts.push(async () => {
    await act(() => root.unmount());
    el.remove();
  });
  return el;
}

const reachCell = (el: HTMLElement, fieldId: string): string => {
  const row = [...el.querySelectorAll('tbody tr')].find((tr) => (tr.textContent ?? '').includes(fieldId));
  return row?.querySelectorAll('td')[3]?.textContent ?? '';
};
const lede = (el: HTMLElement): string => el.querySelector('.page-lede')?.textContent ?? '';
/** The Field schemes row of the "In the snapshot" card. */
const schemesRow = (el: HTMLElement): string => {
  const dt = [...el.querySelectorAll('dt')].find((d) => d.textContent === 'Field schemes');
  return dt?.nextElementSibling?.textContent ?? '';
};

describe('pageFieldSummaries: the reach of a field in no field scheme whose availability is open', () => {
  function snap(form: keyof typeof DESIGN_LINES): Snapshot {
    const t = createFixtureTransport();
    withDesign(t.backend.snapshot, form);
    return t.backend.snapshot;
  }

  it('unsettled and listed: the reach counts no project where it only may be available, and the state is named', () => {
    for (const form of ['unsettled', 'listed'] as const) {
      const s = snap(form);
      const list = pageFieldSummaries(s);
      expect(list.fields.find((f) => f.field.id === DESIGN)?.projectReach, form).toBe(0);
      expect(list.unplaced, form).toEqual({ [DESIGN]: form });
      const answer = fieldsListAnswerOf(s, 0);
      expect(answer.unplacedAvailability, form).toEqual({ [DESIGN]: form });
      const opts = fieldOptionsAnswerOf(s, DESIGN);
      expect(opts.availabilityUnplaced, form).toBe(form);
      expect(opts.summary?.projectReach, form).toBe(0);
    }
  });

  it('settled (available in no company-managed project): nothing is open, the reach is 0 as before', () => {
    const s = snap('nowhere');
    expect(pageFieldSummaries(s).unplaced).toEqual({});
    expect(fieldOptionsAnswerOf(s, DESIGN).availabilityUnplaced).toBeUndefined();
    expect(pageFieldSummaries(s).fields.find((f) => f.field.id === DESIGN)?.projectReach).toBe(0);
  });
});

describe('Fields page and Field page: a field in no field scheme whose availability is open', () => {
  for (const form of ['unsettled', 'listed'] as const) {
    it(`${form}: the Reach cell, the lede and the Field schemes row say it is not known, never "All projects (field schemes)" or "available in no project"`, async () => {
      const list = await mount('fields', (s) => withDesign(s, form));
      await waitFor(() => reachCell(list, DESIGN) !== '' && reachCell(list, DESIGN) !== '…', 'the Reach cell');
      expect(reachCell(list, DESIGN)).toBe(unplacedReachLabel(form));
      expect(reachCell(list, DESIGN)).not.toContain('All projects');

      const page = await mount('field', (s) => withDesign(s, form));
      await waitFor(() => schemesRow(page) !== '' && lede(page).includes('·'), 'the Field page');
      expect(lede(page)).toContain(`in no field scheme a project uses; ${unplacedFieldNote(form)}`);
      expect(lede(page)).not.toContain('available in no project');
      expect(schemesRow(page)).toBe(`none holds it; ${unplacedFieldNote(form)}`);
    });
  }

  it('the words of each state', () => {
    expect(unplacedReachLabel('listed')).toBe('Not known: in no field scheme, but Jira lists it as available in a company-managed project (which one was not recorded)');
    expect(unplacedReachLabel('unsettled')).toBe('Not known: in no field scheme, and the crawl could not tell whether Jira makes it available outside field schemes');
  });

  it('settled: "No projects (in no field scheme)" and "in no field scheme, so available in no project", as before', async () => {
    const list = await mount('fields', (s) => withDesign(s, 'nowhere'));
    await waitFor(() => reachCell(list, DESIGN) !== '' && reachCell(list, DESIGN) !== '…', 'the Reach cell');
    expect(reachCell(list, DESIGN)).toBe(reachLabel(0, 'fieldSchemes'));
    const page = await mount('field', (s) => withDesign(s, 'nowhere'));
    await waitFor(() => schemesRow(page) !== '' && lede(page).includes('·'), 'the Field page');
    expect(lede(page)).toContain('in no field scheme, so available in no project');
    expect(schemesRow(page)).toBe('none holds it');
  });
});

describe('a product field Jira lists in a project outside that project\'s field scheme', () => {
  it('field.options sends the outside projects apart; the list splits the reach', () => {
    const t = createFixtureTransport();
    withIncidentManager(t.backend.snapshot);
    const s = t.backend.snapshot;
    const opts = fieldOptionsAnswerOf(s, INCIDENT_MANAGER);
    expect(opts.projects.map((p) => p.key)).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    expect(opts.outsideSchemeProjectKeys).toEqual(['ITS']);
    expect(opts.fieldSchemes.find((x) => x.id === FX_SCHEME.its)?.holdsField).toBe(false);
    const list = pageFieldSummaries(s);
    expect(list.outsideReach).toEqual({ [INCIDENT_MANAGER]: { schemes: 3, outside: 1, other: 0 } });
    expect(list.fields.find((f) => f.field.id === INCIDENT_MANAGER)?.projectReach).toBe(-1);
    expect(fieldOptionsAnswerOf(s, FX_FIELD.severity).outsideSchemeProjectKeys).toEqual([]);
    expect(FX_PROJECT.ITS).toBe('10039');
  });

  it('Fields page: the Reach cell names the project outside its field scheme, not "All projects (field schemes)"', async () => {
    const list = await mount('fields', withIncidentManager);
    await waitFor(() => reachCell(list, INCIDENT_MANAGER) !== '' && reachCell(list, INCIDENT_MANAGER) !== '…', 'the Reach cell');
    expect(reachCell(list, INCIDENT_MANAGER)).toBe('All projects: 3 through field schemes, 1 outside its field scheme');
    expect(reachCell(list, INCIDENT_MANAGER)).toBe(outsideReachLabel(-1, { schemes: 3, outside: 1, other: 0 }));
  });

  it('Field page: the lede credits the two field schemes with APPS, PAPI and PDASH only, and names ITS apart; so does the Field schemes row', async () => {
    const page = await mount('field', withIncidentManager, INCIDENT_MANAGER);
    await waitFor(() => schemesRow(page) !== '' && lede(page).includes('·'), 'the Field page');
    expect(lede(page)).toContain(
      'available in APPS, PAPI, PDASH through 2 field schemes, and in ITS outside its field scheme (Jira makes some product fields available outside field schemes)',
    );
    expect(lede(page)).not.toContain('all projects through');
    expect(schemesRow(page)).toContain('Jira lists it in ITS although its field scheme does not hold it');
  });
});
