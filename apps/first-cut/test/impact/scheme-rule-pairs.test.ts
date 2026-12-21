// Field-scheme changes and the workflow rules on the field: a post function the crawl recorded as clearing the field
// when the field becomes optional, and a required-field validator beside a post function or condition on the same
// transition when the field leaves the scheme.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot, WorkflowRuleRef } from '../../src/model/types';
import { QF, QS, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const transition = (r: ImpactReport, id: string): ImpactItem | undefined => items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/${id}`);

describe('setRequiredInFieldScheme (false): a post function that clears the field', () => {
  it('Reopen clears Severity: a NONE FS-02 row that says the field is no longer required there', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    const reopen = transition(r, '41')!;
    expect(reopen).toMatchObject({ effect: 'NONE', rule: 'FS-02', projectKeys: ['APPS'] });
    expect(reopen.consequence).toBe('Transition "Reopen" in APPS has a post function that clears "Severity" (it sets the field to empty; the transition was not run): the field scheme no longer requires the field there, so the issues it moves no longer lack a value the scheme requires');
    expect(reopen.summary).toBe('Reopen still clears Severity, which the field scheme no longer requires');
    expect(r.headline).toBe('Making "Severity" optional in field scheme "Quillbrook Apps field scheme" breaks nothing the crawl can see.');
  });

  it('with work types named, the sentence names them and says which work type uses which workflow was not read', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false, workTypeIds: [WT.bug] });
    expect(transition(r, '41')?.consequence).toContain('the field scheme no longer requires the field there on "Bug" issues (which work type uses which workflow was not read)');
  });

  it('a post function that sets the field (not recorded as clearing it) gets no such row: only the NONE row of a rule the change leaves as it is', () => {
    const s = fs();
    s.workflowRuleRefs = s.workflowRuleRefs.map((x) => (x.transitionId === '41' ? { ...x, ruleSubType: 'setsField' } : x));
    const row = transition(impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false }), '41');
    expect(row).toMatchObject({ effect: 'NONE', rule: 'FS-02' });
    expect(row?.consequence).toBe('Transition "Reopen" in APPS has its "Update field" post function that sets "Severity", and making the field optional in the scheme does not change what that rule does');
    expect(row?.consequence).not.toContain('clears');
  });

  it('README lists the row', () => {
    expect(read('README.md')).toContain('| setRequiredInFieldScheme (false) | workflows | post function the crawl recorded as clearing the field');
  });
});

/** Start work (21) also gets a post function (or condition) on Severity, beside its required-field validator. */
function besideStartWork(kind: 'postFunction' | 'condition'): Snapshot {
  const s = fs();
  const validator = s.workflowRuleRefs.find((x) => x.transitionId === '21')!;
  const other: WorkflowRuleRef = kind === 'postFunction'
    ? { ...validator, ruleKind: 'postFunction', ruleType: 'system:update-field', ruleSubType: 'setsField', path: 'transitions[1].actions[0]' }
    : { ...validator, ruleKind: 'condition', ruleType: 'system:check-field-value', ruleSubType: null, path: 'transitions[1].conditions[0]' };
  s.workflowRuleRefs.push(other);
  return s;
}

describe('removeFromFieldScheme: a required-field validator beside a post function or condition on the field', () => {
  it('beside a post function: one MAY_CHANGE item on the post function\'s summary, never "stops requiring"', () => {
    const r = impactOf(besideStartWork('postFunction'), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const start = transition(r, '21')!;
    expect(start).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09', projectKeys: ['APPS'] });
    expect(start.summary).toBe('Start work may fail in APPS once the field leaves (not tested)');
    expect(start.summary).not.toMatch(/stops requiring/);
    expect(start.consequence).toContain('transition "Start work" in APPS no longer requires "Severity" through its validator (Jira skips a field the project\'s field scheme does not hold, whatever ignoreContext says), but what its post function on the field does there was not tested, so whether the transition then completes is not known');
    // the transition's item opens on what may stop it
    const opens = start.consequence.indexOf('what the "Update field" post function on transition "Start work" does there was not tested');
    expect(opens).toBeGreaterThanOrEqual(0);
    expect(opens).toBeLessThan(start.consequence.indexOf('through its validator'));
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });

  it('beside a condition: the summary says it may stop being offered, and the validator sentence says whether it is offered is not known', () => {
    const start = transition(impactOf(besideStartWork('condition'), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), '21')!;
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.summary).toBe('Start work may stop being offered in APPS once the field leaves (not tested)');
    expect(start.consequence).toContain('but what its condition on the field does there was not tested, so whether the transition is still offered is not known');
  });

  it('the control: a validator alone keeps its own sentence and summary', () => {
    const start = transition(impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), '21')!;
    expect(start.consequence).not.toContain('through its validator');
    expect(start.summary).toMatch(/stops requiring/);
  });

  it('README says so', () => {
    expect(read('README.md')).toContain('never that it goes through without a value, and the transition\'s one item opens on the post function\'s row and keeps its summary');
  });
});
