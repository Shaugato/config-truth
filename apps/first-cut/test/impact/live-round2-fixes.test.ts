// Regression tests for the impact engine, from checks on a live test site, on the field-schemes fixture (the seeded test-site state) unless the case is about field-configuration sites.
import { describe, expect, it } from 'vitest';
import { fieldSummaries, impactOf } from '../../src/impact/engine';
import { linkFor } from '../../src/impact/links';
import { TRANSITION_SCREENS_LINE } from '../../src/impact/text';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../src/impact/types';
import { RENAME_THEN, RULE_NOT_RUN } from '../../src/impact/verdicts';
import { CONFIG, F, P, SCREEN, quillbrookSnapshot } from '../fixtures/snapshot';
import { QBOARD, QF, QFILTER, QP, QRT, QS, QSCREEN, RULE, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const label = (i: ImpactItem | undefined): string => `${i?.effect} ${i?.rule} ${i?.objectId} ${i?.projectKeys.join(',')}`;
const SORT_SEARCH = 'search still returned the same issues, ordered by the remaining sort keys only (seen for a never-existing and a trashed field)';

describe('1. rename x a text whose where clause is cf[N] and whose ORDER BY says the name', () => {
  it('does not say the where clause "does not depend on the field"; it says the name is not used there', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Severity (renamed)' });
    const byImpact = items(r, 'jql').find((i) => i.objectId === QFILTER.byImpact);
    expect(byImpact?.what).toBe('Filter "Severity by customer impact" names "Severity" by id in its where clause as cf[10114] and by name in its ORDER BY as Severity; its JQL does not limit the projects, but it matches only issues with a value in "Severity", so it can return issues from APPS, ITS, where the field is available (issues in other projects may still hold hidden values in it, which JQL still matches)');
    expect(byImpact?.consequence).not.toContain('does not depend on the field');
    expect(byImpact?.consequence).toContain('the where clause names the field only by cf[10114], which a rename leaves alone, so the same issues come back');
    // the board sentence of the same shape
    const s = fs();
    s.boards[2]!.filterId = QFILTER.byImpact;
    const board = items(impactOf(s, QF.severity, { kind: 'rename', newName: 'Severity (renamed)' }), 'boards').find((i) => i.objectId === QBOARD.incident);
    expect(board?.consequence).not.toContain('does not depend on the field');
    expect(board?.consequence).toContain('its where clause names the field only by cf[10114], which a rename leaves alone, so the board shows the same issues');
  });

  it('delete x such a filter: the cf[N] where clause decides (byId), never the ORDER BY-only sentence', () => {
    const s = fs();
    s.boards[2]!.filterId = QFILTER.byImpact;
    const board = items(impactOf(s, QF.severity, { kind: 'delete' }), 'boards').find((i) => i.objectId === QBOARD.incident);
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06' });
    expect(board?.consequence).toMatch(/^The board's filter names a field in the trash: Jira's JQL validation reports "Field 'cf\[10114\]' does not exist/);
    expect(board?.consequence).toContain('whether its "is not EMPTY" clause by cf[N] still matches the stored values');
    expect(board?.consequence).not.toContain('does not depend on the field');
  });
});

describe('2 and 12. rename x a where clause by name: results may come back empty, not "then returns no issues"', () => {
  it('the filter, quick filter and sub-filter endings all say "may"', () => {
    expect(RENAME_THEN.filter).toMatch(/then it may return no issues$/);
    expect(RENAME_THEN.board_quick_filter).toMatch(/then it may match no issues$/);
    expect(RENAME_THEN.board_sub_filter).toMatch(/then it may show none$/);
    const openS1 = items(impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Impact level' }), 'jql').find((i) => i.objectId === QFILTER.openS1);
    expect(openS1?.consequence).toMatch(/then it may return no issues$/);
    expect(openS1?.consequence).not.toContain('then the filter returns no issues');
  });
});

describe('3. rename x a name only in ORDER BY: MAY_CHANGE, the sort error is "likely" (P1 did not test an old name)', () => {
  it('filter 10053 is MAY_CHANGE F-01 and is not counted in the headline', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Severity (renamed)' });
    const byImpact = items(r, 'jql').find((i) => i.objectId === QFILTER.byImpact);
    expect(byImpact).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-01' });
    expect(byImpact?.consequence).toBe(`The JQL still sorts by the old name, and Jira's JQL validation likely reports "Not able to sort using field 'Severity'." (seen for a trashed and a never-existing field; sorting by a renamed field's old name was not tested); the where clause names the field only by cf[10114], which a rename leaves alone, so the same issues come back, but maybe in another order: for an unknown sort field, search returned the same issues sorted by the remaining sort keys only`);
    // 10052, board 42 and the rule break; 10053 may change
    expect(r.headline).toBe('Renaming "Severity" to "Severity (renamed)" breaks 3 things across 2 projects; 1 thing may change.');
  });
});

describe('4. workflow links open the transition (ViewWorkflow.jspa is a dead link on the test site)', () => {
  it('every transition item links to ViewWorkflowTransition.jspa with its transition id; the workflow alone to ViewWorkflowSteps.jspa', () => {
    expect(linkFor({ kind: 'workflow', workflowName: 'Quillbrook incident workflow' })).toBe('/secure/admin/workflows/ViewWorkflowSteps.jspa?workflowMode=live&workflowName=Quillbrook%20incident%20workflow');
    expect(linkFor({ kind: 'workflow', workflowName: 'Builds Workflow', transitionId: '21' })).toBe('/secure/admin/workflows/ViewWorkflowTransition.jspa?workflowMode=live&workflowName=Builds%20Workflow&workflowTransition=21');
    const changes = [
      { kind: 'delete' }, { kind: 'rename', newName: 'Impact level' }, { kind: 'removeFromScreen', screenId: QSCREEN.incident },
      { kind: 'removeFromFieldScheme', schemeId: QS.apps }, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false },
    ] as const;
    for (const change of changes) {
      const transitions = all(impactOf(fs(), QF.severity, change)).filter((i) => i.objectKind === 'transition');
      expect(transitions.length).toBeGreaterThan(0);
      for (const t of transitions) {
        const id = t.objectId.split('/')[1];
        expect(t.link).toBe(`/secure/admin/workflows/ViewWorkflowTransition.jspa?workflowMode=live&workflowName=Quillbrook%20incident%20workflow&workflowTransition=${id}`);
      }
    }
    expect(JSON.stringify(impactOf(fs(), QF.severity, { kind: 'delete' }))).not.toContain('ViewWorkflow.jspa');
  });
});

