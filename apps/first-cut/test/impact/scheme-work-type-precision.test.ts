// Field-scheme sentences name only the work types they are true of: where a validator still requires a field the
// scheme gives only some work types, which work types stay required after a per-work-type "make optional", which work
// types a scheme that requires a field scheme-wide makes optional, and which rule each of two post functions on one
// transition is. Also the "Not covered" work-type/workflow line for required-flag changes that reach only some work
// types, and the public documents that state the same verdicts (README, docs/jira-behaviour-evidence.md).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { reachesSomeWorkTypes } from '../../src/impact/change-scheme';
import { fieldSummaries, impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { WORKFLOW_WORK_TYPES_LINE } from '../../src/impact/text';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { AutomationRef, Snapshot, WorkflowRuleRef } from '../../src/model/types';
import { QF, QS, WT, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { summaryFits } from '../../src/impact/summary';

const read = (p: string): string => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');
const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const PAPI_WF = 'd62bc821-9d00-44d2-bb2c-1fece882eb35';

/** A required-field validator on Story Points on PAPI's "Done" (Default Field Scheme gives Story Points only "Epic" and "Story"). */
function storyPointsValidator(): Snapshot {
  const s = fs();
  const v: WorkflowRuleRef = {
    workflowId: PAPI_WF, workflowName: 'Software Simplified Workflow for Project PAPI', transitionId: '31', transitionName: 'Done', toStatusName: 'Done',
    ruleKind: 'validator', ruleType: 'system:validate-field-value', ruleSubType: 'fieldRequired', fieldId: QF.storyPoints, path: 'parameters.fieldsRequired',
    hasScreen: false, transitionScreenId: null, ignoreContext: true,
  };
  s.workflowRuleRefs = [...s.workflowRuleRefs, v];
  return s;
}

describe('required-field validators: the public evidence doc agrees with the Verdict table (MAY_CHANGE, not BREAKS)', () => {
  it('the Claims table rows for the trash and for a field outside the scheme give the validator MAY_CHANGE F-09', () => {
    const doc = read('docs/jira-behaviour-evidence.md');
    const trash = doc.split('\n').find((l) => l.startsWith('| Trashed field and workflow rules |'))!;
    expect(trash).toContain('The required validator is MAY_CHANGE F-09, not BREAKS');
    expect(trash).toContain('A lost check that no user sees failing is not BREAKS');
    expect(trash).not.toContain('BREAKS stands, with three consequences');
    const outside = doc.split('\n').find((l) => l.startsWith('| Required-field validator for a field outside the project\'s scheme |'))!;
    expect(outside).toContain('MAY_CHANGE F-09 (reused)');
    expect(outside).not.toContain('Suggest BREAKS');
    // the README rule the doc cites
    expect(read('README.md')).toContain('nothing a user can see failing means not BREAKS');
  });

  it('the engine gives Start work MAY_CHANGE F-09 on delete and on removeFromFieldScheme', () => {
    for (const change of [{ kind: 'delete' } as const, { kind: 'removeFromFieldScheme', schemeId: QS.its } as const]) {
      const start = all(impactOf(fs(), QF.severity, change)).find((i) => i.objectId === `${WORKFLOW}/21`)!;
      expect(`${start.effect} ${start.rule}`).toBe('MAY_CHANGE F-09');
    }
  });
});

describe('the Fields page count of field schemes: each is a delete row, MAY_CHANGE when the scheme requires the field', () => {
  it('README, the engine comment and docs/field-schemes.md no longer say every counted scheme is a COSMETIC delete row', () => {
    for (const p of ['README.md', 'src/impact/engine.ts', 'docs/field-schemes.md']) {
      const text = read(p).replace(/\s*\n\s*(\/\/ )?/g, ' ');
      expect(text, p).not.toContain('each is a COSMETIC row in');
      expect(text, p).toContain('MAY_CHANGE when the scheme requires the field on a work type of a project that uses it');
    }
  });

  it('Severity: both counted schemes are delete rows, 36 (requires it in APPS) MAY_CHANGE and 35 COSMETIC', () => {
    const s = fs();
    const summary = fieldSummaries(s).find((x) => x.field.id === QF.severity)!;
    expect(summary.counts.fieldConfigs).toBe(2);
    const rows = all(impactOf(s, QF.severity, { kind: 'delete' })).filter((i) => i.objectKind === 'fieldScheme');
    expect(rows.map((i) => `${i.objectId} ${i.effect}`).sort()).toEqual([`${QS.its} COSMETIC`, `${QS.apps} MAY_CHANGE`]);
  });
});

describe('required-flag changes that reach only some work types list the work-type/workflow line', () => {
  /** Scheme 36 requires Customer impact only for "Task"; Reopen clears Customer impact (APPS and ITS workflow). */
  function customerImpactTaskOnly(): Snapshot {
    const s = fs();
    s.fieldSchemeItems = [...s.fieldSchemeItems!.filter((i) => !(i.schemeId === QS.apps && i.fieldId === QF.customerImpact)),
      { schemeId: QS.apps, fieldId: QF.customerImpact, isRequired: null, workTypeIds: [], workTypeRequired: [{ workTypeId: WT.task, isRequired: true }], canRemove: true, canChangeRequired: true }];
    const reopen = s.workflowRuleRefs.find((x) => x.transitionId === '41')!;
    s.workflowRuleRefs = [...s.workflowRuleRefs, { ...reopen, fieldId: QF.customerImpact }];
    return s;
  }

  it('make required while already required for "Task", and make optional while required only for "Task": both list the line', () => {
    for (const required of [true, false]) {
      const r = impactOf(customerImpactTaskOnly(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required });
      const reopen = all(r).find((i) => i.objectId === `${WORKFLOW}/41`)!;
      expect(reopen.consequence).toContain('which work type uses which workflow was not read');
      expect(r.notCovered, String(required)).toContain(WORKFLOW_WORK_TYPES_LINE);
    }
  });

  it('reachesSomeWorkTypes counts only the work types whose required flag changes', () => {
    const ix = buildIndex(customerImpactTaskOnly());
    expect(reachesSomeWorkTypes(ix, QF.customerImpact, QS.apps)).toBe(false);
    expect(reachesSomeWorkTypes(ix, QF.customerImpact, QS.apps, undefined, true)).toBe(true);
    expect(reachesSomeWorkTypes(ix, QF.customerImpact, QS.apps, undefined, false)).toBe(true);
  });

  it('a scheme-wide flip on a field with no per-work-type setting: no line', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    expect(r.notCovered).not.toContain(WORKFLOW_WORK_TYPES_LINE);
    const ix = buildIndex(fs());
    expect(reachesSomeWorkTypes(ix, QF.severity, QS.apps, undefined, false)).toBe(false);
  });
});

describe('README: removing every work type a field has keeps the work-type/workflow line when the scheme restricts the field', () => {
  it('the scheme row\'s Verdict table row says the line is left out only for a field on every work type', () => {
    const readme = read('README.md');
    expect(readme).not.toContain('and "Not covered" leaves out the work-type/workflow line;');
    expect(readme).toContain('"Not covered" leaves out the work-type/workflow line only when the scheme gives the field every work type and W covers every work type of the projects of S');
  });

  it('Story Points out of the Default Field Scheme for "Epic" and "Story" (all it has there): a whole removal, the line listed', () => {
    const r = impactOf(storyPointsValidator(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.epic, WT.story] });
    expect(all(r).find((i) => i.objectKind === 'fieldScheme')!.consequence).toContain('these are all the work types the field has');
    expect(r.notCovered).toContain(WORKFLOW_WORK_TYPES_LINE);
  });
});

