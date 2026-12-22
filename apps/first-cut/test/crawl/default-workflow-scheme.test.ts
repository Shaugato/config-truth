// Projects on Jira's Default Workflow Scheme run the system workflow "jira". Jira stores that scheme without an id
// (REST docs of GET /rest/api/3/workflowscheme/project), so the workflow's usage list may leave those projects out, and
// an empty list would read as "no project uses workflow jira" in every report that follows a transition screen of it
// (for example a custom field added to the Resolve Issue Screen). The workflows stage adds them from
// GET /rest/api/3/workflowscheme/project, or stores projectsRead false when that read is refused.
import { describe, expect, it } from 'vitest';
import { workflowsStage } from '../../src/crawl/workflows';
import type { ProjectRec } from '../../src/model/types';
import { FIELDS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const V2_PATH = '/rest/api/3/workflows/search?expand=values.transitions&orderBy=created';
const JIRA_ID = '5b6c7d8e-0000-4000-8000-000000000009';
const JIRA_WF = `/rest/api/3/workflow/${JIRA_ID}`;

/** The system workflow: Resolve Issue goes through the Resolve Issue Screen (id 3). */
const SYSTEM_WORKFLOW = {
  id: JIRA_ID,
  name: 'jira',
  statuses: [{ statusReference: '1' }, { statusReference: '5' }],
  transitions: [
    { id: '1', name: 'Create', type: 'INITIAL', toStatusReference: '1', conditions: { operation: 'ALL', conditions: [], conditionGroups: [] }, validators: [], actions: [] },
    { id: '5', name: 'Resolve Issue', type: 'DIRECTED', toStatusReference: '5', transitionScreen: { ruleKey: 'system:transition-screen', parameters: { screenId: '3' } }, conditions: { operation: 'ALL', conditions: [], conditionGroups: [] }, validators: [], actions: [] },
  ],
};
const STATUSES = [{ statusReference: '1', name: 'Open' }, { statusReference: '5', name: 'Resolved' }];

const PROJECTS: ProjectRec[] = [
  { id: '10100', key: 'OPS', name: 'Operations', typeKey: 'software', simplified: false },
  { id: '10101', key: 'FIN', name: 'Finance requests', typeKey: 'business', simplified: false },
  { id: '10102', key: 'WEB', name: 'Website', typeKey: 'software', simplified: false },
  // team-managed: Jira ignores it in workflowscheme/project, so it is not sent
  { id: '10103', key: 'TEAM', name: 'Team board', typeKey: 'software', simplified: true },
];
const BY_PROJECT = '/rest/api/3/workflowscheme/project?projectId=10100&projectId=10101&projectId=10102';
const BY_PROJECT_ANSWER = {
  values: [
    // the Default Workflow Scheme: no id
    { projectIds: ['10100', '10101'], workflowScheme: { name: 'Default Workflow Scheme', description: 'Default Workflow Scheme', defaultWorkflow: 'jira', issueTypeMappings: {} } },
    { projectIds: ['10102'], workflowScheme: { id: 10200, name: 'WEB: Software Simplified Workflow Scheme', defaultWorkflow: 'Software Simplified Workflow for Project WEB', issueTypeMappings: {} } },
  ],
};

function routes(extra: Route[]): Route[] {
  return [
    { path: V2_PATH, paged: { items: [SYSTEM_WORKFLOW], style: 'offset', pageSize: 50, extra: () => ({ statuses: STATUSES }) } },
    // the usage list answers no project, as it does for the system workflow
    { path: `${JIRA_WF}/projectUsages`, body: { workflowId: JIRA_ID, projects: { values: [] } } },
    { path: `${JIRA_WF}/workflowSchemes`, body: { workflowId: JIRA_ID, workflowSchemes: { values: [] } } },
    ...extra,
  ];
}

async function run(extra: Route[]) {
  const jira = fakeJira(routes(extra));
  const f = fakeCtx(jira.fetch);
  await seed(f, 'fields', FIELDS);
  await seed(f, 'projects', PROJECTS);
  // the Resolve Issue Screen holds a custom field, so the workflow's projects are read
  await seed(f, 'screenFieldUses', [{ fieldId: 'customfield_10001', screenId: '3' }]);
  expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 1 });
  const wf = (await f.ctx.read('workflows'))[0]!;
  return { jira, f, wf };
}

