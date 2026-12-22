// Regression tests for the impact engine (one proposed change was refuted by a read-only probe; its test pins the wording
// that stays and the evidence the README records).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { jqlProjectScope } from '../../src/impact/jql-scope';
import { BOARD_OPEN_NOTE, boardOpenNarrowNote, mergeBoardConsequences } from '../../src/impact/dependents';
import { HIDDEN_VALUES_ELSEWHERE } from '../../src/impact/change-delete';
import { WORKFLOW_WORK_TYPES_LINE } from '../../src/impact/text';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QP, QRT, QS, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const find = (r: ImpactReport, kind: string, id: string): ImpactItem | undefined => all(r).find((i) => i.objectKind === kind && i.objectId === id);
const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const owner = { sharing: 'private', favouritedCount: 0, subscriptionCount: 0 };
const EVERY = [QP.APPS, QP.ITS, QP.PAPI, QP.PDASH];

/** Severity held only by scheme 36 among the schemes with a live project: removing it from 36 is the last live scheme. */
function severityOnlyIn36(): Snapshot {
  const s = fs();
  const its = s.fieldSchemes!.find((x) => x.id === QS.its)!;
  its.fieldIds = its.fieldIds.filter((f) => f !== QF.severity);
  return s;
}

/** A board on filter 10053 ("cf[10114] is not EMPTY ... ORDER BY Severity ASC"), stored as the crawl stores it: every project. */
function withBoardOn10053(s: Snapshot, subFilterJql: string | null = null): Snapshot {
  const base = s.boards.find((b) => b.id === QBOARD.incident)!;
  s.boards.push({ ...base, id: '99', name: 'Customer impact board', filterId: QFILTER.byImpact, subFilterJql, quickFilters: [], projectIds: [...EVERY] });
  return s;
}

function withFilter(s: Snapshot, id: string, name: string, jql: string, refs: { form: 'NAME' | 'ID'; asWritten: string; place: 'where' | 'orderBy' }[]): Snapshot {
  s.filters.push({ id, name, jql, sharedProjectIds: [], ...owner });
  for (const r of refs) s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: QF.severity, ...r });
  return s;
}

describe('a last-scheme removal quotes the sort error when the ORDER BY names the field too', () => {
  it('filter 10053 and a board on it add the sort clause; an ORDER BY-only filter gets its own sentence', () => {
    const s = withFilter(withBoardOn10053(severityOnlyIn36()), '10097', 'Apps by severity', 'project = APPS ORDER BY Severity ASC', [{ form: 'NAME', asWritten: 'Severity', place: 'orderBy' }]);
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const f = find(r, 'filter', QFILTER.byImpact);
    expect(f).toMatchObject({ effect: 'BREAKS', rule: 'F-29' });
    expect(f?.consequence).toContain(`Jira's JQL validation reports "Field 'cf[10114]' does not exist or you do not have permission to view it."`);
    expect(f?.consequence).toContain(`its ORDER BY names the field too, and validation likely also reports "Not able to sort using field 'Severity'."`);
    expect(f?.consequence).toContain('so the issues may come back in another order');
    // the same filter's delete row quotes both errors too
    const del = find(impactOf(s, QF.severity, { kind: 'delete' }), 'filter', QFILTER.byImpact);
    expect(del?.consequence).toContain(`"Not able to sort using field 'Severity'."`);

    const board = find(r, 'board', '99');
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29' });
    expect(board?.consequence).toContain(`its ORDER BY names the field too, and validation likely also reports "Not able to sort using field 'Severity'."`);

    const sorted = find(r, 'filter', '10097');
    expect(sorted).toMatchObject({ effect: 'BREAKS', rule: 'F-29' });
    expect(sorted?.consequence).toBe(`No other field scheme with a live project holds the field, so JQL no longer knows it: Jira's JQL validation reports "Not able to sort using field 'Severity'."; the where clause does not name the field, and search dropped a sort key Jira does not know and sorted by the remaining keys (seen for a trashed and a never-existing field; not settled for a field in no field scheme), so the issues may come back in another order`);
    // a where clause with no ORDER BY on the field keeps its sentence
    expect(find(r, 'filter', QFILTER.openS1)?.consequence).not.toContain('ORDER BY');
  });
});

