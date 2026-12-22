// An Update field post function with an empty value clears the field. Jira's newer workflows API has one rule key for
// every Update field post function (system:update-field) and reads such a rule back as
// `{"field": "customfield_10114", "value": "", "mode": ""}` (the test site, Quillbrook incident workflow, Reopen; Jira's own
// "Reopen Issue" rules clear the resolution the same way); the older API names it ClearFieldValuePostFunction. The
// crawl records that the rule clears its field (ruleSubType CLEARS_FIELD_SUBTYPE), never the value a rule sets.
import { describe, expect, it } from 'vitest';
import { CLEARS_FIELD_SUBTYPE, clearSubTypeOf, clearsItsField } from '../../src/crawl/rule-scan';
import { workflowsStage } from '../../src/crawl/workflows';
import type { WorkflowRuleRef } from '../../src/model/types';
import { FIELDS } from '../fixtures/jira/site';
import { WF1_PROJECT_USAGES_PAGE_1, WF1_PROJECT_USAGES_PAGE_2, WF1_SCHEME_USAGES, WORKFLOWS_RAW, WORKFLOWS_V2_RAW, WORKFLOWS_V2_STATUSES_RAW, WORKFLOW_SCHEMES_RAW } from '../fixtures/jira/workflows';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const LEGACY_PATH = '/rest/api/3/workflow/search?expand=transitions,transitions.rules,statuses,schemes,projects';
const V2_PATH = '/rest/api/3/workflows/search?expand=values.transitions&orderBy=created';
const WF1 = '/rest/api/3/workflow/3a1b2c3d-0000-4000-8000-000000000001';
const WF2 = '/rest/api/3/workflow/3a1b2c3d-0000-4000-8000-000000000002';

/** A deep copy of the fixture where `edit` replaces each object it returns a new one for. */
function withUpdateValue<T>(raw: T, edit: (rule: Record<string, unknown>) => Record<string, unknown> | null): T {
  const walk = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(walk);
    if (v === null || typeof v !== 'object') return v;
    const o = v as Record<string, unknown>;
    const changed = edit(o);
    if (changed) return changed;
    return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, walk(x)]));
  };
  return walk(raw) as T;
}

const statusesOf = (values: readonly unknown[]) => {
  const refs = new Set(values.flatMap((w) => ((w as { statuses: { statusReference: string }[] }).statuses ?? []).map((s) => s.statusReference)));
  return { statuses: WORKFLOWS_V2_STATUSES_RAW.filter((s) => refs.has(s.statusReference)) };
};

function v2Routes(items: unknown[]): Route[] {
  return [
    { path: V2_PATH, paged: { items, style: 'offset', pageSize: 1, extra: statusesOf } },
    { path: `${WF1}/projectUsages`, body: WF1_PROJECT_USAGES_PAGE_1 },
    { path: `${WF1}/projectUsages?nextPageToken=pu-2`, body: WF1_PROJECT_USAGES_PAGE_2 },
    { path: `${WF1}/workflowSchemes`, body: WF1_SCHEME_USAGES },
    { path: `${WF2}/projectUsages`, body: { workflowId: '3a1b2c3d-0000-4000-8000-000000000002', projects: { values: [] } } },
    { path: `${WF2}/workflowSchemes`, body: { workflowId: '3a1b2c3d-0000-4000-8000-000000000002', workflowSchemes: { values: [] } } },
    { path: '/rest/api/3/workflowscheme', paged: { items: WORKFLOW_SCHEMES_RAW, style: 'offset', pageSize: 1 } },
  ];
}

async function createRef(routes: Route[]): Promise<WorkflowRuleRef | undefined> {
  const jira = fakeJira(routes);
  const f = fakeCtx(jira.fetch);
  await seed(f, 'fields', FIELDS);
  expect((await workflowsStage.run(f.ctx)).done).toBe(true);
  const refs = await f.ctx.read('workflowRuleRefs');
  return refs.find((r) => r.transitionId === '1' && r.ruleKind === 'postFunction');
}

