// A negated full-text clause (`NOT text ~ x`, `NOT textFields ~ x`, a NOT over a group holding one). Read-only probes on
// the test site, 22 Dec 2026 (search/jql and approximate-count; docs/jira-behaviour-evidence.md P6):
// - joined by an AND to the rest of the query, it emptied the whole query: `project = APPS AND NOT text ~ "zzqqx"` 0 of
//   APPS's 12, `(project = APPS AND NOT text ~ "zzqqx") OR project = PAPI` 0 where `project = PAPI` alone gave 2,
//   `project = APPS AND (NOT text ~ "zzqqx" OR Severity = "S1 Critical")` 0 where the Severity clause gave 2,
//   `NOT (text ~ "zzqqx" AND project = APPS) AND project = PAPI` 0, `NOT (project != APPS OR text ~ "zzqqx") OR
//   project = PAPI` 0;
// - as an operand of the top-level OR it only matched no issue itself: `NOT text ~ "zzqqx" OR project = PAPI` 2,
//   `Severity = "S1 Critical" OR NOT text ~ "zzqqx"` 3 (the S1 issues), `NOT (text ~ "zzqqx" AND project = APPS) OR
//   project = PAPI` 11 (every issue outside APPS), `NOT (text ~ "zzqqx" OR summary ~ "zzqqx") OR project = PAPI` 2;
// - a board's issue list with the extra JQL `NOT text ~ "zzqqx" OR project = APPS` held none of the 2 APPS issues it
//   shows with `project = APPS`: the board ANDs its own filter with it.
// No issue on that site holds a description, so the rows that rest on the emptying say so and claim no more than "may".
// A change that makes the JQL fail validation (rename or delete by name, delete by cf[N], the last field scheme) still
// does, whatever the search returns: a filter or quick filter row stays BREAKS (strict jql/parse gave "Field
// 'Nonexistent zq field' does not exist ..." for `project = APPS AND "Nonexistent zq field" = "x" AND NOT text ~
// "zzqqx"`, and no error without the unknown field).
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { fullTextClause, fullTextMayBeIncluded, negatedFullText } from '../../src/impact/full-text';
import { fullTextClausesIn } from '../../src/impact/full-text-clauses';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { pageFieldSummaries } from '../../src/resolver-deps';
import { QBOARD, QF, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const breaks = (r: ImpactReport): number => all(r).filter((i) => i.effect === 'BREAKS').length;
const SEEN = 'on a site where no issue held a description; not tested where issues hold one';

function addFilter(s: Snapshot, id: string, name: string, jql: string): void {
  s.filters.push({ id, name, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
}

function byName(s: Snapshot, sourceId: string, fieldId: string = QF.severity, asWritten = 'Severity', sourceKind: 'filter' | 'board_quick_filter' | 'board_sub_filter' = 'filter', subId: string | null = null): void {
  s.jqlFieldRefs.push({ sourceKind, sourceId, subId, fieldId, form: 'NAME', asWritten, place: 'where' });
}

describe('negatedFullText: which negated full-text clauses empty the query', () => {
  it('one an AND joins to the rest of the query (the probed shapes) is named; a positive search beside it still counts', () => {
    for (const jql of [
      'project = APPS AND text ~ "accounts" AND NOT text ~ "test"',
      '(project = APPS AND NOT text ~ "zzqqx") OR project = PAPI',
      'project = APPS AND (NOT text ~ "zzqqx" OR Severity = "S1 Critical")',
      'project = APPS AND (summary ~ "zzqqx" OR NOT text ~ "zzqqx")',
      'NOT (text ~ "zzqqx" AND project = APPS) AND project = PAPI',
      'NOT (project != APPS OR text ~ "zzqqx") OR project = PAPI',
      'NOT NOT (project = APPS AND NOT text ~ "zzqqx") OR project = PAPI',
      'project = APPS AND Severity is not EMPTY AND !text ~ "test"',
    ]) expect(negatedFullText(jql), jql).toBe('text');
    expect(negatedFullText('project = APPS AND textFields ~ "a" AND NOT textFields ~ "b"')).toBe('textFields');
    expect(fullTextClause('project = APPS AND text ~ "accounts" AND NOT text ~ "test"')).toBe('text');
  });

  it('an operand of the top-level OR (the probed shapes) empties nothing', () => {
    for (const jql of [
      'NOT text ~ "zzqqx" OR project = PAPI',
      'project = PAPI OR NOT text ~ "zzqqx"',
      '!text ~ "zzqqx" OR project = PAPI',
      '(NOT text ~ "zzqqx") OR project = PAPI',
      'NOT (text ~ "zzqqx") OR project = PAPI',
      'NOT textFields ~ "zzqqx" OR project = PAPI',
      'NOT text ~ "zzqqx" OR project = PAPI ORDER BY created DESC',
      'Severity = "S1 Critical" OR NOT text ~ "zzqqx"',
      'project in (APPS, ITS) AND Severity = "S1 Critical" OR NOT text ~ "zzqqx"',
      'NOT (text ~ "zzqqx" AND project = APPS) OR project = PAPI',
      'NOT (text ~ "zzqqx" OR summary ~ "zzqqx") OR project = PAPI',
      '(NOT text ~ "zzqqx" OR project = PAPI) OR project = APPS',
      '((NOT text ~ "zzqqx") OR project = PAPI)',
    ]) expect(negatedFullText(jql), jql).toBeNull();
    // a positive search in another operand still searches
    expect(fullTextClause('Severity = "S1 Critical" OR NOT text ~ "draft" OR text ~ "accounts"')).toBe('text');
  });

  it('texts that run AND-ed (a board\'s filter and sub-filter): an OR operand of one is joined by the other', () => {
    const [filter, sub] = fullTextClausesIn(['NOT text ~ "zzqqx" OR project = APPS', 'fixVersion is EMPTY']);
    expect(filter?.negated).toBe('text');
    expect(sub?.negated).toBeNull();
    expect(fullTextClausesIn(['NOT text ~ "zzqqx" OR project = APPS', null])[0]?.negated).toBeNull();
  });

  it('no negated full-text clause: nothing is named', () => {
    expect(negatedFullText('project = APPS AND text ~ "accounts" AND NOT summary ~ "test"')).toBeNull();
    expect(negatedFullText('NOT NOT text ~ card')).toBeNull();
    expect(negatedFullText('project = APPS ORDER BY text')).toBeNull();
  });
});

describe('a negated full-text clause as an operand of the top-level OR keeps the filter\'s own rows', () => {
  it('delete Severity x `Severity = "S1 Critical" OR NOT text ~ "draft"`: BREAKS, counted in the headline', () => {
    const base = impactOf(fs(), QF.severity, { kind: 'delete' });
    const s = fs();
    addFilter(s, '50101', 'S1 or not draft', 'Severity = "S1 Critical" OR NOT text ~ "draft"');
    byName(s, '50101');
    const r = impactOf(s, QF.severity, { kind: 'delete' });
    const row = all(r).find((i) => i.objectId === '50101')!;
    expect(row.effect).toBe('BREAKS');
    expect(row.rule).toBe('F-06');
    expect(row.summary).not.toMatch(/^Not affected/);
    expect(row.consequence).not.toContain('negated full-text');
    expect(breaks(r)).toBe(breaks(base) + 1);
  });

  it('rename, and the shape `NOT text ~ "draft" OR project = APPS AND Severity = "S1 Critical"`: BREAKS F-01', () => {
    const s = fs();
    addFilter(s, '50102', 'Not draft or APPS S1', 'NOT text ~ "draft" OR project = APPS AND Severity = "S1 Critical"');
    byName(s, '50102');
    const rename = all(impactOf(s, QF.severity, { kind: 'rename', newName: 'Impact level' })).find((i) => i.objectId === '50102')!;
    expect(rename.effect).toBe('BREAKS');
    expect(rename.rule).toBe('F-01');
    const del = all(impactOf(s, QF.severity, { kind: 'delete' })).find((i) => i.objectId === '50102')!;
    expect(del.effect).toBe('BREAKS');
  });
});

describe('an AND-joined negated full-text clause x a change that makes the JQL fail validation', () => {
  const setup = (): Snapshot => {
    const s = fs();
    addFilter(s, '50002', 'Severe not test', 'project = APPS AND Severity = "S1 Critical" AND NOT text ~ "test"');
    byName(s, '50002');
    return s;
  };

  it('delete Severity: the filter row stays BREAKS, says the validation error outside any condition, and is counted', () => {
    const base = impactOf(fs(), QF.severity, { kind: 'delete' });
    const r = impactOf(setup(), QF.severity, { kind: 'delete' });
    const row = all(r).find((i) => i.objectId === '50002')!;
    expect(row.effect).toBe('BREAKS');
    expect(row.summary).toBe('JQL stops validating, it may already return no issues (NOT text ~)');
    expect(summaryFits(row.summary)).toBe(true);
    expect(row.consequence).toMatch(/^The filter's JQL names a field in the trash: Jira's JQL validation reports "Field 'Severity' does not exist/);
    expect(row.consequence).toContain(SEEN);
    expect(row.consequence).toMatch(/so it may return no issues before this change already, but the validation error is new either way$/);
    expect(row.consequence).not.toContain('were that clause removed');
    expect(breaks(r)).toBe(breaks(base) + 1);
  });

  it('rename Severity: BREAKS F-01, never "Not affected"', () => {
    const row = all(impactOf(setup(), QF.severity, { kind: 'rename', newName: 'Impact level' })).find((i) => i.objectId === '50002')!;
    expect(row.effect).toBe('BREAKS');
    expect(row.rule).toBe('F-01');
    expect(row.summary).toBe('JQL stops validating, it may already return no issues (NOT text ~)');
    expect(row.consequence).toContain('validation');
  });

  it('removal from the last field scheme with a live project that holds the field: BREAKS F-29 kept', () => {
    const s = setup();
    s.fieldSchemes[3] = { ...s.fieldSchemes[3]!, fieldIds: s.fieldSchemes[3]!.fieldIds.filter((f) => f !== QF.severity) };
    const row = all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps })).find((i) => i.objectId === '50002')!;
    expect(row.effect).toBe('BREAKS');
    expect(row.rule).toBe('F-29');
    expect(row.summary).toBe('JQL stops validating, it may already return no issues (NOT text ~)');
  });

  it('a quick filter that holds one: BREAKS, "match no issues"', () => {
    const s = fs();
    const board = s.boards.find((b) => b.id === QBOARD.incident)!;
    board.quickFilters = [...board.quickFilters, { id: '9001', name: 'Severe, not test', jql: 'Severity = "S1 Critical" AND NOT text ~ "test"' }];
    byName(s, QBOARD.incident, QF.severity, 'Severity', 'board_quick_filter', '9001');
    const del = all(impactOf(s, QF.severity, { kind: 'delete' }));
    const quick = del.find((i) => i.objectKind === 'quickFilter' && i.objectId === `${QBOARD.incident}/9001`)!;
    expect(quick.effect).toBe('BREAKS');
    expect(quick.summary).toBe('JQL stops validating, it may already match no issues (NOT text ~)');
    const boardRow = del.find((i) => i.objectKind === 'board' && i.objectId === QBOARD.incident)!;
    expect(boardRow.effect).toBe('BREAKS');
  });
});

describe('an AND-joined negated full-text clause x a row about what the query returns', () => {
  it('a board built on such a filter: MAY_CHANGE, said as holding only if the board shows any issues', () => {
    const s = fs();
    addFilter(s, '50002', 'Severe not test', 'project = APPS AND Severity is not EMPTY AND NOT text ~ "test"');
    byName(s, '50002');
    const board = s.boards.find((b) => b.id === QBOARD.incident)!;
    s.boards.push({ ...board, id: '50010', name: 'Severe not test board', filterId: '50002', quickFilters: [], subFilterJql: null });
    const onBoard = all(impactOf(s, QF.severity, { kind: 'delete' })).find((i) => i.objectKind === 'board' && i.objectId === '50010')!;
    expect(onBoard.effect).toBe('MAY_CHANGE');
    // the validation error holds whatever the search returns: said first, outside the condition, and in the summary
    expect(onBoard.summary).toBe('Its JQL stops validating, the board may already show no issues (NOT text ~)');
    expect(summaryFits(onBoard.summary)).toBe(true);
    expect(onBoard.consequence).toMatch(/^The board's filter names a field in the trash: Jira's JQL validation reports "Field 'Severity' does not exist [^;]*; the where clause of the board's filter holds a negated full-text clause \(NOT text ~\) in a shape for which Jira's search returned no issues/);
    expect(onBoard.consequence).toContain(SEEN);
    expect(onBoard.consequence).toContain('so the board may show no issues before and after this change; if the board shows any issues: ');
  });

  it('a board whose filter has the clause only as an OR operand, but whose sub-filter is AND-ed to it: MAY_CHANGE too', () => {
    const s = fs();
    addFilter(s, '50003', 'S1 or not draft', 'Severity = "S1 Critical" OR NOT text ~ "draft"');
    byName(s, '50003');
    const board = s.boards.find((b) => b.id === QBOARD.incident)!;
    s.boards.push({ ...board, id: '50011', name: 'S1 board', filterId: '50003', quickFilters: [], subFilterJql: 'fixVersion is EMPTY' });
    const del = all(impactOf(s, QF.severity, { kind: 'delete' }));
    expect(del.find((i) => i.objectId === '50003')!.effect).toBe('BREAKS');
    const onBoard = del.find((i) => i.objectKind === 'board' && i.objectId === '50011')!;
    expect(onBoard.effect).toBe('MAY_CHANGE');
    expect(onBoard.consequence).toContain("; the where clause of the board's filter holds a negated full-text clause");
  });

  it('removeFromFieldScheme while another scheme holds the field: the NONE rows are left as they are', () => {
    const s = fs();
    addFilter(s, '50002', 'Severe not test', 'project = APPS AND Severity is not EMPTY AND NOT text ~ "test"');
    byName(s, '50002');
    const row = all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps })).find((i) => i.objectId === '50002')!;
    expect(row.effect).toBe('NONE');
    expect(row.consequence).not.toContain('negated full-text');
  });

  it('delete of a free-text field: the positive search beside it gets its row, hedged, and the Fields page counts it', () => {
    const s = fs();
    addFilter(s, '50001', 'Accounts not test', 'project = APPS AND text ~ "accounts" AND NOT text ~ "test"');
    const row = all(impactOf(s, QF.affectedService, { kind: 'delete' })).find((i) => i.objectId === '50001')!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.summary).toMatch(/^(If it returns any issues despite NOT text ~: |May change only if it returns any issues despite NOT text ~$)/);
    expect(row.consequence).toContain('if it returns any issues: its full-text search (text ~) also searches the values of "Affected service"');
    const base = pageFieldSummaries(fs()).fields.find((f) => f.field.id === QF.affectedService)!;
    const withIt = pageFieldSummaries(s).fields.find((f) => f.field.id === QF.affectedService)!;
    expect(withIt.counts.filters).toBe(base.counts.filters + 1);
    addFilter(s, '50003', 'Takes another', 'filter = 50001');
    expect(fullTextMayBeIncluded({ filters: s.filters.filter((f) => f.id === '50001' || f.id === '50003'), boards: [] })).toBe(true);
  });

  it('a filter with a positive full-text search beside a negated clause on another field keeps its rows', () => {
    const s = fs();
    addFilter(s, '50004', 'Severe accounts', 'project = APPS AND Severity is not EMPTY AND NOT summary ~ "test" AND text ~ "accounts"');
    byName(s, '50004');
    const row = all(impactOf(s, QF.severity, { kind: 'delete' })).find((i) => i.objectId === '50004')!;
    expect(row.effect).toBe('BREAKS');
    expect(row.consequence).not.toContain('negated full-text');
  });
});
