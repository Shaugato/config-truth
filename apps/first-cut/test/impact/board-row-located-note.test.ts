// A board's estimation (or rank) row that names only the projects a change reaches, or only the board's location, says
// "the board is located in X, outside the project its filter names, so the row names X too" only when the row's
// projects include X beside other projects. A row whose projects leave the location out never claims to name it, and a
// row that names the location alone never says "too".
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { BOARD, F, FILTER, P, quillbrookSnapshot } from '../fixtures/snapshot';
import { QBOARD, QF, QFILTER, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const estimateRow = (r: ImpactReport, id: string): ImpactItem | undefined =>
  r.groups.flatMap((g) => g.items).find((i) => i.objectKind === 'board' && i.objectId === id && i.rule === 'F-13');

/** The incident board (located in APPS) on a filter that names ITS only, estimating with Effort points. */
function incidentBoardNamesIts(): Snapshot {
  const s = fs();
  s.filters = s.filters.map((f) => (f.id === QFILTER.openS1 ? { ...f, jql: 'project = ITS AND Severity = "S1 Critical" AND statusCategory != Done ORDER BY created DESC' } : f));
  s.boards = s.boards.map((b) => (b.id === QBOARD.incident ? { ...b, projectIds: [QP.ITS], estimationFieldId: QF.effortPoints } : b));
  return s;
}

describe('removeFromFieldScheme x an estimating board located outside the project its filter names', () => {
  it("ITS's scheme: the row names ITS only and never says it names APPS too", () => {
    const row = estimateRow(impactOf(incidentBoardNamesIts(), QF.effortPoints, { kind: 'removeFromFieldScheme', schemeId: QS.its }), QBOARD.incident)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', projectKeys: ['ITS'] });
    expect(row.what).toBe('Board "Quillbrook incident board" estimates with "Effort points"');
    expect(row.what).not.toContain('so the row names APPS too');
    expect(row.consequence).toContain('the field stays in APPS, where the board is located');
  });

  it("APPS's scheme (the location, which the filter rules out): the what says where the board is located once, with no \"too\"", () => {
    const row = estimateRow(impactOf(incidentBoardNamesIts(), QF.effortPoints, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), QBOARD.incident)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', projectKeys: ['APPS'] });
    expect(row.what).toBe('Board "Quillbrook incident board" estimates with "Effort points" and is located in APPS');
    expect(row.what).not.toContain(' too');
  });

  it('a board whose row names its location beside other projects keeps the located note', () => {
    // the incident board's own filter names APPS and ITS; only its delete row names every project it reaches
    const s = fs();
    s.filters = s.filters.map((f) => (f.id === QFILTER.openS1 ? { ...f, jql: 'project = ITS AND Severity = "S1 Critical" ORDER BY created DESC' } : f));
    s.boards = s.boards.map((b) => (b.id === QBOARD.incident ? { ...b, projectIds: [QP.ITS] } : b));
    const row = impactOf(s, QF.severity, { kind: 'delete' }).groups.flatMap((g) => g.items).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.incident)!;
    expect(row.projectKeys).toEqual(['APPS', 'ITS']);
    expect(row.what).toContain('the board is located in APPS, outside the project its filter names, so the row names APPS too');
  });
});

describe('narrowContext x an estimating board located outside the project its filter names', () => {
  /** Incident triage (located in ITS, estimating with Story points) on a filter naming APPS only. */
  function triageNamesApps(): Snapshot {
    const s = quillbrookSnapshot();
    s.filters = s.filters.map((f) => (f.id === FILTER.triageBoard ? { ...f, jql: 'project = APPS AND cf[10050] is not EMPTY ORDER BY Rank ASC' } : f));
    return s;
  }

  it('dropping APPS: the BREAKS row names APPS only and never says it names ITS too', () => {
    const row = estimateRow(impactOf(triageNamesApps(), F.storyPoints, { kind: 'narrowContext', keepProjectIds: [P.ITS] }), BOARD.incidentTriage)!;
    expect(row).toMatchObject({ effect: 'BREAKS', projectKeys: ['APPS'] });
    expect(row.what).not.toContain('so the row names ITS too');
  });

  it('dropping ITS, its location: the row names ITS alone, with no "too"', () => {
    const row = estimateRow(impactOf(triageNamesApps(), F.storyPoints, { kind: 'narrowContext', keepProjectIds: [P.APPS] }), BOARD.incidentTriage)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', projectKeys: ['ITS'] });
    expect(row.what).not.toContain(' too');
  });
});
