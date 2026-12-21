// Make required, when a transition screen holds the field in a workflow whose projects are not known (the read failed,
// or the crawl did not ask): the data row never says "nothing on Jira's screens asks for a value" for the projects that
// may use it, and the transition gets the conditional "If ITS uses workflow W, ..." row in both cases, as
// removeFromFieldScheme's transition rows do.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import { SET_REQUIRED_DATA_SUMMARY } from '../../src/impact/verdicts';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import type { WorkflowRecWithScreens } from '../../src/crawl/transition-screens';
import { QF, QS, QSCREEN, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const TRIAGE_SCREEN = '99901';
const TRIAGE_KEY = `${WORKFLOW}/51`;
const makeRequiredInIts = { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true } as const;

/**
 * The fixture plus "Triage screen" (no screen scheme uses it) holding Effort points, shown by transition Triage (51) of
 * the incident workflow, whose projects are unread: 'failed' (projectUsages answered 500) or 'notAsked' (projectsRead
 * false, no warning).
 */
function triageUnread(how: 'failed' | 'notAsked'): Snapshot {
  const s = fs();
  s.screens = [...s.screens, { id: TRIAGE_SCREEN, name: 'Triage screen', description: '' }];
  s.screenFieldUses.push({ fieldId: QF.effortPoints, screenId: TRIAGE_SCREEN });
  s.workflows = s.workflows.map((w): WorkflowRecWithScreens => (w.id === WORKFLOW
    ? {
      ...w,
      projectIds: [],
      schemeIds: [],
      transitionScreens: [
        { transitionId: '21', transitionName: 'Start work', toStatusName: 'In Progress', screenId: QSCREEN.incident },
        { transitionId: '51', transitionName: 'Triage', toStatusName: 'Triaged', screenId: TRIAGE_SCREEN },
      ],
      projectsRead: how !== 'notAsked',
    }
    : { ...w, transitionScreens: [], projectsRead: true }));
  if (how === 'failed' && s.stages.workflows !== undefined) {
    s.stages.workflows.warnings = [...s.stages.workflows.warnings, `workflows: /rest/api/3/workflow/${WORKFLOW}/projectUsages; answered 500`];
  }
  return s;
}

describe('make required x a transition screen in a workflow whose projects are not known', () => {
  for (const how of ['failed', 'notAsked'] as const) {
    it(`${how}: the transition row is "If ITS uses workflow ..., completing Triage there is expected to ask"`, () => {
      const r = impactOf(triageUnread(how), QF.effortPoints, makeRequiredInIts);
      const t = all(r).find((i) => i.objectKind === 'transition' && i.objectId === TRIAGE_KEY)!;
      expect(t).toMatchObject({ area: 'workflows', effect: 'MAY_CHANGE', rule: 'F-26', projectKeys: [] });
      expect(t.consequence.startsWith('If ITS uses workflow "Quillbrook incident workflow", transition "Triage"')).toBe(true);
      expect(t.consequence).toContain('is expected to ask for a value');
      expect(t.consequence.endsWith(how === 'failed'
        ? 'which projects use workflow "Quillbrook incident workflow" could not be read'
        : 'which projects use workflow "Quillbrook incident workflow" was not read')).toBe(true);
      expect(summaryFits(t.summary)).toBe(true);
    });

    it(`${how}: the data row says the transition screen may ask in ITS, never that nothing on Jira's screens asks`, () => {
      const r = impactOf(triageUnread(how), QF.effortPoints, makeRequiredInIts);
      const d = all(r).find((i) => i.area === 'data' && i.rule === 'F-26')!;
      expect(d.consequence).not.toContain("nothing on Jira's screens asks");
      expect(d.consequence).toContain('no edit screen in ITS shows the field; if ITS uses workflow "Quillbrook incident workflow", completing transition "Triage" there is expected to ask for a value, since its screen holds the field;');
      expect(d.summary).toBe('Issues without a value in ITS: a transition screen may ask for one');
      expect(d.summary).not.toContain('no screen asks');
    });
  }

  it('the summary with edit screens and projects with no screen at all keeps both', () => {
    expect(SET_REQUIRED_DATA_SUMMARY('APPS', 'PAPI', '', 'issues', 'ITS')).toBe('Edits or transition screens may ask for a value (not tested), in PAPI no screen asks');
    expect(SET_REQUIRED_DATA_SUMMARY('', '', 'APPS', 'issues', 'ITS')).toBe('Transition screens may ask for a value (not tested)');
  });

  it('a workflow whose projects were read keeps the round sentence: no transition, no "may"', () => {
    const s = triageUnread('failed');
    s.workflows = s.workflows.map((w) => (w.id === WORKFLOW ? { ...w, projectIds: ['10036'] } : w));
    const r = impactOf(s, QF.effortPoints, makeRequiredInIts);
    const d = all(r).find((i) => i.area === 'data' && i.rule === 'F-26')!;
    expect(d.consequence).toContain("no edit screen in ITS shows the field, so nothing on Jira's screens asks for a value there");
  });
});
