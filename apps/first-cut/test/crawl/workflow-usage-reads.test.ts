// The workflows stage reads a workflow's projects and workflow schemes only when the workflow has a rule naming a custom
// field: the reports look a workflow up only through such a rule, so on a site with many workflows (team-managed
// projects each bring their own) the other workflows cost no call beyond the search.
import { describe, expect, it } from 'vitest';
import { workflowsStage } from '../../src/crawl/workflows';
import { FIELDS } from '../fixtures/jira/site';
import { WF1_PROJECT_USAGES_PAGE_1, WF1_PROJECT_USAGES_PAGE_2, WF1_SCHEME_USAGES, WORKFLOWS_V2_RAW, WORKFLOWS_V2_STATUSES_RAW, WORKFLOW_SCHEMES_RAW } from '../fixtures/jira/workflows';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const V2_PATH = '/rest/api/3/workflows/search?expand=values.transitions&orderBy=created';
const WF1_ID = '3a1b2c3d-0000-4000-8000-000000000001';
const WF1 = `/rest/api/3/workflow/${WF1_ID}`;

/** A workflow whose transitions carry rules, none naming a custom field (a permission condition, a system field). */
function plainWorkflow(i: number): Record<string, unknown> {
  return {
    id: `9f000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
    name: `Team workflow ${i}`,
    statuses: [{ statusReference: '10000' }],
    transitions: [
      { id: '1', name: 'Create', type: 'INITIAL', toStatusReference: '10000', conditions: { operation: 'ALL', conditions: [], conditionGroups: [] }, validators: [], actions: [] },
      {
        id: '11', name: 'Start', type: 'DIRECTED', toStatusReference: '10000',
        conditions: { operation: 'ALL', conditions: [{ ruleKey: 'system:check-permission', parameters: { permissionKey: 'TRANSITION_ISSUES' } }], conditionGroups: [] },
        validators: [{ ruleKey: 'system:validate-field-value', parameters: { ruleType: 'fieldRequired', fieldsRequired: 'assignee' } }],
        actions: [{ ruleKey: 'system:update-field', parameters: { field: 'assignee', value: '', mode: 'replace' } }],
      },
    ],
  };
}

const PLAIN = Array.from({ length: 30 }, (_, i) => plainWorkflow(i + 1));

function routes(items: readonly unknown[]): Route[] {
  return [
    { path: V2_PATH, paged: { items, style: 'offset', pageSize: 50, extra: () => ({ statuses: WORKFLOWS_V2_STATUSES_RAW }) } },
    { path: `${WF1}/projectUsages`, body: WF1_PROJECT_USAGES_PAGE_1 },
    { path: `${WF1}/projectUsages?nextPageToken=pu-2`, body: WF1_PROJECT_USAGES_PAGE_2 },
    { path: `${WF1}/workflowSchemes`, body: WF1_SCHEME_USAGES },
    { path: '/rest/api/3/workflowscheme', paged: { items: WORKFLOW_SCHEMES_RAW, style: 'offset', pageSize: 50 } },
  ];
}

describe('workflow usage reads', () => {
  it('reads projects and schemes only for the workflow with a rule naming a custom field; the 30 others cost no call', async () => {
    const jira = fakeJira(routes([WORKFLOWS_V2_RAW[0], ...PLAIN]));
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 31 });
    const workflows = await f.ctx.read('workflows');
    expect(workflows.find((w) => w.id === WF1_ID)).toMatchObject({ projectIds: ['10000', '10002'], schemeIds: ['10100'] });
    // every workflow is still recorded, with its transition count; the lists of the others are left empty
    expect(workflows.filter((w) => w.id !== WF1_ID)).toHaveLength(30);
    for (const w of workflows.filter((x) => x.id !== WF1_ID)) expect(w).toMatchObject({ projectIds: [], schemeIds: [], transitionCount: 2 });
    expect(new Set((await f.ctx.read('workflowRuleRefs')).map((r) => r.workflowId))).toEqual(new Set([WF1_ID]));
    expect(await f.ctx.read('workflowSchemes')).toEqual([{ id: '10100', name: 'DEV: Workflow Scheme' }]);
    // 1 search page + WF1's 2 projectUsages pages + 1 workflowSchemes + 1 workflowscheme list
    expect(jira.calls.filter((c) => /\/workflow\/[^/]+\/(projectUsages|workflowSchemes)/.test(c) && !c.startsWith(WF1))).toEqual([]);
    expect(jira.calls).toHaveLength(5);
    expect(f.warnings).toEqual([]);
  });

  it('with no rule naming a custom field anywhere, the stage makes only the search call', async () => {
    const jira = fakeJira(routes(PLAIN));
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 30 });
    expect(await f.ctx.read('workflowRuleRefs')).toEqual([]);
    expect(await f.ctx.read('workflowSchemes')).toEqual([]);
    expect(jira.calls).toEqual([`${V2_PATH}&startAt=0&maxResults=50`]);
  });
});
