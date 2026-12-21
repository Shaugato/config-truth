// The app stores no personal data: a person named in saved JQL by a user field that GET /rest/api/3/field leaves out,
// and a field, field-scheme or screen description (an admin's text can name a person), are not stored.
import { describe, expect, it } from 'vitest';
import { fieldsStage } from '../../src/crawl/fields';
import { parseScheme } from '../../src/crawl/field-schemes';
import { filtersStage } from '../../src/crawl/filters';
import { hasAccountIdOrEmail, jqlUserFieldsOf, redactJqlUsers } from '../../src/crawl/jql-redact';
import { screensStage } from '../../src/crawl/screens';
import { scrubStoredRecords } from '../../src/store/snapshot-store';
import { ITSS_MAPPING_RAW, ITSS_PROJECTS_RAW, SCREENS_RAW, SCREEN_SCHEMES_RAW, SEVERITY_SCREENS_RAW, STORY_POINTS_SCREENS_RAW } from '../fixtures/jira/contexts-screens';
import { FIELDS, PROJECTS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';

const SEARCH = '/rest/api/3/field/search?type=custom&expand=searcherKey,screensCount,contextsCount,isLocked,lastUsed';
const FILTER_SEARCH = '/rest/api/3/filter/search?expand=jql,sharePermissions,subscriptions,favouritedCount&overrideSharePermissions=true&orderBy=id';
const USER_PICKER = 'com.atlassian.jira.plugin.system.customfieldtypes:userpicker';
const REVIEWER = { id: 'customfield_10099', name: 'Reviewer', schema: { type: 'user', custom: USER_PICKER, customId: 10099 } };
const MANAGER = { id: 'customfield_10044', name: 'Incident manager', schema: { type: 'user', custom: USER_PICKER, customId: 10044 } };
const OWNER = 'Owner: priya.raman@quillbrook.example (557058:0f2f5a5e-8a3e-4b8e-9d55-2f0e8c1b7a11)';
const NAMED_OWNER = 'Owner: Priya Raman (priya.raman@example.com); ask before changing';

describe('a user field GET /field does not list is still matched by its name in stored JQL', () => {
  it('fields then filters: `Reviewer = "Priya Raman"` is stored as `Reviewer = "(user)"`', async () => {
    const jira = fakeJira([
      { path: SEARCH, paged: { items: [MANAGER, REVIEWER], style: 'offset', pageSize: 50 } },
      // GET /field lists Incident manager but not Reviewer (the test site leaves out the fields in no field scheme)
      { path: '/rest/api/3/field', body: [{ ...MANAGER, custom: true, clauseNames: ['cf[10044]', 'Incident manager'] }, { id: 'assignee', name: 'Assignee', custom: false, clauseNames: ['assignee'] }] },
      { path: /\/rest\/api\/3\/field\/search\?type=custom&id=/, paged: { items: [REVIEWER], style: 'offset', pageSize: 50 } },
      {
        path: FILTER_SEARCH,
        paged: {
          items: [
            { id: '10070', name: 'My reviews', jql: 'Reviewer = "Priya Raman" AND project = APPS' },
            { id: '10071', name: 'Managed', jql: '"Incident manager" = "Priya Raman"' },
          ],
          style: 'offset',
          pageSize: 100,
        },
      },
    ]);
    const f = fakeCtx(jira.fetch);
    await fieldsStage.run(f.ctx);
    expect((await f.ctx.read('fields')).find((x) => x.id === REVIEWER.id)?.clauseNames).toEqual([]);
    await filtersStage.run(f.ctx);
    const filters = await f.ctx.read('filters');
    expect(filters.find((x) => x.id === '10070')?.jql).toBe('Reviewer = "(user)" AND project = APPS');
    expect(filters.find((x) => x.id === '10071')?.jql).toBe('"Incident manager" = "(user)"');
  });

  it('the display name is not used when another field or a system field answers to it, or it names a project or filter clause', () => {
    const user = (id: string, name: string) => ({ id, name, schemaType: 'user', schemaItems: null, clauseNames: [] as string[] });
    const users = jqlUserFieldsOf(
      [
        user('customfield_1', 'Reviewer'),
        user('customfield_2', 'Severity'),
        { id: 'customfield_3', name: 'Severity', schemaType: 'option', schemaItems: null, clauseNames: ['cf[3]', 'Severity'] },
        user('customfield_4', 'Status'),
        user('customfield_5', 'Project'),
        user('customfield_6', 'Filter'),
        { id: 'customfield_7', name: 'Approver', schemaType: 'array', schemaItems: 'user', clauseNames: ['cf[7]', 'Approver'] },
      ],
      [{ name: 'Status', clauseNames: ['status'] }],
    );
    expect([...users.names].sort()).toEqual(['approver', 'cf[7]', 'reviewer']);
    // the select field's values stay as written; the cf[N] form of each user field is still redacted
    expect(redactJqlUsers('Severity = "S1 Critical" AND cf[2] = "Priya Raman" AND project = Project', users))
      .toBe('Severity = "S1 Critical" AND cf[2] = "(user)" AND project = Project');
  });
});

describe('descriptions are not stored', () => {
  it('a field description is not stored, a person named in it included', async () => {
    const field = { id: 'customfield_10114', name: 'Severity', description: OWNER, schema: { type: 'option', custom: 'x:select', customId: 10114 } };
    const named = { id: 'customfield_10300', name: 'Cost centre', description: NAMED_OWNER, schema: { type: 'string', custom: 'x:textfield', customId: 10300 } };
    const listOnly = { id: 'customfield_10301', name: 'Budget line', description: NAMED_OWNER, schema: { type: 'string', custom: 'x:textfield', customId: 10301 } };
    const jira = fakeJira([
      { path: SEARCH, paged: { items: [field, named], style: 'offset', pageSize: 50 } },
      {
        path: '/rest/api/3/field',
        body: [{ ...field, custom: true, clauseNames: ['cf[10114]', 'Severity'] }, { ...named, custom: true, clauseNames: ['cf[10300]', 'Cost centre'] }, { ...listOnly, custom: true, clauseNames: ['cf[10301]', 'Budget line'] }],
      },
      { path: /\/rest\/api\/3\/field\/search\?type=custom&id=/, paged: { items: [], style: 'offset', pageSize: 50 } },
    ]);
    const f = fakeCtx(jira.fetch);
    await fieldsStage.run(f.ctx);
    const fields = await f.ctx.read('fields');
    expect(fields.map((x) => [x.id, x.description])).toEqual([['customfield_10114', null], ['customfield_10300', null], ['customfield_10301', null]]);
    expect(JSON.stringify(fields)).not.toContain('Priya');
    expect(JSON.stringify(fields)).not.toContain('Owner');
  });

  it('a field-scheme description is not stored', () => {
    expect(parseScheme({ id: 36, name: 'Apps', description: OWNER, isDefault: false })?.description).toBeNull();
  });

  it('a screen description is not stored', async () => {
    const jira = fakeJira([
      { path: '/rest/api/3/field/customfield_10001/screens', paged: { items: SEVERITY_SCREENS_RAW, style: 'offset', pageSize: 50 } },
      { path: '/rest/api/3/field/customfield_10002/screens', paged: { items: STORY_POINTS_SCREENS_RAW, style: 'offset', pageSize: 50 } },
      { path: '/rest/api/3/field/customfield_10003/screens', status: 400, body: { errorMessages: ['The field is locked.'] } },
      { path: '/rest/api/3/screens', paged: { items: SCREENS_RAW.map((r) => ({ ...(r as object), description: OWNER })), style: 'offset', pageSize: 50 } },
      { path: '/rest/api/3/screenscheme?expand=issueTypeScreenSchemes', paged: { items: SCREEN_SCHEMES_RAW, style: 'offset', pageSize: 50 } },
      { path: '/rest/api/3/issuetypescreenscheme/project?projectId=10000&projectId=10001&projectId=10002', paged: { items: ITSS_PROJECTS_RAW, style: 'offset', pageSize: 50 } },
      {
        path: '/rest/api/3/issuetypescreenscheme/mapping?issueTypeScreenSchemeId=1&issueTypeScreenSchemeId=10000&issueTypeScreenSchemeId=10001',
        paged: { items: ITSS_MAPPING_RAW, style: 'offset', pageSize: 100 },
      },
    ]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fields', FIELDS);
    expect(await screensStage.run(f.ctx)).toEqual({ done: true, count: 3 });
    const screens = await f.ctx.read('screens');
    expect(screens.every((s) => s.description === null)).toBe(true);
    expect(JSON.stringify(screens)).not.toContain('quillbrook.example');
  });

  it('descriptions an earlier version stored are dropped when read', () => {
    const field = { id: 'customfield_10114', name: 'Severity', description: OWNER, clauseNames: [] };
    const fields = scrubStoredRecords('fields', [field]);
    expect(fields.changed).toBe(true);
    expect(hasAccountIdOrEmail(JSON.stringify(fields.records))).toBe(false);
    expect(fields.records).toEqual([{ ...field, description: null }]);
    // what 3.5.0 stored: the email replaced, the person's name kept
    const kept = scrubStoredRecords('fields', [{ ...field, description: 'Owner: Priya Raman ((user)); ask before changing' }]);
    expect(kept).toEqual({ records: [{ ...field, description: null }], changed: true });
    expect(scrubStoredRecords('fields', [{ ...field, description: null }]).changed).toBe(false);
    for (const key of ['fields', 'fieldSchemes', 'screens'] as const) {
      const { records, changed } = scrubStoredRecords(key, [{ id: '1', name: 'X', description: OWNER }]);
      expect(changed).toBe(true);
      expect(records).toEqual([{ id: '1', name: 'X', description: null }]);
    }
  });
});
