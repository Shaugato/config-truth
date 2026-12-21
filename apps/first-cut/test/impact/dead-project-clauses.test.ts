// A saved JQL text whose project clause names only projects the app knows nothing of (Jira keeps a saved filter when
// its project is deleted): strict validation already reports the value, and search returns no issues (read-only on
// the test site, 21 Dec 2026, for the trashed CTSSW and M4C). The text's row is said as holding only if that project is live,
// and is not counted as BREAKS. Also the removal's kept-JQL sentence when the clause cannot be resolved.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { deadProjectClause } from '../../src/impact/jql-scope';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const OLD = '10070';

/** The snapshot with one more private filter, "Old S1 incidents", whose where clause names Severity. */
function withFilter(jql: string, s: Snapshot = fs()): Snapshot {
  s.filters.push({ id: OLD, name: 'Old S1 incidents', jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: OLD, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
  return s;
}
const oldRow = (r: ImpactReport): ImpactItem => items(r, 'jql').find((i) => i.objectId === OLD)!;
const LEAD = 'The project clause of the filter names only OLDPROJ, which is the key of no project the app can see: if it was deleted, Jira\'s JQL validation already reports "The value \'OLDPROJ\' does not exist for the field \'project\'." and it returns no issues today, so this change makes no difference there (Jira gives the same error for a project the caller cannot browse); if it is live and the app only lacks access to it, or it is a former key of a project the app can see (Jira Server and Data Center keep accepting a project\'s old key in JQL; not tested on Cloud), ';

describe('deadProjectClause', () => {
  const ix = buildIndex(fs());
  it('a project clause naming only unknown projects is dead, with the clause name and values as written', () => {
    expect(deadProjectClause(ix, 'project = OLDPROJ AND Severity = "S1 Critical"')).toEqual({ clause: 'project', values: ['OLDPROJ'] });
    expect(deadProjectClause(ix, 'PROJECT in (OLD1, OLD2) AND Severity is not EMPTY')).toEqual({ clause: 'PROJECT', values: ['OLD1', 'OLD2'] });
    expect(deadProjectClause(ix, 'project = 10000 AND Severity = "S1 Critical"')).toEqual({ clause: 'project', values: ['10000'] });
  });

  it('a clause that also names a project the app can see, a function, an OR with a live side, or a negation is not dead', () => {
    expect(deadProjectClause(ix, 'project in (OLDPROJ, APPS) AND Severity = "S1 Critical"')).toBeNull();
    expect(deadProjectClause(ix, 'project in projectsLeadByUser() AND Severity = "S1 Critical"')).toBeNull();
    expect(deadProjectClause(ix, 'project = OLDPROJ OR Severity = "S1 Critical"')).toBeNull();
    expect(deadProjectClause(ix, 'project != OLDPROJ AND Severity = "S1 Critical"')).toBeNull();
    expect(deadProjectClause(ix, 'NOT project = OLDPROJ AND Severity = "S1 Critical"')).toBeNull();
    expect(deadProjectClause(ix, `project = "${'Quillbrook Apps'}" AND Severity = "S1 Critical"`)).toBeNull();
  });

  it('a project the fieldSchemes stage warned about (by key or id) is not dead', () => {
    const s = fs();
    s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.apps, name: 'Quillbrook Apps field scheme' }, '10099', 'HIDDEN')];
    const warned = buildIndex(s);
    expect(deadProjectClause(warned, 'project = HIDDEN AND Severity = "S1 Critical"')).toBeNull();
    expect(deadProjectClause(warned, 'project = 10099 AND Severity = "S1 Critical"')).toBeNull();
  });
});

