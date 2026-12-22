// Delete x a free-text custom field: a full-text (`text ~`) row that names only the projects where an issue can match
// through the field still names the projects every other JQL row names for another reason, with the same notes: those
// a filter is shared with, the location of a board built on it, and a board's own location. So the same filter is
// listed under the same projects whether it names the field by name or searches it with text ~.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const row = (r: ImpactReport, kind: ImpactItem['objectKind'], id: string): ImpactItem => all(r).find((i) => i.objectKind === kind && i.objectId === id)!;
const deleteOf = (s: Snapshot): ImpactReport => impactOf(s, QF.affectedService, { kind: 'delete' });
const HIDDEN = '(issues in other projects may still hold hidden values in it, which JQL still matches)';
const NARROW = `its JQL can return issues from every project, but only issues in APPS, ITS, where "Affected service" is available, can match through the field ${HIDDEN}`;

/** A filter `jql` shared with PAPI, and optionally a board built on it located in PDASH. */
function withSearch(jql: string, board: boolean): Snapshot {
  const s = fs();
  s.filters.push({ id: '92000', name: 'Disk mentions', jql, sharing: 'project', sharedProjectIds: [QP.PAPI], favouritedCount: 1, subscriptionCount: 0 });
  if (/"Affected service"/.test(jql)) s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '92000', subId: null, fieldId: QF.affectedService, form: 'NAME', asWritten: '"Affected service"', place: 'where' });
  if (board) s.boards.push({ id: '920', name: 'Disk board', type: 'kanban', filterId: '92000', projectKey: 'PDASH', projectId: QP.PDASH, projectIds: [], estimationFieldId: null, rankFieldId: null, quickFilters: [{ id: '72', name: 'Disk', jql: 'text ~ "disk"' }], subFilterJql: null });
  return s;
}

describe('a text ~ filter shared with a project where the field is not available', () => {
  it('names the project it is shared with, with the note the by-name row gives', () => {
    const f = row(deleteOf(withSearch('text ~ "disk"', false)), 'filter', '92000');
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['APPS', 'ITS', 'PAPI'] });
    expect(f.what).toBe(`Filter "Disk mentions" searches with text ~, which also searches "Affected service"; ${NARROW}; it is shared with PAPI, so the row names it too`);
    const byName = row(deleteOf(withSearch('"Affected service" ~ "disk"', false)), 'filter', '92000');
    expect(byName.projectKeys).toEqual(f.projectKeys);
    expect(byName.what).toContain('it is shared with PAPI, so the row names it too');
  });

  it('a search only on PAPI, shared with APPS: names PAPI (hidden values) and APPS, with the share note', () => {
    const s = fs();
    s.filters.push({ id: '92001', name: 'API disk mentions', jql: 'project = PAPI AND text ~ "disk"', sharing: 'project', sharedProjectIds: [QP.APPS], favouritedCount: 1, subscriptionCount: 0 });
    const f = row(deleteOf(s), 'filter', '92001');
    expect(f.projectKeys).toEqual(['APPS', 'PAPI']);
    expect(f.what).toBe('Filter "API disk mentions" searches with text ~, which also searches "Affected service"; its JQL can return issues from PAPI, but "Affected service" is available in none of them (issues there may still hold values hidden from an earlier field scheme, which JQL still matches); it is shared with APPS, so the row names it too');
    expect(f.summary).toBe('Its text ~ search may stop matching hidden values of Affected service (not tested)');
  });
});

describe('a board located in a project where the field is not available, built on a text ~ filter', () => {
  const r = deleteOf(withSearch('text ~ "disk"', true));

  it('the board row names its location, with the located note', () => {
    const b = row(r, 'board', '920');
    expect(b).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['APPS', 'ITS', 'PDASH'] });
    expect(b.what).toBe(`Board "Disk board" is built on filter "Disk mentions", which searches with text ~; the board can show issues from every project, but only issues in APPS, ITS, where "Affected service" is available, can match through the field ${HIDDEN}; the board is located in PDASH, so the row names PDASH too`);
  });

  it('its quick filter names the location too', () => {
    const qf = row(r, 'quickFilter', '920/72');
    expect(qf.projectKeys).toEqual(['APPS', 'ITS', 'PDASH']);
    expect(qf.what).toContain('; the board is located in PDASH, so the row names PDASH too');
  });

  it('the filter row names the share and the board location, as the by-name row does', () => {
    const f = row(r, 'filter', '92000');
    expect(f.projectKeys).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    expect(f.what).toBe(`Filter "Disk mentions" searches with text ~, which also searches "Affected service"; ${NARROW}; it is shared with PAPI, so the row names it too; a board built on it is located in PDASH, so the row names it too`);
    const byName = deleteOf(withSearch('"Affected service" ~ "disk"', true));
    expect(row(byName, 'filter', '92000').projectKeys).toEqual(f.projectKeys);
    expect(row(byName, 'board', '920').projectKeys).toEqual(row(r, 'board', '920').projectKeys);
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });
});
