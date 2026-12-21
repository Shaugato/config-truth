// A board whose filter names no project, narrowed to where the field is available: the row also names the board's
// location (it lives there), so when the location is not among the projects where the field is available the note
// says why it is named.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { QBOARD, QF, QFILTER, QP, quillbrookFieldSchemesSnapshot } from './fixtures-fs';

const board = (r: ImpactReport, id: string): ImpactItem => r.groups.flatMap((g) => g.items).find((i) => i.objectKind === 'board' && i.objectId === id)!;

describe('board on a filter with no project clause, located outside the projects where the field is available', () => {
  it('delete: board 43 (located in PAPI) on a Severity filter names PAPI and says it is the location', () => {
    const s = quillbrookFieldSchemesSnapshot();
    s.filters = s.filters.map((f) => (f.id === QFILTER.nextRelease ? { ...f, jql: 'Severity = "S1 Critical" ORDER BY created DESC' } : f));
    s.jqlFieldRefs = [...s.jqlFieldRefs.filter((r) => r.sourceId !== QFILTER.nextRelease), { sourceKind: 'filter', sourceId: QFILTER.nextRelease, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' }];
    const b = board(impactOf(s, QF.severity, { kind: 'delete' }), QBOARD.platform);
    expect([...b.projectKeys].sort()).toEqual(['APPS', 'ITS', 'PAPI']);
    expect(b.what).toContain('so it can show issues from APPS, ITS, where the field is available (issues in other projects may still hold hidden values in it, which JQL still matches); the board is located in PAPI, so the row names PAPI too');
  });

  it('no location note when the location is among the projects where the field is available', () => {
    const s = quillbrookFieldSchemesSnapshot();
    s.filters = s.filters.map((f) => (f.id === QFILTER.nextRelease ? { ...f, jql: '"Target release date" is not EMPTY' } : f));
    const b = board(impactOf(s, QF.targetRelease, { kind: 'delete' }), QBOARD.platform);
    expect(b.what).not.toContain('the board is located in');
  });

  it('F-13: a board estimating with a field its location lacks says the location is why it is named', () => {
    // board 43 located in ITS, whose field scheme does not hold Story Points
    const s = quillbrookFieldSchemesSnapshot();
    s.boards = s.boards.map((b) => (b.id === QBOARD.platform ? { ...b, projectId: QP.ITS, projectKey: 'ITS', projectIds: [QP.APPS, QP.ITS, QP.PAPI, QP.PDASH] } : b));
    const b = board(impactOf(s, QF.storyPoints, { kind: 'delete' }), QBOARD.platform);
    expect(b.effect).toBe('BREAKS');
    expect(b.rule).toBe('F-13');
    expect([...b.projectKeys].sort()).toEqual(['APPS', 'ITS', 'PAPI']);
    expect(b.what).toContain('but "Story Points" is available only in APPS, PAPI; the board is located in ITS, so the row names ITS too');
  });
});
