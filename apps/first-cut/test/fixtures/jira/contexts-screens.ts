// Jira answers for the contexts and screens stages over the fixture site.

/** GET /rest/api/3/field/customfield_10001/context values[]: one global context */
export const SEVERITY_CONTEXTS_RAW = [{ id: '10100', name: 'Default Configuration Scheme for Severity', description: '', isGlobalContext: true, isAnyIssueType: true }];

/** GET /rest/api/3/field/customfield_10002/context values[]: one global, one scoped (paged 1 per page in tests) */
export const STORY_POINTS_CONTEXTS_RAW = [
  { id: '10200', name: 'Default Configuration Scheme for Story Points', isGlobalContext: true, isAnyIssueType: false },
  { id: '10201', name: 'DEV only', isGlobalContext: false, isAnyIssueType: false },
];
/** .../context/projectmapping?contextId=10201 */
export const STORY_POINTS_PROJECT_MAPPING_RAW = [{ contextId: '10201', projectId: '10000' }];
/** .../context/issuetypemapping?contextId=10200&contextId=10201 */
export const STORY_POINTS_ISSUE_TYPE_MAPPING_RAW = [
  { contextId: '10200', issueTypeId: '10001', isAnyIssueType: false },
  { contextId: '10200', issueTypeId: '10002', isAnyIssueType: false },
  { contextId: '10201', issueTypeId: '10001', isAnyIssueType: false },
];

/** GET /rest/api/3/field/customfield_10001/screens values[] */
export const SEVERITY_SCREENS_RAW = [
  { id: 1, name: 'Default Screen', description: 'Allows to update all system fields.' },
  { id: 10001, name: 'DEV: Bug Screen', description: '' },
];
/** GET /rest/api/3/field/customfield_10002/screens values[] */
export const STORY_POINTS_SCREENS_RAW = [{ id: 10001, name: 'DEV: Bug Screen' }];

/** GET /rest/api/3/screens values[] */
export const SCREENS_RAW = [
  { id: 1, name: 'Default Screen', description: 'Allows to update all system fields.' },
  { id: 2, name: 'Workflow Screen', description: 'This screen is used in the workflow and enables you to assign issues' },
  { id: 10001, name: 'DEV: Bug Screen', description: '' },
];

/** GET /rest/api/3/screenscheme?expand=issueTypeScreenSchemes values[] */
export const SCREEN_SCHEMES_RAW = [
  {
    id: 1,
    name: 'Default Screen Scheme',
    description: 'Default Screen Scheme',
    screens: { default: 1 },
    issueTypeScreenSchemes: { values: [{ id: '1', name: 'Default Issue Type Screen Scheme' }], isLast: true },
  },
  {
    id: 10000,
    name: 'DEV: Bug Screen Scheme',
    screens: { default: 1, create: 10001, edit: 10001 },
    issueTypeScreenSchemes: { values: [{ id: '10000', name: 'DEV: Scrum Issue Type Screen Scheme' }, { id: '10001', name: 'Unused Issue Type Screen Scheme' }] },
  },
];

/** GET /rest/api/3/issuetypescreenscheme/project?projectId=... values[] */
export const ITSS_PROJECTS_RAW = [
  { issueTypeScreenScheme: { id: '1', name: 'Default Issue Type Screen Scheme' }, projectIds: ['10001', '10002'] },
  { issueTypeScreenScheme: { id: '10000', name: 'DEV: Scrum Issue Type Screen Scheme' }, projectIds: ['10000'] },
];

/** GET /rest/api/3/issuetypescreenscheme/mapping?issueTypeScreenSchemeId=1&...=10000&...=10001 values[] (10001 is used by no classic project, so Jira lists no row for it) */
export const ITSS_MAPPING_RAW = [
  { issueTypeId: 'default', issueTypeScreenSchemeId: '1', screenSchemeId: '1' },
  { issueTypeId: '10004', issueTypeScreenSchemeId: '10000', screenSchemeId: '10000' },
];
