// Regressions for the crawl: (1) a board whose filter names no project (GET /board/{id}/project answers an
// empty list, test-site board 43) is recorded with every project, not as "location only"; (2) stages that fetch their
// listing again on resume never index into it by an old position, so an item deleted between two invocations does not
// make the resume skip the item that moved under the old index, and records no longer listed are dropped.
import { describe, expect, it } from 'vitest';
import { boardsStage } from '../../src/crawl/boards';
import { fieldConfigsStage } from '../../src/crawl/field-configs';
import { filtersStage } from '../../src/crawl/filters';
import { requestTypesStage } from '../../src/crawl/request-types';
import { cursorParts, seqCursor, startAtOf } from '../../src/crawl/shared';
import { deletedWhileReadWarning, workflowsStage } from '../../src/crawl/workflows';
import { impactOf } from '../../src/impact/engine';
import type { FieldSchemeRec, FilterRec, ProjectRec, Snapshot } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const PROJECTS: ProjectRec[] = [
  { id: '10036', key: 'APPS', name: 'Quillbrook Apps', typeKey: 'software', simplified: false },
  { id: '10037', key: 'PAPI', name: 'Platform API', typeKey: 'software', simplified: false },
  { id: '10039', key: 'ITS', name: 'IT Support', typeKey: 'service_desk', simplified: false },
];

// ---------------------------------------------------------------------------------------------------------------------
// A board whose filter names no project
// ---------------------------------------------------------------------------------------------------------------------

/** Board 43 as the test site answers it: scrum, location PAPI, filter 10056 (no project clause), GET /project -> total 0. */
function board43Routes(projectRoute: Route): Route[] {
  return [
    { path: '/rest/agile/1.0/board?includePrivate=true', paged: { items: [{ id: 43, name: 'Platform API board', type: 'scrum', location: { projectId: 10037, projectKey: 'PAPI' } }], style: 'offset', pageSize: 50 } },
    { path: '/rest/agile/1.0/board?projectTypeLocation=service_desk&includePrivate=true', paged: { items: [], style: 'offset', pageSize: 50 } },
    { path: '/rest/agile/1.0/board/43/configuration', body: { filter: { id: '10056' }, estimation: { type: 'field', field: { fieldId: 'customfield_10067', displayName: 'Story Points' } }, ranking: { rankCustomFieldId: 10019 } } },
    { path: '/rest/agile/1.0/board/43/quickfilter', paged: { items: [], style: 'offset', pageSize: 50 } },
    projectRoute,
  ];
}

/** the test site filter 10056, board 43's filter: no project clause */
const F10056: FilterRec = { id: '10056', name: 'Next release plan', jql: '"Target release date" <= endOfMonth(1) AND statusCategory != Done ORDER BY "Target release date" ASC', sharing: 'global', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 };

async function seededBoardCtx(routes: Route[], filters: FilterRec[] = [F10056]) {
  const jira = fakeJira(routes);
  const f = fakeCtx(jira.fetch);
  await seed(f, 'projects', PROJECTS);
  await seed(f, 'fields', []);
  await seed(f, 'systemFields', []);
  await seed(f, 'filters', filters);
  await seed(f, 'jqlFieldRefs', []);
  return f;
}

