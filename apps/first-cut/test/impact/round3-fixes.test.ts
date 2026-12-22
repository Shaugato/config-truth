// Regression tests for the impact engine, from checks on a live test site.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { CONFIG, F, P, SCREEN, quillbrookSnapshot } from '../fixtures/snapshot';
import { QBOARD, QF, QFILTER, QP, QRT, QS, QSCREEN, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const count = (text: string, part: string): number => text.split(part).length - 1;

/** The deepest bracket nesting in a sentence (quoted text skipped). */
function bracketDepth(text: string): number {
  let depth = 0;
  let max = 0;
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (!quoted && c === '(') max = Math.max(max, ++depth);
    else if (!quoted && c === ')') depth -= 1;
  }
  return max;
}

/** The Quillbrook objects on a FIELD-CONFIGURATION site: Severity has a context for APPS only; one configuration requires it in APPS and ITS. */
function legacyQuillbrook(): Snapshot {
  const s = fs();
  s.stages.fieldSchemes.status = 'skipped';
  s.stages.fieldSchemes.warnings = ['fieldSchemes: 404 on first call /rest/api/3/config/fieldschemes; this site still uses field configurations (read by fieldConfigs)'];
  s.stages.fieldConfigs.status = 'done';
  s.stages.fieldConfigs.warnings = [];
  s.fieldSchemes = [];
  s.fieldSchemeItems = [];
  const ctx = s.contexts.find((c) => c.fieldId === QF.severity)!;
  ctx.isGlobalContext = false;
  ctx.projectIds = [QP.APPS];
  ctx.name = 'Severity for Apps';
  s.fieldConfigs = [{ id: '10000', name: 'Default Field Configuration', isDefault: true }];
  s.fieldConfigItems = [{ configId: '10000', fieldId: QF.severity, isHidden: false, isRequired: true, renderer: null }];
  s.fieldConfigSchemes = [{ id: '10100', name: 'Incident field configuration scheme', projectIds: [QP.APPS, QP.ITS], configIds: ['10000'] }];
  return s;
}

describe('#0 rename x a name only in ORDER BY: one level of brackets, the source said once', () => {
  it('filter 10053 and a board on it: no nested brackets, "seen for" once', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Severity (renamed)' });
    const byImpact = items(r, 'jql').find((i) => i.objectId === QFILTER.byImpact)!;
    expect(byImpact).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-01' });
    expect(bracketDepth(byImpact.consequence)).toBe(1);
    expect(count(byImpact.consequence, 'seen for')).toBe(1);
    expect(byImpact.consequence).toMatch(/so the same issues come back, but maybe in another order: for an unknown sort field, search returned the same issues sorted by the remaining sort keys only$/);
    const s = fs();
    s.boards.find((b) => b.id === QBOARD.incident)!.filterId = QFILTER.byImpact;
    const board = items(impactOf(s, QF.severity, { kind: 'rename', newName: 'Severity (renamed)' }), 'boards').find((i) => i.objectId === QBOARD.incident)!;
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-01' });
    expect(bracketDepth(board.consequence)).toBe(1);
    expect(count(board.consequence, 'seen for')).toBe(1);
    expect(board.consequence).toContain('so the board shows the same issues, but maybe in another order: for an unknown sort field');
  });
});

describe('#1 removeFromScreen x F-26 BREAKS: what was seen first, the UI outcome after it, hedged', () => {
  it('APPS: "Jira refuses to create ..." leads; the UI create is "expected to fail (... not tested)"', () => {
    const f26 = all(impactOf(fs(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident })).find((i) => i.rule === 'F-26')!;
    expect(f26).toMatchObject({ effect: 'BREAKS', objectId: QP.APPS });
    expect(f26.consequence).toMatch(/^Jira refuses to create issues in APPS without "Severity" \("Severity is required\.", the wording Jira gave when a REST create left out a different required field\)/);
    expect(f26.consequence).not.toContain('Nobody can create');
    expect(f26.consequence.indexOf('the wording Jira gave when a REST create left out a different required field')).toBeLessThan(f26.consequence.indexOf('through the UI'));
    expect(f26.consequence).toContain('so creating them through the UI is expected to fail (the UI create form was not tested)');
  });
});

