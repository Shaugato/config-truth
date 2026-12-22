// Regression tests for the impact engine.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addWarning } from '../../src/crawl/shared';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import { WORKFLOW_WORK_TYPES_LINE } from '../../src/impact/text';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QP, QRT, QS, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const ROOT = new URL('../../', import.meta.url);
const LIVE_SNAPSHOT = new URL('scripts/out/live/snapshot.json', ROOT);
const live = (): Snapshot => JSON.parse(readFileSync(LIVE_SNAPSHOT, 'utf8')) as Snapshot;
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8').replace(/\s+/g, ' ');
const transition = (r: ImpactReport, id: string, wf = WORKFLOW): ImpactItem | undefined => items(r, 'workflows').find((i) => i.objectId === `${wf}/${id}`);
const ITS_SCHEME = 'Jira Service Management Field Configuration Scheme for Space ITS';
const WF_NAME = 'Quillbrook incident workflow';

/** The workflow's projects as the crawl stored them. */
function workflowOn(s: Snapshot, projectIds: string[], id = WORKFLOW): Snapshot {
  s.workflows = s.workflows.map((w) => (w.id === id ? { ...w, projectIds } : w));
  return s;
}

/** The snapshot with the field taken out of a field scheme (as if it had been removed there). */
function without(s: Snapshot, fieldId: string, schemeId: string): Snapshot {
  s.fieldSchemes = (s.fieldSchemes ?? []).map((sc) => (sc.id === schemeId ? { ...sc, fieldIds: sc.fieldIds.filter((f) => f !== fieldId) } : sc));
  s.fieldSchemeItems = (s.fieldSchemeItems ?? []).filter((i) => !(i.schemeId === schemeId && i.fieldId === fieldId));
  return s;
}

/** A rule on Severity, copied from the Start work validator. */
function addRule(s: Snapshot, rule: Partial<Snapshot['workflowRuleRefs'][number]>): void {
  const base = s.workflowRuleRefs.find((r) => r.fieldId === QF.severity && r.ruleKind === 'validator')!;
  s.workflowRuleRefs.push({ ...base, ...rule });
}

/** The snapshot with a project also listed on another field scheme, and the fieldSchemes warning the crawl gives for it. */
function alsoOn(s: Snapshot, projectId: string, key: string, schemeId: string): Snapshot {
  s.fieldSchemes = (s.fieldSchemes ?? []).map((sc) => (sc.id === schemeId ? { ...sc, projectIds: [...sc.projectIds, projectId] } : sc));
  const on = (s.fieldSchemes ?? []).filter((sc) => sc.projectIds.includes(projectId)).map((sc) => sc.id);
  const warnings = [...s.stages.fieldSchemes.warnings];
  addWarning(warnings, `fieldSchemes: project ${key} is listed on schemes ${on.join(', ')}; the app cannot tell which one Jira uses`);
  s.stages.fieldSchemes.warnings = warnings;
  return s;
}

/** The workflows-stage warning src/crawl/workflows-v2.ts usageIds gives when projectUsages could not be read. */
function usageUnread(s: Snapshot, id = WORKFLOW, name = WF_NAME): Snapshot {
  s.stages.workflows.warnings = [...s.stages.workflows.warnings, `workflows: 404 on /rest/api/3/workflow/${encodeURIComponent(id)}/projectUsages; the projects using workflow ${name} could not be read`];
  return s;
}

