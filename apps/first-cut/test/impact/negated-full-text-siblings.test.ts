// Which other operands make a negated full-text clause (`NOT text ~ x`) empty the whole query. Read-only probes on the
// test site, 22 Dec 2026 (approximate-count and search/jql; docs/jira-behaviour-evidence.md P6), where `project = PAPI`
// alone returns 2 issues and `zzqqx` is a word no issue holds:
// - only ANDs between the clause and the root: none, whatever the other operands are. `Severity is not EMPTY AND NOT
//   text ~ "zzqqx"` 0 (19 without the NOT text clause), `cf[10114] is not EMPTY AND NOT text ~ "zzqqx"` 0, `project !=
//   PDASH AND Severity != "S1 Critical" AND NOT text ~ "zzqqx"` 0 (16 without it), `NOT text ~ "zzqqx" AND NOT summary ~
//   "zzqqx"` 0, `NOT text ~ "zzqqx"` alone 0;
// - an AND that is an operand of an OR: `(NOT text ~ "zzqqx" AND <x>) OR project = PAPI` returned 0 for <x> = `priority
//   != Highest`, `NOT priority = Highest`, `project != APPS`, `NOT project = APPS`, `project not in (APPS)`, `Severity is
//   not EMPTY`, `Severity is EMPTY`, `assignee is not EMPTY`, `status was not Done`, `priority = Highest`, `NOT
//   description ~ "zzqqx"`, `NOT environment ~`, `NOT comment ~`, `NOT "Root cause" ~`, `NOT "Affected service" ~`, and
//   for `NOT summary ~ "zzqqx" AND priority != Highest`; it returned PAPI's 2 only for <x> a single Summary text clause:
//   `NOT summary ~ "zzqqx"`, `summary !~ "zzqqx"`, `summary ~ "a"`, `summary ~ "incident"`, `NOT summary ~ "incident"`.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { fullTextClausesIn, negatedFullText } from '../../src/impact/full-text-clauses';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const breaks = (r: ImpactReport): number => all(r).filter((i) => i.effect === 'BREAKS').length;
const NOTE = 'so it may return no issues before this change already, but the validation error is new either way';

