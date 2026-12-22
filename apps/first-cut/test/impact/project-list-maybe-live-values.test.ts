// A project list that names a project the app can see beside a value no recorded project answers to, where that value
// may be a live project the app cannot browse (a field-configuration site, or a field-schemes site whose fieldSchemes
// stage did not finish or dropped warnings). Read-only probes on the test site, 22 Dec 2026 (approximate-count, strict
// jql/parse): `project in (GONEZZ, APPS) AND Severity = "S1 Critical"` 2 and `(project = APPS OR project = GONEZZ) AND
// Severity = "S1 Critical"` 2, both APPS issues, `project = GONEZZ OR project = APPS` 12, strict validation reporting only
// "The value 'GONEZZ' does not exist for the field 'project'.". Jira returns the issues of the project it resolves
// whatever the other value is, so the row names that project, and the change rows that bound a text by the projects it
// can return issues from read it as covering only that project of those the app can see (no other recorded project
// answers to the value); the row's note names the value. A value that only a saved filter the text runs names is said
// to be named there.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { jqlProjectScope } from '../../src/impact/jql-scope';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { F, P, quillbrookSnapshot } from '../fixtures/snapshot';
import { QF, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

function addFilter(s: Snapshot, id: string, jql: string, fieldId: string | null): void {
  s.filters.push({ id, name: `Filter ${id}`, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
  if (fieldId !== null) s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId, form: 'NAME', asWritten: 'Severity', place: 'where' });
}

const MAYBE_LIVE = "its project clause also names OLDPROJ, which is not the key, id or name of any project the app can see: it may be deleted, a live project the app cannot browse, or a former key of a project the app can see (Jira Server and Data Center keep accepting a project's old key in JQL; not tested on Cloud), so the row may leave out that project";

describe('field-configuration site: a list with a value that may be a live project keeps the projects it resolves', () => {
  it('jqlProjectScope: unknown, with the resolved project kept, for the list form and the OR form', () => {
    const ix = buildIndex(quillbrookSnapshot());
    expect(jqlProjectScope(ix, 'project in (OLDPROJ, APPS) AND Severity = "Sev-1"')).toEqual({ kind: 'unknown', ids: [P.APPS], unresolved: ['OLDPROJ'] });
    expect(jqlProjectScope(ix, '(project = APPS OR project = OLDPROJ) AND Severity = "Sev-1"')).toEqual({ kind: 'unknown', ids: [P.APPS], unresolved: ['OLDPROJ'] });
    // a function beside it: nothing kept, as before
    expect(jqlProjectScope(ix, '(project = APPS OR project in projectsLeadByUser()) AND Severity = "Sev-1"')).toEqual({ kind: 'unknown' });
    // a value alone stays on the dead-project path
    expect(jqlProjectScope(ix, 'project = OLDPROJ AND Severity = "Sev-1"')).toEqual({ kind: 'unknown' });
  });

  it('delete: the BREAKS rows name APPS and say OLDPROJ may be left out, for both forms', () => {
    const s = quillbrookSnapshot();
    addFilter(s, '61001', 'project in (OLDPROJ, APPS) AND Severity = "Sev-1"', F.severity);
    addFilter(s, '61002', '(project = APPS OR project = OLDPROJ) AND Severity = "Sev-1"', F.severity);
    const items = all(impactOf(s, F.severity, { kind: 'delete' }));
    for (const id of ['61001', '61002']) {
      const row = items.find((i) => i.objectKind === 'filter' && i.objectId === id)!;
      expect(row.effect, id).toBe('BREAKS');
      expect(row.projectKeys, id).toEqual(['APPS']);
      expect(row.what, id).toContain(MAYBE_LIVE);
      expect(row.what, id).not.toContain('so the row does not name it');
    }
  });

  it('a numeric value gets no former-key words, and two values are said together', () => {
    const s = quillbrookSnapshot();
    addFilter(s, '61003', 'project in (10999, APPS) AND Severity = "Sev-1"', F.severity);
    addFilter(s, '61004', 'project in (OLD1, OLD2, APPS) AND Severity = "Sev-1"', F.severity);
    const items = all(impactOf(s, F.severity, { kind: 'delete' }));
    const numeric = items.find((i) => i.objectId === '61003')!;
    expect(numeric.what).toContain('its project clause also names 10999, which is not the key, id or name of any project the app can see: it may be deleted or a live project the app cannot browse, so the row may leave out that project');
    const two = items.find((i) => i.objectId === '61004')!;
    expect(two.projectKeys).toEqual(['APPS']);
    expect(two.what).toContain('its project clause also names OLD1 and OLD2, none of which is the key, id or name of a project the app can see: they may be deleted, live projects the app cannot browse, or former keys of projects the app can see');
    expect(two.what).toContain('so the row may leave out those projects');
  });
});

describe('field-schemes site whose fieldSchemes stage dropped warnings: the same, and removals read the resolved project', () => {
  it('the delete row names APPS; removal from ITS\'s scheme says the JQL covers only APPS, not ITS', () => {
    const s = fs();
    s.stages.fieldSchemes.warnings = [...s.stages.fieldSchemes.warnings, '… and 3 more warnings not kept'];
    addFilter(s, '61010', 'project in (OLDPROJ, APPS) AND Severity = "S1 Critical"', QF.severity);
    addFilter(s, '61011', '(project = APPS OR project = OLDPROJ) AND Severity = "S1 Critical"', QF.severity);
    const del = all(impactOf(s, QF.severity, { kind: 'delete' }));
    for (const id of ['61010', '61011']) {
      const row = del.find((i) => i.objectKind === 'filter' && i.objectId === id)!;
      expect(row.effect, id).toBe('BREAKS');
      expect(row.projectKeys, id).toEqual(['APPS']);
      expect(row.what, id).toContain(MAYBE_LIVE);
    }
    const removal = all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its }));
    for (const id of ['61010', '61011']) {
      const row = removal.find((i) => i.objectKind === 'filter' && i.objectId === id)!;
      expect(row.effect, id).toBe('NONE');
      expect(row.consequence, id).toContain('covers only APPS, not ITS, so what it returns does not change');
      expect(row.consequence, id).not.toContain('as far as its project clause covers it');
      expect(row.projectKeys, id).toContain('APPS');
    }
  });
});

