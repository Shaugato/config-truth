// A custom field GET /rest/api/3/field does not list for the app (Jira lists a field only when it is used in a project
// the caller can browse) is stored with no clause names. JQL that names it by its display name, in a saved filter, a
// quick filter or a sub-filter, is still a reference to it. A field GET /field lists with no clause names has no JQL
// searcher and is not searchable (read-only probe on the test site, 21 Dec 2026: Responders), so it stays unmatched.
import { describe, expect, it } from 'vitest';
import { boardsStage } from '../../src/crawl/boards';
import { fieldsStage } from '../../src/crawl/fields';
import { filtersStage } from '../../src/crawl/filters';
import { jqlUserFieldsOf, redactJqlUsers } from '../../src/crawl/jql-redact';
import { BY_DISPLAY_NAME_NOTE, displayNameClauses, findJqlFieldRefs } from '../../src/crawl/jql-refs';
import type { JqlNamedField } from '../../src/crawl/jql-refs';
import { fakeCtx } from './fake-ctx';
import { fakeJira } from './fake-jira';

const SELECT_SEARCHER = 'com.atlassian.jira.plugin.system.customfieldtypes:multiselectsearcher';
const USER_SEARCHER = 'com.atlassian.jira.plugin.system.customfieldtypes:userpickergroupsearcher';
const RELEASE_TRAIN: JqlNamedField = { id: 'customfield_10200', name: 'Release train', clauseNames: [], searcherKey: SELECT_SEARCHER };
const SEVERITY: JqlNamedField = { id: 'customfield_10114', name: 'Severity', clauseNames: ['cf[10114]', 'Severity', 'Severity[Dropdown]'], searcherKey: SELECT_SEARCHER };
const SYSTEM: JqlNamedField[] = [
  { id: 'project', name: 'Project', clauseNames: ['project'] },
  { id: 'status', name: 'Status', clauseNames: ['status'] },
  { id: 'fixVersions', name: 'Fix versions', clauseNames: ['fixVersion'] },
];

describe('a field GET /field does not list is matched by its display name', () => {
  it('in a where clause, with a bracketed key, and in ORDER BY, each row noted', () => {
    const refs = findJqlFieldRefs('project = HR AND "Release train" = "Q1" ORDER BY Release\\ train ASC', [RELEASE_TRAIN, SEVERITY], SYSTEM);
    expect(refs).toEqual([
      { fieldId: 'customfield_10200', form: 'NAME', asWritten: '"Release train"', place: 'where', note: BY_DISPLAY_NAME_NOTE },
      { fieldId: 'customfield_10200', form: 'NAME', asWritten: 'Release\\ train', place: 'orderBy', note: BY_DISPLAY_NAME_NOTE },
    ]);
    expect(findJqlFieldRefs('"Release train"[Dropdown] = Q1', [RELEASE_TRAIN], SYSTEM).map((r) => r.fieldId)).toEqual(['customfield_10200']);
    // the id forms were references before and stay so, without the note
    expect(findJqlFieldRefs('cf[10200] = Q1', [RELEASE_TRAIN], SYSTEM)).toEqual([{ fieldId: 'customfield_10200', form: 'ID', asWritten: 'cf[10200]', place: 'where' }]);
  });

  it('gives the same row as a field whose clause names were read', () => {
    const listed = { ...RELEASE_TRAIN, clauseNames: ['cf[10200]', 'Release train'] };
    const jql = 'project = HR AND "Release train" = "Q1"';
    const strip = (rs: ReturnType<typeof findJqlFieldRefs>) => rs.map(({ note: _note, ...r }) => r);
    expect(strip(findJqlFieldRefs(jql, [RELEASE_TRAIN], SYSTEM))).toEqual(strip(findJqlFieldRefs(jql, [listed], SYSTEM)));
    expect(findJqlFieldRefs(jql, [listed], SYSTEM)[0]?.note).toBeUndefined();
  });

  it('not a field GET /field lists with no clause names and no searcher (not searchable)', () => {
    const responders: JqlNamedField = { id: 'customfield_10081', name: 'Responders', clauseNames: [], searcherKey: null };
    expect(findJqlFieldRefs('Responders is EMPTY', [responders], SYSTEM)).toEqual([]);
    expect(findJqlFieldRefs('Responders is EMPTY', [{ id: 'customfield_10081', name: 'Responders', clauseNames: [] }], SYSTEM)).toEqual([]);
    expect(displayNameClauses([responders], SYSTEM).size).toBe(0);
  });

  it('not when a system field, project, a saved-filter clause or another custom field answers to the name', () => {
    const unlisted = (n: number, name: string): JqlNamedField => ({ id: `customfield_${n}`, name, clauseNames: [], searcherKey: SELECT_SEARCHER });
    const fields = [SEVERITY, unlisted(1, 'Severity'), unlisted(2, 'Status'), unlisted(3, 'Project'), unlisted(4, 'Filter'), unlisted(5, 'Fix versions'), unlisted(6, 'cf[7]'), RELEASE_TRAIN];
    expect([...displayNameClauses(fields, SYSTEM)]).toEqual([['customfield_10200', 'release train']]);
    expect(findJqlFieldRefs('Severity = S1 AND Status = Done AND "Fix versions" is EMPTY AND filter = 10052', fields, SYSTEM)).toEqual([
      { fieldId: 'customfield_10114', form: 'NAME', asWritten: 'Severity', place: 'where' },
    ]);
  });

  it('two unlisted fields with one name: both, with both notes', () => {
    const twin: JqlNamedField = { ...RELEASE_TRAIN, id: 'customfield_10201' };
    const refs = findJqlFieldRefs('"Release train" = Q1', [RELEASE_TRAIN, twin], SYSTEM);
    expect(refs.map((r) => r.fieldId)).toEqual(['customfield_10200', 'customfield_10201']);
    for (const r of refs) expect(r.note).toBe(`the name belongs to 2 custom fields; Jira resolves which one the query means; ${BY_DISPLAY_NAME_NOTE}`);
  });

  it('the redactor and the reference finder read an unlisted user field the same way', () => {
    const reviewer = { id: 'customfield_10099', name: 'Reviewer', schemaType: 'user', schemaItems: null, clauseNames: [] as string[], searcherKey: USER_SEARCHER };
    const stored = redactJqlUsers('Reviewer = "Priya Raman"', jqlUserFieldsOf([reviewer]));
    expect(stored).toBe('Reviewer = "(user)"');
    expect(findJqlFieldRefs(stored, [reviewer], SYSTEM).map((r) => [r.fieldId, r.asWritten])).toEqual([['customfield_10099', 'Reviewer']]);
  });
});