describe('delete, a workflow no project uses (projectIds []) is judged as one whose projects were all deleted', () => {
  it('projectIds []: every rule of the workflow is NONE F-09 "no live project uses this workflow", never "is used in no project"', () => {
    const r = impactOf(workflowOn(fs(), []), QF.severity, { kind: 'delete' });
    for (const id of ['21', '41']) {
      const row = transition(r, id)!;
      expect(row.effect).toBe('NONE');
      expect(row.rule).toBe('F-09');
      expect(row.projectKeys).toEqual([]);
      expect(row.summary).toBe('Not affected: no live project uses this workflow');
      expect(row.consequence).toMatch(new RegExp(`^Nothing changes: no project uses workflow "${WF_NAME}", so transition "[^"]+" runs in no live project`));
      expect(row.consequence).not.toContain('is used in no project');
    }
  });

  it('the headline is the same for an empty list and for a list of deleted projects', () => {
    const empty = impactOf(workflowOn(fs(), []), QF.severity, { kind: 'delete' });
    const deleted = impactOf(workflowOn(fs(), ['10000']), QF.severity, { kind: 'delete' });
    expect(empty.headline).toBe(deleted.headline);
    expect(empty.totals).toEqual(deleted.totals);
    expect(transition(deleted, '41')?.consequence).toContain('(the project it lists, 10000, is not visible to the app, and no field scheme lists it as not deleted)');
  });

  it('an inactive copy of the workflow with the same rules adds nothing broken to the headline', () => {
    const base = impactOf(fs(), QF.severity, { kind: 'delete' });
    for (const ids of [[], ['10000']]) {
      const s = fs();
      const wf = s.workflows.find((w) => w.id === WORKFLOW)!;
      s.workflows.push({ ...wf, id: 'copy-1', name: `Copy of ${WF_NAME}`, projectIds: ids, schemeIds: [] });
      for (const ref of s.workflowRuleRefs.filter((x) => x.workflowId === WORKFLOW)) s.workflowRuleRefs.push({ ...ref, workflowId: 'copy-1', workflowName: `Copy of ${WF_NAME}` });
      const r = impactOf(s, QF.severity, { kind: 'delete' });
      expect(r.totals.BREAKS).toBe(base.totals.BREAKS);
      expect(r.totals.MAY_CHANGE).toBe(base.totals.MAY_CHANGE);
      expect(transition(r, '41', 'copy-1')?.effect).toBe('NONE');
    }
  });

  it('projects could not be read (the crawl warned): MAY_CHANGE, said as holding if a project uses it, never "is used in no project"', () => {
    const r = impactOf(usageUnread(workflowOn(fs(), [])), QF.severity, { kind: 'delete' });
    const reopen = transition(r, '41')!;
    expect(reopen.effect).toBe('MAY_CHANGE');
    expect(reopen.summary).toBe('Reopen may fail while Severity is in the trash (projects not read)');
    expect(reopen.consequence).toMatch(new RegExp(`^If a project uses workflow "${WF_NAME}", transition "Reopen" fails while the field is in the trash`));
    expect(reopen.consequence).toContain(`which projects use workflow "${WF_NAME}" could not be read, so whether any project runs transition "Reopen" is not known`);
    const start = transition(r, '21')!;
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.summary).toBe('Start work may stop requiring Severity while it is in the trash (projects not read)');
    for (const i of all(r)) {
      expect(i.consequence).not.toContain('is used in no project');
      expect(summaryFits(i.summary)).toBe(true);
    }
  });

  it('a workflows stage that dropped warnings past the cap: an empty list is not known to mean "no project"', () => {
    const s = workflowOn(fs(), []);
    s.stages.workflows.warnings = ['… and 4 more warnings not kept'];
    expect(transition(impactOf(s, QF.severity, { kind: 'delete' }), '41')?.effect).toBe('MAY_CHANGE');
  });

  it('README row 35 covers the empty list', () => {
    expect(read('README.md')).toContain('any rule on the field in a workflow no live project uses: it lists no project at all (an inactive workflow no project or workflow scheme uses');
    expect(read('README.md')).toContain('or only projects known not to be live');
  });
});

describe('removeFromScreen F-26 BREAKS says that Jira\'s create metadata stops listing the field', () => {
  const tail = "creates through the API or automation must set it, and integrations that read Jira's create metadata are not told about it; users in APPS";

  it('Severity off 10062 (APPS\'s only create screen): the BREAKS row says integrations reading create metadata are not told', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromScreen', screenId: '10062' });
    const apps = items(r, 'screens').find((i) => i.rule === 'F-26' && i.objectId === QP.APPS)!;
    expect(apps.effect).toBe('BREAKS');
    expect(apps.consequence).toContain(tail);
    expect(apps.summary).toBe('Creating issues in APPS is refused without Severity, now off the create screen');
  });

  it('another create screen of APPS: the shorter wording stays (create metadata may still list the field)', () => {
    const s = fs();
    s.screenSchemes.push({ id: '20001', name: 'APPS bug screen scheme', screens: { default: '10050', create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10044'] });
    const r = impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: '10062' });
    const apps = items(r, 'screens').find((i) => i.rule === 'F-26' && i.objectId === QP.APPS)!;
    expect(apps.consequence).toContain('creating them on this screen');
    expect(apps.consequence).not.toContain('create metadata');
  });
});

