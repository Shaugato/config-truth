// Make required or optional on a whole field scheme, in a project whose work types the crawl did not read: the change
// then reaches every work type of the project, but a request type records its own work type. One whose work type the
// scheme already sets as asked (required for "Ask a question" by a per-work-type setting) asks nothing new, so it gets
// no row, as it gets none when the project's work types are known; the scheme row says it stays as it is.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { QF, QP, QRT, QS, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

/** ITS's scheme holds Customer impact optional, but required for "Ask a question" issues. */
function askRequired(workTypesRead: boolean): ReturnType<typeof fs> {
  const s = fs();
  s.fieldSchemeItems.push({
    schemeId: QS.its, fieldId: QF.customerImpact, isRequired: false, workTypeIds: [],
    workTypeRequired: [{ workTypeId: WT.askQuestion, isRequired: true }], canRemove: true, canChangeRequired: true,
  });
  if (!workTypesRead) s.projectWorkTypes = s.projectWorkTypes.filter((p) => p.projectId !== QP.ITS);
  return s;
}

/** ITS's scheme holds Customer impact required, but optional for "Ask a question" issues; both portal forms require it. */
function askOptional(workTypesRead: boolean): ReturnType<typeof fs> {
  const s = fs();
  s.fieldSchemeItems.push({
    schemeId: QS.its, fieldId: QF.customerImpact, isRequired: true, workTypeIds: [],
    workTypeRequired: [{ workTypeId: WT.askQuestion, isRequired: false }], canRemove: true, canChangeRequired: true,
  });
  for (const rt of s.requestTypes.filter((x) => x.id === QRT.ask || x.id === QRT.submit)) {
    rt.portalFieldIds = [QF.customerImpact];
    rt.requiredFieldIds = [QF.customerImpact];
  }
  if (!workTypesRead) s.projectWorkTypes = s.projectWorkTypes.filter((p) => p.projectId !== QP.ITS);
  return s;
}

describe('request type whose own work type is already as asked, in a project whose work types were not read', () => {
  it('make required: "Ask a question" gets no portal row, and the headline counts one break, as with the work types read', () => {
    for (const read of [true, false]) {
      const r = impactOf(askRequired(read), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
      const portal = items(r, 'portal');
      expect(portal.find((i) => i.objectId === QRT.ask)).toBeUndefined();
      expect(portal.find((i) => i.objectId === QRT.submit)).toMatchObject({ effect: 'BREAKS', rule: 'F-28' });
      expect(r.totals.BREAKS).toBe(1);
      expect(r.headline).toContain('breaks 1 thing');
    }
  });

  it('make required: the scheme row still says the field is already required for "Ask a question" issues', () => {
    const r = impactOf(askRequired(false), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const scheme = items(r, 'fieldSchemes').find((i) => i.objectId === QS.its)!;
    expect(scheme.consequence).toContain('it is already required there for "Ask a question" issues, which stay as they are');
  });

  it('make optional: a form whose work type is already optional in the scheme gets no row; the other form keeps its row', () => {
    for (const read of [true, false]) {
      const r = impactOf(askOptional(read), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: false });
      const portal = items(r, 'portal');
      expect(portal.find((i) => i.objectId === QRT.ask)).toBeUndefined();
      expect(portal.find((i) => i.objectId === QRT.submit)).toBeDefined();
    }
  });
});
