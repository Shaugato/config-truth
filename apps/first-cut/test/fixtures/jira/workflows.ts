// GET /rest/api/3/workflow/search?expand=transitions,transitions.rules,statuses,schemes,projects values[]

export const WORKFLOWS_RAW = [
  {
    id: { name: 'DEV: Bug Workflow', entityId: '3a1b2c3d-0000-4000-8000-000000000001' },
    description: 'Bugs with a triage step',
    transitions: [
      {
        id: '1',
        name: 'Create',
        description: '',
        from: [],
        to: '10000',
        type: 'initial',
        rules: {
          conditions: [],
          validators: [],
          postFunctions: [
            { type: 'IssueCreateFunction', configuration: {} },
            { type: 'UpdateIssueCustomFieldPostFunction', configuration: { fieldId: 'customfield_10001', fieldValue: '10050', mode: 'replace' } },
          ],
        },
      },
      {
        id: '21',
        name: 'Start triage',
        from: ['10000'],
        to: '10001',
        type: 'directed',
        screen: { id: '10001' },
        rules: {
          conditionsTree: {
            nodeType: 'compound',
            operator: 'AND',
            conditions: [
              { nodeType: 'simple', type: 'PermissionCondition', configuration: { permissionKey: 'TRANSITION_ISSUES' } },
              { nodeType: 'simple', type: 'ValueFieldCondition', configuration: { fieldId: 'customfield_10001', fieldValue: 'Critical', comparator: '=', comparisonType: 'STRING' } },
            ],
          },
          validators: [{ type: 'FieldRequiredValidator', configuration: { ignoreContext: true, errorMessage: 'Points and customer are needed', fieldIds: ['customfield_10002', 'customfield_10003', 'versions'] } }],
          postFunctions: [{ type: 'CopyValueFromOtherFieldPostFunction', configuration: { sourceFieldId: 'customfield_10003', destinationFieldId: 'customfield_10001', copyType: 'same' } }],
        },
      },
      {
        id: '31',
        name: 'Done',
        from: ['10001'],
        to: '10002',
        type: 'directed',
        rules: {
          conditions: [{ type: 'RemoteOnlyCondition', configuration: {} }],
          validators: [],
          postFunctions: [{ type: 'FireIssueEventFunction', configuration: { event: { id: '13' } } }],
        },
      },
    ],
    statuses: [
      { id: '10000', name: 'Open', properties: {} },
      { id: '10001', name: 'In Triage', properties: {} },
      { id: '10002', name: 'Done', properties: {} },
    ],
    isDefault: false,
    schemes: [{ id: '10100', name: 'DEV: Workflow Scheme' }],
    projects: [{ id: '10000', key: 'DEV', name: 'Device Firmware' }],
    created: '2026-01-01T00:00:00.000+0000',
  },
  {
    id: { name: 'jira', entityId: '3a1b2c3d-0000-4000-8000-000000000002' },
    description: 'The default Jira workflow.',
    transitions: [{ id: '1', name: 'Create', to: '1', type: 'initial', rules: { conditions: [], validators: [], postFunctions: [{ type: 'IssueCreateFunction', configuration: {} }] } }],
    statuses: [{ id: '1', name: 'Open' }],
    isDefault: true,
    schemes: [],
    projects: [],
  },
];

// ---- The same two workflows as the newer API serves them (GET /rest/api/3/workflows/search?expand=values.transitions),
// used when the deprecated /rest/api/3/workflow/search answers 404 or 410. Rules are `{ruleKey, parameters}`.

/** top-level `statuses[]` of the search body (collected across pages) */
export const WORKFLOWS_V2_STATUSES_RAW = [
  { id: '10000', name: 'Open', statusCategory: 'TODO', statusReference: '10000' },
  { id: '10001', name: 'In Triage', statusCategory: 'IN_PROGRESS', statusReference: '10001' },
  { id: '10002', name: 'Done', statusCategory: 'DONE', statusReference: '10002' },
  { id: '1', name: 'Open', statusCategory: 'TODO', statusReference: '1' },
];

