// A board estimating (or ranking) with the field whose filter rules a project out (`project != X`): the F-13 rows of
// removeFromFieldScheme and narrowContext follow the projects the board shows, never one it rules out; when it rules
// out its own location and that location loses the field, the row says only the location loses it (not tested).
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { BOARD, F, FILTER, P, quillbrookSnapshot } from '../fixtures/snapshot';
import { QBOARD, QF, QFILTER, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const boardRows = (r: ImpactReport, id: string): ImpactItem[] => all(r).filter((i) => i.objectKind === 'board' && i.objectId === id && i.rule === 'F-13');

/** Board 43 (located in PAPI) on filter 10056, rewritten to rule PAPI out; its board list is every project. */
function platformWithoutPapi(): Snapshot {
  const s = fs();
  s.filters = s.filters.map((f) => (f.id === QFILTER.nextRelease ? { ...f, jql: 'project != PAPI AND "Target release date" <= endOfMonth(1) ORDER BY "Target release date" ASC' } : f));
  s.boards = s.boards.map((b) => (b.id === QBOARD.platform ? { ...b, projectIds: [QP.APPS, QP.ITS, QP.PAPI, QP.PDASH] } : b));
  return s;
}

describe('removeFromFieldScheme x a board that rules out its own location', () => {
  it('Story Points out of the Default Field Scheme (PAPI, PDASH): board 43 never says it estimates issues from PAPI', () => {
    const r = impactOf(platformWithoutPapi(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    const rows = boardRows(r, QBOARD.platform);
    expect(rows).toHaveLength(1);
    const b = rows[0]!;
    expect(b).toMatchObject({ effect: 'MAY_CHANGE', projectKeys: ['PAPI'] });
    expect(b.consequence).toBe('"Story Points" leaves PAPI, where the board is located; its JQL rules out PAPI, so it shows no issue from there, and the field stays in APPS, the only project it shows that has it; what Jira does with a board whose location lacks the field it estimates with was not tested');
    // ITS and PDASH, which it also shows, never had Story Points: the sentence never says they keep it
    expect(b.consequence).not.toContain('projects whose issues it shows keep the field');
    expect(b.summary).toBe('The board\'s location PAPI loses the field, its effect on estimates was not tested');
    expect(b.what).toContain('its filter does not limit the projects except to rule out PAPI, so the board can show issues from every other project');
    expect(b.consequence).not.toContain('of issues from PAPI');
    expect(summaryFits(b.summary)).toBe(true);
  });
});

describe('removeFromFieldScheme x a board that rules out its own location: only the projects that have the field keep it', () => {
  /** Board 42 located in APPS on a filter `project != APPS`, its board list every project, estimating with Effort points. */
  function incidentWithoutApps(): Snapshot {
    const s = fs();
    s.filters = s.filters.map((f) => (f.id === QFILTER.openS1 ? { ...f, jql: 'project != APPS ORDER BY Rank ASC' } : f));
    s.boards = s.boards.map((b) => (b.id === QBOARD.incident ? { ...b, projectId: QP.APPS, projectKey: 'APPS', projectIds: [QP.APPS, QP.ITS, QP.PAPI, QP.PDASH], estimationFieldId: QF.effortPoints } : b));
    return s;
  }

  it('Effort points out of scheme 36 (APPS): ITS keeps it, PAPI and PDASH never had it, so the row names ITS alone as keeping it', () => {
    const r = impactOf(incidentWithoutApps(), QF.effortPoints, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const b = boardRows(r, QBOARD.incident).find((i) => i.what.includes('estimates'))!;
    expect(b).toMatchObject({ effect: 'MAY_CHANGE', projectKeys: ['APPS'] });
    expect(b.consequence).toContain('its JQL rules out APPS, so it shows no issue from there, and the field stays in ITS, the only project it shows that has it;');
    expect(b.consequence).not.toContain('keep the field');
  });

  it('when no project it shows has the field, the row says so', () => {
    const s = incidentWithoutApps();
    // ITS's scheme no longer holds Effort points: only APPS (scheme 36) has it
    s.fieldSchemes = (s.fieldSchemes ?? []).map((sc) => (sc.id === QS.its ? { ...sc, fieldIds: sc.fieldIds.filter((f) => f !== QF.effortPoints) } : sc));
    s.fieldSchemeItems = (s.fieldSchemeItems ?? []).filter((i) => !(i.schemeId === QS.its && i.fieldId === QF.effortPoints));
    const r = impactOf(s, QF.effortPoints, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const b = boardRows(r, QBOARD.incident).find((i) => i.what.includes('estimates'))!;
    expect(b.consequence).toContain('and none of the projects whose issues it shows has the field;');
    expect(b.consequence).not.toContain('keep the field');
  });
});

describe('narrowContext x a board whose filter rules out a dropped project', () => {
  /** Incident triage (located in ITS, board list ITS and APPS), estimating with Story points, on a filter `project != X`. */
  function triageRulingOut(key: 'APPS' | 'ITS'): Snapshot {
    const s = quillbrookSnapshot();
    s.filters = s.filters.map((f) => (f.id === FILTER.triageBoard ? { ...f, jql: `project != ${key} AND cf[10050] is not EMPTY ORDER BY Rank ASC` } : f));
    return s;
  }

  it('keeping only ITS while the filter rules out APPS: no estimates row for APPS', () => {
    const r = impactOf(triageRulingOut('APPS'), F.storyPoints, { kind: 'narrowContext', keepProjectIds: [P.ITS] });
    expect(boardRows(r, BOARD.incidentTriage).filter((i) => i.what.includes('estimates'))).toEqual([]);
  });

  it('keeping only APPS while the filter rules out ITS, its location: a MAY_CHANGE row for the location only', () => {
    const r = impactOf(triageRulingOut('ITS'), F.storyPoints, { kind: 'narrowContext', keepProjectIds: [P.APPS] });
    const b = boardRows(r, BOARD.incidentTriage).find((i) => i.what.includes('estimates'))!;
    expect(b).toMatchObject({ effect: 'MAY_CHANGE', projectKeys: ['ITS'] });
    expect(b.what).toBe('Board "Incident triage" estimates with "Story points estimate" and is located in ITS; its filter does not limit the projects except to rule out ITS, so the board can show issues from every other project');
    expect(b.consequence).toContain('its JQL rules out ITS, so it shows no issue from there');
    expect(summaryFits(b.summary)).toBe(true);
  });

  it('a board that shows a dropped project: subject "estimates with F (shows issues from KEY)"', () => {
    const r = impactOf(quillbrookSnapshot(), F.storyPoints, { kind: 'narrowContext', keepProjectIds: [P.ITS] });
    const b = boardRows(r, BOARD.incidentTriage).find((i) => i.what.includes('estimates'))!;
    expect(b).toMatchObject({ effect: 'BREAKS', projectKeys: ['APPS'] });
    expect(b.what).toBe('Board "Incident triage" estimates with "Story points estimate" (shows issues from APPS)');
  });
});
