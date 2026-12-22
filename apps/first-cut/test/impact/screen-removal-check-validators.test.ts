// removeFromScreen x a validator on the field other than a required-field one, on a transition whose own screen loses
// the field. A "Field changed" validator passes only when the field is changed during the transition (Jira's REST docs
// for system:validate-field-value, ruleType fieldChanged); with the field off the transition's screen, Jira's screens
// give no way to change it there, so the transition is expected to refuse every issue (not tested). Any other check (a
// pattern, a single value, a date comparison) can no longer be fixed on the transition's screen.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, QSCREEN, WORKFLOW, quillbrookFieldSchemesSnapshot } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const startWork = (r: ImpactReport): ImpactItem | undefined => all(r).find((i) => i.objectKind === 'transition' && i.objectId === `${WORKFLOW}/21`);

/** The fixture with Start work's validator on Severity turned into another validate-field-value rule type. */
function withStartWorkRule(ruleSubType: string): Snapshot {
  const s = quillbrookFieldSchemesSnapshot();
  s.workflowRuleRefs = s.workflowRuleRefs.map((r) => (r.transitionId === '21' ? { ...r, ruleSubType, path: 'parameters.fieldKey', ignoreContext: null } : r));
  return s;
}

const removeIncident = { kind: 'removeFromScreen', screenId: QSCREEN.incident } as const;

describe('removeFromScreen x a "Field changed" validator on a transition whose screen loses the field', () => {
  it('Start work gets a MAY_CHANGE F-30 row: every issue is expected to be refused, except exempt groups (not tested)', () => {
    const r = impactOf(withStartWorkRule('fieldChanged'), QF.severity, removeIncident);
    const t = startWork(r)!;
    expect(t).toBeDefined();
    expect(t).toMatchObject({ area: 'workflows', effect: 'MAY_CHANGE', rule: 'F-30', projectKeys: ['APPS', 'ITS'] });
    expect(t.consequence).toBe("Transition \"Start work\" requires \"Severity\" to be changed during the transition in APPS, ITS; with the field off its screen, Jira's screens give no way to change it there, so the transition is expected to be refused for every issue, except for groups exempt from the validator (documented, not tested; whether a REST transition can still set the field was not tested either)");
    expect(t.summary).toBe('Start work may refuse every issue once Severity leaves its screen (not tested)');
    expect(summaryFits(t.summary)).toBe(true);
    expect(r.headline).toContain('may change');
  });

  it('a project where the field is not available is not named', () => {
    // ITS's field scheme loses Severity: the screen never showed it there
    const s = withStartWorkRule('fieldChanged');
    s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === '35' ? { ...x, fieldIds: x.fieldIds.filter((f) => f !== QF.severity) } : x));
    const t = startWork(impactOf(s, QF.severity, removeIncident))!;
    expect(t.projectKeys).toEqual(['APPS']);
    expect(t.consequence).toContain('during the transition in APPS;');
  });

  it('no row when the transition shows another screen', () => {
    const s = withStartWorkRule('fieldChanged');
    s.workflowRuleRefs = s.workflowRuleRefs.map((r) => (r.transitionId === '21' ? { ...r, transitionScreenId: '99999' } : r));
    expect(startWork(impactOf(s, QF.severity, removeIncident))).toBeUndefined();
  });

  it('a legacy FieldChangedValidator is read the same way', () => {
    const s = quillbrookFieldSchemesSnapshot();
    s.workflowRuleRefs = s.workflowRuleRefs.map((r) => (r.transitionId === '21' ? { ...r, ruleType: 'FieldChangedValidator', ruleSubType: null } : r));
    expect(startWork(impactOf(s, QF.severity, removeIncident))!.summary).toBe('Start work may refuse every issue once Severity leaves its screen (not tested)');
  });
});

describe('removeFromScreen x a pattern, single-value or date validator on a transition whose screen loses the field', () => {
  it('issues whose value fails the check can no longer fix it on the transition screen; a REST edit still can', () => {
    const t = startWork(impactOf(withStartWorkRule('fieldMatchesRegularExpression'), QF.severity, removeIncident))!;
    expect(t).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-30', projectKeys: ['APPS', 'ITS'] });
    expect(t.consequence).toBe("Transition \"Start work\" checks \"Severity\" with its \"Field matches a pattern\" validator in APPS, ITS; with the field off the transition's screen, issues whose value fails the check can no longer fix it there (not tested); a REST edit can still set it first in APPS (Jira accepted a REST edit of a field on no screen that the project's field scheme required), and may in ITS (not tested for a field the project's field scheme leaves optional)");
    expect(t.summary).toBe('Issues failing the check on Start work can no longer fix Severity on its screen');
    expect(summaryFits(t.summary)).toBe(true);
  });

  it('another edit screen of the project that holds the field is named as the place to fix it first', () => {
    const s = withStartWorkRule('fieldHasSingleValue');
    s.screens = [...s.screens, { id: '10099', name: 'ITS edit screen', description: '' }];
    s.screenFieldUses = [...s.screenFieldUses, { fieldId: QF.severity, screenId: '10099' }];
    s.screenSchemes = [...s.screenSchemes, { id: '10098', name: 'ITS edit scheme', screens: { default: '10099', create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10097'] }];
    s.issueTypeScreenSchemes = [...s.issueTypeScreenSchemes, { id: '10097', name: 'ITS extra', projectIds: [QP.ITS] }];
    const t = startWork(impactOf(s, QF.severity, removeIncident))!;
    expect(t.consequence).toContain('in ITS another edit screen ("ITS edit screen") still holds it, so a value can be fixed there first');
  });
});