describe('#2 context rows say what a context sets, by field type', () => {
  it('select fields: options and default value; text, number and date fields: the default value only', () => {
    const what = (fieldId: string): string => items(impactOf(fs(), fieldId, { kind: 'delete' }), 'contexts')[0]!.what;
    expect(what(QF.severity)).toContain('holds the options and default-value setting of "Severity"');
    expect(what(QF.customerImpact)).toContain('holds the options and default-value setting of "Customer impact"');
    expect(what(QF.affectedService)).toBe('Context "Default field context for Affected service" holds the default-value setting of "Affected service" for every project, all issue types (field schemes decide where the field is available)');
    for (const id of [QF.effortPoints, QF.targetRelease, QF.rootCause]) {
      expect(what(id)).toContain('holds the default-value setting of');
      expect(what(id)).not.toContain('options');
    }
    // a multi-select (array of option) has options too
    const s = fs();
    const rc = s.fields.find((f) => f.id === QF.rootCause)!;
    rc.schemaType = 'array';
    rc.schemaItems = 'option';
    expect(items(impactOf(s, QF.rootCause, { kind: 'rename', newName: 'Cause' }), 'contexts')[0]!.what).toContain('holds the options and default-value setting of');
  });
});

describe('#3 setRequired x a request type with no group whose project create screen lacks the field', () => {
  it('Effort points in scheme 35: 38 and 39 MAY_CHANGE with their own sentence: the create screen too, no portal hedge, channels not read', () => {
    const r = impactOf(fs(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const portal = items(r, 'portal');
    for (const id of [QRT.emailed, QRT.report]) {
      const item = portal.find((i) => i.objectId === id)!;
      expect(item).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-28' });
      expect(item.consequence).toContain('; the create screen of ITS ("Quillbrook incident screen") does not show the field either, as the project\'s create-screen row says');
      expect(item.consequence).toContain('the request type has no request type group, so customers never see that form');
      expect(item.consequence).toContain('which channels use this form (email, if one is set up) was not read');
      expect(item.consequence).not.toContain('portal');
    }
    expect(portal.find((i) => i.objectId === QRT.emailed)!.consequence).toBe('The request form of "Emailed request" does not show the field, which becomes required: Jira refuses a create without "Effort points" ("Effort points is required.", the wording Jira gave when a REST create left out a different required field), so requests raised through that form cannot supply it and are expected to be refused (the form itself was not tested); the request type has no request type group, so customers never see that form; the create screen of ITS ("Quillbrook incident screen") does not show the field either, as the project\'s create-screen row says; which channels use this form (email, if one is set up) was not read');
    // Customer impact is on ITS's create screen: 38 is MAY_CHANGE there too, with the sentence that says so
    const ci = items(impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'portal').find((i) => i.objectId === QRT.emailed)!;
    expect(ci).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-28' });
    expect(ci.consequence).toContain('the create screen of ITS ("Quillbrook incident screen") shows the field');
    // its work type unknown: the hedge is about the form, never the portal
    const s = fs();
    s.requestTypes.find((x) => x.id === QRT.report)!.issueTypeId = null;
    const unknown = items(impactOf(s, QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.submitRequest] }), 'portal').find((i) => i.objectId === QRT.report)!;
    expect(unknown).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-28' });
    // the condition opens the row's own no-group sentence (create screen clause and channel doubt kept)
    expect(unknown.consequence).toMatch(/^If the request type creates "Submit a request or incident" issues: the request form of "Report an incident" does not show the field, which becomes required: .*the create screen of ITS \("Quillbrook incident screen"\) does not show the field either, .*; which channels use this form \(email, if one is set up\) was not read; the crawl did not record its work type$/);
    expect(unknown.summary).toBe('If a channel uses its form, its requests may be refused (its work type was not recorded)');
    expect(unknown.consequence).not.toContain('portal');
  });
});

