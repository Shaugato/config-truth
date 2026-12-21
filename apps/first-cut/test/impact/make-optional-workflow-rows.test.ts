// Making a field optional in a field scheme: the validator row says where the transition still requires the field,
// once, as its make-required twin does, and the clearing post function row names the field scheme as what no longer
// requires the field (a validator elsewhere in the workflow may still ask for a value).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { QF, QS, WT, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const transition = (r: ImpactReport, id: string): ImpactItem => items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/${id}`)!;
const optional = (workTypeIds?: string[]): ImpactReport => impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false, ...(workTypeIds ? { workTypeIds } : {}) });

describe('Severity optional in scheme 36: the Start work validator row', () => {
  it('names APPS and says the validator once', () => {
    const start = transition(optional(), '21');
    expect(start).toMatchObject({ effect: 'NONE', rule: 'FS-02', projectKeys: ['APPS'] });
    expect(start.consequence).toBe('Transition "Start work" in APPS still requires "Severity" through its validator; its screen "Quillbrook incident screen" stops marking the field required (seen in the transitions metadata)');
    expect(start.consequence.match(/validator/g)?.length).toBe(1);
    expect(start.summary).toBe('Start work still requires Severity, its screen stops marking it required');
  });

  it('a validator whose screen does not change keeps "does not remove the validator", after where it holds', () => {
    const s = fs();
    s.fieldSchemeItems.push({ schemeId: QS.apps, fieldId: QF.customerImpact, isRequired: true, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true });
    const resolve = transition(impactOf(s, QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false }), '31');
    expect(resolve.consequence).toBe('Transition "Resolve" in APPS still requires "Customer impact" through its validator; making it optional in the scheme does not remove the validator');
  });

  it('with work types named, the screen clause keeps them', () => {
    expect(transition(optional([WT.bug]), '21').consequence).toBe('Transition "Start work" in APPS still requires "Severity" through its validator; its screen "Quillbrook incident screen" stops marking the field required on "Bug" issues (seen in the transitions metadata; which work type uses which workflow was not read)');
  });
});

describe('Severity optional in scheme 36: the Reopen clearing row names the field scheme', () => {
  it('summary and sentence say the field scheme no longer requires the field, never that the field is not required', () => {
    const r = optional();
    const reopen = transition(r, '41');
    expect(reopen).toMatchObject({ effect: 'NONE', rule: 'FS-02', projectKeys: ['APPS'] });
    expect(reopen.summary).toBe('Reopen still clears Severity, which the field scheme no longer requires');
    expect(reopen.consequence).toBe('Transition "Reopen" in APPS has a post function that clears "Severity" (it sets the field to empty; the transition was not run): the field scheme no longer requires the field there, so the issues it moves no longer lack a value the scheme requires');
    for (const i of items(r, 'workflows')) {
      expect(i.summary).not.toMatch(/which is no longer required/);
      expect(summaryFits(i.summary), i.summary).toBe(true);
    }
  });

  it('when the workflow\'s projects were not read, the summary keeps the outcome', () => {
    const s = fs();
    s.workflows = s.workflows.map((w) => (w.id === WORKFLOW ? { ...w, projectIds: [] } : w));
    s.stages.workflows.warnings = [`workflows: 404 on /rest/api/3/workflow/${WORKFLOW}/projectUsages; the projects using workflow Quillbrook incident workflow could not be read`];
    const reopen = transition(impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false }), '41');
    expect(reopen.summary).toBe('If APPS uses this workflow, Reopen still clears the field the scheme stops requiring');
  });

  it('README rows say the same', () => {
    const readme = read('README.md');
    expect(readme).toContain('summary "Reopen still clears Severity, which the field scheme no longer requires"');
    expect(readme).toContain('"Transition T in KEYS still requires F through its validator; "');
  });
});

describe('Severity optional in scheme 36 for "Bug" only: the Reopen (clears-field) row', () => {
  it('says only the "Bug" issues stop lacking a required value; the scheme still requires the field on the other work types', () => {
    const reopen = transition(optional([WT.bug]), '41');
    expect(reopen).toMatchObject({ effect: 'NONE', rule: 'FS-02', projectKeys: ['APPS'] });
    expect(reopen.consequence).toBe('Transition "Reopen" in APPS has a post function that clears "Severity" (it sets the field to empty; the transition was not run): the field scheme no longer requires the field there on "Bug" issues (which work type uses which workflow was not read), so the "Bug" issues it moves no longer lack a value the scheme requires; on the other work types there the scheme still requires the field, so the issues of those work types it moves still end up without a required value, as before');
    expect(reopen.summary).toBe('Reopen still clears Severity, which some work types no longer require');
    expect(summaryFits(reopen.summary)).toBe(true);
  });

  it('every work type the field is required on made optional: the unqualified sentence stays', () => {
    const reopen = transition(optional([WT.task, WT.subtask, WT.story, WT.bug, WT.epic]), '41');
    expect(reopen.consequence).toContain('so the issues it moves no longer lack a value the scheme requires');
    expect(reopen.consequence).not.toContain('still requires the field');
    expect(reopen.summary).toBe('Reopen still clears Severity, which the field scheme no longer requires');
  });
});
