// The site every crawl test crawls: three projects and three custom fields, in the shapes Jira Cloud REST v3 returns,
// plus the snapshot records the earlier stages would have written for them.
import type { FieldRec, ProjectRec, SystemFieldRec } from '../../../src/model/types';

/** GET /rest/api/3/project/search values[] */
export const PROJECTS_RAW = [
  { expand: 'description,lead', self: 'https://x/rest/api/3/project/10000', id: '10000', key: 'DEV', name: 'Device Firmware', projectTypeKey: 'software', simplified: false, style: 'classic', isPrivate: false },
  { id: '10001', key: 'SUP', name: 'Customer Support', projectTypeKey: 'service_desk', simplified: false, style: 'classic', isPrivate: false },
  { id: '10002', key: 'OPS', name: 'Operations Backlog', projectTypeKey: 'business', simplified: true, style: 'next-gen', isPrivate: false },
];

export const PROJECTS: ProjectRec[] = [
  { id: '10000', key: 'DEV', name: 'Device Firmware', typeKey: 'software', simplified: false },
  { id: '10001', key: 'SUP', name: 'Customer Support', typeKey: 'service_desk', simplified: false },
  { id: '10002', key: 'OPS', name: 'Operations Backlog', typeKey: 'business', simplified: true },
];

/** GET /rest/api/3/field/search?type=custom&expand=... values[] */
export const FIELD_SEARCH_RAW = [
  {
    id: 'customfield_10001',
    name: 'Severity',
    schema: { type: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select', customId: 10001 },
    description: 'How bad the defect is',
    key: 'customfield_10001',
    isLocked: false,
    searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:multiselectsearcher',
    screensCount: 2,
    contextsCount: 1,
    lastUsed: { type: 'TRACKED', value: '2026-12-01T10:15:00.000+0000' },
  },
  {
    id: 'customfield_10002',
    name: 'Story Points',
    schema: { type: 'number', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:float', customId: 10002 },
    key: 'customfield_10002',
    isLocked: false,
    searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:exactnumber',
    screensCount: 1,
    contextsCount: 2,
    lastUsed: { type: 'NOT_TRACKED' },
  },
  {
    id: 'customfield_10003',
    name: 'Customer',
    schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield', customId: 10003 },
    key: 'customfield_10003',
    isLocked: true,
    searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:textsearcher',
    screensCount: 0,
    contextsCount: 1,
    lastUsed: { type: 'NO_INFORMATION' },
  },
];

/** GET /rest/api/3/field (system and custom fields, with clause names) */
export const FIELD_LIST_RAW = [
  { id: 'summary', key: 'summary', name: 'Summary', custom: false, orderable: true, navigable: true, searchable: true, clauseNames: ['summary'], schema: { type: 'string', system: 'summary' } },
  { id: 'status', key: 'status', name: 'Status', custom: false, clauseNames: ['status'], schema: { type: 'status', system: 'status' } },
  { id: 'priority', key: 'priority', name: 'Priority', custom: false, clauseNames: ['priority'], schema: { type: 'priority', system: 'priority' } },
  { id: 'labels', key: 'labels', name: 'Labels', custom: false, clauseNames: ['labels'], schema: { type: 'array', items: 'string', system: 'labels' } },
  { id: 'customfield_10001', key: 'customfield_10001', name: 'Severity', custom: true, clauseNames: ['cf[10001]', 'Severity', 'Severity[Select List (single choice)]'], schema: { type: 'option', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:select', customId: 10001 } },
  { id: 'customfield_10002', key: 'customfield_10002', name: 'Story Points', custom: true, clauseNames: ['cf[10002]', 'Story Points', 'Story Points[Number]'], schema: { type: 'number', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:float', customId: 10002 } },
  { id: 'customfield_10003', key: 'customfield_10003', name: 'Customer', custom: true, clauseNames: ['cf[10003]', 'Customer', 'Customer[Short text]'], schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield', customId: 10003 } },
];

export const FIELDS: FieldRec[] = [
  {
    id: 'customfield_10001',
    name: 'Severity',
    typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:select',
    schemaType: 'option',
    schemaItems: null,
    searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:multiselectsearcher',
    isLocked: false,
    lastUsedType: 'TRACKED',
    lastUsedAt: '2026-12-01T10:15:00.000+0000',
    screensCount: 2,
    contextsCount: 1,
    description: null, // not stored: the raw record's description is dropped
    clauseNames: ['cf[10001]', 'Severity', 'Severity[Select List (single choice)]'],
  },
  {
    id: 'customfield_10002',
    name: 'Story Points',
    typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:float',
    schemaType: 'number',
    schemaItems: null,
    searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:exactnumber',
    isLocked: false,
    lastUsedType: 'NOT_TRACKED',
    lastUsedAt: null,
    screensCount: 1,
    contextsCount: 2,
    description: null,
    clauseNames: ['cf[10002]', 'Story Points', 'Story Points[Number]'],
  },
  {
    id: 'customfield_10003',
    name: 'Customer',
    typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield',
    schemaType: 'string',
    schemaItems: null,
    searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:textsearcher',
    isLocked: true,
    lastUsedType: 'NO_INFORMATION',
    lastUsedAt: null,
    screensCount: 0,
    contextsCount: 1,
    description: null,
    clauseNames: ['cf[10003]', 'Customer', 'Customer[Short text]'],
  },
];

export const SYSTEM_FIELDS: SystemFieldRec[] = [
  { id: 'summary', name: 'Summary', clauseNames: ['summary'] },
  { id: 'status', name: 'Status', clauseNames: ['status'] },
  { id: 'priority', name: 'Priority', clauseNames: ['priority'] },
  { id: 'labels', name: 'Labels', clauseNames: ['labels'] },
];