const SEARCH = '/rest/api/3/field/search?type=custom&expand=searcherKey,screensCount,contextsCount,isLocked,lastUsed';
const FILTER_SEARCH = '/rest/api/3/filter/search?expand=jql,sharePermissions,subscriptions,favouritedCount&overrideSharePermissions=true&orderBy=id';
const RELEASE_TRAIN_RAW = { id: 'customfield_10200', name: 'Release train', searcherKey: SELECT_SEARCHER, schema: { type: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select', customId: 10200 } };
const SEVERITY_RAW = { id: 'customfield_10114', name: 'Severity', searcherKey: SELECT_SEARCHER, schema: { type: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select', customId: 10114 } };

describe('the crawl: fields, filters, boards', () => {
  it('a filter, a quick filter and a sub-filter that name the unlisted field get its rows', async () => {
    const jira = fakeJira([
      { path: SEARCH, paged: { items: [RELEASE_TRAIN_RAW, SEVERITY_RAW], style: 'offset', pageSize: 50 } },
      // GET /field lists Severity, not Release train (used only in a project the app cannot browse)
      {
        path: '/rest/api/3/field',
        body: [
          { ...SEVERITY_RAW, custom: true, clauseNames: ['cf[10114]', 'Severity'] },
          { id: 'project', name: 'Project', custom: false, clauseNames: ['project'] },
        ],
      },
      { path: /\/rest\/api\/3\/field\/search\?type=custom&id=/, paged: { items: [RELEASE_TRAIN_RAW], style: 'offset', pageSize: 50 } },
      { path: FILTER_SEARCH, paged: { items: [{ id: '10300', name: 'Q1 train', jql: 'project = HR AND "Release train" = "Q1"' }], style: 'offset', pageSize: 100 } },
      { path: '/rest/agile/1.0/board?includePrivate=true', paged: { items: [{ id: 7, name: 'HR board', type: 'scrum', location: { projectId: 10400, projectKey: 'HR' } }], style: 'offsetNoTotal', pageSize: 50 } },
      { path: '/rest/agile/1.0/board?projectTypeLocation=service_desk&includePrivate=true', paged: { items: [], style: 'offsetNoTotal', pageSize: 50 } },
      { path: '/rest/agile/1.0/board/7/configuration', body: { id: 7, name: 'HR board', type: 'scrum', filter: { id: '10300' }, subQuery: { query: '"Release train" is not EMPTY' }, ranking: { rankCustomFieldId: 10019 } } },
      { path: '/rest/agile/1.0/board/7/quickfilter', paged: { items: [{ id: 71, name: 'Train Q2', jql: '"Release train" = Q2' }], style: 'offsetNoTotal', pageSize: 50 } },
      { path: '/rest/agile/1.0/board/7/project', paged: { items: [{ id: 10400, key: 'HR' }], style: 'offsetNoTotal', pageSize: 50 } },
    ]);
    const f = fakeCtx(jira.fetch);
    await fieldsStage.run(f.ctx);
    const fields = await f.ctx.read('fields');
    expect(fields.find((x) => x.id === 'customfield_10200')).toMatchObject({ clauseNames: [], searcherKey: SELECT_SEARCHER });
    await filtersStage.run(f.ctx);
    await boardsStage.run(f.ctx);
    expect((await f.ctx.read('jqlFieldRefs')).filter((r) => r.fieldId === 'customfield_10200')).toEqual([
      { sourceKind: 'filter', sourceId: '10300', subId: null, fieldId: 'customfield_10200', form: 'NAME', asWritten: '"Release train"', place: 'where' },
      { sourceKind: 'board_quick_filter', sourceId: '7', subId: '71', fieldId: 'customfield_10200', form: 'NAME', asWritten: '"Release train"', place: 'where' },
      { sourceKind: 'board_sub_filter', sourceId: '7', subId: null, fieldId: 'customfield_10200', form: 'NAME', asWritten: '"Release train"', place: 'where' },
    ]);
    expect(f.logs).toContain('filters: JQL names fields that GET /rest/api/3/field does not list for the app, matched by display name: Release train (customfield_10200): 1');
    expect(f.logs).toContain('boards: JQL names fields that GET /rest/api/3/field does not list for the app, matched by display name: Release train (customfield_10200): 2');
  });
});
