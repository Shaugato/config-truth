// Regression tests for the impact engine, from checks on a live test site (JQL, workflows, screens, portal, boards, field schemes and
// the engine), on the field-schemes fixture
// (the seeded test-site state), and on the live snapshot when scripts/out/live/snapshot.json is present.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildIndex } from '../../src/impact/index';
import { impactOf } from '../../src/impact/engine';
import { BOARD_OPEN_NOTE } from '../../src/impact/dependents';
import { jqlProjectScope } from '../../src/impact/jql-scope';
import { CREATE_ACTIONS_LINE, TRANSITION_SCREENS_LINE } from '../../src/impact/text';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QP, QS, QSCREEN, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const label = (i: ImpactItem | undefined): string => `${i?.effect} ${i?.rule} ${i?.objectId} ${i?.projectKeys.join(',')}`;
const LIVE = new URL('../../scripts/out/live/snapshot.json', import.meta.url);
const live = (): Snapshot => JSON.parse(readFileSync(LIVE, 'utf8')) as Snapshot;

describe('1. a filter with no project clause reaches where the field is available, board or no board', () => {
  it('filter 10053 (shared with APPS only, no board) reaches APPS and ITS for Customer impact; the headlines say 2 projects', () => {
    const del = impactOf(fs(), QF.customerImpact, { kind: 'delete' });
    expect(items(del, 'jql').map(label)).toEqual([`BREAKS F-06 ${QFILTER.byImpact} APPS,ITS`]);
    expect(del.headline).toBe('Deleting "Customer impact" breaks 2 things across 2 projects (any values stored in 2 projects); 1 thing may change.');
    const ren = impactOf(fs(), QF.customerImpact, { kind: 'rename', newName: 'Customer reach' });
    expect(ren.headline).toBe('Renaming "Customer impact" to "Customer reach" breaks 1 thing across 2 projects.');
  });

  it('a filter with a project clause reaches its shares, boards and the projects its clause names; a board on an open filter reaches where the field is available', () => {
    const s = fs();
    s.filters.push({ ...s.filters[0]!, id: '10099', name: 'PAPI severity', jql: 'project = PAPI AND Severity = "S1 Critical"', sharing: 'private', sharedProjectIds: [] });
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10099', subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
    const r = impactOf(s, QF.severity, { kind: 'delete' });
    expect(items(r, 'jql').find((i) => i.objectId === '10099')?.projectKeys).toEqual(['PAPI']);
    // the fixture's board 43 has no board project list; its filter names no project: Target release date is in all four
    const board = items(impactOf(fs(), QF.targetRelease, { kind: 'delete' }), 'boards').find((i) => i.objectId === QBOARD.platform);
    expect(board?.projectKeys).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
  });

  it('jqlProjectScope reads AND-ed project clauses only', () => {
    const ix = buildIndex(fs());
    const scope = (jql: string): string => {
      const s = jqlProjectScope(ix, jql);
      return s.kind === 'set' ? `set ${s.ids.join(',')}` : s.kind;
    };
    expect(scope('project in (APPS, ITS) AND Severity = "S1 Critical" ORDER BY created DESC')).toBe(`set ${QP.APPS},${QP.ITS}`);
    expect(scope('cf[10114] is not EMPTY AND "Customer impact" in ("Most customers") ORDER BY Severity ASC')).toBe('any');
    expect(scope('project = "APPS" ORDER BY Rank ASC')).toBe(`set ${QP.APPS}`);
    expect(scope('project = APPS OR Severity = S1')).toBe('any');
    expect(scope('NOT project = APPS')).toBe('any');
    expect(scope('project != APPS')).toBe('any');
    expect(scope('(project = APPS AND Severity = S1) OR project = ITS')).toBe(`set ${QP.APPS},${QP.ITS}`);
    expect(scope('project in projectsLeadByUser() AND Severity = S1')).toBe('unknown');
    expect(scope('project = NOPE')).toBe('unknown');
    expect(scope('project = 10037')).toBe(`set ${QP.PAPI}`);
  });

  it.skipIf(!existsSync(LIVE))('live snapshot: 10053 reaches APPS and ITS for Customer impact, 10056 and board 43 stay at four', () => {
    const del = impactOf(live(), QF.customerImpact, { kind: 'delete' });
    expect(items(del, 'jql').find((i) => i.objectId === QFILTER.byImpact)?.projectKeys.sort()).toEqual(['APPS', 'ITS']);
    expect(del.headline).toMatch(/across 2 projects/);
    const td = impactOf(live(), QF.targetRelease, { kind: 'delete' });
    expect(items(td, 'jql').find((i) => i.objectId === QFILTER.nextRelease)?.projectKeys).toHaveLength(4);
    expect(items(td, 'boards').find((i) => i.objectId === QBOARD.platform)?.projectKeys).toHaveLength(4);
  });
});

