// removeFromScreen sentences and summaries that must not claim more than the case: the F-30 row for a workflow whose
// projects were not read (Jira's screens are one way to fill the field first, a REST edit another), and the F-26
// summary for a project that has other create screens.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { QF, QP, QS, QSCREEN, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

describe('removeFromScreen x a validator in a workflow whose projects were not read', () => {
  it('says the field can be filled first only on another edit screen "on Jira\'s screens", beside the REST edit', () => {
    const s = fs();
    s.workflows = s.workflows.map((w) => (w.id === WORKFLOW ? { ...w, projectIds: [] } : w));
    s.stages.workflows.warnings = [`workflows: 500 on /rest/api/3/workflow/${WORKFLOW}/projectUsages; the projects using workflow Quillbrook incident workflow could not be read`];
    const row = all(impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident })).find((i) => i.objectId === `${WORKFLOW}/21`)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-30' });
    expect(row.consequence).toContain("and on Jira's screens it can still be filled first only where another edit screen of that project holds it (where the field is not available, the validator skips it); a REST edit can still set it first");
    expect(row.consequence).not.toContain('and it can still be filled first only where');
  });
});

describe('removeFromScreen x a required field on one of several create screens of a project', () => {
  /** Target release date on PAPI's default and Bug screens, required in the Default Field Scheme (PAPI, PDASH). */
  function twoCreateScreens() {
    const s = fs();
    s.screenFieldUses.push({ fieldId: QF.targetRelease, screenId: QSCREEN.papiDefault }, { fieldId: QF.targetRelease, screenId: QSCREEN.papiBug });
    s.fieldSchemeItems.push({ schemeId: QS.defaultScheme, fieldId: QF.targetRelease, isRequired: true, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true });
    return s;
  }

  it('the F-26 summary speaks of creates on this screen, never of "the create screen"', () => {
    const r = impactOf(twoCreateScreens(), QF.targetRelease, { kind: 'removeFromScreen', screenId: QSCREEN.papiDefault });
    const papi = all(r).find((i) => i.rule === 'F-26' && i.objectId === QP.PAPI)!;
    expect(papi.effect).toBe('BREAKS');
    expect(papi.what).toContain('is one of its create screens');
    expect(papi.summary).toBe('Creating issues in PAPI on this screen is refused without Target release date, now off it');
    expect(papi.summary).not.toContain('the create screen');
    expect(summaryFits(papi.summary)).toBe(true);
  });

  it('a project whose only create screen this is keeps "now off the create screen"', () => {
    const s = fs();
    s.screenFieldUses.push({ fieldId: QF.targetRelease, screenId: QSCREEN.pdashDefault });
    s.fieldSchemeItems.push({ schemeId: QS.defaultScheme, fieldId: QF.targetRelease, isRequired: true, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true });
    const pdash = all(impactOf(s, QF.targetRelease, { kind: 'removeFromScreen', screenId: QSCREEN.pdashDefault })).find((i) => i.rule === 'F-26' && i.objectId === QP.PDASH)!;
    expect(pdash.effect).toBe('BREAKS');
    expect(pdash.summary).toBe('Creating issues in PDASH is refused without Target release date, now off the create screen');
  });
});
