// Projects the app cannot see (the projects stage records only the live projects the app can browse), and the wording
// around them: a workflow that lists only such a project, a field scheme only such a project uses, and what that means
// for "the last field scheme"; plus the joined sentence of a transition with two rules on one field, the validator
// sentence on a field-configuration site, and the "make required" scheme row with no work types named.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { quillbrookSnapshot, CONFIG, F as CF, SCREEN } from '../fixtures/snapshot';
import { QF, QFILTER, QBOARD, QP, QS, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const read = (path: string): string => readFileSync(new URL(path, new URL('../../', import.meta.url)), 'utf8');
const WF = 'Quillbrook incident workflow';
const APPS_SCHEME = 'Quillbrook Apps field scheme';
const ITS_SCHEME = 'Jira Service Management Field Configuration Scheme for Space ITS';
const CTSIT_SCHEME = 'Jira Service Management Field Configuration Scheme for Space CTSIT';
const transition = (r: ImpactReport, id: string, wf = WORKFLOW): ImpactItem | undefined => items(r, 'workflows').find((i) => i.objectId === `${wf}/${id}`);
const count = (text: string, part: string): number => text.split(part).length - 1;

/** The Quillbrook workflow lists only `ids`; the fieldSchemes stage's warnings are `warnings`. */
function workflowOn(ids: string[], warnings: string[] = []): Snapshot {
  const s = fs();
  s.workflows = s.workflows.map((w) => (w.id === WORKFLOW ? { ...w, projectIds: ids } : w));
  s.stages.fieldSchemes.warnings = warnings;
  return s;
}
const HIDDEN_ON_36 = unseenProjectWarning({ id: QS.apps, name: APPS_SCHEME }, '10099', 'HIDDEN');

describe('delete: a workflow whose only listed project is one the app cannot see', () => {
  it('a project the fieldSchemes stage warned about: the rows are MAY_CHANGE, said as holding if it is live, never "not live"', () => {
    const r = impactOf(workflowOn(['10099'], [HIDDEN_ON_36]), QF.severity, { kind: 'delete' });
    const reopen = transition(r, '41')!;
    expect(reopen.effect).toBe('MAY_CHANGE');
    expect(reopen.consequence).toMatch(/^If HIDDEN \(10099\) is live, transition "Reopen" fails while the field is in the trash: Jira answers with a 422/);
    expect(reopen.consequence).toContain(`workflow "${WF}" lists HIDDEN (10099), which the app cannot see: Jira lists it on a field scheme as not deleted (see Not covered), but it may be archived, so whether it is live is not known`);
    expect(reopen.summary).toBe('Reopen may fail while Severity is in the trash (project not visible)');
    const start = transition(r, '21')!;
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.consequence).toMatch(/^If HIDDEN \(10099\) is live, transition "Start work" no longer requires "Severity"/);
    for (const i of all(r)) {
      expect(i.consequence).not.toContain('are not live');
      expect(i.summary).not.toBe('Not affected: no live project uses this workflow');
      expect(summaryFits(i.summary), i.summary).toBe(true);
    }
    expect(r.notCovered.join('\n')).toContain('no project HIDDEN (10099) is visible to the app');
    const resolve = transition(impactOf(workflowOn(['10099'], [HIDDEN_ON_36]), QF.customerImpact, { kind: 'delete' }), '31')!;
    expect(resolve.effect).toBe('MAY_CHANGE');
    expect(resolve.consequence).toMatch(/^If HIDDEN \(10099\) is live, transition "Resolve" no longer requires "Customer impact"/);
  });

  it('a field-configuration site, where nothing tells a deleted project from one the app cannot browse: MAY_CHANGE, says both', () => {
    const s = quillbrookSnapshot();
    s.workflows = s.workflows.map((w) => (w.id === 'its-incident' ? { ...w, projectIds: ['10999'] } : w));
    const r = impactOf(s, CF.severity, { kind: 'delete' });
    const row = transition(r, '31', 'its-incident')!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toMatch(/^If project 10999 is live, /);
    expect(row.consequence).toContain('it may be deleted or archived, or the app may lack Browse permission there, so whether it is live is not known');
    expect(row.projectKeys).toEqual([]);
  });

  it('a field-schemes site whose fieldSchemes stage did not keep all its warnings: the project may be live, so MAY_CHANGE', () => {
    const r = impactOf(workflowOn(['10003'], ['… and 4 more warnings not kept']), QF.severity, { kind: 'delete' });
    expect(transition(r, '41')!.effect).toBe('MAY_CHANGE');
    expect(transition(r, '41')!.consequence).toMatch(/^If project 10003 is live, /);
  });

  it('the control: a field-schemes site that read every scheme and warned about no such project: NONE, said as what was seen', () => {
    const r = impactOf(workflowOn(['10003']), QF.severity, { kind: 'delete' });
    for (const id of ['21', '41']) {
      const row = transition(r, id)!;
      expect(row.effect).toBe('NONE');
      expect(row.consequence).toContain(`no live project uses workflow "${WF}" (the project it lists, 10003, is not visible to the app, and no field scheme lists it as not deleted)`);
    }
  });

  it('the project the app cannot see is on a field scheme that does not hold the field: the validator is NONE, the post function rests on what was not tested', () => {
    const onDefault = unseenProjectWarning({ id: QS.defaultScheme, name: 'Default Field Scheme' }, '10099', 'HIDDEN');
    const r = impactOf(workflowOn(['10099'], [onDefault]), QF.severity, { kind: 'delete' });
    const start = transition(r, '21')!;
    expect(start.effect).toBe('NONE');
    expect(start.consequence).toContain('the field scheme it is listed on ("Default Field Scheme") does not hold the field, so there the validator already lets the transition through without a value');
    const reopen = transition(r, '41')!;
    expect(reopen.effect).toBe('MAY_CHANGE');
    expect(reopen.consequence).toMatch(/^If HIDDEN \(10099\) is live, transition "Reopen" may fail while the field is in the trash: in HIDDEN \(10099\), where the field is not available, whether it fails was not tested/);
  });
});