describe('boards: a board whose filter names no project', () => {
  it('board project list empty: an empty answer for a board whose configuration was read records every project', async () => {
    const f = await seededBoardCtx(board43Routes({ path: '/rest/agile/1.0/board/43/project', paged: { items: [], style: 'offset', pageSize: 50 } }));
    expect(await boardsStage.run(f.ctx)).toEqual({ done: true, count: 1 });
    const [board] = await f.ctx.read('boards');
    expect(board).toMatchObject({ id: '43', filterId: '10056', projectId: '10037', projectIds: ['10036', '10037', '10039'], estimationFieldId: 'customfield_10067' });
    expect(f.warnings).toEqual([]);
    expect(f.logs).toContain('boards: the filter 10056 of board 43 (Platform API board) restricts no project, so every project is recorded');
  });

  it('board project list not asked for: the read filter, which restricts no project, records every project, so a list Jira would refuse gives no warning', async () => {
    const f = await seededBoardCtx(board43Routes({ path: '/rest/agile/1.0/board/43/project', status: 403 }));
    await boardsStage.run(f.ctx);
    expect((await f.ctx.read('boards'))[0]?.projectIds).toEqual(['10036', '10037', '10039']);
    expect(f.warnings).toEqual([]);
  });

  it('board project list empty but the configuration unread: no filter is known, so the list stays empty', async () => {
    const routes = board43Routes({ path: '/rest/agile/1.0/board/43/project', paged: { items: [], style: 'offset', pageSize: 50 } })
      .filter((r) => !String(r.path).endsWith('/configuration'));
    const f = await seededBoardCtx(routes);
    await boardsStage.run(f.ctx);
    expect((await f.ctx.read('boards'))[0]?.projectIds).toEqual([]);
  });

  it('a board whose filter restricts its projects keeps exactly the list Jira gives', async () => {
    const f = await seededBoardCtx(board43Routes({ path: '/rest/agile/1.0/board/43/project', paged: { items: [{ id: 10037, key: 'PAPI' }], style: 'offset', pageSize: 50 } }), [{ ...F10056, jql: `project = PAPI AND ${F10056.jql}` }]);
    await boardsStage.run(f.ctx);
    expect((await f.ctx.read('boards'))[0]?.projectIds).toEqual(['10037']);
  });

  it('board project list empty and the filter not read: every project is recorded, and the log says why', async () => {
    const f = await seededBoardCtx(board43Routes({ path: '/rest/agile/1.0/board/43/project', paged: { items: [], style: 'offset', pageSize: 50 } }), []);
    await boardsStage.run(f.ctx);
    expect((await f.ctx.read('boards'))[0]?.projectIds).toEqual(['10036', '10037', '10039']);
    expect(f.logs).toContain('boards: board 43 (Platform API board) lists no project and its filter 10056 was not read, so every project is recorded');
  });

  it('the crawled board 43 makes removeFromFieldScheme on APPS\'s scheme give the board estimation row', async () => {
    const f = await seededBoardCtx(board43Routes({ path: '/rest/agile/1.0/board/43/project', paged: { items: [], style: 'offset', pageSize: 50 } }));
    await boardsStage.run(f.ctx);
    const snap: Snapshot = emptySnapshot('r', '2026-12-20T00:00:00Z');
    for (const s of Object.values(snap.stages)) s.status = 'done';
    snap.stages.fieldConfigs.status = 'skipped';
    snap.projects = PROJECTS.slice(0, 2);
    snap.fields = [{ id: 'customfield_10067', name: 'Story Points', typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:float', schemaType: 'number', schemaItems: null, searcherKey: null, isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: ['cf[10067]', 'Story Points'] }];
    const scheme = (id: string, name: string, projectIds: string[], isDefault: boolean): FieldSchemeRec => ({ id, name, description: null, isDefault, projectIds, fieldIds: ['customfield_10067'], reportedFieldsCount: null });
    snap.fieldSchemes = [scheme('1', 'Default Field Scheme', ['10037'], true), scheme('36', 'Quillbrook Apps field scheme', ['10036'], false)];
    snap.boards = (await f.ctx.read('boards')).map((b) => ({ ...b, projectIds: b.projectIds.filter((id) => id !== '10039') }));
    const report = impactOf(snap, 'customfield_10067', { kind: 'removeFromFieldScheme', schemeId: '36' });
    const boardItems = report.groups.flatMap((g) => g.items).filter((i) => i.objectKind === 'board');
    expect(boardItems.some((i) => i.effect === 'BREAKS' || i.effect === 'MAY_CHANGE')).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Resume by id, not by position
// ---------------------------------------------------------------------------------------------------------------------

describe('resume cursors', () => {
  it('seqCursor counts checkpoints and keeps the tail; cursorParts and startAtOf read it back, and the older bare forms', () => {
    expect(seqCursor(null, '43')).toBe('1:43');
    expect(seqCursor('1:43', '44')).toBe('2:44');
    expect(seqCursor('1:34:37', '34:38')).toBe('2:34:38');
    expect(cursorParts('2:34:38')).toEqual({ seq: 2, tail: '34:38' });
    expect(cursorParts('200')).toEqual({ seq: 0, tail: '200' });
    expect(startAtOf('3:200')).toBe(200);
    expect(startAtOf('200')).toBe(200);
    expect(startAtOf(null)).toBe(0);
  });
});

const board = (id: number, name: string) => ({ id, name, type: 'scrum', location: { projectId: 10037, projectKey: 'PAPI' } });
function boardRoutes(list: unknown[]): Route[] {
  const routes: Route[] = [
    { path: '/rest/agile/1.0/board?includePrivate=true', paged: { items: list, style: 'offset', pageSize: 50 } },
    { path: '/rest/agile/1.0/board?projectTypeLocation=service_desk&includePrivate=true', paged: { items: [], style: 'offset', pageSize: 50 } },
  ];
  for (const id of [1, 2, 3, 4]) {
    routes.push({ path: `/rest/agile/1.0/board/${id}/configuration`, body: { filter: { id: `100${id}` }, ranking: {}, estimation: { type: 'none' } } });
    routes.push({ path: `/rest/agile/1.0/board/${id}/quickfilter`, paged: { items: [{ id: id * 10, name: 'Mine', jql: 'Severity = S1' }], style: 'offset', pageSize: 50 } });
    routes.push({ path: `/rest/agile/1.0/board/${id}/project`, paged: { items: [{ id: '10037' }], style: 'offset', pageSize: 50 } });
  }
  return routes;
}
const SEVERITY = { id: 'customfield_10114', name: 'Severity', clauseNames: ['cf[10114]', 'Severity'] };

describe('index cursors into a list re-read on every resume', () => {
  it('boards: a resume from a cursor of the older form lists again, does not skip the next unread board, and drops a deleted one', async () => {
    const f1 = fakeCtx(fakeJira(boardRoutes([board(1, 'A'), board(2, 'B'), board(3, 'C'), board(4, 'D')])).fetch, { outOfTimeAfter: 1 });
    await seed(f1, 'projects', PROJECTS);
    await seed(f1, 'fields', [SEVERITY] as never);
    await seed(f1, 'systemFields', []);
    await seed(f1, 'jqlFieldRefs', []);
    const r1 = await boardsStage.run(f1.ctx);
    expect(r1).toEqual({ done: false, cursor: '1:list1:1', count: 1 });
    expect((await f1.ctx.read('jqlFieldRefs')).map((r) => r.sourceId)).toEqual(['1']);
    // a run checkpointed by an earlier version stored only the boards it read, with the cursor `1:1`
    await f1.ctx.write('boards', (await f1.ctx.read('boards')).slice(0, 1));
    // board A (already read) is deleted before the next invocation
    const f2 = fakeCtx(fakeJira(boardRoutes([board(2, 'B'), board(3, 'C'), board(4, 'D')])).fetch, { store: f1.store, cursor: '1:1' });
    expect(await boardsStage.run(f2.ctx)).toEqual({ done: true, count: 3 });
    expect((await f2.ctx.read('boards')).map((b) => b.id)).toEqual(['2', '3', '4']);
    expect((await f2.ctx.read('jqlFieldRefs')).map((r) => r.sourceId)).toEqual(['2', '3', '4']);
    expect(f2.logs).toContain('boards: 1 no longer listed since the checkpoint; dropped');
  });

  it('boards: a resume reads only the boards not read yet, from the list stored at the checkpoint', async () => {
    const jira = fakeJira(boardRoutes([board(1, 'A'), board(2, 'B'), board(3, 'C')]));
    const f1 = fakeCtx(jira.fetch, { outOfTimeAfter: 2 });
    await seed(f1, 'projects', PROJECTS);
    await seed(f1, 'fields', []);
    await seed(f1, 'systemFields', []);
    await seed(f1, 'jqlFieldRefs', []);
    expect(await boardsStage.run(f1.ctx)).toEqual({ done: false, cursor: '1:list2:2', count: 2 });
    const f2 = fakeCtx(jira.fetch, { store: f1.store, cursor: '1:list2:2' });
    expect(await boardsStage.run(f2.ctx)).toEqual({ done: true, count: 3 });
    for (const id of [1, 2, 3]) expect(jira.calls.filter((c) => c.startsWith(`/rest/agile/1.0/board/${id}/configuration`))).toHaveLength(1);
    expect(jira.calls.filter((c) => c.startsWith('/rest/agile/1.0/board?'))).toHaveLength(2); // each list once, in the first invocation
  });

  it('boards: a stored list shorter than the checkpoint says is never taken as finished: the boards are listed again', async () => {
    const jira = fakeJira(boardRoutes([board(1, 'A'), board(2, 'B'), board(3, 'C')]));
    const f1 = fakeCtx(jira.fetch, { outOfTimeAfter: 1 });
    await seed(f1, 'projects', PROJECTS);
    await seed(f1, 'fields', []);
    await seed(f1, 'systemFields', []);
    await seed(f1, 'jqlFieldRefs', []);
    expect(await boardsStage.run(f1.ctx)).toEqual({ done: false, cursor: '1:list1:1', count: 1 });
    // the stored list lost its unread entries, and the cursor says two boards were read
    await f1.ctx.write('boards', (await f1.ctx.read('boards')).slice(0, 1));
    const f2 = fakeCtx(jira.fetch, { store: f1.store, cursor: '1:list2:1' });
    expect(await boardsStage.run(f2.ctx)).toEqual({ done: true, count: 3 });
    expect((await f2.ctx.read('boards')).map((b) => b.id)).toEqual(['1', '2', '3']);
    expect(f2.logs.some((l) => l.includes('fewer than the 2 the checkpoint read; listing the boards again'))).toBe(true);
    // boards 2 and 3, missing from the store, were read after the new listing: each board's configuration read once
    for (const id of [1, 2, 3]) expect(jira.calls.filter((c) => c.startsWith(`/rest/agile/1.0/board/${id}/configuration`))).toHaveLength(1);
  });

  it('requestTypes: a request type deleted between invocations does not make the resume skip the next one', async () => {
    const rt = (id: string) => ({ id, name: `RT ${id}`, issueTypeId: '10049', groupIds: ['1'] });
    const routes = (types: unknown[]): Route[] => [
      { path: '/rest/servicedeskapi/servicedesk', paged: { items: [{ id: '34', projectId: '10039', projectKey: 'ITS' }], style: 'servicedesk', pageSize: 50 } },
      { path: '/rest/servicedeskapi/servicedesk/34/requesttype', paged: { items: types, style: 'servicedesk', pageSize: 50 } },
      { path: /requesttype\/\d+\/field/, body: { requestTypeFields: [{ fieldId: 'customfield_10114', visible: true, required: false }] } },
    ];
    const f1 = fakeCtx(fakeJira(routes([rt('36'), rt('37'), rt('38'), rt('39')])).fetch, { outOfTimeAfter: 1 });
    await seed(f1, 'projects', PROJECTS);
    const r1 = await requestTypesStage.run(f1.ctx);
    expect(r1).toEqual({ done: false, cursor: '1:34:36', count: 1 });
    // RT 36 (read) is deleted
    const f2 = fakeCtx(fakeJira(routes([rt('37'), rt('38'), rt('39')])).fetch, { store: f1.store, cursor: '1:34:36' });
    expect(await requestTypesStage.run(f2.ctx)).toEqual({ done: true, count: 3 });
    expect((await f2.ctx.read('requestTypes')).map((r) => r.id)).toEqual(['37', '38', '39']);
  });

  it('requestTypes: a desk deleted between invocations does not make the resume skip the next desk', async () => {
    const desk = (id: string, pid: string, key: string) => ({ id, projectId: pid, projectKey: key });
    const routes = (desks: unknown[]): Route[] => [
      { path: '/rest/servicedeskapi/servicedesk', paged: { items: desks, style: 'servicedesk', pageSize: 50 } },
      { path: /servicedesk\/\d+\/requesttype$|servicedesk\/\d+\/requesttype\?/, paged: { items: [{ id: '1', name: 'Ask', issueTypeId: '10049', groupIds: [] }], style: 'servicedesk', pageSize: 50 } },
      { path: /requesttype\/\d+\/field/, body: { requestTypeFields: [] } },
    ];
    const f1 = fakeCtx(fakeJira(routes([desk('31', '1', 'A'), desk('32', '2', 'B'), desk('33', '3', 'C')])).fetch, { outOfTimeAfter: 1 });
    await seed(f1, 'projects', []);
    expect(await requestTypesStage.run(f1.ctx)).toEqual({ done: false, cursor: '1:31:1', count: 1 });
    // desk 31 (read) is deleted; under the old desk index the resume started at desk 33 and never read desk 32
    const f2 = fakeCtx(fakeJira(routes([desk('32', '2', 'B'), desk('33', '3', 'C')])).fetch, { store: f1.store, cursor: '1:31:1' });
    expect(await requestTypesStage.run(f2.ctx)).toEqual({ done: true, count: 2 });
    expect((await f2.ctx.read('requestTypes')).map((r) => r.serviceDeskId)).toEqual(['32', '33']);
  });

  it('workflows: a workflow deleted between invocations does not make the resume skip the next one, and is reported', async () => {
    const wf = (n: number) => ({ id: `wf-${n}`, name: `Workflow ${n}`, transitions: [] });
    const routes = (list: unknown[]): Route[] => [
      { path: '/rest/api/3/workflows/search?expand=values.transitions&orderBy=created', paged: { items: list, style: 'offset', pageSize: 50, extra: () => ({ statuses: [] }) } },
      { path: /\/workflow\/wf-\d+\/projectUsages/, body: { projects: { values: [{ id: '10036' }] } } },
      { path: /\/workflow\/wf-\d+\/workflowSchemes/, body: { workflowSchemes: { values: [] } } },
    ];
    const f1 = fakeCtx(fakeJira(routes([wf(1), wf(2), wf(3), wf(4)])).fetch, { outOfTimeAfter: 1 });
    await seed(f1, 'fields', []);
    expect(await workflowsStage.run(f1.ctx)).toEqual({ done: false, cursor: '1:1:wf-1', count: 1 });
    const jira2 = fakeJira(routes([wf(2), wf(3), wf(4)]));
    const f2 = fakeCtx(jira2.fetch, { store: f1.store, cursor: '1:1:wf-1' });
    expect(await workflowsStage.run(f2.ctx)).toEqual({ done: true, count: 4 });
    // wf-2 moved up to position 0, where the resume reads (the page from the last workflow read): it is not skipped
    expect((await f2.ctx.read('workflows')).map((w) => w.id)).toEqual(['wf-1', 'wf-2', 'wf-3', 'wf-4']);
    expect(jira2.calls.filter((c) => c.startsWith('/rest/api/3/workflows/search'))[0]).toContain('startAt=0');
    // wf-1, read before it was deleted, stays in the snapshot, and the stage says so
    expect(f2.warnings).toEqual([deletedWhileReadWarning(4, 3)]);
  });

  it('fieldConfigs: a configuration deleted between invocations does not make the resume skip the next one', async () => {
    const cfg = (id: number) => ({ id, name: `Config ${id}`, isDefault: id === 10000 });
    const routes = (list: unknown[]): Route[] => [
      { path: '/rest/api/3/fieldconfiguration', paged: { items: list, style: 'offset', pageSize: 50 } },
      { path: /\/fieldconfiguration\/\d+\/fields/, paged: { items: [{ id: 'customfield_10114', isHidden: false, isRequired: true }], style: 'offset', pageSize: 50 } },
      { path: '/rest/api/3/fieldconfigurationscheme', paged: { items: [], style: 'offset', pageSize: 50 } },
      { path: '/rest/api/3/fieldconfigurationscheme/mapping', paged: { items: [], style: 'offset', pageSize: 50 } },
    ];
    const f1 = fakeCtx(fakeJira(routes([cfg(10000), cfg(10100), cfg(10200), cfg(10300)])).fetch, { outOfTimeAfter: 2 });
    await seed(f1, 'projects', []);
    expect(await fieldConfigsStage.run(f1.ctx)).toEqual({ done: false, cursor: '1:list:10100', count: 4 });
    // a cursor of the older form (`<seq>:<id>`, before the list was stored) lists again: configuration 10000 (read) is
    // deleted, so index 2 of the new list is 10300, and an index cursor would have skipped 10200
    const f2 = fakeCtx(fakeJira(routes([cfg(10100), cfg(10200), cfg(10300)])).fetch, { store: f1.store, cursor: '1:10100' });
    expect(await fieldConfigsStage.run(f2.ctx)).toEqual({ done: true, count: 3 });
    expect((await f2.ctx.read('fieldConfigItems')).map((i) => i.configId)).toEqual(['10100', '10200', '10300']);
  });

  it('fieldConfigs: when the checkpoint\'s configuration is itself gone, every configuration without stored items is read', async () => {
    const cfg = (id: number) => ({ id, name: `Config ${id}`, isDefault: false });
    const routes = (list: unknown[]): Route[] => [
      { path: '/rest/api/3/fieldconfiguration', paged: { items: list, style: 'offset', pageSize: 50 } },
      { path: /\/fieldconfiguration\/\d+\/fields/, paged: { items: [{ id: 'customfield_10114', isHidden: true, isRequired: false }], style: 'offset', pageSize: 50 } },
      { path: '/rest/api/3/fieldconfigurationscheme', paged: { items: [], style: 'offset', pageSize: 50 } },
      { path: '/rest/api/3/fieldconfigurationscheme/mapping', paged: { items: [], style: 'offset', pageSize: 50 } },
    ];
    const f1 = fakeCtx(fakeJira(routes([cfg(10000), cfg(10100), cfg(10200)])).fetch, { outOfTimeAfter: 2 });
    await seed(f1, 'projects', []);
    expect(await fieldConfigsStage.run(f1.ctx)).toEqual({ done: false, cursor: '1:list:10100', count: 3 });
    // a cursor of the older form lists again
    const jira2 = fakeJira(routes([cfg(10000), cfg(10200)]));
    const f2 = fakeCtx(jira2.fetch, { store: f1.store, cursor: '1:10100' });
    expect(await fieldConfigsStage.run(f2.ctx)).toEqual({ done: true, count: 2 });
    expect((await f2.ctx.read('fieldConfigItems')).map((i) => i.configId)).toEqual(['10000', '10200']);
    expect(jira2.calls.filter((c) => /\/fieldconfiguration\/\d+\/fields/.test(c)).map((c) => c.split('/')[5])).toEqual(['10200']);
  });

  const FILTER_SEARCH = '/rest/api/3/filter/search?expand=jql,sharePermissions,subscriptions,favouritedCount&overrideSharePermissions=true&orderBy=id';
  const filter = (n: number) => ({ id: String(10000 + n), name: `Filter ${n}`, jql: 'project = APPS' });
  const range = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => filter(from + i));

  it('filters: filters deleted before the checkpoint do not make the resume skip unread ones (orderBy=id, anchored resume)', async () => {
    // 40 filters, served 10 per page; the first invocation reads two pages (the second overlapping the first by one:
    // 10001-10019) and checkpoints at startAt 19
    const f1 = fakeCtx(fakeJira([{ path: FILTER_SEARCH, paged: { items: range(1, 40), style: 'offset', pageSize: 10 } }]).fetch, { outOfTimeAfter: 2 });
    await seed(f1, 'fields', []);
    await seed(f1, 'systemFields', []);
    expect(await filtersStage.run(f1.ctx)).toEqual({ done: false, cursor: '1:19', count: 19 });
    // two read filters are deleted: under the old startAt the resume began at 10022 and never read 10020, 10021
    const after = range(1, 40).filter((x) => x.id !== '10003' && x.id !== '10004');
    const jira2 = fakeJira([{ path: FILTER_SEARCH, paged: { items: after, style: 'offset', pageSize: 10 } }]);
    const f2 = fakeCtx(jira2.fetch, { store: f1.store, cursor: '1:19' });
    expect((await filtersStage.run(f2.ctx)).done).toBe(true);
    const ids = (await f2.ctx.read('filters')).map((x) => x.id);
    for (const n of [20, 21, 22, 23, 40]) expect(ids).toContain(String(10000 + n));
    expect(jira2.calls.map(decodeURIComponent)[0]).toBe(`${FILTER_SEARCH}&startAt=9&maxResults=100`);
  });

  it('filters: more deletions than the back-off step back off further until a stored filter sits at startAt', async () => {
    const f1 = fakeCtx(fakeJira([{ path: FILTER_SEARCH, paged: { items: range(1, 40), style: 'offset', pageSize: 10 } }]).fetch, { outOfTimeAfter: 2 });
    await seed(f1, 'fields', []);
    await seed(f1, 'systemFields', []);
    expect(await filtersStage.run(f1.ctx)).toEqual({ done: false, cursor: '1:19', count: 19 });
    // twelve read filters are deleted: index 9 of the new list is 10022, unread, so the page there cannot anchor
    const after = range(13, 40);
    const jira2 = fakeJira([{ path: FILTER_SEARCH, paged: { items: after, style: 'offset', pageSize: 10 } }]);
    const f2 = fakeCtx(jira2.fetch, { store: f1.store, cursor: '1:19' });
    expect((await filtersStage.run(f2.ctx)).done).toBe(true);
    const ids = new Set((await f2.ctx.read('filters')).map((x) => x.id));
    for (let n = 20; n <= 40; n++) expect(ids.has(String(10000 + n))).toBe(true);
    // each page after the first starts at the last filter of the page before (one filter of overlap)
    expect(jira2.calls.map((c) => new URL(c, 'https://x.invalid').searchParams.get('startAt'))).toEqual(['9', '0', '9', '18']);
  });
});
