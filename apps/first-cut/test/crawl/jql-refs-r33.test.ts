// Regression (crawl): a field written both as cf[N] and by name in the same place (where / ORDER BY) keeps
// the by-name row, whichever comes first. Before, the first token won, so `cf[10114] is not EMPTY AND Severity = ...`
// stored only the cf[] row and rename/delete verdicts for the filter, its board and quick filters came out too mild.
// Strict jql/parse on the test site accepts that JQL with no errors and reports both clauses.
import { describe, expect, it } from 'vitest';
import { SERVICE_DESK_BOARDS_PATH, SOFTWARE_BOARDS_PATH, boardsStage } from '../../src/crawl/boards';
import { filtersStage, parseFilter } from '../../src/crawl/filters';
import { findJqlFieldRefs } from '../../src/crawl/jql-refs';
import { impactOf } from '../../src/impact/engine';
import type { ChangeSpec } from '../../src/impact/types';
import type { FieldRec, JqlFieldRef, ProjectRec, Snapshot, SystemFieldRec } from '../../src/model/types';
import { F, FILTER, BOARD, quillbrookSnapshot } from '../fixtures/snapshot';
import { FIELDS as SITE_FIELDS, SYSTEM_FIELDS as SITE_SYSTEM } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';

const row = (r: { fieldId: string; form: string; asWritten: string; place: string }) => `${r.fieldId}|${r.form}|${r.place}|${r.asWritten}`;

