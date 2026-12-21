// A field that no field scheme a live project uses holds, whose availability outside the field schemes the crawl could
// not settle (SnapshotIndex.availabilityUnplaced 'unsettled': the availability reads hit their cap or were refused, or a
// warning only counted it). If Jira makes it available in some company-managed project, as it does for some product
// fields, JQL knows it and a delete or rename makes validation fail at once [E4, E1]; if no project has it, JQL already
// does not know it [E3, E2d]. Its JQL, board and automation JQL rows say both cases, MAY_CHANGE, so the headline never
// counts a break the evidence does not show. A field the crawl found Jira lists ('listed') keeps the ordinary BREAKS.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { fieldsMaybeUnknownToJql, fieldsUnknownToJql } from '../../src/impact/jql-scope';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { UNSETTLED_JQL_LEAD } from '../../src/impact/unsettled-jql';
import type { Snapshot } from '../../src/model/types';
import { QP, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const ORPHAN = 'customfield_10300';
const RULE2 = 'b1f0c2d4-0000-4000-8000-000000000001';
const CAPPED = 'fieldSchemes: 4 custom fields are in no field scheme: Old team (customfield_10301), Old squad (customfield_10302), Old tier (customfield_10303), and 1 more';
const LISTED = 'fieldSchemes: 1 custom field is in no field scheme that a project uses, yet Jira lists it as available in a company-managed project (Jira makes some product fields available outside field schemes): Legacy region (customfield_10300)';
const NOWHERE = 'fieldSchemes: 1 custom field is in no field scheme and is available in no company-managed project: Legacy region (customfield_10300)';

/** The orphan "Legacy region", named by a filter, a board built on it and an automation JQL condition. */
function withOrphan(warning: string): Snapshot {
  const s = fs();
  s.fields.push({
    id: ORPHAN, name: 'Legacy region', typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:select', schemaType: 'option', schemaItems: null,
    searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:multiselectsearcher', isLocked: false, lastUsedType: 'NO_INFORMATION', lastUsedAt: null,
    screensCount: 0, contextsCount: 1, description: null, clauseNames: ['cf[10300]', 'Legacy region'],
  });
  s.filters.push({ id: '10097', name: 'EMEA work', jql: '"Legacy region" = EMEA', sharing: 'private', sharedProjectIds: [], favouritedCount: 1, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10097', subId: null, fieldId: ORPHAN, form: 'NAME', asWritten: '"Legacy region"', place: 'where' });
  s.boards.push({ id: '96', name: 'EMEA board', type: 'kanban', filterId: '10097', projectKey: 'PAPI', projectId: QP.PAPI, projectIds: [], estimationFieldId: null, rankFieldId: null, quickFilters: [], subFilterJql: null });
  s.automation!.refs.push({ ruleId: RULE2, ruleName: 'Route EMEA requests', state: 'ENABLED', componentKind: 'condition', componentType: 'jira.jql.condition', fieldId: ORPHAN, form: 'NAME', asWritten: '"Legacy region"', path: 'components[0].value', projectIds: [] });
  s.stages.fieldSchemes.warnings.push(warning);
  return s;
}

const row = (r: ImpactReport, kind: ImpactItem['objectKind'], id: string): ImpactItem => all(r).find((i) => i.objectKind === kind && i.objectId === id)!;

describe('whether JQL knows the field is not known', () => {
  it('the field is in neither the unknown set nor left with the ordinary rows', () => {
    const ix = buildIndex(withOrphan(CAPPED));
    expect(fieldsUnknownToJql(ix)?.has(ORPHAN)).toBe(false);
    expect(fieldsMaybeUnknownToJql(ix)?.has(ORPHAN)).toBe(true);
  });

  it('delete: the filter and board rows are MAY_CHANGE and say both cases; the headline counts no JQL break', () => {
    const r = impactOf(withOrphan(CAPPED), ORPHAN, { kind: 'delete' });
    const f = row(r, 'filter', '10097');
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', summary: 'JQL may stop validating once Legacy region is in the trash (availability not known)' });
    expect(f.consequence).toBe(`${UNSETTLED_JQL_LEAD}; if it does, the filter's JQL names a field in the trash: Jira's JQL validation reports "Field 'Legacy region' does not exist or you do not have permission to view it."; search by that name returns no issues, so the filter and every board, dashboard gadget and subscription on it get none; restoring the field from the trash within 60 days repairs it; if no project has it, JQL already does not know it and its validation already reports that error, so the delete does not change validation, and what it returns may change once the field is in the trash (not tested for a field in no field scheme)`);
    const b = row(r, 'board', '96');
    expect(b.effect).toBe('MAY_CHANGE');
    expect(b.consequence.startsWith(`${UNSETTLED_JQL_LEAD}; if it does, the board's filter names a field in the trash`)).toBe(true);
    expect(b.consequence).toContain('what the board shows may change once the field is in the trash');
    expect(all(r).filter((i) => (i.area === 'jql' || i.area === 'boards') && i.effect === 'BREAKS')).toEqual([]);
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });

  it('rename: the filter, board and automation JQL rows are MAY_CHANGE and say both cases; nothing is counted as broken', () => {
    const r = impactOf(withOrphan(CAPPED), ORPHAN, { kind: 'rename', newName: 'Region' });
    const f = row(r, 'filter', '10097');
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-01', summary: 'JQL may stop validating the old name at once (availability not known)' });
    expect(f.consequence.startsWith(`${UNSETTLED_JQL_LEAD}; if it does, the JQL still says the old name`)).toBe(true);
    expect(f.consequence).toContain('if no project has it, JQL already does not know it and its validation already reports that error, so the rename changes nothing there now, but the JQL still says the old name');
    expect(row(r, 'board', '96')).toMatchObject({ effect: 'MAY_CHANGE', summary: "Its filter's JQL may stop validating the old name at once (availability not known)" });
    const rule = row(r, 'automationRule', RULE2);
    expect(rule).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-04', summary: 'Its JQL may stop validating the old name at once (availability not known)' });
    expect(rule.consequence).toContain(`${UNSETTLED_JQL_LEAD}; if it does, its condition "jira.jql.condition" still says the old name`);
    expect(r.headline).toContain('breaks nothing the crawl can see');
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });
});

describe('other availability answers keep their rows', () => {
  it("'listed' (Jira lists it in a company-managed project): JQL knows it, the ordinary BREAKS rows", () => {
    const s = withOrphan(LISTED);
    expect(row(impactOf(s, ORPHAN, { kind: 'delete' }), 'filter', '10097')).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(row(impactOf(s, ORPHAN, { kind: 'rename', newName: 'Region' }), 'filter', '10097')).toMatchObject({ effect: 'BREAKS', rule: 'F-01' });
    expect(row(impactOf(s, ORPHAN, { kind: 'rename', newName: 'Region' }), 'automationRule', RULE2).effect).toBe('BREAKS');
  });

  it('available in no company-managed project (a complete check): the idle rows, never the two-case sentence', () => {
    const r = impactOf(withOrphan(NOWHERE), ORPHAN, { kind: 'delete' });
    const f = row(r, 'filter', '10097');
    expect(f.effect).toBe('MAY_CHANGE');
    expect(f.consequence.startsWith('No field scheme a live project uses holds the field, so JQL already does not know it')).toBe(true);
    expect(f.consequence).not.toContain(UNSETTLED_JQL_LEAD);
  });

  it('a field a used scheme holds is never hedged (Severity)', () => {
    const r = impactOf(withOrphan(CAPPED), 'customfield_10114', { kind: 'delete' });
    expect(all(r).some((i) => i.consequence.includes(UNSETTLED_JQL_LEAD))).toBe(false);
  });
});
