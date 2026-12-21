// Jira Service Management answers for the requestTypes stage over the fixture site.

/** GET /rest/servicedeskapi/servicedesk values[] */
export const SERVICE_DESKS_RAW = [
  { id: '1', projectId: '10001', projectName: 'Customer Support', projectKey: 'SUP', _links: { self: 'https://x/rest/servicedeskapi/servicedesk/1' } },
];

/** GET /rest/servicedeskapi/servicedesk/1/requesttype values[] */
export const SUP_REQUEST_TYPES_RAW = [
  { id: '21', _expands: [], name: 'Report a problem', description: 'Something is broken', helpText: '', issueTypeId: '10004', serviceDeskId: '1', groupIds: ['1'] },
  { id: '22', name: 'Ask a question', issueTypeId: '10005', serviceDeskId: '1', groupIds: ['1'] },
  { id: '23', name: 'Legacy request', issueTypeId: '10006', serviceDeskId: '1', groupIds: [] },
];

/** GET /rest/servicedeskapi/servicedesk/1/requesttype/21/field?expand=hiddenFields */
export const RT_21_FIELDS_RAW = {
  requestTypeFields: [
    { fieldId: 'summary', name: 'Summary', description: '', required: true, visible: true, jiraSchema: { type: 'string', system: 'summary' } },
    { fieldId: 'customfield_10001', name: 'Severity', required: true, visible: true, jiraSchema: { type: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select' }, validValues: [] },
    { fieldId: 'customfield_10003', name: 'Customer', required: false, visible: true, jiraSchema: { type: 'string' } },
    { fieldId: 'customfield_10002', name: 'Story Points', required: false, visible: false, presetValues: ['1'], jiraSchema: { type: 'number' } },
    { fieldId: 'priority', name: 'Priority', required: false, visible: false, presetValues: ['3'] },
  ],
  canRaiseOnBehalfOf: true,
  canAddRequestParticipants: true,
};

/** GET /rest/servicedeskapi/servicedesk/1/requesttype/22/field?expand=hiddenFields */
export const RT_22_FIELDS_RAW = {
  requestTypeFields: [
    { fieldId: 'summary', name: 'Summary', required: true, visible: true },
    { fieldId: 'description', name: 'Description', required: false, visible: true },
  ],
  canRaiseOnBehalfOf: false,
  canAddRequestParticipants: true,
};
