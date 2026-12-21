// Every sentence and "what" lists at most 8 project keys per list, then "and N more projects" (summary.ts keyList): the
// note on projects listed on more than one field scheme (unsureSchemeWords) that scheme changes and delete append, and
// the rows of removeFromScreen, hide and narrowContext, as well as the scheme changes. A row's projectKeys keep every key.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ChangeSpec, ImpactItem } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { CONFIG, F, P, quillbrookSnapshot } from '../fixtures/snapshot';
import { QF, QP, QS, QSCREEN, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const teamKeys = (text: string): number => (text.match(/\bTEAM\d+\b/g) ?? []).length;
const rows = (s: Snapshot, field: string, change: ChangeSpec): ImpactItem[] => impactOf(s, field, change).groups.flatMap((g) => g.items);

function expectCapped(items: readonly ImpactItem[]): void {
  expect(items.length).toBeGreaterThan(0);
  for (const i of items) {
    // at most two lists of 8 keys in one sentence or "what"
    expect(teamKeys(i.consequence), `${i.area} ${i.objectId}: ${i.consequence}`).toBeLessThanOrEqual(16);
    expect(teamKeys(i.what), `${i.area} ${i.objectId}: ${i.what}`).toBeLessThanOrEqual(16);
    expect(teamKeys(i.summary), `${i.area} ${i.objectId}: ${i.summary}`).toBeLessThanOrEqual(8);
  }
}

/** 30 projects TEAM0..TEAM29 listed on both field scheme 35 and 36 (the crawl cannot tell which one Jira uses). */
function thirtyOnTwoSchemes(): Snapshot {
  const s = fs();
  const ids: string[] = [];
  const types = s.projectWorkTypes!.find((p) => p.projectId === QP.ITS)!.workTypeIds;
  for (let i = 0; i < 30; i++) {
    const id = String(50000 + i);
    ids.push(id);
    s.projects.push({ id, key: `TEAM${i}`, name: `Team ${i + 1}`, typeKey: 'service_desk', simplified: false });
    s.projectWorkTypes!.push({ projectId: id, workTypeIds: [...types] });
  }
  s.fieldSchemes = s.fieldSchemes!.map((x) => (x.id === QS.its || x.id === QS.apps ? { ...x, projectIds: [...x.projectIds, ...ids] } : x));
  return s;
}

/** 30 more projects TEAM0..TEAM29 on the incident screens, the incident workflow and field scheme 35. */
function thirtyOnIncidentSetup(): Snapshot {
  const s = fs();
  const ids: string[] = [];
  const types = s.projectWorkTypes!.find((p) => p.projectId === QP.ITS)!.workTypeIds;
  for (let i = 0; i < 30; i++) {
    const id = String(50000 + i);
    ids.push(id);
    s.projects.push({ id, key: `TEAM${i}`, name: `Team ${i + 1}`, typeKey: 'service_desk', simplified: false });
    s.projectWorkTypes!.push({ projectId: id, workTypeIds: [...types] });
  }
  s.fieldSchemes = s.fieldSchemes!.map((x) => (x.id === QS.its ? { ...x, projectIds: [...x.projectIds, ...ids] } : x));
  s.issueTypeScreenSchemes = s.issueTypeScreenSchemes.map((x) => (x.id === '10044' ? { ...x, projectIds: [...x.projectIds, ...ids] } : x));
  s.workflows = s.workflows.map((w) => (w.id === WORKFLOW ? { ...w, projectIds: [...w.projectIds, ...ids] } : w));
  return s;
}

/** Field-configuration fixture with 30 more projects TEAM0..TEAM29 on ITS's field configuration scheme and workflow. */
function thirtyOnFieldConfigs(): Snapshot {
  const s = quillbrookSnapshot();
  const ids: string[] = [];
  for (let i = 0; i < 30; i++) {
    const id = String(50000 + i);
    ids.push(id);
    s.projects.push({ id, key: `TEAM${i}`, name: `Team ${i + 1}`, typeKey: 'software', simplified: false });
  }
  s.fieldConfigSchemes = s.fieldConfigSchemes.map((x) => (x.projectIds.includes(P.ITS) ? { ...x, projectIds: [...x.projectIds, ...ids] } : x));
  s.workflows = s.workflows.map((w) => (w.projectIds.includes(P.ITS) ? { ...w, projectIds: [...w.projectIds, ...ids] } : w));
  // a board whose filter names no project, estimating with Story points: it shows issues from every project
  s.filters = [...s.filters, { id: '10690', name: 'All teams', jql: 'statusCategory != Done ORDER BY Rank ASC', sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 }];
  s.boards = [...s.boards, { id: '10790', name: 'All teams board', type: 'scrum', filterId: '10690', projectKey: null, projectId: null, projectIds: [P.ITS, P.APPS, P.PAPI, P.PDASH, ...ids], estimationFieldId: F.storyPoints, rankFieldId: null, quickFilters: [], subFilterJql: null }];
  return s;
}

describe('the note on projects listed on more than one field scheme is capped', () => {
  it('setRequiredInFieldScheme 35: no row names more than 16 TEAM keys, and the note says how many more', () => {
    const items = rows(thirtyOnTwoSchemes(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    expectCapped(items);
    expect(items.some((i) => /TEAM\d+(, TEAM\d+){7} and 22 more projects are listed on more than one field scheme/.test(i.consequence))).toBe(true);
    // projectKeys keep every key
    expect(items.some((i) => i.projectKeys.filter((k) => k.startsWith('TEAM')).length === 30)).toBe(true);
  });

  it('removeFromFieldScheme 35 and delete: capped too', () => {
    expectCapped(rows(thirtyOnTwoSchemes(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its }));
    expectCapped(rows(thirtyOnTwoSchemes(), QF.severity, { kind: 'delete' }));
  });
});

describe('removeFromScreen, hide and narrowContext rows are capped', () => {
  it('removeFromScreen 10062 with 30 more projects on the incident setup', () => {
    const items = rows(thirtyOnIncidentSetup(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    expectCapped(items);
    const start = items.find((i) => i.area === 'workflows' && i.consequence.includes('"Start work"'))!;
    expect(start.consequence).toMatch(/and \d+ more projects/);
    expect(start.projectKeys.filter((k) => k.startsWith('TEAM'))).toHaveLength(30);
  });

  it('hide in ITS\'s field configuration with 30 more projects using it', () => {
    expectCapped(rows(thirtyOnFieldConfigs(), F.severity, { kind: 'hide', configId: CONFIG.itsIncident }));
  });

  it('narrowContext keeping APPS: the board on a filter naming no project lists at most 8 keys in its "what"', () => {
    const items = rows(thirtyOnFieldConfigs(), F.storyPoints, { kind: 'narrowContext', keepProjectIds: [P.APPS] });
    expectCapped(items);
    const board = items.find((i) => i.objectKind === 'board' && i.objectId === '10790')!;
    expect(board.what).toMatch(/^Board "All teams board" estimates with "Story points estimate" \(shows issues from .* and \d+ more projects\)/);
    expect(board.projectKeys.filter((k) => k.startsWith('TEAM'))).toHaveLength(30);
  });
});
