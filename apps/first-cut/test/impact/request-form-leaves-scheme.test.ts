// A request type form that holds a field the project loses (removeFromFieldScheme on field-schemes sites,
// narrowContext on field-configuration sites). The JSM form was not tested; a REST create that set a field no longer in
// the project's field scheme was refused with "cannot be set" (docs/jira-behaviour-evidence.md E2), so the row says the
// form is expected to lose the field and that requests which still send it may be refused instead. A form that
// requires the field names the refusal first; a hidden preset says it can no longer be set.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { F, P, REQUEST_TYPE, quillbrookSnapshot } from '../fixtures/snapshot';
import { QF, QRT, QS, quillbrookFieldSchemesSnapshot } from './fixtures-fs';

const portal = (r: ImpactReport): ImpactItem[] => r.groups.find((g) => g.area === 'portal')?.items ?? [];
const CANNOT = "(\"Field 'customfield_10114' cannot be set. It is not on the appropriate screen, or unknown.\")";

/** The field-schemes fixture with Severity on request type 37's form, held as asked. */
function onForm(hold: 'visible' | 'required' | 'hidden'): Snapshot {
  const s = quillbrookFieldSchemesSnapshot();
  const rt = s.requestTypes.find((x) => x.id === QRT.ask)!;
  if (hold === 'hidden') rt.hiddenFieldIds = [QF.severity];
  else rt.portalFieldIds = [QF.severity];
  if (hold === 'required') rt.requiredFieldIds = [QF.severity];
  return s;
}

const removeIts = { kind: 'removeFromFieldScheme', schemeId: QS.its } as const;

describe('removeFromFieldScheme x a request type form that holds the field', () => {
  it('visible: the form is expected to lose the field, or its requests may be refused (the form was not tested)', () => {
    const [row] = portal(impactOf(onForm('visible'), QF.severity, removeIts));
    expect(row).toMatchObject({ effect: 'BREAKS', rule: 'F-12', objectId: QRT.ask });
    expect(row!.consequence).toBe(`The field is no longer available in ITS, so the request type form is expected to lose it; Jira refused a REST create that set a field no longer in the project's field scheme ${CANNOT}, so requests that still send a value in it may be refused instead (the request type form was not tested)`);
    expect(row!.summary).toBe('The form is expected to lose the field, or its requests may be refused (not tested)');
    expect(row!.consequence).not.toContain('the request type form loses it');
  });

  it('required: the refusal comes first', () => {
    const [row] = portal(impactOf(onForm('required'), QF.severity, removeIts));
    expect(row!.effect).toBe('BREAKS');
    expect(row!.consequence).toBe(`The field is no longer available in ITS, and the request type form requires it: Jira refused a REST create that set a field no longer in the project's field scheme ${CANNOT}, so requests raised through the form may be refused, or the form may lose the field (the request type form was not tested)`);
    expect(row!.summary).toBe('Requests may be refused, the form requires the field (not tested)');
  });

  it('hidden preset: it can no longer be set, so requests may be refused or arrive without it', () => {
    const [row] = portal(impactOf(onForm('hidden'), QF.severity, removeIts));
    expect(row!.effect).toBe('BREAKS');
    expect(row!.consequence).toBe(`The field is no longer available in ITS, and the request type form sets it as a hidden preset value, which can no longer be set: Jira refused a REST create that set a field no longer in the project's field scheme ${CANNOT}, so requests may be refused, or arrive without the preset value (the request type form was not tested)`);
    expect(row!.summary).toBe('Its preset can no longer be set, requests may be refused (not tested)');
  });

  it('every summary fits and has no semicolon', () => {
    for (const hold of ['visible', 'required', 'hidden'] as const) {
      const [row] = portal(impactOf(onForm(hold), QF.severity, removeIts));
      expect(summaryFits(row!.summary)).toBe(true);
      expect(row!.summary).not.toContain(';');
    }
  });
});

describe('narrowContext x a request type form in a dropped project (field-configuration site)', () => {
  it('says the refusal was seen only on a field-schemes site', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.APPS, P.PAPI, P.PDASH] });
    const row = portal(r).find((i) => i.objectId === REQUEST_TYPE.reportIncident)!;
    expect(row.effect).toBe('BREAKS');
    expect(row.consequence).toContain("on a field-schemes site, Jira refused a REST create that set a field no longer in the project's field scheme");
    expect(row.consequence).toContain('and on this kind of site that was not tested');
    expect(row.consequence).not.toContain('the request type form loses it');
  });
});