describe('delete: a transition with a post function and a required-field validator on the same field', () => {
  function both(s: Snapshot): Snapshot {
    const v = s.workflowRuleRefs.find((x) => x.transitionId === '21')!;
    s.workflowRuleRefs.push({ ...v, ruleKind: 'postFunction', ruleType: 'system:update-field', ruleSubType: null, path: 'parameters.field', ignoreContext: null });
    return s;
  }

  it('the item says the transition fails, never that Jira lets it complete, and says where the workflow is used once', () => {
    const r = impactOf(both(fs()), QF.severity, { kind: 'delete' });
    const start = transition(r, '21')!;
    expect(start.effect).toBe('BREAKS');
    expect(start.consequence).toMatch(/^Transition "Start work" fails while the field is in the trash: Jira answers with a 422/);
    expect(start.consequence).not.toContain('lets it complete without a value');
    expect(start.consequence).toContain('transition "Start work" no longer requires "Severity" through its validator while the field is in the trash, but its post function on the field makes it fail, so it still does not complete');
    expect(count(start.consequence, `workflow "${WF}" is used in APPS, ITS`)).toBe(1);
    expect(start.summary).toBe('Start work fails while Severity is in the trash');
  });

  it('the workflow projects were not read: both rows hold if a project uses it, and the item still never says it completes', () => {
    const s = both(workflowOn([]));
    s.stages.workflows.warnings = [`workflows: 404 on /rest/api/3/workflow/${WORKFLOW}/projectUsages; the projects using workflow ${WF} could not be read`];
    const start = transition(impactOf(s, QF.severity, { kind: 'delete' }), '21')!;
    expect(start.consequence).toMatch(/^If a project uses workflow "Quillbrook incident workflow", transition "Start work" fails/);
    expect(start.consequence).not.toContain('lets it complete without a value');
    expect(count(start.consequence, `which projects use workflow "${WF}" could not be read`)).toBe(1);
    expect(start.summary).toMatch(/^Start work may fail while Severity is in the trash/);
  });

  it('no project of the workflow has the field: "workflow W is used in APPS, ITS" is said once in the item', () => {
    const s = both(fs());
    s.fieldSchemes = s.fieldSchemes.map((x) => ({ ...x, fieldIds: x.fieldIds.filter((f) => f !== QF.severity) }));
    const start = transition(impactOf(s, QF.severity, { kind: 'delete' }), '21')!;
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.consequence).toMatch(/^Transition "Start work" may fail while the field is in the trash/);
    expect(count(start.consequence, `workflow "${WF}" is used in APPS, ITS`)).toBe(1);
  });
});

/** ITS (10039, on scheme 35) is live but the app cannot see it: the projects stage did not record it, the crawl warned. */
function itsUnseen(warnings?: string[]): Snapshot {
  const s = fs();
  s.projects = s.projects.filter((p) => p.id !== QP.ITS);
  s.fieldSchemes = s.fieldSchemes.map((x) => ({ ...x, projectIds: x.projectIds.filter((p) => p !== QP.ITS) }));
  s.stages.fieldSchemes.warnings = warnings ?? [unseenProjectWarning({ id: QS.its, name: ITS_SCHEME }, QP.ITS, 'ITS')];
  return s;
}
const schemeRow = (r: ImpactReport, id: string): ImpactItem => items(r, 'fieldSchemes').find((i) => i.objectId === id)!;

