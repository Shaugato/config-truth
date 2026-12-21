// The boards stage reads a board filter's project limit the way Jira and the impact engine do:
// - a project clause is `project` or any clause name GET /rest/api/3/field gives the system field `project`
//   (["project","spaceJira"] on the test site);
// - a bracketed `name[key]` reads as `name` (`project[x] = APPS`, `filter[x] = 10052`); with the bracket outside the
//   quotes it does so even when the whole bracketed name is a custom field's own clause name (`Project[AtlassianProject]
//   = APPS` and `"Project"[AtlassianProject] = APPS` are `project = APPS`, read-only probes on the test site, 22 Dec
//   2026); only the whole quoted `"Project[AtlassianProject]"` is the custom field.
// Read-only probe on the test site, 21 Dec 2026: strict jql/parse accepts `spaceJira = APPS`, `spaceJira in (APPS, ITS)`,
// `project[x] = APPS` and `filter[x] = 10052`; approximate-count gives 12 for `project = APPS` and `spaceJira = APPS`,
// 20 for `spaceJira in (APPS, ITS)`, 12 for `project[x] = APPS` and 3 for `filter[x] = 10052`.
import { describe, expect, it } from 'vitest';
import { boardsStage } from '../../src/crawl/boards';
import { jqlUserFieldsOf, redactJqlUsers } from '../../src/crawl/jql-redact';
import { findJqlFieldRefs, jqlClauseHeadsOf, jqlProjectSet } from '../../src/crawl/jql-refs';
import type { IncludedFilters } from '../../src/crawl/jql-refs';
import { boardReachIds } from '../../src/impact/dependents';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { jqlProjectScope } from '../../src/impact/jql-scope';
import { emptySnapshot } from '../../src/model/types';
import type { BoardRec, FieldRec, FilterRec, ProjectRec, StageMeta, SystemFieldRec } from '../../src/model/types';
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
const fld = (n: number, name: string, typeKey: string, clauseNames: string[] = [`cf[${n}]`, name]): FieldRec => ({
  id: `customfield_${n}`, name, typeKey, schemaType: 'string', schemaItems: null, searcherKey: null, isLocked: false, lastUsedType: null,
  lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames,
});
const severity = fld(10114, 'Severity', 'com.atlassian.jira.plugin.system.customfieldtypes:select');
const target = fld(10118, 'Target release date', 'com.atlassian.jira.plugin.system.customfieldtypes:datepicker');
// Jira's own "Project" custom field (Atlas): its clause names include the bracketed `Project[AtlassianProject]`
const atlasProject = fld(10200, 'Project', 'com.atlassian.jira.plugin.system.customfieldtypes:atlassian-project', ['cf[10200]', 'Project[AtlassianProject]']);
const FIELDS = [severity, target, atlasProject];
const SYSTEM: SystemFieldRec[] = [
  { id: 'project', name: 'Project', clauseNames: ['project', 'spaceJira'] },
  { id: 'reporter', name: 'Reporter', clauseNames: ['reporter'] },
];
const filter = (id: string, name: string, jql: string): FilterRec => ({
  id, name, jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0,
});
const f10052 = filter('10052', 'Open S1 incidents', 'project in (APPS, ITS) AND Severity = "S1 Critical" AND statusCategory != Done');
const resolve = (v: string) => projects.find((p) => p.key.toLowerCase() === v.trim().toLowerCase() || p.id === v.trim() || p.name.toLowerCase() === v.trim().toLowerCase())?.id ?? null;
const includedFrom = (filters: readonly FilterRec[]): IncludedFilters => (v) =>
  filters.filter((f) => f.id === v.trim() || f.name.trim().toLowerCase() === v.trim().toLowerCase());
const meta = (stage: StageMeta['stage'], status: StageMeta['status']): StageMeta =>
  ({ stage, status, startedAt: null, finishedAt: null, count: 1, calls: 0, warnings: [], error: null });

const heads = jqlClauseHeadsOf(SYSTEM);
const inc = includedFrom([f10052]);
const sorted = (ids: readonly string[] | null | undefined) => (ids == null ? ids : [...ids].sort());