describe('removeFromFieldScheme with work types on a field the scheme restricts: only the work types that keep it are named', () => {
  it('the validator row says it still requires the field on "Epic" issues, never "on other work types"', () => {
    const r = impactOf(storyPointsValidator(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.story] });
    const done = all(r).find((i) => i.objectId === `${PAPI_WF}/31`)!;
    expect(done.consequence).toContain('Transition "Done" in PAPI is expected to stop requiring "Story Points" on "Story" issues');
    expect(done.consequence).toContain('; on "Epic" issues it still requires it (which work type uses which workflow was not read)');
    expect(done.consequence).not.toContain('on other work types');
    expect(summaryFits(done.summary)).toBe(true);
  });

  it('a field on every work type keeps "on other work types it still requires it"', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug] });
    const start = all(r).find((i) => i.objectId === `${WORKFLOW}/21`)!;
    expect(start.consequence).toContain('; on other work types it still requires it (which work type uses which workflow was not read)');
  });

  it('an Edit issue action in PAPI says the field stays on "Epic" issues there', () => {
    const s = fs();
    const edit: AutomationRef = {
      ruleId: '0198-size-stories', ruleName: 'Size new stories', state: 'ENABLED', fieldId: QF.storyPoints, projectIds: ['10037'],
      componentKind: 'action', componentType: 'jira.issue.edit', form: 'ID', asWritten: QF.storyPoints, path: 'components[0].value.operations[0].field.value',
    };
    s.automation = { ...s.automation!, ruleCount: 2, ruleIds: [...s.automation!.ruleIds, edit.ruleId], refs: [...s.automation!.refs, edit] };
    const r = impactOf(s, QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.story] });
    const row = all(r).find((i) => i.area === 'automation' && i.objectId === edit.ruleId)!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toContain('the field stays on "Epic" issues there, and which work types the rule acts on was not read');
    expect(row.consequence).not.toContain('the other work types');
  });
});