describe('a filter whose project clause names only a project the app knows nothing of', () => {
  it('delete: MAY_CHANGE (not BREAKS), quoting the error Jira already gives, with the delete sentence said as holding if it is live', () => {
    const r = impactOf(withFilter('project = OLDPROJ AND Severity = "S1 Critical"'), QF.severity, { kind: 'delete' });
    const row = oldRow(r);
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.rule).toBe('F-06');
    expect(row.consequence).toBe(`${LEAD}the filter's JQL names a field in the trash: Jira's JQL validation reports "Field 'Severity' does not exist or you do not have permission to view it."; search by that name returns no issues, so the filter and every board, dashboard gadget and subscription on it get none; restoring the field from the trash within 60 days repairs it`);
    expect(row.summary).toBe('If OLDPROJ is live: returns no issues once Severity is in the trash');
    expect(row.projectKeys).toEqual([]);
    // the control's BREAKS count: the same report without the filter
    const control = impactOf(fs(), QF.severity, { kind: 'delete' });
    expect(r.totals.BREAKS).toBe(control.totals.BREAKS);
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });

  it('delete: a numeric value quotes Jira\'s id wording', () => {
    const row = oldRow(impactOf(withFilter('project = 10000 AND Severity = "S1 Critical"'), QF.severity, { kind: 'delete' }));
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toContain('Jira\'s JQL validation already reports "A value with ID \'10000\' does not exist for the field \'project\'."');
  });

  it('delete: a project the fieldSchemes stage warned about keeps the plain BREAKS row', () => {
    const s = withFilter('project = HIDDEN AND Severity = "S1 Critical"');
    s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.apps, name: 'Quillbrook Apps field scheme' }, '10099', 'HIDDEN')];
    const row = oldRow(impactOf(s, QF.severity, { kind: 'delete' }));
    expect(row.effect).toBe('BREAKS');
    expect(row.consequence).not.toContain('which is the key of no project the app can see: if it was deleted');
  });

  it('rename: MAY_CHANGE (not BREAKS) with the rename sentence said as holding if it is live', () => {
    const row = oldRow(impactOf(withFilter('project = OLDPROJ AND Severity = "S1 Critical"'), QF.severity, { kind: 'rename', newName: 'Impact level' }));
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence.startsWith(`${LEAD}the JQL still says the old name`)).toBe(true);
    expect(row.summary).toBe('If OLDPROJ is live: JQL stops validating at once, and may return no issues later');
  });

  it('removeFromFieldScheme while another scheme holds the field: NONE, with its own sentence said as holding if it is live', () => {
    const row = oldRow(impactOf(withFilter('project = OLDPROJ AND Severity = "S1 Critical"'), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its }));
    expect(row.effect).toBe('NONE');
    expect(row.summary).toBe('Not affected: its JQL names only OLDPROJ, a key the app does not know');
    expect(row.consequence).toBe(`${LEAD}the JQL stays valid and still matches any values stored in ITS, as far as its project clause covers it, although the field is hidden there`);
  });

  it('a board on such a filter follows its filter', () => {
    const s = withFilter('project = OLDPROJ AND Severity = "S1 Critical"');
    s.boards = s.boards.map((b) => (b.id === QBOARD.incident ? { ...b, filterId: OLD } : b));
    const board = items(impactOf(s, QF.severity, { kind: 'delete' }), 'boards').find((i) => i.objectId === QBOARD.incident)!;
    expect(board.effect).toBe('MAY_CHANGE');
    expect(board.consequence).toContain('names only OLDPROJ, which is the key of no project the app can see: if it was deleted');
  });

  it('a key-shaped value may be a former key of a project the app can see: the sentence names that case, a numeric id does not', () => {
    // Atlassian's Server and Data Center page "Editing a project key" says JQL keeps accepting a project's old key; Cloud
    // was not tested, so the row stays MAY_CHANGE and names the case
    const byKey = oldRow(impactOf(withFilter('project = OLDKEY AND Severity = "S1 Critical"'), QF.severity, { kind: 'delete' }));
    expect(byKey.effect).toBe('MAY_CHANGE');
    expect(byKey.consequence).toContain("names only OLDKEY, which is the key of no project the app can see");
    expect(byKey.consequence).toContain("or it is a former key of a project the app can see (Jira Server and Data Center keep accepting a project's old key in JQL; not tested on Cloud)");
    expect(byKey.consequence).not.toContain('a project the app cannot see: if');
    const byId = oldRow(impactOf(withFilter('project = 10000 AND Severity = "S1 Critical"'), QF.severity, { kind: 'delete' }));
    expect(byId.consequence).not.toContain('former key');
    const two = oldRow(impactOf(withFilter('project in (OLD1, OLD2) AND Severity = "S1 Critical"'), QF.severity, { kind: 'delete' }));
    expect(two.consequence).toContain('or they are former keys of a project the app can see');
  });

  it('README lists the row', () => {
    expect(read('README.md')).toContain('naming only projects the app knows nothing of: none the projects stage recorded, none the fieldSchemes stage warned it cannot see (`deadProjectClause` in `src/impact/jql-scope.ts`');
  });
});

describe('removeFromFieldScheme: the kept-JQL sentence when the project clause cannot be resolved', () => {
  it('a project function: "as far as its project clause covers it", never "the projects of ITS it covers"', () => {
    const row = oldRow(impactOf(withFilter('project in projectsLeadByUser() AND Severity = "S1 Critical"'), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its }));
    expect(row.effect).toBe('NONE');
    expect(row.consequence).toBe('The JQL stays valid and still matches any values stored in ITS, as far as its project clause covers it, although the field is hidden there');
    expect(row.consequence).not.toContain('projects of');
  });

  it('two projects of R: "covers them"', () => {
    const s = withFilter('project in projectsLeadByUser() AND Severity = "S1 Critical"');
    s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === QS.its ? { ...x, projectIds: [QP.ITS, QP.PDASH] } : x));
    const row = oldRow(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its }));
    expect(row.consequence).toBe('The JQL stays valid and still matches any values stored in ITS, PDASH, as far as its project clause covers them, although the field is hidden there');
  });
});
