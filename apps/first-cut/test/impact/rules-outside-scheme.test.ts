// removeFromFieldScheme when S is (or may be) the last field scheme with a live project holding the field: JQL
// validation then reports the field unknown everywhere [E3], so an automation rule whose JQL component names it gets an
// item even when the rule runs outside the projects that lose the field.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, QS, RULE, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const rule = (r: ImpactReport): ImpactItem | undefined => items(r, 'automation').find((i) => i.objectId === RULE);
const remove36 = (s: Snapshot): ImpactReport => impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });

/** Severity only on the Apps field scheme (36); "Escalate S1 incidents" scoped to `projectIds`. */
function lastOn36(projectIds: string[]): Snapshot {
  const s = fs();
  s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === QS.its ? { ...x, fieldIds: x.fieldIds.filter((f) => f !== QF.severity) } : x));
  s.automation!.refs = s.automation!.refs.map((x) => ({ ...x, projectIds }));
  return s;
}

describe('removeFromFieldScheme (last scheme): a rule with a JQL condition, scoped outside R', () => {
  it('scoped to ITS: MAY_CHANGE F-29, keyed ITS, saying its JQL names a field JQL no longer knows', () => {
    const r = remove36(lastOn36([QP.ITS]));
    const row = rule(r)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29', projectKeys: ['ITS'] });
    expect(row.consequence).toBe('The rule is scoped to ITS, outside the projects that lose the field, but its condition "jira.jql.condition" names a field unknown to JQL once no field scheme with a live project holds it (Jira\'s JQL validation reports "Field \'Severity\' does not exist or you do not have permission to view it."); what the rule does then was not tested (an automation rule was not run)');
    expect(row.summary).toBe('Its JQL names a field JQL no longer knows (the rule was not run)');
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });

  it('a scheme no live project uses is not the last one: no item, even for a global rule', () => {
    const s = lastOn36([]);
    s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === QS.apps ? { ...x, projectIds: [] } : x));
    expect(rule(remove36(s))).toBeUndefined();
  });

  it('not settled (APPS is also listed on another scheme): the clause gives the reason and the summary says it is not settled', () => {
    const s = lastOn36([QP.ITS]);
    s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === QS.its ? { ...x, projectIds: [QP.ITS, QP.APPS] } : x));
    const row = rule(remove36(s))!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29', projectKeys: ['ITS'] });
    expect(row.consequence).toContain('(whether no such scheme is left is unknown: APPS is listed on more than one field scheme');
    expect(row.summary).toBe('Its JQL may name a field JQL no longer knows (not settled)');
  });

  it('scoped only to a project that is not live: no item', () => {
    expect(rule(remove36(lastOn36(['10777'])))).toBeUndefined();
  });

  it('the control: another live scheme still holds the field, so a rule outside R gets no item', () => {
    const s = fs();
    s.automation!.refs = s.automation!.refs.map((x) => ({ ...x, projectIds: [QP.ITS] }));
    expect(rule(remove36(s))).toBeUndefined();
  });

  it('README rows say so', () => {
    const readme = read('README.md');
    expect(readme).toContain('a rule scoped to projects outside R (or a global rule while no project the app can see is in R) whose JQL condition or lookup names the field gets an item too');
    expect(readme).toContain('an automation rule whose JQL component names the field gets the automation row for rules outside R (below)');
  });
});
