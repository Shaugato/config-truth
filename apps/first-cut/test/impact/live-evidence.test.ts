// One test per verdict that the controlled writes on the test site settled or bounded (docs/jira-behaviour-evidence.md). Each
// describe names the evidence section; the sentences are checked word for word where they quote Jira.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { trashedRuleNote } from '../../src/impact/verdicts';
import { BOARD, F, FILTER, P, quillbrookSnapshot } from '../fixtures/snapshot';
import { QF, QP, QS, QSCREEN, WORKFLOW, quillbrookFieldSchemesSnapshot } from './fixtures-fs';
import { effects, items } from './helpers';

const fs = quillbrookFieldSchemesSnapshot;
const unknown = (clause: string): string => `"Field '${clause}' does not exist or you do not have permission to view it."`;

describe('E4/E7: deleting a field (trash) and the workflow rules that name it', () => {
  const report = impactOf(quillbrookSnapshot(), F.severity, { kind: 'delete' });

  it('a required-field validator stops checking: MAY_CHANGE, not BREAKS (204 without a value where the control gave 400)', () => {
    const resolve = items(report, 'workflows').find((i) => i.objectId === 'its-incident/31');
    expect(resolve).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09' });
    expect(resolve?.consequence).toBe('Transition "Resolve" no longer requires "Severity" while the field is in the trash: Jira lets it complete without a value; workflow "ITS incident workflow" is used in ITS');
  });

  it("a post function makes the transition fail: BREAKS with Jira's 422 text (refutes an earlier 'COSMETIC' proposal)", () => {
    const triage = items(report, 'workflows').find((i) => i.objectId === 'apps-bug/21');
    expect(triage).toMatchObject({ effect: 'BREAKS', rule: 'F-09' });
    expect(triage?.consequence).toBe('Transition "Triage" fails while the field is in the trash: Jira answers with a 422, "We can\'t perform this action because a rule in this work item\'s workflow references the Severity field, which is in the trash. Ask your Jira admin to restore the field or remove the rule from the workflow." (the wording Jira gave when a post function named a different field in the trash); workflow "APPS bug workflow" is used in APPS');
  });

  it('a condition hides its transition: BREAKS', () => {
    const r = impactOf(quillbrookSnapshot(), F.customerImpact, { kind: 'delete' });
    const release = items(r, 'workflows').find((i) => i.objectId === 'papi-release/11');
    expect(release).toMatchObject({ effect: 'BREAKS', rule: 'F-09' });
    expect(release?.consequence).toBe('Transition "Release" is no longer offered while the field is in the trash: its condition on "Customer impact" does not pass; workflow "PAPI release workflow" is used in PAPI');
  });

  it('another validator type was not tested: MAY_CHANGE that says so', () => {
    const s = quillbrookSnapshot();
    s.workflowRuleRefs.push({ ...s.workflowRuleRefs[0]!, transitionId: '51', transitionName: 'Close', ruleType: 'FieldChangedValidator' });
    const close = items(impactOf(s, F.severity, { kind: 'delete' }), 'workflows').find((i) => i.objectId === 'its-incident/51');
    expect(close).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09' });
    expect(close?.consequence).toContain('was not tested (a required-field validator stopped checking it)');
  });

  it("the rules keep naming the field while it is in the trash: the evidence carries the observation for the rules tried, not Atlassian's removal note", () => {
    const rows = items(report, 'workflows');
    for (const ref of quillbrookSnapshot().workflowRuleRefs.filter((r) => r.fieldId === F.severity)) {
      const item = rows.find((i) => i.objectId === `${ref.workflowId}/${ref.transitionId}`);
      expect(item?.evidence).toContain(trashedRuleNote(ref));
      expect(item?.evidence).not.toContain('Atlassian:');
    }
  });
});