function boardRoutes(id: number, filterId: string, listed: unknown[]): Route[] {
  const base = `/rest/agile/1.0/board/${id}`;
  return [
    { path: '/rest/agile/1.0/board?includePrivate=true', paged: { items: [{ id, name: `Board ${id}`, type: 'kanban', location: { projectId: 10036, projectKey: 'APPS' } }], style: 'offset', pageSize: 50 } },
    { path: '/rest/agile/1.0/board?projectTypeLocation=service_desk&includePrivate=true', paged: { items: [], style: 'offset', pageSize: 50 } },
    { path: `${base}/configuration`, body: { id, name: `Board ${id}`, type: 'kanban', filter: { id: filterId }, ranking: { rankCustomFieldId: 10019 } } },
    { path: `${base}/quickfilter`, paged: { items: [], style: 'offset', pageSize: 50 } },
    { path: `${base}/project`, paged: { items: listed, style: 'offset', pageSize: 50 } },
  ];
}

async function runBoards(routes: Route[], filters: FilterRec[]) {
  const f = fakeCtx(fakeJira(routes).fetch);
  await seed(f, 'projects', projects);
  await seed(f, 'fields', FIELDS);
  await seed(f, 'systemFields', SYSTEM);
  await seed(f, 'filters', filters);
  await seed(f, 'jqlFieldRefs', []);
  const r = await boardsStage.run(f.ctx);
  return { f, r, boards: await f.ctx.read('boards') };
}

function snapshotOf(boards: BoardRec[], filters: FilterRec[]) {
  const snap = emptySnapshot('r', '2026-12-21T00:00:00.000Z');
  for (const s of Object.keys(snap.stages)) snap.stages[s as keyof typeof snap.stages] = meta(s as StageMeta['stage'], s === 'fieldConfigs' ? 'skipped' : 'done');
  snap.projects = projects;
  snap.fields = FIELDS;
  snap.systemFields = SYSTEM;
  snap.filters = filters;
  snap.boards = boards;
  snap.jqlFieldRefs = filters.flatMap((fl) => findJqlFieldRefs(fl.jql, FIELDS, SYSTEM).map((r) => ({ sourceKind: 'filter' as const, sourceId: fl.id, subId: null, fieldId: r.fieldId, form: r.form, asWritten: r.asWritten, place: r.place })));
  snap.fieldSchemes = [
    { id: '1', name: 'Default Field Scheme', description: null, isDefault: true, projectIds: ['10037', '10038'], fieldIds: ['customfield_10118'], reportedFieldsCount: null },
    { id: '35', name: 'ITS field scheme', description: null, isDefault: false, projectIds: ['10039'], fieldIds: ['customfield_10114', 'customfield_10118', 'customfield_10200'], reportedFieldsCount: null },
    { id: '36', name: 'Quillbrook Apps field scheme', description: null, isDefault: false, projectIds: ['10036'], fieldIds: ['customfield_10114', 'customfield_10118', 'customfield_10200'], reportedFieldsCount: null },
  ];
  return snap;
}

describe('jqlClauseHeadsOf', () => {
  it('reads the project clause names from the system field `project`', () => {
    expect([...heads.project].sort()).toEqual(['project', 'spacejira']);
    expect([...jqlClauseHeadsOf([]).project]).toEqual(['project']);
  });
});

