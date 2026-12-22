// Which operands of an AND inside an OR leave a negated full-text clause (`NOT text ~ x`) alone, so that the query
// still returns the other OR operands' issues. Read-only probes on the test site, 22 Dec 2026 (approximate-count,
// search/jql and jql/parse; docs/jira-behaviour-evidence.md P6), where `project = PAPI` alone returns 2 issues,
// `Severity = "S1 Critical"` 3 and `Severity is not EMPTY` 19, and `zzqqx` and `yyqqx` are words no issue holds:
// - another negated full-text clause joins nothing: `(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR project = PAPI` 2,
//   with `NOT textFields ~ "yyqqx"` 2, with the same word twice 2, `NOT (text ~ "zzqqx" OR text ~ "yyqqx") OR project =
//   PAPI` 2, with a Summary clause added (`NOT summary ~ "zzqqx"`, `summary ~ "a"`) 2, `(NOT text ~ "zzqqx" AND NOT
//   (summary ~ "yyqqx" OR text ~ "yyqqx")) OR project = PAPI` 2, and with `Severity = "S1 Critical"` 3, `Severity is not
//   EMPTY` 19 and `(Severity = "S1 Critical" AND project = APPS)` 2 as the other OR operand;
// - controls that empty the query: a positive full-text clause (`(NOT text ~ "zzqqx" AND text ~ "zzqqx") OR project =
//   PAPI` 0), a NOT over an AND, which pushes down to an OR (`(NOT text ~ "zzqqx" AND NOT (text ~ "yyqqx" AND summary ~
//   "a")) OR project = PAPI` 0), a negated clause on another text field (`... AND NOT description ~ "yyqqx") OR ...` 0),
//   a project clause beside two negated full-text clauses (`... AND project = APPS) OR project = PAPI` 0), and an AND at
//   the root over the OR (`((NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR project = PAPI) AND priority != Highest` 0).
// Further read-only probes, 22 Dec 2026: two or more Summary clauses beside the negated one leave the query alone
// (`(NOT text ~ "zzqqx" AND summary ~ "a" AND summary ~ "the") OR project = PAPI` 2), and a Summary clause beside an OR
// inside the AND that holds the negated one empties it (`((NOT text ~ "zzqqx" OR project = ITS) AND summary ~ "a") OR
// project = PAPI` 0), as does an OR of Summary clauses beside it (`(NOT text ~ "zzqqx" AND (summary ~ "a" OR summary ~
// "the")) OR project = PAPI` 0).
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { fullTextClausesIn, negatedFullText } from '../../src/impact/full-text-clauses';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

