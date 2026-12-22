// A project list that names a project the app can see beside a value no recorded project answers to (`project in
// (OLDPROJ, ITS)`), where that value may be a live project the app cannot browse (a field-configuration site, or a
// field-schemes site whose fieldSchemes stage dropped warnings). Of the projects the app can see, the text returns
// issues only from the ones it resolves (a read-only probe on the test site, 22 Dec 2026: `project in (GONEZZ, APPS)
// AND Severity is not EMPTY` returned APPS's 12 issues), so the change rows that bound a text by the projects it can
// return issues from (narrowContext, hide, removeFromFieldScheme) name those as the `project = ITS` text's rows do, never
// the other projects the change reaches. Where the change reaches none of them, narrowContext and hide may still reach
// what the other value names (a live project the app cannot browse, or a former key of a project), so those rows are
// MAY_CHANGE on that condition alone and name it; removeFromFieldScheme's row is NONE either way (values stay matched
// while another live scheme holds the field).
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { jqlCoverIds, maybeLiveProjectValues } from '../../src/impact/jql-scope';
import { summaryFits } from '../../src/impact/summary';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { CONFIG, F, P, quillbrookSnapshot } from '../fixtures/snapshot';
import { QF, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

function addFilter(s: Snapshot, id: string, jql: string, fieldId: string): void {
  s.filters.push({ id, name: `Filter ${id}`, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId, form: 'NAME', asWritten: 'Severity', place: 'where' });
}

function addBoard(s: Snapshot, id: string, filterId: string): void {
  const board = s.boards[0]!;
  s.boards.push({ ...board, id, name: `Board ${id}`, filterId, quickFilters: [], subFilterJql: null });
}

const rowOf = (s: Snapshot, field: string, change: ChangeSpec, kind: string, id: string): ImpactItem =>
  all(impactOf(s, field, change)).find((i) => i.objectKind === kind && i.objectId === id)!;

const MAYBE_LIVE = 'its project clause also names OLDPROJ, which is not the key, id or name of any project the app can see: it may be deleted, a live project the app cannot browse';

describe('jqlCoverIds: a list with a value that may be a live project covers the projects it resolves', () => {
  it('field-configuration site: the list form and the OR form cover the resolved project; a function beside it covers nothing known', () => {
    const s = quillbrookSnapshot();
    const ix = buildIndex(s);
    const field = s.fields.find((f) => f.id === F.severity)!;
    expect(jqlCoverIds(ix, 'project in (OLDPROJ, ITS) AND Severity = "Sev-1"', field)).toEqual([P.ITS]);
    expect(jqlCoverIds(ix, '(project = OLDPROJ OR project = APPS) AND Severity is not EMPTY', field)).toEqual([P.APPS]);
    expect(jqlCoverIds(ix, 'project = ITS AND Severity = "Sev-1"', field)).toEqual([P.ITS]);
    expect(jqlCoverIds(ix, '(project = APPS OR project in projectsLeadByUser()) AND Severity = "Sev-1"', field)).toBeNull();
    // a value alone stays on the dead-project path
    expect(jqlCoverIds(ix, 'project = OLDPROJ AND Severity = "Sev-1"', field)).toBeNull();
  });
});

describe('field-configuration site: narrowContext and hide on `project in (OLDPROJ, X)` name X, or only OLDPROJ', () => {
  const CONDITION = 'its project clause also names OLDPROJ, which is not the key, id or name of any project the app can see: if it is a live project the app cannot browse, or a former key of a project, and this change reaches that project, what it returns from there may change (not tested)';

  it('maybeLiveProjectValues: the value beside a resolved project, unless an AND-ed text bounds the projects exactly', () => {
    const ix = buildIndex(quillbrookSnapshot());
    expect(maybeLiveProjectValues(ix, ['project in (OLDPROJ, ITS) AND Severity = "Sev-1"'])).toEqual(['OLDPROJ']);
    expect(maybeLiveProjectValues(ix, ['project in (OLDPROJ, ITS)', 'Severity = "Sev-1"', null])).toEqual(['OLDPROJ']);
    expect(maybeLiveProjectValues(ix, ['project in (OLDPROJ, ITS)', 'project = ITS'])).toEqual([]);
    expect(maybeLiveProjectValues(ix, ['project = ITS AND Severity = "Sev-1"'])).toEqual([]);
    expect(maybeLiveProjectValues(ix, ['project = OLDPROJ AND Severity = "Sev-1"'])).toEqual([]);
  });

  it('narrowContext keep ITS: the change reaches none of its projects, so MAY_CHANGE only on OLDPROJ, never naming APPS or PAPI as reached', () => {
    const s = quillbrookSnapshot();
    addFilter(s, '80001', 'project in (OLDPROJ, ITS) AND Severity = "Sev-1"', F.severity);
    addFilter(s, '80005', 'project = ITS AND Severity = "Sev-1"', F.severity);
    addBoard(s, '80011', '80001');
    const change: ChangeSpec = { kind: 'narrowContext', keepProjectIds: [P.ITS] };
    const row = rowOf(s, F.severity, change, 'filter', '80001');
    const control = rowOf(s, F.severity, change, 'filter', '80005');
    expect(control.effect).toBe('NONE');
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.rule).toBe(control.rule);
    expect(row.summary).toBe('May change only if OLDPROJ names a project the change reaches');
    expect(summaryFits(row.summary)).toBe(true);
    expect(row.summary).not.toMatch(/APPS|PAPI/);
    expect(row.consequence).toMatch(/^Its JQL covers only ITS, not APPS, PAPI(, PDASH)?, the projects that lose the field, so what it returns from the projects the app can see does not change; /);
    expect(row.consequence).toContain(CONDITION);
    // ITS from its JQL, APPS the location of the board built on it
    expect(row.projectKeys).toEqual(['APPS', 'ITS']);
    expect(row.what).toContain(MAYBE_LIVE);
    const board = rowOf(s, F.severity, change, 'board', '80011');
    expect(board.effect).toBe('MAY_CHANGE');
    expect(board.summary).toBe('May change only if OLDPROJ names a project the change reaches');
    expect(board.consequence).toContain('what the board shows from there may change (not tested)');
  });

  it('a numeric value gets no former-key words; two values are said together', () => {
    const s = quillbrookSnapshot();
    addFilter(s, '80003', 'project in (10999, ITS) AND Severity = "Sev-1"', F.severity);
    addFilter(s, '80004', 'project in (OLD1, OLD2, ITS) AND Severity = "Sev-1"', F.severity);
    const change: ChangeSpec = { kind: 'narrowContext', keepProjectIds: [P.ITS] };
    const numeric = rowOf(s, F.severity, change, 'filter', '80003');
    expect(numeric.consequence).toContain('its project clause also names 10999, which is not the key, id or name of any project the app can see: if it is a live project the app cannot browse and this change reaches that project');
    expect(numeric.summary).toBe('May change only if 10999 names a project the change reaches');
    const two = rowOf(s, F.severity, change, 'filter', '80004');
    expect(two.consequence).toContain('its project clause also names OLD1 and OLD2, none of which is the key, id or name of a project the app can see: if one is a live project the app cannot browse, or a former key of a project, and this change reaches that project');
    expect(two.summary).toBe('May change only if OLD1 or OLD2 names a project the change reaches');
  });

  it('narrowContext keep APPS on `project in (OLDPROJ, ITS)`: MAY_CHANGE naming ITS only, as the `project = ITS` control', () => {
    const s = quillbrookSnapshot();
    addFilter(s, '80001', 'project in (OLDPROJ, ITS) AND Severity = "Sev-1"', F.severity);
    addFilter(s, '80002', '(project = OLDPROJ OR project = ITS) AND Severity is not EMPTY', F.severity);
    addFilter(s, '80005', 'project = ITS AND Severity = "Sev-1"', F.severity);
    const change: ChangeSpec = { kind: 'narrowContext', keepProjectIds: [P.APPS] };
    const control = rowOf(s, F.severity, change, 'filter', '80005');
    expect(control.summary).toBe('Issues in ITS may keep or stop matching (not tested)');
    for (const id of ['80001', '80002']) {
      const row = rowOf(s, F.severity, change, 'filter', id);
      expect(row.effect, id).toBe('MAY_CHANGE');
      expect(row.summary, id).toBe(control.summary);
      expect(row.consequence, id).toBe(control.consequence);
      expect(row.what, id).toContain(MAYBE_LIVE);
    }
  });

  it('hide in a configuration only ITS uses, on `project in (OLDPROJ, APPS)`: names APPS as not reached, MAY_CHANGE only on OLDPROJ', () => {
    const s = quillbrookSnapshot();
    addFilter(s, '80000', 'project in (OLDPROJ, APPS) AND Severity = "Sev-1"', F.severity);
    addFilter(s, '80006', 'project = APPS AND Severity = "Sev-1"', F.severity);
    const change: ChangeSpec = { kind: 'hide', configId: CONFIG.itsIncident };
    const row = rowOf(s, F.severity, change, 'filter', '80000');
    const control = rowOf(s, F.severity, change, 'filter', '80006');
    expect(control.effect).toBe('NONE');
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.rule).toBe(control.rule);
    expect(row.summary).toBe('May change only if OLDPROJ names a project the change reaches');
    expect(row.consequence).toMatch(/^Its JQL covers only APPS, not ITS, the project using "[^"]+", so what it returns from the projects the app can see does not change; /);
    expect(row.consequence).not.toContain('May match no issues');
  });
});

describe('field-schemes site whose fieldSchemes stage dropped warnings: removal reads the list as its resolved projects', () => {
  it('removal from ITS\'s scheme of `project in (OLDPROJ, APPS)`: NONE, the JQL covers none of the scheme\'s projects', () => {
    const s = fs();
    s.stages.fieldSchemes.warnings = [...s.stages.fieldSchemes.warnings, '… and 3 more warnings not kept'];
    addFilter(s, '61010', 'project in (OLDPROJ, APPS) AND Severity = "S1 Critical"', QF.severity);
    addFilter(s, '61012', 'project = APPS AND Severity = "S1 Critical"', QF.severity);
    const change: ChangeSpec = { kind: 'removeFromFieldScheme', schemeId: QS.its };
    const row = rowOf(s, QF.severity, change, 'filter', '61010');
    const control = rowOf(s, QF.severity, change, 'filter', '61012');
    expect(row.effect).toBe('NONE');
    expect(row.summary).toBe(control.summary);
    expect(row.consequence).not.toContain('as far as its project clause covers it');
    expect(row.consequence).toContain('covers only APPS, not ITS, so what it returns does not change');
    expect(row.projectKeys).toEqual(['APPS']);
    expect(row.what).toContain(MAYBE_LIVE);
  });
});
