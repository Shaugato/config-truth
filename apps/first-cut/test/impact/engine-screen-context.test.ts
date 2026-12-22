// The screen, field-configuration and context changes: removeFromScreen, hide, narrowContext.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { BOARD, CONFIG, F, P, REQUEST_TYPE, SCREEN, quillbrookSnapshot } from '../fixtures/snapshot';
import { areaCounts, effects, items } from './helpers';

describe('impactOf: removeFromScreen', () => {
  it('from the create screen: the screen is cosmetic, creation breaks where the field is required (F-26, one row for the project), the portal form may lose the field, the global edit action may fail', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsCreate });
    expect(areaCounts(r)).toEqual({ portal: 1, automation: 1, screens: 2 });
    expect(items(r, 'screens')[0]).toMatchObject({ effect: 'COSMETIC', rule: 'F-32', objectKind: 'screen', objectId: SCREEN.itsCreate, consequence: 'The field leaves the screen' });
    expect(items(r, 'portal')[0]).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-12', objectId: REQUEST_TYPE.reportIncident });
    // field configuration "ITS incident fields" makes Severity required in ITS, and this is ITS's only create screen:
    // the project gets the BREAKS row only, which also says what users no longer see
    expect(items(r, 'screens')[1]).toMatchObject({ effect: 'BREAKS', rule: 'F-26', objectKind: 'project', objectId: P.ITS, projectKeys: ['ITS'], link: '/browse/ITS' });
    // ITS has its own context of Severity, limited to issue type 10010: the global context does not cover ITS, so the
    // requirement counts only for that issue type
    expect(items(r, 'screens')[1]?.what).toBe('"Severity" is required in ITS by field configuration "ITS incident fields" for issue type 10010, and screen "ITS incident create" is its create screen');
    expect(items(r, 'screens')[1]?.consequence).toBe('Jira refuses to create issues of issue type 10010 in ITS without "Severity" ("Severity is required.", the wording Jira gave when a REST create left out a different required field), and "Severity" is no longer on the create screen "ITS incident create", so creating them through the UI is expected to fail (the UI create form was not tested); creates through the API or automation must set it; users in ITS no longer see the field on this screen when creating issues');
    // ITS has one screen scheme, so this is the create screen of every work type there
    expect(items(r, 'portal')[0]?.consequence).toBe('This is the create screen of every work type in ITS, so the request type form may lose the field');
    expect(items(r, 'automation')[0]).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-31', objectId: '103', projectKeys: ['ITS'] });
    expect(items(r, 'automation')[0]?.consequence).toBe("The Edit/Create issue action may no longer set a field that is off the project's edit or create screen; Atlassian documents the rule log 'Some of the set fields aren't available' (an automation rule was not run)");
    expect(r.headline).toBe('Removing "Severity" from screen "ITS incident create" breaks 1 thing across 1 project; 2 things may change.');
  });

  it('from the view/edit screen: the validator whose transition shows this screen breaks (F-30), and so does the screenless one (no edit screen holds the field), no portal item', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsViewEdit });
    expect(areaCounts(r)).toEqual({ workflows: 2, automation: 1, screens: 2 });
    expect(items(r, 'screens')[1]?.consequence).toBe('Users in ITS no longer see the field on this screen when editing or viewing issues');
    const [resolve, escalate] = items(r, 'workflows');
    expect(resolve).toMatchObject({ effect: 'BREAKS', rule: 'F-30', objectId: 'its-incident/31', projectKeys: ['ITS'] });
    expect(resolve?.consequence).toBe('Issues without a value in "Severity" can no longer complete transition "Resolve" from Jira\'s screens on issues of issue type 10010 in ITS (which work type uses which workflow was not read): the field it requires is no longer on the transition\'s screen, and no other edit screen there holds it');
    expect(escalate).toMatchObject({ effect: 'BREAKS', rule: 'F-30', objectId: 'its-incident/41', projectKeys: ['ITS'] });
    // a field-configuration site: E5 (a REST edit set a field on no screen) was seen on a field-schemes site only, and
    // classic Jira refuses a REST edit of a field off the edit screen, so the sentence does not offer it
    expect(escalate?.consequence).toBe('Issues without a value in "Severity" can no longer complete transition "Escalate" from Jira\'s screens on issues of issue type 10010 in ITS (which work type uses which workflow was not read): it has no screen of its own, and no edit screen there holds the field any more');
    expect(items(r, 'automation')[0]).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-31', objectId: '103' });
    expect(r.headline).toBe('Removing "Severity" from screen "ITS incident view and edit" breaks 2 things across 1 project; 1 thing may change.');
  });

  it('a screenless validator only matters where the screen serves edit; a validator on another screen is left out', () => {
    const s = quillbrookSnapshot();
    // ITS gets a separate edit screen: the view/edit screen then serves view only
    s.screenSchemes[0]!.screens.edit = SCREEN.papiDefault;
    const r = impactOf(s, F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsViewEdit });
    expect(items(r, 'workflows').map((i) => `${i.effect} ${i.objectId}`)).toEqual(['BREAKS its-incident/31']);
    expect(items(r, 'automation')).toEqual([]);
    expect(items(r, 'screens')[1]?.consequence).toBe('Users in ITS no longer see the field on this screen when viewing issues');
  });

  it('project-scoped Edit/Create actions count only in projects the screen reaches for edit or create', () => {
    const s = quillbrookSnapshot();
    s.automation!.refs[3]!.projectIds = [P.APPS];
    expect(items(impactOf(s, F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsCreate }), 'automation')).toEqual([]);
    const apps = impactOf(s, F.severity, { kind: 'removeFromScreen', screenId: SCREEN.appsBug });
    expect(items(apps, 'automation')[0]).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-31', objectId: '103', projectKeys: ['APPS'] });
    s.automation!.refs[3]!.componentType = 'jira.issue.create';
    expect(items(impactOf(s, F.severity, { kind: 'removeFromScreen', screenId: SCREEN.appsBug }), 'automation')).toHaveLength(1);
    s.automation!.refs[3]!.componentType = 'jira.issue.comment';
    expect(items(impactOf(s, F.severity, { kind: 'removeFromScreen', screenId: SCREEN.appsBug }), 'automation')).toEqual([]);
  });

  it('recognises the newer rule key: system:validate-field-value requires a value only as fieldRequired, and is named by its subtype', () => {
    const s = quillbrookSnapshot();
    s.workflowRuleRefs = [
      { ...s.workflowRuleRefs[0]!, ruleType: 'system:validate-field-value', ruleSubType: 'fieldRequired' },
      { ...s.workflowRuleRefs[0]!, transitionId: '32', transitionName: 'Reassign', ruleType: 'system:validate-field-value', ruleSubType: 'fieldChanged' },
      { ...s.workflowRuleRefs[0]!, transitionId: '33', transitionName: 'Schedule', ruleType: 'system:validate-field-value', ruleSubType: 'windowDateComparison' },
      { ...s.workflowRuleRefs[0]!, transitionId: '51', transitionName: 'Reopen', ruleType: 'system:check-field-value', ruleKind: 'condition' },
      { ...s.workflowRuleRefs[2]!, ruleType: 'system:update-field', hasScreen: true },
    ];
    const r = impactOf(s, F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsViewEdit });
    // a Field changed or date validator on a transition whose screen loses the field gets a MAY_CHANGE F-30 row of its own
    expect(items(r, 'workflows').map((i) => `${i.effect} ${i.rule} ${i.objectId}`)).toEqual(['BREAKS F-30 its-incident/31', 'MAY_CHANGE F-30 its-incident/32', 'MAY_CHANGE F-30 its-incident/33']);
    expect(items(r, 'workflows')[0]?.what).toBe('Validator "Field required" on transition "Resolve" (to "Resolved") in workflow "ITS incident workflow" names "Severity"');
    const del = impactOf(s, F.severity, { kind: 'delete' });
    expect(items(del, 'workflows').map((i) => i.what)).toEqual([
      'Validator "Field required" on transition "Resolve" (to "Resolved") in workflow "ITS incident workflow" names "Severity"',
      'Validator "Field changed" on transition "Reassign" (to "Resolved") in workflow "ITS incident workflow" names "Severity"',
      'Validator "Date comparison" on transition "Schedule" (to "Resolved") in workflow "ITS incident workflow" names "Severity"',
      'Condition "Check field value" on transition "Reopen" (to "Resolved") in workflow "ITS incident workflow" names "Severity"',
      'Post function "Update field" on transition "Triage" (to "In Triage") in workflow "APPS bug workflow" names "Severity"',
    ]);
    // without a readable subtype the rule is named generically and is not taken as requiring a value
    s.workflowRuleRefs = [{ ...s.workflowRuleRefs[0]!, ruleSubType: null }];
    // (removeFromScreen: no BREAKS row; as any validator on the field whose transition shows the screen, it may change)
    expect(items(impactOf(s, F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsViewEdit }), 'workflows').map((i) => `${i.effect} ${i.rule}`)).toEqual(['MAY_CHANGE F-30']);
    expect(items(impactOf(s, F.severity, { kind: 'delete' }), 'workflows')[0]?.what).toContain('Validator "Validate field value"');
  });

  it('from a screen the field is not on: one NONE item and nothing else', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'removeFromScreen', screenId: SCREEN.papiDefault });
    expect(areaCounts(r)).toEqual({ screens: 1 });
    expect(items(r, 'screens')[0]).toMatchObject({ effect: 'NONE', what: '"Severity" is not on screen "PAPI default"' });
  });

  it('a screen no scheme reaches says so in its evidence', () => {
    const s = quillbrookSnapshot();
    s.screenFieldUses.push({ fieldId: F.severity, screenId: '10199' });
    s.screens.push({ id: '10199', name: 'Orphan screen', description: null });
    const r = impactOf(s, F.severity, { kind: 'removeFromScreen', screenId: '10199' });
    expect(items(r, 'screens')[0]?.evidence).toBe('Screen "Orphan screen" is not reached by any project through a screen scheme');
    expect(areaCounts(r)).toEqual({ screens: 1 });
  });
});

