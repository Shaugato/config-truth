// Jira answers for the fieldSchemes stage, trimmed from the test-site responses in docs/field-schemes.md section 2
// (Quillbrook: APPS 10036 on scheme 36, PAPI 10037 and PDASH 10038 on the default scheme 1, ITS 10039 on scheme 35;
// schemes 2 and 3 belong to trashed service desks). Ids keep Jira's mixed forms: numbers in the scheme list, strings
// in the project rows, a number work type id where the fixture tests normalisation.
import type { FieldRec, ProjectRec } from '../../../src/model/types';

export const FS_PROJECTS: ProjectRec[] = [
  { id: '10036', key: 'APPS', name: 'Quillbrook Apps', typeKey: 'software', simplified: false },
  { id: '10037', key: 'PAPI', name: 'Partner API', typeKey: 'software', simplified: false },
  { id: '10038', key: 'PDASH', name: 'Partner Dashboards', typeKey: 'business', simplified: false },
  { id: '10039', key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', simplified: false },
  // team-managed: keeps its own fields and issue types, in no field scheme
  { id: '10040', key: 'OPS', name: 'Ops Notes', typeKey: 'software', simplified: true },
];

function field(id: string, name: string): FieldRec {
  return {
    id, name, typeKey: null, schemaType: null, schemaItems: null, searcherKey: null, isLocked: false, lastUsedType: null, lastUsedAt: null,
    screensCount: null, contextsCount: null, description: null, clauseNames: [`cf[${id.replace('customfield_', '')}]`, name],
  };
}

/** What the fields stage recorded. Not here: customfield_10047 (in the trash, still listed by the schemes). */
export const FS_FIELDS: FieldRec[] = [
  field('customfield_10114', 'Severity'),
  field('customfield_10115', 'Customer impact'),
  field('customfield_10116', 'Affected service'),
  field('customfield_10117', 'Effort points'),
  field('customfield_10118', 'Target release date'),
  field('customfield_10119', 'Root cause'),
  field('customfield_10011', 'Epic Name'),
  field('customfield_10067', 'Story Points'),
  // in no field scheme (the test site: Design)
  field('customfield_10040', 'Design'),
];

/** GET /rest/api/3/config/fieldschemes values[] (ids are numbers here) */
export const FIELD_SCHEMES_RAW = [
  { id: 1, name: 'Default Field Scheme', isDefault: true, fieldsCount: 83 },
  { id: 2, name: 'Jira Service Management Field Configuration Scheme for Space CTSIT', description: 'This Jira Service Management Field Configuration Scheme was generated for Space CTSIT', isDefault: false, fieldsCount: 51 },
  { id: 3, name: 'Jira Service Management Field Configuration Scheme for Space CTSLAB', isDefault: false, fieldsCount: 50 },
  { id: 35, name: 'Jira Service Management Field Configuration Scheme for Space ITS', isDefault: false, fieldsCount: 43 },
  { id: 36, name: 'Quillbrook Apps field scheme', description: 'Apps project fields; Severity is required here', isDefault: false, fieldsCount: 88 },
];

/** GET /rest/api/3/config/fieldschemes/{id}/projects values[], by scheme id */
export const SCHEME_PROJECTS_RAW: Record<string, unknown[]> = {
  '1': [
    { id: '10002', key: 'M4S', name: 'M4 Software', deleted: true },
    { id: '10000', key: 'CTSSW', name: 'CT Software', deleted: true },
    { id: '10037', key: 'PAPI', name: 'Partner API', deleted: false },
    { id: '10038', key: 'PDASH', name: 'Partner Dashboards', deleted: false },
  ],
  '2': [{ id: '10003', key: 'CTSIT', name: 'CT IT', deleted: true }],
  '3': [{ id: '10004', key: 'CTSLAB', name: 'CT Lab', deleted: true }],
  '35': [{ id: '10039', key: 'ITS', name: 'IT Service Desk', deleted: false }],
  '36': [{ id: '10036', name: 'Quillbrook Apps', key: 'APPS', deleted: false }],
};

const ALL_OPS = ['ADD', 'REMOVE', 'CHANGE_REQUIRED', 'CHANGE_DESCRIPTION'];
const optional = (fieldId: string) => ({ fieldId, allowedOperations: ALL_OPS, parameters: { isRequired: false, rendererType: 'jira-text-renderer' } });
const SYSTEM = [
  { fieldId: 'summary', allowedOperations: ['ADD'], parameters: { isRequired: true } },
  { fieldId: 'assignee', allowedOperations: ['ADD', 'REMOVE'], parameters: { isRequired: false } },
];
const QUILLBROOK_OPTIONAL = ['customfield_10115', 'customfield_10116', 'customfield_10118', 'customfield_10119'].map(optional);

/** GET /rest/api/3/config/fieldschemes/{id}/fields values[], by scheme id */
export const SCHEME_FIELDS_RAW: Record<string, unknown[]> = {
  '1': [
    ...SYSTEM,
    optional('customfield_10118'),
    // Jira-managed, restricted to Epic: no `parameters` key, ADD only
    { fieldId: 'customfield_10011', allowedOperations: ['ADD'], restrictedToWorkTypes: ['10000'], workTypeParameters: [{ workTypeId: '10000', isRequired: false, description: 'Provide a short name to identify this epic.', rendererType: 'jira-text-renderer' }] },
    { fieldId: 'customfield_10067', allowedOperations: ALL_OPS, restrictedToWorkTypes: ['10000', '10014'], workTypeParameters: [{ workTypeId: '10000', isRequired: false }, { workTypeId: '10014', isRequired: false }] },
    // trashed: still listed, no allowedOperations
    { fieldId: 'customfield_10047', parameters: { isRequired: false, rendererType: 'jira-text-renderer' } },
  ],
  '2': [...SYSTEM, optional('customfield_10119')],
  '3': [...SYSTEM, optional('customfield_10117')],
  '35': [...SYSTEM, ...['customfield_10114', 'customfield_10115', 'customfield_10116', 'customfield_10117', 'customfield_10118', 'customfield_10119'].map(optional)],
  '36': [
    ...SYSTEM,
    { fieldId: 'customfield_10114', allowedOperations: ALL_OPS, parameters: { isRequired: true, rendererType: 'jira-text-renderer' } },
    ...QUILLBROOK_OPTIONAL,
    // restricted to Bug and Task, required on Bug only; one work type id arrives as a number
    { fieldId: 'customfield_10117', allowedOperations: ALL_OPS, restrictedToWorkTypes: [10015, '10012'], workTypeParameters: [{ workTypeId: 10015, isRequired: true }, { workTypeId: '10012', isRequired: false }] },
    { fieldId: 'customfield_10047', parameters: { isRequired: false } },
  ],
};

/** GET /rest/api/3/issuetype */
export const ISSUE_TYPES_RAW = [
  { id: '10012', name: 'Task', subtask: false, hierarchyLevel: 0 },
  { id: '10015', name: 'Bug', subtask: false, hierarchyLevel: 0 },
  { id: '10000', name: 'Epic', subtask: false, hierarchyLevel: 1 },
  { id: '10014', name: 'Story', subtask: false, hierarchyLevel: 0 },
  { id: '10049', name: 'Incident', subtask: false, hierarchyLevel: 0 },
  { id: '10003', name: 'Subtask', subtask: true, hierarchyLevel: -1 },
  // a team-managed project's own issue type
  { id: '10100', name: 'Note', subtask: false, scope: { type: 'PROJECT', project: { id: '10040' } } },
];

/** GET /rest/api/3/issuetypescheme/project?projectId=10036&projectId=10037&projectId=10038&projectId=10039 values[] (PDASH has no row) */
export const ISSUE_TYPE_SCHEME_PROJECTS_RAW = [
  { issueTypeScheme: { id: '10243', name: 'APPS: Kanban Issue Type Scheme', isDefault: false }, projectIds: ['10036'] },
  { issueTypeScheme: { id: '10244', name: 'ITS: Service Desk Issue Type Scheme', isDefault: false }, projectIds: ['10039'] },
  { issueTypeScheme: { id: '10000', name: 'Default Issue Type Scheme', isDefault: true }, projectIds: ['10037'] },
];

/** GET /rest/api/3/issuetypescheme/mapping?issueTypeSchemeId=10243&issueTypeSchemeId=10244&issueTypeSchemeId=10000 values[] */
export const ISSUE_TYPE_SCHEME_MAPPING_RAW = [
  { issueTypeSchemeId: '10243', issueTypeId: '10012' },
  { issueTypeSchemeId: '10243', issueTypeId: '10015' },
  { issueTypeSchemeId: '10243', issueTypeId: '10000' },
  { issueTypeSchemeId: '10244', issueTypeId: '10049' },
  { issueTypeSchemeId: '10244', issueTypeId: '10012' },
  { issueTypeSchemeId: '10000', issueTypeId: '10012' },
  { issueTypeSchemeId: '10000', issueTypeId: '10014' },
  { issueTypeSchemeId: '10000', issueTypeId: '10000' },
];

/**
 * GET /rest/api/3/field/search?type=custom&id=...&projectIds=<one project> (src/crawl/field-schemes.ts AVAILABILITY_PATH),
 * answering that none of the fields asked about is available in the project: what the test site answers for a custom
 * field that no field scheme a project uses holds (Severity asked for a project whose scheme does not hold it).
 */
export const NONE_AVAILABLE_RAW = { startAt: 0, maxResults: 50, total: 0, isLast: true, values: [] };