describe('5. removeFromScreen x a required-field validator on that transition screen (F-30)', () => {
  it('BREAKS says "from Jira\'s screens" and that a REST edit can still set the field (E5)', () => {
    const start = items(impactOf(fs(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), 'workflows').find((i) => i.objectId === `${WORKFLOW}/21`);
    expect(start).toMatchObject({ effect: 'BREAKS', rule: 'F-30', projectKeys: ['APPS', 'ITS'] });
    expect(start?.consequence).toBe('Issues without a value in "Severity" can no longer complete transition "Start work" from Jira\'s screens in APPS, ITS: the field it requires is no longer on the transition\'s screen, and no other edit screen there holds it; a REST edit can still set it first in APPS (Jira accepted a REST edit of a field on no screen that the project\'s field scheme required), and may in ITS (not tested for a field the project\'s field scheme leaves optional)');
  });

  it('where another edit screen still holds the field, the value can be set there first: MAY_CHANGE', () => {
    const s = fs();
    s.screens.push({ id: '10099', name: 'Incident edit screen', description: '' });
    s.screenFieldUses.push({ fieldId: QF.severity, screenId: '10099' });
    s.screenSchemes.push({ id: '10099', name: 'Incident edit scheme', screens: { default: '10099', create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10044'] });
    const start = items(impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), 'workflows').find((i) => i.objectId === `${WORKFLOW}/21`);
    expect(start).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-30' });
    expect(start?.consequence).toBe('Transition "Start work" no longer shows "Severity" on its screen, so issues without a value must get one first on another edit screen ("Incident edit screen") in APPS, ITS; which work type uses which screen scheme is read by the crawl but not kept');
  });
});

describe('6. a request type with no group: only the missing group is said, no channel list', () => {
  it('says "no request type group, so not shown on the customer portal"', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const report = items(r, 'portal').find((i) => i.objectId === QRT.report);
    expect(report?.what).toBe('Request type "Report an incident" in ITS does not have "Severity" on its request form (no request type group, so not shown on the customer portal)');
    expect(JSON.stringify(r)).not.toContain('email, agent or API');
  });
});

describe('7. setRequired x a request type with no group, where the create screen shows the field', () => {
  it('38 and 39 are MAY_CHANGE F-28 (customers never see the form); 36 and 37 on the portal stay BREAKS', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    expect(items(r, 'portal').map(label)).toEqual(['BREAKS F-28 37 ITS', 'BREAKS F-28 36 ITS', 'MAY_CHANGE F-28 38 ITS', 'MAY_CHANGE F-28 39 ITS']);
    expect(items(r, 'portal').find((i) => i.objectId === QRT.report)?.consequence).toBe('The request form of "Report an incident" does not show the field, which becomes required: Jira refuses a create without "Severity" ("Severity is required.", the wording Jira gave when a REST create left out a different required field), so requests raised through that form cannot supply it and are expected to be refused (the form itself was not tested); the request type has no request type group, so customers never see that form; the create screen of ITS ("Quillbrook incident screen") shows the field, so a create there can still supply the field; which channels use this form (email, if one is set up) was not read');
  });

  it('where the create screen lacks the field too (Effort points), the portal request types break and the no-group ones may change', () => {
    const r = impactOf(fs(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    // A request type with no group is MAY_CHANGE whatever the create screen shows (which channels use its form
    // was not read); the create screen's own F-26 row counts the create-screen break
    expect(items(r, 'portal').map(label)).toEqual(['BREAKS F-28 37 ITS', 'BREAKS F-28 36 ITS', 'MAY_CHANGE F-28 38 ITS', 'MAY_CHANGE F-28 39 ITS']);
    expect(r.headline).toMatch(/breaks 3 things across 1 project/);
  });
});

describe('8. removeFromFieldScheme x a board built on a filter that names the field', () => {
  it('Severity out of 36: board 42 (on 10052) gets NONE F-29 next to its filter', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.incident);
    expect(board).toMatchObject({ effect: 'NONE', rule: 'F-29', what: 'Board "Quillbrook incident board" is built on filter "Open S1 incidents", which names "Severity"' });
    expect(board?.consequence).toBe('The board shows what its JQL returns: the JQL stays valid and still matches any values stored in APPS, although the field is hidden there');
  });

  it('Target release date out of the default scheme: board 43 (on 10056) is listed', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    // The board's filter names no project, so it reaches every project where the field is available
    expect(items(r, 'boards').map(label)).toEqual(['NONE F-29 43 APPS,ITS,PAPI,PDASH']);
  });
});

