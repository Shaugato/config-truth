// The reach of a field with a global context on a field-configuration site that has team-managed projects. A
// team-managed project keeps its own fields and does not use the site's custom fields, so a global context reaches every
// company-managed project and only the team-managed projects a context of the field lists (src/impact/index.ts
// contextProjectIds). The delete data row, the context row, field.options and the narrowContext refusals count it that
// way; the Fields list and the Field page must too, never "All projects (global context)" while the delete headline
// counts fewer projects.
//
// jsdom is a devDependency of this app, loaded with require (so typecheck does not need its types).
import { createRequire } from 'node:module';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Snapshot } from '../../src/model/types';
import { fieldOptions } from '../../src/impact/engine';
import { fieldOptionsAnswerOf, fieldsListAnswerOf, fieldsListPage, pageFieldSummaries } from '../../src/resolver-deps';
import { companyManagedReachLabel, reachLabel } from '../../ui/src/format';
import { createFixtureTransport } from '../../ui/src/transport-fixture';
import type { FixtureBackend } from '../../ui/src/transport-fixture';
import { F, P, quillbrookSnapshot } from '../fixtures/snapshot';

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

/** A second team-managed project, so a context can list one team-managed project and leave the other out. */
const MARKETING = '10004';

/**
 * The test fixture's field-configuration snapshot: ITS, APPS and PAPI are company-managed, PDASH is team-managed.
 * Severity has a global context and one for ITS; Customer impact only a context for ITS and APPS.
 */
function site(edit?: (s: Snapshot) => void): Snapshot {
  const s = quillbrookSnapshot();
  edit?.(s);
  return s;
}

/** Severity's global context also lists PDASH (a context that lists a team-managed project applies there). */
function pdashListed(s: Snapshot): void {
  for (const c of s.contexts) if (c.fieldId === F.severity && !c.isGlobalContext) c.projectIds = [...c.projectIds, P.PDASH];
}

function addMarketing(s: Snapshot): void {
  s.projects.push({ id: MARKETING, key: 'MKT', name: 'Marketing launches', typeKey: 'business', simplified: true });
}

const reachOf = (s: Snapshot, fieldId: string) => pageFieldSummaries(s).fields.find((f) => f.field.id === fieldId)?.projectReach;