describe('#4 setRequired x portal: the REST create claim names the endpoint E5 used', () => {
  it('portal BREAKS sentences say "Jira REST creates (POST /rest/api/3/issue)" and that the JSM request API was not tested', () => {
    const r = impactOf(fs(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    for (const id of [QRT.submit, QRT.ask]) {
      const item = items(r, 'portal').find((i) => i.objectId === id)!;
      expect(item).toMatchObject({ effect: 'BREAKS', rule: 'F-28' });
      expect(item.consequence).toContain('Jira REST creates (POST /rest/api/3/issue) that set the field still work; the JSM request API was not tested');
      expect(item.consequence).not.toMatch(/(^|; )API creates that set the field still work/);
    }
  });
});

describe('#5 a merged board item says the error and the restore clause once', () => {
  const withSubFilter = (asWritten = 'Severity'): Snapshot => {
    const s = fs();
    s.boards.find((b) => b.id === QBOARD.incident)!.subFilterJql = `${asWritten} is not EMPTY`;
    s.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: QBOARD.incident, subId: null, fieldId: QF.severity, form: asWritten.startsWith('cf[') ? 'ID' : 'NAME', asWritten, place: 'where' });
    return s;
  };

  it('delete: filter and sub-filter by name are one opening, one error, one "shows none", one restore', () => {
    const board = all(impactOf(withSubFilter(), QF.severity, { kind: 'delete' })).filter((i) => i.objectKind === 'board' && i.objectId === QBOARD.incident);
    expect(board).toHaveLength(1);
    const c = board[0]!.consequence;
    expect(board[0]).toMatchObject({ effect: 'BREAKS', rule: 'F-06', area: 'boards' });
    expect(c).toBe("The board's filter and its sub-filter name a field in the trash: Jira's JQL validation reports \"Field 'Severity' does not exist or you do not have permission to view it.\"; search by that name returns no issues, so the board shows none; restoring the field from the trash within 60 days repairs it");
    expect(count(board[0]!.what, 'Quillbrook incident board')).toBe(1);
    expect(board[0]!.what).toBe('Board "Quillbrook incident board" is built on filter "Open S1 incidents", which names "Severity"; its sub-filter names "Severity" by name as Severity');
  });

  it('delete: a sub-filter by cf[N] and a filter by name keep their own facts, the restore clause once at the end', () => {
    const c = all(impactOf(withSubFilter('cf[10114]'), QF.severity, { kind: 'delete' })).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.incident)!.consequence;
    expect(count(c, 'restoring the field from the trash within 60 days repairs it')).toBe(1);
    expect(c.endsWith('restoring the field from the trash within 60 days repairs it')).toBe(true);
    expect(c).toContain("Field 'Severity' does not exist");
    expect(c).toContain("Field 'cf[10114]' does not exist");
  });

  it('rename: one opening and one ending for the filter and the sub-filter', () => {
    const c = all(impactOf(withSubFilter(), QF.severity, { kind: 'rename', newName: 'Impact level' })).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.incident)!.consequence;
    expect(c).toBe("The board's filter and its sub-filter still say the old name, and Jira's JQL validation reports \"Field 'Severity' does not exist or you do not have permission to view it.\"; the board may keep showing its issues for a while (Jira kept matching some old names for over 15 minutes, others for under a minute), then it may show none");
  });

  it('removeFromFieldScheme: the board is named once and its sentence said once', () => {
    const item = all(impactOf(withSubFilter(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps })).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.incident)!;
    expect(count(item.consequence, 'The board shows what its JQL returns')).toBe(1);
    expect(count(item.what, 'Quillbrook incident board')).toBe(1);
  });

  it('hide (field-configuration site): one board item that names both', () => {
    const s = quillbrookSnapshot();
    const board = s.boards.find((b) => b.filterId !== null && s.jqlFieldRefs.some((r) => r.sourceKind === 'filter' && r.sourceId === b.filterId && r.fieldId === F.severity))!;
    board.subFilterJql = 'Severity is not EMPTY';
    s.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: board.id, subId: null, fieldId: F.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
    const rows = all(impactOf(s, F.severity, { kind: 'hide', configId: CONFIG.itsIncident })).filter((i) => i.objectKind === 'board' && i.objectId === board.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.what).toMatch(/, and its sub-filter names it too$/);
    expect(rows[0]!.consequence).toMatch(/^The board shows what its filter and sub-filter return: hidden fields are dropped/);
    expect(count(rows[0]!.consequence, 'Hidden fields') + count(rows[0]!.consequence, 'hidden fields')).toBe(1);
  });
});