describe('E4: deleting a field and the JQL that names it, by form', () => {
  const report = impactOf(quillbrookSnapshot(), F.severity, { kind: 'delete' });

  it("by name: BREAKS; Jira's error quotes the name as written, with its full stop; search returns no issues", () => {
    const openSev1 = items(report, 'jql').find((i) => i.objectId === FILTER.openSev1);
    expect(openSev1).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(openSev1?.consequence).toContain(`Jira's JQL validation reports ${unknown('Severity')}`);
    expect(openSev1?.consequence).toContain('search by that name returns no issues');
  });

  it('by cf[N]: still BREAKS (validation fails, quoting cf[N]); a value clause still matched in the 30 s after the trash, nothing later', () => {
    // the fixture's triage filter uses `cf[10050] is not EMPTY`, which E4 never tried: give it a value clause here
    const s = quillbrookSnapshot();
    s.filters.find((f) => f.id === FILTER.triageBoard)!.jql = 'project in (ITS, APPS) AND cf[10050] ~ "Sev*" ORDER BY Rank ASC';
    const triage = items(impactOf(s, F.severity, { kind: 'delete' }), 'jql').find((i) => i.objectId === FILTER.triageBoard);
    expect(triage).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(triage?.consequence).toContain(unknown('cf[10050]'));
    expect(triage?.consequence).toContain('a "~" clause by cf[N] still returned the stored values in the 30 s after the trash, so the results may look unchanged at first; on fields in the trash for a month, every cf[N] clause tried matched no issue, "is EMPTY" included, so later the issues it matched through the field may drop out');
  });

  it('by cf[N] only as `is not EMPTY`: still BREAKS; the sentence says that clause was not tested on a trashed field', () => {
    const triage = items(report, 'jql').find((i) => i.objectId === FILTER.triageBoard);
    expect(triage).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(triage?.consequence).toContain('whether its "is not EMPTY" clause by cf[N] still matches the stored values while the field is in the trash was not tested (a "~" clause by cf[N] still returned the stored values in the 30 s after the trash; on fields in the trash for a month, every cf[N] clause tried matched no issue, "is EMPTY" included), so the issues it matches through that clause may still come back or drop out');
  });

  it('a board on a by-name filter empties (BREAKS); on a cf[N] filter it may look unchanged (MAY_CHANGE)', () => {
    expect(items(report, 'boards').map((i) => `${i.effect} ${i.objectId}`)).toEqual([`MAY_CHANGE ${BOARD.incidentTriage}`, `BREAKS ${BOARD.appsBugs}`]);
    expect(items(report, 'boards')[1]?.consequence).toContain('so the board shows none');
  });

  it('values: search by cf[N] still found them; screens and field schemes return on restore', () => {
    expect(items(report, 'data')[0]?.consequence).toContain('(a "~" clause by cf[N] still returned the stored values in the 30 s after the trash; on fields in the trash for a month, every cf[N] clause tried matched no issue, "is EMPTY" included)');
    expect(items(report, 'screens')[0]?.consequence).toBe('The field leaves the screen while it is in the trash; restoring it puts it back');
    const scheme = items(impactOf(fs(), QF.severity, { kind: 'delete' }), 'fieldSchemes')[0];
    expect(scheme).toMatchObject({ effect: 'COSMETIC', rule: 'F-10' });
    expect(scheme?.consequence).toContain('keeps listing the field while it is in the trash (Jira\'s API lists no allowed operations for that entry meanwhile), and restoring the field brings its place back as it was');
  });
});

describe('E1: renaming a field and the saved JQL that names it', () => {
  it('BREAKS F-01: the JQL keeps the old name and fails validation at once, but the sentence does not claim it fails at once', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'rename', newName: 'Incident severity' });
    const first = items(r, 'jql')[0];
    expect(first).toMatchObject({ effect: 'BREAKS', rule: 'F-01' });
    expect(first?.consequence).toContain(`The JQL still says the old name, and Jira's JQL validation reports ${unknown('Severity')}`);
    expect(first?.consequence).toContain('results may look unchanged for a while');
    expect(items(r, 'boards').find((i) => i.objectId === BOARD.appsBugs)?.consequence).toContain('the board may keep showing its issues for a while');
  });

  it('cf[N] stays NONE F-02 (it parsed clean after the rename)', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'rename', newName: 'Incident severity' });
    expect(items(r, 'jql').find((i) => i.objectId === FILTER.triageBoard)).toMatchObject({ effect: 'NONE', rule: 'F-02' });
  });

  it('a name only in ORDER BY: the sort error is likely but untested for an old name (MAY_CHANGE), the where clause is unaffected; a board on it may change', () => {
    const s = quillbrookSnapshot();
    const ref = s.jqlFieldRefs.find((x) => x.sourceId === FILTER.highSeverityBugs && x.fieldId === F.severity)!;
    ref.place = 'orderBy';
    const r = impactOf(s, F.severity, { kind: 'rename', newName: 'Incident severity' });
    // P1 (read-only probe): Jira's error for an ORDER BY field it cannot use is the sort error, and search keeps the issues;
    // P1 saw it for a trashed and a never-existing field only, so for an old name it is "likely" (README: MAY_CHANGE)
    const jql = items(r, 'jql').find((i) => i.objectId === FILTER.highSeverityBugs);
    expect(jql).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-01' });
    expect(jql?.consequence).toContain(`Jira's JQL validation likely reports "Not able to sort using field 'Severity'." (seen for a trashed and a never-existing field; sorting by a renamed field's old name was not tested)`);
    // the test moves the only where-clause row to ORDER BY, so the where clause names the field nowhere
    expect(jql?.consequence).toContain('the where clause does not name the field, so the same issues come back');
    expect(effects(r, 'boards')).toEqual(['NONE F-02', 'MAY_CHANGE F-01']);
    expect(items(r, 'boards')[1]?.consequence).toContain(`likely reports "Not able to sort using field 'Severity'."`);
  });
});

