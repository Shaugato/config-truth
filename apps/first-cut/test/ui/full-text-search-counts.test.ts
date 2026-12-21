// A filter, quick filter or sub-filter that searches with `text ~` (or `textFields ~`) also searches every free-text
// custom field (src/impact/full-text.ts), and the delete report of such a field lists it. The crawl records no reference
// for `text ~`, so the field list counted none of them: the Fields page row and the Field page's Dependents said less
// than the report under them. pageFieldSummaries counts them with the field's filters and boards, from the filters'
// and boards' JQL read once per snapshot.
//
// jsdom is a devDependency of this app, loaded with require (so typecheck does not need its types).
import { createRequire } from 'node:module';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Snapshot } from '../../src/model/types';
import { fieldSummaries } from '../../src/impact/engine';
import * as fullText from '../../src/impact/full-text';
import { fieldOptionsAnswerOf, fieldsListAnswerOf, pageFieldSummaries, pageImpactOf } from '../../src/resolver-deps';
import { countsSummary } from '../../ui/src/format';
import { FX_FIELD } from '../../ui/src/fixture-snapshot';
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

/** The fixture plus a saved `text ~` search, a board built on it, and a quick filter on another board that searches with textFields ~. */
function withFullTextSearches(s: Snapshot): void {
  const base = s.filters[0] as Snapshot['filters'][number];
  s.filters.push({ ...base, id: '10090', name: 'Outage search', jql: 'text ~ "outage" ORDER BY created DESC', sharedProjectIds: [] });
  const board = s.boards[0] as Snapshot['boards'][number];
  s.boards.push({ ...board, id: '90', name: 'Outage board', filterId: '10090', estimationFieldId: null, rankFieldId: null, quickFilters: [], subFilterJql: null });
  const other = s.boards.find((b) => b.id === '43') as Snapshot['boards'][number];
  other.quickFilters = [...other.quickFilters, { id: '7', name: 'Mentions login', jql: 'textFields ~ "login"' }];
}

function fixture(): Snapshot {
  const t = createFixtureTransport();
  withFullTextSearches(t.backend.snapshot);
  return t.backend.snapshot;
}

/** The objects of the delete report's full-text rows (one per filter, board, quick filter or sub-filter). */
function fullTextObjects(s: Snapshot, fieldId: string): string[] {
  const report = pageImpactOf(s, fieldId, { kind: 'delete' });
  return report.groups.flatMap((g) => g.items).filter((i) => i.rule === 'F-06' && i.consequence.includes('full-text search')).map((i) => `${i.objectKind}:${i.objectId}`);
}