describe('a field scheme used only by a project the app cannot see: its row never says "used by no project"', () => {
  const USERS = 'used by no project the app can see (a project it cannot see uses it, see Not covered)';
  it('delete, rename, removeFromFieldScheme and setRequiredInFieldScheme', () => {
    const reports = [
      impactOf(itsUnseen(), QF.severity, { kind: 'delete' }),
      impactOf(itsUnseen(), QF.severity, { kind: 'rename', newName: 'Incident severity' }),
      impactOf(itsUnseen(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its }),
      impactOf(itsUnseen(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }),
    ];
    for (const r of reports) {
      const row = schemeRow(r, QS.its);
      expect(row.what).toMatch(new RegExp(`; ${USERS.replace(/[()]/g, '\\$&')}$`));
      expect(row.what).not.toContain('used by no project;');
      expect(row.what.endsWith('used by no project')).toBe(false);
    }
  });

  it('warned under two schemes: "may use it"; a scheme the app sees a project of names both', () => {
    const w = [unseenProjectWarning({ id: QS.its, name: ITS_SCHEME }, QP.ITS, 'ITS'), unseenProjectWarning({ id: QS.apps, name: APPS_SCHEME }, QP.ITS, 'ITS')];
    const r = impactOf(itsUnseen(w), QF.severity, { kind: 'delete' });
    expect(schemeRow(r, QS.its).what).toMatch(/used by no project the app can see \(a project it cannot see may use it, see Not covered\)$/);
    expect(schemeRow(r, QS.apps).what).toMatch(/used by APPS and maybe a project the app cannot see \(see Not covered\)$/);
  });

  it('no sentence calls the project the app cannot see "live"', () => {
    for (const change of [{ kind: 'removeFromFieldScheme' as const, schemeId: QS.its }, { kind: 'setRequiredInFieldScheme' as const, schemeId: QS.its, required: true }]) {
      const r = impactOf(itsUnseen(), QF.customerImpact, change);
      expect(JSON.stringify(r)).not.toContain('live project the app cannot see');
      expect(schemeRow(r, QS.its).consequence).toContain('but a project the app cannot see uses it (see Not covered)');
    }
  });
});

/** APPS (10036) is not visible to the app; Severity leaves ITS's scheme, so only APPS's scheme (36) holds it. */
function appsUnseenSeverityOnlyOn36(): Snapshot {
  const s = fs();
  s.projects = s.projects.filter((p) => p.id !== QP.APPS);
  s.fieldSchemes = s.fieldSchemes.map((x) => ({
    ...x,
    projectIds: x.projectIds.filter((p) => p !== QP.APPS),
    fieldIds: x.id === QS.its ? x.fieldIds.filter((f) => f !== QF.severity) : x.fieldIds,
  }));
  s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.apps, name: APPS_SCHEME }, QP.APPS, 'APPS')];
  return s;
}

describe('removeFromFieldScheme: only a project the app cannot see uses S, and S is the last scheme holding the field', () => {
  it('the visible filters and the board are listed as MAY_CHANGE F-29, with the reason, and counted in the headline', () => {
    const r = impactOf(appsUnseenSeverityOnlyOn36(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const lead = `Whether this is the last field scheme with a live project that holds the field is unknown: no project the app can see uses "${APPS_SCHEME}", but a project it cannot see does (see Not covered), and whether that project is live (it may be archived) is not known; if it is, `;
    const jql = items(r, 'jql');
    for (const id of [QFILTER.openS1, QFILTER.byImpact]) {
      const row = jql.find((i) => i.objectId === id)!;
      expect(row.effect, id).toBe('MAY_CHANGE');
      expect(row.rule).toBe('F-29');
      expect(row.consequence.startsWith(lead), row.consequence).toBe(true);
    }
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.incident)!;
    expect(board.effect).toBe('MAY_CHANGE');
    expect(board.rule).toBe('F-29');
    expect(board.consequence.startsWith(lead)).toBe(true);
    const scheme = schemeRow(r, QS.apps);
    expect(scheme.effect).toBe('MAY_CHANGE');
    expect(scheme.consequence).toBe(`The field leaves "${APPS_SCHEME}"; no project the app can see uses the scheme, but a project the app cannot see uses it (see Not covered), so what changes in that project is not known; whether "${APPS_SCHEME}" is then the last field scheme with a live project that holds the field is not known either, and the filter and board rows say what follows if it is`);
    expect(r.headline).not.toMatch(/but 1 thing may change/);
    // the four rows above, and the rule scoped to APPS, whose JQL condition may name a field JQL no longer knows
    expect(r.headline).toMatch(/5 things may change/);
    expect(items(r, 'automation').map((i) => `${i.effect} ${i.rule} ${i.projectKeys.join(',')}`)).toEqual(['MAY_CHANGE F-29 APPS']);
    expect(items(r, 'automation')[0]?.consequence).toMatch(/^The rule is scoped to APPS, which the app cannot see \(see Not covered\), so what else changes for it there is not known, but its condition "jira\.jql\.condition" names a field unknown to JQL/);
    expect(items(r, 'data')).toHaveLength(0);
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });

  it('the control: another scheme a visible project uses still holds the field, so only the scheme row', () => {
    const s = appsUnseenSeverityOnlyOn36();
    s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === QS.its ? { ...x, fieldIds: [...x.fieldIds, QF.severity] } : x));
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(all(r)).toHaveLength(1);
    expect(schemeRow(r, QS.apps).consequence).toContain('so what else changes is not known');
  });
});

