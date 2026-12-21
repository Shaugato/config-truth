// A field scheme that serves hundreds of projects (a default scheme on a large site): every sentence and "what" lists at
// most 8 project keys per list and then "and N more projects" (summary.ts keyList), while each row's projectKeys, its
// link and its JQL keep every key.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ChangeSpec, ImpactItem } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, QS, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

/** 300 more service projects on ITS's field scheme, all using the incident workflow. */
function threeHundredOnOneScheme(): Snapshot {
  const s = fs();
  const ids: string[] = [];
  const types = s.projectWorkTypes!.find((p) => p.projectId === QP.ITS)!.workTypeIds;
  for (let i = 0; i < 300; i++) {
    const id = String(40000 + i);
    ids.push(id);
    s.projects.push({ id, key: `BRANCH${i}`, name: `Branch office ${i + 1}`, typeKey: 'service_desk', simplified: false });
    s.projectWorkTypes!.push({ projectId: id, workTypeIds: [...types] });
  }
  s.fieldSchemes = s.fieldSchemes!.map((x) => (x.id === QS.its ? { ...x, projectIds: [...x.projectIds, ...ids] } : x));
  s.workflows = s.workflows.map((w) => (w.id === WORKFLOW ? { ...w, projectIds: [...w.projectIds, ...ids] } : w));
  return s;
}

const branchKeys = (text: string): number => (text.match(/\bBRANCH\d+\b/g) ?? []).length;

describe('300 projects on one field scheme: sentences stay short, projectKeys keep every key', () => {
  const changes: ChangeSpec[] = [
    { kind: 'removeFromFieldScheme', schemeId: QS.its },
    { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true },
    { kind: 'delete' },
  ];
  for (const change of changes) {
    it(`${change.kind}: no consequence or "what" lists more than 8 keys per list, and none runs past a few hundred characters beyond its fixed text`, () => {
      const r = impactOf(threeHundredOnOneScheme(), QF.severity, change);
      const items: ImpactItem[] = r.groups.flatMap((g) => g.items);
      expect(items.length).toBeGreaterThan(0);
      for (const i of items) {
        // at most two lists of 8 keys in one sentence (the projects that change, and those without an edit screen)
        expect(branchKeys(i.consequence), `${i.area} ${i.objectId}`).toBeLessThanOrEqual(16);
        expect(branchKeys(i.what), `${i.area} ${i.objectId}`).toBeLessThanOrEqual(16);
        expect(i.consequence.length, `${i.area} ${i.objectId}`).toBeLessThan(1200);
        expect(i.what.length, `${i.area} ${i.objectId}`).toBeLessThan(600);
      }
      // a sentence that names them says how many more there are
      expect(items.some((i) => /and 29\d more projects/.test(`${i.what} ${i.consequence}`))).toBe(true);
    });
  }

  it('removeFromFieldScheme: the scheme row and the data row still name all 301 projects, and the data link counts them all', () => {
    const r = impactOf(threeHundredOnOneScheme(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const items = r.groups.flatMap((g) => g.items);
    const scheme = items.find((i) => i.area === 'fieldSchemes')!;
    const data = items.find((i) => i.area === 'data')!;
    expect(scheme.projectKeys).toHaveLength(301);
    expect(data.projectKeys).toHaveLength(301);
    expect(data.consequence).toContain('and 293 more projects');
    expect(decodeURIComponent(data.link ?? '')).toContain('BRANCH299');
  });
});