describe('pageFieldSummaries: a global context with a team-managed project on the site', () => {
  it('counts the company-managed projects, as field.options and the delete report do, and names the field', () => {
    const s = site();
    const list = pageFieldSummaries(s);
    expect(reachOf(s, F.severity)).toBe(3);
    expect(fieldOptions(s, F.severity).projects.map((p) => p.key).sort()).toEqual(['APPS', 'ITS', 'PAPI']);
    expect(list.globalContextTeamManaged).toEqual({ [F.severity]: 0, [F.storyPoints]: 0, [F.rank]: 0 });
    // a field with no global context keeps its count, and is not named
    expect(reachOf(s, F.customerImpact)).toBe(2);
    expect(fieldsListAnswerOf(s, 0).globalContextTeamManaged).toEqual(list.globalContextTeamManaged);
    expect(fieldOptionsAnswerOf(s, F.severity).globalContextTeamManaged).toBe(0);
    expect(fieldOptionsAnswerOf(s, F.severity).summary?.projectReach).toBe(3);
    expect(fieldOptionsAnswerOf(s, F.customerImpact).globalContextTeamManaged).toBeUndefined();
  });

  it('a team-managed project a context lists counts; when that is every project the reach is -1 again', () => {
    const every = site(pdashListed);
    expect(reachOf(every, F.severity)).toBe(-1);
    expect(pageFieldSummaries(every).globalContextTeamManaged[F.severity]).toBeUndefined();
    const some = site((s) => {
      pdashListed(s);
      addMarketing(s);
    });
    expect(reachOf(some, F.severity)).toBe(4);
    expect(pageFieldSummaries(some).globalContextTeamManaged[F.severity]).toBe(1);
    expect(fieldOptions(some, F.severity).projects).toHaveLength(4);
  });

  it('no team-managed project: -1 and "All projects (global context)" as before', () => {
    const s = site((x) => {
      for (const p of x.projects) p.simplified = false;
    });
    expect(reachOf(s, F.severity)).toBe(-1);
    expect(pageFieldSummaries(s).globalContextTeamManaged).toEqual({});
    expect(reachLabel(-1, 'fieldConfigurations')).toBe('All projects (global context)');
  });

  it('a field-model-unknown snapshot follows the same rule (the contexts decide there too)', () => {
    const s = site((x) => {
      x.stages.fieldSchemes = { ...x.stages.fieldSchemes, status: 'failed', warnings: [] };
    });
    expect(reachOf(s, F.severity)).toBe(3);
    expect(reachLabel(3, 'unknown')).toBe('3 projects by its contexts (field model not known)');
  });

  it('a field-schemes snapshot names no field (its reach comes from the field schemes)', () => {
    const t = createFixtureTransport();
    expect(pageFieldSummaries(t.backend.snapshot).globalContextTeamManaged).toEqual({});
  });

  it('the map is cut to each page of the field list', () => {
    const s = site();
    const list = pageFieldSummaries(s);
    const first = fieldsListPage(s.asOf, list.fields.slice(0, 1), { idleOnly: {}, alsoUsed: {}, globalContextTeamManaged: list.globalContextTeamManaged }, 0);
    const id = list.fields[0]!.field.id;
    expect(first.globalContextTeamManaged).toEqual(list.globalContextTeamManaged[id] === undefined ? {} : { [id]: list.globalContextTeamManaged[id] });
  });

  it('the words', () => {
    expect(companyManagedReachLabel(0, 3)).toBe('All company-managed projects (global context)');
    expect(companyManagedReachLabel(1, 4)).toBe('All company-managed projects (global context) and 1 team-managed project a context lists');
    expect(companyManagedReachLabel(2, 5)).toBe('All company-managed projects (global context) and 2 team-managed projects a context lists');
    // the Field lede's context count comes right after the company-managed clause, before the team-managed one
    expect(companyManagedReachLabel(1, 4, 2)).toBe('All company-managed projects (global context) through 2 contexts and 1 team-managed project a context lists');
  });

  it('the words when the snapshot records no company-managed project: never "All company-managed projects"', () => {
    expect(companyManagedReachLabel(0, 0)).toBe('No projects (a global context reaches only company-managed projects, and the snapshot records none)');
    expect(companyManagedReachLabel(0, 0, 2)).toBe('No projects (a global context reaches only company-managed projects, and the snapshot records none)');
    expect(companyManagedReachLabel(1, 1, 2)).toBe('1 team-managed project a context lists through 2 contexts (a global context reaches only company-managed projects, and the snapshot records none)');
    expect(companyManagedReachLabel(2, 2)).toBe('2 team-managed projects a context lists (a global context reaches only company-managed projects, and the snapshot records none)');
  });
});

/** Every project of the fixture team-managed: a global context reaches no project, only a context that lists one does. */
function allTeamManaged(s: Snapshot): void {
  for (const p of s.projects) p.simplified = true;
}

