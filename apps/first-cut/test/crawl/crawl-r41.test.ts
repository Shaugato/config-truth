// Regressions for the crawl:
// (1) a board whose filter limits its projects only through an AND-ed `filter = N` clause is stored with that filter's
//     projects, by the same rule as the engine's jqlProjectScope, not with every project;
// (2) a saved-filter clause naming a filter the crawl did not read is a gap: the filters and boards warnings reach the
//     report's Not covered list through gapWarnings;
// (3) a refused board project list still stores the projects the read configuration and filter give.
import { describe, expect, it } from 'vitest';
import { boardsStage } from '../../src/crawl/boards';
import { filtersStage } from '../../src/crawl/filters';
import { jqlProjectSet } from '../../src/crawl/jql-refs';
import type { IncludedFilters } from '../../src/crawl/jql-refs';
import { boardReachIds } from '../../src/impact/dependents';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { jqlProjectScope } from '../../src/impact/jql-scope';
import { gapWarnings, notCovered } from '../../src/impact/text';
import { emptySnapshot } from '../../src/model/types';
import type { BoardRec, FieldRec, FilterRec, ProjectRec, StageMeta } from '../../src/model/types';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const projects: ProjectRec[] = [
  { id: '10036', key: 'APPS', name: 'Quillbrook Apps', typeKey: 'software', simplified: false },
  { id: '10037', key: 'PAPI', name: 'Platform API', typeKey: 'software', simplified: false },
  { id: '10038', key: 'PDASH', name: 'Platform Dashboard', typeKey: 'software', simplified: false },
  { id: '10039', key: 'ITS', name: 'IT Support', typeKey: 'service_desk', simplified: false },
];
const ALL = ['10036', '10037', '10038', '10039'];
const fld = (n: number, name: string, typeKey: string): FieldRec => ({
  id: `customfield_${n}`, name, typeKey, schemaType: 'string', schemaItems: null, searcherKey: null, isLocked: false, lastUsedType: null,
  lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: [`cf[${n}]`, name],
});
const severity = fld(10114, 'Severity', 'com.atlassian.jira.plugin.system.customfieldtypes:select');
const effort = fld(10117, 'Effort points', 'com.atlassian.jira.plugin.system.customfieldtypes:float');
const target = fld(10118, 'Target release date', 'com.atlassian.jira.plugin.system.customfieldtypes:datepicker');
const filter = (id: string, name: string, jql: string): FilterRec => ({
  id, name, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0,
});
const f10052 = filter('10052', 'Open S1 incidents', 'project in (APPS, ITS) AND Severity = "S1 Critical" AND statusCategory != Done');
const f10056 = filter('10056', 'Next release plan', '"Target release date" <= endOfMonth(1) ORDER BY "Target release date" ASC');
const f10060 = filter('10060', 'Unassigned S1', 'filter = 10052 AND assignee is EMPTY');
const resolve = (v: string) => projects.find((p) => p.key.toLowerCase() === v.trim().toLowerCase() || p.id === v.trim() || p.name.toLowerCase() === v.trim().toLowerCase())?.id ?? null;
const includedFrom = (filters: readonly FilterRec[]): IncludedFilters => (v) =>
  filters.filter((f) => f.id === v.trim() || f.name.trim().toLowerCase() === v.trim().toLowerCase());
const meta = (stage: StageMeta['stage'], status: StageMeta['status'], warnings: string[] = []): StageMeta =>
  ({ stage, status, startedAt: null, finishedAt: null, count: 1, calls: 0, warnings, error: null });

function boardRoutes(id: number, filterId: string, projectList: Route['paged'] | null, quick: { id: number; name: string; jql: string }[] = []): Route[] {
  const base = `/rest/agile/1.0/board/${id}`;
  return [
    { path: '/rest/agile/1.0/board?includePrivate=true', paged: { items: [{ id, name: `Board ${id}`, type: 'kanban', location: { projectId: 10036, projectKey: 'APPS' } }], style: 'offset', pageSize: 50 } },
    { path: '/rest/agile/1.0/board?projectTypeLocation=service_desk&includePrivate=true', paged: { items: [], style: 'offset', pageSize: 50 } },
    { path: `${base}/configuration`, body: { id, name: `Board ${id}`, type: 'kanban', filter: { id: filterId }, ranking: { rankCustomFieldId: 10019 }, estimation: { type: 'field', field: { fieldId: 'customfield_10117' } } } },
    { path: `${base}/quickfilter`, paged: { items: quick, style: 'offset', pageSize: 50 } },
    projectList === null ? { path: `${base}/project`, status: 403 } : { path: `${base}/project`, paged: projectList },
  ];
}