describe('impactOf: hide', () => {
  const report = impactOf(quillbrookSnapshot(), F.severity, { kind: 'hide', configId: CONFIG.itsIncident });

  it('the configuration item is cosmetic (with the required-field caveat), validators may block, the portal breaks, JQL, boards and the edit action may change', () => {
    expect(areaCounts(report)).toEqual({ jql: 4, boards: 2, workflows: 2, portal: 1, automation: 1, fieldConfigs: 1 });
    expect(items(report, 'fieldConfigs')[0]).toMatchObject({ effect: 'COSMETIC', rule: 'F-10', objectId: CONFIG.itsIncident, projectKeys: ['ITS'], link: '/secure/admin/ConfigureFieldLayout!default.jspa?id=10401' });
    expect(items(report, 'fieldConfigs')[0]?.consequence).toBe('Jira refuses to hide a required field until it is made optional; once optional and hidden, the field disappears from every screen and issue view in the projects that use "ITS incident fields"');
    expect(effects(report, 'workflows')).toEqual(['MAY_CHANGE F-09', 'MAY_CHANGE F-09']);
    expect(items(report, 'workflows').map((i) => i.objectId)).toEqual(['its-incident/31', 'its-incident/41']);
    expect(items(report, 'workflows')[0]?.consequence).toBe('A required-field validator on a hidden field may block transition "Resolve" in ITS: the field cannot be filled there (not tested on a field-configuration site)');
    expect(items(report, 'portal')[0]).toMatchObject({ effect: 'BREAKS', rule: 'F-12', objectId: REQUEST_TYPE.reportIncident, consequence: 'A hidden field cannot be shown on the request form; the request type form loses the field' });
    // one item per JQL text, and one per board built on such a filter, each named
    expect(items(report, 'jql').map((i) => `${i.effect} ${i.rule} ${i.objectKind} ${i.objectId}`)).toEqual([
      'MAY_CHANGE F-29 filter 10600', 'MAY_CHANGE F-29 filter 10601', 'NONE F-29 filter 10602', 'MAY_CHANGE F-29 quickFilter 10700/10800',
    ]);
    expect(items(report, 'jql')[0]?.consequence).toBe('Hidden fields are dropped from the search index (Atlassian KB), so its clauses on "Severity" may match no issues from the projects that use "ITS incident fields" (not tested)');
    expect(items(report, 'boards').map((i) => `${i.effect} ${i.rule} ${i.objectId} ${i.objectName}`)).toEqual([`MAY_CHANGE F-29 ${BOARD.incidentTriage} Incident triage`, `NONE F-29 ${BOARD.appsBugs} APPS bugs`]);
    expect(items(report, 'boards')[0]?.what).toBe('Board "Incident triage" is built on filter "Severity triage board", which names "Severity"');
    expect(items(report, 'automation')[0]).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29', objectId: '103', projectKeys: ['ITS'] });
    expect(items(report, 'automation')[0]?.consequence).toBe("The Edit/Create issue action can no longer set a hidden field; Atlassian documents the rule log 'Some of the set fields aren't available' (an automation rule was not run)");
    expect(report.headline).toBe('Hiding "Severity" in field configuration "ITS incident fields" breaks 1 thing across 1 project; 7 things may change.');
  });

  it('hiding in a configuration used by projects without JSM or validators on the field touches the configuration, JQL and the global edit action', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'hide', configId: CONFIG.defaultConfig });
    expect(areaCounts(r)).toEqual({ jql: 4, boards: 2, automation: 1, fieldConfigs: 1 });
    expect(items(r, 'fieldConfigs')[0]).toMatchObject({ objectName: 'Default Field Configuration', projectKeys: ['APPS'], what: 'Field configuration "Default Field Configuration" makes "Severity" shown' });
    expect(items(r, 'fieldConfigs')[0]?.consequence).toBe('The field disappears from every screen and issue view in the projects that use "Default Field Configuration"');
    expect(items(r, 'automation')[0]?.projectKeys).toEqual(['APPS']);
    expect(r.headline).toBe('Hiding "Severity" in field configuration "Default Field Configuration" breaks nothing the crawl can see, but 6 things may change.');
  });

  it('a project-scoped Edit/Create action counts only when its project uses the configuration', () => {
    const s = quillbrookSnapshot();
    s.automation!.refs[3]!.projectIds = [P.APPS];
    expect(items(impactOf(s, F.severity, { kind: 'hide', configId: CONFIG.itsIncident }), 'automation')).toEqual([]);
    expect(items(impactOf(s, F.severity, { kind: 'hide', configId: CONFIG.defaultConfig }), 'automation')).toHaveLength(1);
  });

  it('a field already hidden in the configuration: one NONE item and nothing else', () => {
    const r = impactOf(quillbrookSnapshot(), F.dueBy, { kind: 'hide', configId: CONFIG.itsIncident });
    expect(areaCounts(r)).toEqual({ fieldConfigs: 1 });
    expect(items(r, 'fieldConfigs')[0]).toMatchObject({ effect: 'NONE', rule: 'F-10', objectId: CONFIG.itsIncident, consequence: 'Already hidden in this configuration; nothing changes' });
    expect(r.headline).toBe('Hiding "Due by" in field configuration "ITS incident fields" breaks nothing the crawl can see.');
  });

  it("reaches projects on the default configuration through the crawl's synthetic 'default' scheme record", () => {
    const s = quillbrookSnapshot();
    s.fieldConfigSchemes = [
      s.fieldConfigSchemes[0]!,
      { id: 'default', name: 'No field configuration scheme (default field configuration)', projectIds: [P.APPS, P.PAPI, P.PDASH], configIds: [CONFIG.defaultConfig] },
    ];
    s.requestTypes.push({ serviceDeskId: '2', projectId: P.PAPI, projectKey: 'PAPI', id: '10910', name: 'Report an API outage', issueTypeId: null, groupIds: ['2'], portalFieldIds: [F.severity], requiredFieldIds: [], hiddenFieldIds: [] });
    const r = impactOf(s, F.severity, { kind: 'hide', configId: CONFIG.defaultConfig });
    expect(items(r, 'fieldConfigs')[0]).toMatchObject({ projectKeys: ['APPS', 'PAPI'], link: '/secure/admin/ConfigureFieldLayout!default.jspa?id=10400' });
    expect(items(r, 'portal').map((i) => i.objectId)).toEqual(['10910']);
  });
});

