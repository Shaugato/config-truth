// Deleting a field that a field scheme requires: the scheme keeps listing the field while it is in the trash
// (docs/jira-behaviour-evidence.md E4), but whether Jira still refuses creates without it was not tested (a
// required-field validator on a field in the trash stopped checking it), and the entry lists no allowed operations
// meanwhile, so it cannot be made optional. Such a row is MAY_CHANGE; a scheme that does not require the field stays
// COSMETIC, and one no live project uses stays NONE.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { QF, QS, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const schemeRow = (r: ImpactReport, id: string): ImpactItem => r.groups.flatMap((g) => g.items).find((i) => i.objectKind === 'fieldScheme' && i.objectId === id)!;

describe('delete x a field scheme that requires the field', () => {
  it('scheme 36 requires Severity: MAY_CHANGE F-10, creates in APPS may still require it (not tested)', () => {
    const row = schemeRow(impactOf(fs(), QF.severity, { kind: 'delete' }), QS.apps);
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-10', projectKeys: ['APPS'] });
    expect(row.consequence).toContain('; it is required there; whether Jira still refuses creates in APPS without it while the field is in the trash was not tested (a required-field validator on a field in the trash stopped checking it), and the entry cannot be made optional meanwhile');
    expect(row.summary).toBe('Creates in APPS may still require Severity while it is in the trash (not tested)');
    expect(summaryFits(row.summary)).toBe(true);
  });

  it('a scheme that does not require it stays COSMETIC', () => {
    const row = schemeRow(impactOf(fs(), QF.severity, { kind: 'delete' }), QS.its);
    expect(row).toMatchObject({ effect: 'COSMETIC', summary: 'Stays listed in the scheme while the field is in the trash' });
    expect(row.consequence).not.toContain('required there');
  });

  it('required for some work types only: the sentence names them', () => {
    const s = fs();
    s.fieldSchemeItems = [...s.fieldSchemeItems!, { schemeId: QS.its, fieldId: QF.severity, isRequired: null, workTypeIds: [], workTypeRequired: [{ workTypeId: WT.askQuestion, isRequired: true }, { workTypeId: WT.task, isRequired: false }], canRemove: true, canChangeRequired: true }];
    const row = schemeRow(impactOf(s, QF.severity, { kind: 'delete' }), QS.its);
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toContain('; it is required there for "Ask a question" issues; whether Jira still refuses creates in ITS without it');
  });

  it('a scheme no live project uses stays NONE, even when it requires the field', () => {
    const s = fs();
    s.fieldSchemes = s.fieldSchemes!.map((x) => (x.id === QS.ctsit ? { ...x, fieldIds: [QF.severity] } : x));
    s.fieldSchemeItems = [...s.fieldSchemeItems!, { schemeId: QS.ctsit, fieldId: QF.severity, isRequired: true, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true }];
    expect(schemeRow(impactOf(s, QF.severity, { kind: 'delete' }), QS.ctsit)).toMatchObject({ effect: 'NONE', summary: 'Not affected: no live project uses this scheme' });
  });
});
