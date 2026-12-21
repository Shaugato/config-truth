// Regression tests for the impact engine, from checks on a live test site, on the field-configuration fixture, and the
// single place each open verdict lives (src/impact/verdicts.ts).
import { describe, expect, it } from 'vitest';
import { FIELD_DOES_NOT_EXIST, clauseAsJiraNamesIt } from '../../src/impact/change-delete';
import { impactOf } from '../../src/impact/engine';
import {
  DELETE_RULE_VERDICTS, NARROW_JQL_KEEP_NONE_VERDICT, NARROW_JQL_VERDICT, NARROW_VALIDATOR_VERDICTS, REMOVE_FS_JQL_VERDICT,
  REMOVE_FS_OTHER_RULE_VERDICTS, REMOVE_FS_VALIDATOR_VERDICT, RENAME_BOARD_BY_NAME_VERDICT, RENAME_JQL_BY_NAME_VERDICT,
} from '../../src/impact/verdicts';
import { BOARD, CONFIG, F, FILTER, P, REQUEST_TYPE, quillbrookSnapshot } from '../fixtures/snapshot';
import { QF, QS, quillbrookFieldSchemesSnapshot } from './fixtures-fs';
import { areaCounts, items } from './helpers';

describe('JQL: one item per JQL text', () => {
  const twice = () => {
    const s = quillbrookSnapshot();
    // "High severity bugs" also sorts by Severity
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: FILTER.highSeverityBugs, subId: null, fieldId: F.severity, form: 'ID', asWritten: 'cf[10050]', place: 'orderBy' });
    return s;
  };

  it('delete: the filter is listed once, its places joined, the headline counts objects', () => {
    const before = impactOf(quillbrookSnapshot(), F.severity, { kind: 'delete' });
    const r = impactOf(twice(), F.severity, { kind: 'delete' });
    expect(items(r, 'jql')).toHaveLength(4);
    expect(items(r, 'jql')[2]?.what).toBe('Filter "High severity bugs" names "Severity" by name in its where clause as Severity and by id in its ORDER BY as cf[10050]');
    expect(r.totals.BREAKS).toBe(before.totals.BREAKS);
  });

  it('rename: a text with a name reference breaks even when it also has an id reference', () => {
    const r = impactOf(twice(), F.severity, { kind: 'rename', newName: 'Impact level' });
    expect(items(r, 'jql').map((i) => `${i.effect} ${i.rule} ${i.objectId}`)).toEqual([
      `BREAKS F-01 ${FILTER.openSev1}`, `NONE F-02 ${FILTER.triageBoard}`, `BREAKS F-01 ${FILTER.highSeverityBugs}`, `BREAKS F-01 ${BOARD.incidentTriage}/10800`,
    ]);
  });

  it('hide and narrowContext: one item per JQL text (a text naming the field twice is one), and one per board built on such a filter', () => {
    const hide = impactOf(twice(), F.severity, { kind: 'hide', configId: CONFIG.itsIncident });
    expect(items(hide, 'jql').map((i) => `${i.objectKind} ${i.objectName}`)).toEqual([
      'filter Open Sev-1 incidents', 'filter Severity triage board', 'filter High severity bugs', 'quickFilter Sev-1 only (board "Incident triage")',
    ]);
    expect(items(hide, 'jql')[2]?.what).toBe('Filter "High severity bugs" names "Severity" by name in its where clause as Severity and by id in its ORDER BY as cf[10050]');
    expect(items(hide, 'boards').map((i) => i.objectName)).toEqual(['Incident triage', 'APPS bugs']);
    const narrow = impactOf(twice(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.ITS] });
    expect(items(narrow, 'jql')).toHaveLength(4);
    expect(items(narrow, 'boards').map((i) => `${i.effect} ${i.rule} ${i.objectId}`)).toEqual([`MAY_CHANGE F-20 ${BOARD.incidentTriage}`, `MAY_CHANGE F-20 ${BOARD.appsBugs}`]);
  });
});

describe("Jira's error quotes the clause as written", () => {
  it('ids stay as written, quoted names lose their JQL quotes', () => {
    expect(clauseAsJiraNamesIt('cf[10114]')).toBe('cf[10114]');
    expect(clauseAsJiraNamesIt('"Target release date"')).toBe('Target release date');
    expect(clauseAsJiraNamesIt('"Say \\"hi\\""')).toBe('Say "hi"');
    // the exact text strict validation gave, with its full stop (jira-behaviour-evidence E1, E4)
    expect(FIELD_DOES_NOT_EXIST('cf[10114]')).toBe("Jira's JQL validation reports \"Field 'cf[10114]' does not exist or you do not have permission to view it.\"");
  });

  it('a filter naming the field only by id is quoted by its id on delete', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'delete' });
    expect(items(r, 'jql')[1]?.consequence).toContain("Field 'cf[10050]' does not exist");
  });
});

