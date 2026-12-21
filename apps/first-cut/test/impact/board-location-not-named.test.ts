// A board shows only what its filter and sub-filter both match. When either names its projects (`project = APPS`) and
// leaves out the board's location, the board shows no issue from its location, as when its JQL rules the location out
// (`project != PAPI`): a change that takes the field from the location gives the location-ruled-out MAY_CHANGE row,
// never BREAKS "estimates stop" for the location. The row names the location alone (its what says it is located there).
import { describe, expect, it } from 'vitest';
import { boardShownIds } from '../../src/impact/dependents';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { BOARD, F, FILTER, P, quillbrookSnapshot } from '../fixtures/snapshot';
import { QBOARD, QF, QFILTER, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const boardRow = (r: ImpactReport, id: string): ImpactItem | undefined => r.groups.flatMap((g) => g.items).find((i) => i.objectKind === 'board' && i.objectId === id && i.what.includes('estimates'));

/** The PAPI board (located in PAPI, estimating with Story Points) on a filter that names APPS only. */
function filterNamesAppsOnly(): Snapshot {
  const s = fs();
  s.filters = s.filters.map((f) => (f.id === QFILTER.papiBoard ? { ...f, jql: 'project = APPS ORDER BY Rank ASC' } : f));
  return s;
}

/** The PAPI board on a filter naming APPS and PAPI, with a sub-filter that names APPS only. */
function subFilterNamesAppsOnly(): Snapshot {
  const s = fs();
  s.filters = s.filters.map((f) => (f.id === QFILTER.papiBoard ? { ...f, jql: 'project in (APPS, PAPI) ORDER BY Rank ASC' } : f));
  s.boards = s.boards.map((b) => (b.id === QBOARD.papi ? { ...b, subFilterJql: 'project = APPS' } : b));
  return s;
}

describe('boardShownIds', () => {
  it('leaves out the location its filter or sub-filter does not name', () => {
    const a = filterNamesAppsOnly();
    expect(boardShownIds(buildIndex(a), a.boards.find((b) => b.id === QBOARD.papi)!)).not.toContain(QP.PAPI);
    const b = subFilterNamesAppsOnly();
    expect(boardShownIds(buildIndex(b), b.boards.find((x) => x.id === QBOARD.papi)!)).toEqual([QP.APPS]);
    // the fixture's own filter names PAPI, its location
    const c = fs();
    expect(boardShownIds(buildIndex(c), c.boards.find((x) => x.id === QBOARD.papi)!)).toContain(QP.PAPI);
  });
});

describe('removeFromFieldScheme x a board whose filter or sub-filter does not name its location', () => {
  it('its filter names only APPS: the location-ruled-out row for PAPI, not BREAKS', () => {
    const row = boardRow(impactOf(filterNamesAppsOnly(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme }), QBOARD.papi)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-13', projectKeys: ['PAPI'] });
    expect(row.consequence).toMatch(/^"Story Points" leaves PAPI, where the board is located; its filter does not name PAPI, so it shows no issue from there, /);
    expect(row.consequence).toContain('what Jira does with a board whose location lacks the field it estimates with was not tested');
    // the what already says where the board is located and the row names only PAPI, so no "the row names PAPI too"
    expect(row.what).toBe('Board "PAPI board" estimates with "Story Points" and is located in PAPI');
    expect(row.summary).toBe("The board's location PAPI loses the field, its effect on estimates was not tested");
  });

  it('its sub-filter names only APPS: the same row, said of the sub-filter', () => {
    const row = boardRow(impactOf(subFilterNamesAppsOnly(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme }), QBOARD.papi)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-13' });
    expect(row.consequence).toContain('; its sub-filter does not name PAPI, so it shows no issue from there, and the projects whose issues it shows keep the field;');
    expect(summaryFits(row.summary)).toBe(true);
  });
});

describe('narrowContext x a board whose filter does not name its location', () => {
  /** Incident triage (located in ITS, estimating with Story points) on a filter naming APPS only. */
  function triageNamesApps(): Snapshot {
    const s = quillbrookSnapshot();
    s.filters = s.filters.map((f) => (f.id === FILTER.triageBoard ? { ...f, jql: 'project = APPS AND cf[10050] is not EMPTY ORDER BY Rank ASC' } : f));
    return s;
  }

  it('dropping ITS, its location: the location-ruled-out MAY_CHANGE row, not "estimates stop"', () => {
    const row = boardRow(impactOf(triageNamesApps(), F.storyPoints, { kind: 'narrowContext', keepProjectIds: [P.APPS] }), BOARD.incidentTriage)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', projectKeys: ['ITS'] });
    expect(row.consequence).toContain('where the board is located; its filter does not name ITS, so it shows no issue from there');
  });

  it('dropping APPS: "shows issues from APPS" names only the project it shows, not its location', () => {
    const row = boardRow(impactOf(triageNamesApps(), F.storyPoints, { kind: 'narrowContext', keepProjectIds: [P.ITS] }), BOARD.incidentTriage)!;
    expect(row).toMatchObject({ effect: 'BREAKS', projectKeys: ['APPS'] });
    expect(row.what).toMatch(/^Board "Incident triage" estimates with "Story points estimate" \(shows issues from APPS\)/);
  });
});
