// Workflow rules beside a field going to the trash or leaving a field scheme. The trash test (docs/jira-behaviour-evidence.md
// E4) tried a built-in required-field validator, a built-in Update field post function and a built-in field-value
// condition: only those rule kinds are said to be "tested"; another app's rule or another built-in rule gets the
// untested note. A built-in required-field validator beside another rule never says Jira lets the transition complete,
// and a merged item says each clause of its consequence and evidence once.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import { trashedRuleNote } from '../../src/impact/verdicts';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot, WorkflowRuleRef } from '../../src/model/types';
import { QF, QS, QSCREEN, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const transition = (r: ImpactReport, id: string): ImpactItem => all(r).find((i) => i.objectKind === 'transition' && i.objectId === `${WORKFLOW}/${id}`)!;
const base = { workflowId: WORKFLOW, workflowName: 'Quillbrook incident workflow', ruleSubType: null, ignoreContext: null } as const;
const startWork = { ...base, transitionId: '21', transitionName: 'Start work', toStatusName: 'In Progress', hasScreen: true, transitionScreenId: QSCREEN.incident } as const;
const reopen = { ...base, transitionId: '41', transitionName: 'Reopen', toStatusName: 'To Do', hasScreen: false, transitionScreenId: null } as const;

const forgeValidator: WorkflowRuleRef = { ...startWork, ruleKind: 'validator', ruleType: 'forge:expression-validator', fieldId: QF.severity, path: 'parameters.config(JSON).expression' };
const fieldChanged: WorkflowRuleRef = { ...reopen, ruleKind: 'validator', ruleType: 'system:validate-field-value', ruleSubType: 'fieldChanged', fieldId: QF.severity, path: 'parameters.fieldKey' };

function withRules(...extra: WorkflowRuleRef[]): Snapshot {
  const s = fs();
  s.workflowRuleRefs = [...s.workflowRuleRefs, ...extra];
  return s;
}

describe('delete: the trash note names only the rule kinds the trash test tried', () => {
  it('trashedRuleNote: "tested for" the three built-in kinds, "not tested for" an app rule or a Field changed validator', () => {
    const s = fs();
    const required = s.workflowRuleRefs.find((r) => r.transitionId === '21')!;
    const update = s.workflowRuleRefs.find((r) => r.transitionId === '41')!;
    expect(trashedRuleNote(required)).toBe('tested for a built-in required-field validator: it keeps naming the field while the field is in the trash, and restoring the field brings the old behaviour back');
    expect(trashedRuleNote(update)).toMatch(/^tested for a built-in Update field post function: /);
    expect(trashedRuleNote({ ...reopen, ruleKind: 'condition', ruleType: 'system:check-field-value', fieldId: QF.severity, path: 'parameters.fieldId' })).toMatch(/^tested for a built-in field-value condition: /);
    expect(trashedRuleNote(forgeValidator)).toBe("not tested for another app's validator (Atlassian: a trashed field is removed from third-party apps that use it): the trash test tried only a built-in required-field validator, Update field post function and field-value condition, which kept naming the field while it was in the trash");
    expect(trashedRuleNote(fieldChanged)).toMatch(/^not tested for the "[^"]+" validator: the trash test tried only /);
  });

  it('the delete rows carry each rule\'s own note: Start work\'s app validator and Reopen\'s Field changed validator are not tested', () => {
    const r = impactOf(withRules(forgeValidator, fieldChanged), QF.severity, { kind: 'delete' });
    const start = transition(r, '21');
    const back = transition(r, '41');
    expect(start.evidence).toContain(trashedRuleNote(forgeValidator));
    expect(start.evidence).toContain('tested for a built-in required-field validator: it keeps naming the field');
    expect(back.evidence).toContain(trashedRuleNote(fieldChanged));
    expect(back.evidence).toContain('tested for a built-in Update field post function');
    // the tested note never sits on an untested rule's own evidence
    expect(trashedRuleNote(forgeValidator)).not.toMatch(/^tested/);
  });
});

describe('a built-in required-field validator beside another app\'s validator', () => {
  it('delete: whether the transition completes depends on the app validator, never "Jira lets it complete"', () => {
    const r = impactOf(withRules(forgeValidator), QF.severity, { kind: 'delete' });
    const start = transition(r, '21');
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.consequence).toContain('no longer requires "Severity" through its built-in validator while the field is in the trash; whether it then completes depends on another app\'s validator on it, which was not tested');
    expect(start.consequence).not.toContain('Jira lets it complete');
    expect(start.summary).not.toMatch(/stops requiring/);
    expect(summaryFits(start.summary)).toBe(true);
  });

  it('removeFromFieldScheme: the app validator counts as a rule beside, so the summary never says the transition stops requiring the field', () => {
    const r = impactOf(withRules(forgeValidator), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const start = transition(r, '21');
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.consequence).toContain('but what its other validator, another app\'s rule, on the field does there was not tested, so whether the transition then completes is not known');
    expect(start.summary).toBe('The validator on Start work may stop checking the field or refuse issues (not tested)');
    expect(start.summary).not.toMatch(/stops requiring/);
  });
});

describe('a merged item says each clause once', () => {
  it('removeFromScreen: Start work says the REST edit clause once', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    const start = transition(r, '21');
    expect(start.consequence.split('a REST edit can still set it first').length).toBe(2);
    expect(start.consequence).toMatch(/; a REST edit can still set it first in APPS \(Jira accepted a REST edit of a field on no screen that the project's field scheme required\), and may in ITS \(not tested for a field the project's field scheme leaves optional\)$/);
  });

  it('delete: Reopen\'s two rules say the screen and workflow scheme clauses once, and each its own trash note', () => {
    const r = impactOf(withRules(fieldChanged), QF.severity, { kind: 'delete' });
    const ev = transition(r, '41').evidence!;
    const parts = ev.split('; ');
    expect(parts.filter((p) => p === 'the transition shows no screen')).toHaveLength(1);
    expect(parts.filter((p) => p === 'workflow scheme "Quillbrook incident workflow scheme"')).toHaveLength(1);
    expect(parts.filter((p) => p.startsWith('tested for a built-in Update field post function'))).toHaveLength(1);
    expect(parts.filter((p) => p.startsWith('not tested for the '))).toHaveLength(1);
  });
});
