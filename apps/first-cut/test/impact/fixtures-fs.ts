// The seeded Quillbrook state on the test site (https://example.atlassian.net), a FIELD-SCHEMES site, as a snapshot the
// impact engine reads. Built from the seed report and ledger (scripts/out/demo-ledger.json), the live crawl
// (scripts/out/live/snapshot.json) and read-only GETs of 20 Dec 2026: /rest/api/3/issuetype,
// /issuetypescheme/project + /mapping, /config/fieldschemes, /config/fieldschemes/{1,35,36}/fields, /fieldschemes/projects.
// Ids are the site's own. The legacy fieldConfigs stage is skipped there ("not used on this site").
import { emptySnapshot, type FieldRec, type Snapshot } from '../../src/model/types';

export const QP = { APPS: '10036', PAPI: '10037', PDASH: '10038', ITS: '10039' } as const;

export const QF = {
  severity: 'customfield_10114',
  customerImpact: 'customfield_10115',
  affectedService: 'customfield_10116',
  effortPoints: 'customfield_10117',
  targetRelease: 'customfield_10118',
  rootCause: 'customfield_10119',
  storyPoints: 'customfield_10067',
} as const;

export const QS = { defaultScheme: '1', ctsit: '2', ctslab: '3', its: '35', apps: '36' } as const;

export const WT = { epic: '10000', task: '10012', subtask: '10013', story: '10014', bug: '10015', submitRequest: '10049', askQuestion: '10050', emailed: '10051' } as const;

export const QSCREEN = { incident: '10062', papiDefault: '10050', papiBug: '10051', papiEpic: '10052', pdashDefault: '10053' } as const;

export const QFILTER = { openS1: '10052', byImpact: '10053', appsBacklog: '10054', decoy: '10055', nextRelease: '10056', appsBoard: '10049', papiBoard: '10050' } as const;

export const QBOARD = { apps: '39', papi: '40', incident: '42', platform: '43' } as const;

export const QRT = { submit: '36', ask: '37', emailed: '38', report: '39' } as const;

export const WORKFLOW = 'c99cf0d4-1660-47ef-8f48-4573ce890500';
export const RULE = '01900000-0000-7000-8000-00000000a001';

export const FIELD_CONFIGS_NOT_USED =
  "fieldConfigs: not used on this site; it runs Jira's field schemes (read by fieldSchemes). The legacy field-configuration reads answer with stale data there (no project has a field configuration scheme)";

function field(id: string, name: string, type: string, schemaType: string, searcher: string, description: string, alias: string): FieldRec {
  const n = id.replace('customfield_', '');
  return {
    id, name, typeKey: `com.atlassian.jira.plugin.system.customfieldtypes:${type}`, schemaType, schemaItems: null,
    searcherKey: `com.atlassian.jira.plugin.system.customfieldtypes:${searcher}`, isLocked: false, lastUsedType: 'NO_INFORMATION', lastUsedAt: null,
    screensCount: null, contextsCount: 1, description, clauseNames: [`cf[${n}]`, name, `${name}[${alias}]`],
  };
}

const SIX = [QF.severity, QF.customerImpact, QF.affectedService, QF.effortPoints, QF.targetRelease, QF.rootCause];