describe('make-required, a request type with no group says the form cannot supply the field, and that the open question is the channel', () => {
  it('Severity required in 35: 38 and 39 are MAY_CHANGE F-28 with the doubt on the channel, not on the outcome', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    for (const id of [QRT.emailed, QRT.report]) {
      const row = items(r, 'portal').find((i) => i.objectId === id)!;
      expect(row.effect).toBe('MAY_CHANGE');
      expect(row.rule).toBe('F-28');
      expect(row.summary).toBe('If a channel uses its form, its requests are expected to be refused');
      expect(summaryFits(row.summary)).toBe(true);
      expect(row.consequence).toMatch(/^The request form of "[^"]+" does not show the field, which becomes required: Jira refuses a create without "Severity" \("Severity is required\.", the wording Jira gave when a REST create left out a different required field\), so requests raised through that form cannot supply it and are expected to be refused \(the form itself was not tested\)/);
      expect(row.consequence).toContain('the create screen of ITS ("Quillbrook incident screen") shows the field, so a create there can still supply the field; which channels use this form (email, if one is set up) was not read');
      expect(row.consequence).not.toContain('may no longer be raised');
    }
  });

  it('the same form in a project whose create screens were not recorded: the doubt is on the channel too', () => {
    const s = fs();
    s.issueTypeScreenSchemes = s.issueTypeScreenSchemes.map((x) => (x.id === '10044' ? { ...x, projectIds: [QP.APPS] } : x));
    const r = impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const row = items(r, 'portal').find((i) => i.objectId === QRT.report)!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.summary).toBe('If a channel uses its form, its requests are expected to be refused');
    expect(row.consequence).toMatch(/^The request form of "Report an incident" does not show the field, which becomes required: /);
    expect(row.consequence).toContain('the crawl recorded no create screen for ITS, so whether its create screens show the field was not checked');
  });

  it('README row says the same', () => {
    expect(read('README.md')).toContain('"If a channel uses its form, its requests are expected to be refused"');
  });
});

describe('partial work-type change, the scheme row names only the projects the change touches', () => {
  it('Target release date out of scheme 1 for Story, Bug and Epic: the scheme row names PAPI, as the data row does (PDASH has none of them)', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.story, WT.bug, WT.epic] });
    expect(items(r, 'fieldSchemes')[0]?.projectKeys).toEqual(['PAPI']);
    expect(items(r, 'data')[0]?.projectKeys).toEqual(['PAPI']);
  });

  it('Severity out of 35 for Story (ITS has no Story): the scheme row names no project', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.story] });
    const row = items(r, 'fieldSchemes')[0]!;
    expect(row.projectKeys).toEqual([]);
    expect(row.consequence).toContain(`none of the projects using "${ITS_SCHEME}" (ITS) has the affected work types, so nothing else changes`);
    expect(r.notCovered).not.toContain(WORKFLOW_WORK_TYPES_LINE);
  });

  it('setRequired 35 for Story: the scheme row says no project of the scheme has Story, names no project, and the work-type/workflow line is left out', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.story] });
    expect(all(r)).toHaveLength(1);
    const row = items(r, 'fieldSchemes')[0]!;
    expect(row.effect).toBe('COSMETIC');
    expect(row.projectKeys).toEqual([]);
    expect(row.consequence).toBe(`"Severity" becomes required in "${ITS_SCHEME}" for "Story" issues; none of the projects using "${ITS_SCHEME}" (ITS) has the affected work types, so nothing else changes`);
    expect(row.summary).toBe('Severity becomes required in this scheme for "Story" issues, nothing else changes');
    expect(summaryFits(row.summary)).toBe(true);
    expect(r.notCovered).not.toContain(WORKFLOW_WORK_TYPES_LINE);
  });

  it('setRequired 35 for a JSM work type keeps the work-type/workflow line (the report has workflow rows) and names ITS', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.submitRequest] });
    expect(items(r, 'workflows').length).toBeGreaterThan(0);
    expect(r.notCovered).toContain(WORKFLOW_WORK_TYPES_LINE);
    expect(items(r, 'fieldSchemes')[0]?.projectKeys).toEqual(['ITS']);
  });

  it('a whole-scheme change keeps every project of the scheme on the scheme row', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    expect(items(r, 'fieldSchemes')[0]?.projectKeys).toEqual(['PAPI', 'PDASH']);
  });
});

