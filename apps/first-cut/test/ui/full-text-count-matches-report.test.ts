// The Fields page row and the Field page's Dependents count, for a free-text custom field, the filters and boards whose
// `text ~` (or `textFields ~`) search its delete report lists (src/impact/full-text.ts fullTextDeleteItems): no more and
// no fewer. A count larger than the report put fields high in the Dependents sort above a report that lists none of
// those searches; a smaller one said less than the report under it. These tests compare the count with the report
// itself on a site with every kind of full-text search: limited to projects where the field is not available, open,
// excluding projects, naming the field too, taking another filter's query, negated, on boards, sub-filters and quick
// filters, and a free-text field in no field scheme.
import { describe, expect, it } from 'vitest';
import { fieldSummaries } from '../../src/impact/engine';
import { isFreeTextField } from '../../src/impact/full-text';
import type { Snapshot } from '../../src/model/types';
import { fieldOptionsAnswerOf, fieldsListAnswerOf, pageFieldSummaries, pageImpactOf } from '../../src/resolver-deps';
import { FX_FIELD, FX_PROJECT, fixtureSnapshot } from '../../ui/src/fixture-snapshot';

type Filter = Snapshot['filters'][number];
type Board = Snapshot['boards'][number];

function addFilter(s: Snapshot, id: string, name: string, jql: string): void {
  const base = s.filters[0] as Filter;
  s.filters.push({ ...base, id, name, jql, sharedProjectIds: [] });
}

function addBoard(s: Snapshot, b: Partial<Board> & Pick<Board, 'id' | 'name' | 'filterId'>): void {
  const base = s.boards[0] as Board;
  s.boards.push({ ...base, estimationFieldId: null, rankFieldId: null, quickFilters: [], subFilterJql: null, ...b });
}

/**
 * The fixture plus `text ~` searches of every kind, some limited to projects where the fixture's free-text fields
 * (Affected service, Root cause: available in APPS and ITS only) are not available, and a free-text field in no field
 * scheme ("Legacy notes").
 */
function variedSite(): Snapshot {
  const s = fixtureSnapshot();
  const { APPS, PAPI, PDASH } = FX_PROJECT;
  addFilter(s, '10091', 'API outage search', 'project = PAPI AND text ~ "outage"');
  addFilter(s, '10092', 'Outage search', 'text ~ "outage" ORDER BY created DESC');
  addFilter(s, '10093', 'Apps and API outages', 'project in (PAPI, APPS) AND text ~ "outage"');
  addFilter(s, '10094', 'Outages outside the incident projects', 'project != APPS AND project != ITS AND textFields ~ "outage"');
  addFilter(s, '10095', 'Outages with a root cause', 'text ~ "outage" AND "Root cause" is not EMPTY');
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10095', subId: null, fieldId: FX_FIELD.rootCause, form: 'NAME', asWritten: '"Root cause"', place: 'where' });
  addFilter(s, '10096', 'Open S1 outages', 'filter = 10052 AND text ~ "outage"');
  addFilter(s, '10097', 'Dashboards backlog', 'project = PDASH ORDER BY created DESC');
  addFilter(s, '10098', 'Incidents without outage', 'project = APPS AND NOT text ~ "outage"');
  // boards: on a PAPI-only `text ~` filter, on an open one, a PDASH board whose sub-filter searches with text ~, and
  // quick filters with textFields ~ on the PAPI board (filter: project = PAPI) and on the APPS board
  addBoard(s, { id: '91', name: 'API outage board', filterId: '10091', projectId: PAPI, projectKey: 'PAPI', projectIds: [PAPI] });
  addBoard(s, { id: '92', name: 'Outage board', filterId: '10092', projectId: APPS, projectKey: 'APPS', projectIds: s.projects.map((p) => p.id) });
  addBoard(s, { id: '93', name: 'Dashboards board', filterId: '10097', projectId: PDASH, projectKey: 'PDASH', projectIds: [PDASH], subFilterJql: 'text ~ "chart"' });
  const papiBoard = s.boards.find((b) => b.id === '40') as Board;
  papiBoard.quickFilters = [...papiBoard.quickFilters, { id: '70', name: 'Mentions timeout', jql: 'textFields ~ "timeout"' }];
  const appsBoard = s.boards.find((b) => b.id === '39') as Board;
  appsBoard.quickFilters = [...appsBoard.quickFilters, { id: '71', name: 'Mentions login', jql: 'textFields ~ "login"' }];
  // a free-text field no field scheme holds: no issue can hold a value in it, so no search matches through it
  const rc = s.fields.find((f) => f.id === FX_FIELD.rootCause) as Snapshot['fields'][number];
  s.fields.push({ ...rc, id: 'customfield_10200', name: 'Legacy notes', clauseNames: ['cf[10200]', 'Legacy notes'] });
  return s;
}

