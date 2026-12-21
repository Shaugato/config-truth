import { describe, expect, it } from 'vitest';
import { parseAutomationExport } from '../../src/automation/parse-export';
import { EXPORT_FIELDS, EXPORT_RULES, RULE_ESCALATE, RULE_MIRROR } from '../fixtures/automation-export';
import { P } from '../fixtures/snapshot';

const brief = (r: { ruleId: string; componentKind: string; componentType: string; fieldId: string; form: string; asWritten: string; path: string }): string =>
  `${r.ruleId} ${r.componentKind} ${r.componentType} ${r.path} ${r.form} ${r.fieldId} ${r.asWritten}`;

describe('parseAutomationExport', () => {
  const parsed = parseAutomationExport({ rules: EXPORT_RULES, cloudId: 'c0ffee' }, EXPORT_FIELDS);

  it('finds every field reference exactly once, with its JSON path, form and component', () => {
    expect(parsed.ruleCount).toBe(3);
    expect(parsed.ruleIds).toEqual(['101', '102', '103']);
    expect(parsed.warnings).toEqual([]);
    expect(parsed.refs.map(brief)).toEqual([
      '101 trigger jira.issue.field.changed trigger.value.fields[0] ID customfield_10050 customfield_10050',
      '101 condition jira.jql.condition components[0].rawValue NAME customfield_10050 Severity',
      '101 action jira.issue.edit components[1].value.operations[0].field.value ID customfield_10051 customfield_10051',
      '101 action jira.issue.comment components[2].value.comment NAME customfield_10050 {{issue.Severity}}',
      '103 condition jira.issue.condition components[0].value.selectedField.value ID customfield_10050 customfield_10050',
      '103 action jira.issue.edit components[1].children[0].value.operations[0].field.value NAME customfield_10051 Customer impact',
      '103 action jira.issue.edit components[1].children[0].value.operations[0].value.value NAME customfield_10016 {{issue.Story points estimate}}',
    ]);
  });

  it('carries the rule scope on every reference', () => {
    expect(parsed.refs[0]).toMatchObject({ ruleId: '101', ruleName: 'Escalate Sev-1 incidents', state: 'ENABLED', projectIds: [P.ITS] });
    expect(parsed.refs[4]).toMatchObject({ ruleId: '103', ruleName: 'Mirror severity to customer impact', projectIds: [] });
    expect(parsed.refs.some((r) => r.ruleId === '102')).toBe(false);
  });

  it('accepts the three top-level shapes', () => {
    const plain = parseAutomationExport({ rules: EXPORT_RULES }, EXPORT_FIELDS);
    const array = parseAutomationExport(EXPORT_RULES, EXPORT_FIELDS);
    expect(plain.refs).toEqual(parsed.refs);
    expect(array.refs).toEqual(parsed.refs);
    expect(array.ruleIds).toEqual(['101', '102', '103']);
  });

  it('warns about an unknown shape and reads nothing', () => {
    const r = parseAutomationExport({ automation: [] }, EXPORT_FIELDS);
    expect(r).toEqual({ ruleCount: 0, ruleIds: [], refs: [], warnings: ['Unknown export shape: expected { "rules": [...] } or an array of rules; nothing was read'] });
    expect(parseAutomationExport('not json', EXPORT_FIELDS).warnings).toHaveLength(1);
  });

  it('warns about rules without id or name and still reads them under a stand-in', () => {
    const { id: _id, ...noId } = RULE_ESCALATE;
    const { name: _name, ...noName } = RULE_MIRROR;
    const r = parseAutomationExport([noId, noName, 'junk'], EXPORT_FIELDS);
    expect(r.warnings).toEqual([
      'Rule 1 has no id; it is recorded as "Escalate Sev-1 incidents"',
      'Rule 2 has no name; it is recorded as "103"',
      'Rule 3 is not an object and was skipped',
    ]);
    expect(r.ruleIds).toEqual(['Escalate Sev-1 incidents', '103']);
    expect(r.refs.filter((x) => x.ruleId === '103')[0]?.ruleName).toBe('103');
  });

  it('matches names case-insensitively, through clause names, and smart values with spaces or ids', () => {
    const rule = {
      id: 7, name: 'Smart values', state: 'DISABLED', projects: [{ projectId: P.APPS }],
      trigger: { component: 'TRIGGER', type: 'jira.manual.trigger' },
      components: [
        { component: 'ACTION', type: 'jira.issue.comment', value: { comment: 'Was {{fieldChange.fromString}}, now {{issue.fields.customfield_10050}} / {{#issue.story POINTS estimate}}x{{/issue.story points estimate}} and {{issue.project.key}}' } },
        { component: 'CONDITION', type: 'jira.jql.condition', rawValue: '"Customer impact" in (High, Critical) AND cf[10016] >= 5 ORDER BY severity DESC' },
        { component: 'ACTION', type: 'jira.issue.edit', value: { fieldId: 'SEVERITY', field: { id: 'customfield_10051' } } },
      ],
    };
    const r = parseAutomationExport([rule], EXPORT_FIELDS);
    expect(r.refs.map(brief)).toEqual([
      '7 action jira.issue.comment components[0].value.comment ID customfield_10050 {{issue.fields.customfield_10050}}',
      '7 action jira.issue.comment components[0].value.comment NAME customfield_10016 {{#issue.story POINTS estimate}}',
      '7 condition jira.jql.condition components[1].rawValue NAME customfield_10051 "Customer impact"',
      '7 condition jira.jql.condition components[1].rawValue ID customfield_10016 cf[10016]',
      '7 condition jira.jql.condition components[1].rawValue NAME customfield_10050 severity',
      '7 action jira.issue.edit components[2].value.fieldId NAME customfield_10050 SEVERITY',
      '7 action jira.issue.edit components[2].value.field.id ID customfield_10051 customfield_10051',
    ]);
    expect(r.refs[0]?.state).toBe('DISABLED');
  });

  it('ignores field ids the site does not have and values that merely contain a field name', () => {
    const rule = {
      id: 8, name: 'Stray', state: 'ENABLED', projects: [],
      trigger: { component: 'TRIGGER', type: 'jira.issue.event.trigger:created' },
      components: [
        { component: 'ACTION', type: 'jira.issue.comment', value: { comment: 'Severity matters; see customfield_99999 and cf[99999]' } },
        { component: 'CONDITION', type: 'jira.jql.condition', rawValue: 'cf[99999] = 1 AND "Vendor reference" ~ acme' },
      ],
    };
    expect(parseAutomationExport([rule], EXPORT_FIELDS).refs).toEqual([]);
  });

  it('reads the field names and ids in an Edit issue action\'s advancedFields JSON string, skipping system field names', () => {
    const fields = [...EXPORT_FIELDS, { id: 'customfield_10099', name: 'Priority', clauseNames: ['cf[10099]'] }];
    const advanced = '{"fields":{"Severity":{"value":"{{issue.Customer impact}}"},"customfield_10016":5,"priority":{"name":"High"}},"update":{"Customer impact":[{"set":{"value":"High"}}]}}';
    const rule = {
      id: 9, name: 'Advanced', state: 'ENABLED', projects: [],
      trigger: { component: 'TRIGGER', type: 'jira.manual.trigger' },
      components: [
        { component: 'ACTION', type: 'jira.issue.edit', value: { operations: [], advancedFields: advanced } },
        { component: 'ACTION', type: 'jira.issue.create', value: { advancedFields: { fields: { Severity: { value: 'Sev-2' } } } } },
        { component: 'ACTION', type: 'jira.issue.edit', value: { advancedFields: '{"fields": {customfield_10050' } },
      ],
    };
    const r = parseAutomationExport([rule], fields);
    expect(r.refs.map(brief)).toEqual([
      '9 action jira.issue.edit components[0].value.advancedFields.fields.Severity NAME customfield_10050 Severity',
      '9 action jira.issue.edit components[0].value.advancedFields.fields.customfield_10016 ID customfield_10016 customfield_10016',
      '9 action jira.issue.edit components[0].value.advancedFields.update.Customer impact NAME customfield_10051 Customer impact',
      '9 action jira.issue.edit components[0].value.advancedFields.fields.Severity.value NAME customfield_10051 {{issue.Customer impact}}',
      '9 action jira.issue.create components[1].value.advancedFields.fields.Severity NAME customfield_10050 Severity',
      '9 action jira.issue.edit components[2].value.advancedFields ID customfield_10050 customfield_10050',
    ]);
    expect(r.warnings).toEqual(['Rule "Advanced": advancedFields at components[2].value.advancedFields is not valid JSON; its field names were not read']);
  });

  it('never records {{issue.X}} for a system field name, even when a custom field shares the name; the list can be replaced', () => {
    const fields = [...EXPORT_FIELDS, { id: 'customfield_10099', name: 'Priority', clauseNames: ['cf[10099]'] }, { id: 'customfield_10098', name: 'fixVersions', clauseNames: [] }];
    const rule = {
      id: 11, name: 'System names', state: 'ENABLED', projects: [],
      trigger: { component: 'TRIGGER', type: 'jira.manual.trigger' },
      components: [{ component: 'ACTION', type: 'jira.issue.comment', value: { comment: '{{issue.Priority.name}} {{issue.fixVersions}} {{issue.Severity}}' } }],
    };
    expect(parseAutomationExport([rule], fields).refs.map(brief)).toEqual(['11 action jira.issue.comment components[0].value.comment NAME customfield_10050 {{issue.Severity}}']);
    // the built-in list can be replaced by the site's own (or emptied)
    expect(parseAutomationExport([rule], fields, []).refs.map((x) => x.asWritten)).toEqual(['{{issue.Priority.name}}', '{{issue.fixVersions}}', '{{issue.Severity}}']);
    expect(parseAutomationExport([rule], fields, ['severity']).refs.map((x) => x.asWritten)).toEqual(['{{issue.Priority.name}}', '{{issue.fixVersions}}']);
  });

  it('does not treat selectedFieldType as a field selector', () => {
    const rule = {
      id: 12, name: 'Selector', state: 'ENABLED', projects: [],
      trigger: { component: 'TRIGGER', type: 'jira.manual.trigger' },
      components: [{ component: 'CONDITION', type: 'jira.issue.condition', value: { selectedField: { type: 'ID', value: 'customfield_10050' }, selectedFieldType: 'severity', comparison: 'EQUALS' } }],
    };
    expect(parseAutomationExport([rule], EXPORT_FIELDS).refs.map(brief)).toEqual(['12 condition jira.issue.condition components[0].value.selectedField.value ID customfield_10050 customfield_10050']);
  });

  it('reads the rule scope from ruleScope.resources project ARIs as well as from projects[]', () => {
    const base = { state: 'ENABLED', trigger: { component: 'TRIGGER', type: 'jira.manual.trigger' }, components: [{ component: 'ACTION', type: 'jira.issue.comment', value: { comment: '{{issue.Severity}}' } }] };
    const rules = [
      { ...base, id: 13, name: 'ARI only', ruleScope: { resources: ['ari:cloud:jira:c0ffee-cafe-4000-8000-000000000001:project/10001', 'ari:cloud:jira::site/c0ffee'] } },
      { ...base, id: 14, name: 'Both', projects: [{ projectId: P.ITS }], ruleScope: { resources: [`ari:cloud:jira:c0ffee:project/${P.ITS}`, `ari:cloud:jira:c0ffee:project/${P.PAPI}`] } },
      { ...base, id: 15, name: 'Global', ruleScope: { resources: ['ari:cloud:jira::site/c0ffee'] } },
    ];
    const r = parseAutomationExport(rules, EXPORT_FIELDS);
    expect(r.refs.map((x) => `${x.ruleId}: ${x.projectIds.join(',')}`)).toEqual(['13: 10001', `14: ${P.ITS},${P.PAPI}`, '15: ']);
  });

  it('reads one rule in the automation REST shape ({ rule }, with uuid and ruleScopeARIs), as scripts/out/automation-rule.json holds it', () => {
    const rule = {
      name: 'Escalate S1 incidents', state: 'ENABLED', uuid: '01900000-0000-7000-8000-00000000a001',
      ruleScopeARIs: ['ari:cloud:jira:c0ffee00-0000-4000-8000-000000000042:project/10036'],
      trigger: { component: 'TRIGGER', type: 'jira.manual.trigger' },
      components: [{ component: 'ACTION', type: 'jira.issue.comment', value: { comment: '{{issue.Severity}}' } }],
    };
    const r = parseAutomationExport({ rule, connections: [] }, EXPORT_FIELDS);
    expect(r.warnings).toEqual([]);
    expect(r.ruleIds).toEqual(['01900000-0000-7000-8000-00000000a001']);
    expect(r.refs.map((x) => `${x.ruleId} ${x.ruleName}: ${x.projectIds.join(',')}`)).toEqual(['01900000-0000-7000-8000-00000000a001 Escalate S1 incidents: 10036']);
    // an id wins over the uuid when a rule has both
    expect(parseAutomationExport([{ ...rule, id: 77 }], EXPORT_FIELDS).ruleIds).toEqual(['77']);
  });
});
