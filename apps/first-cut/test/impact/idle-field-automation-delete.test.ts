// Delete x an automation rule that uses a field no field scheme a live project uses holds. Jira already refuses to set
// such a field on edit and create ("cannot be set"), issue reads leave its values out, and JQL validation already
// reports it unknown (docs/jira-behaviour-evidence.md E3, E2d), so a trigger watching it may already not fire and the
// delete was not tested on a rule: the row is MAY_CHANGE, never "the rule stops running", and it is not counted as
// broken. When the crawl could not tell whether Jira makes the field available in a company-managed project anyway
// (fieldsMaybeUnknownToJql), the row says both cases, as the JQL rows do. A field a used scheme holds keeps BREAKS.
import { describe, expect, it } from 'vitest';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { UNSETTLED_JQL_LEAD } from '../../src/impact/unsettled-jql';
import { IDLE_UNSEEN_DOUBT } from '../../src/impact/verdicts';
import type { Snapshot } from '../../src/model/types';
import { QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const LEGACY = 'customfield_10300';
const RULE = 'c2a1d3e5-0000-4000-8000-000000000002';
const NOWHERE = 'fieldSchemes: 1 custom field is in no field scheme and is available in no company-managed project: Legacy region (customfield_10300)';
const UNSETTLED = 'fieldSchemes: 1 custom field is in no field scheme: Legacy region (customfield_10300)';

/** "Legacy region" in no field scheme, and the rule "Route EMEA work" (APPS): a field-changed trigger and a JQL condition on it. */
function withRule(warning: string, trigger = true): Snapshot {
  const s = fs();
  s.fields.push({
    id: LEGACY, name: 'Legacy region', typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:select', schemaType: 'option', schemaItems: null,
    searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:multiselectsearcher', isLocked: false, lastUsedType: 'NO_INFORMATION', lastUsedAt: null,
    screensCount: 0, contextsCount: 1, description: null, clauseNames: ['cf[10300]', 'Legacy region'],
  });
  if (trigger) s.automation!.refs.push({ ruleId: RULE, ruleName: 'Route EMEA work', state: 'ENABLED', componentKind: 'trigger', componentType: 'jira.issue.field.changed', fieldId: LEGACY, form: 'ID', asWritten: LEGACY, path: 'trigger.value.fields[0]', projectIds: [QP.APPS] });
  s.automation!.refs.push({ ruleId: RULE, ruleName: 'Route EMEA work', state: 'ENABLED', componentKind: 'condition', componentType: 'jira.jql.condition', fieldId: LEGACY, form: 'NAME', asWritten: '"Legacy region"', path: 'components[0].value', projectIds: [QP.APPS] });
  s.stages.fieldSchemes.warnings.push(warning);
  return s;
}

const ruleRow = (r: ImpactReport): ImpactItem => all(r).find((i) => i.objectKind === 'automationRule' && i.objectId === RULE)!;

describe('delete of a field in no field scheme a live project uses x an automation rule on it', () => {
  it('a trigger on it: MAY_CHANGE F-07, the rule may already not run, the delete was not tested; nothing counted as broken by it', () => {
    const r = impactOf(withRule(NOWHERE), LEGACY, { kind: 'delete' });
    const rule = ruleRow(r);
    expect(rule).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-07' });
    expect(rule.consequence).toBe('No field scheme a live project uses holds the field, so Jira already refuses to set it on edit and create, issue reads already leave its values out, and JQL already does not know it: its trigger "jira.issue.field.changed" watches it, so the rule may already not run; its condition "jira.jql.condition" at components[0].value refers to it, so that part may already fail or behave differently; what the delete changes for the rule was not tested (an automation rule was not run)');
    expect(rule.consequence).not.toContain('stops running');
    expect(rule.summary).toBe('Its trigger may already not fire, what the delete changes was not tested');
    expect(summaryFits(rule.summary)).toBe(true);
    // the data row is the only break: the values leave for good after 60 days
    expect(all(r).filter((i) => i.effect === 'BREAKS').map((i) => i.area)).toEqual(['data']);
    expect(r.headline).toMatch(/breaks 1 thing\b/);
  });

  it('no trigger: MAY_CHANGE F-08, its parts may already fail', () => {
    const rule = ruleRow(impactOf(withRule(NOWHERE, false), LEGACY, { kind: 'delete' }));
    expect(rule).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-08', summary: 'Its parts may already fail, what the delete changes was not tested' });
  });

  it('a live project the app cannot see uses a field scheme: the row adds the doubt', () => {
    const s = withRule('fieldSchemes: 1 custom field is in no field scheme and is available in no company-managed project the app can see: Legacy region (customfield_10300)');
    s.stages.fieldSchemes.warnings.unshift(unseenProjectWarning({ id: QS.apps, name: 'Quillbrook Apps field scheme' }, '10099', 'HIDDEN'));
    const rule = ruleRow(impactOf(s, LEGACY, { kind: 'delete' }));
    expect(rule.effect).toBe('MAY_CHANGE');
    expect(rule.consequence.endsWith(`; ${IDLE_UNSEEN_DOUBT}`)).toBe(true);
  });
});

describe('delete of a field whose availability the crawl could not settle x an automation rule on it', () => {
  const r = impactOf(withRule(UNSETTLED), LEGACY, { kind: 'delete' });

  it('the rule row says both cases, MAY_CHANGE, and the headline counts no break from it', () => {
    const rule = ruleRow(r);
    expect(rule).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-07', summary: 'The rule may stop running once Legacy region is deleted (availability not known)' });
    expect(rule.consequence.startsWith(`${UNSETTLED_JQL_LEAD}; if it does, its trigger "jira.issue.field.changed" watches a field that no longer exists, so the rule stops running`)).toBe(true);
    expect(rule.consequence.endsWith('; if no project has it, Jira already refuses to set the field on edit and create and JQL already does not know it, so the rule may already not run, and what the delete changes for the rule was not tested')).toBe(true);
    expect(summaryFits(rule.summary)).toBe(true);
    expect(all(r).filter((i) => i.effect === 'BREAKS')).toEqual([]);
    expect(r.headline).not.toMatch(/breaks [1-9]/);
  });

  it('no trigger: its summary says a part may fail', () => {
    const rule = ruleRow(impactOf(withRule(UNSETTLED, false), LEGACY, { kind: 'delete' }));
    expect(rule).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-08', summary: 'A part of the rule may fail once Legacy region is deleted (availability not known)' });
  });
});

describe('a field a used field scheme holds keeps the ordinary row', () => {
  it('Severity\'s rule still BREAKS: the rule stops running', () => {
    const r = impactOf(fs(), 'customfield_10114', { kind: 'delete' });
    const rules = all(r).filter((i) => i.area === 'automation');
    expect(rules.length).toBeGreaterThan(0);
    expect(rules.every((i) => i.effect === 'BREAKS')).toBe(true);
  });
});