describe('#6 setRequired x F-26 BREAKS: what was seen first, the UI outcome after it, hedged', () => {
  it('Effort points required in scheme 35: the ITS row leads with Jira\'s refusal', () => {
    const its = items(impactOf(fs(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'screens').find((i) => i.objectId === QP.ITS)!;
    expect(its).toMatchObject({ effect: 'BREAKS', rule: 'F-26' });
    expect(its.consequence).toBe('Jira refuses to create issues in ITS without "Effort points" ("Effort points is required.", the wording Jira gave when a REST create left out a different required field), and the create screen "Quillbrook incident screen" does not show it, so creating them through the UI is expected to fail (the UI create form was not tested); creates through the API or automation must set it, and integrations that read Jira\'s create metadata are not told about it');
    const pdash = items(impactOf(fs(), QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true }), 'screens').find((i) => i.objectId === QP.PDASH)!;
    expect(pdash.consequence).toMatch(/^Jira refuses to create issues in PDASH without "Target release date"/);
    expect(pdash.consequence).not.toContain('Nobody can create');
  });
});

describe('#10 removeFromScreen on a field-configuration site follows the field\'s contexts', () => {
  it('Severity has no context in ITS: ITS gets a NONE row, no F-26, and Start work breaks in APPS only', () => {
    const r = impactOf(legacyQuillbrook(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    const its = all(r).find((i) => i.objectKind === 'project' && i.objectId === QP.ITS)!;
    expect(its).toMatchObject({ effect: 'NONE', rule: 'F-10' });
    expect(its.consequence).toBe('Nothing changes in ITS: no context of "Severity" covers ITS, so users there never saw it');
    const apps = all(r).find((i) => i.objectKind === 'project' && i.objectId === QP.APPS)!;
    expect(apps).toMatchObject({ effect: 'BREAKS', rule: 'F-26' });
    const start = items(r, 'workflows').find((i) => i.objectId.endsWith('/21'))!;
    expect(start).toMatchObject({ effect: 'BREAKS', rule: 'F-30', projectKeys: ['APPS'] });
    expect(r.headline).toBe('Removing "Severity" from screen "Quillbrook incident screen" breaks 2 things across 1 project.');
  });

  it('with ignoreContext off the validator already asked for a value no screen in ITS could give: still nothing new there', () => {
    const s = legacyQuillbrook();
    s.workflowRuleRefs.find((x) => x.transitionId === '21')!.ignoreContext = false;
    const start = items(impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), 'workflows').find((i) => i.objectId.endsWith('/21'))!;
    expect(start.projectKeys).toEqual(['APPS']);
  });

  it('a requirement follows a context limited to some issue types', () => {
    const s = legacyQuillbrook();
    const ctx = s.contexts.find((c) => c.fieldId === QF.severity)!;
    ctx.isAnyIssueType = false;
    ctx.issueTypeIds = [WT.bug];
    const apps = all(impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident })).find((i) => i.objectKind === 'project' && i.objectId === QP.APPS)!;
    expect(apps.what).toContain('for "Bug"');
    expect(apps.consequence).toMatch(/^Jira refuses to create "Bug" issues in APPS/);
  });

  it('contexts not all read: availability in ITS is unknown, so MAY_CHANGE, never NONE or BREAKS', () => {
    const s = legacyQuillbrook();
    s.stages.contexts.warnings = [`contexts: 403 on the project mapping of ${QF.severity}; its contexts could not be read`];
    const r = impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    const its = all(r).find((i) => i.objectKind === 'project' && i.objectId === QP.ITS)!;
    expect(its).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    expect(its.consequence).toContain("whether the field applies in ITS is unknown (the field's contexts were not all read, and none read covers ITS)");
    const start = items(r, 'workflows').find((i) => i.objectId.endsWith('/21'))!;
    expect(start).toMatchObject({ effect: 'BREAKS', projectKeys: ['APPS'] });
    expect(start.consequence).toContain('in ITS it may block too, but whether the field is available there is unknown');
  });
});

