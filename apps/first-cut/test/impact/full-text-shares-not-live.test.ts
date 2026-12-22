// A full-text row for a filter whose JQL can return issues only from projects where the field is not available keeps
// those projects and its hidden-values wording when the filter is also shared with a project known not to be live
// (unrecordedProject 'notLive': a project the finished fieldSchemes stage of a field-schemes site does not list). A
// share returns no issue to the text, so it never decides whether issues can match through the field.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

function rowFor(shared: string[], edit: (s: Snapshot) => void = () => undefined): ImpactItem {
  const s = fs();
  edit(s);
  s.filters.push({ id: '30002', name: 'Platform text', jql: 'project = PAPI AND text ~ "db"', sharing: shared.length > 0 ? 'project' : 'private', sharedProjectIds: shared, favouritedCount: 0, subscriptionCount: 0 });
  return all(impactOf(s, QF.affectedService, { kind: 'delete' })).find((i) => i.objectId === '30002')!;
}

describe('delete of a free-text field x a full-text filter shared with a project the app did not record', () => {
  it('a share with a project known not to be live changes nothing', () => {
    const plain = rowFor([]);
    const shared = rowFor(['10999']);
    expect(plain.projectKeys).toEqual(['PAPI']);
    expect(shared.projectKeys).toEqual(['PAPI']);
    expect(shared.summary).toBe(plain.summary);
    expect(shared.summary).toBe('Its text ~ search may stop matching hidden values of Affected service (not tested)');
    expect(shared.consequence).toBe(plain.consequence);
    expect(shared.what).toBe(plain.what);
  });

  it('a share with a project that may be live (the fieldSchemes stage dropped warnings): PAPI and the hidden-values row stay, and the share is noted', () => {
    const unfinished = (s: Snapshot): void => {
      s.stages.fieldSchemes = { ...s.stages.fieldSchemes, warnings: [...s.stages.fieldSchemes.warnings, '… and 3 more warnings not kept'] };
    };
    const row = rowFor(['10999'], unfinished);
    expect(row.projectKeys).toEqual(['PAPI']);
    expect(row.consequence).toBe(rowFor([], unfinished).consequence);
    expect(row.what).toContain('available in none of them');
    expect(row.what).toContain('it also reaches project 10999, which the app cannot see');
  });
});