async function runBoards(routes: Route[], filters: FilterRec[]) {
  const f = fakeCtx(fakeJira(routes).fetch);
  await seed(f, 'projects', projects);
  await seed(f, 'fields', [severity, effort, target]);
  await seed(f, 'systemFields', [{ id: 'project', name: 'Project', clauseNames: ['project'] }]);
  await seed(f, 'filters', filters);
  await seed(f, 'jqlFieldRefs', []);
  const r = await boardsStage.run(f.ctx);
  return { f, r, boards: await f.ctx.read('boards') };
}

/** A field-schemes snapshot: Default (PAPI, PDASH) holds Effort points and Target release date; ITS's and APPS's hold Severity and Target. */
function schemesSnapshot(boards: BoardRec[], filters: FilterRec[]) {
  const snap = emptySnapshot('r', '2026-12-21T00:00:00.000Z');
  for (const s of Object.keys(snap.stages)) snap.stages[s as keyof typeof snap.stages] = meta(s as StageMeta['stage'], s === 'fieldConfigs' ? 'skipped' : 'done');
  snap.stages.fieldConfigs.warnings = ['fieldConfigs: not used on this site; x'];
  snap.projects = projects;
  snap.fields = [severity, effort, target];
  snap.systemFields = [{ id: 'project', name: 'Project', clauseNames: ['project'] }];
  snap.filters = filters;
  snap.boards = boards;
  snap.fieldSchemes = [
    { id: '1', name: 'Default Field Scheme', description: null, isDefault: true, projectIds: ['10037', '10038'], fieldIds: ['customfield_10117', 'customfield_10118'], reportedFieldsCount: null },
    { id: '35', name: 'ITS field scheme', description: null, isDefault: false, projectIds: ['10039'], fieldIds: ['customfield_10114', 'customfield_10117', 'customfield_10118'], reportedFieldsCount: null },
    { id: '36', name: 'Quillbrook Apps field scheme', description: null, isDefault: false, projectIds: ['10036'], fieldIds: ['customfield_10114', 'customfield_10118'], reportedFieldsCount: null },
  ];
  return snap;
}

// ---------------------------------------------------------------------------------------------------------------------
// (1) a board whose filter limits its projects only through a saved-filter clause
// ---------------------------------------------------------------------------------------------------------------------

describe('jqlProjectSet follows AND-ed positive saved-filter clauses (the engine\'s rule)', () => {
  const filters = [f10052, f10056, f10060,
    filter('10061', 'Loop A', 'filter = 10062 AND project = APPS'), filter('10062', 'Loop B', 'filter = 10061'),
    filter('10063', 'Self', 'filter = 10063')];
  const inc = includedFrom(filters);

  it('limits the projects as the named filter does: by id, by name in any letter case, in an OR with a project clause, two hops deep', () => {
    expect(jqlProjectSet('filter = 10052 AND assignee is EMPTY', resolve, inc)).toEqual(['10036', '10039']);
    expect(jqlProjectSet('filter = "open s1 incidents" AND assignee is EMPTY ORDER BY created DESC', resolve, inc)).toEqual(['10036', '10039']);
    expect(jqlProjectSet('savedFilter in (10052) AND project = ITS', resolve, inc)).toEqual(['10039']);
    expect(jqlProjectSet('project in (APPS) OR filter = 10052', resolve, inc)?.sort()).toEqual(['10036', '10039']);
    expect(jqlProjectSet('filter = 10060', resolve, inc)).toEqual(['10036', '10039']);
  });

  it('limits nothing for a negated clause, an unread filter, a filter that limits nothing, a loop, or with no filter lookup', () => {
    expect(jqlProjectSet('filter != 10052', resolve, inc)).toBeNull();
    expect(jqlProjectSet('NOT filter = 10052', resolve, inc)).toBeNull();
    expect(jqlProjectSet('filter not in (10052)', resolve, inc)).toBeNull();
    expect(jqlProjectSet('filter = 99999 AND assignee is EMPTY', resolve, inc)).toBeNull();
    expect(jqlProjectSet('filter in (10052, 10056)', resolve, inc)).toBeNull();
    expect(jqlProjectSet('filter = 10062', resolve, inc)).toEqual(['10036']); // B -> A -> (B: loop, limits nothing) AND project = APPS
    expect(jqlProjectSet('filter = 10063', resolve, inc)).toBeNull();
    expect(jqlProjectSet('filter = 10052 AND assignee is EMPTY', resolve)).toBeNull();
  });

  it('agrees with the engine\'s jqlProjectScope on every case above that the engine reads as a set or as no limit', () => {
    const snap = schemesSnapshot([], filters);
    const ix = buildIndex(snap);
    const cases = ['filter = 10052 AND assignee is EMPTY', 'filter = "open s1 incidents"', 'savedFilter in (10052) AND project = ITS', 'project in (APPS) OR filter = 10052',
      'filter = 10060', 'filter != 10052', 'NOT filter = 10052', 'filter in (10052, 10056)', '"Target release date" <= endOfMonth(1)', 'project in (APPS, ITS) AND filter = 10056'];
    for (const jql of cases) {
      const scope = jqlProjectScope(ix, jql);
      const set = jqlProjectSet(jql, resolve, inc);
      if (scope.kind === 'set') expect([jql, set?.sort()]).toEqual([jql, [...scope.ids].sort()]);
      else if (scope.kind === 'any') expect([jql, set]).toEqual([jql, null]);
    }
  });
});

