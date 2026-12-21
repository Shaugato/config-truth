// A filter whose where clause names no project: its row says why it names projects beyond its shares, as a board's
// row does ("its JQL does not limit the projects, ..."), and a board or filter that rules a project out
// (`project != PAPI`) says so instead of "every project".
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QP, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const row = (r: ImpactReport, kind: string, id: string): ImpactItem => all(r).find((i) => i.objectKind === kind && i.objectId === id)!;
const NARROW = ', but it matches only issues with a value in "Severity", so it can return issues from APPS, ITS, where the field is available (issues in other projects may still hold hidden values in it, which JQL still matches)';

function withFilter(s: Snapshot, id: string, jql: string, shared: string[]): Snapshot {
  s.filters = [...s.filters, { id, name: `Filter ${id}`, jql, sharing: 'project', sharedProjectIds: shared, favouritedCount: 0, subscriptionCount: 0 }];
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
  return s;
}

describe('filter rows: a where clause that names no project', () => {
  it('10053 (`cf[10114] is not EMPTY ...`): narrowed to where Severity is available, and says so', () => {
    const f = row(impactOf(fs(), QF.severity, { kind: 'delete' }), 'filter', QFILTER.byImpact);
    expect(f.projectKeys).toEqual(['APPS', 'ITS']);
    expect(f.what).toBe(`Filter "Severity by customer impact" names "Severity" by id in its where clause as cf[10114] and by name in its ORDER BY as Severity; its JQL does not limit the projects${NARROW}`);
  });

  it('10056 (`"Target release date" <= endOfMonth(1) ...`): every project, and says so', () => {
    const f = row(impactOf(fs(), QF.targetRelease, { kind: 'delete' }), 'filter', QFILTER.nextRelease);
    expect([...f.projectKeys].sort()).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    expect(f.what.endsWith('; its JQL does not limit the projects, so it can return issues from every project')).toBe(true);
  });

  it('a project it reaches only through its shares is named, and the row says why', () => {
    const s = withFilter(fs(), '20301', 'Severity = "S1 Critical"', [QP.PAPI]);
    const f = row(impactOf(s, QF.severity, { kind: 'delete' }), 'filter', '20301');
    expect([...f.projectKeys].sort()).toEqual(['APPS', 'ITS', 'PAPI']);
    expect(f.what).toBe(`Filter "Filter 20301" names "Severity" by name in its where clause as Severity; its JQL does not limit the projects${NARROW}; it is shared with PAPI, so the row names it too`);
  });

  it('`project != PAPI`: "except to rule out PAPI", "every other project", and PAPI is not named', () => {
    const s = withFilter(fs(), '20302', 'project != PAPI AND Severity is EMPTY', []);
    const f = row(impactOf(s, QF.severity, { kind: 'delete' }), 'filter', '20302');
    expect(f.projectKeys).not.toContain('PAPI');
    expect(f.what.endsWith('; its JQL does not limit the projects except to rule out PAPI, so it can return issues from every other project')).toBe(true);
  });

  it('a filter whose where clause names its projects gets no note', () => {
    const f = row(impactOf(fs(), QF.severity, { kind: 'delete' }), 'filter', QFILTER.openS1);
    expect(f.what).toBe('Filter "Open S1 incidents" names "Severity" by name in its where clause as Severity');
  });
});

describe('board rows: a filter that rules a project out', () => {
  it('board 43 on `project != PAPI AND ...`: the note names PAPI as ruled out, never "every project"', () => {
    const s = fs();
    s.filters = s.filters.map((f) => (f.id === QFILTER.nextRelease ? { ...f, jql: 'project != PAPI AND "Target release date" <= endOfMonth(1) ORDER BY "Target release date" ASC' } : f));
    const b = row(impactOf(s, QF.storyPoints, { kind: 'delete' }), 'board', QBOARD.platform);
    expect(b.what).toContain('its filter does not limit the projects except to rule out PAPI, so the board can show issues from every other project');
    expect(b.what).not.toContain('every project');
    expect(b.projectKeys).not.toContain('PAPI');
  });
});