function addFilter(s: Snapshot, id: string, name: string, jql: string): void {
  s.filters.push({ id, name, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
}

function addBoard(s: Snapshot, id: string, filterId: string): void {
  const board = s.boards.find((b) => b.id === QBOARD.incident)!;
  s.boards.push({ ...board, id, name: `Board ${id}`, filterId, quickFilters: [], subFilterJql: null });
}

describe('negatedFullText: a second negated full-text clause does not join', () => {
  it('the probed shapes that returned the other OR operand\'s issues (2, 3, 19) are not read as emptied', () => {
    for (const jql of [
      '(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND NOT textFields ~ "yyqqx") OR project = PAPI',
      'NOT (text ~ "zzqqx" OR text ~ "yyqqx") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx" AND NOT summary ~ "zzqqx") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx" AND summary ~ "a") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND NOT (summary ~ "yyqqx" OR text ~ "yyqqx")) OR project = PAPI',
      '(NOT text ~ "zzqqx" AND NOT text ~ "zzqqx") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR Severity = "S1 Critical"',
      '(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR Severity is not EMPTY',
      '(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR (Severity = "S1 Critical" AND project = APPS)',
    ]) expect(negatedFullText(jql), jql).toBeNull();
  });

  it('the probed controls that returned no issue (0) are still read as emptied', () => {
    for (const jql of [
      '(NOT text ~ "zzqqx" AND text ~ "zzqqx") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND NOT (text ~ "yyqqx" AND summary ~ "a")) OR project = PAPI',
      '(NOT text ~ "zzqqx" AND NOT description ~ "yyqqx") OR project = PAPI',
      '(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx" AND project = APPS) OR project = PAPI',
      '((NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR project = PAPI) AND priority != Highest',
      '((NOT text ~ "zzqqx" AND NOT summary ~ "zzqqx") OR project = PAPI) AND project = PAPI',
      'NOT text ~ "zzqqx" AND NOT text ~ "yyqqx"',
    ]) expect(negatedFullText(jql), jql).toBe('text');
  });

  it('a board ANDs its texts: the same OR operand in a board\'s filter is joined by its sub-filter', () => {
    const [filter, sub] = fullTextClausesIn(['(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR project = APPS', 'priority != Highest']);
    expect(filter?.negated).toBe('text');
    expect(sub?.negated).toBeNull();
  });

  it('delete and rename rows on such a filter keep their own sentence, with no "may already return no issues" note', () => {
    const s = fs();
    addFilter(s, '50201', 'Open S1 incidents, drafts left out', '(NOT text ~ "draft" AND NOT text ~ "wip") OR Severity = "S1 Critical"');
    addBoard(s, '82', '50201');
    for (const change of [{ kind: 'delete' } as const, { kind: 'rename', newName: 'Incident severity' } as const]) {
      const items = all(impactOf(s, QF.severity, change));
      const filter = items.find((i) => i.objectKind === 'filter' && i.objectId === '50201');
      const board = items.find((i) => i.objectKind === 'board' && i.objectId === '82');
      expect(filter, change.kind).toBeDefined();
      expect(board, change.kind).toBeDefined();
      expect(filter?.effect, change.kind).toBe('BREAKS');
      expect(filter?.consequence, change.kind).not.toContain('negated full-text');
      expect(filter?.summary, change.kind).not.toContain('NOT text ~');
      expect(board?.consequence, change.kind).not.toContain('negated full-text');
      expect(board?.summary, change.kind).not.toContain('NOT text ~');
    }
  });
});

describe('negatedFullText: the Summary exception, as probed', () => {
  it('a Summary clause beside an OR inside the AND that holds the negated clause joins it (probed: 0 issues)', () => {
    // site: `((NOT text ~ "zzqqx" OR project = ITS) AND summary ~ "incident") OR project = PAPI` 0, the same with
    // `summary ~ "a"` 0, where `project = PAPI` alone gave 2
    expect(negatedFullText('((NOT text ~ "zzqqx" OR project = ITS) AND summary ~ "incident") OR project = PAPI')).toBe('text');
    expect(negatedFullText('((NOT text ~ "zzqqx" OR project = ITS) AND summary ~ "a") OR project = PAPI')).toBe('text');
    // the same with another operand in the Summary clause's place
    expect(negatedFullText('((NOT text ~ "x" OR project = ITS) AND priority = High) OR project = PAPI')).toBe('text');
  });

  it('an OR of Summary clauses beside the negated clause joins it (probed: 0 issues)', () => {
    // site: `(NOT text ~ "zzqqx" AND (summary ~ "a" OR summary ~ "the")) OR project = PAPI` 0
    expect(negatedFullText('(NOT text ~ "zzqqx" AND (summary ~ "a" OR summary ~ "the")) OR project = PAPI')).toBe('text');
    expect(negatedFullText('(NOT text ~ "zzqqx" AND (summary ~ "zzqqx" OR summary ~ "yyqqx")) OR project = PAPI')).toBe('text');
    // a NOT over an AND of Summary clauses pushes down to such an OR (not probed itself: read as that OR)
    expect(negatedFullText('(NOT text ~ "x" AND NOT (summary ~ "y" AND summary ~ "z")) OR project = PAPI')).toBe('text');
  });

  it('one or more single Summary clauses beside it leave the query alone (probed: the other operand\'s issues)', () => {
    expect(negatedFullText('(NOT text ~ "x" AND summary ~ "y") OR project = PAPI')).toBeNull();
    expect(negatedFullText('(NOT text ~ "x" AND summary !~ "y") OR project = PAPI')).toBeNull();
    expect(negatedFullText('NOT (text ~ "x" OR summary ~ "y") OR project = PAPI')).toBeNull();
    // a NOT over an OR of Summary clauses pushes down to an AND of single clauses (probed: `NOT (text ~ "zzqqx" OR
    // summary ~ "yyqqx" OR summary ~ "wwqqx") OR project = PAPI` 2)
    expect(negatedFullText('(NOT text ~ "x" AND NOT (summary ~ "y" OR summary ~ "z")) OR project = PAPI')).toBeNull();
  });
});