describe('boards: a board whose filter limits its projects only through `filter = 10052`', () => {
  it('stores the included filter\'s projects, so the board reaches neither PAPI nor PDASH and gives no false F-13 row', async () => {
    const quick = [{ id: 7, name: 'Due soon', jql: '"Target release date" <= endOfWeek()' }];
    const { f, r, boards } = await runBoards(boardRoutes(44, '10060', { items: [{ id: '10036', key: 'APPS' }, { id: '10039', key: 'ITS' }], style: 'offset', pageSize: 50 }, quick), [f10052, f10060]);
    expect(r).toEqual({ done: true, count: 1 });
    const board = boards[0]!;
    expect([...board.projectIds].sort()).toEqual(['10036', '10039']);
    expect(f.logs.some((l) => l.includes('restricts no project'))).toBe(false);

    const snap = schemesSnapshot(boards, [f10052, f10060]);
    snap.jqlFieldRefs = await f.ctx.read('jqlFieldRefs');
    const ix = buildIndex(snap);
    expect(jqlProjectScope(ix, f10060.jql)).toEqual({ kind: 'set', ids: ['10036', '10039'] });
    expect(boardReachIds(ix, board, target, '7').sort()).toEqual(['10036', '10039']);
    // Effort points leaves the Default scheme (PAPI, PDASH): the board shows no issue from there
    const rep = impactOf(snap, effort.id, { kind: 'removeFromFieldScheme', schemeId: '1' });
    const boardRows = rep.groups.flatMap((g) => g.items.filter((i) => i.objectKind === 'board' && i.effect !== 'NONE'));
    expect(boardRows).toEqual([]);
  });

  it('`project in (APPS) OR filter = 10052` stores APPS and ITS only', async () => {
    const f10064 = filter('10064', 'Apps or S1', 'project in (APPS) OR filter = 10052');
    const { boards } = await runBoards(boardRoutes(45, '10064', { items: [], style: 'offset', pageSize: 50 }), [f10052, f10064]);
    expect([...(boards[0]?.projectIds ?? [])].sort()).toEqual(['10036', '10039']);
  });

  it('a board filter that includes a filter the crawl did not read still stores every project', async () => {
    const f10065 = filter('10065', 'Unknown base', 'filter = 99999 AND assignee is EMPTY');
    const { boards, f } = await runBoards(boardRoutes(46, '10065', { items: [{ id: '10036' }], style: 'offset', pageSize: 50 }), [f10065]);
    expect([...(boards[0]?.projectIds ?? [])].sort()).toEqual(ALL);
    expect(f.logs.some((l) => l.includes('restricts no project'))).toBe(true);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// (2) a saved-filter clause naming a filter the crawl did not read is a gap in every report
// ---------------------------------------------------------------------------------------------------------------------

describe('a saved-filter clause naming a filter the crawl did not read reaches Not covered', () => {
  it('filters: the warning is a gap, so the Filters line names the unread filter and the including one', async () => {
    const raw = (id: number, name: string, jql: string) => ({ id: String(id), name, jql, owner: { accountId: 'a', displayName: 'A' }, sharePermissions: [], favouritedCount: 0, subscriptions: { size: 0, items: [] } });
    const routes: Route[] = [
      { path: '/rest/api/3/filter/search?expand=jql,sharePermissions,subscriptions,favouritedCount&overrideSharePermissions=true&orderBy=id', paged: { items: [raw(10060, 'Unassigned S1', 'filter = "Open S1 incidents" AND assignee is EMPTY')], style: 'offset', pageSize: 100 } },
    ];
    const f = fakeCtx(fakeJira(routes).fetch);
    await seed(f, 'fields', [severity]);
    await seed(f, 'systemFields', []);
    expect(await filtersStage.run(f.ctx)).toEqual({ done: true, count: 1 });
    expect(f.warnings).toEqual(['filters: no filter "Open S1 incidents" is visible to the app; filter 10060 (Unassigned S1) includes it (filter = "Open S1 incidents"), so the fields that filter names are not in the reports for filter 10060 (Unassigned S1)']);
    const m = meta('filters', 'done', f.warnings);
    expect(gapWarnings(m)).toEqual(f.warnings);
    const snap = emptySnapshot('r', '2026-12-21T00:00:00.000Z');
    for (const s of Object.keys(snap.stages)) snap.stages[s as keyof typeof snap.stages] = meta(s as StageMeta['stage'], 'done');
    snap.stages.filters = m;
    const lines = notCovered(snap).filter((l) => l.includes('Open S1 incidents'));
    expect(lines.length).toBe(1);
    expect(lines[0]).toContain('filter 10060 (Unassigned S1)');
  });

  it('boards: a quick filter naming an unread filter is a gap of the boards stage', async () => {
    const quick = [{ id: 57, name: 'Gone', jql: 'filter = "Retired list"' }];
    const { f } = await runBoards(boardRoutes(43, '10052', { items: [], style: 'offset', pageSize: 50 }, quick), [f10052]);
    expect(f.warnings).toEqual(['boards: no filter "Retired list" is visible to the app; quick filter 57 (Gone) of board 43 (Board 43) includes it (filter = "Retired list"), so the fields that filter names are not in the reports for quick filter 57 (Gone) of board 43 (Board 43)']);
    expect(gapWarnings(meta('boards', 'done', f.warnings))).toEqual(f.warnings);
  });

  it('a `;` in the written name cannot hide the gap', async () => {
    const quick = [{ id: 58, name: 'Odd', jql: 'filter = "a;b"' }];
    const { f } = await runBoards(boardRoutes(43, '10052', { items: [], style: 'offset', pageSize: 50 }, quick), [f10052]);
    expect(f.warnings.length).toBe(1);
    expect(gapWarnings(meta('boards', 'done', f.warnings))).toEqual(f.warnings);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// (3) the board project list is refused
// ---------------------------------------------------------------------------------------------------------------------

describe('boards: the board project list is refused', () => {
  it('keeps the warning and stores the projects its read filter JQL names, so a change in ITS reaches the board', async () => {
    const { f, boards } = await runBoards(boardRoutes(42, '10052', null), [f10052]);
    expect(f.warnings).toEqual(['boards: 403 on /rest/agile/1.0/board/42/project; the projects board 42 (Board 42) shows issues from could not be read']);
    expect(gapWarnings(meta('boards', 'done', f.warnings))).toEqual(f.warnings);
    expect([...(boards[0]?.projectIds ?? [])].sort()).toEqual(['10036', '10039']);
    // Effort points leaves ITS's scheme: the board estimates ITS issues with it
    const snap = schemesSnapshot(boards, [f10052]);
    const rep = impactOf(snap, effort.id, { kind: 'removeFromFieldScheme', schemeId: '35' });
    const f13 = rep.groups.flatMap((g) => g.items.filter((i) => i.objectKind === 'board' && i.rule === 'F-13'));
    expect(f13.length).toBeGreaterThan(0);
    expect(f13.every((i) => i.effect !== 'NONE')).toBe(true);
  });

  it('stores every project when the read filter limits none', async () => {
    const { boards } = await runBoards(boardRoutes(43, '10056', null), [f10056]);
    expect([...(boards[0]?.projectIds ?? [])].sort()).toEqual(ALL);
  });

  it('stays empty when the configuration was not read either', async () => {
    const routes = boardRoutes(47, '10052', null).map((r) => (r.path === '/rest/agile/1.0/board/47/configuration' ? { path: r.path, status: 404 } : r));
    const { boards } = await runBoards(routes, [f10052]);
    expect(boards[0]?.projectIds).toEqual([]);
  });
});
