// A board whose filter or sub-filter names its projects in a list that also names a value no project the app can see
// answers to (`project in (OLDPROJ, APPS)`: an open scope, since OLDPROJ may be a live project the app cannot browse)
// shows, of the projects the app can see, issues only from those the list resolves. A board located outside them
// shows no issue from its location, exactly as with the exact list `project = APPS`: the change rows never say it
// estimates or ranks issues from there.
import { describe, expect, it } from 'vitest';
import { boardLocationOut, boardShownIds } from '../../src/impact/dependents';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { BOARD, F, FILTER, P, quillbrookSnapshot } from '../fixtures/snapshot';

const boardRows = (r: ImpactReport, id: string): ImpactItem[] => r.groups.flatMap((g) => g.items).filter((i) => i.objectKind === 'board' && i.objectId === id);

/** The fixture with board "Incident triage" (located in ITS, estimates with Story points estimate) on new JQL. */
function triage(jql: string, subFilterJql: string | null = null): Snapshot {
  const s = quillbrookSnapshot();
  s.filters = s.filters.map((f) => (f.id === FILTER.triageBoard ? { ...f, jql } : f));
  s.boards = s.boards.map((b) => (b.id === BOARD.incidentTriage ? { ...b, subFilterJql } : b));
  return s;
}

const narrowToApps = (s: Snapshot): ImpactItem => {
  const rows = boardRows(impactOf(s, F.storyPoints, { kind: 'narrowContext', keepProjectIds: [P.APPS] }), BOARD.incidentTriage);
  const est = rows.find((i) => i.what.includes('estimates with'));
  expect(est).toBeDefined();
  return est!;
};

describe('narrowContext Story points estimate keeping APPS x a board located in ITS whose list names APPS and an unknown value', () => {
  it('control: the exact list `project = APPS` gives the location row', () => {
    const est = narrowToApps(triage('project = APPS AND cf[10050] is not EMPTY ORDER BY Rank ASC'));
    expect(est).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-13', projectKeys: ['ITS'] });
    expect(est.summary).toBe("The board's location ITS loses the field, its effect on estimates was not tested");
  });

  it('filter `project in (OLDPROJ, APPS)`: the same location row, never "Estimates stop for issues in ITS"', () => {
    const s = triage('project in (OLDPROJ, APPS) AND cf[10050] is not EMPTY ORDER BY Rank ASC');
    const ix = buildIndex(s);
    const board = s.boards.find((b) => b.id === BOARD.incidentTriage)!;
    expect(boardLocationOut(ix, board)).toBe('its filter does not name ITS');
    expect(boardShownIds(ix, board)).not.toContain(P.ITS);
    const est = narrowToApps(s);
    expect(est).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-13', projectKeys: ['ITS'] });
    expect(est.summary).toBe("The board's location ITS loses the field, its effect on estimates was not tested");
    expect(est.consequence).toContain('its filter does not name ITS, so it shows no issue from there');
    expect(summaryFits(est.summary)).toBe(true);
  });

  it('sub-filter `project in (OLDPROJ, APPS)` under an open filter: the location row, not "can show issues from every project"', () => {
    const control = narrowToApps(triage('cf[10050] is not EMPTY ORDER BY Rank ASC', 'project = APPS'));
    expect(control).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-13', projectKeys: ['ITS'] });
    const s = triage('cf[10050] is not EMPTY ORDER BY Rank ASC', 'project in (OLDPROJ, APPS)');
    const ix = buildIndex(s);
    const board = s.boards.find((b) => b.id === BOARD.incidentTriage)!;
    expect(boardLocationOut(ix, board)).toBe('its sub-filter does not name ITS');
    expect(boardShownIds(ix, board)).toEqual([P.APPS]);
    const est = narrowToApps(s);
    expect(est).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-13', projectKeys: ['ITS'] });
    expect(est.what).not.toContain('can show issues from every project');
    expect(est.summary).toBe(control.summary);
  });

  it('a list naming the location beside an unknown value still shows issues from there', () => {
    const s = triage('project in (OLDPROJ, ITS) AND cf[10050] is not EMPTY ORDER BY Rank ASC');
    const ix = buildIndex(s);
    const board = s.boards.find((b) => b.id === BOARD.incidentTriage)!;
    expect(boardLocationOut(ix, board)).toBeNull();
    const est = narrowToApps(s);
    expect(est).toMatchObject({ effect: 'BREAKS', rule: 'F-13' });
    expect(est.summary).toBe('Estimates stop for issues in ITS');
  });
});