describe('2. delete and rename x a by-name where clause with the field in ORDER BY too: the sort error is quoted', () => {
  const SORT = `"Not able to sort using field 'Target release date'."`;
  it('delete: filter 10056 and board 43 quote both errors, and say nothing about another order', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'delete' });
    for (const item of [items(r, 'jql')[0], items(r, 'boards').find((i) => i.objectId === QBOARD.platform)]) {
      expect(item?.consequence).toContain(`Jira's JQL validation reports "Field 'Target release date' does not exist or you do not have permission to view it." and ${SORT}`);
      expect(item?.consequence).not.toContain('another order');
    }
  });

  it('rename: the sort error is "likely" (not tested for an old name)', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'rename', newName: 'Release date' });
    for (const item of [items(r, 'jql')[0], items(r, 'boards')[0]]) {
      expect(item).toMatchObject({ effect: 'BREAKS', rule: 'F-01' });
      expect(item?.consequence).toContain(`does not exist or you do not have permission to view it." and likely also ${SORT} (seen for a trashed and a never-existing field; sorting by a renamed field's old name was not tested)`);
    }
  });

  it('a cf[N] where clause keeps its own sort clause and the order note (unchanged)', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'delete' });
    const byImpact = items(r, 'jql').find((i) => i.objectId === QFILTER.byImpact);
    expect(byImpact?.consequence).toContain(`its ORDER BY names the field too, and validation also reports "Not able to sort using field 'Severity'."`);
    expect(byImpact?.consequence).toContain('so whatever it returns may come back in another order');
  });
});

