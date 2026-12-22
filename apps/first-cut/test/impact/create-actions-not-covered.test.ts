// Making a field required in a field scheme, with no automation export imported: the Not covered line on automation
// Create issue actions. The evidence is a REST create without the required field, which Jira refused
// (docs/jira-behaviour-evidence.md, E5); no automation rule was run, so the line says such an action is expected to
// fail, and why, instead of stating it as observed.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { CREATE_ACTIONS_LINE } from '../../src/impact/text';
import { QF, QS, WT, quillbrookFieldSchemesSnapshot } from './fixtures-fs';

const LINE = 'Automation Create issue actions that do not set the field: not read (such an action is expected to fail once the field is required: Jira refused a REST create without a required field, and an automation rule was not run)';

describe('the automation Create issue actions line on a make-required report', () => {
  it('is hedged to the evidence: expected to fail, a REST create was refused, no rule was run', () => {
    expect(CREATE_ACTIONS_LINE).toBe(LINE);
    expect(CREATE_ACTIONS_LINE).not.toContain('they fail once');
  });

  it('is the line a whole-scheme and a work-type-scoped make-required report carry', () => {
    for (const workTypeIds of [undefined, [WT.submitRequest]]) {
      const r = impactOf(quillbrookFieldSchemesSnapshot(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, ...(workTypeIds === undefined ? {} : { workTypeIds }) });
      expect(r.notCovered).toContain(LINE);
      expect(r.notCovered.some((l) => l.includes('(they fail once it is required)'))).toBe(false);
    }
  });
});
