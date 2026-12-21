// removeFromScreen sentences and summaries that must not claim more than the case: the F-30 row for a workflow whose
// projects were not read (Jira's screens are one way to fill the field first, a REST edit another), and the F-26
// summary for a project that has other create screens.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { whenShown } from '../../src/impact/change-screen';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { F, SCREEN, quillbrookSnapshot } from '../fixtures/snapshot';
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

describe('removeFromScreen project rows say when users see the screen in plain words', () => {
  it('whenShown keeps the order create, edit, view and names no operation as "on this screen"', () => {
    expect(whenShown(['create'])).toBe('on this screen when creating issues');
    expect(whenShown(['view', 'edit'])).toBe('on this screen when editing or viewing issues');
    expect(whenShown(['view', 'create', 'edit'])).toBe('on this screen when creating, editing or viewing issues');
    expect(whenShown([])).toBe('on this screen');
  });

  it('no removeFromScreen sentence, on either field model, says "as mapped" or lists operations with slashes', () => {
    const cases: [ImpactReport, string][] = [];
    for (const screenId of Object.values(SCREEN)) for (const fieldId of Object.values(F)) cases.push([impactOf(quillbrookSnapshot(), fieldId, { kind: 'removeFromScreen', screenId }), `${fieldId} ${screenId}`]);
    for (const screenId of Object.values(QSCREEN)) for (const fieldId of Object.values(QF)) cases.push([impactOf(fs(), fieldId, { kind: 'removeFromScreen', screenId }), `${fieldId} ${screenId}`]);
    let projectRows = 0;
    for (const [r, label] of cases) {
      for (const i of all(r)) {
        expect([label, i.consequence]).not.toEqual([label, expect.stringContaining('as mapped')]);
        expect([label, i.consequence]).not.toEqual([label, expect.stringMatching(/\b(?:create|edit|view)\/(?:edit|view)\b/)]);
        if (i.objectKind === 'project' && /no longer see (?:the field|it) on this screen/.test(i.consequence)) projectRows += 1;
      }
    }
    expect(projectRows).toBeGreaterThan(0);
  });
});

describe('removeFromScreen x a required validator on a field the scheme gives only some work types', () => {
  it('the BREAKS F-30 summary says "Some issues", as the sentence names the work types that have the field', () => {
    const s = fs();
    s.screenFieldUses.push({ fieldId: QF.storyPoints, screenId: QSCREEN.incident });
    const start = s.workflowRuleRefs.find((r) => r.transitionId === '21')!;
    s.workflowRuleRefs.push({ ...start, fieldId: QF.storyPoints });
    const r = impactOf(s, QF.storyPoints, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    const row = all(r).find((i) => i.objectId === `${WORKFLOW}/21`)!;
    expect(row).toMatchObject({ effect: 'BREAKS', rule: 'F-30' });
    expect(row.consequence).toContain('on "Epic" and "Story" issues in APPS');
    expect(row.summary).toBe("Some issues without Story Points can no longer complete Start work from Jira's screens");
    expect(summaryFits(row.summary)).toBe(true);
    // a field on every work type keeps "Issues"
    const sev = all(impactOf(fs(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident })).find((i) => i.objectId === `${WORKFLOW}/21`)!;
    expect(sev.summary.startsWith('Some ')).toBe(false);
  });
});
