// removeFromScreen: a workflow row that names the work types the field is available on in a project (a field scheme
// restricts the field to some work types, or a context is limited to some issue types) says "which work type uses which
// workflow was not read", so Not covered lists that line too, on both field models. A report whose workflow rows name
// no work type does not.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { WORKFLOW_WORK_TYPES_NOT_READ } from '../../src/impact/change-screen';
import { WORKFLOW_WORK_TYPES_LINE } from '../../src/impact/text';
import type { ImpactReport } from '../../src/impact/types';
import { F, SCREEN, quillbrookSnapshot } from '../fixtures/snapshot';
import { QF, QS, WT, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const workflowRows = (r: ImpactReport) => r.groups.filter((g) => g.area === 'workflows').flatMap((g) => g.items);

describe('removeFromScreen x Not covered line on workflow work types', () => {
  it('field schemes: scheme 36 gives Customer impact only "Bug" and "Task": the Resolve row names them, and the line is listed', () => {
    const s = fs();
    s.fieldSchemeItems = [...s.fieldSchemeItems,
      { schemeId: QS.apps, fieldId: QF.customerImpact, isRequired: null, workTypeIds: [WT.bug, WT.task], workTypeRequired: [], canRemove: true, canChangeRequired: true }];
    const r = impactOf(s, QF.customerImpact, { kind: 'removeFromScreen', screenId: '10062' });
    const resolve = workflowRows(r).find((i) => i.objectId === `${WORKFLOW}/31`)!;
    expect(resolve.consequence).toContain(`(${WORKFLOW_WORK_TYPES_NOT_READ})`);
    expect(r.notCovered).toContain(WORKFLOW_WORK_TYPES_LINE);
  });

  it('field schemes: the field on every work type: no row names work types, and no line', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'removeFromScreen', screenId: '10062' });
    expect(workflowRows(r).length).toBeGreaterThan(0);
    expect(workflowRows(r).some((i) => i.consequence.includes(WORKFLOW_WORK_TYPES_NOT_READ))).toBe(false);
    expect(r.notCovered).not.toContain(WORKFLOW_WORK_TYPES_LINE);
  });

  it('field configurations: ITS\'s own context of Severity is limited to one issue type: the F-30 rows name it, and the line is listed', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsViewEdit });
    expect(workflowRows(r).filter((i) => i.rule === 'F-30').every((i) => i.consequence.includes(WORKFLOW_WORK_TYPES_NOT_READ))).toBe(true);
    expect(r.notCovered).toContain(WORKFLOW_WORK_TYPES_LINE);
  });

  it('field configurations: a context on every issue type: no line', () => {
    const s = quillbrookSnapshot();
    for (const c of s.contexts) if (c.fieldId === F.severity) c.isAnyIssueType = true;
    const r = impactOf(s, F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsViewEdit });
    expect(workflowRows(r).length).toBeGreaterThan(0);
    expect(r.notCovered).not.toContain(WORKFLOW_WORK_TYPES_LINE);
  });
});