describe('pageFieldSummaries: a free-text field counts the `text ~` searches its delete report lists', () => {
  it('Affected service: one more filter and two more boards, as many objects as the report\'s full-text rows', () => {
    const s = fixture();
    const before = fieldSummaries(s).find((f) => f.field.id === FX_FIELD.affectedService)!;
    const after = pageFieldSummaries(s).fields.find((f) => f.field.id === FX_FIELD.affectedService)!;
    const objects = fullTextObjects(s, FX_FIELD.affectedService);
    // the filter, the board built on it, and the quick filter on board 43 (counted once, as its board)
    expect(objects.sort()).toEqual(['board:90', 'filter:10090', 'quickFilter:43/7']);
    expect(after.counts.filters - before.counts.filters).toBe(1);
    expect(after.counts.boards - before.counts.boards).toBe(2);
    expect(after.dependents - before.dependents).toBe(objects.length);
    expect(countsSummary(after.counts, 'fieldSchemes')).toContain('1 filter');
  });

  it('a field that is not free text (Severity) counts nothing more', () => {
    const s = fixture();
    const before = fieldSummaries(s).find((f) => f.field.id === FX_FIELD.severity)!;
    expect(pageFieldSummaries(s).fields.find((f) => f.field.id === FX_FIELD.severity)).toEqual(before);
    expect(fullTextObjects(s, FX_FIELD.severity)).toEqual([]);
  });

  it('a search that already names the field by name is one filter, not two', () => {
    const s = fixture();
    const f = s.filters.find((x) => x.id === '10090')!;
    f.jql = 'text ~ "outage" AND "Affected service" ~ "accounts"';
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10090', subId: null, fieldId: FX_FIELD.affectedService, form: 'NAME', asWritten: '"Affected service"', place: 'where' });
    const base = fieldSummaries(s).find((x) => x.field.id === FX_FIELD.affectedService)!;
    const after = pageFieldSummaries(s).fields.find((x) => x.field.id === FX_FIELD.affectedService)!;
    expect(after.counts.filters).toBe(base.counts.filters);
    // board 90 is built on a filter that names the field: the engine counts it already
    expect(after.counts.boards - base.counts.boards).toBe(1);
  });

  it('the searches are found once per list, not once per free-text field', () => {
    const s = fixture();
    const base = s.fields.find((x) => x.id === FX_FIELD.affectedService)!;
    for (let i = 0; i < 50; i++) s.fields.push({ ...base, id: `customfield_${30000 + i}`, name: `Vendor ticket reference ${i + 1}`, clauseNames: [`cf[${30000 + i}]`] });
    const texts = s.filters.length + s.boards.reduce((n, b) => n + 1 + b.quickFilters.length, 0);
    let calls = 0;
    const real = fullText.fullTextClause;
    const spy = (jql: string | null | undefined) => {
      calls += 1;
      return real(jql);
    };
    // the list's own count: every filter, sub-filter and quick filter read once, whatever the number of free-text fields
    const list = pageFieldSummaries(s, undefined, spy);
    expect(list.fields.filter((f) => f.counts.filters > 0 && f.field.searcherKey === base.searcherKey).length).toBeGreaterThan(50);
    expect(calls).toBeLessThanOrEqual(texts);
  });

  it('fields.list and field.options send the same counts', () => {
    const s = fixture();
    const row = fieldsListAnswerOf(s, 0).fields.find((f) => f.field.id === FX_FIELD.affectedService);
    expect(row).toEqual(pageFieldSummaries(s).fields.find((f) => f.field.id === FX_FIELD.affectedService));
    expect(fieldOptionsAnswerOf(s, FX_FIELD.affectedService).summary).toEqual(row);
  });
});

describe('Fields page and Field page show the `text ~` searches', () => {
  it('the Fields page row and the Field page Dependents name the filter and the boards', async () => {
    const t = createFixtureTransport();
    withFullTextSearches(t.backend.snapshot);
    const expected = pageFieldSummaries(t.backend.snapshot).fields.find((f) => f.field.id === FX_FIELD.affectedService)!;
    const { FieldsPage } = await import('../../ui/src/pages/Fields');
    const el = win.document.createElement('div');
    win.document.body.appendChild(el);
    const root = client.createRoot(el);
    await act(() => root.render(React.createElement(FieldsPage, { transport: t, onOpenField: () => {} })));
    unmounts.push(async () => {
      await act(() => root.unmount());
      el.remove();
    });
    const row = () => [...el.querySelectorAll('tbody tr')].find((tr) => (tr.textContent ?? '').includes(FX_FIELD.affectedService));
    await waitFor(() => (row()?.querySelectorAll('td')[5]?.textContent ?? '') !== '' && !(row()?.textContent ?? '').includes('…'), 'the row');
    const cells = [...(row()?.querySelectorAll('td') ?? [])].map((td) => td.textContent ?? '');
    expect(cells[4]).toBe(String(expected.dependents));
    expect(cells[5]).toBe(countsSummary(expected.counts, 'fieldSchemes'));
    expect(cells[5]).toContain('1 filter');

    const { FieldPage } = await import('../../ui/src/pages/Field');
    const el2 = win.document.createElement('div');
    win.document.body.appendChild(el2);
    const root2 = client.createRoot(el2);
    await act(() => root2.render(React.createElement(FieldPage, { transport: t, fieldId: FX_FIELD.affectedService, baseUrl: 'https://example.atlassian.net', onBack: () => {} })));
    unmounts.push(async () => {
      await act(() => root2.unmount());
      el2.remove();
    });
    const dependents = () => {
      const dt = [...el2.querySelectorAll('dt')].find((d) => d.textContent === 'Dependents');
      return dt?.nextElementSibling?.textContent ?? '';
    };
    await waitFor(() => dependents() !== '', 'the Dependents row');
    expect(dependents()).toBe(`${expected.dependents} · ${countsSummary(expected.counts, 'fieldSchemes')}`);
  });
});