describe('3. removeFromScreen x a screenless required-field validator where no edit screen holds the field: BREAKS F-30', () => {
  it('Customer impact off 10062: Resolve is BREAKS in APPS and ITS, as Start work is for Severity', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    expect(items(r, 'workflows').map(label)).toEqual([`BREAKS F-30 ${WORKFLOW}/31 APPS,ITS`]);
    expect(items(r, 'workflows')[0]?.consequence).toBe('Issues without a value in "Customer impact" can no longer complete transition "Resolve" from Jira\'s screens in APPS, ITS: it has no screen of its own, and no edit screen there holds the field any more; a REST edit may still set it first (not tested for a field the project\'s field scheme leaves optional: Jira accepted a REST edit of a field on no screen that the project\'s field scheme required)');
    expect(r.headline).toBe('Removing "Customer impact" from screen "Quillbrook incident screen" breaks 1 thing across 2 projects.');
  });

  it('stays MAY_CHANGE when the transition\'s screen is not recorded, or when the field\'s availability is unknown', () => {
    const unknownScreen = fs();
    unknownScreen.workflowRuleRefs.find((r) => r.transitionId === '31')!.hasScreen = null;
    const a = items(impactOf(unknownScreen, QF.customerImpact, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), 'workflows')[0];
    expect(a).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-30' });
    expect(a?.consequence).toContain('whether it shows a screen of its own was not recorded');
    // APPS and ITS on no recorded field scheme: whether the field is available there is unknown
    const unsure = fs();
    unsure.fieldSchemes = unsure.fieldSchemes!.map((sc) => ({ ...sc, projectIds: sc.projectIds.filter((p) => p !== QP.APPS && p !== QP.ITS) }));
    const b = items(impactOf(unsure, QF.customerImpact, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), 'workflows')[0];
    expect(b).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-30' });
  });

  it.skipIf(!existsSync(LIVE))('live snapshot: Customer impact off 10062 gives BREAKS F-30 for Resolve', () => {
    const r = impactOf(live(), QF.customerImpact, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    expect(items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/31`)).toMatchObject({ effect: 'BREAKS', rule: 'F-30' });
  });
});

describe('4 and 7. "Make required" data row: the edit-screen clause follows the screens of the projects', () => {
  const NONE_TAIL = (keys: string): string => `no edit screen in ${keys} shows the field, so nothing on Jira's screens asks for a value there; a REST edit can still set it on issues without one (a REST edit set a field that was on no screen; other ways in, such as automation or import, were not tested)`;
  const LEAD = 'Existing issues without a value are not blocked by an API edit of other fields or by a transition without a screen';

  it('Effort points in scheme 35 (on no screen): no edit screen in ITS shows it', () => {
    const data = items(impactOf(fs(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'data')[0];
    expect(data).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    expect(data?.consequence).toBe(`${LEAD}; ${NONE_TAIL('ITS')}`);
    const td = items(impactOf(fs(), QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true }), 'data')[0];
    expect(td?.consequence).toBe(`${LEAD}; ${NONE_TAIL('PAPI, PDASH')}`);
  });

  it('Severity in scheme 35 (screen 10062 holds it): the edit screen marks it required', () => {
    const data = items(impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'data')[0];
    expect(data?.consequence).toBe(`${LEAD}; the edit screen marks the field required, so an edit there may ask for a value (not tested)`);
  });

  it('only some projects have an edit screen holding it: those screens are named', () => {
    const s = fs();
    s.screenFieldUses.push({ fieldId: QF.targetRelease, screenId: QSCREEN.papiDefault });
    const data = items(impactOf(s, QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true }), 'data')[0];
    expect(data?.consequence).toBe(`${LEAD}; in PAPI the edit screen "PAPI: Scrum Default Issue Screen" marks the field required, so an edit there may ask for a value (not tested); ${NONE_TAIL('PDASH')}`);
  });

  it.skipIf(!existsSync(LIVE))('live snapshot: Effort points in scheme 35', () => {
    const data = items(impactOf(live(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'data')[0];
    expect(data?.consequence).toContain(NONE_TAIL('ITS'));
    expect(data?.consequence).not.toContain('the edit screen marks the field required');
  });
});

describe('5. the portal area is titled "Request types"', () => {
  it('a report with request types off the portal does not call the group "Portal request types"', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    expect(r.groups.find((g) => g.area === 'portal')?.title).toBe('Request types');
  });
});

describe('6. a board whose filter names no project says why it reaches every project', () => {
  it('board 43 says so; board 42 (project clause) does not', () => {
    const td = items(impactOf(fs(), QF.targetRelease, { kind: 'delete' }), 'boards').find((i) => i.objectId === QBOARD.platform);
    expect(td?.what).toBe(`Board "Platform API board" is built on filter "Next release plan", which names "Target release date"; ${BOARD_OPEN_NOTE}`);
    expect(BOARD_OPEN_NOTE).toBe('its filter does not limit the projects, so the board can show issues from every project');
    const sev = items(impactOf(fs(), QF.severity, { kind: 'delete' }), 'boards').find((i) => i.objectId === QBOARD.incident);
    expect(sev?.what).not.toContain(BOARD_OPEN_NOTE);
  });
});

describe('8. "Make required" x an Update field post function on the field', () => {
  it('Severity in scheme 35: Reopen in ITS gets MAY_CHANGE F-26', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const reopen = items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/41`);
    expect(label(reopen)).toBe(`MAY_CHANGE F-26 ${WORKFLOW}/41 ITS`);
    // the crawl records the Reopen post function as clearing Severity (ruleSubType clearsField), so the row says so
    expect(reopen?.consequence).toBe('Transition "Reopen" in ITS has a post function that clears "Severity" (it sets the field to empty; the transition was not run): the field scheme now requires the field, so the issues it moves are expected to end up without a required value; the edit screen marks the field required, so an edit there may ask for a value (not tested)');
    expect(reopen?.summary).toBe('The post function on Reopen clears Severity, which the issues it moves now require');
    // no post function on Customer impact
    const ci = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    expect(items(ci, 'workflows').some((i) => i.objectId === `${WORKFLOW}/41`)).toBe(false);
  });
});

describe('9. removeFromFieldScheme NONE row for 10053 is keyed to the project its sentence names', () => {
  it('Severity out of scheme 35: 10053 has ITS in its keys and its sentence names ITS', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const row = items(r, 'jql').find((i) => i.objectId === QFILTER.byImpact);
    expect(row).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    expect(row?.projectKeys).toContain('ITS');
    // its ORDER BY sorts by Severity too: E2 counted issues, not their order
    expect(row?.consequence).toBe('The JQL stays valid and still matches any values stored in ITS, although the field is hidden there; its ORDER BY sorts by the field too, and whether search still sorts the issues by the values hidden there was not tested');
  });
});

describe('10. rename x an automation JQL condition by name follows E1', () => {
  it('no immediate "the action fails" for the JQL condition; smart values keep their wording', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Incident severity' });
    const rule = items(r, 'automation')[0];
    expect(rule).toMatchObject({ effect: 'BREAKS', rule: 'F-04' });
    expect(rule?.consequence).toMatch(/^Its condition "jira\.jql\.condition" still says the old name, and Jira's JQL validation reports "Field 'Severity' does not exist or you do not have permission to view it\."; its search may keep matching for a while \(Jira kept matching some old names for over 15 minutes, others for under a minute\), then it may match no issues/);
    expect(rule?.consequence).not.toContain('so the action fails or the rule stops');
    expect(rule?.consequence).toContain('the smart value {{issue.Severity}} in its action "jira.issue.comment" still says the old name and resolves to nothing');
  });
});

describe('11. a board whose only reference is its sub-filter is grouped under Boards', () => {
  const withSub = (): Snapshot => {
    const s = fs();
    s.boards.find((b) => b.id === QBOARD.papi)!.subFilterJql = 'Severity = "S1 Critical"';
    s.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: QBOARD.papi, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
    return s;
  };
  it('delete, rename and removeFromFieldScheme put the board item in "boards"', () => {
    for (const change of [{ kind: 'delete' }, { kind: 'rename', newName: 'Incident severity' }, { kind: 'removeFromFieldScheme', schemeId: QS.its }] as const) {
      const r = impactOf(withSub(), QF.severity, change);
      const board = all(r).filter((i) => i.objectKind === 'board' && i.objectId === QBOARD.papi);
      expect(board).toHaveLength(1);
      expect(items(r, 'boards').some((i) => i.objectId === QBOARD.papi)).toBe(true);
      expect(items(r, 'jql').some((i) => i.objectKind === 'board')).toBe(false);
    }
  });
});

describe('12. removeFromFieldScheme NONE JQL row names only the projects of R the source covers', () => {
  const withFilter = (jql: string): Snapshot => {
    const s = fs();
    s.filters.push({ ...s.filters[0]!, id: '10099', name: 'PAPI severity', jql, sharing: 'private', sharedProjectIds: [] });
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10099', subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
    return s;
  };
  it('a filter limited to PAPI does not claim to match the values in ITS', () => {
    const r = impactOf(withFilter('project = PAPI AND Severity = "S1 Critical"'), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const row = items(r, 'jql').find((i) => i.objectId === '10099');
    expect(row).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    expect(row?.consequence).toBe('The JQL stays valid and covers only PAPI, not ITS, so what it returns does not change');
  });
  it('a project clause the snapshot cannot resolve: "ITS, as far as its project clause covers it"', () => {
    const r = impactOf(withFilter('project in projectsLeadByUser() AND Severity = "S1 Critical"'), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    expect(items(r, 'jql').find((i) => i.objectId === '10099')?.consequence).toBe('The JQL stays valid and still matches any values stored in ITS, as far as its project clause covers it, although the field is hidden there');
  });
  it('filter 10052 (project in (APPS, ITS)) still names ITS', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    expect(items(r, 'jql').find((i) => i.objectId === QFILTER.openS1)?.consequence).toBe('The JQL stays valid and still matches any values stored in ITS, although the field is hidden there');
  });
});

describe('13. "Make required" notCovered lines only when the change makes the field required somewhere', () => {
  it('already required, not in the scheme: no Create-action or transition-screen line; a real change keeps them', () => {
    const already = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    expect(all(already).map(label)).toEqual([`NONE FS-01 ${QS.apps} APPS`]);
    const notHeld = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    for (const r of [already, notHeld]) {
      expect(r.notCovered).not.toContain(CREATE_ACTIONS_LINE);
      expect(r.notCovered).not.toContain(TRANSITION_SCREENS_LINE);
    }
    const real = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    expect(real.notCovered).toContain(TRANSITION_SCREENS_LINE);
  });
});
