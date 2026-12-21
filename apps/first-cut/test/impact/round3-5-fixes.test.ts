// Regression tests for the impact engine.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { emptyClauseUse } from '../../src/impact/jql-scope';
import { mergeBoardConsequences } from '../../src/impact/dependents';
import { NARROW_VALIDATOR_VERDICTS, SET_REQUIRED_TRANSITION_SCREEN_VERDICT, TRASHED_EMPTY_BOARD_NONE, TRASHED_EMPTY_MATCHES_NONE } from '../../src/impact/verdicts';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { F, P, quillbrookSnapshot } from '../fixtures/snapshot';
import { QF, QP, QS, QSCREEN, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const find = (r: ImpactReport, kind: string, id: string): ImpactItem | undefined => all(r).find((i) => i.objectKind === kind && i.objectId === id);
const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const owner = { sharing: 'private', favouritedCount: 0, subscriptionCount: 0 };

describe('narrowContext x an ignoreContext-off validator is MAY_CHANGE and says it was not tested', () => {
  it('Resolve (ignoreContext off) in ITS: MAY_CHANGE F-09, "may no longer complete", with the not-tested note; README row 193 agrees', () => {
    expect(NARROW_VALIDATOR_VERDICTS.off.effect).toBe('MAY_CHANGE');
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.APPS, P.PAPI, P.PDASH] });
    const resolve = items(r, 'workflows').find((i) => i.objectId === 'its-incident/31');
    expect(resolve).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09' });
    expect(resolve?.consequence).toContain('may no longer complete transition "Resolve"');
    expect(resolve?.consequence).toContain('(not tested on a field-configuration site;');
    expect(resolve?.consequence).not.toContain('can no longer complete');
    expect(read('README.md')).toContain('| narrowContext | workflows | required-field validator in a dropped project: ignoreContext on (stops requiring the field) / off (documented to block issues without a value; not tested) / unreadable | MAY_CHANGE | F-09 (reused) |');
  });
});

describe('the Make-required transition-screen row hedges its outcome', () => {
  it('Customer impact required in 36: Start work is MAY_CHANGE F-26, "is expected to ask for a value", never "must be given one"', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    const start = items(r, 'workflows').find((i) => i.objectKind === 'transition');
    expect(start).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    expect(start?.consequence).toBe('Transition "Start work" in APPS shows screen "Quillbrook incident screen", which holds "Customer impact"; Jira marks a field the field scheme requires as required on a transition screen (seen in the transitions metadata), so completing "Start work" there is expected to ask for a value on issues without one (the transition itself was not run)');
    expect(SET_REQUIRED_TRANSITION_SCREEN_VERDICT.consequence('"t"', 'A', '"S"', '"F"', 'Bug issues')).not.toContain('must be given');
    expect(read('docs/field-schemes.md')).not.toContain('must be given one to complete');
  });
});

/** Live-like snapshot plus filter 10090 (and board 90 on it) whose JQL is given, naming Severity by cf[10114]. */
function withEmptyFilter(jql: string, sub: string | null = null): Snapshot {
  const s = fs();
  s.filters.push({ id: '10090', name: 'Apps without severity', jql, sharedProjectIds: [], ...owner });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10090', subId: null, fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' });
  const base = s.boards[0]!;
  s.boards.push({ ...base, id: '90', name: 'Unsorted incidents', filterId: '10090', quickFilters: [], subFilterJql: sub, estimationFieldId: null, rankFieldId: null });
  return s;
}