describe('impactOf: narrowContext', () => {
  it('keeping only ITS: values in the two dropped company-managed projects break (PDASH is team-managed), the APPS post function, the global edit rule and the JQL results may change', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.ITS] });
    expect(areaCounts(r)).toEqual({ data: 2, jql: 4, boards: 2, workflows: 1, automation: 1, contexts: 2 });
    expect(items(r, 'data').map((i) => `${i.effect} ${i.rule} ${i.projectKeys.join()}`)).toEqual(['BREAKS F-11 APPS', 'BREAKS F-11 PAPI']);
    // the data rows do not claim what search does: the JQL rows say it was not tested
    expect(items(r, 'data')[0]?.consequence).toBe('Values in APPS become invisible and unavailable: they stay stored but no longer show or edit there; whether search still matches them was not tested (see the JQL rows)');
    expect(items(r, 'workflows')[0]).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09', objectId: 'apps-bug/21', projectKeys: ['APPS'] });
    expect(items(r, 'workflows')[0]?.consequence).toBe('The field is no longer available in APPS; the post function on transition "Triage" may fail or do nothing');
    expect(items(r, 'jql').map((i) => `${i.effect} ${i.rule} ${i.objectId}`)).toEqual(['NONE F-20 10600', 'MAY_CHANGE F-20 10601', 'MAY_CHANGE F-20 10602', 'MAY_CHANGE F-20 10700/10800']);
    expect(items(r, 'boards').map((i) => `${i.effect} ${i.rule} ${i.objectId}`)).toEqual([`MAY_CHANGE F-20 ${BOARD.incidentTriage}`, `MAY_CHANGE F-20 ${BOARD.appsBugs}`]);
    expect(items(r, 'automation')[0]).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-21', objectId: '103', projectKeys: ['APPS', 'PAPI'] });
    expect(items(r, 'automation')[0]?.consequence).toBe('The rule is global, so it also runs in APPS, PAPI, where the field is no longer available; its action "jira.issue.edit" can no longer set the field there (an automation rule was not run)');
    // the global context covers APPS and PAPI, which are dropped: Jira documents that it refuses that change (CHANGE-3019)
    expect(items(r, 'contexts')[0]?.consequence).toBe("Today the context covers every company-managed project except ITS, which has its own context; after the change the field is available only in ITS; Jira's REST API documents that from April 2026 it refuses to delete a global context or limit it to projects (CHANGE-3019), and Jira refused this on a field-schemes site; on a field-configuration site it was not tested, so Jira may refuse this change (the other rows say what happens if it is made)");
    expect(r.headline).toBe('Narrowing the context of "Severity" to ITS breaks 2 things (any values stored in 2 projects); 7 things may change. Jira documents that it refuses to delete a global context or limit it to projects (CHANGE-3019), so it may refuse this change.');
  });

  it('dropping ITS: the request type breaks; the validator with ignoreContext off may block (documented, not tested), the unreadable one may block; ITS-scoped rule parts may change', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.APPS, P.PAPI, P.PDASH] });
    expect(areaCounts(r)).toEqual({ data: 1, jql: 4, boards: 2, workflows: 2, portal: 1, automation: 2, contexts: 2 });
    expect(items(r, 'portal')[0]).toMatchObject({ effect: 'BREAKS', rule: 'F-12', objectId: REQUEST_TYPE.reportIncident, consequence: "The field is no longer available in ITS, and the request type form requires it: on a field-schemes site, Jira refused a REST create that set a field no longer in the project's field scheme (\"Field 'customfield_10050' cannot be set. It is not on the appropriate screen, or unknown.\"), and on this kind of site that was not tested, so requests raised through the form may be refused, or the form may lose the field (the request type form was not tested)" });
    const [resolve, escalate] = items(r, 'workflows');
    expect(resolve).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09', objectId: 'its-incident/31', projectKeys: ['ITS'] });
    expect(resolve?.consequence).toBe('Issues in ITS without a value in "Severity" may no longer complete transition "Resolve": with ignoreContext off, Jira documents that the validator requires the field even where its context does not apply (not tested on a field-configuration site; on a field-schemes site, such a validator let the transition through where the project\'s field scheme did not hold the field)');
    expect(escalate).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09', objectId: 'its-incident/41' });
    expect(escalate?.consequence).toBe('The field is no longer available in ITS; the crawl could not read the validator\'s ignoreContext flag, so transition "Escalate" either stops requiring "Severity" there (flag on) or blocks issues without a value (flag off)');
    // one item per rule
    expect(effects(r, 'automation')).toEqual(['MAY_CHANGE F-21', 'MAY_CHANGE F-21']);
    expect(items(r, 'automation').map((i) => i.consequence)).toEqual([
      'The rule runs in ITS, where the field is no longer available; its trigger "jira.issue.field.changed" no longer fires there; its condition "jira.jql.condition" on the field resolves to nothing there; its action "jira.issue.comment" on the field resolves to nothing there (an automation rule was not run)',
      'The rule is global, so it also runs in ITS, where the field is no longer available; its action "jira.issue.edit" can no longer set the field there (an automation rule was not run)',
    ]);
    expect(r.headline).toBe('Narrowing the context of "Severity" to APPS, PAPI, PDASH breaks 2 things across 1 project (any values stored in 1 project); 8 things may change.');
  });

  it('a validator with ignoreContext on stops requiring the field (MAY_CHANGE, Jira\'s REST docs); a project-scoped Edit/Create action breaks (F-21)', () => {
    const s = quillbrookSnapshot();
    s.workflowRuleRefs[0]!.ignoreContext = true;
    s.automation!.refs[3]!.projectIds = [P.ITS];
    const r = impactOf(s, F.severity, { kind: 'narrowContext', keepProjectIds: [P.APPS, P.PAPI, P.PDASH] });
    expect(items(r, 'workflows')[0]).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09', objectId: 'its-incident/31' });
    expect(items(r, 'workflows')[0]?.consequence).toBe('Transition "Resolve" no longer requires "Severity" in ITS: with ignoreContext on, Jira documents that the validator skips a field whose context does not cover the issue');
    expect(items(r, 'automation')[1]).toMatchObject({ effect: 'BREAKS', rule: 'F-21', objectId: '103', projectKeys: ['ITS'] });
    expect(items(r, 'automation')[1]?.consequence).toBe('The rule runs in ITS, where the field is no longer available; its action "jira.issue.edit" can no longer set the field there (an automation rule was not run)');
    expect(r.totals).toMatchObject({ BREAKS: 3, COSMETIC: 2 });
  });

  it('a rank field dropped from a board project breaks that board (F-13), also when the project is not the board location', () => {
    const r = impactOf(quillbrookSnapshot(), F.rank, { kind: 'narrowContext', keepProjectIds: [P.ITS, P.PAPI, P.PDASH] });
    // "Incident triage" sits in ITS but shows APPS issues too (board projectIds)
    expect(items(r, 'boards').map((i) => `${i.effect} ${i.rule} ${i.objectId} ${i.projectKeys.join()}`)).toEqual(['BREAKS F-13 10700 APPS', 'BREAKS F-13 10701 APPS']);
    // one row per board: its rank use (BREAKS F-13) and its filter sorting by Rank (MAY_CHANGE F-20) are merged
    expect(items(r, 'boards')[1]).toMatchObject({ effect: 'BREAKS', rule: 'F-13', objectId: BOARD.appsBugs, evidence: 'rankFieldId=customfield_10019; project = APPS AND Severity in ("Sev-1", "Sev-2") ORDER BY Rank ASC' });
    expect(items(r, 'boards')[0]?.consequence).toMatch(/^The field is no longer available in APPS; the board can no longer order those issues; the board shows what its filter returns: /);
  });

  it('keeping every reached project changes nothing but the context listing', () => {
    const r = impactOf(quillbrookSnapshot(), F.dueBy, { kind: 'narrowContext', keepProjectIds: [P.ITS] });
    expect(areaCounts(r)).toEqual({ contexts: 1 });
    expect(r.totals).toEqual({ BREAKS: 0, MAY_CHANGE: 0, COSMETIC: 1, NONE: 0 });
  });
});
