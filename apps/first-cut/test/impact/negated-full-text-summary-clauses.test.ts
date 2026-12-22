// A negated full-text clause (`NOT text ~ x`) beside two or more single Summary text clauses in one AND, that AND an
// operand of an OR. Read-only probes on the test site, 22 Dec 2026 (search/jql and approximate-count agreeing, strict
// jql/parse clean; docs/jira-behaviour-evidence.md P6), where `project = PAPI` alone returns PAPI's 2 issues and
// `Severity = "S1 Critical"` 3, and `zzqqx`, `yyqqx` and `wwqqx` are words no issue holds: every shape below returned
// the other OR operand's issues, as the one-Summary shapes do, so the query is not emptied. A group beside the negated
// clause (an OR of Summary clauses, or an OR inside the AND that holds the negated clause) returned no issue at all.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { negatedFullText } from '../../src/impact/full-text-clauses';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

function addFilter(s: Snapshot, id: string, jql: string): void {
  s.filters.push({ id, name: `Filter ${id}`, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
}

function addBoard(s: Snapshot, id: string, filterId: string): void {
  const board = s.boards.find((b) => b.id === QBOARD.incident)!;
  s.boards.push({ ...board, id, name: `Board ${id}`, filterId, quickFilters: [], subFilterJql: null });
}

describe('negatedFullText: two or more Summary clauses beside the negated clause leave the query alone', () => {
  it('the probed shapes that returned the other operand\'s issues are not read as emptied', () => {
    for (const jql of [
      // each returned PAPI's 2
      '(NOT text ~ "zzqqx" AND summary ~ "a" AND summary ~ "the") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND NOT summary ~ "zzqqx" AND NOT summary ~ "yyqqx") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND summary ~ "incident" AND summary ~ "service") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND summary ~ "incident" AND NOT summary ~ "yyqqx") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND summary !~ "yyqqx" AND summary !~ "wwqqx") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx" AND summary ~ "a" AND summary ~ "the") OR project = PAPI',
      'NOT (text ~ "zzqqx" OR summary ~ "yyqqx" OR summary ~ "wwqqx") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND summary ~ "zzqqx" AND summary ~ "yyqqx") OR project = PAPI',
      // returned the 3 S1 issues
      '(NOT text ~ "zzqqx" AND summary ~ "incident" AND summary ~ "service") OR Severity = "S1 Critical"',
    ]) expect(negatedFullText(jql), jql).toBeNull();
  });

  it('the probed shapes that returned no issue stay read as emptied', () => {
    for (const jql of [
      '((NOT text ~ "zzqqx" OR project = ITS) AND summary ~ "incident") OR project = PAPI',
      '((NOT text ~ "zzqqx" OR project = ITS) AND summary ~ "a") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND (summary ~ "a" OR summary ~ "the")) OR project = PAPI',
      // another clause beside the Summary clauses still joins it
      '(NOT text ~ "zzqqx" AND summary ~ "a" AND summary ~ "the" AND priority != Highest) OR project = PAPI',
      // only ANDs to the root: emptied whatever the operands
      'NOT text ~ "zzqqx" AND summary ~ "a" AND summary ~ "the"',
    ]) expect(negatedFullText(jql), jql).toBe('text');
  });
});

describe('delete Severity x a filter with two Summary clauses beside a negated full-text clause in an OR operand', () => {
  for (const [id, jql, control] of [
    ['50300', '(NOT text ~ "draft" AND summary ~ "checkout" AND summary ~ "card") OR Severity = "S1 Critical"', '(summary ~ "checkout" AND summary ~ "card") OR Severity = "S1 Critical"'],
    ['50302', '(project = APPS AND Severity = "S1 Critical") OR (NOT text ~ "draft" AND summary ~ "rate" AND summary ~ "limit")', '(project = APPS AND Severity = "S1 Critical") OR (summary ~ "rate" AND summary ~ "limit")'],
  ] as const) {
    it(`${jql}: the filter and board rows are those of the same text without the negated clause`, () => {
      const s = fs();
      addFilter(s, id, jql);
      addBoard(s, `${id}1`, id);
      addFilter(s, `${id}9`, control);
      addBoard(s, `${id}91`, `${id}9`);
      const r = impactOf(s, QF.severity, { kind: 'delete' });
      const filter = all(r).find((i) => i.objectKind === 'filter' && i.objectId === id)!;
      const board = all(r).find((i) => i.objectKind === 'board' && i.objectId === `${id}1`)!;
      const plainFilter = all(r).find((i) => i.objectKind === 'filter' && i.objectId === `${id}9`)!;
      const plainBoard = all(r).find((i) => i.objectKind === 'board' && i.objectId === `${id}91`)!;
      for (const [row, plain] of [[filter, plainFilter], [board, plainBoard]] as const) {
        expect(row.effect, row.objectKind).toBe(plain.effect);
        expect(row.summary, row.objectKind).toBe(plain.summary);
        expect(row.consequence, row.objectKind).not.toContain('negated full-text');
        expect(row.summary, row.objectKind).not.toContain('NOT text ~');
      }
      expect(filter.effect).toBe('BREAKS');
      expect(board.effect).toBe('MAY_CHANGE');
    });
  }

  it('a group of Summary clauses beside it keeps the "may already return no issues" note', () => {
    const s = fs();
    addFilter(s, '50304', '(NOT text ~ "draft" AND (summary ~ "checkout" OR summary ~ "card")) OR Severity = "S1 Critical"');
    const filter = all(impactOf(s, QF.severity, { kind: 'delete' })).find((i) => i.objectKind === 'filter' && i.objectId === '50304')!;
    expect(filter.effect).toBe('BREAKS');
    expect(filter.summary).toBe('JQL stops validating, it may already return no issues (NOT text ~)');
  });
});
