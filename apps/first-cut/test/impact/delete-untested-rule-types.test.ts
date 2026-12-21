// Delete puts the field in the trash. The trash test tried only three of Jira's own rule types: the required-field
// validator, the Update field post function and the field-value condition (docs/jira-behaviour-evidence.md E4, E7).
// Any other built-in post function or condition (such as "Copy value from other field") is said only as possible
// (MAY_CHANGE, "not tested"), never
// as a tested 422 or hidden transition, and it never makes a required-field validator beside it say the transition
// still does not complete.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { DELETE_RULE_VERDICTS, ruleCaseOf } from '../../src/impact/verdicts';
import type { WorkflowRuleRef } from '../../src/model/types';
import { QF, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const transition = (r: ImpactReport, id: string): ImpactItem => all(r).find((i) => i.objectKind === 'transition' && i.objectId === `${WORKFLOW}/${id}`)!;

/** A rule on Severity, copied from the fixture's Reopen post function with these changes. */
function ruleOn(s: ReturnType<typeof fs>, change: Partial<WorkflowRuleRef>): WorkflowRuleRef {
  const base = s.workflowRuleRefs.find((x) => x.transitionId === '41' && x.fieldId === QF.severity)!;
  return { ...base, ruleSubType: null, ...change };
}

const copyValue: Partial<WorkflowRuleRef> = { ruleKind: 'postFunction', ruleType: 'system:copy-value-from-other-field', path: 'parameters.sourceFieldKey' };

describe('ruleCaseOf: built-in rule types the trash test did not try', () => {
  it('"Copy value from other field" is an untested post function; Update field stays the tested one', () => {
    const s = fs();
    expect(ruleCaseOf(ruleOn(s, copyValue))).toBe('untestedPostFunction');
    expect(ruleCaseOf(ruleOn(s, { ruleKind: 'postFunction', ruleType: 'system:update-field', path: 'parameters.field' }))).toBe('postFunction');
  });

  it('a built-in condition other than the field-value condition is untested; the field-value condition stays tested', () => {
    const s = fs();
    expect(ruleCaseOf(ruleOn(s, { ruleKind: 'condition', ruleType: 'system:restrict-issue-transition', path: 'parameters.fieldKey' }))).toBe('untestedCondition');
    expect(ruleCaseOf(ruleOn(s, { ruleKind: 'condition', ruleType: 'system:check-field-value', path: 'parameters.fieldId' }))).toBe('condition');
  });
});

describe('delete x a built-in post function of a type the trash test did not try', () => {
  it('"Copy value from other field" on Archive: MAY_CHANGE "may fail", never "fails ... 422", and its evidence says not tested', () => {
    const s = fs();
    s.workflowRuleRefs = [...s.workflowRuleRefs, ruleOn(s, { ...copyValue, transitionId: '71', transitionName: 'Archive' })];
    const row = transition(impactOf(s, QF.severity, { kind: 'delete' }), '71');
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09' });
    expect(row.summary).toBe('Archive may fail while Severity is in the trash (rule type not tested)');
    expect(row.consequence).toMatch(/^Whether transition "Archive" fails while "Severity" is in the trash was not tested for this type of built-in post function/);
    expect(row.consequence).not.toContain('Jira answers with a 422');
    expect(row.evidence).toContain('not tested for the "Copy value from other field" post function');
  });

  it('beside the required-field validator on Start work: the validator defers to it, never "makes it fail"', () => {
    const s = fs();
    s.workflowRuleRefs = [...s.workflowRuleRefs, ruleOn(s, { ...copyValue, transitionId: '21', transitionName: 'Start work' })];
    const row = transition(impactOf(s, QF.severity, { kind: 'delete' }), '21');
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).not.toContain('its post function on the field makes it fail');
    expect(row.consequence).toContain('whether it then completes depends on its "Copy value from other field" post function on it, which was not tested');
    expect(row.summary).toBe(DELETE_RULE_VERDICTS.untestedPostFunction.summary('Start work', 'Severity'));
  });

  it('a built-in condition of another type: MAY_CHANGE "may not be offered", never "is no longer offered"', () => {
    const s = fs();
    s.workflowRuleRefs = [...s.workflowRuleRefs, ruleOn(s, { ruleKind: 'condition', ruleType: 'system:restrict-issue-transition', path: 'parameters.fieldKey', transitionId: '71', transitionName: 'Archive' })];
    const row = transition(impactOf(s, QF.severity, { kind: 'delete' }), '71');
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09' });
    expect(row.summary).toBe('Archive may not be offered while Severity is in the trash (rule type not tested)');
    expect(row.consequence).not.toContain('is no longer offered');
  });

  it('the tested Update field post function keeps its BREAKS row', () => {
    const row = transition(impactOf(fs(), QF.severity, { kind: 'delete' }), '41');
    expect(row).toMatchObject({ effect: 'BREAKS', rule: 'F-09' });
    expect(row.consequence).toContain('Jira answers with a 422');
  });
});