describe('findJqlFieldRefs: cf[N] and the name for one field in one place', () => {
  it('cf[N] first, then the name, in the where clause: the NAME row is kept', () => {
    expect(findJqlFieldRefs('cf[10001] = x AND Severity = y', SITE_FIELDS, SITE_SYSTEM)).toEqual([
      { fieldId: 'customfield_10001', form: 'NAME', asWritten: 'Severity', place: 'where' },
    ]);
  });

  it('the same in ORDER BY, and where and ORDER BY are still decided apart', () => {
    expect(findJqlFieldRefs('cf[10001] is not EMPTY ORDER BY customfield_10001 ASC, "Severity" DESC', SITE_FIELDS, SITE_SYSTEM).map(row)).toEqual([
      'customfield_10001|ID|where|cf[10001]',
      'customfield_10001|NAME|orderBy|"Severity"',
    ]);
  });

  it('name first still gives one NAME row; two id spellings keep the first; the row keeps its first position', () => {
    expect(findJqlFieldRefs('Severity = High AND cf[10001] = Low', SITE_FIELDS, SITE_SYSTEM).map(row)).toEqual(['customfield_10001|NAME|where|Severity']);
    expect(findJqlFieldRefs('cf[10001] = x OR customfield_10001 = y', SITE_FIELDS, SITE_SYSTEM).map(row)).toEqual(['customfield_10001|ID|where|cf[10001]']);
    expect(findJqlFieldRefs('cf[10001] = x AND "Story Points" > 3 AND Severity = y', SITE_FIELDS, SITE_SYSTEM).map(row)).toEqual([
      'customfield_10001|NAME|where|Severity',
      'customfield_10002|NAME|where|"Story Points"',
    ]);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Stages: filters and board quick filters store the NAME row
// ---------------------------------------------------------------------------------------------------------------------

const field = (n: number, name: string): FieldRec => ({
  id: `customfield_${n}`, name, typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:select', schemaType: 'option', schemaItems: null, searcherKey: null, isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: [`cf[${n}]`, name],
});
const FIELDS: FieldRec[] = [field(10114, 'Severity')];
const SYSTEM: SystemFieldRec[] = [{ id: 'project', name: 'Project', clauseNames: ['project'] }];
const PROJECTS: ProjectRec[] = [{ id: '10036', key: 'APPS', name: 'Quillbrook Apps', typeKey: 'software', simplified: false }];
const JQL = 'project = APPS AND cf[10114] is not EMPTY AND Severity = "S1 Critical"';
const rawFilter = (id: string, name: string, jql: string) => ({ id, name, jql, owner: { accountId: 'a', displayName: 'Ana' }, sharePermissions: [{ type: 'global' }], subscriptions: [], favouritedCount: 0 });
const FILTER_PATH = '/rest/api/3/filter/search?expand=jql,sharePermissions,subscriptions,favouritedCount&overrideSharePermissions=true&orderBy=id';

describe('filters and boards stages: cf[N] before the name', () => {
  it('a saved filter stores the NAME where row', async () => {
    const f = fakeCtx(fakeJira([{ path: FILTER_PATH, paged: { items: [rawFilter('10070', 'S1 with a severity', JQL)], style: 'offset', pageSize: 100 } }]).fetch);
    await seed(f, 'fields', FIELDS);
    await seed(f, 'systemFields', SYSTEM);
    await filtersStage.run(f.ctx);
    expect((await f.ctx.read('jqlFieldRefs')).map(row)).toEqual(['customfield_10114|NAME|where|Severity']);
  });

  it('a board quick filter stores the NAME where row', async () => {
    const f = fakeCtx(fakeJira([
      { path: SOFTWARE_BOARDS_PATH, paged: { items: [{ id: 42, name: 'Incidents', type: 'kanban', location: { projectId: 10036, projectKey: 'APPS' } }], style: 'offset', pageSize: 50 } },
      { path: SERVICE_DESK_BOARDS_PATH, paged: { items: [], style: 'offset', pageSize: 50 } },
      { path: '/rest/agile/1.0/board/42/configuration', body: { id: 42, name: 'Incidents', type: 'kanban', filter: { id: '10071' }, ranking: { rankCustomFieldId: 10019 } } },
      { path: '/rest/agile/1.0/board/42/quickfilter', paged: { items: [{ id: 58, boardId: 42, name: 'S1s', jql: 'cf[10114] is not EMPTY AND Severity = "S1 Critical"' }], style: 'offset', pageSize: 50 } },
      { path: '/rest/agile/1.0/board/42/project', paged: { items: [{ id: '10036', key: 'APPS' }], style: 'offset', pageSize: 50 } },
    ]).fetch);
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fields', FIELDS);
    await seed(f, 'systemFields', SYSTEM);
    await seed(f, 'filters', [parseFilter(rawFilter('10071', 'APPS', 'project = APPS ORDER BY Rank ASC'))!]);
    await seed(f, 'jqlFieldRefs', []);
    await boardsStage.run(f.ctx);
    const quick = (await f.ctx.read('jqlFieldRefs')).filter((r) => r.sourceKind === 'board_quick_filter');
    expect(quick.map((r) => `${r.subId}|${row(r)}`)).toEqual(['58|customfield_10114|NAME|where|Severity']);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// Verdicts from the crawled rows
// ---------------------------------------------------------------------------------------------------------------------

const FIXTURE_SEVERITY = { id: F.severity, name: 'Severity', clauseNames: ['cf[10050]', 'Severity'] };
const FIXTURE_RANK = { id: F.rank, name: 'Rank', clauseNames: ['cf[10019]', 'Rank'] };

function withCrawledFilter(filterId: string, jql: string): Snapshot {
  const s = quillbrookSnapshot();
  const crawled: JqlFieldRef[] = findJqlFieldRefs(jql, [FIXTURE_SEVERITY, FIXTURE_RANK], SYSTEM).map((r) => ({
    sourceKind: 'filter', sourceId: filterId, subId: null, fieldId: r.fieldId, form: r.form, asWritten: r.asWritten, place: r.place,
  }));
  s.filters = s.filters.map((f) => (f.id === filterId ? { ...f, jql } : f));
  s.jqlFieldRefs = [...s.jqlFieldRefs.filter((r) => !(r.sourceKind === 'filter' && r.sourceId === filterId)), ...crawled];
  return s;
}
const itemOf = (s: Snapshot, change: ChangeSpec, kind: string, id: string) => {
  const i = impactOf(s, F.severity, change).groups.flatMap((g) => g.items).find((x) => x.objectKind === kind && x.objectId === id);
  return `${i?.effect} ${i?.rule}`;
};
const RENAME: ChangeSpec = { kind: 'rename', newName: 'Incident severity' };
const DELETE: ChangeSpec = { kind: 'delete' };

describe('impact from crawled rows when cf[N] comes before the name', () => {
  it('rename: a filter naming the field by name after cf[N] BREAKS (F-01)', () => {
    const s = withCrawledFilter(FILTER.openSev1, 'project = ITS AND cf[10050] is not EMPTY AND Severity = "Sev-1"');
    expect(itemOf(s, RENAME, 'filter', FILTER.openSev1)).toBe('BREAKS F-01');
  });

  it('a board on such a filter: delete BREAKS (F-06), rename BREAKS (F-01)', () => {
    const s = withCrawledFilter(FILTER.highSeverityBugs, 'project = APPS AND cf[10050] is not EMPTY AND Severity in ("Sev-1", "Sev-2") ORDER BY Rank ASC');
    expect(itemOf(s, DELETE, 'board', BOARD.appsBugs)).toBe('BREAKS F-06');
    expect(itemOf(s, RENAME, 'board', BOARD.appsBugs)).toBe('BREAKS F-01');
  });
});
