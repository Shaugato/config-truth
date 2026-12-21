// Hiding a field in a field configuration that some of its projects use without having the field: the rows name only
// the projects that use the configuration and that the field's contexts reach. With the contexts not all read, every
// project using the configuration stays named, and a configuration none of whose projects has the field changes nothing.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { quillbrookSnapshot, CONFIG, F, P } from '../fixtures/snapshot';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const configRow = (r: ImpactReport): ImpactItem => all(r).find((i) => i.rule === 'F-10')!;

/** APPS and ITS both use the default configuration; Affected service has a context for ITS only. */
function sharedDefault(): Snapshot {
  const s = quillbrookSnapshot();
  s.fieldConfigSchemes = s.fieldConfigSchemes.map((c) => (c.id === '10501' ? { ...c, projectIds: [P.APPS, P.ITS] } : { ...c, projectIds: [] }));
  return s;
}

describe('hide in a configuration the field reaches in some of its projects only', () => {
  it('names only ITS, the project that uses the configuration and has the field', () => {
    const r = impactOf(sharedDefault(), F.affectedService, { kind: 'hide', configId: CONFIG.defaultConfig });
    const row = configRow(r);
    expect(row).toMatchObject({ effect: 'COSMETIC', projectKeys: ['ITS'] });
    expect(row.consequence).toBe('The field disappears from every screen and issue view in ITS, the projects that use "Default Field Configuration" and have the field');
    for (const item of all(r)) expect(item.projectKeys).not.toContain('APPS');
  });

  it('a field every project has (global context) keeps both projects and the usual sentence', () => {
    const r = impactOf(sharedDefault(), F.severity, { kind: 'hide', configId: CONFIG.defaultConfig });
    const row = configRow(r);
    expect([...row.projectKeys].sort()).toEqual(['APPS', 'ITS']);
    expect(row.consequence).toBe('The field disappears from every screen and issue view in the projects that use "Default Field Configuration"');
  });

  it('with the field\'s contexts not all read, both projects stay named', () => {
    const s = sharedDefault();
    s.stages.contexts.warnings = [`contexts: 500 on /rest/api/3/field/${F.affectedService}/context of ${F.affectedService}; its contexts were not read`];
    const row = configRow(impactOf(s, F.affectedService, { kind: 'hide', configId: CONFIG.defaultConfig }));
    expect(row.effect).toBe('COSMETIC');
    expect([...row.projectKeys].sort()).toEqual(['APPS', 'ITS']);
  });

  it('a configuration none of whose projects has the field: one NONE row, nothing else (the resolver refuses this change)', () => {
    const r = impactOf(quillbrookSnapshot(), F.affectedService, { kind: 'hide', configId: CONFIG.defaultConfig });
    expect(all(r)).toHaveLength(1);
    expect(configRow(r)).toMatchObject({ effect: 'NONE', summary: 'Not affected: no project using this configuration has the field' });
    expect(configRow(r).consequence).toBe('No project that uses this field configuration has "Affected service" (its contexts do not reach them); nothing changes');
  });
});
