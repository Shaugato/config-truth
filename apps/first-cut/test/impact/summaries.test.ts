import { describe, expect, it } from 'vitest';
import { fieldSummaries } from '../../src/impact/engine';
import { linkFor } from '../../src/impact/links';
import { F, quillbrookSnapshot } from '../fixtures/snapshot';

describe('fieldSummaries', () => {
  const summaries = fieldSummaries(quillbrookSnapshot());

  it('sorts by dependents descending, then by name', () => {
    expect(summaries.map((s) => `${s.field.name}:${s.dependents}`)).toEqual([
      'Severity:15', 'Rank:5', 'Customer impact:4', 'Affected service:3', 'Due by:3', 'Story points estimate:3',
    ]);
  });

  it('counts distinct dependents per kind', () => {
    expect(summaries[0]?.counts).toEqual({ screens: 3, fieldConfigs: 1, workflowRules: 3, filters: 3, boards: 2, requestTypes: 1, automationRules: 2 });
    expect(summaries[1]?.counts).toEqual({ screens: 0, fieldConfigs: 0, workflowRules: 0, filters: 3, boards: 2, requestTypes: 0, automationRules: 0 });
    const customerImpact = summaries.find((s) => s.field.id === F.customerImpact);
    expect(customerImpact?.counts).toEqual({ screens: 2, fieldConfigs: 0, workflowRules: 1, filters: 0, boards: 0, requestTypes: 1, automationRules: 0 });
    const dueBy = summaries.find((s) => s.field.id === F.dueBy);
    expect(dueBy?.counts).toEqual({ screens: 1, fieldConfigs: 1, workflowRules: 0, filters: 0, boards: 0, requestTypes: 1, automationRules: 0 });
  });

  it('projectReach is -1 for a global context, else the distinct projects of the contexts', () => {
    const reach = Object.fromEntries(summaries.map((s) => [s.field.name, s.projectReach]));
    expect(reach).toEqual({ Severity: -1, Rank: -1, 'Story points estimate': -1, 'Customer impact': 2, 'Due by': 1, 'Affected service': 1 });
  });

  it('is empty for an empty snapshot and ignores an absent automation import', () => {
    const s = quillbrookSnapshot();
    s.automation = null;
    expect(fieldSummaries(s)[0]?.counts.automationRules).toBe(0);
    s.fields = [];
    expect(fieldSummaries(s)).toEqual([]);
  });
});

describe('linkFor', () => {
  it('builds every site-relative path', () => {
    expect(linkFor({ kind: 'field', fieldId: 'customfield_10050' })).toBe('/secure/admin/ConfigureCustomField!default.jspa?customFieldId=10050');
    expect(linkFor({ kind: 'context', fieldId: 'customfield_10050' })).toBe('/secure/admin/ConfigureCustomField!default.jspa?customFieldId=10050');
    expect(linkFor({ kind: 'field', fieldId: 'not-a-field' })).toBeNull();
    expect(linkFor({ kind: 'screen', screenId: '10100' })).toBe('/secure/admin/ConfigureFieldScreen.jspa?id=10100');
    expect(linkFor({ kind: 'fieldConfig', configId: '10401' })).toBe('/secure/admin/ConfigureFieldLayout!default.jspa?id=10401');
    expect(linkFor({ kind: 'workflow', workflowName: 'ITS incident workflow' })).toBe('/secure/admin/workflows/ViewWorkflowSteps.jspa?workflowMode=live&workflowName=ITS%20incident%20workflow');
    expect(linkFor({ kind: 'workflow', workflowName: 'ITS incident workflow', transitionId: '31' })).toBe('/secure/admin/workflows/ViewWorkflowTransition.jspa?workflowMode=live&workflowName=ITS%20incident%20workflow&workflowTransition=31');
    expect(linkFor({ kind: 'filter', filterId: '10600' })).toBe('/issues/?filter=10600');
    expect(linkFor({ kind: 'board', boardId: '10700' })).toBe('/secure/RapidBoard.jspa?rapidView=10700');
    expect(linkFor({ kind: 'requestType', projectKey: 'ITS', requestTypeId: '10900' })).toBe('/jira/servicedesk/projects/ITS/settings/request-types/request-type/10900');
    expect(linkFor({ kind: 'automationRule', ruleId: '101', projectKeys: ['ITS'], projectTypeKey: 'service_desk' })).toBe('/jira/servicedesk/projects/ITS/settings/automate#/rule/101');
    expect(linkFor({ kind: 'automationRule', ruleId: '101', projectKeys: ['PDASH'], projectTypeKey: 'business' })).toBe('/jira/core/projects/PDASH/settings/automate#/rule/101');
    expect(linkFor({ kind: 'automationRule', ruleId: '101', projectKeys: ['APPS'], projectTypeKey: 'software' })).toBe('/jira/software/projects/APPS/settings/automate#/rule/101');
    expect(linkFor({ kind: 'automationRule', ruleId: '101', projectKeys: ['APPS'] })).toBe('/jira/software/projects/APPS/settings/automate#/rule/101');
    expect(linkFor({ kind: 'automationRule', ruleId: '103', projectKeys: [] })).toBe('/jira/settings/automation#/rule/103');
    expect(linkFor({ kind: 'automationRule', ruleId: '104', projectKeys: ['ITS', 'APPS'], projectTypeKey: 'service_desk' })).toBe('/jira/settings/automation#/rule/104');
    expect(linkFor({ kind: 'project', projectKey: 'ITS' })).toBe('/browse/ITS');
  });
});
