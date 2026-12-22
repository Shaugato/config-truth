// A project list that names a project the app can see beside a value no recorded project answers to (`project in
// (OLDPROJ, ITS)`), where that value may be a live project the app cannot browse (a field-configuration site, or a
// field-schemes site whose fieldSchemes stage did not finish or dropped warnings). The rows bound such a text by the
// projects it resolves, and every sentence on them keeps the condition the value leaves open:
// - a board located outside the projects its filter names keeps the note on why the row names its location;
// - a full-text delete row never says the field is available in none of the projects the text can return issues from,
//   since it may be available in the project the value names;
// - a hide row whose change leaves the field hidden everywhere says the change touches none of the issues it returns
//   from the projects the app can see, and what it returns from the other project may change;
// - a value that only a saved filter the text runs names is said to be named there, not by the text's own clause.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { maybeLiveProjectParts } from '../../src/impact/jql-scope';
import { summaryFits } from '../../src/impact/summary';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { CONFIG, F, P, quillbrookSnapshot } from '../fixtures/snapshot';
import { QBOARD, QF, QFILTER, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const rowOf = (s: Snapshot, field: string, change: ChangeSpec, kind: string, id: string): ImpactItem =>
  all(impactOf(s, field, change)).find((i) => i.objectKind === kind && i.objectId === id)!;

function addFilter(s: Snapshot, id: string, jql: string, fieldId: string | null): void {
  s.filters.push({ id, name: `Filter ${id}`, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
  if (fieldId !== null) s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId, form: 'NAME', asWritten: 'Severity', place: 'where' });
}

const LOCATED = 'the board is located in APPS, outside the projects its filter names, so the row names APPS too';

describe('a board located outside a project list that also names a value that may be a live project', () => {
  /** The incident board (located in APPS) on `project in (OLDPROJ, ITS)`, on a field-schemes site. */
  function incidentBoardOnOpenList(status: 'done' | 'failed'): Snapshot {
    const s = fs();
    s.stages.fieldSchemes = { ...s.stages.fieldSchemes, status };
    s.filters = s.filters.map((f) => (f.id === QFILTER.openS1 ? { ...f, jql: 'project in (OLDPROJ, ITS) AND Severity = "S1 Critical" AND statusCategory != Done ORDER BY created DESC', sharedProjectIds: [] } : f));
    return s;
  }

  it('fieldSchemes stage failed: the removeFromFieldScheme and delete rows keep the located note and name APPS and ITS', () => {
    const s = incidentBoardOnOpenList('failed');
    const remove = rowOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }, 'board', QBOARD.incident);
    expect(remove).toMatchObject({ effect: 'NONE', rule: 'F-29', projectKeys: ['APPS', 'ITS'] });
    expect(remove.what).toBe(`Board "Quillbrook incident board" is built on filter "Open S1 incidents", which names "Severity"; ${LOCATED}`);
    const del = rowOf(s, QF.severity, { kind: 'delete' }, 'board', QBOARD.incident);
    expect(del).toMatchObject({ effect: 'BREAKS', rule: 'F-06', projectKeys: ['APPS', 'ITS'] });
    expect(del.what).toContain(LOCATED);
  });

  it('fieldSchemes stage done (the value names no live project): the note stays, naming one project', () => {
    const row = rowOf(incidentBoardOnOpenList('done'), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }, 'board', QBOARD.incident);
    expect(row.projectKeys).toEqual(['APPS', 'ITS']);
    expect(row.what).toContain('the board is located in APPS, outside the project its filter names, so the row names APPS too');
  });

  it('a sub-filter list `project in (OLDPROJ, ITS)` on a board located in APPS gives the same note', () => {
    const s = fs();
    s.stages.fieldSchemes = { ...s.stages.fieldSchemes, status: 'failed' };
    s.boards = s.boards.map((b) => (b.id === QBOARD.incident ? { ...b, subFilterJql: 'project in (OLDPROJ, ITS)' } : b));
    const row = rowOf(s, QF.severity, { kind: 'delete' }, 'board', QBOARD.incident);
    expect(row.projectKeys).toContain('APPS');
    expect(row.what).toContain('the board is located in APPS, outside the projects its sub-filter names, so the row names APPS too');
  });
});