describe('removeFromFieldScheme: the reason a last-scheme row gives when the doubt is a project the app cannot see', () => {
  /** Scheme 35 no longer holds Severity; CTSIT's scheme (2, no visible project) does. */
  function ctsitHolds(warnings: string[]): Snapshot {
    const s = fs();
    s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === QS.its ? { ...x, fieldIds: x.fieldIds.filter((f) => f !== QF.severity) }
      : x.id === QS.ctsit ? { ...x, fieldIds: [QF.severity] } : x));
    s.stages.fieldSchemes.warnings = warnings;
    return s;
  }
  const check = (r: ImpactReport, reason: string): void => {
    for (const i of [...items(r, 'jql'), ...items(r, 'boards')]) {
      expect(i.effect).toBe('MAY_CHANGE');
      expect(i.consequence).toContain(`holds the field is unknown: ${reason}; if it is, `);
      expect(i.consequence).not.toMatch(/unknown: {2}|: are listed|listed on more than one field scheme/);
    }
    const rule = items(r, 'automation')[0]!;
    expect(rule.consequence).toContain(`(whether no such scheme is left is unknown: ${reason})`);
  };

  it('warnings the fieldSchemes stage did not keep', () => {
    const r = impactOf(ctsitHolds(['… and 4 more warnings not kept']), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(items(r, 'jql').length).toBeGreaterThan(0);
    check(r, 'the fieldSchemes stage did not keep all its warnings, so a project the app cannot see may use another field scheme that holds the field');
  });

  it('a project the app cannot see warned under two schemes', () => {
    const w = [unseenProjectWarning({ id: QS.ctsit, name: CTSIT_SCHEME }, '10099', 'HID'), unseenProjectWarning({ id: QS.ctslab, name: 'CTSLAB scheme' }, '10099', 'HID')];
    const r = impactOf(ctsitHolds(w), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(items(r, 'jql').length).toBeGreaterThan(0);
    check(r, `a project the app cannot see is listed on field scheme "${CTSIT_SCHEME}", which holds the field, and on another one, so it may use "${CTSIT_SCHEME}" (see Not covered)`);
  });
});

describe('field-configuration site, workflow projects not read', () => {
  function unread(): Snapshot {
    const s = quillbrookSnapshot();
    s.workflows = s.workflows.map((w) => (w.id === 'its-incident' ? { ...w, projectIds: [] } : w));
    s.stages.workflows.warnings = ['workflows: 404 on /rest/api/3/workflow/its-incident/projectUsages; the projects using workflow ITS incident workflow could not be read'];
    return s;
  }

  it('removeFromScreen: an ignoreContext-off validator is never said to skip the field where it is not available', () => {
    const r = impactOf(unread(), CF.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsViewEdit });
    const row = transition(r, '31', 'its-incident')!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toContain('(where no context of the field covers the project, the validator already asked for a value no screen there gave, so nothing changes there)');
    expect(row.consequence).not.toContain('the validator skips it');
  });

  it('hide: the joined sentence reads "..., a required-field validator", in lower case', () => {
    const r = impactOf(unread(), CF.severity, { kind: 'hide', configId: CONFIG.itsIncident });
    const row = transition(r, '31', 'its-incident')!;
    expect(row.consequence).toMatch(/^If ITS uses workflow "ITS incident workflow", a required-field validator on a hidden field may block transition "Resolve" there/);
  });
});

