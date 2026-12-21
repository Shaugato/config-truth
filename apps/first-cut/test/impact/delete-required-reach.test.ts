// Deleting a field: a field configuration or field scheme that requires it is "Creates in X may still require F"
// (MAY_CHANGE, not tested) only for projects where a create can need the field. A field configuration names the
// projects that use it and have the field (its contexts reach them), as hide on the same configuration does: one no
// project uses, or whose projects the contexts do not reach, is NONE. A field scheme names only the projects with a
// work type it requires the field for: one that requires it only for work types none of its projects has stays COSMETIC.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { CONFIG, F, quillbrookSnapshot } from '../fixtures/snapshot';
import { QF, QP, QS, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const rowOf = (r: ImpactReport, kind: string, id: string): ImpactItem | undefined => r.groups.flatMap((g) => g.items).find((i) => i.objectKind === kind && i.objectId === id);

describe('delete x a field configuration that requires the field', () => {
  it('the configuration\'s projects lack the field (its contexts do not reach them): NONE, as hide says', () => {
    const s = quillbrookSnapshot();
    // Due by's only context is ITS; the Default Field Configuration is used by APPS
    s.fieldConfigItems = [...s.fieldConfigItems, { configId: CONFIG.defaultConfig, fieldId: F.dueBy, isHidden: false, isRequired: true, renderer: null }];
    const r = impactOf(s, F.dueBy, { kind: 'delete' });
    const row = rowOf(r, 'fieldConfig', CONFIG.defaultConfig)!;
    expect(row).toMatchObject({ effect: 'NONE', rule: 'F-10', summary: 'Not affected: no project using this configuration has the field' });
    expect(row.consequence).toContain('no project that uses this field configuration has "Due by" (its contexts do not reach them)');
    const hide = rowOf(impactOf(s, F.dueBy, { kind: 'hide', configId: CONFIG.defaultConfig }), 'fieldConfig', CONFIG.defaultConfig)!;
    expect(hide.effect).toBe('NONE');
    expect(r.headline).not.toContain('may change');
  });

  it('a configuration no project uses: NONE', () => {
    const s = quillbrookSnapshot();
    s.fieldConfigs = [...s.fieldConfigs, { id: '10402', name: 'Old incident fields', isDefault: false }];
    s.fieldConfigItems = [...s.fieldConfigItems, { configId: '10402', fieldId: F.severity, isHidden: false, isRequired: true, renderer: null }];
    const row = rowOf(impactOf(s, F.severity, { kind: 'delete' }), 'fieldConfig', '10402')!;
    expect(row).toMatchObject({ effect: 'NONE', summary: 'Not affected: no project uses this field configuration' });
    expect(row.consequence).toContain('no project uses this field configuration, so no create needs it');
  });

  it('a configuration its project uses beside others: the row says it applies there to some work types only', () => {
    const s = quillbrookSnapshot();
    s.fieldConfigSchemes = s.fieldConfigSchemes.map((x) => (x.id === '10500' ? { ...x, configIds: [CONFIG.itsIncident, CONFIG.defaultConfig] } : x));
    const row = rowOf(impactOf(s, F.severity, { kind: 'delete' }), 'fieldConfig', CONFIG.itsIncident)!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toContain('in ITS, the field configuration scheme maps it beside other configurations, so it applies there to some work types only (which work type uses which field configuration is read by the crawl but not kept)');
    expect(row.summary).toBe('Some creates in ITS may still require Severity while it is in the trash (not tested)');
    expect(summaryFits(row.summary)).toBe(true);
  });

  it('the configuration\'s project has the field: MAY_CHANGE, as before', () => {
    const row = rowOf(impactOf(quillbrookSnapshot(), F.severity, { kind: 'delete' }), 'fieldConfig', CONFIG.itsIncident)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', projectKeys: ['ITS'], summary: 'Creates in ITS may still require Severity while it is in the trash (not tested)' });
  });
});

describe('delete x a field scheme that requires the field only for work types its projects lack', () => {
  it('scheme 35 requires Severity for Bug only, and ITS has no Bug: COSMETIC, no "Creates in ITS" summary', () => {
    const s = fs();
    s.fieldSchemeItems = [...s.fieldSchemeItems!.filter((i) => !(i.schemeId === QS.its && i.fieldId === QF.severity)),
      { schemeId: QS.its, fieldId: QF.severity, isRequired: null, workTypeIds: [], workTypeRequired: [{ workTypeId: WT.bug, isRequired: true }], canRemove: true, canChangeRequired: true }];
    const r = impactOf(s, QF.severity, { kind: 'delete' });
    const row = rowOf(r, 'fieldScheme', QS.its)!;
    expect(row).toMatchObject({ effect: 'COSMETIC', summary: 'Stays listed in the scheme while the field is in the trash' });
    expect(row.consequence).toContain('it is required there for "Bug" issues, but none of the projects using it (ITS) has a work type it is required for, so no create there needs it');
    expect(row.summary).not.toContain('Creates in ITS');
  });

  it('a scheme shared by a project with the work type and one without names only the first', () => {
    const s = fs();
    // PAPI (which has Bug) joins scheme 35 beside ITS (which does not)
    s.fieldSchemes = s.fieldSchemes!.map((x) => (x.id === QS.its ? { ...x, projectIds: [...x.projectIds, QP.PAPI] } : x.id === QS.defaultScheme ? { ...x, projectIds: x.projectIds.filter((p) => p !== QP.PAPI) } : x));
    s.fieldSchemeItems = [...s.fieldSchemeItems!.filter((i) => !(i.schemeId === QS.its && i.fieldId === QF.severity)),
      { schemeId: QS.its, fieldId: QF.severity, isRequired: null, workTypeIds: [], workTypeRequired: [{ workTypeId: WT.bug, isRequired: true }], canRemove: true, canChangeRequired: true }];
    const row = rowOf(impactOf(s, QF.severity, { kind: 'delete' }), 'fieldScheme', QS.its)!;
    expect(row.effect).toBe('MAY_CHANGE');
    // PAPI offers more work types than "Bug", the only one the scheme requires the field for: some creates there
    expect(row.summary).toBe('Some creates in PAPI may still require Severity while it is in the trash (not tested)');
    expect(row.consequence).toContain('whether Jira still refuses creates in PAPI without it');
    expect(row.consequence).toContain('ITS has no work type it is required for, so creates there do not need it');
  });

  it('an item restricted to work types the project lacks: COSMETIC too', () => {
    const s = fs();
    s.fieldSchemeItems = [...s.fieldSchemeItems!.filter((i) => !(i.schemeId === QS.its && i.fieldId === QF.severity)),
      { schemeId: QS.its, fieldId: QF.severity, isRequired: true, workTypeIds: [WT.bug], workTypeRequired: [], canRemove: true, canChangeRequired: true }];
    expect(rowOf(impactOf(s, QF.severity, { kind: 'delete' }), 'fieldScheme', QS.its)!.effect).toBe('COSMETIC');
  });
});