describe('#11 removeFromScreen x a required-field validator whose transition has its own screen', () => {
  const resolveOn = (screenId: string | null, hasScreen: boolean, holds: boolean): ImpactReport => {
    const s = fs();
    s.screens.push({ id: '10070', name: 'Resolve issue screen', description: 'Resolution and comment' });
    if (holds) s.screenFieldUses.push({ fieldId: QF.customerImpact, screenId: '10070' });
    const ref = s.workflowRuleRefs.find((r) => r.transitionId === '31')!;
    ref.hasScreen = hasScreen;
    ref.transitionScreenId = screenId;
    return impactOf(s, QF.customerImpact, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
  };

  it('its own screen does not hold the field: as for a transition with no screen (BREAKS F-30 where no edit screen holds it)', () => {
    const resolve = items(resolveOn('10070', true, false), 'workflows').find((i) => i.objectId.endsWith('/31'))!;
    expect(resolve).toMatchObject({ effect: 'BREAKS', rule: 'F-30', projectKeys: ['APPS', 'ITS'] });
    expect(resolve.consequence).toBe('Issues without a value in "Customer impact" can no longer complete transition "Resolve" from Jira\'s screens in APPS, ITS: its own screen "Resolve issue screen" does not hold the field, and no edit screen there holds the field any more; a REST edit may still set it first (not tested for a field the project\'s field scheme leaves optional: Jira accepted a REST edit of a field on no screen that the project\'s field scheme required)');
  });

  it('its own screen holds the field: no item (the user fills it there)', () => {
    expect(items(resolveOn('10070', true, true), 'workflows')).toEqual([]);
  });

  it('it shows a screen the crawl did not record: MAY_CHANGE F-30 that says so', () => {
    const resolve = items(resolveOn(null, true, false), 'workflows').find((i) => i.objectId.endsWith('/31'))!;
    expect(resolve).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-30' });
    expect(resolve.consequence).toContain('it shows a screen of its own that the crawl did not record, so whether that screen offers the field is unknown');
  });
});

describe('#12 a company-managed project on no recorded field scheme: availability unknown, not "does not hold"', () => {
  const noSchemeIts = (): Snapshot => {
    const s = fs();
    s.fieldSchemes.find((x) => x.id === QS.its)!.projectIds = [];
    s.stages.fieldSchemes.warnings = ['fieldSchemes: project ITS has no field scheme; field availability there is unknown'];
    return s;
  };

  it('removeFromScreen: ITS is MAY_CHANGE and says the crawl found no field scheme; Start work names ITS as unsure', () => {
    const r = impactOf(noSchemeIts(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    const its = all(r).find((i) => i.objectKind === 'project' && i.objectId === QP.ITS)!;
    expect(its).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-10' });
    expect(its.consequence).toBe('Whether users in ITS see the field is unknown: the crawl found no field scheme for ITS; if they do, they no longer see it on this screen when creating, editing or viewing issues');
    expect(all(r).some((i) => i.consequence.includes('does not hold the field, so users there never saw it'))).toBe(false);
    const start = items(r, 'workflows').find((i) => i.objectId.endsWith('/21'))!;
    expect(start).toMatchObject({ effect: 'BREAKS', projectKeys: ['APPS'] });
    expect(start.consequence).toContain('in ITS it may block too, but whether the field is available there is unknown (the crawl found no field scheme for ITS)');
  });

  it('delete: the data row keeps ITS ("any values stored in 2 projects")', () => {
    const r = impactOf(noSchemeIts(), QF.severity, { kind: 'delete' });
    expect(items(r, 'data')[0]!.projectKeys.sort()).toEqual(['APPS', 'ITS']);
    expect(r.headline).toContain('(any values stored in 2 projects)');
  });

  it('a team-managed project on no scheme is not unknown (company-managed fields do not apply there)', () => {
    const s = noSchemeIts();
    s.projects.find((p) => p.id === QP.ITS)!.simplified = true;
    expect(items(impactOf(s, QF.severity, { kind: 'delete' }), 'data')[0]!.projectKeys).toEqual(['APPS']);
  });
});

describe('#13 removeFromFieldScheme with W covering every work type the field has in S', () => {
  const storyPointsOnlyInScheme1 = (): Snapshot => {
    const s = fs();
    const apps = s.fieldSchemes.find((x) => x.id === QS.apps)!;
    apps.fieldIds = apps.fieldIds.filter((f) => f !== QF.storyPoints);
    s.fieldSchemeItems = s.fieldSchemeItems.filter((i) => !(i.schemeId === QS.apps && i.fieldId === QF.storyPoints));
    s.filters.push({ id: '20000', name: 'Big stories', jql: '"Story Points" > 5', sharing: 'project', sharedProjectIds: [QP.PAPI], favouritedCount: 0, subscriptionCount: 0 });
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '20000', subId: null, fieldId: QF.storyPoints, form: 'NAME', asWritten: '"Story Points"', place: 'where' });
    return s;
  };

  it('is the last-scheme removal: the JQL rows break as for the whole removal, and the scheme row says why', () => {
    const s = storyPointsOnlyInScheme1();
    const whole = impactOf(s, QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    const allTypes = impactOf(s, QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.epic, WT.story] });
    const filter = (r: ImpactReport): ImpactItem => items(r, 'jql').find((i) => i.objectId === '20000')!;
    expect(filter(whole)).toMatchObject({ effect: 'BREAKS', rule: 'F-29' });
    expect(filter(allTypes)).toMatchObject({ effect: 'BREAKS', rule: 'F-29' });
    expect(filter(allTypes).consequence).toBe(filter(whole).consequence);
    expect(items(allTypes, 'fieldSchemes')[0]!.consequence).toContain('these are all the work types the field has in "Default Field Scheme", so it is left on none there');
    expect(items(allTypes, 'fieldSchemes')[0]!.consequence).toContain('is the last field scheme with a live project that holds it');
    // the board estimating with it and the JQL agree: the field is gone from PAPI
    expect(items(allTypes, 'boards').filter((i) => i.rule === 'F-13').map((i) => i.effect)).toEqual(['BREAKS', 'BREAKS']);
  });

  it('W covering only some of its work types stays a partial removal', () => {
    const r = impactOf(storyPointsOnlyInScheme1(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.epic] });
    expect(items(r, 'jql').find((i) => i.objectId === '20000')).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    expect(items(r, 'fieldSchemes')[0]!.consequence).not.toContain('left on none');
  });
});