function addFilter(s: Snapshot, id: string, name: string, jql: string, named = true): void {
  s.filters.push({ id, name, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
  if (named) s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
}

function addBoard(s: Snapshot, id: string, filterId: string, quickFilters: { id: string; name: string; jql: string }[] = []): void {
  const board = s.boards.find((b) => b.id === QBOARD.incident)!;
  s.boards.push({ ...board, id, name: `Board ${id}`, filterId, quickFilters, subFilterJql: null });
}

describe('negatedFullText: the other operands that join a negated full-text clause', () => {
  it('only ANDs between it and the root: named, whatever the other operands are (the probed shapes)', () => {
    for (const jql of [
      'Severity is not EMPTY AND NOT text ~ "zzqqx"',
      'cf[10114] is not EMPTY AND NOT text ~ "zzqqx"',
      'project != PDASH AND Severity != "S1 Critical" AND NOT text ~ "zzqqx"',
      'NOT text ~ "zzqqx" AND NOT summary ~ "zzqqx"',
      'summary ~ "incident" AND NOT text ~ "zzqqx"',
      'NOT text ~ "zzqqx"',
      'NOT text ~ "zzqqx" ORDER BY Severity ASC',
    ]) expect(negatedFullText(jql), jql).toBe('text');
  });

  it('an AND inside an OR, joined to anything but a single Summary text clause: named (the probed shapes)', () => {
    for (const x of [
      'priority != Highest', 'NOT priority = Highest', 'project != APPS', 'NOT project = APPS', 'project not in (APPS)',
      'Severity is not EMPTY', 'Severity is EMPTY', 'assignee is not EMPTY', 'status was not Done', 'priority = Highest',
      'NOT description ~ "zzqqx"', 'NOT environment ~ "zzqqx"', 'NOT comment ~ "zzqqx"', 'NOT "Root cause" ~ "zzqqx"',
      'NOT "Affected service" ~ "zzqqx"', 'NOT summary ~ "zzqqx" AND priority != Highest', 'NOT Severity is EMPTY',
    ]) {
      const jql = `(NOT text ~ "zzqqx" AND ${x}) OR project = PAPI`;
      expect(negatedFullText(jql), jql).toBe('text');
    }
  });

  it('an AND inside an OR whose other operands are only single Summary text clauses: not named (the probed shapes)', () => {
    for (const x of ['NOT summary ~ "zzqqx"', 'summary !~ "zzqqx"', 'summary ~ "a"', 'summary ~ "incident"', 'NOT summary ~ "incident"']) {
      const jql = `(NOT text ~ "zzqqx" AND ${x}) OR project = PAPI`;
      expect(negatedFullText(jql), jql).toBeNull();
    }
  });

  it("texts that run AND-ed: any other text joins an OR operand of one, a negative clause included", () => {
    expect(fullTextClausesIn(['NOT text ~ "draft" OR project = APPS', 'resolution != Done'])[0]?.negated).toBe('text');
    expect(fullTextClausesIn(['NOT text ~ "draft" OR project = APPS', 'summary !~ "draft"'])[0]?.negated).toBe('text');
  });
});

describe('delete Severity x a filter whose negated full-text clause sits beside negative-operator clauses only', () => {
  for (const [id, jql] of [
    ['50020', 'Severity is not EMPTY AND NOT text ~ "draft"'],
    ['50022', 'project != PDASH AND Severity != "S1 Critical" AND NOT text ~ "draft"'],
    ['50024', 'cf[10114] is not EMPTY AND NOT text ~ "draft"'],
  ] as const) {
    it(`${jql}: the filter stays BREAKS with the "may already return no issues" note, the board on it is MAY_CHANGE`, () => {
      const base = impactOf(fs(), QF.severity, { kind: 'delete' });
      const s = fs();
      addFilter(s, id, 'Severity not draft', jql, !jql.startsWith('cf['));
      if (jql.startsWith('cf[')) s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' });
      addBoard(s, `${id}1`, id);
      const r = impactOf(s, QF.severity, { kind: 'delete' });
      const filter = all(r).find((i) => i.objectKind === 'filter' && i.objectId === id)!;
      expect(filter.effect).toBe('BREAKS');
      expect(filter.summary).toBe('JQL stops validating, it may already return no issues (NOT text ~)');
      expect(filter.consequence).toContain(NOTE);
      const board = all(r).find((i) => i.objectKind === 'board' && i.objectId === `${id}1`)!;
      expect(board.effect).toBe('MAY_CHANGE');
      // the board row's opening quotes the validation error, which holds whatever the search returns
      expect(board.summary).toBe('Its JQL stops validating, the board may already show no issues (NOT text ~)');
      expect(summaryFits(board.summary)).toBe(true);
      expect(board.consequence).toContain('so the board may show no issues before and after this change; if the board shows any issues: ');
      // the filter's break is counted, the board's is not
      expect(breaks(r)).toBe(breaks(base) + 1);
    });
  }
});

describe('a quick filter whose own JQL fails validation, on a board whose filter holds the negated clause', () => {
  function setup(): Snapshot {
    const s = fs();
    addFilter(s, '50030', 'APPS not test', 'project = APPS AND NOT text ~ "test"', false);
    addBoard(s, '50031', '50030', [{ id: '9001', name: 'S1 only', jql: 'Severity = "S1 Critical"' }]);
    s.jqlFieldRefs.push({ sourceKind: 'board_quick_filter', sourceId: '50031', subId: '9001', fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
    return s;
  }
  const quickRow = (r: ImpactReport): ImpactItem => all(r).find((i) => i.objectKind === 'quickFilter' && i.objectId === '50031/9001')!;

  it('delete: stays BREAKS, "match no issues", and says the quick filter\'s validation error is new either way', () => {
    const base = impactOf(fs(), QF.severity, { kind: 'delete' });
    const r = impactOf(setup(), QF.severity, { kind: 'delete' });
    const row = quickRow(r);
    expect(row.effect).toBe('BREAKS');
    expect(row.summary).toBe('JQL stops validating, it may already match no issues (NOT text ~)');
    expect(row.consequence).toContain("the where clause of the board's filter holds a negated full-text clause (NOT text ~)");
    expect(row.consequence).toMatch(/so the board, and so the quick filter on it, may show no issues before this change already, but the quick filter's validation error is new either way$/);
    expect(row.consequence).not.toContain('if the board shows any issues:');
    expect(breaks(r)).toBe(breaks(base) + 1);
  });

  it('rename: stays BREAKS F-01', () => {
    const row = quickRow(impactOf(setup(), QF.severity, { kind: 'rename', newName: 'Impact level' }));
    expect(row.effect).toBe('BREAKS');
    expect(row.rule).toBe('F-01');
    expect(row.summary).toBe('JQL stops validating, it may already match no issues (NOT text ~)');
  });
});

describe('a filter whose project clause names only an unknown project and that also holds a negated full-text clause', () => {
  it('delete: MAY_CHANGE like the same filter without the clause, naming OLDPROJ, with the note inside the "if it is live" branch', () => {
    const base = impactOf(fs(), QF.severity, { kind: 'delete' });
    const s = fs();
    addFilter(s, '50040', 'Old S1', 'project = OLDPROJ AND Severity = "S1 Critical"');
    addFilter(s, '50041', 'Old S1 not test', 'project = OLDPROJ AND Severity = "S1 Critical" AND NOT text ~ "test"');
    const r = impactOf(s, QF.severity, { kind: 'delete' });
    const plain = all(r).find((i) => i.objectId === '50040')!;
    const row = all(r).find((i) => i.objectId === '50041')!;
    expect(plain.effect).toBe('MAY_CHANGE');
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toMatch(/^The project clause of the filter names only OLDPROJ/);
    const live = row.consequence.indexOf('if it is live and the app only lacks access to it');
    expect(live).toBeGreaterThan(0);
    expect(row.consequence.indexOf('negated full-text clause')).toBeGreaterThan(live);
    expect(row.consequence).toContain(NOTE);
    expect(row.summary).toBe('If OLDPROJ is live: JQL stops validating, it may already return no issues (NOT text ~)');
    expect(summaryFits(row.summary)).toBe(true);
    // neither filter adds a break
    expect(breaks(r)).toBe(breaks(base));
  });

  it('a board on such a filter: MAY_CHANGE, both conditions named in the summary', () => {
    const s = fs();
    addFilter(s, '50041', 'Old S1 not test', 'project = OLDPROJ AND Severity = "S1 Critical" AND NOT text ~ "test"');
    addBoard(s, '50042', '50041');
    const board = all(impactOf(s, QF.severity, { kind: 'delete' })).find((i) => i.objectKind === 'board' && i.objectId === '50042')!;
    expect(board.effect).toBe('MAY_CHANGE');
    expect(board.summary).toBe('May change only if OLDPROJ is live and the board shows any issues despite NOT text ~');
    expect(summaryFits(board.summary)).toBe(true);
    expect(board.consequence).toMatch(/^The project clause of the board's filter names only OLDPROJ/);
    expect(board.consequence).toContain('the where clause of the board\'s filter holds a negated full-text clause');
  });
});
