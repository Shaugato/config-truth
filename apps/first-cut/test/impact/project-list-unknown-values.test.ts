// A project list with some values no project the app can see answers to (`project in (OLDPROJ, PAPI)`): Jira keeps saved
// filters after a project is deleted, so such lists are common on an old site. A read-only probe on the test site,
// 22 Dec 2026: `project in (GONEZZ, APPS) AND Severity is not EMPTY` returned APPS's 12 issues, strict validation
// reporting only "The value 'GONEZZ' does not exist for the field 'project'."; `project in (GONEZZ, PAPI)` returned
// PAPI's 2. So the row names the projects the list resolves to, and says what else the clause names; a clause none of
// whose values resolves stays on the dead-project path.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { jqlProjectScope } from '../../src/impact/jql-scope';
import { addWarning } from '../../src/crawl/shared';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const NOTE = 'its project clause also names GONE, which is not the key, id or name of any project the app can see, so the row does not name it';

function addFilter(s: Snapshot, id: string, jql: string, byName = true): void {
  s.filters.push({ id, name: `Filter ${id}`, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
  if (byName) s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: QF.affectedService, form: 'NAME', asWritten: '"Affected service"', place: 'where' });
}

describe('jqlProjectScope with values that match no recorded project', () => {
  it('keeps the projects that resolve, and the others as written', () => {
    const ix = buildIndex(fs());
    expect(jqlProjectScope(ix, 'project in (GONE, PAPI) AND "Affected service" ~ "db"')).toEqual({ kind: 'set', ids: [QP.PAPI], unresolved: ['GONE'] });
    expect(jqlProjectScope(ix, 'project in (GONE, 10999, APPS)')).toEqual({ kind: 'set', ids: [QP.APPS], unresolved: ['GONE', '10999'] });
    // AND-ed with a list that does not name it, the value is not named
    expect(jqlProjectScope(ix, 'project in (GONE, PAPI) AND project = PAPI')).toEqual({ kind: 'set', ids: [QP.PAPI] });
    // EMPTY is the keyword, not a project
    expect(jqlProjectScope(ix, 'project in (EMPTY, PAPI)')).toEqual({ kind: 'set', ids: [QP.PAPI] });
    // none resolves: the dead-project path, unchanged
    expect(jqlProjectScope(ix, 'project = GONE')).toEqual({ kind: 'unknown' });
  });

  it('a value naming a project the fieldSchemes stage warned the app cannot see keeps the limit unknown', () => {
    const s = fs();
    const warnings = [...s.stages.fieldSchemes.warnings];
    addWarning(warnings, `fieldSchemes: no project HIDDEN (10999) is visible to the app, but it uses field scheme ${QS.apps}`);
    s.stages.fieldSchemes.warnings = warnings;
    expect(jqlProjectScope(buildIndex(s), 'project in (HIDDEN, PAPI)')).toEqual({ kind: 'unknown' });
  });
});

describe('delete Affected service x a filter whose project list names a deleted project', () => {
  it('by name: BREAKS, names PAPI, and says what else the clause names', () => {
    const s = fs();
    addFilter(s, '40000', 'project in (GONE, PAPI) AND "Affected service" ~ "db"');
    const r = impactOf(s, QF.affectedService, { kind: 'delete' });
    const row = all(r).find((i) => i.objectId === '40000')!;
    expect(row.effect).toBe('BREAKS');
    expect(row.projectKeys).toEqual(['PAPI']);
    expect(row.what).toContain(NOTE);
  });

  it('full text: the hidden-values row for PAPI, with the same note', () => {
    const s = fs();
    addFilter(s, '40002', 'project in (GONE, PAPI) AND text ~ "db"', false);
    const row = all(impactOf(s, QF.affectedService, { kind: 'delete' })).find((i) => i.objectId === '40002')!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.projectKeys).toEqual(['PAPI']);
    expect(row.summary).toBe('Its text ~ search may stop matching hidden values of Affected service (not tested)');
    expect(row.what).toContain(NOTE);
  });

  it('project = GONE alone stays on the dead-project path', () => {
    const s = fs();
    addFilter(s, '40001', 'project = GONE AND "Affected service" ~ "db"');
    const row = all(impactOf(s, QF.affectedService, { kind: 'delete' })).find((i) => i.objectId === '40001')!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.summary).toMatch(/GONE/);
    expect(row.what).not.toContain('its project clause also names');
  });
});