describe('a post function that clears its field', () => {
  it('clearSubTypeOf: an empty value with no mode, an empty mode or replace clears; anything else is not recorded as clearing', () => {
    expect(clearSubTypeOf('system:update-field', { field: 'customfield_10114', value: '', mode: '' })).toBe(CLEARS_FIELD_SUBTYPE);
    expect(clearSubTypeOf('system:update-field', { field: 'customfield_10114', value: '', mode: 'replace' })).toBe(CLEARS_FIELD_SUBTYPE);
    expect(clearSubTypeOf('System:Update-Field', { field: 'customfield_10114', value: '' })).toBe(CLEARS_FIELD_SUBTYPE);
    expect(clearSubTypeOf('ClearFieldValuePostFunction', { fieldId: 'customfield_10114' })).toBe(CLEARS_FIELD_SUBTYPE);
    expect(clearSubTypeOf('com.atlassian.jira.workflow.function.issue.ClearFieldValuePostFunction', {})).toBe(CLEARS_FIELD_SUBTYPE);
    // a value is set, appended to, or not readable: what the rule leaves is not known to be empty
    expect(clearSubTypeOf('system:update-field', { field: 'customfield_10054', value: 'escalated by workflow', mode: 'replace' })).toBeNull();
    expect(clearSubTypeOf('system:update-field', { field: 'customfield_10114', value: '', mode: 'append' })).toBeNull();
    expect(clearSubTypeOf('system:update-field', { field: 'customfield_10114' })).toBeNull();
    expect(clearSubTypeOf('system:update-field', { field: 'customfield_10114', value: null })).toBeNull();
    expect(clearSubTypeOf('UpdateIssueCustomFieldPostFunction', { fieldId: 'customfield_10114', fieldValue: '' })).toBeNull();
    expect(clearSubTypeOf('system:copy-value-from-other-field', { value: '' })).toBeNull();
  });

  it('clearsItsField reads the flag on post functions only', () => {
    expect(clearsItsField({ ruleKind: 'postFunction', ruleSubType: CLEARS_FIELD_SUBTYPE })).toBe(true);
    expect(clearsItsField({ ruleKind: 'postFunction', ruleSubType: null })).toBe(false);
    expect(clearsItsField({ ruleKind: 'validator', ruleSubType: CLEARS_FIELD_SUBTYPE })).toBe(false);
  });

  it('the newer workflows API: the update-field rule with an empty value is recorded as clearing, one that sets a value is not', async () => {
    const clearing = withUpdateValue(WORKFLOWS_V2_RAW, (o) => (o['ruleKey'] === 'system:update-field' ? { ...o, parameters: { field: 'customfield_10001', value: '', mode: '' } } : null));
    expect(await createRef(v2Routes(clearing))).toMatchObject({ ruleType: 'system:update-field', ruleSubType: CLEARS_FIELD_SUBTYPE, fieldId: 'customfield_10001', path: 'parameters.field' });
    expect(await createRef(v2Routes(WORKFLOWS_V2_RAW))).toMatchObject({ ruleType: 'system:update-field', ruleSubType: null, fieldId: 'customfield_10001' });
  });

  it('the older workflows API: ClearFieldValuePostFunction is recorded as clearing, and no value is stored', async () => {
    const clearing = withUpdateValue(WORKFLOWS_RAW, (o) => (o['type'] === 'UpdateIssueCustomFieldPostFunction' ? { type: 'ClearFieldValuePostFunction', configuration: { fieldId: 'customfield_10001' } } : null));
    const ref = await createRef([{ path: LEGACY_PATH, paged: { items: clearing, style: 'offset', pageSize: 1 } }]);
    expect(ref).toMatchObject({ ruleType: 'ClearFieldValuePostFunction', ruleSubType: CLEARS_FIELD_SUBTYPE, fieldId: 'customfield_10001', path: 'configuration.fieldId' });
    expect(Object.keys(ref ?? {})).not.toContain('value');
  });
});
