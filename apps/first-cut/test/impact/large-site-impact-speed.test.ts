// field.impact (pageImpactOf + packImpactReport) on a large field-schemes site: 1,000 projects, each with a scrum board
// that estimates with Story Points, and 3,000 team filters naming the field. Forge stops a resolver call at 25 s, on a
// slower CPU than a developer machine. Each dependent row asks where the field is available in every project it names:
// the index computes a field's projects and its availability per project once (fieldProjectIds, availabilityIn in
// src/impact/index.ts), the projects where availability is unknown once per field (someUnsure in dependents.ts), and
// project-list membership is a Set lookup. Before that, delete and rename took about 15 s here and
// removeFromFieldScheme about 24 s on a developer machine.
import { describe, expect, it } from 'vitest';
import { pageImpactOf, packImpactReport } from '../../src/resolver-deps';
import type { ChangeSpec } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QS, quillbrookFieldSchemesSnapshot } from './fixtures-fs';

const TEAMS = ['Payments', 'Checkout', 'Mobile', 'Data platform', 'Identity'];
const F = QF.storyPoints;

function largeSite(projects: number, teamFilters: number): Snapshot {
  const s = quillbrookFieldSchemesSnapshot();
  const workTypeIds = (s.workTypes ?? []).map((w) => w.id);
  const ids: string[] = [];
  for (let i = 0; i < projects; i++) {
    const id = String(30000 + i);
    ids.push(id);
    s.projects.push({ id, key: `PL${i}`, name: `${TEAMS[i % TEAMS.length] as string} ${i}`, typeKey: 'software', simplified: false });
    s.projectWorkTypes?.push({ projectId: id, workTypeIds });
    const filterId = String(50000 + i);
    s.filters.push({ id: filterId, name: `Filter for PL${i} board`, jql: `project = PL${i} ORDER BY Rank ASC`, sharing: 'project', sharedProjectIds: [id], favouritedCount: 0, subscriptionCount: 0 });
    const boardId = String(70000 + i);
    s.boards.push({
      id: boardId, name: `PL${i} board`, type: 'scrum', filterId, projectKey: `PL${i}`, projectId: id, projectIds: [id],
      estimationFieldId: F, rankFieldId: 'customfield_10019',
      quickFilters: [{ id: String(90000 + i), name: 'Unestimated', jql: '"Story Points" is EMPTY' }], subFilterJql: null,
    });
    s.jqlFieldRefs.push({ sourceKind: 'board_quick_filter', sourceId: boardId, subId: String(90000 + i), fieldId: F, form: 'NAME', asWritten: '"Story Points"', place: 'where' });
  }
  for (let i = 0; i < teamFilters; i++) {
    const id = String(60000 + i);
    s.filters.push({ id, name: `Team velocity ${i}`, jql: '"Story Points" > 0 AND statusCategory != Done ORDER BY "Story Points" DESC', sharing: 'project', sharedProjectIds: [ids[i % projects] as string], favouritedCount: 1, subscriptionCount: 0 });
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: F, form: 'NAME', asWritten: '"Story Points"', place: 'where' });
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: F, form: 'NAME', asWritten: '"Story Points"', place: 'orderBy' });
  }
  // every scheme holds the field; the new projects use the Apps scheme
  for (const scheme of s.fieldSchemes ?? []) if (!scheme.fieldIds.includes(F)) scheme.fieldIds.push(F);
  s.fieldSchemes?.find((x) => x.id === QS.apps)?.projectIds.push(...ids);
  return s;
}

describe('field.impact on a site with 1,000 projects and 3,000 filters naming the field', () => {
  const site = largeSite(1000, 3000);
  const changes: [string, ChangeSpec][] = [
    ['delete', { kind: 'delete' }],
    ['rename', { kind: 'rename', newName: 'Estimate' }],
    ['removeFromFieldScheme', { kind: 'removeFromFieldScheme', schemeId: QS.apps }],
  ];
  for (const [label, change] of changes) {
    it(`${label} is judged and packed well inside Forge's 25 s limit`, () => {
      const t0 = performance.now();
      const report = pageImpactOf(site, F, change);
      packImpactReport(report);
      const ms = performance.now() - t0;
      // every board and every team filter gets its row
      expect(report.groups.reduce((n, g) => n + g.items.length, 0)).toBeGreaterThan(4000);
      expect(ms).toBeLessThan(12_000);
    }, 120_000);
  }
});
