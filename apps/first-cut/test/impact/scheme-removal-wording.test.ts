// removeFromFieldScheme wording: an automation rule outside R is said to be scoped to projects the app cannot see only
// for those that are (and that the fieldSchemes stage warned use S), and the scheme row's summary keeps the work types
// a change names when the field stays on others of S.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, QS, RULE, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const schemeRow = (r: ImpactReport): ImpactItem => all(r).find((i) => i.area === 'fieldSchemes' && i.objectKind === 'fieldScheme')!;

/** APPS is not visible to the app; the fieldSchemes stage warned it uses scheme 36, the only scheme left holding Severity. */
function appsHidden(): Snapshot {
  const s = fs();
  s.projects = s.projects.filter((p) => p.id !== QP.APPS);
  s.fieldSchemes = s.fieldSchemes.map((x) => ({ ...x, projectIds: x.projectIds.filter((p) => p !== QP.APPS), fieldIds: x.id === QS.its ? x.fieldIds.filter((f) => f !== QF.severity) : x.fieldIds }));
  s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.apps, name: 'Quillbrook Apps field scheme' }, QP.APPS, 'APPS')];
  return s;
}

describe('removeFromFieldScheme: a rule scoped outside R, once S may be the last scheme holding the field', () => {
  it('a rule scoped to PDASH (seen, on S, without the field\'s work types) is outside the projects that lose the field', () => {
    const s = fs();
    s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === QS.apps ? { ...x, fieldIds: x.fieldIds.filter((f) => f !== QF.storyPoints) } : x));
    s.fieldSchemeItems = s.fieldSchemeItems.filter((i) => !(i.schemeId === QS.apps && i.fieldId === QF.storyPoints));
    s.automation!.refs.push({ ruleId: 'r2', ruleName: 'Points check', state: 'ENABLED', fieldId: QF.storyPoints, projectIds: [QP.PDASH], componentKind: 'condition', componentType: 'jira.jql.condition', form: 'NAME', asWritten: '"Story Points"', path: 'components[0].value' });
    s.automation!.ruleIds.push('r2');
    const item = all(impactOf(s, QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme })).find((i) => i.objectId === 'r2')!;
    expect(item.effect).toBe('MAY_CHANGE');
    expect(item.consequence.startsWith('The rule is scoped to PDASH, outside the projects that lose the field, but ')).toBe(true);
    expect(item.consequence).not.toContain('which the app cannot see');
  });

  it('a rule scoped to ITS (seen) and APPS (not seen, warned on S) names each for what it is', () => {
    const s = appsHidden();
    s.automation!.refs = s.automation!.refs.map((x) => ({ ...x, projectIds: [QP.ITS, QP.APPS] }));
    const item = all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps })).find((i) => i.objectId === RULE)!;
    expect(item.consequence.startsWith('The rule is scoped to ITS, outside the projects that lose the field, and to APPS, which the app cannot see (see Not covered), so what else changes for it in APPS is not known, but ')).toBe(true);
  });

  it('a rule scoped only to APPS (not seen, warned on S) keeps the sentence for a project the app cannot see', () => {
    const s = appsHidden();
    s.automation!.refs = s.automation!.refs.map((x) => ({ ...x, projectIds: [QP.APPS] }));
    const item = all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps })).find((i) => i.objectId === RULE)!;
    expect(item.consequence.startsWith('The rule is scoped to APPS, which the app cannot see (see Not covered), so what else changes for it there is not known, but ')).toBe(true);
  });

  it('README row says so', () => {
    expect(read('README.md')).toContain('"The rule is scoped to ITS, outside the projects that lose the field, and to APPS, which the app cannot see (see Not covered), so what else changes for it in APPS is not known, but ..."');
  });
});

describe('removeFromFieldScheme with work types named, no project the app can see has them: the scheme row\'s summary', () => {
  it('ITS has no Bug: the summary names "Bug" issues, as the sentence does', () => {
    const row = schemeRow(impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.bug] }));
    expect(row.consequence.startsWith('The field leaves "Jira Service Management Field Configuration Scheme for Space ITS" for "Bug" issues; ')).toBe(true);
    expect(row.summary).toBe('The field leaves the scheme for "Bug" issues, nothing else changes');
  });

  it('only a project the app cannot see uses S: the summary keeps the work types and fits', () => {
    const row = schemeRow(impactOf(appsHidden(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug] }));
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.summary).toBe('The field leaves for "Bug" issues, unknown effect on projects the app cannot see');
    expect(summaryFits(row.summary)).toBe(true);
  });

  it('a scheme-wide removal keeps "The field leaves the scheme"', () => {
    const row = schemeRow(impactOf(appsHidden(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }));
    expect(row.summary).toBe('The field leaves the scheme, its effect on projects the app cannot see is not known');
  });
});
