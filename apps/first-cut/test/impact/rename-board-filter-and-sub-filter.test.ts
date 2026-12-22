// Rename x a board whose filter and sub-filter both say the old name, one in a clause it can match issues without
// (OR-ed: "then it may show fewer") and the other AND-ed ("then it may show none"). The two texts are AND-ed and search
// stops matching the old name for both at the same moment, so once the AND-ed one matches nothing the board shows
// nothing: the merged item says the timing once and ends "may show none", as delete's merged item says "shows none".
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { mergeBoardConsequences } from '../../src/impact/dependents';
import { RENAME_BOARD_BY_NAME_SOME_VERDICT, RENAME_BOARD_BY_NAME_VERDICT, RENAME_JQL_BY_NAME_SOME_VERDICTS, RENAME_JQL_BY_NAME_VERDICT, RENAME_THEN, BY_NAME_OR_KEPT } from '../../src/impact/verdicts';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const board = (r: ImpactReport, id: string): ImpactItem => r.groups.flatMap((g) => g.items).find((i) => i.objectKind === 'board' && i.objectId === id)!;
const TIMING = 'the board may keep showing its issues for a while (Jira kept matching some old names for over 15 minutes, others for under a minute)';
const GONE = `Jira's JQL validation reports "Field 'Severity' does not exist or you do not have permission to view it."`;

/** Board 42 on filter 10052 with these texts, its sub-filter naming Severity by name. */
function incident(filterJql: string, subFilterJql: string): Snapshot {
  const s = fs();
  s.filters = s.filters.map((f) => (f.id === QFILTER.openS1 ? { ...f, jql: filterJql } : f));
  s.boards = s.boards.map((b) => (b.id === QBOARD.incident ? { ...b, subFilterJql } : b));
  s.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: QBOARD.incident, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
  return s;
}

const count = (text: string, part: string): number => text.split(part).length - 1;

describe('mergeBoardConsequences: rename "may show none" wins over another row\'s "may show fewer"', () => {
  it('an OR-ed filter with an AND-ed sub-filter', () => {
    const merged = mergeBoardConsequences([
      RENAME_BOARD_BY_NAME_SOME_VERDICT.consequence(GONE, BY_NAME_OR_KEPT),
      RENAME_JQL_BY_NAME_VERDICT.consequence(GONE, RENAME_THEN.board_sub_filter, "The sub-filter's JQL"),
    ]);
    expect(merged).toBe(`The board's filter and its sub-filter still say the old name, and ${GONE}; ${RENAME_THEN.board_sub_filter}`);
  });

  it('an AND-ed filter with an OR-ed sub-filter', () => {
    const merged = mergeBoardConsequences([
      RENAME_BOARD_BY_NAME_VERDICT.consequence(GONE),
      RENAME_JQL_BY_NAME_SOME_VERDICTS.board_sub_filter.consequence(GONE, BY_NAME_OR_KEPT),
    ]);
    expect(merged).toBe(`The board's filter and its sub-filter still say the old name, and ${GONE}; ${RENAME_THEN.board_sub_filter}`);
  });

  it('two OR-ed texts keep "may show fewer", said once', () => {
    const merged = mergeBoardConsequences([
      RENAME_BOARD_BY_NAME_SOME_VERDICT.consequence(GONE, BY_NAME_OR_KEPT),
      RENAME_JQL_BY_NAME_SOME_VERDICTS.board_sub_filter.consequence(GONE, BY_NAME_OR_KEPT),
    ]);
    expect(count(merged, TIMING)).toBe(1);
    expect(merged).toContain('then it may show fewer');
  });
});

describe('rename Severity: board 42 whose filter and sub-filter both say the name, one OR-ed and one AND-ed', () => {
  for (const [label, filterJql, subFilterJql] of [
    ['OR-ed filter, AND-ed sub-filter', 'project in (APPS, ITS) AND (Severity = "S1 Critical" OR priority = Highest)', 'Severity is not EMPTY AND fixVersion is EMPTY'],
    ['AND-ed filter, OR-ed sub-filter', 'project in (APPS, ITS) AND Severity = "S1 Critical"', 'Severity = "S1 Critical" OR fixVersion is EMPTY'],
  ] as const) {
    it(`${label}: BREAKS, the timing said once, ending "may show none"`, () => {
      const b = board(impactOf(incident(filterJql, subFilterJql), QF.severity, { kind: 'rename', newName: 'Incident severity' }), QBOARD.incident);
      expect(b.effect).toBe('BREAKS');
      expect(b.rule).toBe('F-01');
      expect(count(b.consequence, TIMING)).toBe(1);
      expect(b.consequence).not.toContain('then it may show fewer');
      expect(b.consequence).toMatch(/then it may show none$/);
      expect(b.consequence).toMatch(/^The board's filter and its sub-filter still say the old name, and Jira's JQL validation reports/);
    });
  }
});