describe('jqlProjectSet reads every project clause name and bracketed heads as the engine does', () => {
  it('`spaceJira = X` / `spaceJira in (...)` limits the projects like `project`', () => {
    expect(sorted(jqlProjectSet('spaceJira in (APPS, ITS) AND Severity = "S1 Critical"', resolve, inc, heads))).toEqual(['10036', '10039']);
    expect(jqlProjectSet('spaceJira = APPS', resolve, inc, heads)).toEqual(['10036']);
    expect(jqlProjectSet('"spaceJira" = APPS', resolve, inc, heads)).toEqual(['10036']);
    expect(jqlProjectSet('SPACEJIRA = 10037 ORDER BY created DESC', resolve, inc, heads)).toEqual(['10037']);
  });

  it('`project[x] = X` reads as `project`, `filter[x] = N` as `filter`', () => {
    expect(jqlProjectSet('project[x] = APPS AND Severity = "S1 Critical"', resolve, inc, heads)).toEqual(['10036']);
    expect(sorted(jqlProjectSet('project[x] in (APPS, ITS)', resolve, inc, heads))).toEqual(['10036', '10039']);
    expect(sorted(jqlProjectSet('filter[x] = 10052 AND assignee is EMPTY', resolve, inc, heads))).toEqual(['10036', '10039']);
    expect(sorted(jqlProjectSet('savedFilter[y] in (10052)', resolve, inc, heads))).toEqual(['10036', '10039']);
  });

  it('unquoted `Project[AtlassianProject]` is the project clause, the quoted custom field\'s own name is not; negations still limit nothing', () => {
    expect(jqlProjectSet('Project[AtlassianProject] = APPS', resolve, inc, heads)).toEqual(['10036']);
    expect(jqlProjectSet('"Project[AtlassianProject]" = APPS', resolve, inc, heads)).toBeNull();
    expect(jqlProjectSet('spaceJira != APPS', resolve, inc, heads)).toBeNull();
    expect(jqlProjectSet('spaceJira in (APPS) OR reporter is EMPTY', resolve, inc, heads)).toBeNull();
    expect(jqlProjectSet('NOT project[x] = APPS', resolve, inc, heads)).toBeNull();
  });

  it('a quoted name with the bracket outside the quotes, `"Project"[AtlassianProject]`, is the project clause too', () => {
    // read-only probe on the test site, 22 Dec 2026: `"Project"[AtlassianProject] = APPS` counted APPS's 12 issues and
    // `"Project"[AtlassianProject] in (APPS, ITS)` 20, as `project`; the whole quoted name is custom field "Project"
    expect(jqlProjectSet('"Project"[AtlassianProject] = APPS AND Severity = "S1 Critical"', resolve, inc, heads)).toEqual(['10036']);
    expect(sorted(jqlProjectSet('"Project"[AtlassianProject] in (APPS, ITS)', resolve, inc, heads))).toEqual(['10036', '10039']);
    expect(sorted(jqlProjectSet('"project" [x] in (APPS, ITS)', resolve, inc, heads))).toEqual(['10036', '10039']);
    expect(sorted(jqlProjectSet('"filter"[x] = 10052', resolve, inc, heads))).toEqual(['10036', '10039']);
    expect(jqlProjectSet('"Project[AtlassianProject]" = APPS', resolve, inc, heads)).toBeNull();
    expect(findJqlFieldRefs('"Project"[AtlassianProject] = APPS', FIELDS, SYSTEM)).toEqual([]);
  });

  it('without heads only `project` and its bracketed form are the project clause', () => {
    expect(jqlProjectSet('spaceJira = APPS', resolve, inc)).toBeNull();
    expect(jqlProjectSet('project[x] = APPS', resolve, inc)).toEqual(['10036']);
  });

  it('agrees with the engine\'s jqlProjectScope wherever the engine reads a set or no limit', () => {
    const ix = buildIndex(snapshotOf([], [f10052]));
    const cases = [
      'spaceJira in (APPS, ITS) AND Severity = "S1 Critical"', 'spaceJira = APPS', '"spaceJira" = APPS', 'project[x] = APPS AND Severity = "S1 Critical"',
      'project[x] in (APPS, ITS)', 'filter[x] = 10052 AND assignee is EMPTY', 'savedFilter[y] in (10052)', 'Project[AtlassianProject] = APPS',
      '"Project[AtlassianProject]" = APPS', '"Project"[AtlassianProject] = APPS', '"Project"[AtlassianProject] in (APPS, ITS)',
      'spaceJira in (APPS) OR reporter is EMPTY', '"Target release date" <= endOfMonth(1)',
    ];
    let compared = 0;
    for (const jql of cases) {
      const scope = jqlProjectScope(ix, jql);
      const set = jqlProjectSet(jql, resolve, inc, heads);
      if (scope.kind === 'set') {
        expect([jql, sorted(set)]).toEqual([jql, [...scope.ids].sort()]);
        compared += 1;
      } else if (scope.kind === 'any') {
        expect([jql, set]).toEqual([jql, null]);
        compared += 1;
      }
    }
    expect(compared).toBe(cases.length);
  });
});

