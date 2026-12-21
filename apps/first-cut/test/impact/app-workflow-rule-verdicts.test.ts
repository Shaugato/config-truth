// Workflow rules from another app (connect:*, forge:*, or a field found inside an app's JSON settings): the trash
// experiments tried only Jira's built-in rules (docs/jira-behaviour-evidence.md E4, E7), so a delete never gives such a
// rule the built-in BREAKS or quotes Jira's 422 as its answer; a rename never says the workflow editor shows the new
// name; and an app validator's rows name both ways it may go (stop checking, or refuse issues without a value).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import { isBuiltInRule } from '../../src/impact/rule-words';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot, WorkflowRuleRef } from '../../src/model/types';
import { QF, QS, QSCREEN, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const transition = (r: ImpactReport, id: string): ImpactItem => all(r).find((i) => i.objectKind === 'transition' && i.objectId === `${WORKFLOW}/${id}`)!;
const base = { workflowId: WORKFLOW, workflowName: 'Quillbrook incident workflow', ruleSubType: null, ignoreContext: null } as const;

/** The fixture plus app rules on Affected service: a Connect condition on Resolve and a remote post function on Reopen. */
function withAppRules(extra: WorkflowRuleRef[] = []): Snapshot {
  const s = fs();
  s.workflowRuleRefs = [
    ...s.workflowRuleRefs,
    { ...base, transitionId: '31', transitionName: 'Resolve', toStatusName: 'Done', ruleKind: 'condition', ruleType: 'connect:expression-condition', fieldId: QF.affectedService, path: 'parameters.config(JSON).expression', hasScreen: false, transitionScreenId: null },
    { ...base, transitionId: '41', transitionName: 'Reopen', toStatusName: 'To Do', ruleKind: 'postFunction', ruleType: 'connect:remote-workflow-function', fieldId: QF.affectedService, path: 'parameters.config(JSON).fieldId', hasScreen: false, transitionScreenId: null },
    ...extra,
  ];
  return s;
}

const appValidator = (fieldId: string): WorkflowRuleRef => ({
  ...base, transitionId: '21', transitionName: 'Start work', toStatusName: 'In Progress', ruleKind: 'validator', ruleType: 'forge:expression-validator', fieldId, path: 'parameters.config(JSON).expression', hasScreen: true, transitionScreenId: QSCREEN.incident,
});

describe('isBuiltInRule', () => {
  it("system rule keys and Jira's legacy types are built-in; app keys, vendor classes and JSON settings are not", () => {
    expect(isBuiltInRule({ ruleType: 'system:update-field', path: 'parameters.field' })).toBe(true);
    expect(isBuiltInRule({ ruleType: 'FieldRequiredValidator', path: 'configuration.fieldIds[0]' })).toBe(true);
    expect(isBuiltInRule({ ruleType: 'com.atlassian.jira.workflow.validator.FieldRequiredValidator', path: 'configuration.fieldIds[0]' })).toBe(true);
    expect(isBuiltInRule({ ruleType: 'connect:remote-workflow-function', path: 'parameters.config(JSON).fieldId' })).toBe(false);
    expect(isBuiltInRule({ ruleType: 'forge:expression-validator', path: 'parameters.expression' })).toBe(false);
    expect(isBuiltInRule({ ruleType: 'com.example.workflow.CopyFieldFunction', path: 'configuration.field' })).toBe(false);
    expect(isBuiltInRule({ ruleType: 'system:update-field', path: 'parameters.config(JSON).field' })).toBe(false);
  });
});

describe('delete: an app post function or condition is MAY_CHANGE, never the built-in BREAKS', () => {
  it('Affected service: the Connect condition on Resolve and the remote post function on Reopen', () => {
    const r = impactOf(withAppRules(), QF.affectedService, { kind: 'delete' });
    const resolve = transition(r, '31');
    const reopen = transition(r, '41');
    for (const row of [resolve, reopen]) {
      expect(row).toMatchObject({ area: 'workflows', effect: 'MAY_CHANGE', rule: 'F-09' });
      expect(row.consequence).not.toContain("We can't perform this action");
      expect(row.consequence).not.toContain('does not pass');
      expect(summaryFits(row.summary)).toBe(true);
    }
    expect(reopen.consequence).toBe('Whether transition "Reopen" fails while "Affected service" is in the trash was not tested for another app\'s post function (with a built-in Update field post function on a field in the trash, Jira refused the transition with a 422); workflow "Quillbrook incident workflow" is used in APPS, ITS');
    expect(reopen.summary).toBe('Reopen may fail while Affected service is in the trash (app rule, not tested)');
    expect(resolve.consequence).toBe('Whether transition "Resolve" is still offered while "Affected service" is in the trash was not tested for another app\'s condition (a built-in field-value condition on a field in the trash hid its transition; an app\'s condition may also pass when the field has no value); workflow "Quillbrook incident workflow" is used in APPS, ITS');
    expect(resolve.summary).toBe('Resolve may not be offered while Affected service is in the trash (app rule, not tested)');
    // the app rules add no BREAKS to the headline
    expect(all(r).filter((i) => i.area === 'workflows' && i.effect === 'BREAKS')).toEqual([]);
  });

  it('the built-in Reopen post function on Severity keeps its tested BREAKS and the 422', () => {
    const r = impactOf(withAppRules(), QF.severity, { kind: 'delete' });
    const reopen = transition(r, '41');
    expect(reopen.effect).toBe('BREAKS');
    expect(reopen.consequence).toContain("We can't perform this action");
  });

  it('a built-in required-field validator beside an app post function says whether the transition completes depends on the app rule, never that Jira lets it complete', () => {
    const extra: WorkflowRuleRef = { ...base, transitionId: '21', transitionName: 'Start work', toStatusName: 'In Progress', ruleKind: 'postFunction', ruleType: 'connect:remote-workflow-function', fieldId: QF.severity, path: 'parameters.config(JSON).fieldId', hasScreen: true, transitionScreenId: QSCREEN.incident };
    const r = impactOf(withAppRules([extra]), QF.severity, { kind: 'delete' });
    const start = transition(r, '21');
    expect(start.consequence).toContain('transition "Start work" no longer requires "Severity" through its built-in validator while the field is in the trash; whether it then completes depends on another app\'s post function on it, which was not tested');
    expect(start.consequence).not.toContain('Jira lets it complete');
    expect(start.summary).toBe('Start work may fail while Severity is in the trash (app rule, not tested)');
  });
});

describe('app validator: delete and removeFromFieldScheme name both ways it may go', () => {
  it('delete Customer impact: the Forge validator on Start work', () => {
    const r = impactOf(withAppRules([appValidator(QF.customerImpact)]), QF.customerImpact, { kind: 'delete' });
    const start = transition(r, '21');
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.consequence).toContain('Whether the validator on transition "Start work", another app\'s rule, stops checking "Customer impact" while the field is in the trash, or refuses the transition because the field has no value, was not tested');
    expect(start.summary).toBe('The validator on Start work may stop checking the field or refuse issues (not tested)');
    expect(summaryFits(start.summary)).toBe(true);
  });

  it('removeFromFieldScheme(35) for Customer impact: the Forge validator row names both directions', () => {
    const r = impactOf(withAppRules([appValidator(QF.customerImpact)]), QF.customerImpact, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const start = transition(r, '21');
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.consequence).toContain('whether the validator on transition "Start work", another app\'s rule, stops checking it there, or refuses the transition because the field has no value, was not tested');
    expect(start.summary).toContain('may stop checking the field or refuse issues');
    expect(summaryFits(start.summary)).toBe(true);
  });

  it('removeFromFieldScheme(35) for Affected service: the app post function and condition do not quote the trash as their own result', () => {
    const r = impactOf(withAppRules(), QF.affectedService, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    expect(transition(r, '41').consequence).toContain('what the post function on transition "Reopen", another app\'s rule, does there was not tested (with a built-in Update field post function on a field in the trash, Jira refused the transition with a 422)');
    expect(transition(r, '31').consequence).toContain('whether the condition on transition "Resolve", another app\'s rule, still passes there was not tested (a built-in field-value condition on a field in the trash hid its transition)');
  });
});

describe('rename: an app rule never says the workflow editor shows the new name', () => {
  it('Affected service: the Connect condition and the remote post function', () => {
    const r = impactOf(withAppRules(), QF.affectedService, { kind: 'rename', newName: 'Service' });
    for (const id of ['31', '41']) {
      const row = transition(r, id);
      expect(row.effect).toBe('COSMETIC');
      expect(row.consequence).toBe('The rule, from another app, names the field by id inside its own settings, so the rename does not change what it refers to; a name it shows or a message it gives may keep the old name');
      expect(row.consequence).not.toContain('the workflow editor shows the new name');
      expect(row.summary).toBe("Another app's rule names the field by id, it may still show the old name");
    }
  });

  it('a transition with a built-in rule and an app rule is summed up by what the app may keep', () => {
    const r = impactOf(withAppRules([appValidator(QF.severity)]), QF.severity, { kind: 'rename', newName: 'Priority level' });
    const start = transition(r, '21');
    expect(start.summary).toBe("Another app's rule names the field by id, it may still show the old name");
    expect(start.consequence).toContain('a custom error message on the validator that spells the field\'s name keeps the old name');
  });
});

describe('README', () => {
  it("the verdict table has the delete row for another app's rule, and the built-in rows say built-in", () => {
    const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
    expect(readme).toContain("| delete | workflows | another app's post function, condition or validator naming the field");
    expect(readme).toContain('| delete | workflows | built-in Update field post function');
    expect(readme).toContain('| delete | workflows | built-in field-value condition');
    expect(readme).toContain('| delete | workflows | built-in post function or condition of any other type naming the field');
  });
});
