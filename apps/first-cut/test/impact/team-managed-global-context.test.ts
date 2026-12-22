// A team-managed project keeps its own fields and does not use the site's custom fields, so on a field-configurations
// site a global context does not reach it, as the field-schemes branch already leaves team-managed projects out. In the
// field-configuration fixture PDASH is team-managed (simplified: true); Severity has a global context and a context for
// ITS, and global automation rule 103 sets it.
import { describe, expect, it } from 'vitest';
import { fieldOptions, impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { F, P, quillbrookSnapshot } from '../fixtures/snapshot';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

describe('field-configurations site: a global context does not reach a team-managed project', () => {
  it('availability, the projects the field reaches and the narrowContext picker leave PDASH out', () => {
    const ix = buildIndex(quillbrookSnapshot());
    expect(ix.availabilityIn(F.severity, P.PDASH)).toEqual([]);
    expect(ix.fieldWorkTypesIn(F.severity, P.PDASH)).toEqual([]);
    expect(ix.fieldProjectIds(F.severity)).not.toContain(P.PDASH);
    expect(ix.fieldProjectIds(F.rank)).toEqual([P.ITS, P.APPS, P.PAPI]);
    expect(fieldOptions(quillbrookSnapshot(), F.severity).projects.map((p) => p.key)).toEqual(['APPS', 'ITS', 'PAPI']);
  });

  it('delete: the data row and the headline count only company-managed projects', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'delete' });
    const data = all(r).find((i) => i.area === 'data')!;
    expect(data.projectKeys).toEqual(['APPS', 'ITS', 'PAPI']);
    expect(r.headline).toContain('any values stored in 3 projects');
  });

  it('narrowContext keeping APPS and ITS: no BREAKS data row for PDASH, and the global rule runs "also in PAPI" only', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.APPS, P.ITS] });
    const data = all(r).filter((i) => i.area === 'data');
    expect(data.map((i) => i.projectKeys.join())).toEqual(['PAPI']);
    const rule = all(r).find((i) => i.area === 'automation' && i.objectId === '103')!;
    expect(rule.consequence).toMatch(/^The rule is global, so it also runs in PAPI, where the field is no longer available/);
    expect(rule.projectKeys).toEqual(['PAPI']);
  });

  it('the context row says "every company-managed project" when a team-managed one is recorded, "every project" otherwise', () => {
    const r = impactOf(quillbrookSnapshot(), F.rank, { kind: 'delete' });
    expect(all(r).find((i) => i.area === 'contexts')?.what).toContain('to every company-managed project, all issue types');
    const s = quillbrookSnapshot();
    for (const p of s.projects) p.simplified = false;
    const allCompany = all(impactOf(s, F.rank, { kind: 'delete' })).find((i) => i.area === 'contexts')!;
    expect(allCompany.what).toContain('to every project, all issue types');
    expect(allCompany.projectKeys).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
  });

  it('a context that lists the team-managed project itself still applies there', () => {
    const s = quillbrookSnapshot();
    s.contexts.push({ fieldId: F.rank, id: '10999', name: 'Rank for PDASH', isGlobalContext: false, isAnyIssueType: true, projectIds: [P.PDASH], issueTypeIds: [] });
    const ix = buildIndex(s);
    expect(ix.availabilityIn(F.rank, P.PDASH)).toBe('all');
    expect(ix.fieldProjectIds(F.rank)).toContain(P.PDASH);
  });
});
