// Regression tests for the impact engine.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addWarning } from '../../src/crawl/shared';
import { shortenWorkTypes, unsureSummary } from '../../src/impact/change-scheme';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QP, QS, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const ROOT = new URL('../../', import.meta.url);
const LIVE_SNAPSHOT = new URL('scripts/out/live/snapshot.json', ROOT);
const live = (): Snapshot => JSON.parse(readFileSync(LIVE_SNAPSHOT, 'utf8')) as Snapshot;
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8').replace(/\s+/g, ' ');
const transition = (r: ImpactReport, id: string): ImpactItem | undefined => items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/${id}`);

/** The snapshot with a project also listed on another field scheme, and the fieldSchemes warning the crawl gives for it. */
function alsoOn(s: Snapshot, projectId: string, key: string, schemeId: string): Snapshot {
  s.fieldSchemes = (s.fieldSchemes ?? []).map((sc) => (sc.id === schemeId ? { ...sc, projectIds: [...sc.projectIds, projectId] } : sc));
  const on = (s.fieldSchemes ?? []).filter((sc) => sc.projectIds.includes(projectId)).map((sc) => sc.id);
  const warnings = [...s.stages.fieldSchemes.warnings];
  addWarning(warnings, `fieldSchemes: project ${key} is listed on schemes ${on.join(', ')}; the app cannot tell which one Jira uses`);
  s.stages.fieldSchemes.warnings = warnings;
  return s;
}

/** The snapshot with the field taken out of a field scheme (as if it had been removed there). */
function without(s: Snapshot, fieldId: string, schemeId: string): Snapshot {
  s.fieldSchemes = (s.fieldSchemes ?? []).map((sc) => (sc.id === schemeId ? { ...sc, fieldIds: sc.fieldIds.filter((f) => f !== fieldId) } : sc));
  s.fieldSchemeItems = (s.fieldSchemeItems ?? []).filter((i) => !(i.schemeId === schemeId && i.fieldId === fieldId));
  return s;
}

/** A rule on the field, copied from the Start work validator. */
function addRule(s: Snapshot, rule: Partial<Snapshot['workflowRuleRefs'][number]>, before = false): void {
  const base = s.workflowRuleRefs.find((r) => r.fieldId === QF.severity && r.ruleKind === 'validator')!;
  const ref = { ...base, ...rule };
  if (before) s.workflowRuleRefs.splice(s.workflowRuleRefs.indexOf(base), 0, ref);
  else s.workflowRuleRefs.push(ref);
}

describe('delete names only the projects where a required-field validator still checks the field', () => {
  it('Severity out of scheme 35 (ITS): Start work is MAY_CHANGE in APPS only, and says ITS already skips it', () => {
    const r = impactOf(without(fs(), QF.severity, QS.its), QF.severity, { kind: 'delete' });
    const start = transition(r, '21')!;
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.rule).toBe('F-09');
    expect(start.projectKeys).toEqual(['APPS']);
    expect(start.consequence).toContain('is used in APPS; in ITS, where the field is not available, the validator already lets the transition through without a value');
    expect(start.consequence).not.toContain('is used in APPS, ITS');
    expect(start.summary).toBe('Start work stops requiring Severity in APPS while the field is in the trash');
    expect(summaryFits(start.summary)).toBe(true);
  });

  it('the Reopen post function stays BREAKS on every project of the workflow, and says the 422 outside the field was not tested', () => {
    const r = impactOf(without(fs(), QF.severity, QS.its), QF.severity, { kind: 'delete' });
    const reopen = transition(r, '41')!;
    expect(reopen.effect).toBe('BREAKS');
    expect(reopen.projectKeys).toEqual(['APPS', 'ITS']);
    expect(reopen.consequence).toContain('is used in APPS, ITS; whether it also fails in ITS, where the field is not available, was not tested');
  });

  it('a condition outside the field\'s projects says whether it is hidden there was not tested', () => {
    const s = without(fs(), QF.severity, QS.its);
    addRule(s, { transitionId: '51', transitionName: 'Escalate', ruleKind: 'condition', ruleType: 'system:check-field-value', ruleSubType: null, path: 'parameters.fieldId' });
    const row = transition(impactOf(s, QF.severity, { kind: 'delete' }), '51')!;
    expect(row.effect).toBe('BREAKS');
    expect(row.consequence).toContain('whether it is also hidden in ITS, where the field is not available, was not tested');
  });

  it('a validator whose every workflow project lacks the field is NONE: it already skips the field', () => {
    const s = without(without(fs(), QF.severity, QS.its), QF.severity, QS.apps);
    const start = transition(impactOf(s, QF.severity, { kind: 'delete' }), '21')!;
    expect(start.effect).toBe('NONE');
    expect(start.projectKeys).toEqual(['APPS', 'ITS']);
    expect(start.summary).toBe('Not affected: the validator already skips the field in APPS, ITS');
    expect(start.consequence).toMatch(/^Nothing changes for this validator: in APPS, ITS, where the field is not available, .*; workflow "Quillbrook incident workflow" is used in APPS, ITS$/);
  });

  it('the field in both projects: the row is as before (every project, no note)', () => {
    const start = transition(impactOf(fs(), QF.severity, { kind: 'delete' }), '21')!;
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.projectKeys).toEqual(['APPS', 'ITS']);
    expect(start.summary).toBe('Start work stops requiring Severity while the field is in the trash');
    expect(start.consequence).not.toContain('not available');
  });

  it.runIf(existsSync(LIVE_SNAPSHOT))('live snapshot, Severity out of 35: the comparer\'s variant names APPS only', () => {
    const r = impactOf(without(live(), QF.severity, QS.its), QF.severity, { kind: 'delete' });
    const start = items(r, 'workflows').find((i) => i.objectId.endsWith('/21'))!;
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.projectKeys).toEqual(['APPS']);
    expect(start.consequence).not.toContain('is used in APPS, ITS');
  });
});

describe('removeFromFieldScheme, a board located in R that also shows projects keeping the field', () => {
  const shapedLike43 = (): Snapshot => {
    const s = fs();
    s.boards = s.boards.map((b) => (b.id === QBOARD.platform ? { ...b, projectIds: [QP.APPS, QP.ITS, QP.PAPI, QP.PDASH] } : b));
    return s;
  };

  it('Story Points out of scheme 1: board 43 (shows APPS, which keeps it through 36) is MAY_CHANGE F-13', () => {
    const r = impactOf(shapedLike43(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.platform)!;
    expect(board.effect).toBe('MAY_CHANGE');
    expect(board.rule).toBe('F-13');
    expect(board.summary).toBe("The board's estimates of issues from PAPI may stop");
    expect(board.consequence).toContain('the field stays in APPS, whose issues the board can also show');
    expect(board.consequence).toContain('what Jira does with a board whose location lacks the field was not tested');
    expect(board.summary).not.toMatch(/estimates stop|can no longer be entered/);
  });

  it('board 40 (shows only PAPI) stays BREAKS F-13', () => {
    const r = impactOf(shapedLike43(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.papi)!;
    expect(board.effect).toBe('BREAKS');
    expect(board.summary).toBe("Estimates can no longer be entered or seen on the board's issues: PAPI loses the field");
  });

  it('when no project the board shows keeps the field, board 43 stays BREAKS', () => {
    const s = without(shapedLike43(), QF.storyPoints, QS.apps);
    const r = impactOf(s, QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    expect(items(r, 'boards').find((i) => i.objectId === QBOARD.platform)?.effect).toBe('BREAKS');
  });

  it.runIf(existsSync(LIVE_SNAPSHOT))('live snapshot: Story Points out of scheme 1 gives board 43 MAY_CHANGE', () => {
    const s = live();
    const field = s.boards.find((b) => b.id === QBOARD.platform)?.estimationFieldId;
    if (!field) return;
    const r = impactOf(s, field, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.platform && i.rule === 'F-13');
    if (!board) return;
    expect(board.effect).toBe('MAY_CHANGE');
    expect(board.summary).not.toMatch(/estimates stop|can no longer be entered/);
  });

  it('the README Verdict table has the row', () => {
    expect(read('README.md')).toContain('| removeFromFieldScheme | boards | the same board, located in R, when it also shows projects outside R where the field stays available');
  });
});

describe('the unsure work-type rewrite never cuts the outcome out', () => {
  const NAMES = ['Epic', 'Task', 'Sub-task', 'Story', 'Bug', 'Submit a request or incident', 'Ask a question', 'Emailed request'];

  it('shortenWorkTypes replaces only the work-type phrase, never from "on <transition>"', () => {
    const long = 'The validator on Resolve may stop checking the field on "Task" issues in ITS (not tested)';
    expect(shortenWorkTypes(long, NAMES)).toBe('The validator on Resolve may stop checking the field on some work types in ITS (not tested)');
    expect(shortenWorkTypes(long)).toBe('The validator on Resolve may stop checking the field on some work types in ITS (not tested)');
    expect(shortenWorkTypes('Values on "Bug", "Task" and "Ask a question" issues in ITS stay', NAMES)).toBe('Values on some work types in ITS stay');
    expect(shortenWorkTypes('Values on "Ask a question" issues in ITS', NAMES)).toBe('Values on some work types in ITS');
    expect(shortenWorkTypes('The validator on Close issues may stop checking the field', NAMES)).toBeNull();
  });

  it('unsureSummary keeps "may stop checking" for the other-validator row', () => {
    const out = unsureSummary('The validator on Resolve may stop checking the field on "Task" issues in ITS (not tested)', 'MAY_CHANGE', 'MAY_CHANGE', 'ITS', 'uses', 'Severity', NAMES);
    expect(out).toContain('may stop checking');
    expect(summaryFits(out)).toBe(true);
  });

  it('the reported scenario on the fixture: ITS also on 36, a fieldHasSingleValue validator on Resolve, Task out of 35', () => {
    const s = alsoOn(fs(), QP.ITS, 'ITS', QS.apps);
    addRule(s, { transitionId: '31', transitionName: 'Resolve', ruleSubType: 'fieldHasSingleValue', path: 'parameters.fieldKey', hasScreen: false, transitionScreenId: null });
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.task] });
    const row = transition(r, '31')!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.summary).toContain('may stop checking');
    expect(row.summary).not.toBe('The validator on some work types in ITS (not tested), if ITS uses this scheme');
  });

  it.runIf(existsSync(LIVE_SNAPSHOT))('the same on the live snapshot', () => {
    const s = alsoOn(live(), QP.ITS, 'ITS', QS.apps);
    addRule(s, { transitionId: '31', transitionName: 'Resolve', ruleSubType: 'fieldHasSingleValue', path: 'parameters.fieldKey', hasScreen: false, transitionScreenId: null });
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.task] });
    expect(all(r).find((i) => i.objectId.endsWith('/31'))?.summary).toContain('may stop checking');
  });
});

describe('rename, a transition with a condition and a validator on the field', () => {
  it('the merged item gets the validator summary and says the shared clause once', () => {
    const s = fs();
    addRule(s, { ruleKind: 'condition', ruleType: 'system:check-field-value', ruleSubType: null, path: 'parameters.fieldId' }, true);
    const start = transition(impactOf(s, QF.severity, { kind: 'rename', newName: 'Incident severity' }), '21')!;
    expect(start.effect).toBe('COSMETIC');
    expect(start.summary).toBe('Nothing stops working, a custom error message may still say the old name');
    expect(start.consequence.split('the workflow editor shows the new name').length).toBe(2);
    expect(start.consequence).toContain('keeps the old name');
  });

  it('a transition with only a post function keeps "Shows the new name"', () => {
    const reopen = transition(impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Incident severity' }), '41')!;
    expect(reopen.summary).toBe('Shows the new name, nothing stops working');
    expect(reopen.consequence).toBe('The rule refers to the field by id; the workflow editor shows the new name');
  });
});

describe('the setRequiredInFieldScheme scheme row keeps its own summary when a project is unsure', () => {
  it('Severity required in 35 with ITS also on 36: the summary is the scheme\'s fact, the consequence says what is conditional', () => {
    const s = alsoOn(fs(), QP.ITS, 'ITS', QS.apps);
    const row = items(impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'fieldSchemes')[0]!;
    expect(row.effect).toBe('COSMETIC');
    expect(row.rule).toBe('FS-01');
    expect(row.summary).toBe('Severity becomes required in this scheme');
    expect(row.consequence).toContain('so what this means for ITS holds only if it uses');
  });

  it('with a work type: "Root cause becomes required in this scheme for Task", no condition', () => {
    const s = alsoOn(fs(), QP.ITS, 'ITS', QS.apps);
    const row = items(impactOf(s, QF.rootCause, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.task] }), 'fieldSchemes')[0]!;
    expect(row.summary).not.toContain('if ITS uses this scheme');
    expect(row.summary).toMatch(/^Root cause becomes required in this scheme/);
  });

  it('the removal scheme row keeps its condition (it is about ITS)', () => {
    const s = alsoOn(fs(), QP.ITS, 'ITS', QS.apps);
    const row = items(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its }), 'fieldSchemes')[0]!;
    expect(row.summary).toContain('if ITS uses this scheme');
  });
});
