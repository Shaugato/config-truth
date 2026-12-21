import { describe, expect, it } from 'vitest';
import { screensStage } from '../../src/crawl/screens';
import { ITSS_MAPPING_RAW, ITSS_PROJECTS_RAW, SCREENS_RAW, SCREEN_SCHEMES_RAW, SEVERITY_SCREENS_RAW, STORY_POINTS_SCREENS_RAW } from '../fixtures/jira/contexts-screens';
import { gapWarnings } from '../../src/impact/text';
import type { JiraFetch } from '../../src/jira/fetch';
import type { StageMeta } from '../../src/model/types';
import { FIELDS, PROJECTS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

// customfield_10003's screensCount is 0 in FIELDS, and the stage does not read the screens of such a field
// (screens-count-skip.test.ts); here its count is unknown, so its screens call is made and answers 400
const FIELDS_UNCOUNTED = FIELDS.map((f) => (f.id === 'customfield_10003' ? { ...f, screensCount: null } : f));

const routes: Route[] = [
  { path: '/rest/api/3/field/customfield_10001/screens', paged: { items: SEVERITY_SCREENS_RAW, style: 'offset', pageSize: 1 } },
  { path: '/rest/api/3/field/customfield_10002/screens', paged: { items: STORY_POINTS_SCREENS_RAW, style: 'offset', pageSize: 50 } },
  // customfield_10003 is locked: Jira answers 400 for its screens
  { path: '/rest/api/3/field/customfield_10003/screens', status: 400, body: { errorMessages: ['The field is locked.'] } },
  { path: '/rest/api/3/screens', paged: { items: SCREENS_RAW, style: 'offset', pageSize: 2 } },
  { path: '/rest/api/3/screenscheme?expand=issueTypeScreenSchemes', paged: { items: SCREEN_SCHEMES_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/issuetypescreenscheme/project?projectId=10000&projectId=10001&projectId=10002', paged: { items: ITSS_PROJECTS_RAW, style: 'offset', pageSize: 1 } },
  {
    path: '/rest/api/3/issuetypescreenscheme/mapping?issueTypeScreenSchemeId=1&issueTypeScreenSchemeId=10000&issueTypeScreenSchemeId=10001',
    paged: { items: ITSS_MAPPING_RAW, style: 'offset', pageSize: 100 },
  },
];

/**
 * GET /rest/api/3/issuetypescreenscheme/mapping as Jira answers it: the rows of the requested issueTypeScreenSchemeId
 * values only, paged by startAt/maxResults (capped at `pageSize`); every other call goes to `rest`.
 */
function withMapping(rows: readonly { issueTypeId: string; issueTypeScreenSchemeId: string; screenSchemeId: string }[], rest: JiraFetch, pageSize = 100): { fetch: JiraFetch; mappingCalls: string[] } {
  const mappingCalls: string[] = [];
  const fetch: JiraFetch = async (path, init) => {
    if (!path.startsWith('/rest/api/3/issuetypescreenscheme/mapping')) return rest(path, init);
    mappingCalls.push(path);
    const u = new URL(path, 'https://fake.invalid');
    const ids = new Set(u.searchParams.getAll('issueTypeScreenSchemeId'));
    const all = rows.filter((r) => ids.has(r.issueTypeScreenSchemeId));
    const startAt = Number(u.searchParams.get('startAt') ?? 0);
    const take = Math.min(Number(u.searchParams.get('maxResults') ?? 50), pageSize);
    const values = all.slice(startAt, startAt + take);
    const body = { startAt, maxResults: take, total: all.length, isLast: startAt + values.length >= all.length, values };
    return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) };
  };
  return { fetch, mappingCalls };
}

/** A screen scheme whose nested issueTypeScreenSchemes is the first page (100) of 150, as Jira sends it. */
function sharedSchemeRaw(): unknown {
  const nested = Array.from({ length: 100 }, (_, i) => ({ id: String(20000 + i), name: `ITSS ${i}` }));
  return { id: 1, name: 'Default Screen Scheme', screens: { default: 1 }, issueTypeScreenSchemes: { maxResults: 100, startAt: 0, total: 150, isLast: false, values: nested } };
}

const APPS = { id: '10036', key: 'APPS', name: 'Quillbrook Apps', typeKey: 'software', simplified: false };

function sharedSchemeRoutes(): Route[] {
  return [
    { path: '/rest/api/3/screens', paged: { items: [{ id: 1, name: 'Default Screen' }], style: 'offset', pageSize: 100 } },
    { path: '/rest/api/3/screenscheme?expand=issueTypeScreenSchemes', paged: { items: [sharedSchemeRaw()], style: 'offset', pageSize: 100 } },
    // APPS uses ITSS 20120, the 121st user of screen scheme 1: not on the nested page
    { path: '/rest/api/3/issuetypescreenscheme/project?projectId=10036', paged: { items: [{ issueTypeScreenScheme: { id: '20120', name: 'ITSS 120' }, projectIds: ['10036'] }], style: 'offset', pageSize: 50 } },
  ];
}

function doneMeta(warnings: string[]): StageMeta {
  return { stage: 'screens', status: 'done', startedAt: null, finishedAt: null, count: 1, calls: 0, warnings, error: null };
}

describe('screens stage', () => {
  it('writes field uses, screens, screen schemes and issue type screen schemes', async () => {
    const jira = fakeJira(routes);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fields', FIELDS_UNCOUNTED);
    expect(await screensStage.run(f.ctx)).toEqual({ done: true, count: 3 });
    expect(await f.ctx.read('screenFieldUses')).toEqual([
      { fieldId: 'customfield_10001', screenId: '1' },
      { fieldId: 'customfield_10001', screenId: '10001' },
      { fieldId: 'customfield_10002', screenId: '10001' },
    ]);
    expect(await f.ctx.read('screens')).toEqual([
      { id: '1', name: 'Default Screen', description: null },
      { id: '2', name: 'Workflow Screen', description: null },
      { id: '10001', name: 'DEV: Bug Screen', description: null },
    ]);
    expect(await f.ctx.read('screenSchemes')).toEqual([
      { id: '1', name: 'Default Screen Scheme', screens: { default: '1', create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['1'] },
      { id: '10000', name: 'DEV: Bug Screen Scheme', screens: { default: '1', create: '10001', edit: '10001', view: null }, issueTypeScreenSchemeIds: ['10000', '10001'] },
    ]);
    expect(await f.ctx.read('issueTypeScreenSchemes')).toEqual([
      { id: '1', name: 'Default Issue Type Screen Scheme', projectIds: ['10001', '10002'] },
      { id: '10000', name: 'DEV: Scrum Issue Type Screen Scheme', projectIds: ['10000'] },
      { id: '10001', name: 'Unused Issue Type Screen Scheme', projectIds: [] },
    ]);
    expect(f.warnings).toEqual(['screens: 400 on /rest/api/3/field/customfield_10003/screens; the screens of customfield_10003 could not be listed (locked or unsupported field)']);
    expect(jira.calls.filter((c) => c.startsWith('/rest/api/3/screens?'))).toHaveLength(2);
    expect(jira.calls.filter((c) => c.includes('issuetypescreenscheme/project'))).toHaveLength(2);
    expect(jira.calls.filter((c) => c.includes('issuetypescreenscheme/mapping'))).toHaveLength(1);
  });

  it('batches project ids 50 per issue type screen scheme call', async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ id: String(20000 + i), key: `P${i}`, name: `P${i}`, typeKey: 'software', simplified: false }));
    const jira = fakeJira([
      ...routes.filter((r) => !String(r.path).includes('issuetypescreenscheme')),
      { path: /issuetypescreenscheme\/project/, paged: { items: [], style: 'offset', pageSize: 50 } },
    ]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', many);
    await seed(f, 'fields', FIELDS);
    await screensStage.run(f.ctx);
    const batches = jira.calls.filter((c) => c.includes('issuetypescreenscheme/project'));
    expect(batches).toHaveLength(3);
    expect(batches.map((b) => (b.match(/projectId=/g) ?? []).length)).toEqual([50, 50, 20]);
  });

  it('checkpoints after the per-field loop and finishes the site-wide calls on resume', async () => {
    const jira = fakeJira(routes);
    const first = fakeCtx(jira.fetch, { outOfTimeAfter: 2 });
    await seed(first, 'projects', PROJECTS);
    await seed(first, 'fields', FIELDS);
    expect(await screensStage.run(first.ctx)).toEqual({ done: false, cursor: '2', count: 3 });
    expect(await first.ctx.read('screens')).toEqual([]);

    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '2' });
    expect(await screensStage.run(second.ctx)).toEqual({ done: true, count: 3 });
    expect(await second.ctx.read('screenFieldUses')).toHaveLength(3);
    expect(await second.ctx.read('screens')).toHaveLength(3);
    expect(jira.calls.filter((c) => c.includes('customfield_10001/screens'))).toHaveLength(2); // paged 1 per page, fetched once
  });

  it('links a screen scheme to an issue type screen scheme past its nested page, from the mapping', async () => {
    const rows = [
      ...Array.from({ length: 150 }, (_, i) => ({ issueTypeId: 'default', issueTypeScreenSchemeId: String(20000 + i), screenSchemeId: '1' })),
      { issueTypeId: '10049', issueTypeScreenSchemeId: '20120', screenSchemeId: '1' },
    ];
    const jira = fakeJira(sharedSchemeRoutes());
    const m = withMapping(rows, jira.fetch);
    const f = fakeCtx(m.fetch);
    await seed(f, 'projects', [APPS]);
    await seed(f, 'fields', []);
    expect(await screensStage.run(f.ctx)).toEqual({ done: true, count: 1 });
    const scheme = (await f.ctx.read('screenSchemes'))[0];
    expect(scheme?.issueTypeScreenSchemeIds.includes('20120')).toBe(true);
    // the nested page's 100 links are kept, the mapping adds APPS's scheme once (two rows name it)
    expect(scheme?.issueTypeScreenSchemeIds).toHaveLength(101);
    expect(scheme?.issueTypeScreenSchemeIds.filter((id) => id === '20120')).toHaveLength(1);
    expect((await f.ctx.read('issueTypeScreenSchemes')).find((r) => r.id === '20120')).toEqual({ id: '20120', name: 'ITSS 120', projectIds: ['10036'] });
    expect(f.warnings).toEqual([]);
    // 101 schemes known (20120 from the project call, 100 from the nested page): 3 batches of at most 50 ids
    expect(m.mappingCalls.map((c) => (c.match(/issueTypeScreenSchemeId=/g) ?? []).length)).toEqual([50, 50, 1]);
    expect(m.mappingCalls[0]).toContain('issueTypeScreenSchemeId=20120&');
  });

  it('pages the mapping call until its last page', async () => {
    const rows = [
      { issueTypeId: 'default', issueTypeScreenSchemeId: '20120', screenSchemeId: '7' },
      { issueTypeId: '10001', issueTypeScreenSchemeId: '20120', screenSchemeId: '8' },
      { issueTypeId: '10049', issueTypeScreenSchemeId: '20120', screenSchemeId: '1' },
    ];
    const jira = fakeJira(sharedSchemeRoutes());
    const m = withMapping(rows, jira.fetch, 1);
    const f = fakeCtx(m.fetch);
    await seed(f, 'projects', [APPS]);
    await seed(f, 'fields', []);
    await screensStage.run(f.ctx);
    expect((await f.ctx.read('screenSchemes'))[0]?.issueTypeScreenSchemeIds.includes('20120')).toBe(true);
    // 3 rows for the first batch, one per page; the other two batches have no rows (one page each)
    expect(m.mappingCalls).toHaveLength(5);
  });

  it('when the mapping is refused, a nested list that is not complete is warned as a gap; a complete one is not', async () => {
    const complete = { id: 2, name: 'Bug Screen Scheme', screens: { default: 1 }, issueTypeScreenSchemes: { maxResults: 100, startAt: 0, total: 1, isLast: true, values: [{ id: '30000', name: 'Bugs' }] } };
    const noTotal = { id: 3, name: 'Task Screen Scheme', screens: { default: 1 }, issueTypeScreenSchemes: { isLast: false, values: [{ id: '30001', name: 'Tasks' }] } };
    const jira = fakeJira([
      ...sharedSchemeRoutes().filter((r) => !String(r.path).includes('screenscheme?')),
      { path: '/rest/api/3/screenscheme?expand=issueTypeScreenSchemes', paged: { items: [sharedSchemeRaw(), complete, noTotal], style: 'offset', pageSize: 100 } },
      { path: /issuetypescreenscheme\/mapping/, status: 403 },
    ]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', [APPS]);
    await seed(f, 'fields', []);
    expect(await screensStage.run(f.ctx)).toEqual({ done: true, count: 1 });
    const schemes = await f.ctx.read('screenSchemes');
    expect(schemes.map((s) => s.issueTypeScreenSchemeIds.length)).toEqual([100, 1, 1]);
    expect(f.warnings).toEqual([
      'screens: 403 on /rest/api/3/issuetypescreenscheme/mapping; 50 of the issue type screen schemes using screen scheme 1 (Default Screen Scheme) were not listed, so projects that reach it only through them are missing from screen reports',
      'screens: 403 on /rest/api/3/issuetypescreenscheme/mapping; some of the issue type screen schemes using screen scheme 3 (Task Screen Scheme) were not listed, so projects that reach it only through them are missing from screen reports',
    ]);
    // the stage then reads as partly read (src/impact/text.ts gapWarnings)
    expect(gapWarnings(doneMeta(f.warnings))).toHaveLength(2);
    expect(jira.calls.filter((c) => c.includes('issuetypescreenscheme/mapping'))).toHaveLength(1);
  });

  it('when the mapping is refused and every nested list is complete, nothing is warned', async () => {
    const jira = fakeJira([...routes.filter((r) => !String(r.path).includes('mapping')), { path: /issuetypescreenscheme\/mapping/, status: 404 }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fields', FIELDS_UNCOUNTED);
    expect(await screensStage.run(f.ctx)).toEqual({ done: true, count: 3 });
    expect(f.warnings).toEqual(['screens: 400 on /rest/api/3/field/customfield_10003/screens; the screens of customfield_10003 could not be listed (locked or unsupported field)']);
    expect(f.logs.some((l) => l.startsWith('screens: 404 on /rest/api/3/issuetypescreenscheme/mapping'))).toBe(true);
  });

  it('a mapping call that fails with any other error (409) fails the stage', async () => {
    const jira = fakeJira([...routes.filter((r) => !String(r.path).includes('mapping')), { path: /issuetypescreenscheme\/mapping/, status: 409 }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fields', FIELDS);
    await expect(screensStage.run(f.ctx)).rejects.toMatchObject({ status: 409 });
  });

  it('skips the stage on a 403 first call', async () => {
    const jira = fakeJira([{ path: '/rest/api/3/field/customfield_10001/screens', status: 403 }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fields', FIELDS);
    expect(await screensStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(f.warnings[0]).toMatch(/^screens: 403 on/);
    expect(await f.ctx.read('screenSchemes')).toEqual([]);
  });
});
