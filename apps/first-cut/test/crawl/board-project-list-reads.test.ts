// The boards stage asks Jira for a board's project list (GET /rest/agile/1.0/board/{id}/project) only when the board
// filter's JQL does not decide the board's projects: the configuration or the filter was not read, the configuration
// names no filter, or the JQL names a project value no recorded project matches. Jira's list holds only projects the
// JQL guarantees or whose issues are on the board now, so with the JQL read it adds nothing, and on a site with many
// boards the call would cost one Jira call per board for no change.
import { describe, expect, it } from 'vitest';
import { boardsStage } from '../../src/crawl/boards';
import type { FieldRec, FilterRec, ProjectRec } from '../../src/model/types';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const PROJECTS: ProjectRec[] = [
  { id: '10036', key: 'APPS', name: 'Harbour Apps', typeKey: 'software', simplified: false },
  { id: '10037', key: 'PAPI', name: 'Payments API', typeKey: 'software', simplified: false },
  { id: '10038', key: 'PDASH', name: 'Partner Dashboard', typeKey: 'software', simplified: false },
  { id: '10039', key: 'ITS', name: 'IT Support', typeKey: 'service_desk', simplified: false },
];
const ALL = PROJECTS.map((p) => p.id);
const SEVERITY: FieldRec = {
  id: 'customfield_10114', name: 'Severity', typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:select', schemaType: 'option', schemaItems: null,
  searcherKey: null, isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: ['cf[10114]', 'Severity'],
};
const filter = (id: string, name: string, jql: string): FilterRec => ({ id, name, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
const OPEN_S1 = filter('10052', 'Open S1 incidents', 'project in (APPS, ITS) AND Severity = "S1 Critical" AND statusCategory != Done');
const NEXT_RELEASE = filter('10056', 'Next release plan', 'duedate <= endOfMonth(1) ORDER BY duedate ASC');
const OLD_PROJECT = filter('10057', 'Legacy intake', 'project = LEGACY ORDER BY created DESC');

interface Board {
  id: number;
  filterId: string;
  /** what Jira's /project answers, as it would on the site */
  listed: { id: string; key: string }[];
}

function routes(boards: Board[], extra: Route[] = []): Route[] {
  return [
    { path: '/rest/agile/1.0/board?includePrivate=true', paged: { items: boards.map((b) => ({ id: b.id, name: `Board ${b.id}`, type: 'kanban', location: { projectId: 10036, projectKey: 'APPS' } })), style: 'offset', pageSize: 50 } },
    { path: '/rest/agile/1.0/board?projectTypeLocation=service_desk&includePrivate=true', paged: { items: [], style: 'offset', pageSize: 50 } },
    ...boards.flatMap((b): Route[] => [
      { path: `/rest/agile/1.0/board/${b.id}/configuration`, body: { id: b.id, name: `Board ${b.id}`, type: 'kanban', filter: { id: b.filterId } } },
      { path: `/rest/agile/1.0/board/${b.id}/quickfilter`, paged: { items: [], style: 'offset', pageSize: 50 } },
      { path: `/rest/agile/1.0/board/${b.id}/project`, paged: { items: b.listed, style: 'offset', pageSize: 50 } },
    ]),
    ...extra,
  ];
}

async function run(boards: Board[], stored: FilterRec[], extra: Route[] = []) {
  const jira = fakeJira(routes(boards, extra));
  const f = fakeCtx(jira.fetch);
  await seed(f, 'projects', PROJECTS);
  await seed(f, 'fields', [SEVERITY]);
  await seed(f, 'systemFields', [{ id: 'project', name: 'Project', clauseNames: ['project'] }]);
  await seed(f, 'filters', stored);
  await seed(f, 'jqlFieldRefs', []);
  expect(await boardsStage.run(f.ctx)).toEqual({ done: true, count: boards.length });
  const projectCalls = jira.calls.filter((c) => /\/board\/\d+\/project\?/.test(c));
  return { f, calls: jira.calls, projectCalls, boards: await f.ctx.read('boards') };
}

describe('boards: the board project list is read only when the filter JQL does not decide', () => {
  it('a board on a stored filter makes 2 calls (configuration, quick filters), not 3, and stores the same projects Jira lists', async () => {
    // board 42: filter names APPS and ITS, Jira lists ITS and APPS; board 43: filter names no project, Jira lists none
    const r = await run([{ id: 42, filterId: '10052', listed: [{ id: '10039', key: 'ITS' }, { id: '10036', key: 'APPS' }] }, { id: 43, filterId: '10056', listed: [] }], [OPEN_S1, NEXT_RELEASE]);
    expect(r.projectCalls).toEqual([]);
    // 2 board lists, then 2 calls per board
    expect(r.f.ctx.counter.calls).toBe(2 + 2 * 2);
    expect([...(r.boards[0]?.projectIds ?? [])].sort()).toEqual(['10036', '10039']);
    expect(r.boards[1]?.projectIds).toEqual(ALL);
    expect(r.f.warnings).toEqual([]);
  });

  it('a board filter the filters stage did not store is read by id, and its JQL then decides without the list', async () => {
    const r = await run([{ id: 42, filterId: '10052', listed: [{ id: '10039', key: 'ITS' }] }], [], [{ path: '/rest/api/3/filter/10052?overrideSharePermissions=true', body: { id: '10052', name: OPEN_S1.name, jql: OPEN_S1.jql } }]);
    expect(r.projectCalls).toEqual([]);
    expect(r.calls.filter((c) => c.startsWith('/rest/api/3/filter/10052'))).toHaveLength(1);
    expect([...(r.boards[0]?.projectIds ?? [])].sort()).toEqual(['10036', '10039']);
  });

  it('the list is still read when the JQL names a project no recorded project matches, and what Jira lists is kept', async () => {
    const r = await run([{ id: 44, filterId: '10057', listed: [{ id: '10090', key: 'LEGACY' }] }], [OLD_PROJECT]);
    expect(r.projectCalls).toEqual(['/rest/agile/1.0/board/44/project?startAt=0&maxResults=50']);
    expect(r.boards[0]?.projectIds).toEqual(['10090']);
  });

  it('the list is still read when the board filter could not be read', async () => {
    const r = await run([{ id: 45, filterId: '10058', listed: [{ id: '10037', key: 'PAPI' }] }], [], [{ path: '/rest/api/3/filter/10058?overrideSharePermissions=true', status: 404 }]);
    expect(r.projectCalls).toEqual(['/rest/agile/1.0/board/45/project?startAt=0&maxResults=50']);
    expect(r.boards[0]?.projectIds).toEqual(['10037']);
  });
});
