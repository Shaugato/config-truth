// A JQL text whose query a negated full-text clause may empty (`... AND NOT text ~ "draft"`, docs/jira-behaviour-evidence.md
// P6) x a row whose own sentence quotes Jira's validation error. The validation error is new whatever the search
// returns: a board row whose BREAKS is that error (rename's F-01 on the board's filter or sub-filter) stays BREAKS, as a
// filter row does; only a board row whose BREAKS is an empty board (delete by name) becomes MAY_CHANGE. A MAY_CHANGE
// row that opens on the validation error says it before the "if it returns any issues" condition.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const RENAME = { kind: 'rename', newName: 'Incident severity' } as const;

function addFilter(s: Snapshot, id: string, jql: string, place: 'where' | 'orderBy' = 'where'): void {
  s.filters.push({ id, name: `Filter ${id}`, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place });
}

function addBoard(s: Snapshot, id: string, filterId: string): void {
  const board = s.boards.find((b) => b.id === QBOARD.incident)!;
  s.boards.push({ ...board, id, name: `Board ${id}`, filterId, quickFilters: [], subFilterJql: null });
}

function withBoard(jql: string, place: 'where' | 'orderBy' = 'where'): Snapshot {
  const s = fs();
  addFilter(s, '50101', jql, place);
  addBoard(s, '81', '50101');
  return s;
}

const find = (r: ImpactReport, kind: string, id: string): ImpactItem => all(r).find((i) => i.objectKind === kind && i.objectId === id)!;

describe('rename x a board on a filter with an AND-ed negated full-text clause', () => {
  it('the board row stays BREAKS on its filter\'s validation error, as the filter row does', () => {
    const r = impactOf(withBoard('project in (APPS, ITS) AND Severity = "S1 Critical" AND NOT text ~ "draft"'), QF.severity, RENAME);
    const filter = find(r, 'filter', '50101');
    expect(filter.effect).toBe('BREAKS');
    const board = find(r, 'board', '81');
    expect(board.effect).toBe('BREAKS');
    expect(board.rule).toBe('F-01');
    expect(board.summary).toBe('Its JQL stops validating, the board may already show no issues (NOT text ~)');
    expect(summaryFits(board.summary)).toBe(true);
    expect(board.consequence).toMatch(/^The board's filter still says the old name, and Jira's JQL validation reports "Field 'Severity' does not exist/);
    expect(board.consequence).toMatch(/; the where clause of the board's filter holds a negated full-text clause \(NOT text ~\) in a shape for which Jira's search returned no issues in read-only probes \([^)]*\), so the board may show no issues before this change already, but the validation error is new either way$/);
    expect(board.consequence).not.toContain('if the board shows any issues');
  });

  it('the board counts in the headline\'s breaks, as it does without the negated clause', () => {
    const negated = impactOf(withBoard('project in (APPS, ITS) AND Severity = "S1 Critical" AND NOT text ~ "draft"'), QF.severity, RENAME);
    const plain = impactOf(withBoard('project in (APPS, ITS) AND Severity = "S1 Critical"'), QF.severity, RENAME);
    expect(find(plain, 'board', '81').effect).toBe('BREAKS');
    const breaks = (r: ImpactReport): number => all(r).filter((i) => i.effect === 'BREAKS').length;
    expect(breaks(negated)).toBe(breaks(plain));
  });

  it('control: delete by name, an empty board, still becomes MAY_CHANGE, its validation error said first', () => {
    const r = impactOf(withBoard('project in (APPS, ITS) AND Severity = "S1 Critical" AND NOT text ~ "draft"'), QF.severity, { kind: 'delete' });
    expect(find(r, 'filter', '50101').effect).toBe('BREAKS');
    const board = find(r, 'board', '81');
    expect(board.effect).toBe('MAY_CHANGE');
    expect(board.consequence).toMatch(/^The board's filter names a field in the trash: Jira's JQL validation reports [^;]*; the where clause of the board's filter holds a negated full-text clause/);
    expect(board.consequence).toContain('so the board may show no issues before and after this change; if the board shows any issues: search by that name returns no issues, so the board shows none');
    expect(board.summary).toBe('Its JQL stops validating, the board may already show no issues (NOT text ~)');
  });
});

describe('a MAY_CHANGE row that quotes a validation error says it before the condition', () => {
  it('rename with the old name only in ORDER BY: "likely reports" first, then the condition, summary "may stop validating"', () => {
    const r = impactOf(withBoard('project = APPS AND NOT text ~ "draft" ORDER BY Severity ASC', 'orderBy'), QF.severity, RENAME);
    const filter = find(r, 'filter', '50101');
    expect(filter.effect).toBe('MAY_CHANGE');
    expect(filter.consequence).toMatch(/^The JQL still sorts by the old name, and Jira's JQL validation likely reports "Not able to sort using field 'Severity'\." \([^)]*\); the where clause of the filter holds a negated full-text clause \(NOT text ~\)/);
    expect(filter.consequence).toContain('so it may return no issues before and after this change; if it returns any issues: the where clause does not name the field, so the same issues come back');
    expect(filter.summary).toBe('JQL may stop validating, it may already return no issues (NOT text ~)');
    const board = find(r, 'board', '81');
    expect(board.effect).toBe('MAY_CHANGE');
    expect(board.consequence).toMatch(/^The board's filter still sorts by the old name, and Jira's JQL validation likely reports "Not able to sort using field 'Severity'\." \([^)]*\); the where clause of the board's filter holds/);
    expect(board.summary).toBe('Its JQL may stop validating, the board may already show no issues (NOT text ~)');
  });

  it('a row whose opening quotes no validation error keeps the whole sentence inside the condition', () => {
    // the full-text delete row of a free-text field (full-text.ts) opens on the search, not on a validation error
    const s = fs();
    s.filters.push({ id: '50102', name: 'Root cause search', jql: 'project = APPS AND text ~ "disk" AND NOT text ~ "draft"', sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
    const row = find(impactOf(s, QF.rootCause, { kind: 'delete' }), 'filter', '50102');
    expect(row).toBeDefined();
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toMatch(/^The where clause of the filter holds a negated full-text clause/);
    expect(row.summary).toMatch(/^(If it returns any issues despite NOT text ~: |May change only if it returns any issues despite NOT text ~$)/);
  });
});