describe('delete, the NONE validator sentence speaks for the validator, not the transition', () => {
  const s1 = (): Snapshot => {
    const s = workflowOn(without(fs(), QF.severity, QS.its), [QP.ITS]);
    addRule(s, { ruleKind: 'postFunction', ruleType: 'system:update-field', ruleSubType: null, path: 'parameters.field', ignoreContext: null });
    return s;
  };

  it('Start work with a validator and a post function, ITS without the field: the one item never says the transition does not change', () => {
    const start = transition(impactOf(s1(), QF.severity, { kind: 'delete' }), '21')!;
    expect(start.consequence).not.toContain('does not change transition');
    expect(start.consequence).toContain('nothing changes for this validator: in ITS, where the field is not available');
    expect(start.consequence).toContain('so deleting the field does not change what this validator checks');
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.summary).toBe('Start work may fail while Severity is in the trash (not tested in ITS)');
  });

  it('the validator alone: NONE, "Nothing changes for this validator"', () => {
    const start = transition(impactOf(workflowOn(without(fs(), QF.severity, QS.its), [QP.ITS]), QF.severity, { kind: 'delete' }), '21')!;
    expect(start.effect).toBe('NONE');
    expect(start.consequence).toMatch(/^Nothing changes for this validator: /);
  });
});

describe('delete, a post function or condition whose every workflow project lacks the field is MAY_CHANGE', () => {
  const itsOnly = (): Snapshot => workflowOn(without(fs(), QF.severity, QS.its), [QP.ITS]);

  it('Reopen in an ITS-only workflow, Severity not in ITS: MAY_CHANGE with a hedged summary, no "also"', () => {
    const r = impactOf(itsOnly(), QF.severity, { kind: 'delete' });
    const reopen = transition(r, '41')!;
    expect(reopen.effect).toBe('MAY_CHANGE');
    expect(reopen.rule).toBe('F-09');
    expect(reopen.summary).toBe('Reopen may fail while Severity is in the trash (not tested in ITS)');
    expect(reopen.consequence).toMatch(/^Transition "Reopen" may fail while the field is in the trash: in ITS, where the field is not available, whether it fails was not tested; in a project whose field scheme held the field, Jira answered with a 422/);
    expect(reopen.consequence).not.toContain('also');
    expect(r.headline).not.toMatch(/across .*ITS/);
    expect(r.totals.BREAKS).toBe(impactOf(itsOnly(), QF.severity, { kind: 'delete' }).totals.BREAKS);
    expect(all(r).filter((i) => i.area === 'workflows' && i.effect === 'BREAKS')).toHaveLength(0);
  });

  it('a condition in the same case: MAY_CHANGE, "may no longer be offered"', () => {
    const s = itsOnly();
    addRule(s, { transitionId: '51', transitionName: 'Escalate', ruleKind: 'condition', ruleType: 'system:check-field-value', ruleSubType: null, path: 'parameters.fieldId' });
    const row = transition(impactOf(s, QF.severity, { kind: 'delete' }), '51')!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.summary).toBe('Escalate may no longer be offered while Severity is in the trash (not tested in ITS)');
    expect(row.consequence).toContain('in ITS, where the field is not available, whether its condition on "Severity" still passes was not tested');
  });

  it('a workflow where some project has the field keeps BREAKS (the 422 was seen there) and its "also" sentence', () => {
    const reopen = transition(impactOf(without(fs(), QF.severity, QS.its), QF.severity, { kind: 'delete' }), '41')!;
    expect(reopen.effect).toBe('BREAKS');
    expect(reopen.consequence).toContain('whether it also fails in ITS, where the field is not available, was not tested');
  });

  it('README rows say so', () => {
    expect(read('README.md')).toContain('post function or condition naming the field, on a field-schemes snapshot, in a workflow none of whose live projects has the field');
  });
});