describe('the system workflow "jira" and the Default Workflow Scheme', () => {
  it('adds the projects on the Default Workflow Scheme when the usage list names none', async () => {
    const { jira, f, wf } = await run([{ path: BY_PROJECT, body: BY_PROJECT_ANSWER }]);
    expect(wf).toMatchObject({ name: 'jira', isDefault: true, projectIds: ['10100', '10101'], projectsRead: true });
    expect(jira.calls.filter((c) => c.startsWith('/rest/api/3/workflowscheme/project'))).toEqual([BY_PROJECT]);
    expect(f.warnings).toEqual([]);
  });

  it('stores projectsRead false, with a warning, when Jira refuses the read by project', async () => {
    const { f, wf } = await run([{ path: BY_PROJECT, status: 403 }]);
    expect(wf).toMatchObject({ name: 'jira', projectIds: [], projectsRead: false });
    expect(f.warnings).toEqual([
      `workflows: 403 on ${BY_PROJECT}; the projects on Jira's Default Workflow Scheme (workflow jira) could not be read, so which projects use workflow jira is not known`,
    ]);
  });

  it('asks in batches of 100 projects and leaves out the projects the usage list already names', async () => {
    const many: ProjectRec[] = Array.from({ length: 150 }, (_, i) => ({ id: String(20000 + i), key: `P${i}`, name: `Project ${i}`, typeKey: 'software', simplified: false }));
    const jira = fakeJira([
      { path: V2_PATH, paged: { items: [SYSTEM_WORKFLOW], style: 'offset', pageSize: 50, extra: () => ({ statuses: STATUSES }) } },
      { path: `${JIRA_WF}/projectUsages`, body: { workflowId: JIRA_ID, projects: { values: [{ id: '20000' }] } } },
      { path: `${JIRA_WF}/workflowSchemes`, body: { workflowId: JIRA_ID, workflowSchemes: { values: [] } } },
      { path: /\/rest\/api\/3\/workflowscheme\/project\?projectId=20001&/, body: { values: [{ projectIds: ['20001', '20050'], workflowScheme: { name: 'Default Workflow Scheme', defaultWorkflow: 'jira' } }] } },
      { path: /\/rest\/api\/3\/workflowscheme\/project\?projectId=20101&/, body: { values: [{ projectIds: ['20149'], workflowScheme: { name: 'Default Workflow Scheme', defaultWorkflow: 'jira' } }] } },
    ]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    await seed(f, 'projects', many);
    await seed(f, 'screenFieldUses', [{ fieldId: 'customfield_10001', screenId: '3' }]);
    await workflowsStage.run(f.ctx);
    const calls = jira.calls.filter((c) => c.startsWith('/rest/api/3/workflowscheme/project'));
    expect(calls).toHaveLength(2);
    expect(calls.map((c) => (c.match(/projectId=/g) ?? []).length)).toEqual([100, 49]);
    expect((await f.ctx.read('workflows'))[0]).toMatchObject({ projectIds: ['20000', '20001', '20050', '20149'], projectsRead: true });
  });

  it('makes no such call when no report reads the projects of "jira"', async () => {
    const jira = fakeJira(routes([]));
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    await seed(f, 'projects', PROJECTS);
    // no screen holds a custom field and no rule names one: the workflow's projects are not read at all
    await seed(f, 'screenFieldUses', []);
    await workflowsStage.run(f.ctx);
    expect(jira.calls.some((c) => c.startsWith('/rest/api/3/workflowscheme/project'))).toBe(false);
    expect((await f.ctx.read('workflows'))[0]).toMatchObject({ projectsRead: false });
  });
});
