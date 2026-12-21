// delete: a workflow that lists a project the app can see, where the field is not available, and also a project the
// app cannot see whose field scheme may hold the field. The rows say what holds in the visible project and what follows
// if the hidden one is live, never NONE for the whole workflow.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, QS, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const transition = (r: ImpactReport, id: string): ImpactItem => items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/${id}`)!;
const HIDDEN_KNOWN = 'workflow "Quillbrook incident workflow" is used in PAPI and also lists HIDDEN (10099), which the app cannot see: Jira lists it on a field scheme as not deleted (see Not covered), but it may be archived, so whether it is live is not known';

/** The Quillbrook workflow lists PAPI (no Severity there) and HIDDEN (10099), warned under field scheme `schemeId`. */
function papiAndHidden(schemeId: string, schemeName: string): Snapshot {
  const s = fs();
  s.workflows = s.workflows.map((w) => (w.id === WORKFLOW ? { ...w, projectIds: [QP.PAPI, '10099'] } : w));
  s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: schemeId, name: schemeName }, '10099', 'HIDDEN')];
  return s;
}

describe('delete: PAPI without the field, HIDDEN (10099) on a field scheme that holds it', () => {
  const r = impactOf(papiAndHidden(QS.apps, 'Quillbrook Apps field scheme'), QF.severity, { kind: 'delete' });

  it('the validator on Start work is MAY_CHANGE: nothing changes in PAPI; if HIDDEN is live, it no longer requires the field', () => {
    const start = transition(r, '21');
    expect(start).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09', projectKeys: ['PAPI'] });
    expect(start.consequence).toBe(`In PAPI, where the field is not available, the validator already lets the transition through without a value (seen when a field was outside the project's field scheme, whatever ignoreContext says), so nothing changes for this validator there; if HIDDEN (10099) is live, transition "Start work" no longer requires "Severity" while the field is in the trash: Jira lets it complete without a value; ${HIDDEN_KNOWN}`);
    expect(start.summary).toBe('Start work may stop requiring Severity while it is in the trash (project not visible)');
  });

  it('the post function on Reopen keeps the not-tested sentence for PAPI and adds the 422 if HIDDEN is live', () => {
    const reopen = transition(r, '41');
    expect(reopen.effect).toBe('MAY_CHANGE');
    expect(reopen.consequence).toContain('in PAPI, where the field is not available, whether it fails was not tested');
    expect(reopen.consequence).toContain('; if HIDDEN (10099) is live, transition "Reopen" fails while the field is in the trash: Jira answers with a 422');
    expect(reopen.summary).toBe('Reopen may fail while Severity is in the trash (project not visible)');
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });

  it('a validator beside that post function is not said to let the transition through: the stop holds if HIDDEN is live', () => {
    const s = papiAndHidden(QS.apps, 'Quillbrook Apps field scheme');
    const validator = s.workflowRuleRefs.find((x) => x.transitionId === '21')!;
    s.workflowRuleRefs.push({ ...validator, ruleKind: 'postFunction', ruleType: 'system:update-field', ruleSubType: 'setsField', path: 'transitions[1].actions[0]' });
    const start = transition(impactOf(s, QF.severity, { kind: 'delete' }), '21');
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.consequence).not.toContain('Jira lets it complete without a value');
  });
});

describe('the control: HIDDEN (10099) only on a field scheme that does not hold the field', () => {
  it('the validator stays NONE and names PAPI only', () => {
    const r = impactOf(papiAndHidden(QS.defaultScheme, 'Default Field Scheme'), QF.severity, { kind: 'delete' });
    const start = transition(r, '21');
    expect(start).toMatchObject({ effect: 'NONE', projectKeys: ['PAPI'] });
    expect(start.consequence).not.toContain('HIDDEN');
  });
});

describe('README', () => {
  it('the delete row says so', () => {
    expect(read('README.md')).toContain('a project it lists that the app cannot see but that may be live is judged as the next row says, also beside projects the app can see');
  });
});
