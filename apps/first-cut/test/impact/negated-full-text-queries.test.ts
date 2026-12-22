// A where clause that holds a negated full-text clause anywhere (`NOT text ~ x`, `NOT textFields ~ x`, a NOT over a
// group holding one) returns no issue at all. Read-only probes on the test site, 22 Dec 2026 (search/jql and
// approximate-count): `project = APPS AND text ~ "\"Accounts\""` returned 2, but 0 with `AND NOT text ~ "zzqqx"` added
// (a term that matches nothing); `project = APPS AND Severity is not EMPTY` returned 12, but 0 with it;
// `(project = APPS AND NOT text ~ "zzqqx") OR project = PAPI` returned 0 where `project = PAPI` alone gave 2; textFields
// behaved the same; `NOT summary ~ "zzqqx"` beside the search kept the 2. So such a text gets no full-text row, and
// every other row for it (a filter, a quick filter, a board built on such a filter) says the change makes no difference.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { fullTextClause, fullTextMayBeIncluded, negatedFullText } from '../../src/impact/full-text';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { pageFieldSummaries } from '../../src/resolver-deps';
import { QBOARD, QF, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const breaks = (r: ImpactReport): number => all(r).filter((i) => i.effect === 'BREAKS').length;

function addFilter(s: Snapshot, id: string, name: string, jql: string): void {
  s.filters.push({ id, name, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
}

function severityByName(s: Snapshot, sourceId: string, sourceKind: 'filter' | 'board_quick_filter' | 'board_sub_filter' = 'filter', subId: string | null = null): void {
  s.jqlFieldRefs.push({ sourceKind, sourceId, subId, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
}

describe('negatedFullText and fullTextClause', () => {
  it('a negated full-text clause anywhere in the where clause: no search, and the clause is named', () => {
    for (const jql of [
      'project = APPS AND text ~ "accounts" AND NOT text ~ "test"',
      '(project = APPS AND NOT text ~ "zzqqx") OR project = PAPI',
      'project = APPS AND (text ~ "accounts" OR NOT text ~ "zzqqx")',
      'project = APPS AND Severity is not EMPTY AND !text ~ "test"',
    ]) {
      expect(fullTextClause(jql)).toBeNull();
      expect(negatedFullText(jql)).toBe('text');
    }
    expect(negatedFullText('project = APPS AND textFields ~ "a" AND NOT textFields ~ "b"')).toBe('textFields');
  });

  it('no negated full-text clause: the search stands, and nothing is negated', () => {
    expect(negatedFullText('project = APPS AND text ~ "accounts" AND NOT summary ~ "test"')).toBeNull();
    expect(fullTextClause('project = APPS AND text ~ "accounts" AND NOT summary ~ "test"')).toBe('text');
    expect(negatedFullText('NOT NOT text ~ card')).toBeNull();
    expect(negatedFullText('project = APPS ORDER BY text')).toBeNull();
  });
});

describe('delete of a free-text field x a filter that also holds a negated full-text clause', () => {
  it('no full-text row, not counted on the Fields page, and no "taken through a saved filter" line from it', () => {
    const s = fs();
    addFilter(s, '50001', 'Accounts not test', 'project = APPS AND text ~ "accounts" AND NOT text ~ "test"');
    const r = impactOf(s, QF.affectedService, { kind: 'delete' });
    expect(all(r).some((i) => i.objectId === '50001')).toBe(false);
    const base = pageFieldSummaries(fs()).fields.find((f) => f.field.id === QF.affectedService)!;
    const withIt = pageFieldSummaries(s).fields.find((f) => f.field.id === QF.affectedService)!;
    expect(withIt.counts.filters).toBe(base.counts.filters);
    addFilter(s, '50003', 'Takes another', 'filter = 50001');
    expect(fullTextMayBeIncluded({ filters: s.filters.filter((f) => f.id === '50001' || f.id === '50003'), boards: [] })).toBe(false);
  });
});

describe('every change x a filter, board or quick filter whose JQL holds a negated full-text clause', () => {
  it('delete Severity: the by-name filter row is NONE, not BREAKS, and the headline does not count it', () => {
    const base = impactOf(fs(), QF.severity, { kind: 'delete' });
    const s = fs();
    addFilter(s, '50002', 'Severe not test', 'project = APPS AND Severity is not EMPTY AND NOT text ~ "test"');
    severityByName(s, '50002');
    const r = impactOf(s, QF.severity, { kind: 'delete' });
    const row = all(r).find((i) => i.objectId === '50002')!;
    expect(row.effect).toBe('NONE');
    expect(row.summary).toBe('Not affected: its JQL holds NOT text ~, so it already returns no issues');
    expect(summaryFits(row.summary)).toBe(true);
    expect(row.consequence).toMatch(/^The where clause of the filter holds a negated full-text clause \(NOT text ~\), and Jira's search returns no issues for a query that holds one anywhere \(read-only probe, 22 Dec 2026\), so it returns no issues before or after this change; were that clause removed: the filter's JQL names a field in the trash/);
    expect(breaks(r)).toBe(breaks(base));
    expect(r.headline).toBe(base.headline);
  });

  it('a board built on such a filter, rename and removeFromFieldScheme: NONE too', () => {
    const s = fs();
    addFilter(s, '50002', 'Severe not test', 'project = APPS AND Severity is not EMPTY AND NOT text ~ "test"');
    severityByName(s, '50002');
    const board = s.boards.find((b) => b.id === QBOARD.incident)!;
    s.boards.push({ ...board, id: '50010', name: 'Severe not test board', filterId: '50002', quickFilters: [], subFilterJql: null });
    const del = all(impactOf(s, QF.severity, { kind: 'delete' }));
    const onBoard = del.find((i) => i.objectKind === 'board' && i.objectId === '50010')!;
    expect(onBoard.effect).toBe('NONE');
    expect(onBoard.summary).toBe("Not affected: the board's JQL holds NOT text ~, so it already shows no issues");
    expect(onBoard.consequence).toContain("The where clause of the board's filter holds a negated full-text clause (NOT text ~)");
    const rename = all(impactOf(s, QF.severity, { kind: 'rename', newName: 'Impact level' })).find((i) => i.objectId === '50002')!;
    expect(rename.effect).toBe('NONE');
    const removal = all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps })).filter((i) => i.objectId === '50002' || i.objectId === '50010');
    expect(removal.length).toBeGreaterThan(0);
    for (const i of removal) expect(i.effect).toBe('NONE');
  });

  it('a quick filter that holds one: its own row is NONE; the board and its other quick filters are not touched', () => {
    const s = fs();
    const board = s.boards.find((b) => b.id === QBOARD.incident)!;
    board.quickFilters = [...board.quickFilters, { id: '9001', name: 'Severe, not test', jql: 'Severity = "S1 Critical" AND NOT text ~ "test"' }];
    severityByName(s, QBOARD.incident, 'board_quick_filter', '9001');
    const del = all(impactOf(s, QF.severity, { kind: 'delete' }));
    const quick = del.find((i) => i.objectKind === 'quickFilter' && i.objectId === `${QBOARD.incident}/9001`)!;
    expect(quick.effect).toBe('NONE');
    expect(quick.summary).toBe('Not affected: its JQL holds NOT text ~, so it already matches no issues');
    const boardRow = del.find((i) => i.objectKind === 'board' && i.objectId === QBOARD.incident)!;
    expect(boardRow.effect).toBe('BREAKS');
  });

  it('a filter with a positive full-text search beside a negated by-name clause keeps its rows', () => {
    const s = fs();
    addFilter(s, '50004', 'Severe accounts', 'project = APPS AND Severity is not EMPTY AND NOT summary ~ "test" AND text ~ "accounts"');
    severityByName(s, '50004');
    const row = all(impactOf(s, QF.severity, { kind: 'delete' })).find((i) => i.objectId === '50004')!;
    expect(row.effect).toBe('BREAKS');
  });
});