describe('boards stage: a board filter limited by `spaceJira`, `project[x]` or `filter[x]` stores only the named projects', () => {
  const spellings: [string, string][] = [
    ['spaceJira', 'spaceJira in (APPS, ITS) AND Severity = "S1 Critical" AND statusCategory != Done ORDER BY created DESC'],
    ['project[x]', 'project[x] in (APPS, ITS) AND Severity = "S1 Critical" AND statusCategory != Done ORDER BY created DESC'],
    ['filter[x]', 'filter[x] = 10052 AND Severity = "S1 Critical"'],
    ['"Project"[AtlassianProject]', '"Project"[AtlassianProject] in (APPS, ITS) AND Severity = "S1 Critical" AND statusCategory != Done ORDER BY created DESC'],
  ];
  for (const [label, jql] of spellings) {
    it(`${label}: board 42 is stored with APPS and ITS, and the Severity delete report names only those projects for it`, async () => {
      const boardFilter = filter('10070', `Open S1 incidents (${label})`, jql);
      const filters = [f10052, boardFilter];
      const { f, r, boards } = await runBoards(boardRoutes(42, '10070', [{ id: '10039', key: 'ITS' }, { id: '10036', key: 'APPS' }]), filters);
      expect(r).toEqual({ done: true, count: 1 });
      const board = boards[0]!;
      expect(sorted(board.projectIds)).toEqual(['10036', '10039']);
      expect(f.logs.some((l) => l.includes('restricts no project'))).toBe(false);

      const snap = snapshotOf(boards, filters);
      const ix = buildIndex(snap);
      const scope = jqlProjectScope(ix, jql);
      expect(scope).toEqual({ kind: 'set', ids: expect.arrayContaining(['10036', '10039']) });
      expect(sorted(boardReachIds(ix, board, severity))).toEqual(['10036', '10039']);
      const rep = impactOf(snap, severity.id, { kind: 'delete' });
      const boardItems = rep.groups.flatMap((g) => g.items.filter((i) => i.objectKind === 'board'));
      expect(boardItems.length).toBeGreaterThan(0);
      for (const item of boardItems) expect([...item.projectKeys].sort()).toEqual(['APPS', 'ITS']);
    });
  }

  it('a board filter with no project limit still stores every project (control)', async () => {
    const open = filter('10071', 'Next release plan', '"Target release date" <= endOfMonth(1)');
    const { f, boards } = await runBoards(boardRoutes(43, '10071', []), [open]);
    expect(sorted(boards[0]?.projectIds)).toEqual(ALL);
    expect(f.logs.some((l) => l.includes('restricts no project'))).toBe(true);
  });
});

describe('stored JQL: a `spaceJira` value names a project and is kept as written', () => {
  it('keeps an email-shaped project name after `spaceJira`, still replaces a user value', () => {
    const users = jqlUserFieldsOf(FIELDS, SYSTEM);
    expect(redactJqlUsers('spaceJira = "ops@company.example" AND reporter = "bob.jones@example.com"', users))
      .toBe('spaceJira = "ops@company.example" AND reporter = "(user)"');
    expect(redactJqlUsers('project = "ops@company.example"', users)).toBe('project = "ops@company.example"');
    // where the system project field lists no such clause name, the value is not a project's and is replaced
    expect(redactJqlUsers('spaceJira = "ops@company.example"', jqlUserFieldsOf(FIELDS, [{ id: 'project', name: 'Project', clauseNames: ['project'] }])))
      .toBe('spaceJira = "(user)"');
  });
});
