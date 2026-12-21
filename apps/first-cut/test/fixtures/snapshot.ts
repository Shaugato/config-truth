// A hand-built snapshot of Quillbrook, a fictional ~200-person company: an IT service desk (ITS), two software
// projects (APPS, PAPI) and a business project (PDASH). The custom field "Severity" is wired into everything the
// engine knows how to read, so one fixture exercises every verdict.
import { emptySnapshot, type Snapshot } from '../../src/model/types';

export const P = { ITS: '10000', APPS: '10001', PAPI: '10002', PDASH: '10003' } as const;

export const F = {
  severity: 'customfield_10050',
  customerImpact: 'customfield_10051',
  storyPoints: 'customfield_10016',
  dueBy: 'customfield_10052',
  affectedService: 'customfield_10053',
  rank: 'customfield_10019',
} as const;

export const SCREEN = { itsCreate: '10100', itsViewEdit: '10101', appsBug: '10102', papiDefault: '10103' } as const;
export const CONFIG = { defaultConfig: '10400', itsIncident: '10401' } as const;
export const FILTER = { openSev1: '10600', triageBoard: '10601', highSeverityBugs: '10602', papiBacklog: '10603' } as const;
export const BOARD = { incidentTriage: '10700', appsBugs: '10701' } as const;
export const REQUEST_TYPE = { reportIncident: '10900', requestAccess: '10901', securityConcern: '10902' } as const;

function field(id: string, name: string, typeKey: string, schemaType: string, extra: Partial<Snapshot['fields'][number]> = {}): Snapshot['fields'][number] {
  const numeric = id.replace('customfield_', '');
  return {
    id, name, typeKey: `com.atlassian.jira.plugin.system.customfieldtypes:${typeKey}`, schemaType, schemaItems: null,
    searcherKey: `com.atlassian.jira.plugin.system.customfieldtypes:${typeKey}searcher`, isLocked: false,
    lastUsedType: 'TRACKED', lastUsedAt: '2026-12-17T08:12:00.000Z', screensCount: null, contextsCount: null, description: null,
    clauseNames: [`cf[${numeric}]`, name], ...extra,
  };
}

