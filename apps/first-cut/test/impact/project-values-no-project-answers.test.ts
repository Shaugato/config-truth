// Project clause values no recorded project answers to, in the forms an old site holds after a project is deleted.
// Read-only probes on the test site, 22 Dec 2026 (search/jql = approximate-count, strict jql/parse):
// - `project = APPS OR project = GONEZZ` 12 (APPS's issues), `project = GONEZZ OR project = PAPI` 2,
//   `(project = APPS OR project = GONEZZ) AND Severity = "S1 Critical"` 2: the OR of equalities reads as the list does;
// - `project in (GONEZZ, APPS) AND Severity is not EMPTY` 12, strict validation reporting "The value 'GONEZZ' does not
//   exist for the field 'project'." before any change: such a text does not "stay valid", it already fails.
// Narrowing to the projects that resolve holds only where no such value can be a live project the app cannot browse:
// on a field-configuration site, or a field-schemes site whose fieldSchemes stage did not finish, the limit stays unknown.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { deadProjectClause, jqlProjectScope } from '../../src/impact/jql-scope';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { F, P, quillbrookSnapshot } from '../fixtures/snapshot';
import { QBOARD, QF, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

function addFilter(s: Snapshot, id: string, jql: string, fieldId: string = QF.severity): void {
  s.filters.push({ id, name: `Filter ${id}`, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId, form: 'NAME', asWritten: 'Severity', place: 'where' });
}

describe('an OR of project equalities with a value no project answers to reads as the list does', () => {
  it('jqlProjectScope keeps the projects that resolve and names the other value', () => {
    const ix = buildIndex(fs());
    expect(jqlProjectScope(ix, '(project = APPS OR project = OLDPROJ) AND Severity = "S1 Critical"')).toEqual({ kind: 'set', ids: [QP.APPS], unresolved: ['OLDPROJ'] });
    expect(jqlProjectScope(ix, 'project = OLDPROJ OR project = PAPI')).toEqual({ kind: 'set', ids: [QP.PAPI], unresolved: ['OLDPROJ'] });
    expect(jqlProjectScope(ix, 'project in (APPS, OLDPROJ)')).toEqual({ kind: 'set', ids: [QP.APPS], unresolved: ['OLDPROJ'] });
  });

  it('an OR whose every part names no recorded project stays on the dead-project path, never "no project"', () => {
    const ix = buildIndex(fs());
    expect(jqlProjectScope(ix, 'project = OLD1 OR project = OLD2')).toEqual({ kind: 'unknown' });
    expect(jqlProjectScope(ix, 'project = OLDPROJ AND Severity = "S1 Critical"')).toEqual({ kind: 'unknown' });
    expect(deadProjectClause(ix, 'project = OLD1 OR project = OLD2')).toEqual({ clause: 'project', values: ['OLD1', 'OLD2'] });
  });

  it('rows: delete names APPS; removal from ITS\'s field scheme says it covers only APPS, as for the list form', () => {
    const s = fs();
    addFilter(s, '60010', '(project = APPS OR project = OLDPROJ) AND Severity = "S1 Critical"');
    addFilter(s, '60011', 'project in (APPS, OLDPROJ) AND Severity = "S1 Critical"');
    const del = all(impactOf(s, QF.severity, { kind: 'delete' }));
    const orRow = del.find((i) => i.objectId === '60010')!;
    expect(orRow.effect).toBe('BREAKS');
    expect(orRow.projectKeys).toEqual(['APPS']);
    expect(orRow.what).toContain('its project clause also names OLDPROJ, which is not the key, id or name of any project the app can see');
    const removal = all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its }));
    const orRemoval = removal.find((i) => i.objectId === '60010')!;
    const listRemoval = removal.find((i) => i.objectId === '60011')!;
    expect(orRemoval.effect).toBe('NONE');
    expect(orRemoval.consequence).toContain('and covers only APPS, not ITS, so what it returns does not change');
    expect(orRemoval.consequence).not.toContain('as far as its project clause covers');
    expect(orRemoval.consequence).toBe(listRemoval.consequence);
  });
});

