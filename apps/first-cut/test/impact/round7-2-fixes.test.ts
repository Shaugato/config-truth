// Regression tests for the impact engine.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import { TRANSITION_SCREENS_LINE } from '../../src/impact/text';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, QRT, QS, QSCREEN, RULE, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const WF_NAME = 'Quillbrook incident workflow';
const transition = (r: ImpactReport, id: string): ImpactItem | undefined => items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/${id}`);
const APPS_TYPES = [WT.task, WT.subtask, WT.story, WT.bug, WT.epic];

/** The Quillbrook workflow as the crawl stores it when projectUsages failed: no project, and the stage's warning. */
function usageUnread(s: Snapshot): Snapshot {
  s.workflows = s.workflows.map((w) => (w.id === WORKFLOW ? { ...w, projectIds: [] } : w));
  s.stages.workflows.warnings = [...s.stages.workflows.warnings,
    `workflows: 404 on /rest/api/3/workflow/${encodeURIComponent(WORKFLOW)}/projectUsages; the projects using workflow ${WF_NAME} could not be read`];
  return s;
}

const fitsContract = (r: ImpactReport): void => {
  for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
};

describe('the transition-screens not-covered line says what was seen, not that the transition asks', () => {
  it('setRequired: the line says Jira marks the field required there and completing it is expected to ask (not tested)', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    expect(r.notCovered).toContain(TRANSITION_SCREENS_LINE);
    expect(TRANSITION_SCREENS_LINE).toBe('Transition screens: recorded only for transitions that carry a workflow rule naming a custom field; another transition whose screen holds the field (Jira then marks it required there, so completing it is expected to ask for a value; not tested) is not listed');
    expect(r.notCovered.join(' ')).not.toContain('and so asks for it once it is required');
  });
});

describe('remove from a field scheme with W = every work type the field has there: the scheme row summary says the whole removal', () => {
  it('scheme 36, Severity, W = all five APPS work types: "The field is no longer available in APPS"', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: APPS_TYPES });
    const row = items(r, 'fieldSchemes').find((i) => i.objectId === QS.apps)!;
    expect(row).toMatchObject({ effect: 'COSMETIC', rule: 'F-10', summary: 'The field is no longer available in APPS' });
    expect(row.summary).not.toContain('chosen work types');
    // the sentence keeps naming W and says these are all the work types the field has there
    expect(row.consequence).toContain('these are all the work types the field has in "Quillbrook Apps field scheme", so it is left on none there');
    // the other rows already treat it as a whole removal
    expect(items(r, 'data')[0]!.summary).toBe('Values in APPS stay stored but no longer show or edit until the field is added back');
    fitsContract(r);
  });

  it('W = some work types only: the summary keeps naming them (or the chosen work types)', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug] });
    const row = items(r, 'fieldSchemes').find((i) => i.objectId === QS.apps)!;
    expect(row.summary).toBe('The field is no longer available on "Bug" issues in APPS');
  });
});

describe('make required, a request type with no group is MAY_CHANGE whatever the create screen shows', () => {
  it('scheme 35, Effort points (ITS create screen lacks it): 38 and 39 MAY_CHANGE with the hidden-form summary; headline 3 BREAKS', () => {
    const r = impactOf(fs(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    for (const id of [QRT.emailed, QRT.report]) {
      const row = items(r, 'portal').find((i) => i.objectId === id)!;
      expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-28', summary: 'If a channel uses its form, its requests are expected to be refused' });
      // its sentence still names the create screen that lacks the field and the unread channels
      expect(row.consequence).toContain('; the create screen of ITS ("Quillbrook incident screen") does not show the field either, as the project\'s create-screen row says');
      expect(row.consequence).toContain('which channels use this form (email, if one is set up) was not read');
    }
    // the create-screen break is the screens row's own
    expect(items(r, 'screens').filter((i) => i.effect === 'BREAKS').map((i) => i.rule)).toEqual(['F-26']);
    expect(r.totals.BREAKS).toBe(3);
    expect(r.headline).toMatch(/breaks 3 things across 1 project/);
  });

  it('Severity (create screen shows it) and Effort points give the no-group request types the same effect and summary', () => {
    const sev = items(impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'portal').find((i) => i.objectId === QRT.emailed)!;
    const eff = items(impactOf(fs(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'portal').find((i) => i.objectId === QRT.emailed)!;
    expect([sev.effect, sev.summary]).toEqual([eff.effect, eff.summary]);
  });
});

describe('a workflow whose projects could not be read keeps its rules on every change kind, said as holding if a project uses it', () => {
  it('removeFromScreen 10062 x Severity: Start work MAY_CHANGE F-30 "If a project uses workflow ...", no project named or counted', () => {
    const read = transition(impactOf(fs(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), '21')!;
    expect(read.effect).toBe('BREAKS');
    const r = impactOf(usageUnread(fs()), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    const row = transition(r, '21')!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-30', projectKeys: [] });
    expect(row.consequence).toMatch(/^If a project uses workflow "Quillbrook incident workflow", issues without a value in "Severity" there may no longer complete transition "Start work" from Jira's screens: /);
    expect(row.consequence).toMatch(/; which projects use workflow "Quillbrook incident workflow" could not be read$/);
    expect(row.summary).toBe('If a project uses this workflow, issues without Severity may no longer complete Start work');
    fitsContract(r);
  });

  it('removeFromFieldScheme 36 x Severity: both rules listed (MAY_CHANGE), opened with "If APPS uses workflow"', () => {
    const r = impactOf(usageUnread(fs()), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const rows = items(r, 'workflows');
    expect(rows.map((i) => `${i.effect} ${i.rule} ${i.objectId.split('/')[1]} [${i.projectKeys.join(',')}]`)).toEqual(['MAY_CHANGE F-09 21 []', 'MAY_CHANGE F-09 41 []']);
    for (const row of rows) {
      expect(row.consequence).toMatch(/^If APPS uses workflow "Quillbrook incident workflow", /);
      expect(row.consequence).toMatch(/which projects use workflow "Quillbrook incident workflow" could not be read$/);
      expect(row.consequence).not.toContain(' in APPS');
      expect(row.summary).toMatch(/^If APPS uses this workflow, /);
    }
    fitsContract(r);
  });

  it('setRequiredInFieldScheme 36 x Customer impact: the Start work screen row and the Resolve validator row are kept', () => {
    const read = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    const r = impactOf(usageUnread(fs()), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    expect(items(r, 'workflows').map((i) => `${i.effect} ${i.rule} ${i.objectId}`)).toEqual(items(read, 'workflows').map((i) => `${i.effect} ${i.rule} ${i.objectId}`));
    const start = transition(r, '21')!;
    expect(start).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26', projectKeys: [] });
    expect(start.consequence).toMatch(/^If APPS uses workflow "Quillbrook incident workflow", transition "Start work" there shows screen /);
    const resolve = transition(r, '31')!;
    expect(resolve).toMatchObject({ effect: 'NONE', rule: 'FS-01', projectKeys: [] });
    expect(resolve.summary).toMatch(/^Not affected: /);
    fitsContract(r);
  });

  it('setRequiredInFieldScheme 36 x Severity: the Reopen post function row is kept; optional: the Start work validator row is kept', () => {
    const req = impactOf(usageUnread(fs()), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const reopen = transition(req, '41')!;
    expect(reopen).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26', projectKeys: [] });
    expect(reopen.consequence).toMatch(/^If ITS uses workflow "Quillbrook incident workflow", /);
    const opt = impactOf(usageUnread(fs()), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    expect(transition(opt, '21')).toMatchObject({ effect: 'NONE', rule: 'FS-02', projectKeys: [] });
    fitsContract(req);
    fitsContract(opt);
  });

  it('a workflow whose projects were read and none is live still gets no row on these changes', () => {
    const s = fs();
    s.workflows = s.workflows.map((w) => (w.id === WORKFLOW ? { ...w, projectIds: [] } : w));
    expect(items(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), 'workflows')).toEqual([]);
    expect(transition(impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), '21')).toBeUndefined();
  });
});

describe('delete, an automation rule scoped only to projects that are not live', () => {
  const oldRule = (s: Snapshot, projectIds: string[]): Snapshot => {
    s.automation = {
      importedAt: '2026-12-20T04:10:00.000Z', ruleCount: 1, ruleIds: ['r-old'],
      refs: [{ ruleId: 'r-old', ruleName: 'Old escalation', state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.edit', path: 'components[0]', fieldId: QF.severity, form: 'ID', asWritten: QF.severity, projectIds }],
    } as unknown as Snapshot['automation'];
    return s;
  };

  it('scope [10003] (no such live project): NONE, no raw id in its projects, the headline counts 2 projects', () => {
    const r = impactOf(oldRule(fs(), ['10003']), QF.severity, { kind: 'delete' });
    const row = items(r, 'automation').find((i) => i.objectId === 'r-old')!;
    expect(row).toMatchObject({ effect: 'NONE', rule: 'F-08', projectKeys: [], summary: "Not affected: no live project is in this rule's scope" });
    expect(row.consequence).toMatch(/^Nothing changes: the rule is scoped only to project 10003, none of them a live project/);
    expect(row.link).toBe('/jira/settings/automation#/rule/r-old');
    expect(r.headline).toMatch(/across 2 projects/);
    expect(all(r).some((i) => i.projectKeys.includes('10003'))).toBe(false);
  });

  it('scope [APPS, 10003]: BREAKS, names only APPS; an empty scope stays global; rename gives the dead scope NONE too', () => {
    const r = impactOf(oldRule(fs(), [QP.APPS, '10003']), QF.severity, { kind: 'delete' });
    expect(items(r, 'automation').find((i) => i.objectId === 'r-old')).toMatchObject({ effect: 'BREAKS', projectKeys: ['APPS'] });
    const g = impactOf(oldRule(fs(), []), QF.severity, { kind: 'delete' });
    expect(items(g, 'automation').find((i) => i.objectId === 'r-old')).toMatchObject({ effect: 'BREAKS', projectKeys: [] });
    const rn = impactOf(oldRule(fs(), ['10003']), QF.severity, { kind: 'rename', newName: 'Incident severity' });
    expect(items(rn, 'automation').find((i) => i.objectId === 'r-old')).toMatchObject({ effect: 'NONE', projectKeys: [] });
    // the seeded rule (APPS) is unchanged
    expect(items(impactOf(fs(), QF.severity, { kind: 'delete' }), 'automation').find((i) => i.objectId === RULE)).toMatchObject({ effect: 'BREAKS', projectKeys: ['APPS'] });
  });
});

describe('make required/optional with work types, the scheme row names only what changes', () => {
  /** PDASH moves to scheme 36, which already requires Customer impact on Task. */
  const setup = (): Snapshot => {
    const s = fs();
    s.fieldSchemes = (s.fieldSchemes ?? []).map((sc) => (sc.id === QS.defaultScheme ? { ...sc, projectIds: sc.projectIds.filter((p) => p !== QP.PDASH) }
      : sc.id === QS.apps ? { ...sc, projectIds: [...sc.projectIds, QP.PDASH] } : sc));
    s.fieldSchemeItems = [
      ...(s.fieldSchemeItems ?? []).filter((i) => !(i.schemeId === QS.apps && i.fieldId === QF.customerImpact)),
      { schemeId: QS.apps, fieldId: QF.customerImpact, isRequired: false, workTypeIds: [], workTypeRequired: [{ workTypeId: WT.task, isRequired: true }], canRemove: true, canChangeRequired: true },
    ];
    return s;
  };

  it('W = [Task, Bug], Task already required: the row says "for Bug issues", already required for Task, and lists only APPS', () => {
    const r = impactOf(setup(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true, workTypeIds: [WT.task, WT.bug] });
    const row = items(r, 'fieldSchemes').find((i) => i.objectId === QS.apps)!;
    expect(row.projectKeys).toEqual(['APPS']);
    expect(row.consequence).toBe('"Customer impact" becomes required in "Quillbrook Apps field scheme" for "Bug" issues; it is already required there for "Task" issues, which stay as they are');
    expect(row.summary).toBe('Customer impact becomes required in this scheme for "Bug" issues');
    expect(items(r, 'data')[0]!.projectKeys).toEqual(['APPS']);
    fitsContract(r);
  });

  it('W = [Task] only on PDASH-like scope: nothing changes in any project, the row says so and no other row follows', () => {
    const s = setup();
    // Bug becomes required where no project of the scheme has Bug: APPS loses Bug for this case
    s.projectWorkTypes = (s.projectWorkTypes ?? []).map((p) => (p.projectId === QP.APPS ? { ...p, workTypeIds: p.workTypeIds.filter((w) => w !== WT.bug) } : p));
    const r = impactOf(s, QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true, workTypeIds: [WT.task, WT.bug] });
    expect(all(r).map((i) => `${i.area} ${i.effect}`)).toEqual(['fieldSchemes COSMETIC']);
    const row = all(r)[0]!;
    expect(row.projectKeys).toEqual([]);
    expect(row.consequence).toMatch(/; none of the projects using "Quillbrook Apps field scheme" \(APPS, PDASH\) has those work types, so nothing else changes$/);
    expect(row.summary).toMatch(/nothing else changes$/);
  });

  it('optional, W = [Task, Bug], only Task required: "becomes optional ... for Task issues", already optional for Bug; both projects have Task', () => {
    const r = impactOf(setup(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false, workTypeIds: [WT.task, WT.bug] });
    const row = items(r, 'fieldSchemes').find((i) => i.objectId === QS.apps)!;
    expect(row.consequence).toBe('"Customer impact" becomes optional in "Quillbrook Apps field scheme" for "Task" issues; it is already optional there for "Bug" issues, which stay as they are');
    expect(row.projectKeys).toEqual(['APPS', 'PDASH']);
  });
});
