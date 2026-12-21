// Regression tests for the impact engine.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { jqlCoverIds, requiresFieldValue } from '../../src/impact/jql-scope';
import { INCLUSION_ERROR_NOT_TESTED, SET_REQUIRED_POST_FUNCTION_VERDICT } from '../../src/impact/verdicts';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QP, QRT, QS, QSCREEN, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const owner = { sharing: 'private', favouritedCount: 0, subscriptionCount: 0 };

/** A filter with this JQL and the rows the crawl writes for it. */
function withFilter(s: Snapshot, id: string, name: string, jql: string, refs: { form: 'NAME' | 'ID'; asWritten: string; place: 'where' | 'orderBy' }[], fieldId: string = QF.severity): Snapshot {
  s.filters.push({ id, name, jql, sharedProjectIds: [], ...owner });
  for (const r of refs) s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId, ...r });
  return s;
}

describe('a rename ORDER BY-only sentence says how the where clause names the field', () => {
  it('filter 10053 says "only by cf[10114]"; a filter whose where clause does not name it says so; boards likewise', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Incident severity' });
    const byImpact = items(r, 'jql').find((i) => i.objectId === QFILTER.byImpact);
    expect(byImpact).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-01' });
    expect(byImpact?.consequence).toContain('the where clause names the field only by cf[10114], which a rename leaves alone, so the same issues come back');
    expect(byImpact?.consequence).not.toContain('or not at all');

    const s = withFilter(fs(), '10097', 'Apps by severity', 'project = APPS ORDER BY Severity ASC', [{ form: 'NAME', asWritten: 'Severity', place: 'orderBy' }]);
    s.boards.find((b) => b.id === QBOARD.incident)!.filterId = '10097';
    const r2 = impactOf(s, QF.severity, { kind: 'rename', newName: 'Incident severity' });
    const sorted = items(r2, 'jql').find((i) => i.objectId === '10097');
    expect(sorted?.consequence).toContain('the where clause does not name the field, so the same issues come back');
    expect(sorted?.consequence).not.toContain('cf[N]');
    const board = items(r2, 'boards').find((i) => i.objectId === QBOARD.incident);
    expect(board?.consequence).toContain('its where clause does not name the field, so the board shows the same issues');

    const s3 = fs();
    s3.boards.find((b) => b.id === QBOARD.incident)!.filterId = QFILTER.byImpact;
    const board3 = items(impactOf(s3, QF.severity, { kind: 'rename', newName: 'Incident severity' }), 'boards').find((i) => i.objectId === QBOARD.incident);
    expect(board3?.consequence).toContain('its where clause names the field only by cf[10114], which a rename leaves alone, so the board shows the same issues');
    expect(board3?.consequence).not.toContain('or not at all');
  });
});

describe('inclusion sentences rest on evidence section P2 and claim no more than was seen', () => {
  it('the including filter says an unknown field inside the included filter was not tested; the doc has P2', () => {
    const s = withFilter(fs(), '10060', 'My unassigned S1s', 'filter = 10052 AND assignee is EMPTY', [{ form: 'NAME', asWritten: 'filter = 10052 -> Severity', place: 'where' }]);
    const inc = all(impactOf(s, QF.severity, { kind: 'delete' })).find((i) => i.objectKind === 'filter' && i.objectId === '10060');
    expect(inc?.effect).toBe('MAY_CHANGE');
    expect(inc?.consequence).toContain(INCLUSION_ERROR_NOT_TESTED);
    expect(inc?.consequence).toContain('an unknown field inside that filter was not tested');
    expect(inc?.consequence).toContain('filter 10000\'s own JQL fails on an unknown project value');
    expect(inc?.consequence).not.toContain('does not report a problem inside an included filter');
    expect(inc?.consequence).not.toContain('nothing warns here');
    const doc = read('docs/jira-behaviour-evidence.md');
    expect(doc).toContain('## P2. Saved-filter clauses');
    expect(doc).toContain('an unknown field inside an included filter');
    expect(read('src/impact/inclusions.ts')).toContain('section P2');
  });
});