describe('a text whose project clause names a value Jira already reports does not "stay valid"', () => {
  it('removeFromFieldScheme rows say its validation does not change, and the summaries drop "stays valid"', () => {
    const s = fs();
    addFilter(s, '60020', 'project in (OLDPROJ, APPS) AND Severity = "S1 Critical"');
    const board = s.boards.find((b) => b.id === QBOARD.incident)!;
    s.boards.push({ ...board, id: '60021', name: 'Old list board', filterId: '60020', quickFilters: [], subFilterJql: null });
    const kept = all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }));
    const row = kept.find((i) => i.objectKind === 'filter' && i.objectId === '60020')!;
    expect(row.effect).toBe('NONE');
    expect(row.consequence).toMatch(/^The JQL validates as before \(its project clause also names OLDPROJ, which is not the key, id or name of a project the app can see; Jira's validation reports such a value unless some project answers to it, and this change does not touch that clause\) and still matches any values stored in APPS/);
    expect(row.consequence).not.toContain('stays valid');
    expect(row.summary).toBe('Not affected: the JQL still matches any stored values');
    const boardRow = kept.find((i) => i.objectKind === 'board' && i.objectId === '60021')!;
    expect(boardRow.consequence).not.toContain('stays valid');
    expect(boardRow.summary).toBe("Not affected: the board's JQL still matches any stored values");
    const outside = all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its })).find((i) => i.objectKind === 'filter' && i.objectId === '60020')!;
    expect(outside.consequence).toMatch(/^The JQL validates as before \(.*\) and covers only APPS, not ITS, so what it returns does not change$/);
  });

  it('a text whose project values all resolve still "stays valid"', () => {
    const s = fs();
    addFilter(s, '60022', 'project in (ITS, APPS) AND Severity = "S1 Critical"');
    const row = all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps })).find((i) => i.objectId === '60022')!;
    expect(row.consequence).toMatch(/^The JQL stays valid and still matches any values stored in APPS/);
    expect(row.summary).toBe('Not affected: the JQL stays valid and still matches any stored values');
  });
});

describe('a project list that also names a value that may be a live project the app cannot see is not narrowed', () => {
  it('field-configuration site: the limit is unknown, and narrowContext keeps the row MAY_CHANGE, on HIDN alone', () => {
    const s = quillbrookSnapshot();
    // the limit is unknown, but the project the list resolves is kept for the row to name (jqlProjectScope 'unknown' with ids)
    expect(jqlProjectScope(buildIndex(s), 'project in (HIDN, APPS)')).toEqual({ kind: 'unknown', ids: [P.APPS], unresolved: ['HIDN'] });
    s.filters.push({ id: '60002', name: 'Hidden and APPS Sev-1', jql: 'project in (HIDN, APPS) AND Severity = "Sev-1"', sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '60002', subId: null, fieldId: F.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
    const row = all(impactOf(s, F.severity, { kind: 'narrowContext', keepProjectIds: [P.APPS] })).find((i) => i.objectId === '60002')!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.summary).not.toMatch(/^Not affected/);
    // HIDN may be a live project the narrowed context leaves out; ITS and PAPI, which the list cannot return
    // issues from, are not named as reached
    expect(row.summary).toBe('May change only if HIDN names a project the change reaches');
    expect(row.consequence).toMatch(/^Its JQL covers only APPS, not ITS, PAPI, the projects that lose the field/);
  });

  it('field-schemes site whose fieldSchemes stage did not finish, or dropped warnings: unknown too', () => {
    const failed = fs();
    failed.stages.fieldSchemes = { ...failed.stages.fieldSchemes, status: 'failed' };
    expect(jqlProjectScope(buildIndex(failed), 'project in (OLDPROJ, APPS)')).toEqual({ kind: 'unknown', ids: [QP.APPS], unresolved: ['OLDPROJ'] });
    const cut = fs();
    // the line src/crawl/shared.ts addWarning ends a stage's warnings with once it dropped some past its cap
    cut.stages.fieldSchemes.warnings = [...cut.stages.fieldSchemes.warnings, '… and 3 more warnings not kept'];
    expect(jqlProjectScope(buildIndex(cut), 'project in (OLDPROJ, APPS)')).toEqual({ kind: 'unknown', ids: [QP.APPS], unresolved: ['OLDPROJ'] });
  });

  it('where it is narrowed, the note says a key-shaped value may be a former key', () => {
    const s = fs();
    addFilter(s, '60030', 'project in (OLDPROJ, APPS) AND Severity = "S1 Critical"');
    const row = all(impactOf(s, QF.severity, { kind: 'delete' })).find((i) => i.objectId === '60030')!;
    expect(row.what).toContain("(if it is a former key of a project the app can see, that project's issues match too: Jira Server and Data Center keep accepting a project's old key in JQL; not tested on Cloud)");
    const numeric = fs();
    addFilter(numeric, '60031', 'project in (10999, APPS) AND Severity = "S1 Critical"');
    const idRow = all(impactOf(numeric, QF.severity, { kind: 'delete' })).find((i) => i.objectId === '60031')!;
    expect(idRow.what).toContain('its project clause also names 10999');
    expect(idRow.what).not.toContain('former key');
  });
});
