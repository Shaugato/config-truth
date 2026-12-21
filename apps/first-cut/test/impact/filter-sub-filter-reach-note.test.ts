// A filter row names the projects of the boards built on it. A project a board's sub-filter names (`project = PAPI`)
// is not one Jira lists for the board: the filter's note says the sub-filter names it, never that Jira lists it.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { Snapshot } from '../../src/model/types';
import { QF, QFILTER, QP, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

/** A board located in APPS on filter "Severity by customer impact" (which names no project), with a sub-filter naming PAPI. */
function impactBoardOnPapi(): Snapshot {
  const s = fs();
  s.boards = [...s.boards, {
    id: '77', name: 'Impact review board', type: 'kanban', filterId: QFILTER.byImpact, projectKey: 'APPS', projectId: QP.APPS, projectIds: [QP.APPS],
    estimationFieldId: null, rankFieldId: null, quickFilters: [], subFilterJql: 'project = PAPI',
  }];
  return s;
}

describe('filter row x a board whose sub-filter names a project', () => {
  it('the note says the sub-filter names PAPI, not that Jira lists it', () => {
    const r = impactOf(impactBoardOnPapi(), QF.severity, { kind: 'delete' });
    const row = r.groups.flatMap((g) => g.items).find((i) => i.objectKind === 'filter' && i.objectId === QFILTER.byImpact)!;
    expect(row.projectKeys).toContain('PAPI');
    expect(row.what).toContain('; a board built on it has a sub-filter naming PAPI, so the row names it too');
    expect(row.what).not.toContain('Jira lists PAPI');
  });
});
