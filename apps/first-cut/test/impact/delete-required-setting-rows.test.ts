// Delete puts the field in the trash. A field scheme or a field configuration that requires the field keeps its setting
// while the field is in the trash, as far as the trash test shows (docs/jira-behaviour-evidence.md E4, run on a
// field-schemes site); whether Jira still refuses creates without it was not tested. Both field models say so the same
// way, and the field-scheme row always says where: projects the app can see, a project it cannot see by the key the
// fieldSchemes stage gives, and a project that may use another field scheme only with that condition.
import { describe, expect, it } from 'vitest';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { CONFIG, F, quillbrookSnapshot } from '../fixtures/snapshot';
import { QF, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const schemeRow = (r: ImpactReport, id: string): ImpactItem => all(r).find((i) => i.objectKind === 'fieldScheme' && i.objectId === id)!;

describe('delete x a field scheme that requires the field, used only by a project the app cannot see', () => {
  /** Scheme 36 (requires Severity) used only by HIDDEN (10099), which the app cannot see; APPS moved to scheme 35. */
  function hiddenUser() {
    const s = fs();
    s.fieldSchemes = s.fieldSchemes!.map((x) => (x.id === QS.apps ? { ...x, projectIds: ['10099'] } : x.id === QS.its ? { ...x, projectIds: [...x.projectIds, QP.APPS] } : x));
    s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.apps, name: 'Quillbrook Apps field scheme' }, '10099', 'HIDDEN')];
    return s;
  }

  it('names the hidden project by its key, never an empty project list', () => {
    const row = schemeRow(impactOf(hiddenUser(), QF.severity, { kind: 'delete' }), QS.apps);
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.summary).toBe('Creates in HIDDEN may still require Severity while it is in the trash (not tested)');
    expect(row.consequence).toContain('whether Jira still refuses creates in HIDDEN without it while the field is in the trash was not tested');
    expect(row.consequence).toContain('; HIDDEN is a project the app cannot see (see Not covered)');
    expect(row.consequence).not.toMatch(/creates in {2}|in  without/);
    expect(summaryFits(row.summary)).toBe(true);
  });

  it('with no key for the project it cannot see, it speaks of the projects using the scheme', () => {
    const s = hiddenUser();
    s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.apps, name: 'Quillbrook Apps field scheme' }, '10099', null)];
    const row = schemeRow(impactOf(s, QF.severity, { kind: 'delete' }), QS.apps);
    expect(row.consequence).toContain('whether Jira still refuses creates in the projects using this scheme without it');
    expect(row.summary).toBe('Creates may still require Severity while it is in the trash (not tested)');
  });
});

describe('delete x a field scheme that requires the field, used by a project listed on two field schemes', () => {
  it('APPS is listed on schemes 35 and 36: the row holds there only if APPS uses scheme 36', () => {
    const s = fs();
    s.fieldSchemes = s.fieldSchemes!.map((x) => (x.id === QS.its ? { ...x, projectIds: [...x.projectIds, QP.APPS] } : x));
    const row = schemeRow(impactOf(s, QF.severity, { kind: 'delete' }), QS.apps);
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toContain('APPS is listed on more than one field scheme');
    expect(row.consequence).toContain('so this holds there only if it uses "Quillbrook Apps field scheme"');
    expect(row.summary).toBe('If APPS uses this scheme, creates there may still require Severity (not tested)');
    expect(summaryFits(row.summary)).toBe(true);
  });
});

describe('delete x a field configuration that sets the field (field-configuration sites)', () => {
  it('one that requires the field: MAY_CHANGE, never "disappears with the field"', () => {
    const row = all(impactOf(quillbrookSnapshot(), F.severity, { kind: 'delete' })).find((i) => i.area === 'fieldConfigs' && i.objectId === CONFIG.itsIncident)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-10', projectKeys: ['ITS'] });
    expect(row.consequence).toContain('whether Jira still refuses creates in ITS without it while the field is in the trash was not tested');
    expect(row.consequence).toContain('restoring the field should bring the setting back (not tested)');
    expect(row.consequence).not.toContain('disappears');
    expect(row.summary).toBe('Creates in ITS may still require Severity while it is in the trash (not tested)');
  });

  it('one that only hides the field: COSMETIC, its setting stays with the field (not tested)', () => {
    const s = quillbrookSnapshot();
    s.fieldConfigItems = s.fieldConfigItems.map((i) => (i.fieldId === F.severity && i.configId === CONFIG.itsIncident ? { ...i, isRequired: false, isHidden: true } : i));
    const row = all(impactOf(s, F.severity, { kind: 'delete' })).find((i) => i.area === 'fieldConfigs' && i.objectId === CONFIG.itsIncident)!;
    expect(row).toMatchObject({ effect: 'COSMETIC', summary: 'Its setting stays with the field in the trash (not tested)' });
    expect(row.consequence).toBe('Its setting (the field is hidden here) stays with the field while it is in the trash (not tested); restoring the field should bring the setting back (not tested)');
  });

  it('the field-schemes and field-configuration rows say the same about a required field', () => {
    const config = all(impactOf(quillbrookSnapshot(), F.severity, { kind: 'delete' })).find((i) => i.area === 'fieldConfigs' && i.objectId === CONFIG.itsIncident)!;
    const scheme = schemeRow(impactOf(fs(), QF.severity, { kind: 'delete' }), QS.apps);
    expect(config.effect).toBe(scheme.effect);
    expect(config.summary.replace('ITS', 'X')).toBe(scheme.summary.replace('APPS', 'X'));
  });
});
