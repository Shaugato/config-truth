// Regressions for the boards stage: whether a quick filter (or sub-filter) that includes a filter the app
// cannot see is a warning (and so reaches Not covered) is decided from the filters stage's outcome, not from how many
// filters it stored. A filters stage that ran and found none (done, count 0) leaves the gap as a warning.
import { describe, expect, it } from 'vitest';
import { boardsStage } from '../../src/crawl/boards';
import { notCovered } from '../../src/impact/text';
import { emptySnapshot } from '../../src/model/types';
import type { FieldRec, FilterRec, ProjectRec, Stage, StageMeta } from '../../src/model/types';
import { fakeCtx, seed } from './fake-ctx';
import type { FakeCtxOptions } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const projects: ProjectRec[] = [{ id: '10036', key: 'APPS', name: 'Quillbrook Apps', typeKey: 'software', simplified: false }];
const severity: FieldRec = {
  id: 'customfield_10114', name: 'Severity', typeKey: 'select', schemaType: 'option', schemaItems: null, searcherKey: null, isLocked: false,
  lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: ['cf[10114]', 'Severity'],
};
const BOARD_FILTER: FilterRec = {
  id: '10099', name: 'APPS board filter', jql: 'project = APPS ORDER BY Rank ASC', sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0,
};
const WARNING = 'boards: no filter "Open S1 incidents" is visible to the app';

function routes(): Route[] {
  const base = '/rest/agile/1.0/board/42';
  return [
    { path: '/rest/agile/1.0/board?includePrivate=true', paged: { items: [{ id: 42, name: 'APPS board', type: 'kanban', location: { projectId: 10036, projectKey: 'APPS' } }], style: 'offset', pageSize: 50 } },
    { path: '/rest/agile/1.0/board?projectTypeLocation=service_desk&includePrivate=true', paged: { items: [], style: 'offset', pageSize: 50 } },
    { path: `${base}/configuration`, body: { id: 42, name: 'APPS board', type: 'kanban', filter: { id: BOARD_FILTER.id } } },
    { path: `${base}/quickfilter`, paged: { items: [{ id: 7, name: 'Critical', jql: 'filter = "Open S1 incidents"' }], style: 'offset', pageSize: 50 } },
    { path: `${base}/project`, paged: { items: [{ id: '10036' }], style: 'offset', pageSize: 50 } },
    { path: `/rest/api/3/filter/${BOARD_FILTER.id}?overrideSharePermissions=true`, body: { id: BOARD_FILTER.id, name: BOARD_FILTER.name, jql: BOARD_FILTER.jql } },
  ];
}

function stagesWithFilters(status: StageMeta['status'], warnings: string[] = []): Record<Stage, StageMeta> {
  const stages = emptySnapshot('r', '').stages;
  for (const s of ['projects', 'fields'] as const) stages[s] = { ...stages[s], status: 'done' };
  stages.filters = { ...stages.filters, status, count: 0, warnings };
  return stages;
}

async function run(filters: FilterRec[], o: FakeCtxOptions = {}) {
  const f = fakeCtx(fakeJira(routes()).fetch, o);
  await seed(f, 'projects', projects);
  await seed(f, 'fields', [severity]);
  await seed(f, 'systemFields', [{ id: 'project', name: 'Project', clauseNames: ['project'] }]);
  await seed(f, 'filters', filters);
  await seed(f, 'jqlFieldRefs', []);
  await boardsStage.run(f.ctx);
  return f;
}

function notCoveredOf(filtersMeta: StageMeta, boardWarnings: string[]): string[] {
  const snap = emptySnapshot('r', '2026-12-21T00:00:00.000Z');
  snap.stages.filters = filtersMeta;
  snap.stages.boards = { ...snap.stages.boards, status: 'done', count: 1, warnings: boardWarnings };
  return notCovered(snap);
}

describe('boards: an unread filter inclusion when the filters stage stored no filter', () => {
  it('filters stage done with count 0: the quick filter inclusion is a warning and reaches Not covered', async () => {
    const stages = stagesWithFilters('done');
    const f = await run([], { stages });
    expect(f.warnings.filter((w) => w.startsWith(WARNING))).toHaveLength(1);
    expect(f.logs.some((l) => l.includes('Open S1 incidents') && l.includes('filters stage was'))).toBe(false);
    expect(notCoveredOf(stages.filters, f.warnings).some((l) => l.includes('Open S1 incidents'))).toBe(true);
  });

  it('outside the consumer (no stage metas) and no filter stored: the inclusion is a warning', async () => {
    const f = await run([]);
    expect(f.warnings.filter((w) => w.startsWith(WARNING))).toHaveLength(1);
  });

  it('filters stage skipped (refused): the inclusion is only logged; Not covered names the filters stage instead', async () => {
    const refusal = 'filters: 403 on first call /rest/api/3/filter/search; the app may not search filters on this site';
    const stages = stagesWithFilters('skipped', [refusal]);
    const f = await run([], { stages });
    expect(f.warnings.some((w) => w.includes('Open S1 incidents'))).toBe(false);
    expect(f.logs.some((l) => l.startsWith(WARNING) && l.endsWith('(the filters stage was skipped)'))).toBe(true);
    expect(notCoveredOf(stages.filters, f.warnings).some((l) => l.includes('filters'))).toBe(true);
  });

  it('filters stage done with one unrelated filter: still a warning (unchanged)', async () => {
    const other: FilterRec = { ...BOARD_FILTER, id: '10001', name: 'Something else', jql: 'project = APPS' };
    const f = await run([other], { stages: stagesWithFilters('done') });
    expect(f.warnings.filter((w) => w.startsWith(WARNING))).toHaveLength(1);
  });
});
