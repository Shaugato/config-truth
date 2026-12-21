// A filter whose JQL limits the projects (`project = APPS AND ...`) but which is shared with another project, or which
// a board located elsewhere is built on: the row names that project, and its 'what' says why, on every change, as it
// does for a filter whose where clause names no project.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const FILTER = '20301';
const BOARD = '90';
const SHARED_NOTE = 'it is shared with PAPI, outside the project its JQL names, so the row names it too';

/** The fixture plus filter 20301 `project = APPS AND Severity = "S1 Critical"`, shared with APPS and PAPI. */
function sharedOutside(withBoard = false): Snapshot {
  const s = fs();
  s.filters.push({ id: FILTER, name: 'APPS S1 incidents', jql: 'project = APPS AND Severity = "S1 Critical"', sharing: 'project', sharedProjectIds: [QP.APPS, QP.PAPI], favouritedCount: 0, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: FILTER, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
  if (withBoard) {
    s.boards.push({ id: BOARD, name: 'Platform view of APPS S1', type: 'kanban', filterId: FILTER, projectKey: 'PDASH', projectId: QP.PDASH, projectIds: [QP.APPS], estimationFieldId: null, rankFieldId: null, quickFilters: [], subFilterJql: null });
  }
  return s;
}

const changes: ChangeSpec[] = [
  { kind: 'delete' },
  { kind: 'rename', newName: 'Incident severity' },
  { kind: 'removeFromFieldScheme', schemeId: QS.its },
  { kind: 'removeFromFieldScheme', schemeId: QS.apps },
];

describe('a project-limited filter shared outside the projects its JQL names', () => {
  for (const change of changes) {
    it(`${change.kind}${'schemeId' in change ? `-${change.schemeId}` : ''}: the row names PAPI and says it is there because the filter is shared with it`, () => {
      const r = impactOf(sharedOutside(), QF.severity, change);
      const f = all(r).find((i) => i.objectKind === 'filter' && i.objectId === FILTER)!;
      expect(f.projectKeys).toContain('PAPI');
      expect(f.what).toContain(SHARED_NOTE);
      // the JQL names APPS: the note never says the filter's JQL is open
      expect(f.what).not.toContain('does not limit the projects');
    });
  }

  it('a project-limited filter shared only with the projects it names gets no note', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'delete' });
    const f = all(r).find((i) => i.objectKind === 'filter' && i.objectId === '10052')!;
    expect(f.what).not.toContain('so the row names');
  });

  it('a board located outside the projects its filter names: the filter row and the board row say why they name its location', () => {
    const r = impactOf(sharedOutside(true), QF.severity, { kind: 'delete' });
    const f = all(r).find((i) => i.objectKind === 'filter' && i.objectId === FILTER)!;
    expect(f.projectKeys).toEqual(expect.arrayContaining(['APPS', 'PAPI', 'PDASH']));
    expect(f.what).toContain(`${SHARED_NOTE}; a board built on it is located in PDASH, outside the project its JQL names, so the row names it too`);
    const b = all(r).find((i) => i.objectKind === 'board' && i.objectId === BOARD)!;
    expect(b.projectKeys).toEqual(expect.arrayContaining(['APPS', 'PDASH']));
    expect(b.what).toContain('the board is located in PDASH, outside the project its filter names, so the row names PDASH too');
  });
});
