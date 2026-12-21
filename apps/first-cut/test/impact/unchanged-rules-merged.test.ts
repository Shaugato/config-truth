// Make required / make optional in a field scheme: a rule on the field that the change leaves as it is gets a NONE row
// that says so in one clause. A transition with two such rules is one item (onePerObject says each "; " clause once),
// and each rule keeps its own outcome in it.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { WorkflowRuleRef } from '../../src/model/types';
import { QF, QS, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const transition = (r: ImpactReport, id: string): ImpactItem => r.groups.flatMap((g) => g.items).find((i) => i.objectKind === 'transition' && i.objectId === `${WORKFLOW}/${id}`)!;

describe('setRequiredInFieldScheme x two rules on one transition that work as before', () => {
  it('make required: another app\'s validator and a "Field changed" validator on Start work each keep their outcome', () => {
    const s = fs();
    const start = s.workflowRuleRefs.find((x) => x.transitionId === '21' && x.fieldId === QF.severity)!;
    const extra: WorkflowRuleRef[] = [
      { ...start, ruleKind: 'validator', ruleType: 'connect:remote-workflow-validator', path: 'parameters.config(JSON).fieldId', ruleSubType: null },
      { ...start, ruleKind: 'validator', ruleType: 'system:validate-field-value', ruleSubType: 'fieldChanged', path: 'parameters.fieldKey' },
    ];
    s.workflowRuleRefs = [...s.workflowRuleRefs, ...extra];
    const row = transition(impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), '21');
    // (the merged item lowers the first letter of a joined sentence, so the T is left out)
    const unchanged = (rule: string, does: string): string =>
      `ransition "Start work" in ITS has ${rule} that ${does} "Severity", and making the field required in the scheme does not change what that rule does`;
    expect(row.consequence).toContain(unchanged("another app's validator", 'names'));
    expect(row.consequence).toContain(unchanged('its "Field changed" validator', 'checks'));
    expect(row.consequence.endsWith('has its "Field changed" validator that checks "Severity"')).toBe(false);
  });

  it('make optional: a "Copy value from other field" post function and a "Check field value" condition on Reopen each keep their outcome', () => {
    const s = fs();
    const reopen = s.workflowRuleRefs.find((x) => x.transitionId === '41' && x.fieldId === QF.severity)!;
    s.workflowRuleRefs = [
      ...s.workflowRuleRefs.filter((x) => x !== reopen),
      { ...reopen, ruleKind: 'postFunction', ruleType: 'system:copy-value-from-other-field', ruleSubType: null, path: 'parameters.sourceFieldKey' },
      { ...reopen, ruleKind: 'condition', ruleType: 'system:check-field-value', ruleSubType: null, path: 'parameters.fieldId' },
    ];
    const row = transition(impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false }), '41');
    const clauses = row.consequence.split('; ').filter((c) => c.includes('has its'));
    expect(clauses.length).toBe(2);
    for (const c of clauses) expect(c).toContain(', and making the field optional in the scheme does not change what that rule does');
  });
});
