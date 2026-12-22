import { describe, expect, it } from 'vitest';
import { workflowsStage } from '../../src/crawl/workflows';
import type { WorkflowRuleRef } from '../../src/model/types';
import { FIELDS } from '../fixtures/jira/site';
import { WF1_PROJECT_USAGES_PAGE_1, WF1_PROJECT_USAGES_PAGE_2, WF1_SCHEME_USAGES, WORKFLOWS_RAW, WORKFLOWS_V2_RAW, WORKFLOWS_V2_STATUSES_RAW, WORKFLOW_SCHEMES_RAW } from '../fixtures/jira/workflows';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const PATH = '/rest/api/3/workflow/search?expand=transitions,transitions.rules,statuses,schemes,projects';
const WF = { workflowId: '3a1b2c3d-0000-4000-8000-000000000001', workflowName: 'DEV: Bug Workflow' };
/** a rule that is not a required-field validator carries no subtype and no ignoreContext */
const PLAIN = { ruleSubType: null, ignoreContext: null };
/** WF1's one transition that shows a screen (transition-screens.ts) */
const START_TRIAGE_SCREEN = [{ transitionId: '21', transitionName: 'Start triage', toStatusName: 'In Triage', screenId: '10001' }];

describe('workflows stage', () => {
  it('writes workflows, schemes and every rule reference to a custom field', async () => {
    const jira = fakeJira([{ path: PATH, paged: { items: WORKFLOWS_RAW, style: 'offset', pageSize: 1 } }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    expect(await f.ctx.read('workflows')).toEqual([
      // the deprecated search expands projects, so every workflow's projects are read
      { id: '3a1b2c3d-0000-4000-8000-000000000001', name: 'DEV: Bug Workflow', isDefault: false, schemeIds: ['10100'], projectIds: ['10000'], transitionCount: 3, transitionScreens: START_TRIAGE_SCREEN, projectsRead: true },
      { id: '3a1b2c3d-0000-4000-8000-000000000002', name: 'jira', isDefault: true, schemeIds: [], projectIds: [], transitionCount: 1, transitionScreens: [], projectsRead: true },
    ]);
    expect(await f.ctx.read('workflowSchemes')).toEqual([{ id: '10100', name: 'DEV: Workflow Scheme' }]);
    const expected: WorkflowRuleRef[] = [
      { ...WF, ...PLAIN, transitionId: '1', transitionName: 'Create', toStatusName: 'Open', ruleKind: 'postFunction', ruleType: 'UpdateIssueCustomFieldPostFunction', fieldId: 'customfield_10001', path: 'configuration.fieldId', hasScreen: false, transitionScreenId: null },
      { ...WF, ...PLAIN, transitionId: '21', transitionName: 'Start triage', toStatusName: 'In Triage', ruleKind: 'condition', ruleType: 'ValueFieldCondition', fieldId: 'customfield_10001', path: 'configuration.fieldId', hasScreen: true, transitionScreenId: '10001' },
      { ...WF, transitionId: '21', transitionName: 'Start triage', toStatusName: 'In Triage', ruleKind: 'validator', ruleType: 'FieldRequiredValidator', ruleSubType: null, fieldId: 'customfield_10002', path: 'configuration.fieldIds[0]', hasScreen: true, transitionScreenId: '10001', ignoreContext: true },
      { ...WF, transitionId: '21', transitionName: 'Start triage', toStatusName: 'In Triage', ruleKind: 'validator', ruleType: 'FieldRequiredValidator', ruleSubType: null, fieldId: 'customfield_10003', path: 'configuration.fieldIds[1]', hasScreen: true, transitionScreenId: '10001', ignoreContext: true },
      { ...WF, ...PLAIN, transitionId: '21', transitionName: 'Start triage', toStatusName: 'In Triage', ruleKind: 'postFunction', ruleType: 'CopyValueFromOtherFieldPostFunction', fieldId: 'customfield_10003', path: 'configuration.sourceFieldId', hasScreen: true, transitionScreenId: '10001' },
      { ...WF, ...PLAIN, transitionId: '21', transitionName: 'Start triage', toStatusName: 'In Triage', ruleKind: 'postFunction', ruleType: 'CopyValueFromOtherFieldPostFunction', fieldId: 'customfield_10001', path: 'configuration.destinationFieldId', hasScreen: true, transitionScreenId: '10001' },
    ];
    expect(await f.ctx.read('workflowRuleRefs')).toEqual(expected);
    expect(jira.calls).toHaveLength(3); // the newer search (absent here) is tried first;
  });

  it('uses the workflow name as id when Jira gives no entity id', async () => {
    const legacy = { id: { name: 'Old workflow' }, transitions: [], statuses: [], isDefault: false, schemes: [], projects: [] };
    const jira = fakeJira([{ path: PATH, paged: { items: [legacy], style: 'offset', pageSize: 50 } }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    await workflowsStage.run(f.ctx);
    expect(await f.ctx.read('workflows')).toEqual([{ id: 'Old workflow', name: 'Old workflow', isDefault: false, schemeIds: [], projectIds: [], transitionCount: 0, transitionScreens: [], projectsRead: true }]);
  });

  it('skips the stage on a 403 first call', async () => {
    const jira = fakeJira([{ path: PATH, status: 403 }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(f.warnings[0]).toMatch(/^workflows: 403 on/);
    expect(await f.ctx.read('workflowRuleRefs')).toEqual([]);
  });
});

// ---- the newer workflows API (primary); the deprecated search above is only read when it is absent

const V2_PATH = '/rest/api/3/workflows/search?expand=values.transitions&orderBy=created';
const WF1 = '/rest/api/3/workflow/3a1b2c3d-0000-4000-8000-000000000001';
const WF2 = '/rest/api/3/workflow/3a1b2c3d-0000-4000-8000-000000000002';

/** the page's statuses: those the shown workflows reference, as Jira does it */
const statusesOf = (values: readonly unknown[]) => {
  const refs = new Set(values.flatMap((w) => ((w as { statuses: { statusReference: string }[] }).statuses ?? []).map((s) => s.statusReference)));
  return { statuses: WORKFLOWS_V2_STATUSES_RAW.filter((s) => refs.has(s.statusReference)) };
};

const v2Routes = (): Route[] => [
  { path: V2_PATH, paged: { items: WORKFLOWS_V2_RAW, style: 'offset', pageSize: 1, extra: statusesOf } },
  { path: `${WF1}/projectUsages`, body: WF1_PROJECT_USAGES_PAGE_1 },
  { path: `${WF1}/projectUsages?nextPageToken=pu-2`, body: WF1_PROJECT_USAGES_PAGE_2 },
  { path: `${WF1}/workflowSchemes`, body: WF1_SCHEME_USAGES },
  { path: `${WF2}/projectUsages`, body: { workflowId: '3a1b2c3d-0000-4000-8000-000000000002', projects: { values: [] } } },
  { path: `${WF2}/workflowSchemes`, body: { workflowId: '3a1b2c3d-0000-4000-8000-000000000002', workflowSchemes: { values: [] } } },
  { path: '/rest/api/3/workflowscheme', paged: { items: WORKFLOW_SCHEMES_RAW, style: 'offset', pageSize: 1 } },
];

const V2_REFS: WorkflowRuleRef[] = [
  { ...WF, ...PLAIN, transitionId: '1', transitionName: 'Create', toStatusName: 'Open', ruleKind: 'postFunction', ruleType: 'system:update-field', fieldId: 'customfield_10001', path: 'parameters.field', hasScreen: false, transitionScreenId: null },
  { ...WF, ...PLAIN, transitionId: '21', transitionName: 'Start triage', toStatusName: 'In Triage', ruleKind: 'condition', ruleType: 'system:check-field-value', fieldId: 'customfield_10001', path: 'parameters.fieldId', hasScreen: true, transitionScreenId: '10001' },
  { ...WF, transitionId: '21', transitionName: 'Start triage', toStatusName: 'In Triage', ruleKind: 'validator', ruleType: 'system:validate-field-value', ruleSubType: 'fieldRequired', fieldId: 'customfield_10002', path: 'parameters.fieldsRequired', hasScreen: true, transitionScreenId: '10001', ignoreContext: true },
  { ...WF, transitionId: '21', transitionName: 'Start triage', toStatusName: 'In Triage', ruleKind: 'validator', ruleType: 'system:validate-field-value', ruleSubType: 'fieldRequired', fieldId: 'customfield_10003', path: 'parameters.fieldsRequired', hasScreen: true, transitionScreenId: '10001', ignoreContext: true },
  { ...WF, ...PLAIN, transitionId: '21', transitionName: 'Start triage', toStatusName: 'In Triage', ruleKind: 'postFunction', ruleType: 'system:copy-value-from-other-field', fieldId: 'customfield_10003', path: 'parameters.sourceFieldKey', hasScreen: true, transitionScreenId: '10001' },
  { ...WF, ...PLAIN, transitionId: '21', transitionName: 'Start triage', toStatusName: 'In Triage', ruleKind: 'postFunction', ruleType: 'system:copy-value-from-other-field', fieldId: 'customfield_10001', path: 'parameters.targetFieldKey', hasScreen: true, transitionScreenId: '10001' },
];

describe('workflows stage, the newer workflows API', () => {
  const V2_WORKFLOWS = [
    { id: '3a1b2c3d-0000-4000-8000-000000000001', name: 'DEV: Bug Workflow', isDefault: false, schemeIds: ['10100'], projectIds: ['10000', '10002'], transitionCount: 3, transitionScreens: START_TRIAGE_SCREEN, projectsRead: true },
    // no rule naming a custom field and no transition screen: its usages are not read
    { id: '3a1b2c3d-0000-4000-8000-000000000002', name: 'jira', isDefault: true, schemeIds: [], projectIds: [], transitionCount: 1, transitionScreens: [], projectsRead: false },
  ];

  it('reads workflows, usages, schemes and rule refs from the newer API without touching the deprecated search', async () => {
    const jira = fakeJira(v2Routes());
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    expect(await f.ctx.read('workflows')).toEqual(V2_WORKFLOWS);
    expect(await f.ctx.read('workflowSchemes')).toEqual([{ id: '10100', name: 'DEV: Workflow Scheme' }]);
    expect(await f.ctx.read('workflowRuleRefs')).toEqual(V2_REFS);
    expect(f.warnings).toEqual([]);
    expect(jira.calls.some((c) => c.startsWith(PATH))).toBe(false);
    expect(jira.calls.filter((c) => c.startsWith(V2_PATH))).toHaveLength(2);
    // WF1's two pages; 'jira' (WF2) has no rule naming a custom field, so its usages are not read
    expect(jira.calls.filter((c) => c.includes('projectUsages'))).toHaveLength(2);
    expect(jira.calls.some((c) => c.startsWith(WF2))).toBe(false);
    expect(jira.calls.filter((c) => c.startsWith('/rest/api/3/workflowscheme?'))).toHaveLength(2);
  });

  it('checkpoints after a workflow when out of time and resumes with no duplicates', async () => {
    const jira = fakeJira(v2Routes());
    const first = fakeCtx(jira.fetch, { outOfTimeAfter: 1 });
    await seed(first, 'fields', FIELDS);
    expect(await workflowsStage.run(first.ctx)).toEqual({ done: false, cursor: '1:1:3a1b2c3d-0000-4000-8000-000000000001', count: 1 });
    expect(await first.ctx.read('workflows')).toEqual([V2_WORKFLOWS[0]]);
    expect(await first.ctx.read('workflowRuleRefs')).toEqual(V2_REFS);
    expect(await first.ctx.read('workflowSchemes')).toEqual([]);

    const second = fakeCtx(jira.fetch, { cursor: '1:1:3a1b2c3d-0000-4000-8000-000000000001', store: first.store, kvs: first.kvs });
    expect(await workflowsStage.run(second.ctx)).toEqual({ done: true, count: 2 });
    expect(await second.ctx.read('workflows')).toEqual(V2_WORKFLOWS);
    expect(await second.ctx.read('workflowRuleRefs')).toEqual(V2_REFS);
    expect(await second.ctx.read('workflowSchemes')).toEqual([{ id: '10100', name: 'DEV: Workflow Scheme' }]);
    expect(jira.calls.filter((c) => c.startsWith(`${WF1}/projectUsages`))).toHaveLength(2);
    // the first invocation reads only the page it needs; the resume reads the page from the last workflow read (it holds
    // that workflow, so the list did not move) and goes on from there: it does not search from the start again
    expect(jira.calls.filter((c) => c.startsWith(V2_PATH))).toEqual([
      `${V2_PATH}&startAt=0&maxResults=50`,
      `${V2_PATH}&startAt=0&maxResults=50`, `${V2_PATH}&startAt=1&maxResults=50`,
    ]);
  });

  it('warns per workflow when its usages answer 404 and keeps the workflow', async () => {
    const jira = fakeJira(v2Routes().filter((r) => !String(r.path).startsWith(`${WF1}/projectUsages`)));
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    expect((await f.ctx.read('workflows'))[0]).toMatchObject({ id: '3a1b2c3d-0000-4000-8000-000000000001', projectIds: [], schemeIds: ['10100'], projectsRead: false });
    expect(f.warnings).toEqual([`workflows: 404 on ${WF1}/projectUsages; the projects using workflow DEV: Bug Workflow could not be read`]);
  });

  it('skips the stage on a 403 from the newer search without trying the deprecated one', async () => {
    const jira = fakeJira([{ path: V2_PATH, status: 403 }, { path: PATH, paged: { items: WORKFLOWS_RAW, style: 'offset', pageSize: 50 } }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(f.warnings[0]).toMatch(/^workflows: 403 on first call/);
    expect(jira.calls).toHaveLength(1);
  });

  it('falls back to the deprecated search only when the newer one is absent, and skips when both are', async () => {
    const jira = fakeJira([{ path: V2_PATH, status: 404 }, { path: PATH, status: 410 }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(f.logs.some((l) => l.includes('404 on') && l.includes('deprecated workflow search'))).toBe(true);
    expect(f.warnings[0]).toMatch(/^workflows: 410 on first call/);
    expect(jira.calls).toHaveLength(2);
  });
});