describe('a work-type list that covers every work type is worded as a whole removal', () => {
  it('Severity out of 36 for all five APPS work types: no "on <W> issues", no issuetype clause, no work-type line', () => {
    const W = [WT.task, WT.subtask, WT.story, WT.bug, WT.epic];
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: W });
    const data = items(r, 'data');
    expect(data).toHaveLength(1);
    expect(data[0]?.what).toBe('Issues in APPS may hold values in "Severity"');
    expect(data[0]?.consequence).toBe('Values in APPS stay stored but no longer show or edit there (JQL still matches them) until the field is added back to "Quillbrook Apps field scheme"; adding it back brings every value back');
    expect(data[0]?.link).not.toContain('issuetype');
    expect(r.notCovered).not.toContain(WORKFLOW_WORK_TYPES_LINE);
    // the headline repeats what was asked
    expect(r.headline).toContain('for "Bug", "Epic", "Story", "Sub-task" and "Task" issues');
    // a true partial removal keeps the work-type wording and the line
    const partial = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug] });
    expect(items(partial, 'data')[0]?.consequence).toContain('Values on "Bug" issues in APPS');
    expect(partial.notCovered).toContain(WORKFLOW_WORK_TYPES_LINE);
  });
});

describe('the 400 on ORDER BY Design comes from its field type, not from "no field scheme"', () => {
  it('the where-clause last-scheme row keeps its E3 wording; the README records the probe and its control', () => {
    const r = impactOf(severityOnlyIn36(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(find(r, 'filter', QFILTER.openS1)?.consequence).toContain('search still returned the stored values in the minutes after, so results may look unchanged at first');
    const readme = read('README.md');
    expect(readme).toContain('so that 400 comes from the field');
    expect(readme).toContain(`"Field 'cf[10000]' does not support sorting."`);
    expect(read('src/impact/verdicts.ts')).toContain('that 400 comes from the field type');
  });
});

describe('a board on a filter that names no project keeps the field-value narrowing', () => {
  it('filter 10053 reaches APPS and ITS with or without a board on it; the board names the covered projects', () => {
    const before = impactOf(fs(), QF.severity, { kind: 'delete' });
    const after = impactOf(withBoardOn10053(fs()), QF.severity, { kind: 'delete' });
    expect(new Set(find(before, 'filter', QFILTER.byImpact)?.projectKeys)).toEqual(new Set(['APPS', 'ITS']));
    expect(new Set(find(after, 'filter', QFILTER.byImpact)?.projectKeys)).toEqual(new Set(['APPS', 'ITS']));
    const board = find(after, 'board', '99');
    expect(new Set(board?.projectKeys)).toEqual(new Set(['APPS', 'ITS']));
    expect(board?.what).toContain(boardOpenNarrowNote('Severity', ['APPS', 'ITS'], true));
    expect(board?.what).not.toContain(BOARD_OPEN_NOTE);
    expect(after.headline).toContain('across 2 projects');
    // a filter that can return issues from anywhere still gives every project and the old note (board 43, Target release date: <= is a value test, and every project has the field)
    const td = items(impactOf(fs(), QF.targetRelease, { kind: 'delete' }), 'boards').find((i) => i.objectId === QBOARD.platform);
    expect(td?.what.endsWith(BOARD_OPEN_NOTE)).toBe(true);
  });
});

describe('F-13 is BREAKS only when the board\'s location loses the field', () => {
  it('Story Points out of 36: board 43 (located in PAPI, which keeps it) is MAY_CHANGE; a board located in APPS is BREAKS', () => {
    const s = fs();
    s.boards.find((b) => b.id === QBOARD.platform)!.projectIds = [...EVERY];
    s.boards.find((b) => b.id === QBOARD.apps)!.estimationFieldId = QF.storyPoints;
    const r = impactOf(s, QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const platform = items(r, 'boards').find((i) => i.objectId === QBOARD.platform && i.rule === 'F-13');
    expect(platform).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-13', projectKeys: ['APPS'] });
    expect(platform?.consequence).toBe(`"Story Points" leaves APPS, so the board's estimates of issues from APPS may stop; the field stays in PAPI, where the board is located (which issues the board shows from APPS was not read)`);
    const apps = items(r, 'boards').find((i) => i.objectId === QBOARD.apps && i.rule === 'F-13');
    expect(apps).toMatchObject({ effect: 'BREAKS', rule: 'F-13' });
    expect(apps?.consequence).toBe('"Story Points" leaves APPS, so no project whose issues the board shows has the field afterwards: estimates can no longer be entered or seen on its issues (issue views, edit and create drop the field there), and its estimation statistic, sprint commitment and velocity figures are expected to stop; the values stay stored and JQL still matches them, but what a board\'s estimates do with such hidden values was not tested');
    expect(read('README.md')).toContain('board estimating or ranking with the field located in a project outside R that shows issues from projects of R');
  });
});

describe('a merged board item never says both "shows none" and "may look unchanged"', () => {
  it('filter by name + sub-filter by cf[N], and filter by cf[N] + sub-filter by name', () => {
    const s = fs();
    s.boards.find((b) => b.id === QBOARD.incident)!.subFilterJql = 'cf[10114] = "S2 Major"';
    s.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: QBOARD.incident, subId: null, fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' });
    const board = find(impactOf(s, QF.severity, { kind: 'delete' }), 'board', QBOARD.incident);
    expect(board).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(board?.consequence).toBe(`The board's filter names a field in the trash: Jira's JQL validation reports "Field 'Severity' does not exist or you do not have permission to view it."; search by that name returns no issues, so the board shows none; the sub-filter's JQL names a field in the trash: Jira's JQL validation reports "Field 'cf[10114]' does not exist or you do not have permission to view it."; restoring the field from the trash within 60 days repairs it`);

    const s2 = withBoardOn10053(fs(), 'Severity = "S1 Critical"');
    s2.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: '99', subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
    const b2 = find(impactOf(s2, QF.severity, { kind: 'delete' }), 'board', '99');
    expect(b2?.effect).toBe('BREAKS');
    expect(b2?.consequence).toContain('so the board shows none');
    expect(b2?.consequence).not.toContain('may look unchanged');
    expect(b2?.consequence).not.toContain('another order');
    expect(b2?.consequence).not.toContain('deleted for good was not tested');
    // rows that do not empty the board are merged as before
    expect(mergeBoardConsequences(['A: x; may look unchanged; r', 'B: y; may look unchanged; r'])).toBe('A: x; B: y; may look unchanged; r');
  });
});

describe('a no-group request type is MAY_CHANGE when the crawl recorded no create screen', () => {
  it('ITS without a recorded create screen: 38 and 39 MAY_CHANGE F-28; portal request types stay BREAKS', () => {
    const s = fs();
    s.issueTypeScreenSchemes.find((i) => i.id === '10044')!.projectIds = [QP.APPS];
    const r = impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const portal = items(r, 'portal');
    for (const id of [QRT.emailed, QRT.report]) {
      const rt = portal.find((i) => i.objectId === id);
      expect(rt).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-28' });
      expect(rt?.consequence).toContain('the crawl recorded no create screen for ITS, so whether its create screens show the field was not checked');
      expect(rt?.consequence).not.toContain('is expected to be refused');
    }
    for (const id of [QRT.ask, QRT.submit]) expect(portal.find((i) => i.objectId === id)?.effect).toBe('BREAKS');
    expect(items(r, 'screens').find((i) => i.objectId === QP.ITS)).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
  });
});

describe('a project listed on two field schemes is "may", never certainly on the first', () => {
  it('APPS also on 35: availability unknown where the schemes differ; R rows say why; JQL rows follow the unknown last scheme', () => {
    const s = fs();
    s.fieldSchemes!.find((x) => x.id === QS.its)!.projectIds.push(QP.APPS);
    s.stages.fieldSchemes.warnings.push('fieldSchemes: project APPS is listed on schemes 35, 36; the app cannot tell which one Jira uses');
    const ix = buildIndex(s);
    expect(ix.availabilityIn(QF.storyPoints, QP.APPS)).toBe('unknown');
    expect(ix.availabilityIn(QF.severity, QP.APPS)).toBe('all');

    const from36 = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(from36.headline).toContain('breaks nothing the crawl can see');
    const data = items(from36, 'data')[0];
    expect(data).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-11', projectKeys: ['APPS'] });
    expect(data?.consequence).toContain('APPS is listed on more than one field scheme ("Jira Service Management Field Configuration Scheme for Space ITS", "Quillbrook Apps field scheme"), and the crawl cannot tell which one Jira uses, so this holds there only if it uses "Quillbrook Apps field scheme"');
    expect(items(from36, 'fieldSchemes')[0]?.consequence).not.toContain('no live project uses the scheme');
    // ITS keeps 35 live for certain, so the JQL stays valid
    expect(find(from36, 'filter', QFILTER.openS1)?.effect).toBe('NONE');

    const from35 = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const f = find(from35, 'filter', QFILTER.openS1);
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29' });
    expect(f?.consequence).toMatch(/^Whether this is the last field scheme with a live project that holds the field is unknown: APPS is listed on more than one field scheme .*; if it is, no other field scheme with a live project holds the field, so it becomes unknown to JQL/);
    const values = items(from35, 'data')[0];
    expect(values?.effect).toBe('BREAKS'); // ITS is certainly on 35
    expect(values?.consequence).toContain('so this holds there only if it uses "Jira Service Management Field Configuration Scheme for Space ITS"');
  });
});

describe('`filter = N` limits the projects as filter N does', () => {
  it('10096 (filter = 10097 AND ...) reaches APPS only, as 10097 does; `in` takes the union; a loop is unknown', () => {
    const s = withFilter(fs(), '10097', 'Apps without severity', 'project = APPS AND Severity is EMPTY ORDER BY created DESC', [{ form: 'NAME', asWritten: 'Severity', place: 'where' }]);
    withFilter(s, '10096', 'My apps without severity', 'filter = 10097 AND assignee = currentUser()', [{ form: 'NAME', asWritten: 'filter = 10097 -> Severity', place: 'where' }]);
    const r = impactOf(s, QF.severity, { kind: 'delete' });
    expect(find(r, 'filter', '10097')?.projectKeys).toEqual(['APPS']);
    expect(find(r, 'filter', '10096')?.projectKeys).toEqual(['APPS']);
    const ix = buildIndex(s);
    expect(jqlProjectScope(ix, 'filter in (10097, 10052)')).toEqual({ kind: 'set', ids: [QP.APPS, QP.ITS] });
    expect(jqlProjectScope(ix, 'filter = "Apps without severity" AND assignee = currentUser()')).toEqual({ kind: 'set', ids: [QP.APPS] });
    expect(jqlProjectScope(ix, 'filter != 10097')).toEqual({ kind: 'any' });
    expect(jqlProjectScope(ix, 'filter = 10055')).toEqual({ kind: 'any' }); // the decoy names no project
    expect(jqlProjectScope(ix, 'filter = 10999')).toEqual({ kind: 'unknown' });
    withFilter(s, '10098', 'Loop', 'filter = 10098', []);
    expect(jqlProjectScope(buildIndex(s), 'filter = 10098')).toEqual({ kind: 'unknown' });
  });
});

describe('the narrowing to where the field is available states its limit (hidden values, E2)', () => {
  it('delete\'s values row and the narrowed board note say other projects may hold hidden values; the README says so', () => {
    const sev = items(impactOf(fs(), QF.severity, { kind: 'delete' }), 'data')[0];
    expect(sev?.consequence).toContain(HIDDEN_VALUES_ELSEWHERE);
    // Target release date is available in every project: nothing to say
    const td = items(impactOf(fs(), QF.targetRelease, { kind: 'delete' }), 'data')[0];
    expect(td?.consequence).not.toContain(HIDDEN_VALUES_ELSEWHERE);
    expect(boardOpenNarrowNote('Severity', ['APPS'], true)).toContain('issues in other projects may still hold hidden values in it, which JQL still matches');
    const readme = read('README.md');
    expect(readme).toContain('That is the\nlimit of the narrowing: it reads where the field is available now.');
    expect(readme).toContain('`cf[10123] = Gold` kept returning SUPON-1 and SUPON-3');
  });
});
