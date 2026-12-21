// Every transition that shows a screen, as each workflow record lists it (src/crawl/transition-screens.ts), reaches the
// reports: "make required" lists a transition whose screen holds the field even when no workflow rule sits on it, and
// "remove from screen" names each transition that shows the screen and the projects of its workflow. A snapshot stored
// before the lists were kept falls back to the screens recorded on workflow rules, and says so in Not covered.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { TRANSITION_SCREENS_LINE } from '../../src/impact/text';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import type { WorkflowRecWithScreens } from '../../src/crawl/transition-screens';
import { QF, QS, QSCREEN, WORKFLOW, quillbrookFieldSchemesSnapshot } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const transition = (r: ImpactReport, id: string): ImpactItem | undefined =>
  all(r).find((i) => i.objectKind === 'transition' && i.objectId === `${WORKFLOW}/${id}`);

/**
 * The fixture with each workflow's transition list: the incident workflow's Start work (21, with its Severity
 * validator) and Triage (51, no rule at all) show `triageScreen`; the other workflows show no screen.
 */
function withLists(triageScreen: string = QSCREEN.incident, projectsRead = true): Snapshot {
  const s = quillbrookFieldSchemesSnapshot();
  s.workflows = s.workflows.map((w): WorkflowRecWithScreens => (w.id === WORKFLOW
    ? {
      ...w,
      projectIds: projectsRead ? w.projectIds : [],
      schemeIds: projectsRead ? w.schemeIds : [],
      transitionScreens: [
        { transitionId: '21', transitionName: 'Start work', toStatusName: 'In Progress', screenId: QSCREEN.incident },
        { transitionId: '51', transitionName: 'Triage', toStatusName: 'Triaged', screenId: triageScreen },
      ],
      projectsRead,
    }
    : { ...w, transitionScreens: [], projectsRead: true }));
  return s;
}

describe('make required: a transition whose screen holds the field and carries no workflow rule', () => {
  const makeRequiredInIts = { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true } as const;

  it('Triage (no rule) gets the F-26 row naming ITS, read from the workflow\'s transitions', () => {
    const r = impactOf(withLists(), QF.affectedService, makeRequiredInIts);
    const t = transition(r, '51')!;
    expect(t).toMatchObject({ area: 'workflows', effect: 'MAY_CHANGE', rule: 'F-26', projectKeys: ['ITS'] });
    expect(t.consequence).toContain('Transition "Triage" in ITS shows screen');
    expect(t.evidence).toBe(`transition "Triage" shows screen "Quillbrook incident screen" (${QSCREEN.incident}), read from the workflow's transitions; workflow scheme "Quillbrook incident workflow scheme"`);
    expect(summaryFits(t.summary)).toBe(true);
    // Start work has no rule on Affected service either: it gets the same row
    expect(transition(r, '21')).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26', projectKeys: ['ITS'] });
    expect(r.notCovered).not.toContain(TRANSITION_SCREENS_LINE);
  });

  it('a snapshot without the lists finds only the transitions recorded on rules, and says the rest are not listed', () => {
    const r = impactOf(quillbrookFieldSchemesSnapshot(), QF.affectedService, makeRequiredInIts);
    expect(transition(r, '51')).toBeUndefined();
    expect(transition(r, '21')).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    expect(r.notCovered).toContain(TRANSITION_SCREENS_LINE);
  });

  it('a transition whose screen does not hold the field gets no row', () => {
    const s = withLists('10999');
    s.screens = [...s.screens, { id: '10999', name: 'Triage screen', description: '' }];
    expect(transition(impactOf(s, QF.affectedService, makeRequiredInIts), '51')).toBeUndefined();
  });
});

describe('remove from screen: each transition that shows the screen', () => {
  const removeIncident = { kind: 'removeFromScreen', screenId: QSCREEN.incident } as const;

  it('Affected service: Start work and Triage each get a COSMETIC row naming APPS, ITS', () => {
    const r = impactOf(withLists(), QF.affectedService, removeIncident);
    for (const id of ['21', '51']) {
      const t = transition(r, id)!;
      expect(t).toMatchObject({ area: 'workflows', effect: 'COSMETIC', rule: 'F-32', projectKeys: ['APPS', 'ITS'] });
      expect(summaryFits(t.summary)).toBe(true);
    }
    const triage = transition(r, '51')!;
    expect(triage.consequence).toBe('Users completing transition "Triage" in APPS, ITS no longer see or set "Affected service" on its screen');
    expect(triage.summary).toBe('Triage no longer shows Affected service on its screen');
  });

  it('Severity: Start work keeps its validator row only; Triage gets the COSMETIC row', () => {
    const r = impactOf(withLists(), QF.severity, removeIncident);
    const startRows = all(r).filter((i) => i.objectId === `${WORKFLOW}/21`);
    expect(startRows.map((i) => i.rule)).toEqual(['F-30']);
    expect(transition(r, '51')).toMatchObject({ effect: 'COSMETIC', rule: 'F-32' });
  });

  it('a screen shown only by a transition: the screen row names the workflow\'s projects', () => {
    const s = withLists('10999');
    s.screens = [...s.screens, { id: '10999', name: 'Triage screen', description: '' }];
    s.screenFieldUses = [...s.screenFieldUses, { fieldId: QF.affectedService, screenId: '10999' }];
    const r = impactOf(s, QF.affectedService, { kind: 'removeFromScreen', screenId: '10999' });
    const screenRow = all(r).find((i) => i.objectKind === 'screen' && i.objectId === '10999')!;
    expect(screenRow).toMatchObject({ effect: 'COSMETIC', rule: 'F-32', projectKeys: ['APPS', 'ITS'] });
    expect(screenRow.evidence).toContain('transition "Triage" of workflow "Quillbrook incident workflow" shows it');
    expect(transition(r, '51')).toMatchObject({ effect: 'COSMETIC', projectKeys: ['APPS', 'ITS'] });
    expect(transition(r, '21')).toBeUndefined();
  });

  it('a workflow whose projects were not read: the row names no project and says so', () => {
    const r = impactOf(withLists(QSCREEN.incident, false), QF.affectedService, removeIncident);
    const t = transition(r, '51')!;
    expect(t).toMatchObject({ effect: 'COSMETIC', projectKeys: [] });
    expect(t.consequence).toContain('which projects use workflow "Quillbrook incident workflow" was not read');
    expect(t.summary).toBe('Triage no longer shows Affected service on its screen (projects not read)');
  });

  it('a snapshot without the lists gets no transition row and the screen row keeps its own projects', () => {
    const r = impactOf(quillbrookFieldSchemesSnapshot(), QF.affectedService, removeIncident);
    expect(transition(r, '51')).toBeUndefined();
    expect(all(r).find((i) => i.objectKind === 'screen')!.projectKeys).toEqual(['APPS', 'ITS']);
  });
});