describe('a value reached only through a saved-filter clause is not said to be named by the text\'s own project clause', () => {
  it('jqlProjectScope keeps it apart (included), and the row says a saved filter it runs names it', () => {
    const s = fs();
    addFilter(s, '54001', 'project = OLDPROJ', null);
    addFilter(s, '54003', '(filter = 54001 OR project = APPS) AND Severity = "S1 Critical"', QF.severity);
    const ix = buildIndex(s);
    expect(jqlProjectScope(ix, '(filter = 54001 OR project = APPS) AND Severity = "S1 Critical"')).toEqual({ kind: 'set', ids: [QP.APPS], included: ['OLDPROJ'] });
    expect(jqlProjectScope(ix, 'filter = 54001 OR project = APPS AND Severity = "S1 Critical"')).toEqual({ kind: 'set', ids: [QP.APPS], included: ['OLDPROJ'] });
    // the saved filter alone: never "no project"
    expect(jqlProjectScope(ix, 'filter = 54001')).toEqual({ kind: 'unknown' });
    for (const change of [{ kind: 'delete' } as const, { kind: 'removeFromFieldScheme', schemeId: QS.its } as const]) {
      const row = all(impactOf(s, QF.severity, change)).find((i) => i.objectKind === 'filter' && i.objectId === '54003')!;
      expect(row.projectKeys, change.kind).toEqual(['APPS']);
      expect(row.what, change.kind).not.toContain('its project clause also names OLDPROJ');
      expect(row.what, change.kind).toContain("a saved filter it runs through a filter clause names OLDPROJ, which is not the key, id or name of any project the app can see, so the row does not name it (if it is a former key of a project the app can see, that project's issues match too");
    }
  });

  it('a value named both directly and through a saved filter is said once, as named directly', () => {
    const s = fs();
    addFilter(s, '54001', 'project = OLDPROJ', null);
    const ix = buildIndex(s);
    expect(jqlProjectScope(ix, 'filter = 54001 OR project in (OLDPROJ, APPS)')).toEqual({ kind: 'set', ids: [QP.APPS], unresolved: ['OLDPROJ'] });
  });

  it('on a field-configuration site the included value gets the "may be live" words', () => {
    const s = quillbrookSnapshot();
    addFilter(s, '54001', 'project = OLDPROJ', null);
    addFilter(s, '54003', '(filter = 54001 OR project = APPS) AND Severity = "Sev-1"', F.severity);
    expect(jqlProjectScope(buildIndex(s), '(filter = 54001 OR project = APPS) AND Severity = "Sev-1"')).toEqual({ kind: 'unknown', ids: [P.APPS], included: ['OLDPROJ'] });
    const row = all(impactOf(s, F.severity, { kind: 'delete' })).find((i) => i.objectKind === 'filter' && i.objectId === '54003')!;
    expect(row.projectKeys).toEqual(['APPS']);
    expect(row.what).toContain('a saved filter it runs through a filter clause names OLDPROJ, which is not the key, id or name of any project the app can see: it may be deleted, a live project the app cannot browse, or a former key');
  });
});
