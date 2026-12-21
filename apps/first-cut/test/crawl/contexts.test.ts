import { describe, expect, it } from 'vitest';
import { contextsStage } from '../../src/crawl/contexts';
import type { ContextRec } from '../../src/model/types';
import { SEVERITY_CONTEXTS_RAW, STORY_POINTS_CONTEXTS_RAW, STORY_POINTS_ISSUE_TYPE_MAPPING_RAW, STORY_POINTS_PROJECT_MAPPING_RAW } from '../fixtures/jira/contexts-screens';
import { FIELDS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const CUSTOMER_CONTEXTS_RAW = [{ id: 10300, name: 'Default Configuration Scheme for Customer', isGlobalContext: true, isAnyIssueType: true }];

const routes: Route[] = [
  { path: '/rest/api/3/field/customfield_10001/context', paged: { items: SEVERITY_CONTEXTS_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/field/customfield_10002/context', paged: { items: STORY_POINTS_CONTEXTS_RAW, style: 'offset', pageSize: 1 } },
  { path: '/rest/api/3/field/customfield_10002/context/projectmapping?contextId=10201', paged: { items: STORY_POINTS_PROJECT_MAPPING_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/field/customfield_10002/context/issuetypemapping?contextId=10200&contextId=10201', paged: { items: STORY_POINTS_ISSUE_TYPE_MAPPING_RAW, style: 'offset', pageSize: 2 } },
  { path: '/rest/api/3/field/customfield_10003/context', paged: { items: CUSTOMER_CONTEXTS_RAW, style: 'offset', pageSize: 50 } },
];

const EXPECTED: ContextRec[] = [
  { fieldId: 'customfield_10001', id: '10100', name: 'Default Configuration Scheme for Severity', isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] },
  { fieldId: 'customfield_10002', id: '10200', name: 'Default Configuration Scheme for Story Points', isGlobalContext: true, isAnyIssueType: false, projectIds: [], issueTypeIds: ['10001', '10002'] },
  { fieldId: 'customfield_10002', id: '10201', name: 'DEV only', isGlobalContext: false, isAnyIssueType: false, projectIds: ['10000'], issueTypeIds: ['10001'] },
  { fieldId: 'customfield_10003', id: '10300', name: 'Default Configuration Scheme for Customer', isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] },
];

describe('contexts stage', () => {
  it('writes every context with its mappings and skips mapping calls global contexts do not need', async () => {
    const jira = fakeJira(routes);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    expect(await contextsStage.run(f.ctx)).toEqual({ done: true, count: 4 });
    expect(await f.ctx.read('contexts')).toEqual(EXPECTED);
    // Severity and Customer: context list only; Story Points: 2 context pages + 1 project mapping + 2 issue type mapping pages
    expect(jira.calls.filter((c) => c.includes('customfield_10001'))).toHaveLength(1);
    expect(jira.calls.filter((c) => c.includes('customfield_10003'))).toHaveLength(1);
    expect(jira.calls.filter((c) => c.includes('customfield_10002/context?'))).toHaveLength(2);
    expect(jira.calls.filter((c) => c.includes('issuetypemapping'))).toHaveLength(2);
    expect(f.warnings).toEqual([]);
  });

  it('warns and continues when one field answers 404', async () => {
    const jira = fakeJira(routes.filter((r) => !String(r.path).includes('customfield_10002')));
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    expect(await contextsStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    expect((await f.ctx.read('contexts')).map((c) => c.id)).toEqual(['10100', '10300']);
    expect(f.warnings).toEqual(['contexts: 404 on the context list of customfield_10002; its contexts could not be read']);
  });

  it('checkpoints with a cursor when out of time and resumes without duplicates', async () => {
    const jira = fakeJira(routes);
    const first = fakeCtx(jira.fetch, { outOfTimeAfter: 1 });
    await seed(first, 'fields', FIELDS);
    const r1 = await contextsStage.run(first.ctx);
    expect(r1).toEqual({ done: false, cursor: '1', count: 1 });
    expect((await first.ctx.read('contexts')).map((c) => c.id)).toEqual(['10100']);
    const callsAfterFirst = jira.calls.length;

    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '1', outOfTimeAfter: 1 });
    const r2 = await contextsStage.run(second.ctx);
    expect(r2).toEqual({ done: false, cursor: '2', count: 3 });
    expect(jira.calls.slice(callsAfterFirst).every((c) => c.includes('customfield_10002'))).toBe(true);

    const third = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '2' });
    expect(await contextsStage.run(third.ctx)).toEqual({ done: true, count: 4 });
    expect(await third.ctx.read('contexts')).toEqual(EXPECTED);
  });

  it('skips the stage on a 403 for the very first call', async () => {
    const jira = fakeJira([{ path: '/rest/api/3/field/customfield_10001/context', status: 403 }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    expect(await contextsStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(f.warnings[0]).toMatch(/^contexts: 403 on first call \/rest\/api\/3\/field\/customfield_10001\/context/);
    expect(jira.calls).toHaveLength(1);
  });
});
