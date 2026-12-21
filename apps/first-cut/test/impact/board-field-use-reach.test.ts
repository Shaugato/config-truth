// A board that estimates or ranks with the field, built on a filter that names no project: the crawl stores every
// project as the board's projects (src/crawl/boards.ts), but only issues in projects where the field is available can
// hold a value in it. The estimation and rank rows name the board's location and those projects, and the headline
// counts only them.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { QBOARD, QF, QP, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

/** Board 43 (filter "Next release plan", no project clause) as the crawl stores it: every project listed. */
function openBoardStoringEveryProject() {
  const s = fs();
  s.boards = s.boards.map((b) => (b.id === QBOARD.platform ? { ...b, projectIds: [QP.APPS, QP.PAPI, QP.PDASH, QP.ITS] } : b));
  return s;
}

describe('delete: estimation row on a board whose filter names no project', () => {
  // Story Points is held by the Default scheme (PAPI, PDASH; Epic and Story only, which PDASH does not offer) and by
  // scheme 36 (APPS), not by ITS's: it is available in APPS and PAPI
  it('names the location and the projects where the field is available, not every project', () => {
    const s = openBoardStoringEveryProject();
    const r = impactOf(s, QF.storyPoints, { kind: 'delete' });
    const row = all(r).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.platform)!;
    expect(row).toMatchObject({ effect: 'BREAKS', rule: 'F-13' });
    expect(row.projectKeys).not.toContain('ITS');
    expect(row.projectKeys).toEqual(['APPS', 'PAPI']);
    expect(row.what).toBe('Board "Platform API board" estimates with "Story Points"; its filter does not limit the projects, so the board can show issues from every project, but "Story Points" is available only in APPS, PAPI');
    expect(r.headline).toMatch(/^Deleting "Story Points" breaks 3 things across 2 projects/);
  });

  it('the board\'s location is kept where the field is not available, and the note names only where it is', () => {
    const s = openBoardStoringEveryProject();
    // Story Points only in scheme 36 (APPS); the board is located in PAPI
    s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === '1' ? { ...x, fieldIds: x.fieldIds.filter((id) => id !== QF.storyPoints) } : x));
    const row = all(impactOf(s, QF.storyPoints, { kind: 'delete' })).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.platform)!;
    expect(row.projectKeys).toEqual(['APPS', 'PAPI']);
    expect(row.what).toContain('but "Story Points" is available only in APPS');
  });

  it('rename: the COSMETIC estimation row names the same projects', () => {
    const row = all(impactOf(openBoardStoringEveryProject(), QF.storyPoints, { kind: 'rename', newName: 'Estimate' }))
      .find((i) => i.objectKind === 'board' && i.objectId === QBOARD.platform)!;
    expect(row).toMatchObject({ effect: 'COSMETIC', rule: 'F-05' });
    expect(row.projectKeys).toEqual(['APPS', 'PAPI']);
  });

  it('a field available everywhere keeps the plain "every project" note', () => {
    const s = openBoardStoringEveryProject();
    s.fieldSchemes = s.fieldSchemes.map((x) => (x.projectIds.length > 0 ? { ...x, fieldIds: [...new Set([...x.fieldIds, QF.storyPoints])] } : x));
    s.fieldSchemeItems = s.fieldSchemeItems.filter((i) => i.fieldId !== QF.storyPoints);
    const row = all(impactOf(s, QF.storyPoints, { kind: 'delete' })).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.platform)!;
    expect(row.projectKeys).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    expect(row.what).toBe('Board "Platform API board" estimates with "Story Points"; its filter does not limit the projects, so the board can show issues from every project');
  });
});