describe('setRequiredInFieldScheme with no work types named, on a field already required for some work types', () => {
  /** Target release date is required for Task in the Default Field Scheme; PDASH offers only Task. */
  function taskRequired(): Snapshot {
    const s = fs();
    s.fieldSchemeItems = [...s.fieldSchemeItems, { schemeId: QS.defaultScheme, fieldId: QF.targetRelease, isRequired: false, workTypeIds: [], workTypeRequired: [{ workTypeId: WT.task, isRequired: true }], canRemove: true, canChangeRequired: true }];
    s.projectWorkTypes = s.projectWorkTypes.map((p) => (p.projectId === QP.PDASH ? { ...p, workTypeIds: [WT.task] } : p));
    return s;
  }

  it('the scheme row lists only the projects that change and says which work types already require it, as with W named', () => {
    const r = impactOf(taskRequired(), QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    const row = schemeRow(r, QS.defaultScheme);
    expect(row.projectKeys).toEqual(['PAPI']);
    expect(row.consequence).toBe('"Target release date" becomes required in "Default Field Scheme"; it is already required there for "Task" issues, which stay as they are');
    expect(items(r, 'data')[0]!.projectKeys).toEqual(['PAPI']);
    const named = impactOf(taskRequired(), QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true, workTypeIds: [WT.subtask, WT.story, WT.bug, WT.epic] });
    expect(schemeRow(named, QS.defaultScheme).projectKeys).toEqual(row.projectKeys);
    // the headline names the work types asked for (sorted by name, as the rows do); what it counts is the same
    expect(named.headline.replace(' for "Bug", "Epic", "Story" and "Sub-task" issues', '')).toBe(r.headline);
  });

  it('every project already as asked: nothing else changes, and the row says why', () => {
    const s = taskRequired();
    s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === QS.defaultScheme ? { ...x, projectIds: [QP.PDASH] } : x));
    const r = impactOf(s, QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    expect(all(r)).toHaveLength(1);
    expect(schemeRow(r, QS.defaultScheme).consequence).toBe('"Target release date" becomes required in "Default Field Scheme"; it is already required there for "Task" issues, which stay as they are; in the projects using "Default Field Scheme" (PDASH) it is already required on every work type they have, so nothing else changes');
    expect(schemeRow(r, QS.defaultScheme).projectKeys).toEqual([]);
  });

  it('a scheme-wide setting already as asked: only the work types set otherwise change', () => {
    const s = fs();
    s.fieldSchemeItems = s.fieldSchemeItems.map((i) => (i.schemeId === QS.apps && i.fieldId === QF.severity ? { ...i, workTypeRequired: [{ workTypeId: WT.bug, isRequired: false }] } : i));
    const r = impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    expect(schemeRow(r, QS.apps).consequence).toBe(`"Severity" becomes required in "${APPS_SCHEME}" for "Bug" issues; it is already required there for every other work type`);
  });

  it('a field the scheme gives only some work types, none of which a project of S has that changes: names those work types, never "already required on every work type they have"', () => {
    // Story Points on "Epic" (already required) and "Story" in the Default Field Scheme; PAPI no longer offers "Story"
    const s = fs();
    s.fieldSchemeItems = s.fieldSchemeItems.map((i) => (i.schemeId === QS.defaultScheme && i.fieldId === QF.storyPoints
      ? { ...i, workTypeRequired: [{ workTypeId: WT.epic, isRequired: true }, { workTypeId: WT.story, isRequired: false }] } : i));
    s.projectWorkTypes = s.projectWorkTypes.map((p) => (p.projectId === QP.PAPI ? { ...p, workTypeIds: [WT.task, WT.subtask, WT.bug, WT.epic] } : p));
    const r = impactOf(s, QF.storyPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    expect(all(r)).toHaveLength(1);
    const row = schemeRow(r, QS.defaultScheme);
    expect(row.consequence).toBe('"Story Points" becomes required in "Default Field Scheme" for "Story" issues; it is already required there for "Epic" issues, which stay as they are; none of the projects using "Default Field Scheme" (PAPI, PDASH) has those work types, so nothing else changes');
    expect(row.consequence).not.toContain('on every work type they have');
    expect(row.summary).toBe('Story Points becomes required in this scheme for "Story" issues, nothing else changes');
    expect(summaryFits(row.summary)).toBe(true);
    expect(row.projectKeys).toEqual([]);
    expect(read('README.md')).toContain('says "none of the projects using S (PAPI, PDASH) has those work types", listing every live project of S');
    expect(read('docs/field-schemes.md')).toContain('"already required on every work type they have" is said only when the change reaches every work type');
  });
});