describe('9. delete x a board on a by-name filter quotes Jira\'s validation error', () => {
  it('board 43 on "Next release plan" (0 issues today) names the error, not only "shows none"', () => {
    const board = items(impactOf(fs(), QF.targetRelease, { kind: 'delete' }), 'boards').find((i) => i.objectId === QBOARD.platform);
    expect(board).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    // Its ORDER BY names the field too, and strict validation reports that as well (P1)
    expect(board?.consequence).toBe(`The board's filter names a field in the trash: Jira's JQL validation reports "Field 'Target release date' does not exist or you do not have permission to view it." and "Not able to sort using field 'Target release date'."; search by that name returns no issues, so the board shows none; restoring the field from the trash within 60 days repairs it`);
  });
});

describe('10. setRequired (true) x a transition whose screen holds the field', () => {
  it('Customer impact required in 36: Start work (screen 10062) asks for it in APPS: MAY_CHANGE F-26', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    const start = items(r, 'workflows');
    // Resolve's required-field validator on Customer impact gets its own NONE FS-01 row
    expect(start.map(label)).toEqual([`MAY_CHANGE F-26 ${WORKFLOW}/21 APPS`, `NONE FS-01 ${WORKFLOW}/31 APPS`]);
    expect(start[0]?.what).toBe('Transition "Start work" (to "In Progress") in workflow "Quillbrook incident workflow" shows screen "Quillbrook incident screen", which holds "Customer impact"');
    expect(start[0]?.consequence).toBe('Transition "Start work" in APPS shows screen "Quillbrook incident screen", which holds "Customer impact"; Jira marks a field the field scheme requires as required on a transition screen (seen in the transitions metadata), so completing "Start work" there is expected to ask for a value on issues without one (the transition itself was not run)');
    expect(start[0]?.link).toBe('/secure/admin/workflows/ViewWorkflowTransition.jspa?workflowMode=live&workflowName=Quillbrook%20incident%20workflow&workflowTransition=21');
    expect(r.notCovered).toContain(TRANSITION_SCREENS_LINE);
    // Affected service in 35 the same, in ITS
    expect(items(impactOf(fs(), QF.affectedService, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'workflows').map(label)).toEqual([`MAY_CHANGE F-26 ${WORKFLOW}/21 ITS`]);
  });

  it('where a required-field validator on the transition already requires it (Severity in 35): a NONE FS-01 validator row, no transition-screen row; none for a field off the screen', () => {
    // The Reopen post function on Severity gets its own row; Start work's validator gets a NONE row
    expect(items(impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'workflows').map(label)).toEqual([`NONE FS-01 ${WORKFLOW}/21 ITS`, `MAY_CHANGE F-26 ${WORKFLOW}/41 ITS`]);
    expect(items(impactOf(fs(), QF.rootCause, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'workflows')).toEqual([]);
  });
});

describe('11. sentences say the UI create form and automation rules were not tested', () => {
  it('F-26 rows carry "(the wording Jira gave when a REST create left out a different required field; the UI create form was not tested)"', () => {
    const scr = all(impactOf(fs(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident })).find((i) => i.rule === 'F-26');
    // what was seen comes first, the UI outcome after it, hedged (the UI claim no longer leads)
    expect(scr?.consequence).toContain('("Severity is required.", the wording Jira gave when a REST create left out a different required field)');
    expect(scr?.consequence).toContain('is expected to fail (the UI create form was not tested)');
    const req = items(impactOf(fs(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'screens')[0];
    expect(req).toMatchObject({ effect: 'BREAKS', rule: 'F-26' });
    expect(req?.consequence).toContain('("Effort points is required.", the wording Jira gave when a REST create left out a different required field)');
    expect(req?.consequence).toContain('is expected to fail (the UI create form was not tested)');
  });

  it('every automation sentence that says what a rule does ends with "(an automation rule was not run)"', () => {
    const del = items(impactOf(fs(), QF.severity, { kind: 'delete' }), 'automation')[0];
    expect(del?.consequence.endsWith(RULE_NOT_RUN)).toBe(true);
    const ren = items(impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Impact level' }), 'automation')[0];
    expect(ren?.consequence.endsWith(RULE_NOT_RUN)).toBe(true);
    const rem = items(impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), 'automation')[0];
    expect(rem?.consequence.endsWith(RULE_NOT_RUN)).toBe(true);
    // once per item, not per part
    expect(rem?.consequence.split(RULE_NOT_RUN)).toHaveLength(2);
    const legacy = quillbrookSnapshot();
    const legacyChanges: ChangeSpec[] = [{ kind: 'hide', configId: CONFIG.itsIncident }, { kind: 'removeFromScreen', screenId: SCREEN.itsCreate }, { kind: 'narrowContext', keepProjectIds: [P.ITS] }];
    for (const change of legacyChanges) {
      for (const item of items(impactOf(legacy, F.severity, change), 'automation')) expect(item.consequence.endsWith(RULE_NOT_RUN)).toBe(true);
    }
  });
});

describe('13. removeFromScreen x a field required only for some work types, with other create screens', () => {
  it('Target release date required for Epic in scheme 1, off PAPI\'s Bug screen: MAY_CHANGE F-26, not BREAKS', () => {
    const s = fs();
    s.fieldSchemeItems.push({ schemeId: QS.defaultScheme, fieldId: QF.targetRelease, isRequired: false, workTypeIds: [], workTypeRequired: [{ workTypeId: WT.epic, isRequired: true }], canRemove: true, canChangeRequired: true });
    s.screenFieldUses.push({ fieldId: QF.targetRelease, screenId: QSCREEN.papiBug }, { fieldId: QF.targetRelease, screenId: QSCREEN.papiEpic });
    const r = impactOf(s, QF.targetRelease, { kind: 'removeFromScreen', screenId: QSCREEN.papiBug });
    const papi = all(r).find((i) => i.objectKind === 'project' && i.objectId === QP.PAPI);
    expect(papi).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    expect(papi?.consequence).toMatch(/^Jira refuses to create "Epic" issues in PAPI without "Target release date" \(.*, the wording Jira gave when a REST create left out a different required field\); if they are created on "PAPI: Scrum Bug Screen", which no longer shows the field, creating them through the UI is expected to fail \(the UI create form was not tested\); which work type uses which screen scheme is read by the crawl but not kept; /);
    expect(r.headline).toMatch(/breaks nothing the crawl can see/);
  });
});

describe('14. field-configuration sites: required in one of several configurations of the project\'s scheme', () => {
  it('MAY_CHANGE F-26 with the configuration named; BREAKS only when every configuration requires it', () => {
    const s = quillbrookSnapshot();
    s.fieldConfigSchemes.find((x) => x.projectIds.includes(P.ITS))!.configIds = [CONFIG.defaultConfig, CONFIG.itsIncident];
    const its = all(impactOf(s, F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsCreate })).find((i) => i.objectKind === 'project' && i.objectId === P.ITS);
    expect(its).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    expect(its?.consequence).toMatch(/^Jira refuses to create issues whose work type uses field configuration "[^"]+" in ITS without "Severity" \(.*\); if they are created on "ITS incident create", which no longer shows the field, creating them through the UI is expected to fail \(the UI create form was not tested\); which work type uses which field configuration is read by the crawl but not kept; /);
    const whole = all(impactOf(quillbrookSnapshot(), F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsCreate })).find((i) => i.objectKind === 'project' && i.objectId === P.ITS);
    expect(whole).toMatchObject({ effect: 'BREAKS', rule: 'F-26' });
  });
});

describe('15. removeFromFieldScheme on the last live scheme: the board on a broken filter is listed', () => {
  it('board 42 is MAY_CHANGE F-29 (search still returned the values), its filter BREAKS F-29', () => {
    const s = fs();
    s.fieldSchemes[3] = { ...s.fieldSchemes[3]!, fieldIds: s.fieldSchemes[3]!.fieldIds.filter((f) => f !== QF.severity) };
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(items(r, 'jql').find((i) => i.objectId === QFILTER.openS1)).toMatchObject({ effect: 'BREAKS', rule: 'F-29' });
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.incident);
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29' });
    expect(board?.consequence).toBe(`No other field scheme with a live project holds the field, so the board's JQL names a field unknown to JQL by name and by cf[N]: Jira's JQL validation reports "Field 'Severity' does not exist or you do not have permission to view it."; search still returned the stored values in the minutes after, so the board may look unchanged at first; what it shows later was not tested`);
  });

  it('a board whose sub-filter names the field follows the board verdict too (MAY_CHANGE, not BREAKS)', () => {
    const s = fs();
    s.fieldSchemes[3] = { ...s.fieldSchemes[3]!, fieldIds: s.fieldSchemes[3]!.fieldIds.filter((f) => f !== QF.severity) };
    s.boards[0]!.subFilterJql = 'cf[10114] is not EMPTY';
    s.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: QBOARD.apps, subId: null, fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' });
    const board = all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps })).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.apps);
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29' });
    expect(board?.consequence).toContain(`"Field 'cf[10114]' does not exist or you do not have permission to view it."`);
  });
});

