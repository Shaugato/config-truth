// Make required x a post function on the field: one the crawl recorded as clearing the field (ruleSubType clearsField,
// src/crawl/rule-scan.ts) is said plainly; any other Update field post function keeps the "if it clears the field" hedge.
// Also: a fieldSchemes stage whose scheme list held no scheme names the field-configuration model.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { fieldModelOf } from '../../src/impact/field-model';
import { summaryFits } from '../../src/impact/summary';
import { SET_REQUIRED_CLEARING_POST_FUNCTION_VERDICT } from '../../src/impact/verdicts';
import { CLEARS_FIELD_SUBTYPE } from '../../src/crawl/rule-scan';
import { NO_FIELD_SCHEME_WARNING } from '../../src/crawl/field-schemes';
import { emptySnapshot, type Snapshot } from '../../src/model/types';
import { fixtureSnapshot } from '../../ui/src/fixture-snapshot';
import { QF, QS, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const REOPEN = `${WORKFLOW}/41`;
const required = { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true } as const;

/** The fixture with the Reopen post function given this rule type and subtype. */
function withReopen(ruleType: string, ruleSubType: string | null): Snapshot {
  const s = fs();
  const ref = s.workflowRuleRefs.find((r) => r.workflowId === WORKFLOW && r.transitionId === '41' && r.ruleKind === 'postFunction');
  if (!ref) throw new Error('fixture has no Reopen post function');
  ref.ruleType = ruleType;
  ref.ruleSubType = ruleSubType;
  return s;
}

describe('make required x a post function the crawl recorded as clearing the field', () => {
  it('the Reopen row says the post function clears the field and what follows, still MAY_CHANGE F-26 (the transition was not run)', () => {
    const row = items(impactOf(fs(), QF.severity, required), 'workflows').find((i) => i.objectId === REOPEN);
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26', projectKeys: ['ITS'] });
    expect(row?.consequence).toContain('has a post function that clears "Severity" (it sets the field to empty; the transition was not run)');
    expect(row?.consequence).not.toContain('if it clears');
    expect(row?.consequence).not.toContain('not recorded');
    expect(row?.summary).toBe('The post function on Reopen clears Severity, which the issues it moves now require');
  });

  it('a post function whose value was not recorded keeps the hedge', () => {
    const row = items(impactOf(withReopen('system:update-field', null), QF.severity, required), 'workflows').find((i) => i.objectId === REOPEN);
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    expect(row?.consequence).toContain('(the value it sets is not recorded, and the transition was not run): if it clears the field');
    expect(row?.summary.startsWith('If the post function on Reopen clears Severity')).toBe(true);
  });

  it('the older ClearFieldValuePostFunction gets the row too (it is not an Update field rule type)', () => {
    const row = items(impactOf(withReopen('ClearFieldValuePostFunction', CLEARS_FIELD_SUBTYPE), QF.severity, required), 'workflows')
      .find((i) => i.objectId === REOPEN);
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    expect(row?.consequence).toContain('has a post function that clears "Severity"');
    expect(row?.what).toContain('Post function "Clear field value" on transition "Reopen"');
  });

  it('every summary fits, also for long names and a work-type limit, and never claims every issue when only some work types change', () => {
    const long = 'A very long field name that goes on and on past any summary length';
    for (const [t, f, what] of [['Reopen', 'Severity', 'issues'], ['Reopen', 'Severity', '"Bug" issues'], ['Reopen', long, 'issues'], [long, long, '"Bug" or "Task" issues']] as const) {
      const s = SET_REQUIRED_CLEARING_POST_FUNCTION_VERDICT.summary(t, f, what);
      expect(summaryFits(s), s).toBe(true);
      if (what !== 'issues') expect(s.includes(what) || s.includes('some issues'), s).toBe(true);
    }
  });

  it('the page fixture records the Reopen post function as clearing Severity, as the crawl does on the test site', () => {
    const ref = fixtureSnapshot().workflowRuleRefs.find((r) => r.transitionName === 'Reopen' && r.ruleKind === 'postFunction');
    expect(ref?.ruleSubType).toBe(CLEARS_FIELD_SUBTYPE);
  });
});

describe('fieldModelOf on a fieldSchemes stage whose scheme list held no scheme', () => {
  it('names the field-configuration model; a failed stage stays unknown', () => {
    const s = emptySnapshot('run', 'https://example.atlassian.net');
    s.stages.fieldSchemes = { ...s.stages.fieldSchemes, status: 'skipped', warnings: [NO_FIELD_SCHEME_WARNING] };
    expect(fieldModelOf(s)).toBe('fieldConfigurations');
    s.stages.fieldSchemes = { ...s.stages.fieldSchemes, status: 'failed', warnings: [NO_FIELD_SCHEME_WARNING] };
    expect(fieldModelOf(s)).toBe('unknown');
  });
});
