// Workflow rules from Connect and Forge apps keep their settings in `parameters.config`, a JSON payload string (Jira
// REST docs, "Connect & Forge" rules: connect:expression-validator, connect:expression-condition,
// connect:remote-workflow-function, forge:expression-validator), and often name a field inside a Jira expression.
// The scanner walks the payload and finds known field ids written inside longer text.
import { describe, expect, it } from 'vitest';
import { scanRuleForFieldRefs } from '../../src/crawl/rule-scan';
import { collectRuleKeyRules, crawlWorkflowsV2 } from '../../src/crawl/workflows-v2';
import { fakeCtx } from './fake-ctx';
import { fakeJira } from './fake-jira';

const KNOWN = new Set(['customfield_10114', 'customfield_10115']);
const scan = (ruleKey: string, parameters: unknown) => scanRuleForFieldRefs({ type: ruleKey, configuration: parameters }, KNOWN, 'parameters');
/** the REST-doc shape of a Connect or Forge rule's parameters */
const appRule = (config: string) => ({ appKey: 'com.example.workflow-tools', config, id: '5ea2cbc1-2d1d-4f2c-8b59-1f8a0c6e7b11', disabled: 'false', tag: '' });

describe('workflow rules from Connect and Forge apps', () => {
  it('finds a field id inside the JSON payload of a Connect post function', () => {
    expect(scan('connect:remote-workflow-function', appRule('{"fieldId":"customfield_10114","value":""}'))).toEqual([
      { fieldId: 'customfield_10114', path: 'parameters.config(JSON).fieldId' },
    ]);
  });

  it('finds a field id inside a Jira expression in a Forge validator payload', () => {
    expect(scan('forge:expression-validator', appRule('{"expression":"issue.customfield_10114 != null","errorMessage":"Set a severity"}'))).toEqual([
      { fieldId: 'customfield_10114', path: 'parameters.config(JSON).expression' },
    ]);
  });

  it('finds a field id inside a plain-text Jira expression in a Connect condition', () => {
    expect(scan('connect:expression-condition', appRule('issue.customfield_10115?.value == "High"'))).toEqual([
      { fieldId: 'customfield_10115', path: 'parameters.config' },
    ]);
    // bracket access and a text that starts like JSON but is an expression
    expect(scan('connect:expression-validator', appRule('["S1","S2"].includes(issue[\'customfield_10114\']?.value)'))).toEqual([
      { fieldId: 'customfield_10114', path: 'parameters.config' },
    ]);
  });

  it('counts an id inside longer text only when the field is known and the id is a whole word', () => {
    expect(scan('connect:expression-validator', appRule('issue.customfield_99999 != null && issue.xcustomfield_10114 != null && issue.customfield_10114_old != null'))).toEqual([]);
  });

  it('reads numeric ids under field keys, field ids used as keys, and nested JSON strings in the payload', () => {
    const payload = JSON.stringify({ fieldIds: [10114], rules: { customfield_10115: { required: true } }, inner: JSON.stringify({ field: 'customfield_10114' }) });
    expect(scan('forge:workflow-post-function', appRule(payload))).toEqual([
      { fieldId: 'customfield_10114', path: 'parameters.config(JSON).fieldIds[0]' },
      { fieldId: 'customfield_10115', path: 'parameters.config(JSON).rules.customfield_10115' },
      { fieldId: 'customfield_10114', path: 'parameters.config(JSON).inner(JSON).field' },
    ]);
  });

  it('never writes a payload key that is not a plain name into the path (it may be an account id or an email)', () => {
    const payload = JSON.stringify({
      '557058:0c6f2a9e-1d3b-4f5a-9c7e-2b8d4e6f1a3c': { field: 'customfield_10114' },
      'priya.raman@example.com': 'customfield_10115',
      '5b10ac8d82e05b22cc7d4ef5': 'issue.customfield_10115',
      'Bob Jones': ['customfield_10114'],
    });
    const refs = scan('connect:remote-workflow-function', appRule(payload));
    expect(refs).toEqual([
      { fieldId: 'customfield_10114', path: 'parameters.config(JSON).*.field' },
      { fieldId: 'customfield_10115', path: 'parameters.config(JSON).*' },
      { fieldId: 'customfield_10114', path: 'parameters.config(JSON).*[0]' },
    ]);
    for (const r of refs) expect(r.path).not.toMatch(/557058|example\.com|5b10ac|Bob/);
  });

  it('does not read the value an Update field post function sets as a reference, even when it names a field id', () => {
    expect(scan('system:update-field', { field: 'customfield_10114', value: 'Copied from customfield_10115', mode: 'replace' })).toEqual([
      { fieldId: 'customfield_10114', path: 'parameters.field' },
    ]);
    expect(scan('system:check-field-value', { fieldId: 'customfield_10114', fieldValue: '["customfield_10115 is set"]', comparator: '=' })).toEqual([
      { fieldId: 'customfield_10114', path: 'parameters.fieldId' },
    ]);
  });

  it('an unreadable payload is still searched as text', () => {
    expect(scan('connect:remote-workflow-function', appRule('{"fieldId":"customfield_10114",'))).toEqual([
      { fieldId: 'customfield_10114', path: 'parameters.config' },
    ]);
  });

  it('collects app rules beside built-in ones and the workflows stage stores their refs and reads the workflow\'s projects', async () => {
    const wfId = '7d2f9a10-0000-4000-8000-0000000000a1';
    const raw = {
      id: wfId,
      name: 'Incident workflow',
      transitions: [{
        id: '31',
        name: 'Resolve',
        toStatusReference: '10002',
        properties: {},
        conditions: { operation: 'ALL', conditions: [{ ruleKey: 'connect:expression-condition', parameters: appRule('issue.customfield_10115 != null') }], conditionGroups: [] },
        validators: [{ ruleKey: 'forge:expression-validator', parameters: appRule('{"expression":"issue.customfield_10114 != null"}') }],
        actions: [{ ruleKey: 'connect:remote-workflow-function', parameters: appRule('{"fieldId":"customfield_10114","value":""}') }],
      }],
    };
    expect(collectRuleKeyRules(raw.transitions[0]!.validators).map((r) => r.ruleKey)).toEqual(['forge:expression-validator']);
    const base = `/rest/api/3/workflow/${wfId}`;
    const jira = fakeJira([
      { path: `${base}/projectUsages`, body: { workflowId: wfId, projects: { values: [{ id: '10036' }] } } },
      { path: `${base}/workflowSchemes`, body: { workflowId: wfId, workflowSchemes: { values: [{ id: '10200' }] } } },
      { path: '/rest/api/3/workflowscheme', paged: { items: [{ id: 10200, name: 'Incident workflow scheme' }], style: 'offset', pageSize: 50 } },
    ]);
    const f = fakeCtx(jira.fetch);
    const out = await crawlWorkflowsV2(f.ctx, { workflows: [raw], statusNames: new Map([['10002', 'Resolved']]) }, KNOWN, new Set(), ['10200']);
    const common = { workflowId: wfId, workflowName: 'Incident workflow', transitionId: '31', transitionName: 'Resolve', toStatusName: 'Resolved', ruleSubType: null, hasScreen: false, transitionScreenId: null, ignoreContext: null };
    expect(out.refs).toEqual([
      { ...common, ruleKind: 'condition', ruleType: 'connect:expression-condition', fieldId: 'customfield_10115', path: 'parameters.config' },
      { ...common, ruleKind: 'validator', ruleType: 'forge:expression-validator', fieldId: 'customfield_10114', path: 'parameters.config(JSON).expression' },
      { ...common, ruleKind: 'postFunction', ruleType: 'connect:remote-workflow-function', fieldId: 'customfield_10114', path: 'parameters.config(JSON).fieldId' },
    ]);
    expect(out.workflows[0]).toMatchObject({ id: wfId, projectIds: ['10036'], schemeIds: ['10200'], projectsRead: true });
    expect(out.schemes).toEqual([{ id: '10200', name: 'Incident workflow scheme' }]);
  });
});