describe('16. removeFromFieldScheme x an automation JQL condition follows the JQL verdict', () => {
  it('while scheme 35 holds Severity, the condition still matches (NONE part); the smart value may find nothing', () => {
    const rule = items(impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), 'automation')[0];
    expect(rule).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29', objectId: RULE });
    expect(rule?.consequence).toContain('its condition "jira.jql.condition" still matches any values stored in APPS (JQL kept matching after a scheme removal while another live scheme held the field)');
    expect(rule?.consequence).not.toMatch(/jira\.jql\.condition"[^;]*may find no value/);
    expect(rule?.consequence).toContain('its action "jira.issue.comment" reads a field that is unavailable in APPS, so it may find no value there');
  });

  it('on the last live scheme, the condition names a field JQL no longer knows, with Jira\'s text', () => {
    const s = fs();
    s.fieldSchemes[3] = { ...s.fieldSchemes[3]!, fieldIds: s.fieldSchemes[3]!.fieldIds.filter((f) => f !== QF.severity) };
    const rule = items(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), 'automation')[0];
    expect(rule?.consequence).toContain(`its condition "jira.jql.condition" names a field unknown to JQL once no field scheme with a live project holds it (Jira's JQL validation reports "Field 'Severity' does not exist or you do not have permission to view it."); what the rule does then was not tested`);
  });
});