describe('the removeFromScreen x portal row says "with the field on its form"', () => {
  it('README row matches the engine: only a request type whose form holds the field gets the F-12 item', () => {
    expect(read('README.md')).toContain('| removeFromScreen | portal | request type with the field on its form, in a project the screen serves for create (which work type uses which screen scheme is read by the crawl but not kept) | MAY_CHANGE | F-12 (reused) |');
    const none = impactOf(fs(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    expect(items(none, 'portal')).toEqual([]);
    const s = fs();
    // a fresh list: the fixture's request types share one form array
    const report = s.requestTypes.find((rt) => rt.id === QRT.report)!;
    report.portalFieldIds = [...report.portalFieldIds, QF.severity];
    const one = items(impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), 'portal');
    expect(one.map((i) => `${i.effect} ${i.rule} ${i.objectId}`)).toEqual([`MAY_CHANGE F-12 ${QRT.report}`]);
  });
});

describe('the make-required post-function row keeps the work-type limit', () => {
  it('W = Submit a request or incident: the Reopen row names those issues and the workflow hedge; without W the sentence is as before', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.submitRequest] });
    const reopen = items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/41`);
    expect(reopen).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    // the fixture's Reopen post function is recorded as clearing Severity (ruleSubType clearsField)
    expect(reopen?.consequence).toContain('the field scheme now requires the field for "Submit a request or incident" issues, so the "Submit a request or incident" issues it moves are expected to end up without a required value (which work type uses which workflow was not read)');
    expect(reopen?.consequence).not.toContain('so the issues it moves');
    const whole = items(impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'workflows').find((i) => i.objectId === `${WORKFLOW}/41`);
    expect(whole?.consequence).toContain('the field scheme now requires the field, so the issues it moves are expected to end up without a required value;');
    expect(SET_REQUIRED_POST_FUNCTION_VERDICT.consequence('"T"', 'ITS', '"F"', 'x')).toContain('the issues it moves end up without a required value; x');
  });
});

describe('an `is EMPTY` clause is not limited to the projects that hold the field', () => {
  it('requiresFieldValue follows the operators seen on the test site', () => {
    const ix = buildIndex(fs());
    const sev = ix.fieldsById.get(QF.severity)!;
    const needs = (jql: string): boolean => requiresFieldValue(ix, jql, sev);
    // matched issues in PAPI and PDASH, whose field scheme does not hold Severity
    for (const jql of ['Severity is EMPTY', 'cf[10114] is EMPTY', 'Severity = EMPTY', 'Severity in (EMPTY, "S1 Critical")', '"Severity" IS null ORDER BY created DESC',
      'Severity = "S1 Critical" OR priority = High', 'NOT Severity is not EMPTY', 'NOT (Severity = "S1 Critical" AND status = Open)', 'status = Open ORDER BY Severity', 'Severity was "S1 Critical"']) {
      expect(needs(jql), jql).toBe(false);
    }
    // matched none there
    for (const jql of ['Severity is not EMPTY', 'Severity = "S1 Critical"', 'Severity != "S1 Critical"', 'Severity not in ("S1 Critical")', 'NOT Severity = "S1 Critical"',
      'NOT Severity is EMPTY', 'cf[10114] is not EMPTY AND status = Open', 'Severity = "S1 Critical" OR Severity is not EMPTY', 'filter = 10052']) {
      expect(needs(jql), jql).toBe(true);
    }
    const every = [QP.APPS, QP.PAPI, QP.PDASH, QP.ITS].sort();
    expect(jqlCoverIds(ix, 'Severity is EMPTY ORDER BY created DESC', sev)?.sort()).toEqual(every);
    expect(jqlCoverIds(ix, 'Severity = "S1 Critical"', sev)?.sort()).toEqual([QP.APPS, QP.ITS].sort());
    // a board's sub-filter AND-ed to an open filter narrows it
    expect(jqlCoverIds(ix, 'Severity is EMPTY', sev, ['Severity is not EMPTY'])?.sort()).toEqual([QP.APPS, QP.ITS].sort());
  });

  it('probe S7: delete x a `Severity is EMPTY` filter names every project, and the headline counts them', () => {
    const s = withFilter(fs(), '10098', 'No severity yet', 'Severity is EMPTY ORDER BY created DESC', [{ form: 'NAME', asWritten: 'Severity', place: 'where' }]);
    const r = impactOf(s, QF.severity, { kind: 'delete' });
    const f = items(r, 'jql').find((i) => i.objectId === '10098');
    expect(f).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect([...(f?.projectKeys ?? [])].sort()).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    expect(r.headline).toContain('across 4 projects');
    // a value clause still narrows: the same filter written `Severity = "S1 Critical"` reaches APPS and ITS only
    const s2 = withFilter(fs(), '10098', 'S1 anywhere', 'Severity = "S1 Critical" ORDER BY created DESC', [{ form: 'NAME', asWritten: 'Severity', place: 'where' }]);
    const f2 = items(impactOf(s2, QF.severity, { kind: 'delete' }), 'jql').find((i) => i.objectId === '10098');
    expect([...(f2?.projectKeys ?? [])].sort()).toEqual(['APPS', 'ITS']);
  });

  it('removeFromFieldScheme x such a filter and a board on it: the NONE rows reach every project', () => {
    const s = withFilter(fs(), '10098', 'No severity yet', 'Severity is EMPTY ORDER BY created DESC', [{ form: 'NAME', asWritten: 'Severity', place: 'where' }]);
    s.boards.find((b) => b.id === QBOARD.incident)!.filterId = '10098';
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const f = items(r, 'jql').find((i) => i.objectId === '10098');
    expect(f).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    expect(f?.consequence).toBe("The JQL stays valid, and its clauses on the field match the same issues in APPS as before, although the field is hidden there (after a field left a project's field scheme, a value clause and an is EMPTY clause on it counted the same issues as before)");
    expect([...(f?.projectKeys ?? [])].sort()).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.incident);
    expect(board).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    expect([...(board?.projectKeys ?? [])].sort()).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
  });
});

describe('removeFromScreen F-30 rows keep the field\'s work-type limit', () => {
  it('Severity only on Bug in scheme 36: the Start work row says "on Bug issues in APPS" and the workflow hedge', () => {
    const s = fs();
    const item = s.fieldSchemeItems.find((i) => i.schemeId === QS.apps && i.fieldId === QF.severity)!;
    item.workTypeIds = [WT.bug];
    item.isRequired = null;
    item.workTypeRequired = [{ workTypeId: WT.bug, isRequired: false }];
    const r = impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    const start = items(r, 'workflows').find((i) => i.effect === 'BREAKS' && i.rule === 'F-30');
    expect(start?.consequence).toContain('can no longer complete transition "Start work" from Jira\'s screens in ITS and on "Bug" issues in APPS (which work type uses which workflow was not read):');
    expect(start?.consequence).not.toContain('screens in APPS, ITS');
    // every work type: the sentence is as before
    const before = items(impactOf(fs(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), 'workflows').find((i) => i.effect === 'BREAKS' && i.rule === 'F-30');
    expect(before?.consequence).toContain('from Jira\'s screens in APPS, ITS:');
    expect(before?.consequence).not.toContain('which work type uses which workflow');
  });
});
