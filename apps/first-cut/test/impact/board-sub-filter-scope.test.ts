// A board shows only what its filter and its sub-filter both match. When the sub-filter names its projects
// (`project = PAPI`) the board row names only those (and the board's location), and never says the board can show
// issues from every project; when the sub-filter rules a project out (`project != PAPI`), the note never lists that
// project as one the board can show, and says the sub-filter rules it out; and a merged board item says the note on
// its location once.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { BoardRec, Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const board = (r: ImpactReport, id: string): ImpactItem => r.groups.flatMap((g) => g.items).find((i) => i.objectKind === 'board' && i.objectId === id)!;
const ALL = [QP.APPS, QP.ITS, QP.PAPI, QP.PDASH];

/** Board 43 (located in PAPI, on "Next release plan", which names no project) with this sub-filter; Jira lists every project for it. */
function platformWithSub(subFilterJql: string, change: Partial<BoardRec> = {}): Snapshot {
  const s = fs();
  s.boards = s.boards.map((b) => (b.id === QBOARD.platform ? { ...b, subFilterJql, projectIds: ALL, ...change } : b));
  return s;
}

describe('a sub-filter that names its projects limits the board', () => {
  it('delete Target release date: board 43 with sub-filter `project = PAPI` names only PAPI', () => {
    const r = impactOf(platformWithSub('project = PAPI'), QF.targetRelease, { kind: 'delete' });
    const b = board(r, QBOARD.platform);
    expect(b.projectKeys).toEqual(['PAPI']);
    expect(b.what).not.toContain('every project');
    expect(b.what).not.toContain('does not limit the projects');
  });

  it('removeFromFieldScheme(35) for Target release date: the board row names PAPI only, and agrees with its consequence', () => {
    const r = impactOf(platformWithSub('project = PAPI'), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const b = board(r, QBOARD.platform);
    expect(b).toMatchObject({ effect: 'NONE', projectKeys: ['PAPI'] });
    expect(b.what).toBe('Board "Platform API board" is built on filter "Next release plan", which names "Target release date"');
    expect(b.consequence).toContain('covers only PAPI, not ITS');
  });

  it('a board located outside the projects its sub-filter names says why the row names its location', () => {
    const r = impactOf(platformWithSub('project = PAPI', { projectId: QP.PDASH, projectKey: 'PDASH' }), QF.targetRelease, { kind: 'delete' });
    const b = board(r, QBOARD.platform);
    expect([...b.projectKeys].sort()).toEqual(['PAPI', 'PDASH']);
    expect(b.what).toContain('the board is located in PDASH, outside the project its sub-filter names, so the row names PDASH too');
  });

  it('the sub-filter narrows a filter that names projects too: `project in (APPS, PAPI)` and sub-filter `project = PAPI`', () => {
    const s = platformWithSub('project = PAPI');
    s.filters = s.filters.map((f) => (f.id === QFILTER.nextRelease ? { ...f, jql: 'project in (APPS, PAPI) AND "Target release date" <= endOfMonth(1)' } : f));
    const b = board(impactOf(s, QF.targetRelease, { kind: 'delete' }), QBOARD.platform);
    expect(b.projectKeys).toEqual(['PAPI']);
  });
});

describe('a sub-filter that rules a project out', () => {
  it('delete Target release date with sub-filter `project != PAPI` and the field out of ITS: the note leaves PAPI out and names the sub-filter', () => {
    const s = platformWithSub('project != PAPI');
    s.fieldSchemes = s.fieldSchemes.map((sc) => (sc.id === QS.its ? { ...sc, fieldIds: sc.fieldIds.filter((f) => f !== QF.targetRelease) } : sc));
    s.fieldSchemeItems = s.fieldSchemeItems.filter((i) => !(i.schemeId === QS.its && i.fieldId === QF.targetRelease));
    const b = board(impactOf(s, QF.targetRelease, { kind: 'delete' }), QBOARD.platform);
    expect([...b.projectKeys].sort()).toEqual(['APPS', 'PDASH']);
    expect(b.what).toContain('; its filter does not limit the projects, and its sub-filter rules out PAPI, but the board matches only issues with a value in "Target release date", so it can show issues from APPS, PDASH, where the field is available');
    expect(b.what).not.toMatch(/can show issues from [^;]*PAPI/);
  });

  it('a project the filter rules out and one the sub-filter rules out are each said where they come from', () => {
    const s = platformWithSub('project != PAPI');
    s.filters = s.filters.map((f) => (f.id === QFILTER.nextRelease ? { ...f, jql: 'project != ITS AND "Target release date" <= endOfMonth(1)' } : f));
    const b = board(impactOf(s, QF.targetRelease, { kind: 'delete' }), QBOARD.platform);
    expect(b.what).toContain('its filter does not limit the projects except to rule out ITS, and its sub-filter rules out PAPI');
  });
});

describe('a merged board item says the location note once', () => {
  it('filter and sub-filter both name Severity, board located in PDASH outside its filter\'s project', () => {
    const s = fs();
    s.filters = [...s.filters, { id: '20040', name: 'Apps severities', jql: 'project = APPS AND Severity = "S2 Major"', sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 }];
    s.boards = [...s.boards, { id: '71', name: 'Dash board', type: 'kanban', filterId: '20040', projectKey: 'PDASH', projectId: QP.PDASH, projectIds: [QP.APPS], estimationFieldId: null, rankFieldId: null, quickFilters: [], subFilterJql: 'Severity is not EMPTY' }];
    s.jqlFieldRefs = [...s.jqlFieldRefs,
      { sourceKind: 'filter', sourceId: '20040', subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' },
      { sourceKind: 'board_sub_filter', sourceId: '71', subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' }];
    const note = 'the board is located in PDASH, outside the project its filter names, so the row names PDASH too';
    for (const change of [{ kind: 'delete' }, { kind: 'rename', newName: 'Impact level' }, { kind: 'removeFromFieldScheme', schemeId: QS.apps }] as const) {
      const b = board(impactOf(s, QF.severity, change), '71');
      expect(b.what.split(note).length - 1, change.kind).toBe(1);
      expect(b.what.endsWith(note), change.kind).toBe(true);
      expect(b.what, change.kind).toContain('its sub-filter names "Severity"');
    }
  });
});
