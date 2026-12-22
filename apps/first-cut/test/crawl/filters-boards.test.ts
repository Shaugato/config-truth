import { describe, expect, it } from 'vitest';
import { boardsStage } from '../../src/crawl/boards';
import { filtersStage, parseFilter, subscriptionCountOf } from '../../src/crawl/filters';
import type { JqlFieldRef } from '../../src/model/types';
import { BOARDS_RAW, BOARD_1_CONFIG_RAW, BOARD_1_PROJECTS_RAW, BOARD_1_QUICK_FILTERS_RAW, BOARD_2_CONFIG_RAW, BOARD_2_PROJECTS_RAW, BOARD_2_QUICK_FILTERS_RAW, FILTERS_RAW } from '../fixtures/jira/filters-boards';
import { FIELDS, SYSTEM_FIELDS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import type { FakeCtx } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const FILTER_PATH = '/rest/api/3/filter/search?expand=jql,sharePermissions,subscriptions,favouritedCount&overrideSharePermissions=true&orderBy=id';

const FILTER_REFS: JqlFieldRef[] = [
  { sourceKind: 'filter', sourceId: '10010', subId: null, fieldId: 'customfield_10001', form: 'NAME', asWritten: 'Severity', place: 'where' },
  { sourceKind: 'filter', sourceId: '10010', subId: null, fieldId: 'customfield_10002', form: 'ID', asWritten: 'cf[10002]', place: 'orderBy' },
  { sourceKind: 'filter', sourceId: '10012', subId: null, fieldId: 'customfield_10003', form: 'NAME', asWritten: '"Customer"', place: 'where' },
  { sourceKind: 'filter', sourceId: '10012', subId: null, fieldId: 'customfield_10001', form: 'ID', asWritten: 'customfield_10001', place: 'where' },
];

describe('filters stage', () => {
  it('writes filters with sharing and the JQL field references', async () => {
    const jira = fakeJira([{ path: FILTER_PATH, paged: { items: FILTERS_RAW, style: 'offset', pageSize: 2 } }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    await seed(f, 'systemFields', SYSTEM_FIELDS);
    expect(await filtersStage.run(f.ctx)).toEqual({ done: true, count: 3 });
    expect(await f.ctx.read('filters')).toEqual([
      { id: '10010', name: 'Critical open bugs', jql: FILTERS_RAW[0]!.jql, sharing: 'project,loggedin', sharedProjectIds: ['10000'], favouritedCount: 4, subscriptionCount: 2 },
      { id: '10011', name: 'Mentions of severity in text', jql: FILTERS_RAW[1]!.jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 },
      { id: '10012', name: 'Customer escalations', jql: FILTERS_RAW[2]!.jql, sharing: 'global', sharedProjectIds: [], favouritedCount: 1, subscriptionCount: 0 },
    ]);
    expect(await f.ctx.read('jqlFieldRefs')).toEqual(FILTER_REFS);
    // the second page starts at the last filter of the first (one filter of overlap, read once)
    expect(jira.calls.map(decodeURIComponent)).toEqual([`${FILTER_PATH}&startAt=0&maxResults=100`, `${FILTER_PATH}&startAt=1&maxResults=100`]);
  });

  it('keeps the projects a filter is shared with, from project and projectRole shares, deduplicated, ids as strings', () => {
    const raw = {
      ...FILTERS_RAW[0]!,
      sharePermissions: [
        { id: 1, type: 'project', project: { id: 10039, key: 'ITS' } },
        { id: 2, type: 'projectRole', project: { id: '10036', key: 'APPS' }, role: { id: 10002, name: 'Administrators' } },
        { id: 3, type: 'project', project: { id: '10039', key: 'ITS' } },
        { id: 4, type: 'group', group: { name: 'jira-admins' } },
        { id: 5, type: 'loggedin' },
        { id: 6, type: 'project' },
      ],
    };
    const f = parseFilter(raw);
    expect(f?.sharedProjectIds).toEqual(['10039', '10036']);
    expect(f?.sharing).toBe('project,projectRole,group,loggedin');
    expect(parseFilter({ ...raw, sharePermissions: undefined })?.sharedProjectIds).toEqual([]);
  });

  it('counts subscriptions whether filter/search sends them as an array or GET /filter/{id} sends {size, items}', () => {
    // filter/search?expand=subscriptions: a plain array of subscriptions
    const searched = { ...FILTERS_RAW[0]!, subscriptions: [{ id: 1, user: { accountId: 'a' } }, { id: 2, group: { name: 'jira-admins' } }, { id: 3, user: { accountId: 'b' } }] };
    expect(parseFilter(searched)?.subscriptionCount).toBe(3);
    expect(subscriptionCountOf([])).toBe(0);
    // GET /filter/{id}: the {size, items} page object
    expect(subscriptionCountOf({ size: 5, items: [], 'max-results': 1000 })).toBe(5);
    expect(subscriptionCountOf({ items: [{ id: 1 }, { id: 2 }] })).toBe(2);
    expect(subscriptionCountOf(undefined)).toBe(0);
    expect(subscriptionCountOf('nonsense')).toBe(0);
  });

  it('checkpoints between pages and resumes without duplicating filters or refs', async () => {
    const jira = fakeJira([{ path: FILTER_PATH, paged: { items: FILTERS_RAW, style: 'offset', pageSize: 2 } }]);
    const first = fakeCtx(jira.fetch, { outOfTimeAfter: 1 });
    await seed(first, 'fields', FIELDS);
    await seed(first, 'systemFields', SYSTEM_FIELDS);
    expect(await filtersStage.run(first.ctx)).toEqual({ done: false, cursor: '1:2', count: 2 });
    expect((await first.ctx.read('filters')).map((f) => f.id)).toEqual(['10010', '10011']);
    expect(await first.ctx.read('jqlFieldRefs')).toEqual(FILTER_REFS.slice(0, 2));

    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '1:2' });
    expect(await filtersStage.run(second.ctx)).toEqual({ done: true, count: 3 });
    expect((await second.ctx.read('filters')).map((f) => f.id)).toEqual(['10010', '10011', '10012']);
    expect(await second.ctx.read('jqlFieldRefs')).toEqual(FILTER_REFS);
    // the resume reads from a little before its startAt (here 0): the filters re-read there replace their copies; its
    // next page starts at the last filter of the page before
    expect(jira.calls.map(decodeURIComponent)).toEqual([
      `${FILTER_PATH}&startAt=0&maxResults=100`,
      `${FILTER_PATH}&startAt=0&maxResults=100`,
      `${FILTER_PATH}&startAt=1&maxResults=100`,
    ]);
  });

  it('a resumed page re-reads a filter already stored: its record and refs are replaced, not doubled', async () => {
    const jira = fakeJira([{ path: FILTER_PATH, paged: { items: FILTERS_RAW, style: 'offset', pageSize: 2 } }]);
    const f = fakeCtx(jira.fetch, { cursor: '0' });
    await seed(f, 'fields', FIELDS);
    await seed(f, 'systemFields', SYSTEM_FIELDS);
    await seed(f, 'filters', [{ ...parseFilter(FILTERS_RAW[0])!, name: 'stale name' }]);
    await seed(f, 'jqlFieldRefs', [{ ...FILTER_REFS[0]!, asWritten: 'stale' }]);
    expect(await filtersStage.run(f.ctx)).toEqual({ done: true, count: 3 });
    expect((await f.ctx.read('filters')).map((x) => x.name)).toEqual(['Critical open bugs', 'Mentions of severity in text', 'Customer escalations']);
    expect(await f.ctx.read('jqlFieldRefs')).toEqual(FILTER_REFS);
  });

  it('skips the stage on a 403 first call', async () => {
    const jira = fakeJira([{ path: FILTER_PATH, status: 403 }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    expect(await filtersStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(f.warnings[0]).toMatch(/^filters: 403 on first call/);
    expect(await f.ctx.read('filters')).toEqual([]);
  });
});

const boardRoutes: Route[] = [
  { path: '/rest/agile/1.0/board?includePrivate=true', paged: { items: BOARDS_RAW, style: 'offsetNoTotal', pageSize: 2 } },
  { path: '/rest/agile/1.0/board/1/configuration', body: BOARD_1_CONFIG_RAW },
  { path: '/rest/agile/1.0/board/1/quickfilter', paged: { items: BOARD_1_QUICK_FILTERS_RAW, style: 'offsetNoTotal', pageSize: 2 } },
  { path: '/rest/agile/1.0/board/2/configuration', body: BOARD_2_CONFIG_RAW },
  { path: '/rest/agile/1.0/board/2/quickfilter', paged: { items: BOARD_2_QUICK_FILTERS_RAW, style: 'offsetNoTotal', pageSize: 50 } },
  // the projects each board shows issues from: board 1 (two pages, one id as a number), board 2; board 3 answers 404
  { path: '/rest/agile/1.0/board/1/project', paged: { items: BOARD_1_PROJECTS_RAW, style: 'offsetNoTotal', pageSize: 1 } },
  { path: '/rest/agile/1.0/board/2/project', paged: { items: BOARD_2_PROJECTS_RAW, style: 'offsetNoTotal', pageSize: 50 } },
  // board 3: its configuration cannot be read (404), its quick filters can
  { path: '/rest/agile/1.0/board/3/quickfilter', paged: { items: [], style: 'offsetNoTotal', pageSize: 50 } },
];

const BOARD_REFS: JqlFieldRef[] = [
  { sourceKind: 'board_quick_filter', sourceId: '1', subId: '11', fieldId: 'customfield_10001', form: 'NAME', asWritten: 'Severity', place: 'where' },
  { sourceKind: 'board_quick_filter', sourceId: '1', subId: '12', fieldId: 'customfield_10002', form: 'NAME', asWritten: '"Story Points"', place: 'where' },
  { sourceKind: 'board_sub_filter', sourceId: '2', subId: null, fieldId: 'customfield_10003', form: 'NAME', asWritten: 'Customer', place: 'where' },
];

async function seededBoards(f: FakeCtx): Promise<void> {
  await seed(f, 'fields', FIELDS);
  await seed(f, 'systemFields', SYSTEM_FIELDS);
  // the filters stage ran: the boards' filters 10010 and 10012 are stored (a board filter not stored is a warning)
  await seed(f, 'filters', FILTERS_RAW.map((r) => parseFilter(r)!));
  await seed(f, 'jqlFieldRefs', FILTER_REFS);
}

describe('boards stage', () => {
  it('writes boards with configuration and quick filters and appends to the filters stage refs', async () => {
    const jira = fakeJira(boardRoutes);
    const f = fakeCtx(jira.fetch);
    await seededBoards(f);
    expect(await boardsStage.run(f.ctx)).toEqual({ done: true, count: 3 });
    expect(await f.ctx.read('boards')).toEqual([
      {
        id: '1',
        name: 'DEV board',
        type: 'scrum',
        filterId: '10010',
        projectKey: 'DEV',
        projectId: '10000',
        projectIds: ['10000', '10001'],
        estimationFieldId: 'customfield_10002',
        rankFieldId: 'customfield_10019',
        quickFilters: [
          { id: '11', name: 'Only critical', jql: 'Severity = Critical' },
          { id: '12', name: 'Unestimated', jql: '"Story Points" is EMPTY' },
          { id: '13', name: 'Mine', jql: 'assignee = currentUser()' },
        ],
        subFilterJql: null,
      },
      // board 2's filter names no project: every recorded project (none are seeded here), and its list is not asked for
      { id: '2', name: 'Support kanban', type: 'kanban', filterId: '10012', projectKey: 'SUP', projectId: '10001', projectIds: [], estimationFieldId: null, rankFieldId: 'customfield_10019', quickFilters: [], subFilterJql: BOARD_2_CONFIG_RAW.subQuery.query },
      { id: '3', name: 'Orphan board', type: 'kanban', filterId: null, projectKey: null, projectId: null, projectIds: [], estimationFieldId: null, rankFieldId: null, quickFilters: [], subFilterJql: null },
    ]);
    expect(await f.ctx.read('jqlFieldRefs')).toEqual([...FILTER_REFS, ...BOARD_REFS]);
    expect(f.warnings).toEqual([
      'boards: 404 on /rest/agile/1.0/board/3/configuration; the configuration of board 3 (Orphan board) could not be read',
      'boards: 404 on /rest/agile/1.0/board/3/project; the projects board 3 (Orphan board) shows issues from could not be read',
    ]);
    expect(jira.calls.filter((c) => c.startsWith('/rest/agile/1.0/board?includePrivate=true'))).toHaveLength(2);
    expect(jira.calls.filter((c) => c.startsWith('/rest/agile/1.0/board?projectTypeLocation=service_desk&includePrivate=true'))).toHaveLength(1);
    expect(jira.calls.filter((c) => c.includes('board/1/quickfilter'))).toHaveLength(2);
    // the project list is read only where the filter's JQL does not decide: board 1 (its JQL names DEV, which no
    // recorded project matches here) takes two pages, board 3 (configuration not read) one; board 2 (its read filter
    // limits no project) none
    expect(jira.calls.filter((c) => /\/board\/\d+\/project\?/.test(c))).toEqual([
      '/rest/agile/1.0/board/1/project?startAt=0&maxResults=50',
      '/rest/agile/1.0/board/1/project?startAt=1&maxResults=50',
      '/rest/agile/1.0/board/3/project?startAt=0&maxResults=50',
    ]);
  });

  it('checkpoints per board and resumes without duplicating boards or refs', async () => {
    const jira = fakeJira(boardRoutes);
    const first = fakeCtx(jira.fetch, { outOfTimeAfter: 1 });
    await seededBoards(first);
    expect(await boardsStage.run(first.ctx)).toEqual({ done: false, cursor: '1:list1:1', count: 1 });
    expect(await first.ctx.read('jqlFieldRefs')).toEqual([...FILTER_REFS, ...BOARD_REFS.slice(0, 2)]);

    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '1:list1:1' });
    expect(await boardsStage.run(second.ctx)).toEqual({ done: true, count: 3 });
    expect((await second.ctx.read('boards')).map((b) => b.id)).toEqual(['1', '2', '3']);
    expect(await second.ctx.read('jqlFieldRefs')).toEqual([...FILTER_REFS, ...BOARD_REFS]);
    expect(jira.calls.filter((c) => c.includes('board/1/configuration'))).toHaveLength(1);
    // the resume went on from the stored list: the boards were listed once
  });

  it('a 400 or 403 on a board\'s project list is a warning and an empty list', async () => {
    const jira = fakeJira([
      ...boardRoutes.filter((r) => !String(r.path).endsWith('/project')),
      { path: '/rest/agile/1.0/board/1/project', status: 403 },
      { path: '/rest/agile/1.0/board/2/project', status: 400 },
      { path: '/rest/agile/1.0/board/3/project', paged: { items: [], style: 'offsetNoTotal', pageSize: 50 } },
    ]);
    const f = fakeCtx(jira.fetch);
    await seededBoards(f);
    expect(await boardsStage.run(f.ctx)).toEqual({ done: true, count: 3 });
    expect((await f.ctx.read('boards')).map((b) => b.projectIds)).toEqual([[], [], []]);
    // board 2's list is not asked for (its read filter limits no project), so its 400 never comes
    expect(f.warnings).toEqual([
      'boards: 403 on /rest/agile/1.0/board/1/project; the projects board 1 (DEV board) shows issues from could not be read',
      'boards: 404 on /rest/agile/1.0/board/3/configuration; the configuration of board 3 (Orphan board) could not be read',
    ]);
  });

  it('skips the stage on a 403 (no Jira Software) and leaves the filters stage refs alone', async () => {
    const jira = fakeJira([{ path: '/rest/agile/1.0/board?includePrivate=true', status: 403 }]);
    const f = fakeCtx(jira.fetch);
    await seededBoards(f);
    expect(await boardsStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(await f.ctx.read('boards')).toEqual([]);
    expect(await f.ctx.read('jqlFieldRefs')).toEqual(FILTER_REFS);
    expect(f.warnings).toEqual(['boards: 403 on first call /rest/agile/1.0/board?includePrivate=true&startAt=0&maxResults=50; Jira Software is not licensed or the app may not read boards']);
  });
});
