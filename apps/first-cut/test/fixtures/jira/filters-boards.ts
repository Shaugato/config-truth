// Jira answers for the filters and boards stages over the fixture site.

/**
 * GET /rest/api/3/filter/search?expand=jql,owner,sharePermissions,subscriptions&overrideSharePermissions=true values[].
 * The crawl no longer asks for `owner` (it stores no personal data); these keep it to show a sent owner is dropped.
 */
export const FILTERS_RAW = [
  {
    expand: 'jql,owner,sharePermissions,subscriptions',
    self: 'https://x/rest/api/3/filter/10010',
    id: '10010',
    name: 'Critical open bugs',
    jql: 'project = DEV AND Severity = Critical AND status != Done ORDER BY cf[10002] DESC, created ASC',
    owner: { accountId: '5b10a2844c20165700ede21g', displayName: 'Mia Okafor', active: true },
    sharePermissions: [{ id: 10000, type: 'project', project: { id: '10000', key: 'DEV' } }, { id: 10001, type: 'loggedin' }],
    subscriptions: { size: 2, items: [], 'max-results': 1000, 'start-index': 0 },
    favouritedCount: 4,
  },
  {
    id: '10011',
    name: 'Mentions of severity in text',
    jql: 'summary ~ "Severity" AND text ~ "Story Points"',
    owner: { accountId: '5b10a2844c20165700ede21g', displayName: 'Mia Okafor' },
    sharePermissions: [],
    subscriptions: { size: 0, items: [] },
    favouritedCount: 0,
  },
  {
    id: '10012',
    name: 'Customer escalations',
    jql: '"Customer" is not EMPTY and customfield_10001 in (Critical, High)',
    owner: { accountId: '712020:aaa', displayName: 'Tomas Lindqvist' },
    sharePermissions: [{ id: 10002, type: 'global' }],
    subscriptions: { size: 0, items: [] },
    favouritedCount: 1,
  },
];

/** GET /rest/agile/1.0/board values[] */
export const BOARDS_RAW = [
  { id: 1, self: 'https://x/rest/agile/1.0/board/1', name: 'DEV board', type: 'scrum', location: { projectId: 10000, displayName: 'Device Firmware (DEV)', projectName: 'Device Firmware', projectKey: 'DEV', projectTypeKey: 'software', name: 'Device Firmware (DEV)' } },
  { id: 2, name: 'Support kanban', type: 'kanban', location: { projectId: 10001, projectKey: 'SUP', projectTypeKey: 'service_desk' } },
  { id: 3, name: 'Orphan board', type: 'kanban' },
];

/** GET /rest/agile/1.0/board/1/configuration */
export const BOARD_1_CONFIG_RAW = {
  id: 1,
  name: 'DEV board',
  type: 'scrum',
  location: { type: 'project', key: 'DEV', id: '10000', name: 'Device Firmware' },
  filter: { id: '10010', self: 'https://x/rest/api/3/filter/10010' },
  columnConfig: { columns: [], constraintType: 'issueCount' },
  estimation: { type: 'field', field: { fieldId: 'customfield_10002', displayName: 'Story Points' } },
  ranking: { rankCustomFieldId: 10019 },
};
/** GET /rest/agile/1.0/board/1/quickfilter values[] */
export const BOARD_1_QUICK_FILTERS_RAW = [
  { id: 11, boardId: 1, name: 'Only critical', jql: 'Severity = Critical', description: '', position: 0 },
  { id: 12, boardId: 1, name: 'Unestimated', jql: '"Story Points" is EMPTY', position: 1 },
  { id: 13, boardId: 1, name: 'Mine', jql: 'assignee = currentUser()', position: 2 },
];

/** GET /rest/agile/1.0/board/2/configuration */
export const BOARD_2_CONFIG_RAW = {
  id: 2,
  name: 'Support kanban',
  type: 'kanban',
  location: { type: 'project', key: 'SUP', id: '10001' },
  filter: { id: '10012' },
  subQuery: { query: 'fixVersion in unreleasedVersions() OR fixVersion is EMPTY OR Customer ~ "Acme"' },
  ranking: { rankCustomFieldId: 10019 },
};
export const BOARD_2_QUICK_FILTERS_RAW: unknown[] = [];

/** GET /rest/agile/1.0/board/1/project values[] (the board's filter spans DEV and SUP; one id arrives as a number) */
export const BOARD_1_PROJECTS_RAW = [
  { self: 'https://x/rest/api/2/project/10000', id: 10000, key: 'DEV', name: 'Device Firmware', projectTypeKey: 'software' },
  { self: 'https://x/rest/api/2/project/10001', id: '10001', key: 'SUP', name: 'Customer Support', projectTypeKey: 'service_desk' },
];
/** GET /rest/agile/1.0/board/2/project values[] */
export const BOARD_2_PROJECTS_RAW = [{ id: '10001', key: 'SUP', name: 'Customer Support', projectTypeKey: 'service_desk' }];