describe('#14 a board\'s quick filters: each is its own item, as README says', () => {
  it('README counts quick filters as their own items, and the engine does so', () => {
    const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
    expect(readme).toContain("a board's filter, sub-filter, estimation and rank uses are one board item; each quick filter is its own item");
    expect(readme).not.toContain('a board\'s filter, sub-filter, quick filter, estimation and rank uses are one board item');
    const s = fs();
    s.boards.find((b) => b.id === QBOARD.incident)!.quickFilters.push({ id: '60', name: 'S1 only', jql: 'Severity = "S1 Critical"' });
    s.jqlFieldRefs.push({ sourceKind: 'board_quick_filter', sourceId: QBOARD.incident, subId: '60', fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
    const kinds = all(impactOf(s, QF.severity, { kind: 'delete' })).filter((i) => i.objectId.startsWith(QBOARD.incident)).map((i) => `${i.objectKind}:${i.objectId}`);
    expect(kinds.sort()).toEqual([`board:${QBOARD.incident}`, `quickFilter:${QBOARD.incident}/60`]);
  });
});

// the legacy fixture keeps its own behaviour: Severity's global context covers ITS there
describe('field-configuration fixture unchanged where contexts cover the project', () => {
  it('ITS still breaks on its create screen', () => {
    const its = all(impactOf(quillbrookSnapshot(), F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsCreate })).find((i) => i.objectKind === 'project' && i.objectId === P.ITS)!;
    expect(its).toMatchObject({ effect: 'BREAKS', rule: 'F-26' });
  });
});
