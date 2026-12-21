// Making a field required (or optional) in a field scheme, for every workflow rule on the field: a post function that
// may write an empty value into it (a "Copy value from other field" post function copying into it, another app's post
// function) is MAY_CHANGE F-26; a rule the change leaves as it is (a condition, a copy out of the field, an Update field
// post function on optional) gets a NONE row, so no rule on the field is left without a row.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot, WorkflowRuleRef } from '../../src/model/types';
import { QF, QS, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const transition = (r: ImpactReport, id: string): ImpactItem | undefined => all(r).find((i) => i.objectKind === 'transition' && i.objectId === `${WORKFLOW}/${id}`);
const on = (id: string, name: string) => ({ workflowId: WORKFLOW, workflowName: 'Quillbrook incident workflow', transitionId: id, transitionName: name, toStatusName: 'Done', ruleSubType: null, ignoreContext: null, hasScreen: false, transitionScreenId: null }) as const;

const copyInto: WorkflowRuleRef = { ...on('31', 'Resolve'), ruleKind: 'postFunction', ruleType: 'system:copy-value-from-other-field', fieldId: QF.severity, path: 'parameters.destinationFieldId' };
const copyFrom: WorkflowRuleRef = { ...on('71', 'Archive'), ruleKind: 'postFunction', ruleType: 'system:copy-value-from-other-field', fieldId: QF.severity, path: 'parameters.sourceFieldId' };
const appPostFunction: WorkflowRuleRef = { ...on('51', 'Escalate'), ruleKind: 'postFunction', ruleType: 'connect:remote-workflow-function', fieldId: QF.severity, path: 'parameters.config(JSON).fieldId' };
const condition: WorkflowRuleRef = { ...on('61', 'Hold'), ruleKind: 'condition', ruleType: 'system:check-field-value', fieldId: QF.severity, path: 'parameters.fieldId' };

function withRules(): Snapshot {
  const s = fs();
  s.workflowRuleRefs = [...s.workflowRuleRefs, copyInto, copyFrom, appPostFunction, condition];
  return s;
}

describe('setRequiredInFieldScheme(true): every rule on the field gets a row', () => {
  const r = impactOf(withRules(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });

  it('a "Copy value from other field" post function copying into the field: MAY_CHANGE F-26, if it copies an empty value', () => {
    const row = transition(r, '31')!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26', projectKeys: ['ITS'] });
    expect(row.consequence).toMatch(/^Transition "Resolve" in ITS has a "Copy value from other field" post function that copies a value into "Severity" \(the value comes from another field of each issue, and the transition was not run\): if the value it copies is empty, the issues it moves end up without a value the field scheme now requires/);
    expect(row.summary).toBe('If the post function on Resolve copies an empty value, some issues lack a required value');
  });

  it('another app\'s post function naming the field: MAY_CHANGE F-26, what it writes is not read', () => {
    const row = transition(r, '51')!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    expect(row.consequence).toMatch(/^Transition "Escalate" in ITS has another app's post function that names "Severity" \(what it writes into the field is not read, and the transition was not run\): if it leaves the field empty, /);
    expect(row.summary).toBe('If the post function on Escalate leaves Severity empty, issues lack a required value');
  });

  it('a field-value condition and a copy out of the field: NONE FS-01, the rule works as before', () => {
    const hold = transition(r, '61')!;
    expect(hold).toMatchObject({ effect: 'NONE', rule: 'FS-01' });
    expect(hold.consequence).toBe('Transition "Hold" in ITS has its "Check field value" condition that checks "Severity", and making the field required in the scheme does not change what that rule does');
    expect(hold.summary).toBe('Not affected: the condition on Hold works as before');
    const archive = transition(r, '71')!;
    expect(archive).toMatchObject({ effect: 'NONE', rule: 'FS-01' });
    expect(archive.consequence).toContain('copies a value from "Severity", and making the field required in the scheme does not change what that rule does');
  });

  it('every summary keeps to the contract', () => {
    for (const i of all(r)) expect(summaryFits(i.summary)).toBe(true);
  });
});

describe('setRequiredInFieldScheme(false): the rules the change leaves alone get a NONE row too', () => {
  it('on the scheme that requires Severity: the condition, the copies and the app post function are NONE FS-02', () => {
    const s = withRules();
    const r = impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    for (const id of ['31', '51', '61', '71']) {
      const row = transition(r, id);
      expect(row, id).toBeDefined();
      expect(row).toMatchObject({ effect: 'NONE', rule: 'FS-02' });
      expect(row!.consequence).toContain('making the field optional in the scheme does not change what that rule does');
    }
  });
});
