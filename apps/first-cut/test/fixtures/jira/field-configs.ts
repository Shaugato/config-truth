// Jira answers for the fieldConfigs stage over the fixture site.

/** GET /rest/api/3/fieldconfiguration values[] */
export const FIELD_CONFIGS_RAW = [
  { id: 10000, name: 'Default Field Configuration', description: 'The default field configuration', isDefault: true },
  { id: 10100, name: 'DEV Field Configuration', description: '' },
];

/** GET /rest/api/3/fieldconfiguration/10000/fields values[] (every field; nothing custom is hidden or required) */
export const DEFAULT_CONFIG_FIELDS_RAW = [
  { id: 'summary', isHidden: false, isRequired: true },
  { id: 'description', isHidden: false, isRequired: false, renderer: 'wiki-renderer' },
  { id: 'customfield_10001', isHidden: false, isRequired: false },
  { id: 'customfield_10002', isHidden: false, isRequired: false },
  { id: 'customfield_10003', isHidden: false, isRequired: false },
];

/** GET /rest/api/3/fieldconfiguration/10100/fields values[] */
export const DEV_CONFIG_FIELDS_RAW = [
  { id: 'summary', isHidden: false, isRequired: true },
  { id: 'customfield_10001', isHidden: false, isRequired: true, renderer: 'frother-control-renderer' },
  { id: 'customfield_10002', isHidden: false, isRequired: false },
  { id: 'customfield_10003', isHidden: true, isRequired: false },
];

/** GET /rest/api/3/fieldconfigurationscheme values[] */
export const FIELD_CONFIG_SCHEMES_RAW = [
  { id: '10000', name: 'DEV Field Configuration Scheme', description: '' },
  { id: '10001', name: 'Unassigned Field Configuration Scheme', description: '' },
];

/** GET /rest/api/3/fieldconfigurationscheme/mapping values[] */
export const FIELD_CONFIG_SCHEME_MAPPING_RAW = [
  { fieldConfigurationSchemeId: '10000', issueTypeId: 'default', fieldConfigurationId: '10000' },
  { fieldConfigurationSchemeId: '10000', issueTypeId: '10004', fieldConfigurationId: '10100' },
  { fieldConfigurationSchemeId: '10001', issueTypeId: 'default', fieldConfigurationId: '10100' },
];

/** GET /rest/api/3/fieldconfigurationscheme/project?projectId=10000&projectId=10001&projectId=10002 values[] */
export const FIELD_CONFIG_SCHEME_PROJECTS_RAW = [
  { fieldConfigurationScheme: { id: '10000', name: 'DEV Field Configuration Scheme' }, projectIds: ['10000'] },
  { projectIds: ['10001', '10002'] },
];
