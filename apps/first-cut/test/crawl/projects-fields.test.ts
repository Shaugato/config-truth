import { describe, expect, it } from 'vitest';
import { fieldsStage, searchByIdPath } from '../../src/crawl/fields';
import { projectsStage } from '../../src/crawl/projects';
import { FIELDS, FIELD_LIST_RAW, FIELD_SEARCH_RAW, PROJECTS, PROJECTS_RAW, SYSTEM_FIELDS } from '../fixtures/jira/site';
import { fakeCtx } from './fake-ctx';
import { fakeJira } from './fake-jira';

const FIELD_SEARCH = '/rest/api/3/field/search?type=custom&expand=searcherKey,screensCount,contextsCount,isLocked,lastUsed';

describe('projects stage', () => {
  it('pages through project/search and writes every project', async () => {
    const jira = fakeJira([{ path: '/rest/api/3/project/search', paged: { items: PROJECTS_RAW, style: 'offset', pageSize: 2 } }]);
    const f = fakeCtx(jira.fetch);
    const result = await projectsStage.run(f.ctx);
    expect(result).toEqual({ done: true, count: 3 });
    expect(await f.ctx.read('projects')).toEqual(PROJECTS);
    expect(jira.calls).toHaveLength(2);
    expect(f.ctx.counter.calls).toBe(2);
    expect(f.warnings).toEqual([]);
  });

  it('skips the stage with a warning on a 403 first call', async () => {
    const jira = fakeJira([{ path: '/rest/api/3/project/search', status: 403 }]);
    const f = fakeCtx(jira.fetch);
    expect(await projectsStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(await f.ctx.read('projects')).toEqual([]);
    expect(f.warnings).toHaveLength(1);
    expect(f.warnings[0]).toMatch(/^projects: 403 on first call \/rest\/api\/3\/project\/search\?startAt=0&maxResults=100/);
  });

  it('propagates any other error (a 400 on the listing is neither a skip nor an item miss)', async () => {
    const jira = fakeJira([{ path: '/rest/api/3/project/search', status: 400 }]);
    const f = fakeCtx(jira.fetch);
    await expect(projectsStage.run(f.ctx)).rejects.toMatchObject({ status: 400 });
  });
});

describe('fields stage', () => {
  it('writes the custom fields with clause names and the system fields', async () => {
    const jira = fakeJira([
      { path: FIELD_SEARCH, paged: { items: FIELD_SEARCH_RAW, style: 'offset', pageSize: 2 } },
      { path: '/rest/api/3/field', body: FIELD_LIST_RAW },
    ]);
    const f = fakeCtx(jira.fetch);
    expect(await fieldsStage.run(f.ctx)).toEqual({ done: true, count: 3 });
    expect(await f.ctx.read('fields')).toEqual(FIELDS);
    expect(await f.ctx.read('systemFields')).toEqual(SYSTEM_FIELDS);
    expect(jira.calls).toHaveLength(3);
  });

  it('records a custom field only GET /rest/api/3/field knows about, after looking it up by id', async () => {
    const extra = { id: 'customfield_10099', key: 'customfield_10099', name: 'Team', custom: true, clauseNames: ['cf[10099]', 'Team'], schema: { type: 'any', custom: 'com.atlassian.teams:rm-teams-custom-field-team' } };
    const jira = fakeJira([
      { path: FIELD_SEARCH, paged: { items: FIELD_SEARCH_RAW, style: 'offset', pageSize: 50 } },
      { path: '/rest/api/3/field', body: [...FIELD_LIST_RAW, extra] },
      { path: searchByIdPath(['customfield_10099']), paged: { items: [], style: 'offset', pageSize: 50 } },
    ]);
    const f = fakeCtx(jira.fetch);
    expect(await fieldsStage.run(f.ctx)).toEqual({ done: true, count: 4 });
    const fields = await f.ctx.read('fields');
    expect(fields[3]).toEqual({
      id: 'customfield_10099',
      name: 'Team',
      typeKey: 'com.atlassian.teams:rm-teams-custom-field-team',
      schemaType: 'any',
      schemaItems: null,
      searcherKey: null,
      isLocked: false,
      lastUsedType: null,
      lastUsedAt: null,
      screensCount: null,
      contextsCount: null,
      description: null,
      clauseNames: ['cf[10099]', 'Team'],
    });
    expect(f.warnings).toEqual([
      'fields: 1 custom field is listed by GET /rest/api/3/field but not returned by field/search: Team (customfield_10099); recorded without its lock state, screen and context counts, so whether Jira locks it is unknown',
    ]);
  });

  it('skips on a 401 first call and writes both arrays empty', async () => {
    const jira = fakeJira([{ path: FIELD_SEARCH, status: 401 }]);
    const f = fakeCtx(jira.fetch);
    expect(await fieldsStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(await f.ctx.read('fields')).toEqual([]);
    expect(await f.ctx.read('systemFields')).toEqual([]);
    expect(f.warnings[0]).toMatch(/^fields: 401 on first call/);
    expect(jira.calls).toHaveLength(1);
  });

  it('checkpoints between search pages and resumes without duplicates, filling clause names at the end', async () => {
    const jira = fakeJira([
      { path: FIELD_SEARCH, paged: { items: FIELD_SEARCH_RAW, style: 'offset', pageSize: 2 } },
      { path: '/rest/api/3/field', body: FIELD_LIST_RAW },
    ]);
    const first = fakeCtx(jira.fetch, { outOfTimeAfter: 1 });
    expect(await fieldsStage.run(first.ctx)).toEqual({ done: false, cursor: '1:2', count: 2 });
    const partial = await first.ctx.read('fields');
    expect(partial.map((f) => f.id)).toEqual(['customfield_10001', 'customfield_10002']);
    expect(partial.every((f) => f.clauseNames.length === 0)).toBe(true);
    expect(await first.ctx.read('systemFields')).toEqual([]);
    expect(jira.calls.map(decodeURIComponent)).toEqual([`${FIELD_SEARCH}&startAt=0&maxResults=50`]);

    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '1:2' });
    expect(await fieldsStage.run(second.ctx)).toEqual({ done: true, count: 3 });
    expect(await second.ctx.read('fields')).toEqual(FIELDS);
    expect(await second.ctx.read('systemFields')).toEqual(SYSTEM_FIELDS);
    // the resume takes its first page from before the cursor (here 0), where a stored field sits, and its next page
    // from the last field of the page before
    expect(jira.calls.slice(1).map(decodeURIComponent)).toEqual([`${FIELD_SEARCH}&startAt=0&maxResults=50`, `${FIELD_SEARCH}&startAt=1&maxResults=50`, '/rest/api/3/field']);
    expect(second.warnings).toEqual([]);
  });

  it('a 401 on a resumed page propagates (only a fresh run\'s first call is a skip)', async () => {
    const jira = fakeJira([{ path: FIELD_SEARCH, status: 401 }]);
    const f = fakeCtx(jira.fetch, { cursor: '50' });
    await expect(fieldsStage.run(f.ctx)).rejects.toMatchObject({ status: 401 });
    expect(f.warnings).toEqual([]);
  });
});
