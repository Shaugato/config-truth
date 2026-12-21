// removeFromFieldScheme x JQL while another field scheme with a live project still holds the field: the NONE row's
// sentence follows how the JQL uses the field. A value clause still matches the values stored there; an EMPTY clause
// (or a clause OR-ed with others) matches the same issues as before (a value clause and `cf[N] is EMPTY` counted the
// same issues after a field left a project's scheme, docs/jira-behaviour-evidence.md E2); a text that names the field
// only in ORDER BY returns the same issues, and whether search still sorts by the hidden values was not tested.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QP, QS, quillbrookFieldSchemesSnapshot } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const filterRow = (r: ImpactReport, id: string): ImpactItem => all(r).find((i) => i.objectKind === 'filter' && i.objectId === id)!;
const boardRow = (r: ImpactReport, id: string): ImpactItem => all(r).find((i) => i.objectKind === 'board' && i.objectId === id && i.area === 'boards')!;

/** The fixture plus one filter naming Severity (by name), its references as the crawl records them. */
function withFilter(id: string, jql: string, places: ('where' | 'orderBy')[]): Snapshot {
  const s = quillbrookFieldSchemesSnapshot();
  s.filters = [...s.filters, { id, name: `Filter ${id}`, jql, sharing: 'project', sharedProjectIds: [QP.ITS], favouritedCount: 0, subscriptionCount: 0 }];
  for (const place of places) s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place });
  return s;
}

const removeIts = { kind: 'removeFromFieldScheme', schemeId: QS.its } as const;

describe('removeFromFieldScheme while another live scheme holds the field: NONE rows follow how the JQL uses it', () => {
  it('an EMPTY clause: the same issues as before, never "still matches any values stored"', () => {
    const f = filterRow(impactOf(withFilter('20101', 'project = ITS AND Severity is EMPTY ORDER BY created DESC', ['where']), QF.severity, removeIts), '20101');
    expect(f).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    expect(f.consequence).toBe("The JQL stays valid, and its clauses on the field match the same issues in ITS as before, although the field is hidden there (after a field left a project's field scheme, a value clause and an is EMPTY clause on it counted the same issues as before)");
    expect(f.consequence).not.toContain('still matches any values stored');
    expect(f.summary).toBe('Not affected: the JQL stays valid and matches the same issues');
  });

  it('a clause OR-ed with others: the same issues as before', () => {
    const f = filterRow(impactOf(withFilter('20102', 'project = ITS AND (Severity = "S1 Critical" OR priority = Highest)', ['where']), QF.severity, removeIts), '20102');
    expect(f.effect).toBe('NONE');
    expect(f.consequence).toContain('its clauses on the field match the same issues in ITS as before');
  });

  it('only in ORDER BY: the same issues come back, and the sort by hidden values was not tested', () => {
    const f = filterRow(impactOf(withFilter('20103', 'project = ITS ORDER BY Severity ASC', ['orderBy']), QF.severity, removeIts), '20103');
    expect(f).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    expect(f.consequence).toBe('The JQL stays valid and its where clause does not name the field, so the same issues come back; whether search still sorts them by the values hidden in ITS was not tested');
    expect(f.summary).toBe('Not affected: the same issues come back (sorting in ITS not tested)');
    expect(summaryFits(f.summary)).toBe(true);
  });

  it('a value clause keeps "still matches any values stored"', () => {
    const r = impactOf(quillbrookFieldSchemesSnapshot(), QF.severity, removeIts);
    const f = filterRow(r, QFILTER.openS1);
    expect(f.consequence).toBe('The JQL stays valid and still matches any values stored in ITS, although the field is hidden there');
    expect(f.summary).toBe('Not affected: the JQL stays valid and still matches any stored values');
  });

  it('board form: a board whose sub-filter OR-s an EMPTY clause gets the same-issues wording', () => {
    // the PAPI board (40) on "Filter for PAPI board"; its sub-filter names Target release date in an EMPTY clause
    const s = quillbrookFieldSchemesSnapshot();
    s.boards = s.boards.map((b) => (b.id === QBOARD.papi ? { ...b, subFilterJql: '"Target release date" is EMPTY OR fixVersion is EMPTY' } : b));
    s.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: QBOARD.papi, subId: null, fieldId: QF.targetRelease, form: 'NAME', asWritten: '"Target release date"', place: 'where' });
    // Default Field Scheme (PAPI, PDASH) loses Target release date while APPS and ITS still hold it
    const r = impactOf(s, QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    const b = all(r).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.papi)!;
    expect(b.effect).toBe('NONE');
    expect(b.consequence).toMatch(/^The board shows what its JQL returns: the JQL stays valid, and its clauses on the field match the same issues in PAPI as before/);
    expect(b.summary).toBe("Not affected: the board's JQL stays valid and matches the same issues");
  });

  it('board form: a board on a sort-only filter shows the same issues, sorting not tested', () => {
    const s = withFilter('20104', 'project = ITS ORDER BY Severity ASC', ['orderBy']);
    s.boards = [...s.boards, { id: '91', name: 'ITS by severity', type: 'kanban', filterId: '20104', projectKey: 'ITS', projectId: QP.ITS, projectIds: [QP.ITS], estimationFieldId: null, rankFieldId: null, quickFilters: [], subFilterJql: null }];
    const b = boardRow(impactOf(s, QF.severity, removeIts), '91');
    expect(b.effect).toBe('NONE');
    expect(b.consequence).toBe('The board shows what its JQL returns: the JQL stays valid and its where clause does not name the field, so the same issues come back; whether search still sorts them by the values hidden in ITS was not tested');
    expect(b.summary).toBe('Not affected: the board shows the same issues (sorting in ITS not tested)');
  });
});
