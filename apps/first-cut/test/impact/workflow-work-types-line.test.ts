// The Not covered line on workflow work types ("Which work type uses which workflow ... not read") whenever a field
// scheme change reaches some project on only some of its work types: the change names some, or the scheme gives the
// field only some (restrictedToWorkTypes). A removal of every work type the field has in the scheme is a whole removal,
// but when the scheme gave the field only some work types the line still applies.
import { describe, expect, it } from 'vitest';
import { reachesSomeWorkTypes } from '../../src/impact/change-scheme';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { WORKFLOW_WORK_TYPES_LINE } from '../../src/impact/text';
import type { Snapshot } from '../../src/model/types';
import { QF, QS, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

/** Scheme 36 gives Severity only to "Bug" issues (APPS offers five work types). */
function severityOnBugsOnly(): Snapshot {
  const s = fs();
  s.fieldSchemeItems = s.fieldSchemeItems!.map((i) => (i.schemeId === QS.apps && i.fieldId === QF.severity ? { ...i, isRequired: null, workTypeIds: [WT.bug], workTypeRequired: [{ workTypeId: WT.bug, isRequired: true }] } : i));
  return s;
}

describe('WORKFLOW_WORK_TYPES_LINE follows the work types each project gets the change on', () => {
  it('setRequiredInFieldScheme naming no work type, on a scheme that gives the field only "Bug": the line is listed', () => {
    const r = impactOf(severityOnBugsOnly(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    expect(r.groups.some((g) => g.area === 'workflows')).toBe(true);
    expect(r.notCovered).toContain(WORKFLOW_WORK_TYPES_LINE);
  });

  it('removing "Bug", all the field has in the scheme (a whole removal): the line is still listed', () => {
    const r = impactOf(severityOnBugsOnly(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug] });
    expect(r.groups.some((g) => g.area === 'workflows')).toBe(true);
    expect(r.notCovered).toContain(WORKFLOW_WORK_TYPES_LINE);
  });

  it('a change naming some work types of a scheme that holds the field on all: the line is listed', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.askQuestion] });
    expect(r.notCovered).toContain(WORKFLOW_WORK_TYPES_LINE);
  });

  it('a whole-scheme change on a field the scheme holds on every work type: no line', () => {
    for (const r of [
      impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its }),
      impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }),
    ]) expect(r.notCovered).not.toContain(WORKFLOW_WORK_TYPES_LINE);
  });

  it('reachesSomeWorkTypes', () => {
    const ix = buildIndex(severityOnBugsOnly());
    expect(reachesSomeWorkTypes(ix, QF.severity, QS.apps)).toBe(true);
    expect(reachesSomeWorkTypes(ix, QF.severity, QS.apps, [WT.bug])).toBe(true);
    expect(reachesSomeWorkTypes(ix, QF.severity, QS.its)).toBe(false);
    expect(reachesSomeWorkTypes(ix, QF.severity, QS.its, [WT.askQuestion])).toBe(true);
  });
});
