// An automation rule scoped only to a project id the app did not record. Where nothing tells a deleted project from one
// the app cannot browse (a field-configuration site, or a fieldSchemes stage that did not finish or did not keep all its
// warnings), the rule's own row is said as holding if that project is live, as workflow rows are; only an id known not
// to be live (a finished fieldSchemes stage that kept every warning) gives "none of them a live project".
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { F, quillbrookSnapshot } from '../fixtures/snapshot';
import { QF, QS, RULE, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const HIDDEN = '10777';

/** Rule 101 "Escalate Sev-1 incidents" of the field-configuration fixture, scoped only to project 10777. */
function rule101Unseen(): Snapshot {
  const s = quillbrookSnapshot();
  s.automation!.refs = s.automation!.refs.map((r) => (r.ruleId === '101' ? { ...r, projectIds: [HIDDEN] } : r));
  return s;
}

/** The field-schemes fixture's rule scoped only to project 10777, with Severity held by scheme 36 alone. */
function schemesRuleUnseen(warnings: string[]): Snapshot {
  const s = fs();
  s.automation!.refs = s.automation!.refs.map((r) => (r.ruleId === RULE ? { ...r, projectIds: [HIDDEN] } : r));
  s.fieldSchemes = s.fieldSchemes.map((f) => (f.id === QS.its ? { ...f, fieldIds: f.fieldIds.filter((id) => id !== QF.severity) } : f));
  s.stages.fieldSchemes.warnings = warnings;
  return s;
}

describe('field-configuration site: a rule scoped only to an unrecorded project', () => {
  it('delete: MAY_CHANGE, its own sentence said as holding if project 10777 is live, naming and counting no project', () => {
    const r = impactOf(rule101Unseen(), F.severity, { kind: 'delete' });
    const row = all(r).find((i) => i.objectId === '101')!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-07', projectKeys: [] });
    expect(row.consequence).toMatch(/^If project 10777 is live, its trigger "jira\.issue\.field\.changed" watches a field that no longer exists, so the rule stops running/);
    expect(row.consequence).toContain('; the rule is scoped only to project 10777, which the app cannot see: it may be deleted or archived, or the app may lack Browse permission there, so whether it is live is not known');
    expect(row.consequence).not.toContain('none of them a live project');
    // its whole scope is that id, so the "what" says it is scoped to it, not "also" scoped (the consequence says "only")
    expect(row.what).toContain('; it is scoped to project 10777, which the app cannot see');
    expect(row.what).not.toContain('also scoped');
    expect(summaryFits(row.summary)).toBe(true);
    expect(row.summary).toBe('If project 10777 is live, the rule stops running: its trigger watches a deleted field');
  });

  it('rename: the rule\'s own row (BREAKS by name) becomes MAY_CHANGE "if project 10777 is live"', () => {
    const row = all(impactOf(rule101Unseen(), F.severity, { kind: 'rename', newName: 'Impact level' })).find((i) => i.objectId === '101')!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', projectKeys: [] });
    expect(row.consequence.startsWith('If project 10777 is live, ')).toBe(true);
    expect(row.consequence).not.toContain('none of them a live project');
  });

  it('a scope that also holds a project the app can see keeps the plain row and notes the unseen id', () => {
    const s = quillbrookSnapshot();
    s.automation!.refs = s.automation!.refs.map((r) => (r.ruleId === '101' ? { ...r, projectIds: [r.projectIds[0]!, HIDDEN] } : r));
    const row = all(impactOf(s, F.severity, { kind: 'delete' })).find((i) => i.objectId === '101')!;
    expect(row).toMatchObject({ effect: 'BREAKS', projectKeys: ['ITS'] });
    expect(row.what).toContain('it is also scoped to project 10777, which the app cannot see');
  });
});

describe('field-schemes site', () => {
  it('a finished fieldSchemes stage that kept every warning: the id is not live, NONE "none of them a live project"', () => {
    const row = all(impactOf(schemesRuleUnseen([]), QF.severity, { kind: 'delete' })).find((i) => i.objectId === RULE)!;
    expect(row).toMatchObject({ effect: 'NONE' });
    expect(row.consequence).toContain('none of them a live project');
  });

  it('a fieldSchemes stage that dropped warnings: delete is said as holding if the project is live', () => {
    const row = all(impactOf(schemesRuleUnseen(['… and 4 more warnings not kept']), QF.severity, { kind: 'delete' })).find((i) => i.objectId === RULE)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', projectKeys: [] });
    expect(row.consequence.startsWith('If project 10777 is live, ')).toBe(true);
  });

  it('removeFromFieldScheme from the last scheme holding the field, dropped warnings: the JQL condition row, said as holding if the project is live', () => {
    const r = impactOf(schemesRuleUnseen(['… and 4 more warnings not kept']), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const row = all(r).find((i) => i.objectId === RULE)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29', projectKeys: [] });
    expect(row.consequence).toMatch(/^If project 10777 is live, whether it uses "Quillbrook Apps field scheme" is not known, but its condition "jira\.jql\.condition" names a field unknown to JQL/);
    expect(row.consequence).toContain('which the app cannot see: it may be deleted or archived, or the app may lack Browse permission there');
    expect(row.consequence).not.toContain('The rule is scoped to , outside');
    expect(summaryFits(row.summary)).toBe(true);
  });
});