describe('E2/E2d/E3: removing a field from a field scheme', () => {
  it('E2: while another live project\'s scheme holds it, the JQL stays valid and keeps matching: NONE', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(effects(r, 'jql')).toEqual(['NONE F-29', 'NONE F-29']);
  });

  it(`E3: after the last scheme with a live project, JQL validation fails by name and by cf[N]: BREAKS with Jira's text`, () => {
    const s = fs();
    s.fieldSchemes[3] = { ...s.fieldSchemes[3]!, fieldIds: s.fieldSchemes[3]!.fieldIds.filter((f) => f !== QF.severity) };
    const jql = items(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), 'jql');
    expect(jql.map((i) => i.effect)).toEqual(['BREAKS', 'BREAKS']);
    expect(jql[0]?.consequence).toContain(unknown('Severity'));
    expect(jql[1]?.consequence).toContain(unknown('cf[10114]'));
  });

  it('E2/E3: a required-field validator stops checking whatever ignoreContext says: MAY_CHANGE "no longer requires"', () => {
    for (const flag of [true, false]) {
      const s = fs();
      s.workflowRuleRefs[0] = { ...s.workflowRuleRefs[0]!, ignoreContext: flag };
      const startWork = items(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), 'workflows')[0];
      expect(startWork).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09', objectId: `${WORKFLOW}/21` });
      expect(startWork?.consequence).toBe('Transition "Start work" in APPS no longer requires "Severity": Jira skips a field the project\'s field scheme does not hold, whatever ignoreContext says');
    }
  });

  it('E2: stored values come back when the field is added back', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(items(r, 'data')[0]).toMatchObject({ effect: 'BREAKS', rule: 'F-11' });
    expect(items(r, 'data')[0]?.consequence).toContain('adding it back brings every value back');
  });

  it("E2: a scoped Edit/Create action breaks with Jira's REST refusal", () => {
    const s = fs();
    s.automation!.refs.push({ ruleId: 'r2', ruleName: 'Copy severity', state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.edit', fieldId: QF.severity, form: 'ID', asWritten: 'customfield_10114', path: 'components[0].value', projectIds: [QP.APPS] });
    const scoped = items(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), 'automation').find((i) => i.objectId === 'r2');
    expect(scoped).toMatchObject({ effect: 'BREAKS', rule: 'F-21' });
    expect(scoped?.consequence).toContain('"Field \'customfield_10114\' cannot be set. It is not on the appropriate screen, or unknown."');
  });
});

describe('E5: a field required in the scheme', () => {
  it('a create screen without it: BREAKS F-26 quoting Jira\'s refusal; createmeta omits it', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    const papi = items(r, 'screens')[0];
    expect(papi).toMatchObject({ effect: 'BREAKS', rule: 'F-26', objectId: QP.PAPI });
    expect(papi?.consequence).toContain('Jira refuses to create issues in PAPI without "Target release date" ("Target release date is required.", the wording Jira gave when a REST create left out a different required field)');
    expect(papi?.consequence).toContain("integrations that read Jira's create metadata are not told about it");
  });

  it('existing issues without a value: a REST edit of other fields and a screenless transition still pass (data stays MAY_CHANGE)', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    expect(items(r, 'data')[0]).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    expect(items(r, 'data')[0]?.consequence).toContain('are not blocked by an API edit of other fields or by a transition without a screen');
  });

  it('removeFromScreen of a required field from the create screen quotes the same refusal', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    expect(items(r, 'screens').find((i) => i.rule === 'F-26')?.consequence).toContain('Jira refuses to create issues in APPS without "Severity" ("Severity is required.", the wording Jira gave when a REST create left out a different required field)');
  });

  it('screens do not gate REST writes on a field-schemes site: the F-31 action row stays MAY_CHANGE and says so', () => {
    const s = fs();
    s.automation!.refs.push({ ruleId: 'r2', ruleName: 'Copy severity', state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.edit', fieldId: QF.severity, form: 'ID', asWritten: 'customfield_10114', path: 'components[0].value', projectIds: [QP.APPS] });
    const action = items(impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), 'automation').find((i) => i.objectId === 'r2');
    expect(action).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-31' });
    expect(action?.consequence).toContain("a REST edit still set a field that was on no screen when the project's field scheme required it; an optional one was not tried (an automation rule was not run)");
  });
});

describe("narrowContext (field-configuration sites; Jira's REST docs, and E3 as the nearest observation)", () => {
  it('ignoreContext on: the validator skips the field, so it no longer requires it: MAY_CHANGE, not COSMETIC', () => {
    const s = quillbrookSnapshot();
    s.workflowRuleRefs[0]!.ignoreContext = true;
    const resolve = items(impactOf(s, F.severity, { kind: 'narrowContext', keepProjectIds: [P.APPS, P.PAPI, P.PDASH] }), 'workflows')[0];
    expect(resolve).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09' });
    expect(resolve?.consequence).toContain('no longer requires "Severity" in ITS');
  });

  it('keeping no project no longer claims "The JQL stays valid"; it says what was not tested and quotes the field-schemes result', () => {
    const jql = items(impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [] }), 'jql')[0];
    expect(jql).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-20' });
    expect(jql?.consequence).not.toContain('stays valid');
    expect(jql?.consequence).toContain('whether Jira still accepts JQL on a field with no context was not tested');
    expect(jql?.consequence).toContain(unknown('Severity'));
  });
});