describe('make optional for some work types: the clearing post function row names the work types that stay required', () => {
  it('scheme 36 requires Severity only for "Task" and "Bug"; optional for "Task": only "Bug" is said to stay required', () => {
    const s = fs();
    s.fieldSchemeItems = s.fieldSchemeItems!.map((i) => (i.fieldId === QF.severity && i.schemeId === QS.apps
      ? { ...i, isRequired: null, workTypeRequired: [{ workTypeId: WT.task, isRequired: true }, { workTypeId: WT.bug, isRequired: true }] } : i));
    const r = impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false, workTypeIds: [WT.task] });
    const reopen = all(r).find((i) => i.objectId === `${WORKFLOW}/41`)!;
    expect(reopen.consequence).toContain('so the "Task" issues it moves no longer lack a value the scheme requires; on "Bug" issues there the scheme still requires the field, so the "Bug" issues it moves still end up without a required value, as before');
    expect(reopen.consequence).not.toContain('on the other work types there');
    expect(reopen.summary).toBe('Reopen still clears Severity, which some work types no longer require');
  });

  it('scheme 36 requires Severity on every work type; optional for "Bug": "the other work types" stays', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false, workTypeIds: [WT.bug] });
    const reopen = all(r).find((i) => i.objectId === `${WORKFLOW}/41`)!;
    expect(reopen.consequence).toContain('on the other work types there the scheme still requires the field, so the issues of those work types it moves still end up without a required value, as before');
  });
});

describe('delete x a field scheme that requires the field scheme-wide but makes it optional for one work type', () => {
  it('the row names the exception, and its summary speaks of some creates', () => {
    const s = fs();
    s.fieldSchemeItems = s.fieldSchemeItems!.map((i) => (i.fieldId === QF.severity && i.schemeId === QS.apps ? { ...i, isRequired: true, workTypeRequired: [{ workTypeId: WT.task, isRequired: false }] } : i));
    const row = all(impactOf(s, QF.severity, { kind: 'delete' })).find((i) => i.objectKind === 'fieldScheme' && i.objectId === QS.apps)!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toContain('; it is required there on every work type except "Task"; whether Jira still refuses creates in APPS without it');
    expect(row.consequence).not.toContain('; it is required there; ');
    expect(row.summary).toBe('Some creates in APPS may still require Severity while it is in the trash (not tested)');
    expect(summaryFits(row.summary)).toBe(true);
  });

  it('a scheme requiring the field on every work type keeps "it is required there" and "Creates in APPS"', () => {
    const row = all(impactOf(fs(), QF.severity, { kind: 'delete' })).find((i) => i.objectKind === 'fieldScheme' && i.objectId === QS.apps)!;
    expect(row.consequence).toContain('; it is required there; whether Jira still refuses creates in APPS');
    expect(row.summary).toBe('Creates in APPS may still require Severity while it is in the trash (not tested)');
  });
});

describe('a transition item merged from two post functions: each sentence names its rule type', () => {
  it('Reopen\'s Update field post function and a "Copy value from other field" one each say which they are', () => {
    const s = fs();
    const reopen = s.workflowRuleRefs.find((x) => x.transitionId === '41')!;
    s.workflowRuleRefs = [...s.workflowRuleRefs, { ...reopen, ruleType: 'system:copy-value-from-other-field', ruleSubType: null, path: 'parameters.targetFieldKey' }];
    const row = all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its })).find((i) => i.objectId === `${WORKFLOW}/41`)!;
    expect(row.consequence).toContain('what the "Update field" post function on transition "Reopen" does there was not tested (with the field in the trash, Jira refused the transition)');
    expect(row.consequence).toContain('what the "Copy value from other field" post function on transition "Reopen" does there was not tested (with a built-in Update field post function on a field in the trash, Jira refused the transition with a 422)');
    expect(row.consequence).not.toContain('what the post function on transition');
  });

  it('another app\'s post function keeps "another app\'s rule" and no type', () => {
    const s = fs();
    const reopen = s.workflowRuleRefs.find((x) => x.transitionId === '41')!;
    s.workflowRuleRefs = s.workflowRuleRefs.map((x) => (x === reopen ? { ...x, ruleType: 'connect:example-app__set-field' } : x));
    const row = all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its })).find((i) => i.objectId === `${WORKFLOW}/41`)!;
    expect(row.consequence).toContain('what the post function on transition "Reopen", another app\'s rule, does there was not tested');
  });
});