describe('removeFromFieldScheme, a board located in R that also shows a project that may keep the field', () => {
  const effortBoard = (s: Snapshot, projectIds: string[]): Snapshot => {
    s.boards = s.boards.map((b) => (b.id === QBOARD.incident ? { ...b, projectIds, estimationFieldId: QF.effortPoints } : b));
    return s;
  };

  it('(b) ITS also listed on scheme 36, board 42 (APPS + ITS) estimating with Effort points: MAY_CHANGE, ITS may keep the field through 35', () => {
    const s = effortBoard(alsoOn(fs(), QP.ITS, 'ITS', QS.apps), [QP.ITS, QP.APPS]);
    const r = impactOf(s, QF.effortPoints, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.incident && i.rule === 'F-13')!;
    expect(board.effect).toBe('MAY_CHANGE');
    expect(board.consequence).toMatch(/^"Effort points" leaves APPS, so the board's estimates of issues from /);
    expect(board.consequence).toContain('ITS may use another field scheme that holds the field, and then keeps it');
    expect(board.summary).not.toMatch(/estimates stop|can no longer be entered/);
    expect(summaryFits(board.summary)).toBe(true);
  });

  it('(a) board 42 showing APPS and a company-managed project on no field scheme: MAY_CHANGE, whether the field is available there is unknown', () => {
    const s = fs();
    s.projects.push({ id: '10099', key: 'XTRA', name: 'Extra', typeKey: 'software', simplified: false });
    effortBoard(s, [QP.APPS, '10099']);
    const r = impactOf(s, QF.effortPoints, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.incident && i.rule === 'F-13')!;
    expect(board.effect).toBe('MAY_CHANGE');
    expect(board.consequence).toContain('whether the field is available in XTRA, whose issues the board can also show, is unknown (the crawl found no field scheme for XTRA)');
  });

  it('board 42 showing only APPS stays BREAKS F-13', () => {
    const r = impactOf(effortBoard(fs(), [QP.APPS]), QF.effortPoints, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(items(r, 'boards').find((i) => i.objectId === QBOARD.incident && i.rule === 'F-13')?.effect).toBe('BREAKS');
  });
});

describe('removeFromScreen on a field-configuration snapshot never names a deleted project of a workflow', () => {
  const fieldConfigModel = (s: Snapshot): Snapshot => {
    s.stages.fieldSchemes = { ...s.stages.fieldSchemes, status: 'skipped', warnings: ['fieldSchemes: 404 on first call /rest/api/3/config/fieldschemes'] };
    s.stages.fieldConfigs = { ...s.stages.fieldConfigs, status: 'done', warnings: [] };
    s.fieldSchemes = [];
    s.fieldSchemeItems = [];
    return s;
  };

  it('workflow listing 10000 (deleted), APPS and ITS: the F-30 row names and counts APPS, ITS only', () => {
    const s = fieldConfigModel(workflowOn(fs(), ['10000', QP.APPS, QP.ITS]));
    const r = impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: '10062' });
    const start = transition(r, '21')!;
    expect(start.rule).toBe('F-30');
    expect(start.projectKeys).toEqual(['APPS', 'ITS']);
    expect(start.consequence).not.toContain('10000');
    for (const i of all(r)) expect(i.projectKeys).not.toContain('10000');
    expect(r.headline).not.toContain('3 projects');
  });

  it.runIf(existsSync(LIVE_SNAPSHOT))('live snapshot switched to field configurations, 10000 added to the workflow: no row names 10000', () => {
    const s = fieldConfigModel(live());
    const wf = s.workflows.find((w) => w.id === WORKFLOW)!;
    wf.projectIds = [...wf.projectIds, '10000'];
    const r = impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: '10062' });
    for (const i of all(r)) {
      expect(i.projectKeys).not.toContain('10000');
      expect(i.consequence).not.toMatch(/\b10000\b/);
    }
  });
});