describe('17. delete x a board whose sub-filter names the field by cf[N]: the board item follows the board verdicts', () => {
  it('sub-filter by cf[N] is MAY_CHANGE like a board on a cf[N] filter; by name it stays BREAKS', () => {
    const s = fs();
    s.boards[0]!.subFilterJql = 'cf[10114] is not EMPTY';
    s.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: QBOARD.apps, subId: null, fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' });
    const sub = all(impactOf(s, QF.severity, { kind: 'delete' })).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.apps);
    expect(sub).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06' });
    const byName = fs();
    byName.boards[0]!.subFilterJql = 'Severity is not EMPTY';
    byName.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: QBOARD.apps, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
    expect(all(impactOf(byName, QF.severity, { kind: 'delete' })).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.apps)).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
  });
});

describe('18. removeFromFieldScheme on work types none of the scheme\'s projects offers', () => {
  it('does not say "no live project uses the scheme" when APPS uses it', () => {
    const row = items(impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.submitRequest] }), 'fieldSchemes')[0];
    expect(row?.what).toContain('used by APPS');
    expect(row?.consequence).toBe('The field leaves "Quillbrook Apps field scheme" for "Submit a request or incident" issues; none of the projects using "Quillbrook Apps field scheme" (APPS) has the affected work types, so nothing else changes');
  });
});