describe('hide: a configuration no project uses', () => {
  it('one NONE item, no JQL row', () => {
    const s = quillbrookSnapshot();
    s.fieldConfigs.push({ id: '10499', name: 'Old unused configuration', isDefault: false });
    const r = impactOf(s, F.severity, { kind: 'hide', configId: '10499' });
    expect(areaCounts(r)).toEqual({ fieldConfigs: 1 });
    expect(items(r, 'fieldConfigs')[0]).toMatchObject({ effect: 'NONE', rule: 'F-10', projectKeys: [], consequence: 'No project uses this field configuration; nothing changes' });
    expect(r.headline).toBe('Hiding "Severity" in field configuration "Old unused configuration" breaks nothing the crawl can see.');
  });
});

describe('portal wording', () => {
  it('a request type with no request type group is not on the customer portal', () => {
    const s = quillbrookSnapshot();
    s.requestTypes[0]!.groupIds = [];
    const r = impactOf(s, F.severity, { kind: 'delete' });
    expect(items(r, 'portal')[0]?.what).toBe('Request type "Report an incident" in ITS has "Severity" on its request form as a required field (no request type group, so not shown on the customer portal)');
    expect(items(r, 'portal')[0]?.evidence).toBe('request form: required; work type 10010; no request type group');
  });

  it('delete: the form drops the field or its preset value; nothing claims requests fail', () => {
    const r = impactOf(quillbrookSnapshot(), F.customerImpact, { kind: 'delete' });
    expect(items(r, 'portal').map((i) => `${i.objectId} ${i.consequence}`)).toEqual([
      `${REQUEST_TYPE.securityConcern} The form drops its hidden preset value for the field; new requests no longer get it`,
    ]);
  });
});

describe('narrowContext keeping no project', () => {
  it('uses the keep-none verdict for its JQL item', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [] });
    // filter 10600 is `project = ITS AND ...`: its row names only ITS of the dropped projects
    const jql = items(r, 'jql')[0];
    expect(jql).toMatchObject({ effect: NARROW_JQL_KEEP_NONE_VERDICT.effect, rule: NARROW_JQL_KEEP_NONE_VERDICT.rule });
    expect(jql?.consequence).toBe(NARROW_JQL_KEEP_NONE_VERDICT.consequence('ITS', 'Severity'));
  });
});

describe('open verdicts are read from verdicts.ts', () => {
  it('every evaluator takes the effect, rule and sentence from its one entry', () => {
    const del = impactOf(quillbrookSnapshot(), F.severity, { kind: 'delete' });
    const [resolve, , triage] = items(del, 'workflows');
    expect(resolve).toMatchObject({ effect: DELETE_RULE_VERDICTS.requiredValidator.effect, rule: DELETE_RULE_VERDICTS.requiredValidator.rule, consequence: DELETE_RULE_VERDICTS.requiredValidator.consequence('"Resolve"', 'Severity', 'workflow "ITS incident workflow" is used in ITS') });
    expect(triage).toMatchObject({ effect: DELETE_RULE_VERDICTS.postFunction.effect, consequence: DELETE_RULE_VERDICTS.postFunction.consequence('"Triage"', 'Severity', 'workflow "APPS bug workflow" is used in APPS') });

    const narrow = impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.APPS, P.PAPI, P.PDASH] });
    expect(items(narrow, 'workflows').map((i) => i.effect)).toEqual([NARROW_VALIDATOR_VERDICTS.off.effect, NARROW_VALIDATOR_VERDICTS.unknown.effect]);
    // filter 10601 is `project in (ITS, APPS) AND ...`: of the dropped projects it covers only APPS
    expect(items(impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.ITS] }), 'jql')[1]?.consequence).toBe(NARROW_JQL_VERDICT.consequence('APPS', 'Severity'));

    const rename = impactOf(quillbrookSnapshot(), F.severity, { kind: 'rename', newName: 'X' });
    expect(items(rename, 'jql')[0]).toMatchObject({ effect: RENAME_JQL_BY_NAME_VERDICT.effect, rule: RENAME_JQL_BY_NAME_VERDICT.rule });
    expect(items(rename, 'boards')[1]).toMatchObject({ effect: RENAME_BOARD_BY_NAME_VERDICT.effect, rule: RENAME_BOARD_BY_NAME_VERDICT.rule });

    const remove = impactOf(quillbrookFieldSchemesSnapshot(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(items(remove, 'jql')[0]).toMatchObject({ effect: REMOVE_FS_JQL_VERDICT.effect, rule: REMOVE_FS_JQL_VERDICT.rule, consequence: REMOVE_FS_JQL_VERDICT.consequence('APPS') });
    const [startWork, reopen] = items(remove, 'workflows');
    expect(startWork).toMatchObject({ effect: REMOVE_FS_VALIDATOR_VERDICT.effect, consequence: REMOVE_FS_VALIDATOR_VERDICT.consequence('APPS', '"Start work"', '"Severity"') });
    expect(reopen).toMatchObject({ effect: REMOVE_FS_OTHER_RULE_VERDICTS.postFunction.effect, consequence: REMOVE_FS_OTHER_RULE_VERDICTS.postFunction.consequence('APPS', '"Reopen"', '', false, true, 'Update field') });
  });
});
