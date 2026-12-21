// A Jira Cloud automation export as System > Automation rules > Export writes it (the parts the parser reads).
// Three rules: one that refers to "Severity" in four places, one that does not, and one global rule that selects
// fields by id and by name.
import { F, P } from './snapshot';

export const RULE_ESCALATE = {
  id: 101,
  clientKey: 'quillbrook',
  name: 'Escalate Sev-1 incidents',
  state: 'ENABLED',
  description: 'Pages the on-call engineer when an incident becomes Sev-1',
  authorAccountId: 'acc-priya',
  projects: [{ projectId: P.ITS, projectTypeKey: 'service_desk' }],
  trigger: {
    id: 1001,
    component: 'TRIGGER',
    schemaVersion: 1,
    type: 'jira.issue.field.changed',
    value: { changeType: 'VALUE_CHANGED', fields: ['customfield_10050'], actions: [] },
    children: [],
    conditions: [],
  },
  components: [
    { id: 1002, component: 'CONDITION', schemaVersion: 1, type: 'jira.jql.condition', rawValue: 'Severity = "Sev-1" AND project = ITS', children: [], conditions: [] },
    {
      id: 1003, component: 'ACTION', schemaVersion: 1, type: 'jira.issue.edit',
      value: {
        operations: [
          { field: { type: 'ID', value: 'customfield_10051' }, fieldType: 'com.atlassian.jira.plugin.system.customfieldtypes:select', type: 'SET', value: { type: 'NAME', value: 'Critical' } },
        ],
        advancedFields: null,
        sendNotifications: false,
      },
      children: [], conditions: [],
    },
    {
      id: 1004, component: 'ACTION', schemaVersion: 1, type: 'jira.issue.comment',
      value: { comment: 'Severity is now {{issue.Severity}}; paging the on-call engineer.', sendNotifications: true, visibility: null },
      children: [], conditions: [],
    },
  ],
  canOtherRuleTrigger: false,
  notifyOnError: 'FIRSTERROR',
};

export const RULE_NUDGE = {
  id: 102,
  name: 'Nudge stale partner API releases',
  state: 'ENABLED',
  projects: [{ projectId: P.PAPI, projectTypeKey: 'software' }],
  trigger: {
    id: 1011, component: 'TRIGGER', type: 'jira.scheduled',
    value: { schedule: { interval: 'DAILY' }, jql: 'project = PAPI AND status = "Awaiting release" AND updated <= -7d', onlyMatchingIssues: true },
    children: [], conditions: [],
  },
  components: [
    { id: 1012, component: 'ACTION', type: 'jira.issue.comment', value: { comment: 'Still waiting for release sign-off: {{issue.key}}' }, children: [], conditions: [] },
  ],
};

export const RULE_MIRROR = {
  id: 103,
  name: 'Mirror severity to customer impact',
  state: 'ENABLED',
  projects: [],
  trigger: { id: 1021, component: 'TRIGGER', type: 'jira.issue.event.trigger:created', value: null, children: [], conditions: [] },
  components: [
    { id: 1022, component: 'CONDITION', type: 'jira.issue.condition', value: { selectedField: { type: 'ID', value: 'customfield_10050' }, comparison: 'NOT_EMPTY', compareValue: null }, children: [], conditions: [] },
    {
      id: 1023, component: 'BRANCH', type: 'jira.issue.related', value: { type: 'linked', linkTypes: [] },
      children: [
        {
          id: 1024, component: 'ACTION', type: 'jira.issue.edit',
          value: { operations: [{ field: { type: 'NAME', value: 'Customer impact' }, type: 'SET', value: { value: '{{issue.Story points estimate}}' } }] },
          children: [], conditions: [],
        },
      ],
      conditions: [],
    },
  ],
};

export const EXPORT_RULES = [RULE_ESCALATE, RULE_NUDGE, RULE_MIRROR];

export const EXPORT_FIELDS = [
  { id: F.severity, name: 'Severity', clauseNames: ['cf[10050]', 'Severity'] },
  { id: F.customerImpact, name: 'Customer impact', clauseNames: ['cf[10051]', 'Customer impact'] },
  { id: F.storyPoints, name: 'Story points estimate', clauseNames: ['cf[10016]', 'Story points estimate'] },
];