export const WORKFLOWS_V2_RAW = [
  {
    id: '3a1b2c3d-0000-4000-8000-000000000001',
    name: 'DEV: Bug Workflow',
    description: 'Bugs with a triage step',
    version: { id: 'v-1', versionNumber: 1 },
    scope: { type: 'GLOBAL' },
    isEditable: true,
    statuses: [
      { statusReference: '10000', properties: {}, layout: { x: 0, y: 0 }, deprecated: false },
      { statusReference: '10001', properties: {}, layout: { x: 200, y: 0 }, deprecated: false },
      { statusReference: '10002', properties: {}, layout: { x: 400, y: 0 }, deprecated: false },
    ],
    transitions: [
      {
        id: '1',
        name: 'Create',
        description: '',
        type: 'INITIAL',
        toStatusReference: '10000',
        links: [],
        properties: {},
        conditions: { operation: 'ALL', conditions: [], conditionGroups: [] },
        validators: [],
        actions: [{ ruleKey: 'system:update-field', parameters: { field: 'customfield_10001', value: '10050', mode: 'replace' } }],
        triggers: [],
      },
      {
        id: '21',
        name: 'Start triage',
        type: 'DIRECTED',
        toStatusReference: '10001',
        links: [{ fromStatusReference: '10000', fromPort: 0, toPort: 1 }],
        properties: { 'jira.fieldscreen.id': '10001' },
        transitionScreen: { ruleKey: 'system:transition-screen', parameters: { screenId: '10001' } },
        conditions: {
          operation: 'ALL',
          conditions: [{ ruleKey: 'system:check-permission', parameters: { permissionKey: 'TRANSITION_ISSUES' } }],
          conditionGroups: [
            { operation: 'ANY', conditions: [{ ruleKey: 'system:check-field-value', parameters: { fieldId: 'customfield_10001', fieldValue: '["Critical"]', comparator: '=', comparisonType: 'STRING' } }], conditionGroups: [] },
          ],
        },
        validators: [{ ruleKey: 'system:validate-field-value', parameters: { ruleType: 'fieldRequired', fieldsRequired: 'customfield_10002,customfield_10003,versions', ignoreContext: 'true', errorMessage: 'Points and customer are needed' } }],
        actions: [{ ruleKey: 'system:copy-value-from-other-field', parameters: { sourceFieldKey: 'customfield_10003', targetFieldKey: 'customfield_10001', issueSource: 'SAME' } }],
        triggers: [],
      },
      {
        id: '31',
        name: 'Done',
        type: 'DIRECTED',
        toStatusReference: '10002',
        links: [{ fromStatusReference: '10001', fromPort: 0, toPort: 1 }],
        properties: {},
        conditions: { operation: 'ALL', conditions: [{ ruleKey: 'system:remote-only', parameters: {} }], conditionGroups: [] },
        validators: [],
        actions: [{ ruleKey: 'system:fire-event', parameters: { eventId: '13' } }],
        triggers: [],
      },
    ],
  },
  {
    id: '3a1b2c3d-0000-4000-8000-000000000002',
    name: 'jira',
    description: 'The default Jira workflow.',
    version: { id: 'v-2', versionNumber: 1 },
    scope: { type: 'GLOBAL' },
    statuses: [{ statusReference: '1', properties: {}, deprecated: false }],
    transitions: [{ id: '1', name: 'Create', type: 'INITIAL', toStatusReference: '1', links: [], properties: {}, conditions: { operation: 'ALL', conditions: [], conditionGroups: [] }, validators: [], actions: [], triggers: [] }],
  },
];

/** GET /rest/api/3/workflow/3a1b…0001/projectUsages, two cursor pages */
export const WF1_PROJECT_USAGES_PAGE_1 = { workflowId: '3a1b2c3d-0000-4000-8000-000000000001', projects: { values: [{ id: '10000' }], nextPageToken: 'pu-2' } };
export const WF1_PROJECT_USAGES_PAGE_2 = { workflowId: '3a1b2c3d-0000-4000-8000-000000000001', projects: { values: [{ id: '10002' }] } };
/** GET /rest/api/3/workflow/3a1b…0001/workflowSchemes */
export const WF1_SCHEME_USAGES = { workflowId: '3a1b2c3d-0000-4000-8000-000000000001', workflowSchemes: { values: [{ id: '10100' }] } };
/** GET /rest/api/3/workflowscheme values[] */
export const WORKFLOW_SCHEMES_RAW = [
  { id: 10000, name: 'Default Workflow Scheme', description: '', defaultWorkflow: 'jira' },
  { id: 10100, name: 'DEV: Workflow Scheme', description: '', defaultWorkflow: 'DEV: Bug Workflow' },
];