export function quillbrookFieldSchemesSnapshot(): Snapshot {
  const s = emptySnapshot('run-2026-12-20-fixture', '2026-12-20T03:38:56.791Z');
  for (const meta of Object.values(s.stages)) {
    meta.status = 'done';
    meta.startedAt = '2026-12-20T03:38:37.532Z';
    meta.finishedAt = '2026-12-20T03:38:56.791Z';
  }
  s.stages.fieldConfigs.status = 'skipped';
  s.stages.fieldConfigs.warnings = [FIELD_CONFIGS_NOT_USED];

  s.projects = [
    { id: QP.APPS, key: 'APPS', name: 'Quillbrook Apps', typeKey: 'software', simplified: false },
    { id: QP.ITS, key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', simplified: false },
    { id: QP.PAPI, key: 'PAPI', name: 'Platform API', typeKey: 'software', simplified: false },
    { id: QP.PDASH, key: 'PDASH', name: 'Partner Dashboards', typeKey: 'business', simplified: false },
  ];
  s.fields = [
    field(QF.severity, 'Severity', 'select', 'option', 'multiselectsearcher', 'How badly the incident hurts the business: S1 is an outage, S4 a cosmetic defect.', 'Dropdown'),
    field(QF.customerImpact, 'Customer impact', 'select', 'option', 'multiselectsearcher', 'How many customers notice.', 'Dropdown'),
    field(QF.affectedService, 'Affected service', 'textfield', 'string', 'textsearcher', 'The service or system the incident touches.', 'Short text'),
    field(QF.effortPoints, 'Effort points', 'float', 'number', 'exactnumber', 'Relative effort agreed in planning.', 'Number'),
    field(QF.targetRelease, 'Target release date', 'datepicker', 'date', 'daterange', 'The release the fix is planned for.', 'Date'),
    field(QF.rootCause, 'Root cause', 'textfield', 'string', 'textsearcher', 'Filled in at the post-incident review.', 'Short text'),
    field(QF.storyPoints, 'Story Points', 'float', 'number', 'exactnumber', 'Measurement of complexity and/or size of a requirement.', 'Number'),
  ];
  s.systemFields = [
    { id: 'project', name: 'Project', clauseNames: ['project', 'spaceJira'] },
    { id: 'summary', name: 'Summary', clauseNames: ['summary'] },
    { id: 'created', name: 'Created', clauseNames: ['created', 'createdDate'] },
    { id: 'statusCategory', name: 'Status Category', clauseNames: ['statusCategory'] },
  ];
  // every field has a global context on a field-schemes site; it sets options and defaults, not availability
  s.contexts = [
    { fieldId: QF.severity, id: '10237', name: 'Default field context for Severity', isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] },
    { fieldId: QF.customerImpact, id: '10238', name: 'Default field context for Customer impact', isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] },
    { fieldId: QF.affectedService, id: '10239', name: 'Default field context for Affected service', isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] },
    { fieldId: QF.effortPoints, id: '10240', name: 'Default field context for Effort points', isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] },
    { fieldId: QF.targetRelease, id: '10241', name: 'Default field context for Target release date', isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] },
    { fieldId: QF.rootCause, id: '10242', name: 'Default field context for Root cause', isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] },
    { fieldId: QF.storyPoints, id: '10174', name: 'Default Configuration Scheme for Story Points', isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] },
  ];
  s.screens = [
    { id: QSCREEN.incident, name: 'Quillbrook incident screen', description: 'Create, edit and view screen for incidents and bugs in Apps and the IT desk.' },
    { id: QSCREEN.papiDefault, name: 'PAPI: Scrum Default Issue Screen', description: '' },
    { id: QSCREEN.papiBug, name: 'PAPI: Scrum Bug Screen', description: '' },
    { id: QSCREEN.papiEpic, name: 'PAPI: Scrum Epic Screen', description: '' },
    { id: QSCREEN.pdashDefault, name: 'PDASH: Project Management Default Issue Screen', description: '' },
  ];
  s.screenFieldUses = [
    { fieldId: QF.severity, screenId: QSCREEN.incident },
    { fieldId: QF.customerImpact, screenId: QSCREEN.incident },
    { fieldId: QF.affectedService, screenId: QSCREEN.incident },
  ];
  s.screenSchemes = [
    { id: '10049', name: 'PAPI: Scrum Default Screen Scheme', screens: { default: QSCREEN.papiDefault, create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10041'] },
    { id: '10050', name: 'PAPI: Scrum Bug Screen Scheme', screens: { default: QSCREEN.papiBug, create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10041'] },
    { id: '10051', name: 'PAPI: Scrum Epic Screen Scheme', screens: { default: QSCREEN.papiEpic, create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10041'] },
    { id: '10052', name: 'PDASH: Project Management Default Screen Scheme', screens: { default: QSCREEN.pdashDefault, create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10042'] },
    { id: '10056', name: 'Quillbrook incident screen scheme', screens: { default: QSCREEN.incident, create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10044'] },
  ];
  s.issueTypeScreenSchemes = [
    { id: '10041', name: 'PAPI: Scrum Issue Type Screen Scheme', projectIds: [QP.PAPI] },
    { id: '10042', name: 'PDASH: Project Management Issue Type Screen Scheme', projectIds: [QP.PDASH] },
    { id: '10044', name: 'Quillbrook incident issue type screen scheme', projectIds: [QP.APPS, QP.ITS] },
  ];

  s.fieldSchemes = [
    { id: QS.defaultScheme, name: 'Default Field Scheme', description: null, isDefault: true, projectIds: [QP.PAPI, QP.PDASH], fieldIds: [QF.targetRelease, QF.storyPoints], reportedFieldsCount: 83 },
    { id: QS.ctsit, name: 'Jira Service Management Field Configuration Scheme for Space CTSIT', description: 'This Jira Service Management Field Configuration Scheme was generated for Space CTSIT', isDefault: false, projectIds: [], fieldIds: [], reportedFieldsCount: 51 },
    { id: QS.ctslab, name: 'Jira Service Management Field Configuration Scheme for Space CTSLAB', description: null, isDefault: false, projectIds: [], fieldIds: [], reportedFieldsCount: 50 },
    { id: QS.its, name: 'Jira Service Management Field Configuration Scheme for Space ITS', description: null, isDefault: false, projectIds: [QP.ITS], fieldIds: [...SIX], reportedFieldsCount: 43 },
    { id: QS.apps, name: 'Quillbrook Apps field scheme', description: 'Apps project fields; Severity is required here', isDefault: false, projectIds: [QP.APPS], fieldIds: [...SIX, QF.storyPoints], reportedFieldsCount: 88 },
  ];
  s.fieldSchemeItems = [
    { schemeId: QS.apps, fieldId: QF.severity, isRequired: true, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true },
    { schemeId: QS.defaultScheme, fieldId: QF.storyPoints, isRequired: null, workTypeIds: [WT.epic, WT.story], workTypeRequired: [{ workTypeId: WT.epic, isRequired: false }, { workTypeId: WT.story, isRequired: false }], canRemove: true, canChangeRequired: true },
    { schemeId: QS.apps, fieldId: QF.storyPoints, isRequired: null, workTypeIds: [WT.story, WT.epic], workTypeRequired: [{ workTypeId: WT.story, isRequired: false }, { workTypeId: WT.epic, isRequired: false }], canRemove: true, canChangeRequired: true },
  ];
  s.workTypes = [
    { id: WT.epic, name: 'Epic', subtask: false },
    { id: WT.task, name: 'Task', subtask: false },
    { id: WT.subtask, name: 'Sub-task', subtask: true },
    { id: WT.story, name: 'Story', subtask: false },
    { id: WT.bug, name: 'Bug', subtask: false },
    { id: WT.submitRequest, name: 'Submit a request or incident', subtask: false },
    { id: WT.askQuestion, name: 'Ask a question', subtask: false },
    { id: WT.emailed, name: 'Emailed request', subtask: false },
  ];
  s.projectWorkTypes = [
    { projectId: QP.APPS, workTypeIds: [WT.task, WT.subtask, WT.story, WT.bug, WT.epic] },
    { projectId: QP.PAPI, workTypeIds: [WT.task, WT.subtask, WT.story, WT.bug, WT.epic] },
    { projectId: QP.PDASH, workTypeIds: [WT.task, WT.subtask] },
    { projectId: QP.ITS, workTypeIds: [WT.submitRequest, WT.askQuestion, WT.emailed, WT.task, WT.subtask] },
  ];

  s.workflows = [
    { id: WORKFLOW, name: 'Quillbrook incident workflow', isDefault: false, schemeIds: ['10041'], projectIds: [QP.APPS, QP.ITS], transitionCount: 4 },
    { id: 'd62bc821-9d00-44d2-bb2c-1fece882eb35', name: 'Software Simplified Workflow for Project PAPI', isDefault: false, schemeIds: ['10038'], projectIds: [QP.PAPI], transitionCount: 4 },
    { id: '78ff8ca8-0670-40f2-b037-85cc3909b77a', name: 'PDASH: Project Management Workflow', isDefault: false, schemeIds: ['10039'], projectIds: [QP.PDASH], transitionCount: 7 },
  ];
  s.workflowSchemes = [
    { id: '10041', name: 'Quillbrook incident workflow scheme' },
    { id: '10038', name: 'PAPI: Software Simplified Workflow Scheme' },
    { id: '10039', name: 'PDASH: Project Management Workflow Scheme' },
  ];
  s.workflowRuleRefs = [
    { workflowId: WORKFLOW, workflowName: 'Quillbrook incident workflow', transitionId: '21', transitionName: 'Start work', toStatusName: 'In Progress', ruleKind: 'validator', ruleType: 'system:validate-field-value', ruleSubType: 'fieldRequired', fieldId: QF.severity, path: 'parameters.fieldsRequired', hasScreen: true, transitionScreenId: QSCREEN.incident, ignoreContext: true },
    { workflowId: WORKFLOW, workflowName: 'Quillbrook incident workflow', transitionId: '31', transitionName: 'Resolve', toStatusName: 'Done', ruleKind: 'validator', ruleType: 'system:validate-field-value', ruleSubType: 'fieldRequired', fieldId: QF.customerImpact, path: 'parameters.fieldsRequired', hasScreen: false, transitionScreenId: null, ignoreContext: true },
    { workflowId: WORKFLOW, workflowName: 'Quillbrook incident workflow', transitionId: '41', transitionName: 'Reopen', toStatusName: 'To Do', ruleKind: 'postFunction', ruleType: 'system:update-field', ruleSubType: 'clearsField', fieldId: QF.severity, path: 'parameters.field', hasScreen: false, transitionScreenId: null, ignoreContext: null },
  ];

  s.filters = [
    { id: QFILTER.openS1, name: 'Open S1 incidents', jql: 'project in (APPS, ITS) AND Severity = "S1 Critical" AND statusCategory != Done ORDER BY created DESC', sharing: 'project', sharedProjectIds: [QP.ITS, QP.APPS], favouritedCount: 1, subscriptionCount: 0 },
    { id: QFILTER.byImpact, name: 'Severity by customer impact', jql: 'cf[10114] is not EMPTY AND "Customer impact" in ("Most customers", "All customers") ORDER BY Severity ASC, created DESC', sharing: 'project', sharedProjectIds: [QP.APPS], favouritedCount: 1, subscriptionCount: 0 },
    { id: QFILTER.appsBacklog, name: 'Apps backlog', jql: 'project = APPS ORDER BY Rank ASC', sharing: 'project', sharedProjectIds: [QP.APPS], favouritedCount: 1, subscriptionCount: 0 },
    { id: QFILTER.decoy, name: 'Tickets that mention severity', jql: 'summary ~ "severity" ORDER BY created DESC', sharing: 'private', sharedProjectIds: [], favouritedCount: 1, subscriptionCount: 0 },
    { id: QFILTER.nextRelease, name: 'Next release plan', jql: '"Target release date" <= endOfMonth(1) AND statusCategory != Done ORDER BY "Target release date" ASC', sharing: 'project', sharedProjectIds: [QP.PAPI], favouritedCount: 1, subscriptionCount: 0 },
    { id: QFILTER.appsBoard, name: 'Filter for APPS board', jql: 'project = "APPS" ORDER BY Rank ASC', sharing: 'project', sharedProjectIds: [QP.APPS], favouritedCount: 0, subscriptionCount: 0 },
    { id: QFILTER.papiBoard, name: 'Filter for PAPI board', jql: 'project = "PAPI" ORDER BY Rank ASC', sharing: 'project', sharedProjectIds: [QP.PAPI], favouritedCount: 0, subscriptionCount: 0 },
  ];
  // the decoy's quoted "severity" is a value, never a field reference
  s.jqlFieldRefs = [
    { sourceKind: 'filter', sourceId: QFILTER.nextRelease, subId: null, fieldId: QF.targetRelease, form: 'NAME', asWritten: '"Target release date"', place: 'where' },
    { sourceKind: 'filter', sourceId: QFILTER.nextRelease, subId: null, fieldId: QF.targetRelease, form: 'NAME', asWritten: '"Target release date"', place: 'orderBy' },
    { sourceKind: 'filter', sourceId: QFILTER.openS1, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' },
    { sourceKind: 'filter', sourceId: QFILTER.byImpact, subId: null, fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' },
    { sourceKind: 'filter', sourceId: QFILTER.byImpact, subId: null, fieldId: QF.customerImpact, form: 'NAME', asWritten: '"Customer impact"', place: 'where' },
    { sourceKind: 'filter', sourceId: QFILTER.byImpact, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'orderBy' },
  ];
  const recent = { id: '', name: 'Recently Updated', jql: 'updatedDate >= -1d' };
  const mine = { id: '', name: 'Assigned to me', jql: 'assignee = currentUser()' };
  s.boards = [
    { id: QBOARD.apps, name: 'APPS board', type: 'kanban', filterId: QFILTER.appsBoard, projectKey: 'APPS', projectId: QP.APPS, projectIds: [QP.APPS], estimationFieldId: null, rankFieldId: 'customfield_10019', quickFilters: [{ ...recent, id: '51' }, { ...mine, id: '52' }], subFilterJql: 'fixVersion in unreleasedVersions() OR fixVersion is EMPTY' },
    { id: QBOARD.papi, name: 'PAPI board', type: 'scrum', filterId: QFILTER.papiBoard, projectKey: 'PAPI', projectId: QP.PAPI, projectIds: [QP.PAPI], estimationFieldId: QF.storyPoints, rankFieldId: 'customfield_10019', quickFilters: [{ ...recent, id: '53' }, { ...mine, id: '54' }], subFilterJql: null },
    // Jira lists ITS and APPS for the incident board (its filter spans both); none for the Platform API board
    { id: QBOARD.incident, name: 'Quillbrook incident board', type: 'kanban', filterId: QFILTER.openS1, projectKey: 'APPS', projectId: QP.APPS, projectIds: [QP.ITS, QP.APPS], estimationFieldId: null, rankFieldId: null, quickFilters: [{ ...recent, id: '56' }, { ...mine, id: '57' }], subFilterJql: 'fixVersion in unreleasedVersions() OR fixVersion is EMPTY' },
    { id: QBOARD.platform, name: 'Platform API board', type: 'scrum', filterId: QFILTER.nextRelease, projectKey: 'PAPI', projectId: QP.PAPI, projectIds: [], estimationFieldId: QF.storyPoints, rankFieldId: null, quickFilters: [{ ...recent, id: '58' }, { ...mine, id: '59' }], subFilterJql: null },
  ];
  // the forms hold only summary and description (no custom field); 38 and 39 have no request type group
  const desk = { serviceDeskId: '34', projectId: QP.ITS, projectKey: 'ITS', portalFieldIds: [], requiredFieldIds: [], hiddenFieldIds: [] };
  s.requestTypes = [
    { ...desk, id: QRT.ask, name: 'Ask a question', issueTypeId: WT.askQuestion, groupIds: ['34'] },
    { ...desk, id: QRT.submit, name: 'Submit a request or incident', issueTypeId: WT.submitRequest, groupIds: ['34'] },
    { ...desk, id: QRT.emailed, name: 'Emailed request', issueTypeId: WT.emailed, groupIds: [] },
    { ...desk, id: QRT.report, name: 'Report an incident', issueTypeId: WT.submitRequest, groupIds: [] },
  ];
  // "Escalate S1 incidents", scoped to APPS (refs as the app's export parser reads the seeded rule)
  const rule = { ruleId: RULE, ruleName: 'Escalate S1 incidents', state: 'ENABLED', fieldId: QF.severity, projectIds: [QP.APPS] };
  s.automation = {
    importedAt: '2026-12-20T04:10:00.000Z',
    ruleCount: 1,
    ruleIds: [RULE],
    refs: [
      { ...rule, componentKind: 'trigger', componentType: 'jira.issue.field.changed', form: 'ID', asWritten: 'customfield_10114', path: 'trigger.value.fields[0].value' },
      { ...rule, componentKind: 'condition', componentType: 'jira.jql.condition', form: 'NAME', asWritten: 'Severity', path: 'components[0].value' },
      { ...rule, componentKind: 'action', componentType: 'jira.issue.comment', form: 'NAME', asWritten: '{{issue.Severity}}', path: 'components[1].value.comment' },
    ],
  };
  return s;
}