/** The filters and boards of a delete report's full-text rows (a quick filter is its board). */
function reportObjects(s: Snapshot, fieldId: string): { filters: Set<string>; boards: Set<string> } {
  const report = pageImpactOf(s, fieldId, { kind: 'delete' });
  // fullTextDeleteItems' rows: rule F-06 and a consequence about the full-text search
  const rows = report.groups.flatMap((g) => g.items).filter((i) => i.rule === 'F-06' && i.consequence.includes('full-text search'));
  const filters = new Set<string>();
  const boards = new Set<string>();
  for (const r of rows) {
    if (r.objectKind === 'filter') filters.add(r.objectId);
    else if (r.objectKind === 'board') boards.add(r.objectId);
    else if (r.objectKind === 'quickFilter') boards.add(r.objectId.split('/')[0] as string);
    else throw new Error(`unexpected full-text row on ${r.objectKind}`);
  }
  return { filters, boards };
}

/** The filters and boards the engine counts for a field from its recorded references and board fields. */
function referenced(s: Snapshot, fieldId: string): { filters: Set<string>; boards: Set<string> } {
  const filters = new Set(s.jqlFieldRefs.filter((r) => r.fieldId === fieldId && r.sourceKind === 'filter').map((r) => r.sourceId));
  const boards = new Set(s.jqlFieldRefs.filter((r) => r.fieldId === fieldId && r.sourceKind !== 'filter').map((r) => r.sourceId));
  for (const b of s.boards) {
    if (b.estimationFieldId === fieldId || b.rankFieldId === fieldId || (b.filterId !== null && filters.has(b.filterId))) boards.add(b.id);
  }
  return { filters, boards };
}

const union = (a: Set<string>, b: Set<string>): number => new Set([...a, ...b]).size;

describe('a free-text field counts exactly the `text ~` searches its delete report lists', () => {
  const s = variedSite();
  const freeText = s.fields.filter(isFreeTextField).map((f) => f.id);

  it('the site has free-text fields to check, including one in no field scheme', () => {
    expect(freeText).toEqual(expect.arrayContaining([FX_FIELD.affectedService, FX_FIELD.rootCause, 'customfield_10200']));
  });

  it('the report lists full-text rows for these fields, so the comparison below is not empty', () => {
    for (const id of freeText) {
      const rows = reportObjects(s, id);
      expect(rows.filters.size + rows.boards.size, id).toBeGreaterThan(0);
    }
  });

  for (const fieldId of [FX_FIELD.affectedService, FX_FIELD.rootCause, 'customfield_10200']) {
    it(`${fieldId}: fields.list and field.options count the report's filters and boards, no more`, () => {
      const base = fieldSummaries(s).find((f) => f.field.id === fieldId)!;
      const refs = referenced(s, fieldId);
      // the engine's own count is the referenced objects
      expect(base.counts.filters).toBe(refs.filters.size);
      expect(base.counts.boards).toBe(refs.boards.size);
      const rows = reportObjects(s, fieldId);
      const filters = union(refs.filters, rows.filters);
      const boards = union(refs.boards, rows.boards);
      const listed = fieldsListAnswerOf(s, 0).fields.find((f) => f.field.id === fieldId)!;
      expect(listed.counts.filters).toBe(filters);
      expect(listed.counts.boards).toBe(boards);
      expect(listed.dependents).toBe(base.dependents - base.counts.filters - base.counts.boards + filters + boards);
      expect(fieldOptionsAnswerOf(s, fieldId).summary).toEqual(listed);
    });
  }

  it('a search limited to a project where the field is not available: counted exactly when the report lists it', () => {
    const t = fixtureSnapshot();
    const before = pageFieldSummaries(t).fields.find((f) => f.field.id === FX_FIELD.affectedService)!;
    addFilter(t, '10091', 'API outage search', 'project = PAPI AND text ~ "outage"');
    const after = pageFieldSummaries(t).fields.find((f) => f.field.id === FX_FIELD.affectedService)!;
    const listed = reportObjects(t, FX_FIELD.affectedService).filters.has('10091') ? 1 : 0;
    expect(after.counts.filters - before.counts.filters).toBe(listed);
    expect(after.dependents - before.dependents).toBe(listed);
  });

  it('a free-text field in no field scheme: counted exactly when the report lists it', () => {
    const t = fixtureSnapshot();
    addFilter(t, '10092', 'Outage search', 'text ~ "outage" ORDER BY created DESC');
    const rc = t.fields.find((f) => f.id === FX_FIELD.rootCause) as Snapshot['fields'][number];
    t.fields.push({ ...rc, id: 'customfield_10200', name: 'Legacy notes', clauseNames: ['cf[10200]', 'Legacy notes'] });
    const row = fieldsListAnswerOf(t, 0).fields.find((f) => f.field.id === 'customfield_10200')!;
    const listed = reportObjects(t, 'customfield_10200').filters.has('10092') ? 1 : 0;
    expect(row.counts.filters).toBe(listed);
    expect(row.dependents).toBe(listed);
  });

  it('a negated full-text search (NOT text ~) is in neither the report nor the count', () => {
    const t = fixtureSnapshot();
    const before = pageFieldSummaries(t).fields.find((f) => f.field.id === FX_FIELD.affectedService)!;
    addFilter(t, '10098', 'Incidents without outage', 'project = APPS AND NOT text ~ "outage"');
    expect(reportObjects(t, FX_FIELD.affectedService).filters.has('10098')).toBe(false);
    expect(pageFieldSummaries(t).fields.find((f) => f.field.id === FX_FIELD.affectedService)!.counts).toEqual(before.counts);
  });
});