async function mount(page: 'fields' | 'field', snap: Snapshot, fieldId = F.severity): Promise<HTMLElement> {
  const t = createFixtureTransport();
  const b: FixtureBackend = t.backend;
  b.snapshot = snap;
  b.latest = { runId: snap.runId, asOf: snap.asOf };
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

const reachCell = (el: HTMLElement, name: string): string | null => {
  const row = [...el.querySelectorAll('tbody tr')].find((tr) => tr.querySelector('.row-link')?.textContent === name);
  return row?.querySelectorAll('td')[3]?.textContent ?? null;
};
const lede = (el: HTMLElement): string => el.querySelector('.page-lede')?.textContent ?? '';

describe('Fields page and Field page: a global context on a site with team-managed projects', () => {
  it('Fields page: "All company-managed projects (global context)", never "All projects"', async () => {
    const el = await mount('fields', site());
    await waitFor(() => reachCell(el, 'Severity') !== null && reachCell(el, 'Severity') !== '…', 'the Reach cell');
    expect(reachCell(el, 'Severity')).toBe('All company-managed projects (global context)');
    expect(reachCell(el, 'Rank')).toBe('All company-managed projects (global context)');
    expect(reachCell(el, 'Customer impact')).toBe('2 projects');
  });

  it('Fields page: a team-managed project a context lists is named in the count', async () => {
    const el = await mount('fields', site((s) => {
      pdashListed(s);
      addMarketing(s);
    }));
    await waitFor(() => reachCell(el, 'Severity') !== null && reachCell(el, 'Severity') !== '…', 'the Reach cell');
    expect(reachCell(el, 'Severity')).toBe('All company-managed projects (global context) and 1 team-managed project a context lists');
  });

  it('Field page: the lede says the same', async () => {
    const el = await mount('field', site());
    await waitFor(() => lede(el).includes('·') && !lede(el).includes('…'), 'the Field page lede');
    expect(lede(el)).toContain('· All company-managed projects (global context) ·');
    expect(lede(el)).not.toContain('All projects');
  });

  it('Field page: "through N contexts" comes before the team-managed clause', async () => {
    const el = await mount('field', site((s) => {
      pdashListed(s);
      addMarketing(s);
      for (const f of s.fields) if (f.id === F.severity) f.contextsCount = 2;
    }));
    await waitFor(() => lede(el).includes('·') && !lede(el).includes('…'), 'the Field page lede');
    expect(lede(el)).toContain('· All company-managed projects (global context) through 2 contexts and 1 team-managed project a context lists ·');
  });

  it('every project team-managed: the Fields row and the Field lede say no project, as the Restrict to projects reason does', async () => {
    const fields = await mount('fields', site(allTeamManaged));
    await waitFor(() => reachCell(fields, 'Severity') !== null && reachCell(fields, 'Severity') !== '…', 'the Reach cell');
    const none = 'No projects (a global context reaches only company-managed projects, and the snapshot records none)';
    // Rank has only a global context: no project. Severity's context for ITS lists that (now team-managed) project
    expect(reachCell(fields, 'Rank')).toBe(none);
    expect(reachCell(fields, 'Severity')).toBe('1 team-managed project a context lists (a global context reaches only company-managed projects, and the snapshot records none)');
    expect(fields.textContent).not.toContain('All company-managed projects');
    // Severity with only its global context, and its context count recorded: the lede names no project, and says no
    // "through N contexts" after it
    const field = await mount('field', site((s) => {
      allTeamManaged(s);
      s.contexts = s.contexts.filter((c) => c.fieldId !== F.severity || c.isGlobalContext);
      for (const f of s.fields) if (f.id === F.severity) f.contextsCount = 1;
    }));
    await waitFor(() => lede(field).includes('·') && !lede(field).includes('…'), 'the Field page lede');
    expect(lede(field)).toContain(`· ${none} ·`);
    expect(lede(field)).not.toContain('through 1 context');
    // a context that lists a team-managed project: that project is the reach, the context count after it
    const listed = await mount('field', site((s) => {
      allTeamManaged(s);
      for (const f of s.fields) if (f.id === F.severity) f.contextsCount = 2;
    }));
    await waitFor(() => lede(listed).includes('·') && !lede(listed).includes('…'), 'the Field page lede');
    expect(lede(listed)).toContain('· 1 team-managed project a context lists through 2 contexts (a global context reaches only company-managed projects, and the snapshot records none) ·');
  });

  it('Field page with no team-managed project: "All projects (global context)" as before', async () => {
    const el = await mount('field', site((s) => {
      for (const p of s.projects) p.simplified = false;
    }));
    await waitFor(() => lede(el).includes('·') && !lede(el).includes('…'), 'the Field page lede');
    expect(lede(el)).toContain('· All projects (global context) ·');
  });
});
