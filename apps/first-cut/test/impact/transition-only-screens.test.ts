// A screen that only workflow transitions show (no screen scheme uses it): its screen rows name the projects whose
// workflow shows it and the transitions, never "not reached by any project"; taking the field out of a field scheme
// says users completing such a transition no longer see or set it; and the transition rows' evidence names the
// transition, the screen and the workflow scheme in words.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import type { WorkflowRecWithScreens } from '../../src/crawl/transition-screens';
import { QF, QS, QSCREEN, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const TRIAGE_SCREEN = '99901';
const TRIAGE_KEY = `${WORKFLOW}/51`;
const EVIDENCE = `transition "Triage" shows screen "Triage screen" (${TRIAGE_SCREEN}), read from the workflow's transitions; workflow scheme "Quillbrook incident workflow scheme"`;

/** The fixture plus "Triage screen", which no screen scheme uses; transition Triage (51) of the incident workflow shows it. */
function triage(fields: string[]): Snapshot {
  const s = fs();
  s.screens = [...s.screens, { id: TRIAGE_SCREEN, name: 'Triage screen', description: '' }];
  for (const f of fields) s.screenFieldUses.push({ fieldId: f, screenId: TRIAGE_SCREEN });
  s.workflows = s.workflows.map((w): WorkflowRecWithScreens => (w.id === WORKFLOW
    ? {
      ...w,
      transitionScreens: [
        { transitionId: '21', transitionName: 'Start work', toStatusName: 'In Progress', screenId: QSCREEN.incident },
        { transitionId: '51', transitionName: 'Triage', toStatusName: 'Triaged', screenId: TRIAGE_SCREEN },
      ],
      projectsRead: true,
    }
    : { ...w, transitionScreens: [], projectsRead: true }));
  return s;
}

describe('delete and rename: a screen shown only by a workflow transition', () => {
  for (const change of [{ kind: 'delete' }, { kind: 'rename', newName: 'Impact' }] as const) {
    it(`${change.kind}: the screen row names the workflow's projects and the transition`, () => {
      const r = impactOf(triage([QF.customerImpact]), QF.customerImpact, change);
      const screen = all(r).find((i) => i.objectKind === 'screen' && i.objectId === TRIAGE_SCREEN)!;
      expect(screen.projectKeys).toEqual(['APPS', 'ITS']);
      expect(screen.evidence).toBe('Screen "Triage screen" is shown by workflow transitions only: transition "Triage" of workflow "Quillbrook incident workflow" shows it');
      expect(screen.evidence).not.toContain('not reached by any project');
    });
  }
});

describe('removeFromFieldScheme: a transition whose screen holds the field', () => {
  it('Effort points out of scheme 35: Triage gets a COSMETIC F-10 row naming ITS', () => {
    const r = impactOf(triage([QF.effortPoints]), QF.effortPoints, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const t = all(r).find((i) => i.objectKind === 'transition' && i.objectId === TRIAGE_KEY)!;
    expect(t).toMatchObject({ area: 'workflows', effect: 'COSMETIC', rule: 'F-10', projectKeys: ['ITS'] });
    expect(t.what).toBe('Transition "Triage" (to "Triaged") in workflow "Quillbrook incident workflow" shows screen "Triage screen", which holds "Effort points"');
    expect(t.consequence).toBe('Users completing transition "Triage" in ITS no longer see or set "Effort points" on its screen "Triage screen", although the screen still lists it');
    expect(t.summary).toBe('Triage no longer shows Effort points on its screen in ITS');
    expect(t.evidence).toBe(EVIDENCE);
  });

  it('with W: the row says "on "Bug" issues in APPS"', () => {
    const r = impactOf(triage([QF.effortPoints]), QF.effortPoints, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug] });
    const t = all(r).find((i) => i.objectKind === 'transition' && i.objectId === TRIAGE_KEY)!;
    expect(t.projectKeys).toEqual(['APPS']);
    expect(t.consequence).toBe('Users completing transition "Triage" on "Bug" issues in APPS no longer see or set "Effort points" on its screen "Triage screen", although the screen still lists it');
    expect(summaryFits(t.summary)).toBe(true);
  });

  it('a transition whose screen the project already reaches through its screen schemes gets no extra row (the screens row covers it)', () => {
    // Start work shows the incident screen, which APPS and ITS reach through their screen schemes
    const r = impactOf(triage([]), QF.customerImpact, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    expect(all(r).some((i) => i.objectId === `${WORKFLOW}/21` && i.rule === 'F-10')).toBe(false);
  });
});

describe('transition rows: evidence names the transition and the screen', () => {
  it('removeFromScreen F-32 transition row', () => {
    const r = impactOf(triage([QF.customerImpact]), QF.customerImpact, { kind: 'removeFromScreen', screenId: TRIAGE_SCREEN });
    const t = all(r).find((i) => i.objectKind === 'transition' && i.objectId === TRIAGE_KEY)!;
    expect(t.evidence).toBe(EVIDENCE);
    expect(t.evidence).not.toContain('transitionScreenId=');
  });

  it('setRequired F-26 transition row', () => {
    const r = impactOf(triage([QF.effortPoints]), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const t = all(r).find((i) => i.objectKind === 'transition' && i.objectId === TRIAGE_KEY)!;
    expect(t.rule).toBe('F-26');
    expect(t.evidence).toBe(EVIDENCE);
  });
});
