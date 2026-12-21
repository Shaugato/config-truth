// The pure helpers of the demo seeder: the request shapes (field scheme and legacy association
// bodies, role id lookup), the duplicate-name check, the ledger upgrade and the direct-run detection.
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  FIELDS,
  FIELD_PROJECTS,
  FIELD_SCHEME,
  AUTOMATION_RULE,
  automationRuleBody,
  bulkOutcome,
  failedResults,
  fieldSchemeBody,
  fieldSchemeProjectsBody,
  fieldSchemeRemoveBody,
  fieldSchemeRequiredBody,
  fieldsToPrune,
  fieldSchemeIdOf,
  fieldsForProject,
  isDirectRun,
  ledgerWithDefaults,
  legacyAssociationBody,
  matchFieldByName,
  planLines,
  projectsWithFields,
  roleIdFrom,
} from '../scripts/seed-demo';

describe('seed-demo helpers', () => {
  it('detects direct execution from argv[1], Windows paths included', () => {
    const p = 'C:\\src\\config-truth\\apps\\first-cut\\scripts\\seed-demo.ts';
    expect(isDirectRun(pathToFileURL(resolve(p)).href, p)).toBe(true);
    expect(isDirectRun(pathToFileURL(resolve('tools/ts-run/run.mjs')).href, p)).toBe(false);
    expect(isDirectRun('file:///x.ts', undefined)).toBe(false);
  });

  it('matches an existing field by exact name ignoring case, not by substring', () => {
    const page = { values: [{ id: 'customfield_10101', name: 'Severity level' }, { id: 'customfield_10102', name: 'severity' }] };
    expect(matchFieldByName(page, 'Severity')).toEqual({ id: 'customfield_10102', name: 'severity' });
    expect(matchFieldByName({ values: [{ id: 'customfield_10101', name: 'Severity level' }] }, 'Severity')).toBeNull();
    expect(matchFieldByName(null, 'Severity')).toBeNull();
  });

  it("reads a project's field scheme id from /config/fieldschemes/projects", () => {
    const json = { values: [{ projectId: 10000, schemeId: 1 }, { projectId: 10001, schemeId: 7 }] };
    expect(fieldSchemeIdOf(json, '10001')).toBe('7');
    expect(fieldSchemeIdOf(json, '10002')).toBeNull();
    expect(fieldSchemeIdOf({}, '10000')).toBeNull();
  });

  it("builds the field scheme PUT body Jira expects", () => {
    expect(fieldSchemeBody(['customfield_10050', 'customfield_10051'], '7')).toEqual({
      customfield_10050: [{ schemeIds: [7] }],
      customfield_10051: [{ schemeIds: [7] }],
    });
    expect(() => fieldSchemeBody(Array.from({ length: 101 }, (_, i) => `customfield_${i}`), '1')).toThrow(RangeError);
  });

  it("builds the legacy /field/association body Jira expects", () => {
    expect(legacyAssociationBody('10001', ['customfield_10050'])).toEqual({
      associationContexts: [{ identifier: 10001, type: 'PROJECT_ID' }],
      fields: [{ identifier: 'customfield_10050', type: 'FIELD_ID' }],
    });
    expect(() => legacyAssociationBody('1', Array.from({ length: 51 }, (_, i) => `customfield_${i}`))).toThrow(RangeError);
  });

  it('finds the first project role that exists from the name -> url map', () => {
    const roles = { Administrators: 'https://example.atlassian.net/rest/api/3/project/10003/role/10002', 'Service Desk Team': 'https://example.atlassian.net/rest/api/3/project/10003/role/10100' };
    expect(roleIdFrom(roles, ['Service Desk Team', 'Administrators'])).toEqual({ name: 'Service Desk Team', id: '10100' });
    expect(roleIdFrom({ Administrators: roles.Administrators }, ['Service Desk Team', 'Administrators'])).toEqual({ name: 'Administrators', id: '10002' });
    expect(roleIdFrom({}, ['Service Desk Team'])).toBeNull();
  });

  it('puts every field into APPS and ITS, the release date into PAPI too, and nothing into PDASH', () => {
    for (const f of FIELDS) expect(FIELD_PROJECTS[f.key]).toEqual(expect.arrayContaining(['APPS', 'ITS']));
    expect(fieldsForProject('PAPI')).toEqual(['release']);
    expect(fieldsForProject('PDASH')).toEqual([]);
    expect(projectsWithFields()).toEqual(['APPS', 'PAPI', 'ITS']);
  });

  it('upgrades a ledger from before assignments, associations and roles existed', () => {
    const old = { siteBaseUrl: 'https://example.atlassian.net', createdAt: 't', fields: { severity: { id: 'customfield_1', contextId: null } }, projects: {}, issues: ['APPS-1'] };
    const l = ledgerWithDefaults(old, 'https://example.atlassian.net');
    expect(l.fields['severity']?.id).toBe('customfield_1');
    expect(l.issues).toEqual(['APPS-1']);
    expect(l.assignments).toEqual({ itss: [], workflowScheme: [], fieldConfigScheme: [] });
    expect(l.associations).toEqual({});
    expect(l.roles).toEqual({});
    expect(l.fieldSchemes).toEqual({});
    expect(l.issuesBySummary).toEqual({});
    expect(ledgerWithDefaults({ assignments: { itss: ['1'] } }, 'b').assignments).toEqual({ itss: ['1'], workflowScheme: [], fieldConfigScheme: [] });
  });

  it('plans the association and role steps and needs no site', () => {
    const lines = planLines('');
    expect(lines[0]).toContain('nothing is called');
    expect(lines.some((x) => x.includes('field-project association') && x.includes('PAPI: Target release date'))).toBe(true);
    expect(lines.some((x) => x.includes('"Service Desk Team"'))).toBe(true);
  });

  it('builds the field-scheme project, requirement and removal bodies from the OpenAPI schemas', () => {
    expect(fieldSchemeProjectsBody('41', ['10036'])).toEqual({ '41': { projectIds: [10036] } });
    expect(fieldSchemeRequiredBody(['customfield_10114'], '41')).toEqual({ customfield_10114: [{ schemeIds: [41], parameters: { isRequired: true } }] });
    expect(fieldSchemeRemoveBody(['customfield_10114', 'customfield_10115'], '1')).toEqual({ customfield_10114: { schemeIds: [1] }, customfield_10115: { schemeIds: [1] } });
  });

  it('finds the failed results a 207 hides, and none in a 204 or an all-success 200', () => {
    expect(failedResults({ results: [{ fieldId: 'a', schemeId: 1, success: true }, { fieldId: 'b', schemeId: 2, success: false, error: 'no' }] })).toEqual(['{"fieldId":"b","schemeId":2,"success":false,"error":"no"}']);
    expect(failedResults(null)).toEqual([]);
    expect(failedResults({ results: [{ projectId: 1, schemeId: 2, success: true }] })).toEqual([]);
  });

  it('prunes from the shared scheme only the seeded fields our projects left on it do not need', () => {
    const ids = Object.fromEntries(FIELDS.map((f, i) => [f.key, `customfield_${10114 + i}`]));
    // PAPI and PDASH stay on the default scheme: only the release date (PAPI) is kept.
    expect(fieldsToPrune(ids, ['PAPI', 'PDASH'])).toEqual(['customfield_10114', 'customfield_10115', 'customfield_10116', 'customfield_10117', 'customfield_10119']);
    expect(fieldsToPrune(ids, ['APPS'])).toEqual([]);
    expect(fieldsToPrune(ids, [])).toHaveLength(FIELDS.length);
    expect(fieldsToPrune({ severity: 'customfield_1' }, ['PDASH'])).toEqual(['customfield_1']);
    expect(FIELD_SCHEME.projects).toEqual(['APPS']);
    expect(FIELD_SCHEME.required).toEqual(['severity']);
  });

  it('maps a bulk create answer back to the sent issues, failures included', () => {
    const json = { issues: [{ key: 'APPS-1' }, { key: 'APPS-2' }], errors: [{ failedElementNumber: 1, status: 400, elementErrors: { errorMessages: [], errors: { customfield_10114: 'cannot be set' } } }] };
    expect(bulkOutcome(3, json)).toEqual({ keys: ['APPS-1', null, 'APPS-2'], errors: [{ index: 1, message: 'customfield_10114: cannot be set' }] });
    expect(bulkOutcome(1, { issues: [{ key: 'X-1' }], errors: [] }).keys).toEqual(['X-1']);
    expect(() => bulkOutcome(2, { issues: [{ key: 'X-1' }] })).toThrow();
  });

  it('plans both step 5 paths and says how it picks one', () => {
    const lines = planLines('').join('\n');
    expect(lines).toContain('field-schemes site');
    expect(lines).toContain('Quillbrook Apps field scheme');
    expect(lines).toContain('legacy site');
  });

  it('builds the automation rule with the export shapes: field-changed trigger, JQL condition, comment action, one project in scope', () => {
    const body = automationRuleBody('cloud-1', '10036', 'customfield_10114', 'acc-1') as { rule: Record<string, any> };
    const r = body.rule;
    const ari = 'ari:cloud:jira:cloud-1:project/10036';
    expect(r['name']).toBe('Escalate S1 incidents');
    expect(r['ruleScopeARIs']).toEqual([ari]);
    expect(r['actor']).toEqual({ type: 'ACCOUNT_ID', actor: 'acc-1' });
    expect(r['trigger'].type).toBe('jira.issue.field.changed');
    expect(r['trigger'].value).toEqual({ eventFilters: [ari], changeType: 'ANY_CHANGE', fields: [{ value: 'customfield_10114', type: 'field' }], actions: [] });
    expect(r['components'].map((c: any) => [c.component, c.type])).toEqual([['CONDITION', 'jira.jql.condition'], ['ACTION', 'jira.issue.comment']]);
    expect(r['components'][0].value).toBe(AUTOMATION_RULE.conditionJql);
    expect(r['components'][1].value.comment).toBe('Severity is now {{issue.Severity}}');
  });
});
