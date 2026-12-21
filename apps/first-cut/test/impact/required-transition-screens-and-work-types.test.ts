// Making a field required in a field scheme: the stored-values row says a transition screen asks for a value where
// no edit screen does (never "nothing on Jira's screens asks" while one holds the field), and, limited to some work
// types, names them in its sentence and summary, as the post-function row's edit clause does.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import type { WorkflowRecWithScreens } from '../../src/crawl/transition-screens';
import { QF, QS, QSCREEN, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const data = (r: ImpactReport): ImpactItem => all(r).find((i) => i.area === 'data' && i.rule === 'F-26')!;

/** "Triage screen" (no screen scheme uses it) holds `field`; transition Triage of the incident workflow shows it. */
function triage(field: string): Snapshot {
  const s = fs();
  s.screens = [...s.screens, { id: '99901', name: 'Triage screen', description: '' }];
  s.screenFieldUses.push({ fieldId: field, screenId: '99901' });
  s.workflows = s.workflows.map((w): WorkflowRecWithScreens => (w.id === WORKFLOW
    ? { ...w, transitionScreens: [
      { transitionId: '21', transitionName: 'Start work', toStatusName: 'In Progress', screenId: QSCREEN.incident },
      { transitionId: '51', transitionName: 'Triage', toStatusName: 'Triaged', screenId: '99901' }], projectsRead: true }
    : { ...w, transitionScreens: [], projectsRead: true }));
  return s;
}

describe('setRequired(true): a project whose only screen holding the field is a transition screen', () => {
  it('Effort points required in scheme 35 (ITS): the data row names transition Triage, never "nothing on Jira\'s screens asks"', () => {
    const r = impactOf(triage(QF.effortPoints), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const d = data(r);
    expect(d.consequence).toContain('no edit screen in ITS shows the field, but the screen of transition "Triage" does, so completing it there is expected to ask for a value (see its row)');
    expect(d.consequence).not.toContain("nothing on Jira's screens asks");
    expect(d.summary).toBe('Issues without a value in ITS: only transition screens are expected to ask for one');
    expect(summaryFits(d.summary)).toBe(true);
  });

  it('without the transition screen the old sentence stays', () => {
    const r = impactOf(fs(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    expect(data(r).consequence).toContain("no edit screen in ITS shows the field, so nothing on Jira's screens asks for a value there");
  });
});

describe('setRequired(true) with W: the data row names the work types', () => {
  it('Customer impact required for "Bug" in scheme 36 (APPS)', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true, workTypeIds: [WT.bug] });
    const d = data(r);
    expect(d.consequence).toBe('Existing "Bug" issues without a value are not blocked by an API edit of other fields or by a transition without a screen; the edit screen marks the field required on them, so an edit there may ask for a value (not tested)');
    expect(d.summary).toBe('Editing "Bug" issues without a value in APPS may now ask for one (not tested)');
    expect(summaryFits(d.summary)).toBe(true);
  });

  it('Severity required for "Submit a request or incident" in scheme 35: the data row and the Reopen post-function row say "on them"', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.submitRequest] });
    const d = data(r);
    expect(d.consequence.startsWith('Existing "Submit a request or incident" issues without a value')).toBe(true);
    expect(d.consequence).toContain('the edit screen marks the field required on them');
    // the long work-type name does not fit the summary: it says "some issues", never "Edits in ITS" for every issue
    expect(d.summary).toBe('Editing some issues without a value in ITS may now ask for one (not tested)');
    const reopen = all(r).find((i) => i.objectKind === 'transition' && i.objectId === `${WORKFLOW}/41`)!;
    expect(reopen.consequence.endsWith('; the edit screen marks the field required on them, so an edit there may ask for a value (not tested)')).toBe(true);
  });
});