describe('delete x a cf[N] EMPTY clause matches no issue [P3]', () => {
  it('emptyClauseUse tells "every match needs EMPTY" from "some" and "none"', () => {
    const ix = buildIndex(fs());
    const sev = ix.fieldsById.get(QF.severity)!;
    expect(emptyClauseUse(ix, 'project = APPS AND cf[10114] is EMPTY ORDER BY created DESC', sev)).toBe('all');
    expect(emptyClauseUse(ix, 'cf[10114] = EMPTY', sev)).toBe('all');
    expect(emptyClauseUse(ix, 'cf[10114] in (EMPTY, NULL) AND status = Open', sev)).toBe('all');
    expect(emptyClauseUse(ix, '(cf[10114] is EMPTY AND project = APPS) OR (cf[10114] is EMPTY AND project = ITS)', sev)).toBe('all');
    expect(emptyClauseUse(ix, 'cf[10114] is EMPTY OR status = Open', sev)).toBe('some');
    expect(emptyClauseUse(ix, 'cf[10114] in (EMPTY, "S1 Critical")', sev)).toBe('some');
    expect(emptyClauseUse(ix, 'cf[10114] is not EMPTY', sev)).toBe('none');
    expect(emptyClauseUse(ix, 'NOT cf[10114] is EMPTY', sev)).toBe('none');
    expect(emptyClauseUse(ix, 'cf[10114] = "S1 Critical"', sev)).toBe('none');
    expect(emptyClauseUse(ix, 'cf[10115] is EMPTY', sev)).toBe('none');
  });

  it('filter 10090 "project = APPS AND cf[10114] is EMPTY" and board 90 on it: both BREAKS F-06, the board shows none, nothing "may look unchanged"', () => {
    const r = impactOf(withEmptyFilter('project = APPS AND cf[10114] is EMPTY ORDER BY created DESC'), QF.severity, { kind: 'delete' });
    const filter = find(r, 'filter', '10090');
    expect(filter).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(filter?.consequence).toBe(`The filter's JQL names a field in the trash: Jira's JQL validation reports "Field 'cf[10114]' does not exist or you do not have permission to view it."; it matches only issues without a value in the field, and ${TRASHED_EMPTY_MATCHES_NONE}, so the filter and every board, dashboard gadget and subscription on it get none; restoring the field from the trash within 60 days repairs it`);
    const board = find(r, 'board', '90');
    expect(board).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(board?.consequence).toContain(TRASHED_EMPTY_BOARD_NONE);
    expect(board?.consequence).not.toContain('may look unchanged');
    // the existing cf[N] filter 10053 ("cf[10114] is not EMPTY ...") keeps its row, and its board-less wording
    expect(find(r, 'filter', '10053')?.consequence).toContain('so the issues it matches through that clause may still come back or drop out');
  });

  it('an EMPTY clause OR-ed with another: the issues matched through it drop out; the board may show fewer (MAY_CHANGE)', () => {
    const r = impactOf(withEmptyFilter('project = APPS AND (cf[10114] is EMPTY OR status = Open)'), QF.severity, { kind: 'delete' });
    expect(find(r, 'filter', '10090')).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(find(r, 'filter', '10090')?.consequence).toContain('so the issues it matched through its EMPTY clause on the field drop out');
    const board = find(r, 'board', '90');
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06' });
    expect(board?.consequence).toContain('so the board may show fewer issues');
  });

  it('a sub-filter "cf[10114] is EMPTY" on a board: BREAKS, the board shows none; the merged board item says it once', () => {
    const s = withEmptyFilter('project = APPS AND cf[10114] is EMPTY', 'cf[10114] is EMPTY');
    s.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: '90', subId: null, fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' });
    const board = find(impactOf(s, QF.severity, { kind: 'delete' }), 'board', '90');
    expect(board).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(board?.consequence.split(TRASHED_EMPTY_BOARD_NONE).length).toBe(2);
    expect(mergeBoardConsequences([`A: x; ${TRASHED_EMPTY_BOARD_NONE}; restoring r`, 'B: y; so the board may look unchanged; restoring r'])).not.toContain('may look unchanged');
  });

  it('a quick filter "cf[10114] is EMPTY": BREAKS, it matches none', () => {
    const s = fs();
    s.boards[0]!.quickFilters.push({ id: '95', name: 'No severity', jql: 'cf[10114] is EMPTY' });
    s.jqlFieldRefs.push({ sourceKind: 'board_quick_filter', sourceId: s.boards[0]!.id, subId: '95', fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' });
    const quick = all(impactOf(s, QF.severity, { kind: 'delete' })).find((i) => i.consequence.startsWith("The quick filter's JQL"));
    expect(quick).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(quick?.consequence).toContain('so the quick filter matches none');
  });
});

/** APPS listed on scheme 35 (Severity optional) as well as 36 (Severity required), in the order given. */
function appsOnTwoSchemes(first: '35' | '36'): Snapshot {
  const s = fs();
  s.fieldSchemes!.find((x) => x.id === QS.its)!.projectIds.push(QP.APPS);
  if (first === '36') {
    const i35 = s.fieldSchemes!.findIndex((x) => x.id === QS.its);
    const i36 = s.fieldSchemes!.findIndex((x) => x.id === QS.apps);
    const [a, b] = [s.fieldSchemes![i35]!, s.fieldSchemes![i36]!];
    s.fieldSchemes![i35] = b;
    s.fieldSchemes![i36] = a;
  }
  return s;
}

describe('removeFromScreen on a project listed on two field schemes does not depend on snapshot order', () => {
  it('APPS on 35 and 36, either order: the same MAY_CHANGE F-26 row that says it holds only if APPS uses "Quillbrook Apps field scheme"', () => {
    const texts = (['35', '36'] as const).map((first) => {
      const r = impactOf(appsOnTwoSchemes(first), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
      const apps = items(r, 'screens').find((i) => i.objectKind === 'project' && i.objectId === QP.APPS);
      expect(apps).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
      expect(apps?.what).toBe('"Severity" is required in APPS if it uses "Quillbrook Apps field scheme", and screen "Quillbrook incident screen" is its create screen');
      expect(apps?.consequence).toContain('Jira refuses to create issues in APPS without "Severity"');
      expect(apps?.consequence).toContain('APPS is listed on more than one field scheme');
      expect(apps?.consequence).toContain('so this holds there only if it uses "Quillbrook Apps field scheme"');
      // only the order the schemes are listed in may differ
      return { apps: apps?.consequence.replace(/ \([^()]*field scheme[^()]*\), and the crawl/, ', and the crawl'), headline: r.headline };
    });
    expect(texts[0]).toEqual(texts[1]);
    expect(texts[0]?.headline).toBe('Removing "Severity" from screen "Quillbrook incident screen" breaks 1 thing across 2 projects; 1 thing may change.');
  });

  it('when both schemes require the field, the row stays BREAKS', () => {
    const s = appsOnTwoSchemes('35');
    s.fieldSchemeItems!.push({ schemeId: QS.its, fieldId: QF.severity, isRequired: true, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true });
    const apps = items(impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), 'screens').find((i) => i.objectId === QP.APPS);
    expect(apps).toMatchObject({ effect: 'BREAKS', rule: 'F-26' });
  });

  it('requirementUnder reads each scheme; requirementIn stays the first listing scheme', () => {
    const ix = buildIndex(appsOnTwoSchemes('35'));
    expect(ix.requirementUnder(ix.fieldSchemesById.get(QS.apps)!, QF.severity, QP.APPS)).toEqual({ workTypeIds: 'all', source: 'field scheme "Quillbrook Apps field scheme"' });
    expect(ix.requirementUnder(ix.fieldSchemesById.get(QS.its)!, QF.severity, QP.APPS)).toBeNull();
  });
});

/** ITS moved from scheme 35 to 36, so 36 lists APPS and ITS, each on one scheme. */
function itsOn36(): Snapshot {
  const s = fs();
  s.fieldSchemes!.find((x) => x.id === QS.its)!.projectIds = [];
  s.fieldSchemes!.find((x) => x.id === QS.apps)!.projectIds.push(QP.ITS);
  return s;
}

describe('removeFromFieldScheme with work types names only the work types each project has', () => {
  it('Severity off Bug and Ask a question in 36 (APPS only): every sentence says Bug, never Ask a question', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug, WT.askQuestion] });
    const scheme = items(r, 'fieldSchemes')[0];
    expect(scheme?.consequence).toContain('it is no longer available on "Bug" issues in APPS');
    const texts = all(r).filter((i) => i.objectKind !== 'fieldScheme').map((i) => i.consequence);
    for (const t of texts) expect(t).not.toContain('Ask a question');
    const start = items(r, 'workflows').find((i) => i.objectId.endsWith('/21'));
    expect(start?.consequence).toContain('Transition "Start work" in APPS is expected to stop requiring "Severity" on "Bug" issues:');
    expect(items(r, 'jql')[0]?.consequence).toContain('although the field is hidden on "Bug" issues there');
  });

  it('36 listing APPS and ITS: each project is named with its own work types', () => {
    const r = impactOf(itsOn36(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug, WT.askQuestion] });
    const each = 'on "Bug" issues in APPS and on "Ask a question" issues in ITS';
    expect(items(r, 'fieldSchemes')[0]?.consequence).toContain(`it is no longer available ${each}`);
    const start = items(r, 'workflows').find((i) => i.objectId.endsWith('/21'));
    // A removal from some work types was not tested, so the sentence says so
    expect(start?.consequence).toBe(`Transition "Start work" is expected to stop requiring "Severity" ${each}: Jira skipped a field the project's field scheme did not hold, whatever ignoreContext said, when the field left a project's whole field scheme (a removal from some work types was not tested); on other work types it still requires it (which work type uses which workflow was not read)`);
    const reopen = items(r, 'workflows').find((i) => i.objectId.endsWith('/41'));
    expect(reopen?.consequence).toContain(`The field is no longer available ${each};`);
    const jql = find(r, 'filter', '10052');
    expect(jql?.consequence).toBe(`The JQL stays valid and still matches any values stored in APPS, ITS, although the field is hidden ${each}`);
    const screens = items(r, 'screens').map((i) => i.consequence);
    expect(screens).toContain('Users in APPS no longer see the field on "Quillbrook incident screen" for "Bug" issues, although the screen still lists it');
    expect(screens).toContain('Users in ITS no longer see the field on "Quillbrook incident screen" for "Ask a question" issues, although the screen still lists it');
    // the automation rule is scoped to APPS: Bug only
    for (const t of items(r, 'automation').map((i) => i.consequence)) expect(t).not.toContain('Ask a question');
  });
});