export function quillbrookSnapshot(): Snapshot {
  const s = emptySnapshot('run-2026-12-18', '2026-12-18T09:00:00.000Z');
  for (const meta of Object.values(s.stages)) {
    meta.status = 'done';
    meta.startedAt = '2026-12-18T08:40:00.000Z';
    meta.finishedAt = '2026-12-18T08:59:00.000Z';
  }
  s.projects = [
    { id: P.ITS, key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', simplified: false },
    { id: P.APPS, key: 'APPS', name: 'Internal Apps', typeKey: 'software', simplified: false },
    { id: P.PAPI, key: 'PAPI', name: 'Partner API', typeKey: 'software', simplified: false },
    { id: P.PDASH, key: 'PDASH', name: 'People Dashboard', typeKey: 'business', simplified: true },
  ];
  s.fields = [
    field(F.severity, 'Severity', 'select', 'option'),
    field(F.customerImpact, 'Customer impact', 'select', 'option'),
    field(F.storyPoints, 'Story points estimate', 'float', 'number', { isLocked: true }),
    field(F.dueBy, 'Due by', 'datetime', 'datetime'),
    field(F.affectedService, 'Affected service', 'textfield', 'string'),
    field(F.rank, 'Rank', 'gh-lexo-rank', 'any', { isLocked: true, typeKey: 'com.pyxis.greenhopper.jira:gh-lexo-rank' }),
  ];
  s.systemFields = [
    { id: 'status', name: 'Status', clauseNames: ['status'] },
    { id: 'priority', name: 'Priority', clauseNames: ['priority'] },
    { id: 'summary', name: 'Summary', clauseNames: ['summary'] },
  ];
  s.contexts = [
    { fieldId: F.severity, id: '10950', name: 'Default Configuration Scheme for Severity', isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] },
    { fieldId: F.severity, id: '10951', name: 'Severity for ITS incidents', isGlobalContext: false, isAnyIssueType: false, projectIds: [P.ITS], issueTypeIds: ['10010'] },
    { fieldId: F.customerImpact, id: '10952', name: 'Customer impact for ITS and APPS', isGlobalContext: false, isAnyIssueType: true, projectIds: [P.ITS, P.APPS], issueTypeIds: [] },
    { fieldId: F.storyPoints, id: '10953', name: 'Default Configuration Scheme for Story points estimate', isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] },
    { fieldId: F.dueBy, id: '10954', name: 'Due by for ITS', isGlobalContext: false, isAnyIssueType: true, projectIds: [P.ITS], issueTypeIds: [] },
    { fieldId: F.affectedService, id: '10955', name: 'Affected service for ITS', isGlobalContext: false, isAnyIssueType: true, projectIds: [P.ITS], issueTypeIds: [] },
    { fieldId: F.rank, id: '10956', name: 'Default Configuration Scheme for Rank', isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] },
  ];
  s.screens = [
    { id: SCREEN.itsCreate, name: 'ITS incident create', description: 'Fields asked when an incident is raised' },
    { id: SCREEN.itsViewEdit, name: 'ITS incident view and edit', description: null },
    { id: SCREEN.appsBug, name: 'APPS bug', description: null },
    { id: SCREEN.papiDefault, name: 'PAPI default', description: null },
  ];
  s.screenFieldUses = [
    { fieldId: F.severity, screenId: SCREEN.itsCreate },
    { fieldId: F.severity, screenId: SCREEN.itsViewEdit },
    { fieldId: F.severity, screenId: SCREEN.appsBug },
    { fieldId: F.customerImpact, screenId: SCREEN.itsCreate },
    { fieldId: F.customerImpact, screenId: SCREEN.itsViewEdit },
    { fieldId: F.storyPoints, screenId: SCREEN.appsBug },
    { fieldId: F.storyPoints, screenId: SCREEN.papiDefault },
    { fieldId: F.affectedService, screenId: SCREEN.itsCreate },
    { fieldId: F.affectedService, screenId: SCREEN.itsViewEdit },
    { fieldId: F.dueBy, screenId: SCREEN.itsCreate },
  ];
  s.screenSchemes = [
    { id: '10200', name: 'ITS incidents', screens: { default: SCREEN.itsViewEdit, create: SCREEN.itsCreate, edit: null, view: null }, issueTypeScreenSchemeIds: ['10300'] },
    { id: '10201', name: 'APPS bugs', screens: { default: SCREEN.appsBug, create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10301'] },
    { id: '10202', name: 'PAPI default', screens: { default: SCREEN.papiDefault, create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10302'] },
  ];
  s.issueTypeScreenSchemes = [
    { id: '10300', name: 'ITS', projectIds: [P.ITS] },
    { id: '10301', name: 'APPS', projectIds: [P.APPS] },
    { id: '10302', name: 'PAPI', projectIds: [P.PAPI] },
  ];
  s.fieldConfigs = [
    { id: CONFIG.defaultConfig, name: 'Default Field Configuration', isDefault: true },
    { id: CONFIG.itsIncident, name: 'ITS incident fields', isDefault: false },
  ];
  s.fieldConfigItems = [
    { configId: CONFIG.itsIncident, fieldId: F.severity, isHidden: false, isRequired: true, renderer: null },
    { configId: CONFIG.itsIncident, fieldId: F.dueBy, isHidden: true, isRequired: false, renderer: null },
  ];
  s.fieldConfigSchemes = [
    { id: '10500', name: 'ITS field configuration scheme', projectIds: [P.ITS], configIds: [CONFIG.itsIncident] },
    { id: '10501', name: 'APPS field configuration scheme', projectIds: [P.APPS], configIds: [CONFIG.defaultConfig] },
  ];
  // a field-configuration site: the fieldSchemes stage was skipped on Jira's 404 (the feature is off) and wrote nothing,
  // so fieldModelOf() answers 'fieldConfigurations'
  s.stages.fieldSchemes.status = 'skipped';
  s.stages.fieldSchemes.warnings = ['fieldSchemes: 404 on first call /rest/api/3/config/fieldschemes; this site still uses field configurations (read by fieldConfigs)'];
  s.fieldSchemes = [];
  s.fieldSchemeItems = [];
  s.workTypes = [];
  s.projectWorkTypes = [];
  s.workflows = [
    { id: 'its-incident', name: 'ITS incident workflow', isDefault: false, schemeIds: ['11000'], projectIds: [P.ITS], transitionCount: 6 },
    { id: 'apps-bug', name: 'APPS bug workflow', isDefault: false, schemeIds: ['11001'], projectIds: [P.APPS], transitionCount: 5 },
    { id: 'papi-release', name: 'PAPI release workflow', isDefault: false, schemeIds: ['11002'], projectIds: [P.PAPI], transitionCount: 4 },
  ];
  s.workflowSchemes = [
    { id: '11000', name: 'ITS workflow scheme' },
    { id: '11001', name: 'APPS workflow scheme' },
    { id: '11002', name: 'PAPI workflow scheme' },
  ];
  s.workflowRuleRefs = [
    // Resolve shows the view/edit screen and requires Severity even where its context does not apply (ignoreContext off)
    { workflowId: 'its-incident', workflowName: 'ITS incident workflow', transitionId: '31', transitionName: 'Resolve', toStatusName: 'Resolved', ruleKind: 'validator', ruleType: 'FieldRequiredValidator', ruleSubType: null, fieldId: F.severity, path: 'configuration.fieldIds[0]', hasScreen: true, transitionScreenId: SCREEN.itsViewEdit, ignoreContext: false },
    // Escalate shows no screen; the crawl could not read its ignoreContext flag
    { workflowId: 'its-incident', workflowName: 'ITS incident workflow', transitionId: '41', transitionName: 'Escalate', toStatusName: 'Escalated', ruleKind: 'validator', ruleType: 'FieldRequiredValidator', ruleSubType: null, fieldId: F.severity, path: 'configuration.fieldIds[0]', hasScreen: false, transitionScreenId: null, ignoreContext: null },
    { workflowId: 'apps-bug', workflowName: 'APPS bug workflow', transitionId: '21', transitionName: 'Triage', toStatusName: 'In Triage', ruleKind: 'postFunction', ruleType: 'UpdateIssueCustomFieldPostFunction', ruleSubType: null, fieldId: F.severity, path: 'configuration.fieldId', hasScreen: false, transitionScreenId: null, ignoreContext: null },
    { workflowId: 'papi-release', workflowName: 'PAPI release workflow', transitionId: '11', transitionName: 'Release', toStatusName: 'Released', ruleKind: 'condition', ruleType: 'ValueFieldCondition', ruleSubType: null, fieldId: F.customerImpact, path: 'configuration.fieldId', hasScreen: null, transitionScreenId: null, ignoreContext: null },
  ];
  s.filters = [
    { id: FILTER.openSev1, name: 'Open Sev-1 incidents', jql: 'project = ITS AND Severity = "Sev-1" AND resolution = EMPTY', sharing: 'project', sharedProjectIds: [P.ITS], favouritedCount: 4, subscriptionCount: 1 },
    { id: FILTER.triageBoard, name: 'Severity triage board', jql: 'project in (ITS, APPS) AND cf[10050] is not EMPTY ORDER BY Rank ASC', sharing: 'loggedin', sharedProjectIds: [], favouritedCount: 2, subscriptionCount: 0 },
    { id: FILTER.highSeverityBugs, name: 'High severity bugs', jql: 'project = APPS AND Severity in ("Sev-1", "Sev-2") ORDER BY Rank ASC', sharing: 'project', sharedProjectIds: [P.APPS], favouritedCount: 7, subscriptionCount: 2 },
    { id: FILTER.papiBacklog, name: 'PAPI backlog', jql: 'project = PAPI AND statusCategory != Done ORDER BY Rank ASC', sharing: 'project', sharedProjectIds: [P.PAPI], favouritedCount: 3, subscriptionCount: 0 },
  ];
  s.jqlFieldRefs = [
    { sourceKind: 'filter', sourceId: FILTER.openSev1, subId: null, fieldId: F.severity, form: 'NAME', asWritten: 'Severity', place: 'where' },
    { sourceKind: 'filter', sourceId: FILTER.triageBoard, subId: null, fieldId: F.severity, form: 'ID', asWritten: 'cf[10050]', place: 'where' },
    { sourceKind: 'filter', sourceId: FILTER.triageBoard, subId: null, fieldId: F.rank, form: 'NAME', asWritten: 'Rank', place: 'orderBy' },
    { sourceKind: 'filter', sourceId: FILTER.highSeverityBugs, subId: null, fieldId: F.severity, form: 'NAME', asWritten: 'Severity', place: 'where' },
    { sourceKind: 'filter', sourceId: FILTER.highSeverityBugs, subId: null, fieldId: F.rank, form: 'NAME', asWritten: 'Rank', place: 'orderBy' },
    { sourceKind: 'filter', sourceId: FILTER.papiBacklog, subId: null, fieldId: F.rank, form: 'NAME', asWritten: 'Rank', place: 'orderBy' },
    { sourceKind: 'board_quick_filter', sourceId: BOARD.incidentTriage, subId: '10800', fieldId: F.severity, form: 'NAME', asWritten: 'Severity', place: 'where' },
  ];
  s.boards = [
    {
      id: BOARD.incidentTriage, name: 'Incident triage', type: 'scrum', filterId: FILTER.triageBoard, projectKey: 'ITS', projectId: P.ITS, projectIds: [P.ITS, P.APPS],
      estimationFieldId: F.storyPoints, rankFieldId: F.rank,
      quickFilters: [{ id: '10800', name: 'Sev-1 only', jql: 'Severity = "Sev-1"' }, { id: '10801', name: 'Mine', jql: 'assignee = currentUser()' }],
      subFilterJql: null,
    },
    {
      id: BOARD.appsBugs, name: 'APPS bugs', type: 'kanban', filterId: FILTER.highSeverityBugs, projectKey: 'APPS', projectId: P.APPS, projectIds: [P.APPS],
      estimationFieldId: null, rankFieldId: F.rank, quickFilters: [], subFilterJql: 'fixVersion in unreleasedVersions() OR fixVersion is EMPTY',
    },
  ];
  s.requestTypes = [
    { serviceDeskId: '1', projectId: P.ITS, projectKey: 'ITS', id: REQUEST_TYPE.reportIncident, name: 'Report an incident', issueTypeId: '10010', groupIds: ['1'], portalFieldIds: [F.severity, F.affectedService], requiredFieldIds: [F.severity], hiddenFieldIds: [] },
    { serviceDeskId: '1', projectId: P.ITS, projectKey: 'ITS', id: REQUEST_TYPE.requestAccess, name: 'Request access to a system', issueTypeId: '10011', groupIds: ['1'], portalFieldIds: [F.dueBy], requiredFieldIds: [], hiddenFieldIds: [] },
    { serviceDeskId: '1', projectId: P.ITS, projectKey: 'ITS', id: REQUEST_TYPE.securityConcern, name: 'Report a security concern', issueTypeId: '10012', groupIds: ['1'], portalFieldIds: [], requiredFieldIds: [], hiddenFieldIds: [F.customerImpact] },
  ];
  s.automation = {
    importedAt: '2026-12-18T09:30:00.000Z',
    ruleCount: 3,
    ruleIds: ['101', '102', '103'],
    refs: [
      { ruleId: '101', ruleName: 'Escalate Sev-1 incidents', state: 'ENABLED', componentKind: 'trigger', componentType: 'jira.issue.field.changed', fieldId: F.severity, form: 'ID', asWritten: 'customfield_10050', path: 'trigger.value.fields[0]', projectIds: [P.ITS] },
      { ruleId: '101', ruleName: 'Escalate Sev-1 incidents', state: 'ENABLED', componentKind: 'condition', componentType: 'jira.jql.condition', fieldId: F.severity, form: 'NAME', asWritten: 'Severity', path: 'components[0].rawValue', projectIds: [P.ITS] },
      { ruleId: '101', ruleName: 'Escalate Sev-1 incidents', state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.comment', fieldId: F.severity, form: 'NAME', asWritten: '{{issue.Severity}}', path: 'components[2].value.comment', projectIds: [P.ITS] },
      { ruleId: '103', ruleName: 'Mirror severity to customer impact', state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.edit', fieldId: F.severity, form: 'ID', asWritten: 'customfield_10050', path: 'components[0].value.operations[0].field.value', projectIds: [] },
    ],
  };
  return s;
}