describe('full-text delete x `project in (OLDPROJ, X) AND text ~ ...` where X does not have the field', () => {
  const GENERAL = 'issues it found only through those values may drop out of its results while the field is in the trash';

  it('field-configuration site: the general sentence, never "not available in any project it can return issues from"', () => {
    const s = quillbrookSnapshot();
    s.fields = s.fields.map((f) => (f.id === F.affectedService ? { ...f, searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:textsearcher' } : f));
    addFilter(s, '80200', 'project in (OLDPROJ, APPS) AND text ~ "Accounts"', null);
    addFilter(s, '80201', 'project = APPS AND text ~ "Accounts"', null);
    const row = rowOf(s, F.affectedService, { kind: 'delete' }, 'filter', '80200');
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toContain(GENERAL);
    expect(row.consequence).not.toContain('not available in any project');
    // the exact list keeps its narrowed row: the field is available in no project it can return issues from
    const exact = rowOf(s, F.affectedService, { kind: 'delete' }, 'filter', '80201');
    expect(exact.consequence).toContain('not available in any project it can return issues from');
  });

  it('field-schemes site whose fieldSchemes stage dropped warnings: never says matches come only by hidden values', () => {
    const s = fs();
    s.stages.fieldSchemes = { ...s.stages.fieldSchemes, warnings: [...s.stages.fieldSchemes.warnings, '… and 3 more warnings not kept'] };
    addFilter(s, '80300', 'project in (OLDPROJ, PAPI) AND text ~ "Accounts"', null);
    const row = rowOf(s, QF.affectedService, { kind: 'delete' }, 'filter', '80300');
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.summary).toBe('Its text ~ search may stop matching issues through Affected service (not tested)');
    expect(row.consequence).not.toContain('hidden from an earlier field scheme');
    expect(row.consequence).toContain(GENERAL);
  });
});

describe('hide, field hidden everywhere after the change, x `project in (OLDPROJ, APPS)`', () => {
  it('says the change touches none of the issues it returns from the projects the app can see, and names OLDPROJ', () => {
    const s = quillbrookSnapshot();
    s.fieldConfigItems = [...s.fieldConfigItems, { configId: CONFIG.defaultConfig, fieldId: F.severity, isHidden: true, isRequired: false, renderer: null }];
    s.fieldConfigSchemes = s.fieldConfigSchemes.map((x) => (x.id === '10501' ? { ...x, projectIds: [P.APPS, P.PAPI, P.PDASH] } : x));
    addFilter(s, '80000', 'project in (OLDPROJ, APPS) AND Severity = "Sev-1"', F.severity);
    const row = rowOf(s, F.severity, { kind: 'hide', configId: CONFIG.itsIncident }, 'filter', '80000');
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29' });
    expect(row.consequence).toBe('Its JQL covers only APPS, not ITS, the project using "ITS incident fields", so the change touches none of the issues it returns from the projects the app can see; its project clause also names OLDPROJ, which is not the key, id or name of any project the app can see: if it is a live project the app cannot browse, or a former key of a project, and this change reaches that project, what it returns from there may change (not tested); and the change leaves the field hidden in every project the app can see that has it, and whether Jira still accepts JQL on a field hidden everywhere was not tested');
    expect(row.summary).toBe('The JQL may stop validating (not tested)');
    expect(summaryFits(row.summary)).toBe(true);
  });
});

describe('a value only a saved filter the text runs names', () => {
  it('maybeLiveProjectParts splits values the text names from those a saved filter it runs names', () => {
    const s = quillbrookSnapshot();
    addFilter(s, '80100', 'project in (OLDPROJ, ITS)', null);
    const ix = buildIndex(s);
    expect(maybeLiveProjectParts(ix, ['filter = 80100 AND Severity = "Sev-1"'])).toEqual({ direct: [], included: ['OLDPROJ'] });
    expect(maybeLiveProjectParts(ix, ['project in (GONEZZ, ITS) AND Severity = "Sev-1"'])).toEqual({ direct: ['GONEZZ'], included: [] });
    expect(maybeLiveProjectParts(ix, ['project = ITS AND Severity = "Sev-1"'])).toEqual({ direct: [], included: [] });
  });

  it('narrowContext keep ITS: the consequence says a saved filter it runs names OLDPROJ, as its what does', () => {
    const s = quillbrookSnapshot();
    addFilter(s, '80100', 'project in (OLDPROJ, ITS)', null);
    addFilter(s, '80101', 'filter = 80100 AND Severity = "Sev-1"', F.severity);
    const row = rowOf(s, F.severity, { kind: 'narrowContext', keepProjectIds: [P.ITS] }, 'filter', '80101');
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.summary).toBe('May change only if OLDPROJ names a project the change reaches');
    expect(row.what).toContain('a saved filter it runs through a filter clause names OLDPROJ');
    expect(row.consequence).toContain('so what it returns from the projects the app can see does not change; a saved filter it runs through a filter clause names OLDPROJ, which is not the key, id or name of any project the app can see: if it is a live project the app cannot browse');
    expect(row.consequence).not.toContain('its project clause also names');
  });

  it('a text that names one value and runs a saved filter naming another says each where it is named', () => {
    const s = quillbrookSnapshot();
    addFilter(s, '80100', 'project in (OLDPROJ, ITS)', null);
    addFilter(s, '80102', '(project in (GONEZZ, ITS) OR filter = 80100) AND Severity = "Sev-1"', F.severity);
    const row = rowOf(s, F.severity, { kind: 'narrowContext', keepProjectIds: [P.ITS] }, 'filter', '80102');
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toContain('its project clause also names GONEZZ, and a saved filter it runs through a filter clause names OLDPROJ, none of which is the key, id or name of a project the app can see: if one is a live project the app cannot browse');
    expect(summaryFits(row.summary)).toBe(true);
  });
});