describe('19. legacy hide x a required-field validator: the MAY_CHANGE sentence says what was not tested', () => {
  it('says "may block" and "not tested on a field-configuration site"', () => {
    const wf = items(impactOf(quillbrookSnapshot(), F.severity, { kind: 'hide', configId: CONFIG.itsIncident }), 'workflows');
    expect(wf.length).toBeGreaterThan(0);
    for (const i of wf) {
      expect(i).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09' });
      expect(i.consequence).toMatch(/^A required-field validator on a hidden field may block transition "[^"]+" in [A-Z, ]+: the field cannot be filled there \(not tested on a field-configuration site\)$/);
    }
  });
});

describe('20. the Fields page scheme count matches the counted scheme rows of delete and rename', () => {
  it('a scheme no live project uses is a NONE row and is not counted', () => {
    const s = fs();
    // scheme 2 has no project; give it Severity
    s.fieldSchemes[1] = { ...s.fieldSchemes[1]!, fieldIds: [QF.severity] };
    const count = fieldSummaries(s).find((x) => x.field.id === QF.severity)!.counts.fieldConfigs;
    expect(count).toBe(2);
    for (const change of [{ kind: 'delete' }, { kind: 'rename', newName: 'Impact level' }] as const) {
      const rows = items(impactOf(s, QF.severity, change), 'fieldSchemes');
      // scheme 36 requires Severity: its row may change on delete (whether Jira still asks for it was not tested)
      expect(rows.map((i) => `${i.objectId} ${i.effect}`)).toEqual([`${QS.ctsit} NONE`, `${QS.its} COSMETIC`, `${QS.apps} ${change.kind === 'delete' ? 'MAY_CHANGE' : 'COSMETIC'}`]);
      expect(rows.filter((i) => i.effect !== 'NONE')).toHaveLength(count);
      expect(rows[0]?.consequence).toContain('no live project uses this scheme, so nobody sees a change there');
    }
  });
});
