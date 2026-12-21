// Regressions for the filters and boards stages:
// (1) a board's project set is decided from its filter's JQL, not from an empty GET /board/{id}/project answer: a
//     filter naming only a deleted project reaches no project (board 43 fallback);
// (2) a filter with no project clause records every project even when Jira's list names the project of an issue the
//     board holds now;
// (3) boards located in a service-desk project (only GET /board?projectTypeLocation=service_desk lists them) are read;
// (4) saved-filter clauses (`filter = 10052`, request, savedFilter, searchRequest) are followed: the including filter,
//     quick filter or sub-filter inherits the rows of the filter it names, written `filter = 10052 -> Severity`.
// Shapes are the test site's (20 Dec 2026 read-only probe): filters 10052/10053/10056, boards 41 (ITS, service desk) and 43.
import { describe, expect, it } from 'vitest';
import { SERVICE_DESK_BOARDS_PATH, SOFTWARE_BOARDS_PATH, boardsStage } from '../../src/crawl/boards';
import { inheritedFilterRefs, isInheritedRef, viaFilterAsWritten, viaFilters } from '../../src/crawl/filter-inclusions';
import { filtersStage, parseFilter } from '../../src/crawl/filters';
import { findJqlFieldRefs, findJqlFilterInclusions, jqlHasOrderBy, jqlProjectSet } from '../../src/crawl/jql-refs';
import { impactOf } from '../../src/impact/engine';
import type { FieldRec, FilterRec, JqlFieldRef, ProjectRec, SystemFieldRec } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { fakeCtx, seed } from './fake-ctx';
import type { FakeCtx } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const PROJECTS: ProjectRec[] = [
  { id: '10036', key: 'APPS', name: 'Quillbrook Apps', typeKey: 'software', simplified: false },
  { id: '10037', key: 'PAPI', name: 'Platform API', typeKey: 'software', simplified: false },
  { id: '10038', key: 'PDASH', name: 'Partner Dashboard', typeKey: 'software', simplified: false },
  { id: '10039', key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', simplified: false },
];
const SOFTWARE_ONLY = PROJECTS.filter((p) => p.typeKey === 'software');

const field = (n: number, name: string, typeKey: string): FieldRec => ({
  id: `customfield_${n}`, name, typeKey, schemaType: 'option', schemaItems: null, searcherKey: null, isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: [`cf[${n}]`, name],
});
const FIELDS: FieldRec[] = [
  field(10114, 'Severity', 'com.atlassian.jira.plugin.system.customfieldtypes:select'),
  field(10115, 'Customer impact', 'com.atlassian.jira.plugin.system.customfieldtypes:select'),
  field(10118, 'Target release date', 'com.atlassian.jira.plugin.system.customfieldtypes:datepicker'),
];
const SYSTEM: SystemFieldRec[] = [
  { id: 'project', name: 'Project', clauseNames: ['project'] },
  { id: 'assignee', name: 'Assignee', clauseNames: ['assignee'] },
  { id: 'statusCategory', name: 'Status Category', clauseNames: ['statusCategory'] },
  { id: 'created', name: 'Created', clauseNames: ['created', 'createdDate'] },
  { id: 'summary', name: 'Summary', clauseNames: ['summary'] },
];

const rawFilter = (id: string, name: string, jql: string) => ({ id, name, jql, owner: { accountId: 'a', displayName: 'Ana' }, sharePermissions: [{ type: 'global' }], subscriptions: [], favouritedCount: 0 });
const F10052 = rawFilter('10052', 'Open S1 incidents', 'project in (APPS, ITS) AND Severity = "S1 Critical" AND statusCategory != Done ORDER BY created DESC');
const F10053 = rawFilter('10053', 'Severity by customer impact', 'cf[10114] is not EMPTY AND "Customer impact" in ("Most customers", "All customers") ORDER BY Severity ASC, created DESC');
const F10056 = rawFilter('10056', 'Next release plan', '"Target release date" <= endOfMonth(1) AND statusCategory != Done ORDER BY "Target release date" ASC');
const filterRec = (raw: unknown): FilterRec => parseFilter(raw)!;

const FILTER_PATH = '/rest/api/3/filter/search?expand=jql,sharePermissions,subscriptions,favouritedCount&overrideSharePermissions=true&orderBy=id';

async function runFilters(raws: unknown[], o: { pageSize?: number; outOfTimeAfter?: number } = {}): Promise<FakeCtx> {
  const jira = fakeJira([{ path: FILTER_PATH, paged: { items: raws, style: 'offset', pageSize: o.pageSize ?? 100 } }]);
  const f = fakeCtx(jira.fetch, o.outOfTimeAfter === undefined ? {} : { outOfTimeAfter: o.outOfTimeAfter });
  await seed(f, 'fields', FIELDS);
  await seed(f, 'systemFields', SYSTEM);
  await filtersStage.run(f.ctx);
  return f;
}

const bySource = (refs: readonly JqlFieldRef[], id: string) => refs.filter((r) => r.sourceId === id).map((r) => `${r.fieldId}|${r.form}|${r.place}|${r.asWritten}`);

// ---------------------------------------------------------------------------------------------------------------------
// Saved-filter clauses
// ---------------------------------------------------------------------------------------------------------------------

describe('findJqlFilterInclusions (saved-filter clauses)', () => {
  it('finds filter, request, savedFilter and searchRequest clauses with =, !=, in and not in, quoted or not, in any case', () => {
    expect(findJqlFilterInclusions('filter = 10052')).toEqual([{ asWritten: 'filter = 10052', values: ['10052'] }]);
    expect(findJqlFilterInclusions('filter = "Open S1 incidents" AND assignee is EMPTY')).toEqual([{ asWritten: 'filter = "Open S1 incidents"', values: ['Open S1 incidents'] }]);
    expect(findJqlFilterInclusions('savedFilter in (10052, "Next release plan")')).toEqual([{ asWritten: 'savedFilter in (10052, "Next release plan")', values: ['10052', 'Next release plan'] }]);
    expect(findJqlFilterInclusions('project = APPS AND (request = 10052 OR searchRequest != 10053)').map((i) => i.values)).toEqual([['10052'], ['10053']]);
    expect(findJqlFilterInclusions('Filter not in (10052) AND NOT "filter" = 10056').map((i) => i.asWritten)).toEqual(['Filter not in (10052)', '"filter" = 10056']);
  });

  it('ignores values, text searches, ORDER BY and operators Jira refuses for the clause', () => {
    expect(findJqlFilterInclusions('summary ~ "filter = 10052"')).toEqual([]);
    expect(findJqlFilterInclusions('labels in (filter) ORDER BY filter ASC')).toEqual([]);
    expect(findJqlFilterInclusions('filter is EMPTY')).toEqual([]);
  });

  it('a saved-filter clause is never a custom-field reference, even when a custom field has that name', () => {
    const custom = [{ id: 'customfield_10200', name: 'Filter', clauseNames: ['cf[10200]', 'Filter'] }];
    expect(findJqlFieldRefs('filter = 10052', custom, [])).toEqual([]);
    expect(findJqlFieldRefs('filter = 10052', FIELDS, SYSTEM)).toEqual([]);
  });

  it('jqlHasOrderBy sees only a top-level ORDER BY', () => {
    expect(jqlHasOrderBy('filter = 10053')).toBe(false);
    expect(jqlHasOrderBy('filter = 10053 order by created DESC')).toBe(true);
    expect(jqlHasOrderBy('summary ~ "order by"')).toBe(false);
  });

  it('viaFilters reads an inherited row back; a direct row gives null', () => {
    expect(viaFilterAsWritten('10052', 'Severity')).toBe('filter = 10052 -> Severity');
    expect(viaFilters('filter = 10060 -> filter = 10052 -> "Severity"')).toEqual({ filterIds: ['10060', '10052'], asWritten: '"Severity"' });
    expect(viaFilters('Severity')).toBeNull();
    expect(viaFilters('"filter = 10052 -> x"')).toBeNull();
  });
});

describe('filters stage: saved-filter clauses', () => {
  it('filter 10060 `filter = "Open S1 incidents" AND assignee is EMPTY` inherits 10052\'s Severity row, written through 10052', async () => {
    const f = await runFilters([F10052, F10053, F10056, rawFilter('10060', 'My unassigned S1s', 'filter = "Open S1 incidents" AND assignee is EMPTY')]);
    const refs = await f.ctx.read('jqlFieldRefs');
    expect(bySource(refs, '10060')).toEqual(['customfield_10114|NAME|where|filter = 10052 -> Severity']);
    // 10052's ORDER BY names no seeded field, so nothing else; 10052 itself is unchanged
    expect(bySource(refs, '10052')).toEqual(['customfield_10114|NAME|where|Severity']);
    expect(f.warnings).toEqual([]);
  });

  it('an included ORDER BY counts only while the including JQL has none of its own (search: `filter = 10053` came back in 10053\'s order)', async () => {
    const f = await runFilters([F10053, rawFilter('10061', 'Sorted', 'filter = 10053'), rawFilter('10062', 'Resorted', 'filter = 10053 ORDER BY created DESC')]);
    const refs = await f.ctx.read('jqlFieldRefs');
    expect(bySource(refs, '10061')).toEqual([
      'customfield_10114|ID|where|filter = 10053 -> cf[10114]',
      'customfield_10115|NAME|where|filter = 10053 -> "Customer impact"',
      'customfield_10114|NAME|orderBy|filter = 10053 -> Severity',
    ]);
    expect(bySource(refs, '10062')).toEqual([
      'customfield_10114|ID|where|filter = 10053 -> cf[10114]',
      'customfield_10115|NAME|where|filter = 10053 -> "Customer impact"',
    ]);
  });

  it('follows inclusions transitively, by id and by name in any letter case, and cuts a loop', async () => {
    const f = await runFilters([
      F10052,
      rawFilter('10060', 'My unassigned S1s', 'filter = "open s1 incidents" AND assignee is EMPTY'),
      rawFilter('10063', 'Wrapper', 'savedFilter in (10060) OR filter = 10063'),
      rawFilter('10064', 'Loop A', 'filter = 10065'),
      rawFilter('10065', 'Loop B', 'filter = 10064 AND Severity is not EMPTY'),
    ]);
    const refs = await f.ctx.read('jqlFieldRefs');
    expect(bySource(refs, '10063')).toEqual(['customfield_10114|NAME|where|filter = 10060 -> filter = 10052 -> Severity']);
    expect(bySource(refs, '10064')).toEqual(['customfield_10114|NAME|where|filter = 10065 -> Severity']);
    expect(bySource(refs, '10065')).toEqual(['customfield_10114|NAME|where|Severity']);
    expect(f.logs.some((l) => l.includes('includes filter 10063, which includes it back'))).toBe(true);
  });

  it('a clause naming a filter that was not read is a warning; a shared name follows every filter with it (logged)', async () => {
    const f = await runFilters([F10052, rawFilter('10070', 'Open S1 incidents', 'Severity = "S2 High"'), rawFilter('10071', 'Uses both', 'filter = "Open S1 incidents" OR filter = 99999')]);
    const refs = await f.ctx.read('jqlFieldRefs');
    expect(bySource(refs, '10071')).toEqual(['customfield_10114|NAME|where|filter = 10052 -> Severity', 'customfield_10114|NAME|where|filter = 10070 -> Severity']);
    expect(f.warnings).toEqual(['filters: no filter "99999" is visible to the app; filter 10071 (Uses both) includes it (filter = 99999), so the fields that filter names are not in the reports for filter 10071 (Uses both)']);
    expect(f.logs).toContain('filters: filter 10071 (Uses both) includes filter "Open S1 incidents", a name 2 filters share (10052, 10070); the fields of each are counted');
  });

  it('inherited rows are written only once every filter is read, so a page read before the included filter misses nothing', async () => {
    // 10060 sits on the first page, 10080 (which it includes) on the second
    const raws = [rawFilter('10060', 'Includes later', 'filter = 10080'), F10056, rawFilter('10080', 'Later', 'Severity = "S1 Critical"')];
    const jira = fakeJira([{ path: FILTER_PATH, paged: { items: raws, style: 'offset', pageSize: 2 } }]);
    const first = fakeCtx(jira.fetch, { outOfTimeAfter: 1 });
    await seed(first, 'fields', FIELDS);
    await seed(first, 'systemFields', SYSTEM);
    const r1 = await filtersStage.run(first.ctx);
    expect(r1.done).toBe(false);
    expect((await first.ctx.read('jqlFieldRefs')).some(isInheritedRef)).toBe(false);
    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: r1.done ? null : r1.cursor });
    expect((await filtersStage.run(second.ctx)).done).toBe(true);
    const refs = await second.ctx.read('jqlFieldRefs');
    expect(bySource(refs, '10060')).toEqual(['customfield_10114|NAME|where|filter = 10080 -> Severity']);
    expect(refs.filter(isInheritedRef)).toHaveLength(1);
  });

  it('inheritedFilterRefs ignores inherited rows handed in and recomputes them', () => {
    const filters = [filterRec(F10052), filterRec(rawFilter('10060', 'x', 'filter = 10052'))];
    const direct: JqlFieldRef[] = [
      { sourceKind: 'filter', sourceId: '10052', subId: null, fieldId: 'customfield_10114', form: 'NAME', asWritten: 'Severity', place: 'where' },
      { sourceKind: 'filter', sourceId: '10060', subId: null, fieldId: 'customfield_10114', form: 'NAME', asWritten: 'filter = 10052 -> stale', place: 'where' },
    ];
    expect(inheritedFilterRefs(filters, direct, { warn: () => undefined, log: () => undefined }).map((r) => r.asWritten)).toEqual(['filter = 10052 -> Severity']);
  });

  it('the Severity delete report has an item for the including filter', async () => {
    const f = await runFilters([F10052, rawFilter('10060', 'My unassigned S1s', 'filter = "Open S1 incidents" AND assignee is EMPTY')]);
    const snap = emptySnapshot('r', '2026-12-20T00:00:00Z');
    for (const s of Object.values(snap.stages)) s.status = 'done';
    snap.projects = PROJECTS;
    snap.fields = FIELDS;
    snap.systemFields = SYSTEM;
    snap.filters = await f.ctx.read('filters');
    snap.jqlFieldRefs = await f.ctx.read('jqlFieldRefs');
    const report = impactOf(snap, 'customfield_10114', { kind: 'delete' });
    const ids = report.groups.flatMap((g) => g.items).filter((i) => i.objectKind === 'filter').map((i) => i.objectId);
    expect(ids).toContain('10052');
    expect(ids).toContain('10060');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Boards: project sets, service-desk boards and saved-filter clauses
// ---------------------------------------------------------------------------------------------------------------------

interface BoardSpec {
  id: number;
  name: string;
  type?: string;
  location?: { projectId: number; projectKey: string };
  filterId: string;
  listed: unknown[];
  quickFilters?: { id: number; name: string; jql: string }[];
  subQuery?: string;
}

function boardRoutes(software: BoardSpec[], desk: BoardSpec[] | { status: number }, extra: Route[] = []): Route[] {
  const all = [...software, ...(Array.isArray(desk) ? desk : [])];
  const entry = (b: BoardSpec) => (b.type === undefined ? { id: b.id } : { id: b.id, name: b.name, type: b.type, ...(b.location ? { location: b.location } : {}) });
  const routes: Route[] = [
    ...extra,
    { path: SOFTWARE_BOARDS_PATH, paged: { items: software.map(entry), style: 'offset', pageSize: 50 } },
    Array.isArray(desk) ? { path: SERVICE_DESK_BOARDS_PATH, paged: { items: desk.map(entry), style: 'offset', pageSize: 50 } } : { path: SERVICE_DESK_BOARDS_PATH, status: desk.status },
  ];
  for (const b of all) {
    routes.push({ path: `/rest/agile/1.0/board/${b.id}/configuration`, body: { id: b.id, name: b.name, type: b.type ?? 'kanban', filter: { id: b.filterId }, ...(b.subQuery ? { subQuery: { query: b.subQuery } } : {}), ranking: { rankCustomFieldId: 10019 } } });
    routes.push({ path: `/rest/agile/1.0/board/${b.id}/quickfilter`, paged: { items: (b.quickFilters ?? []).map((q) => ({ ...q, boardId: b.id })), style: 'offset', pageSize: 50 } });
    routes.push({ path: `/rest/agile/1.0/board/${b.id}/project`, paged: { items: b.listed, style: 'offset', pageSize: 50 } });
  }
  return routes;
}

async function runBoards(routes: Route[], o: { filters?: unknown[]; projects?: ProjectRec[]; refs?: JqlFieldRef[] } = {}): Promise<FakeCtx> {
  const f = fakeCtx(fakeJira(routes).fetch);
  await seed(f, 'projects', o.projects ?? PROJECTS);
  await seed(f, 'fields', FIELDS);
  await seed(f, 'systemFields', SYSTEM);
  await seed(f, 'filters', (o.filters ?? [F10052, F10053, F10056]).map(filterRec));
  await seed(f, 'jqlFieldRefs', o.refs ?? []);
  await boardsStage.run(f.ctx);
  return f;
}

const PAPI_LISTED = [{ id: '10037', key: 'PAPI' }];
const B43: BoardSpec = { id: 43, name: 'Platform API board', type: 'scrum', location: { projectId: 10037, projectKey: 'PAPI' }, filterId: '10056', listed: [] };
const B41: BoardSpec = { id: 41, name: 'ITS', type: 'kanban', location: { projectId: 10039, projectKey: 'ITS' }, filterId: '10051', listed: [{ id: '10039', key: 'ITS' }], quickFilters: [{ id: 55, name: 'S1 only', jql: 'Severity = "S1 Critical"' }] };

describe('jqlProjectSet', () => {
  const resolve = (v: string) => PROJECTS.find((p) => p.id === v || p.key.toLowerCase() === v.toLowerCase() || p.name.toLowerCase() === v.toLowerCase())?.id ?? null;
  it('gives the projects a top-level AND-ed project clause names, ids, keys or names', () => {
    expect(jqlProjectSet('project in (APPS, ITS) AND Severity = "S1 Critical" ORDER BY created DESC', resolve)).toEqual(['10036', '10039']);
    expect(jqlProjectSet('project = 10037', resolve)).toEqual(['10037']);
    expect(jqlProjectSet('"Target release date" <= endOfMonth(1) AND project = "Platform API"', resolve)).toEqual(['10037']);
    expect(jqlProjectSet('(project = APPS OR project = ITS) AND statusCategory != Done', resolve)).toEqual(['10036', '10039']);
    expect(jqlProjectSet('project in (APPS, ITS) AND project = APPS', resolve)).toEqual(['10036']);
  });
  it('gives null when no project set is guaranteed', () => {
    expect(jqlProjectSet('"Target release date" <= endOfMonth(1) AND statusCategory != Done ORDER BY "Target release date" ASC', resolve)).toBeNull();
    // Jira's own example (jira-software.json, GET /board/{boardId}/project)
    expect(jqlProjectSet('project in (ABC, BCD) OR reporter = admin', resolve)).toBeNull();
    expect(jqlProjectSet('project != APPS', resolve)).toBeNull();
    expect(jqlProjectSet('NOT project = APPS', resolve)).toBeNull();
    expect(jqlProjectSet('project in projectsWhereUserHasRole("Developers")', resolve)).toBeNull();
    expect(jqlProjectSet('', resolve)).toBeNull();
  });
  it('a project that no longer exists gives an empty set, not null', () => {
    expect(jqlProjectSet('project = "CTSSW" ORDER BY Rank ASC', resolve)).toEqual([]);
  });
});

describe('boards stage: the projects a board reaches', () => {
  it('a filter with no project clause stores every project, even when board/project lists one project from an issue on the board now', async () => {
    const f = await runBoards(boardRoutes([{ ...B43, listed: PAPI_LISTED }], []));
    expect((await f.ctx.read('boards'))[0]?.projectIds).toEqual(['10036', '10037', '10038', '10039']);
    expect(f.logs).toContain('boards: the filter 10056 of board 43 (Platform API board) restricts no project, so every project is recorded');
  });

  it('test-site board 43 (empty list, filter 10056 names no project) still stores every project', async () => {
    const f = await runBoards(boardRoutes([B43], []));
    expect((await f.ctx.read('boards'))[0]?.projectIds).toEqual(['10036', '10037', '10038', '10039']);
  });

  it('a filter that names only a deleted project gives an empty list, not every project (the test site filter 10000 `project = "CTSSW"`)', async () => {
    const f = await runBoards(boardRoutes([{ ...B43, id: 1, name: 'CTSSW board', filterId: '10000' }], []), { filters: [rawFilter('10000', 'Filter for CTSSW board', 'project = "CTSSW" ORDER BY Rank ASC')] });
    expect((await f.ctx.read('boards'))[0]?.projectIds).toEqual([]);
  });

  it('a filter with a project clause stores the projects the JQL names; Jira\'s list, which they hold, is not asked for', async () => {
    const f = await runBoards(boardRoutes([{ ...B43, id: 42, name: 'Quillbrook incident board', filterId: '10052', listed: [{ id: '10039' }] }], []));
    expect((await f.ctx.read('boards'))[0]?.projectIds).toEqual(['10036', '10039']);
    expect(f.ctx.counter.calls).toBe(2 + 2);
  });
});

describe('boards stage: boards in service-desk projects', () => {
  it('a board only the service_desk listing returns is stored with its refs; the two lists are merged by id', async () => {
    const f = await runBoards(boardRoutes([B43], [B41, B43]), { filters: [F10052, F10056, rawFilter('10051', 'Filter for ITS', 'project = ITS ORDER BY Rank ASC')] });
    const boards = await f.ctx.read('boards');
    expect(boards.map((b) => b.id)).toEqual(['43', '41']);
    expect(boards[1]).toMatchObject({ id: '41', name: 'ITS', projectId: '10039', filterId: '10051', projectIds: ['10039'] });
    expect(bySource(await f.ctx.read('jqlFieldRefs'), '41')).toEqual(['customfield_10114|NAME|where|Severity']);
    expect(f.warnings).toEqual([]);
  });

  it('a refused service-desk listing is a warning when a service-desk project was recorded, and the software boards are still read', async () => {
    const f = await runBoards(boardRoutes([B43], { status: 400 }));
    expect((await f.ctx.read('boards')).map((b) => b.id)).toEqual(['43']);
    expect(f.warnings).toEqual([`boards: 400 on ${SERVICE_DESK_BOARDS_PATH}&startAt=0&maxResults=50; boards located in service-desk projects could not be listed (ITS)`]);
  });

  it('without a service-desk project a refused service-desk listing is only logged', async () => {
    const f = await runBoards(boardRoutes([B43], { status: 404 }), { projects: SOFTWARE_ONLY });
    expect(f.warnings).toEqual([]);
    expect(f.logs.some((l) => l.startsWith('boards: 404 on /rest/agile/1.0/board?projectTypeLocation=service_desk') && l.endsWith('no service-desk project was recorded'))).toBe(true);
  });

  it('a resume whose service-desk listing is refused keeps the stored service-desk boards', async () => {
    const routes = boardRoutes([B43], [B41]);
    const first = fakeCtx(fakeJira(routes).fetch, { outOfTimeAfter: 1 });
    await seed(first, 'projects', PROJECTS);
    await seed(first, 'fields', FIELDS);
    await seed(first, 'systemFields', SYSTEM);
    await seed(first, 'filters', [filterRec(F10056)]);
    await seed(first, 'jqlFieldRefs', []);
    const r1 = await boardsStage.run(first.ctx);
    expect(r1).toEqual({ done: false, cursor: '1:list1:43', count: 1 });
    // board 41 is read on the second invocation (from the stored list); a third one, resuming from a cursor of the older
    // form `<seq>:<id>` (which lists the boards again), sees the service-desk list refused
    const second = fakeCtx(fakeJira(routes).fetch, { store: first.store, kvs: first.kvs, cursor: '1:list1:43' });
    expect(await boardsStage.run(second.ctx)).toEqual({ done: true, count: 2 });
    const third = fakeCtx(fakeJira(boardRoutes([B43], { status: 403 })).fetch, { store: first.store, kvs: first.kvs, cursor: '2:41' });
    expect(await boardsStage.run(third.ctx)).toEqual({ done: true, count: 2 });
    expect((await third.ctx.read('boards')).map((b) => b.id)).toEqual(['43', '41']);
    expect(bySource(await third.ctx.read('jqlFieldRefs'), '41')).toEqual(['customfield_10114|NAME|where|Severity']);
  });

  it('a private board (listed without name or type) takes both from its configuration; a 403 on a configuration is a warning, not a failure', async () => {
    const priv: BoardSpec = { id: 44, name: 'Private triage', filterId: '10052', listed: [{ id: '10036' }] };
    const refused: BoardSpec = { id: 45, name: '', filterId: '10052', listed: [] };
    const routes = boardRoutes([B43, priv, refused], [], [{ path: '/rest/agile/1.0/board/45/configuration', status: 403 }]);
    const f = await runBoards(routes);
    const boards = await f.ctx.read('boards');
    expect(boards.map((b) => [b.id, b.name, b.type])).toEqual([['43', 'Platform API board', 'scrum'], ['44', 'Private triage', 'kanban'], ['45', '', '']]);
    expect(f.warnings).toEqual(['boards: 403 on /rest/agile/1.0/board/45/configuration; board 45 could not be read (a private board or one the app may not see): its filter, quick filters, estimation and rank are not known']);
  });
});

describe('boards stage: saved-filter clauses in quick filters and sub-filters', () => {
  const filterRefs: JqlFieldRef[] = [
    { sourceKind: 'filter', sourceId: '10052', subId: null, fieldId: 'customfield_10114', form: 'NAME', asWritten: 'Severity', place: 'where' },
    { sourceKind: 'filter', sourceId: '10053', subId: null, fieldId: 'customfield_10114', form: 'ID', asWritten: 'cf[10114]', place: 'where' },
    { sourceKind: 'filter', sourceId: '10053', subId: null, fieldId: 'customfield_10115', form: 'NAME', asWritten: '"Customer impact"', place: 'where' },
    { sourceKind: 'filter', sourceId: '10053', subId: null, fieldId: 'customfield_10114', form: 'NAME', asWritten: 'Severity', place: 'orderBy' },
    { sourceKind: 'filter', sourceId: '10060', subId: null, fieldId: 'customfield_10114', form: 'NAME', asWritten: 'filter = 10052 -> Severity', place: 'where' },
  ];

  it('a quick filter or sub-filter that includes a filter inherits its where-clause rows (its own and inherited), not its ORDER BY', async () => {
    const board: BoardSpec = {
      ...B43,
      id: 42,
      name: 'Quillbrook incident board',
      filterId: '10056',
      quickFilters: [{ id: 51, name: 'S1s', jql: 'filter = "Open S1 incidents"' }, { id: 52, name: 'By impact', jql: 'filter = 10053' }, { id: 53, name: 'Mine', jql: 'savedFilter = 10060 AND assignee = currentUser()' }],
      subQuery: 'filter != 10052',
    };
    const filters = [F10052, F10053, F10056, rawFilter('10060', 'My unassigned S1s', 'filter = 10052 AND assignee is EMPTY')];
    const f = await runBoards(boardRoutes([board], []), { filters, refs: filterRefs });
    const refs = (await f.ctx.read('jqlFieldRefs')).filter((r) => r.sourceKind !== 'filter');
    expect(refs.map((r) => `${r.sourceKind}|${r.subId}|${r.fieldId}|${r.form}|${r.place}|${r.asWritten}`)).toEqual([
      'board_quick_filter|51|customfield_10114|NAME|where|filter = 10052 -> Severity',
      'board_quick_filter|52|customfield_10114|ID|where|filter = 10053 -> cf[10114]',
      'board_quick_filter|52|customfield_10115|NAME|where|filter = 10053 -> "Customer impact"',
      'board_quick_filter|53|customfield_10114|NAME|where|filter = 10060 -> filter = 10052 -> Severity',
      'board_sub_filter|null|customfield_10114|NAME|where|filter = 10052 -> Severity',
    ]);
    expect(f.warnings).toEqual([]);
  });

  it('a quick filter naming a filter that was not read is a warning', async () => {
    const board: BoardSpec = { ...B43, quickFilters: [{ id: 57, name: 'Gone', jql: 'filter = "Retired list"' }] };
    const f = await runBoards(boardRoutes([board], []), { refs: filterRefs });
    expect(f.warnings).toEqual(['boards: no filter "Retired list" is visible to the app; quick filter 57 (Gone) of board 43 (Platform API board) includes it (filter = "Retired list"), so the fields that filter names are not in the reports for quick filter 57 (Gone) of board 43 (Platform API board)']);
  });
});
