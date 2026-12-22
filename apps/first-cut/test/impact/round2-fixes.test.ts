// Regression tests for the impact engine, from checks on a live test site, on the
// field-schemes fixture (the seeded test-site state) unless the case is about field-configuration sites.
import { describe, expect, it } from 'vitest';
import { jqlErrorFor } from '../../src/impact/change-delete';
import { fieldSummaries, impactOf } from '../../src/impact/engine';
import { WORKFLOW_WORK_TYPES_LINE } from '../../src/impact/text';
import { jqlUnknownSortError } from '../../src/impact/verdicts';
import type { ImpactItem } from '../../src/impact/types';
import { F, P, SCREEN, quillbrookSnapshot } from '../fixtures/snapshot';
import { QBOARD, QF, QFILTER, QP, QS, QSCREEN, RULE, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const label = (i: ImpactItem | undefined): string => `${i?.effect} ${i?.rule} ${i?.objectId} ${i?.projectKeys.join(',')}`;
const all = (r: ReturnType<typeof impactOf>): ImpactItem[] => r.groups.flatMap((g) => g.items);

describe('ORDER BY only: Jira says "Not able to sort using field", not "does not exist" (probe P1)', () => {
  it('the sort error is quoted for an ORDER BY reference, the unknown-field error elsewhere', () => {
    expect(jqlUnknownSortError('Severity')).toBe(`"Not able to sort using field 'Severity'."`);
    const ref = { sourceKind: 'filter' as const, sourceId: '1', subId: null, fieldId: QF.targetRelease, form: 'NAME' as const, asWritten: '"Target release date"' };
    expect(jqlErrorFor({ ...ref, place: 'orderBy' })).toBe(`Jira's JQL validation reports "Not able to sort using field 'Target release date'."`);
    expect(jqlErrorFor({ ...ref, place: 'where' })).toBe(`Jira's JQL validation reports "Field 'Target release date' does not exist or you do not have permission to view it."`);
  });

  it('rename x filter 10053 (Severity only in ORDER BY): MAY_CHANGE with the likely sort error and what search did', () => {
    const byImpact = items(impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Incident severity' }), 'jql').find((i) => i.objectId === QFILTER.byImpact);
    expect(byImpact).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-01' });
    expect(byImpact?.consequence).toContain(`"Not able to sort using field 'Severity'."`);
    expect(byImpact?.consequence).not.toContain('does not exist');
    expect(byImpact?.consequence).not.toContain('how search sorts by an old name was not tested');
  });

  it('delete x a quick filter and a sub-filter that only sort by the field', () => {
    const s = fs();
    s.boards[2]!.quickFilters.push({ id: '60', name: 'By severity', jql: 'ORDER BY Severity' });
    s.jqlFieldRefs.push({ sourceKind: 'board_quick_filter', sourceId: QBOARD.incident, subId: '60', fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'orderBy' });
    const quick = items(impactOf(s, QF.severity, { kind: 'delete' }), 'jql').find((i) => i.objectId === `${QBOARD.incident}/60`);
    expect(quick).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(quick?.consequence).toBe(`The quick filter's JQL sorts by a field in the trash: Jira's JQL validation reports "Not able to sort using field 'Severity'."; search still returned the same issues, ordered by the remaining sort keys only (seen for a never-existing and a trashed field), so the issues may come back in another order; restoring the field from the trash within 60 days repairs it`);
  });
});

describe('delete x filter 10053: its ORDER BY Severity is named in the consequence', () => {
  it('the cf[N] where clause and the ORDER BY name both get their Jira text; the board on such a filter says the order may change', () => {
    const s = fs();
    // put the incident board on filter 10053 to see the board sentence
    s.boards[2]!.filterId = QFILTER.byImpact;
    const r = impactOf(s, QF.severity, { kind: 'delete' });
    const byImpact = items(r, 'jql').find((i) => i.objectId === QFILTER.byImpact);
    expect(byImpact?.consequence).toContain(`"Field 'cf[10114]' does not exist or you do not have permission to view it."`);
    expect(byImpact?.consequence).toContain(`its ORDER BY names the field too, and validation also reports "Not able to sort using field 'Severity'."`);
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.incident);
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06' });
    expect(board?.consequence).toContain("its filter's ORDER BY names the field too, so the issues may come back in another order");
  });
});

describe('removeFromScreen x a screenless required-field validator (F-30)', () => {
  it('names the way out (REST edit); BREAKS where no edit screen holds the field, MAY_CHANGE when another edit screen does', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    expect(items(r, 'workflows')[0]).toMatchObject({ effect: 'BREAKS', rule: 'F-30' });
    expect(items(r, 'workflows')[0]?.consequence).toBe('Issues without a value in "Customer impact" can no longer complete transition "Resolve" from Jira\'s screens in APPS, ITS: it has no screen of its own, and no edit screen there holds the field any more; a REST edit may still set it first (not tested for a field the project\'s field scheme leaves optional: Jira accepted a REST edit of a field on no screen that the project\'s field scheme required)');
    const s = fs();
    // ITS also edits on a second screen that holds the field
    s.screens.push({ id: '10099', name: 'IT desk edit screen', description: '' });
    s.screenFieldUses.push({ fieldId: QF.customerImpact, screenId: '10099' });
    s.screenSchemes.push({ id: '10099', name: 'IT desk edit scheme', screens: { default: '10099', create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10044'] });
    s.issueTypeScreenSchemes[2] = { ...s.issueTypeScreenSchemes[2]!, projectIds: [QP.APPS, QP.ITS] };
    const two = items(impactOf(s, QF.customerImpact, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), 'workflows')[0];
    expect(two).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-30' });
    expect(two?.consequence).toBe('Transition "Resolve" has no screen of its own, and this screen no longer offers "Customer impact" for edit; in APPS, ITS another edit screen ("IT desk edit screen") still holds it for the work types that use that screen (which work type uses which screen scheme is read by the crawl but not kept)');
  });
});

describe('removeFromScreen: one item per project (F-26 over F-10)', () => {
  it('Severity off 10062: APPS once (BREAKS F-26), ITS once (COSMETIC F-10)', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    const projects = all(r).filter((i) => i.objectKind === 'project');
    expect(projects.map(label)).toEqual([`BREAKS F-26 ${QP.APPS} APPS`, `COSMETIC F-10 ${QP.ITS} ITS`]);
    expect(r.totals).toMatchObject({ BREAKS: 2, COSMETIC: 2 });
  });
});

describe('headline: stored values are hedged as the data row is', () => {
  it('a field with no recorded values reads "any values stored in N projects"', () => {
    expect(impactOf(fs(), QF.effortPoints, { kind: 'delete' }).headline).toBe('Deleting "Effort points" breaks 1 thing (any values stored in 2 projects).');
    expect(impactOf(fs(), QF.targetRelease, { kind: 'delete' }).headline).toBe('Deleting "Target release date" breaks 3 things across 4 projects (any values stored in 4 projects).');
  });
});

describe('fieldSummaries on a field-schemes site: the fieldConfigs slot counts field schemes', () => {
  it('counts the schemes with a live project that hold the field', () => {
    const counts = Object.fromEntries(fieldSummaries(fs()).map((x) => [x.field.name, x.counts.fieldConfigs]));
    expect(counts).toMatchObject({ Severity: 2, 'Customer impact': 2, 'Effort points': 2, 'Target release date': 3, 'Root cause': 2, 'Story Points': 2 });
    const effort = fieldSummaries(fs()).find((x) => x.field.id === QF.effortPoints);
    // no longer "nothing in the snapshot": its two scheme placements are dependents, as its delete report lists them
    expect(effort?.dependents).toBe(2);
    // a scheme no live project uses does not count
    const s = fs();
    s.fieldSchemes[1] = { ...s.fieldSchemes[1]!, fieldIds: [QF.effortPoints] };
    expect(fieldSummaries(s).find((x) => x.field.id === QF.effortPoints)?.counts.fieldConfigs).toBe(2);
  });

  it('field-configuration sites still count the configurations that hide or require the field', () => {
    expect(fieldSummaries(quillbrookSnapshot()).find((x) => x.field.id === F.severity)?.counts.fieldConfigs).toBe(1);
  });
});

describe('delete x context: it goes to the trash with the field', () => {
  it('says trash, 60 days and that restoring was not tested for contexts', () => {
    const ctx = items(impactOf(fs(), QF.severity, { kind: 'delete' }), 'contexts')[0];
    expect(ctx?.consequence).toBe('The context goes to the trash with the field and is deleted for good after 60 days; restoring the field within that time should bring it back (not tested)');
  });
});

describe('setRequiredInFieldScheme x portal (F-28): scoped to the form, says what was tested', () => {
  it('BREAKS for the form; the REST create was tested, the portal, email and JSM request API were not', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    // 39 has no request type group: MAY_CHANGE whether or not ITS's create screen shows the field (which
    // channels use its form was not read)
    const s0 = fs();
    s0.screenFieldUses = s0.screenFieldUses.filter((u) => u.fieldId !== QF.severity);
    const report = items(impactOf(s0, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'portal').find((i) => i.objectId === '39');
    expect(report).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-28', summary: 'If a channel uses its form, its requests are expected to be refused' });
    expect(report?.consequence).not.toContain('cannot be raised');
    // no group and no create screen showing the field: its own sentence, no claim about the portal
    expect(report?.consequence).toBe('The request form of "Report an incident" does not show the field, which becomes required: Jira refuses a create without "Severity" ("Severity is required.", the wording Jira gave when a REST create left out a different required field), so requests raised through that form cannot supply it and are expected to be refused (the form itself was not tested); the request type has no request type group, so customers never see that form; the create screen of ITS ("Quillbrook incident screen") does not show the field either, as the project\'s create-screen row says; which channels use this form (email, if one is set up) was not read');
    expect(items(r, 'portal').find((i) => i.objectId === '36')?.consequence).toBe('Jira refuses a create without "Severity" ("Severity is required.", the wording Jira gave when a REST create left out a different required field), and the portal form of "Submit a request or incident" does not show the field, so requests raised through that form cannot supply it and are expected to be refused (the portal and email were not tested); Jira REST creates (POST /rest/api/3/issue) that set the field still work; the JSM request API was not tested');
    const s = fs();
    s.requestTypes.find((x) => x.id === '39')!.issueTypeId = null;
    const unknown = items(impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.submitRequest] }), 'portal').find((i) => i.objectId === '39');
    expect(unknown).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-28' });
    // no request type group: the condition opens the no-group sentence (create screen clause, channels not read)
    expect(unknown?.consequence).toMatch(/^If the request type creates "Submit a request or incident" issues: the request form of "Report an incident" does not show the field, which becomes required: Jira refuses a create without "Severity" .*; the create screen of ITS \("Quillbrook incident screen"\) shows the field, .*; the crawl did not record its work type$/);
  });
});

describe('hide and narrowContext (field-configuration sites): one item per JQL text, the boards on them named', () => {
  it('hide: no aggregate "N JQL references" row; board items carry the board', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'hide', configId: '10401' });
    expect(all(r).some((i) => i.objectId === 'jql')).toBe(false);
    // board 10701 is built on `project = APPS AND ...`, which covers none of the projects using "ITS incident fields"
    expect(items(r, 'boards').map((i) => `${i.effect} ${i.rule} ${i.objectKind} ${i.objectId}`)).toEqual(['MAY_CHANGE F-29 board 10700', 'NONE F-29 board 10701']);
    // the headline counts objects: 3 JQL texts, 1 board, 2 validators and the edit rule
    expect(r.totals.MAY_CHANGE).toBe(7);
  });
});

describe('rename x board: no claim that the board ends empty', () => {
  it('matches the filter wording (some old names dropped within a minute) and says it may show none', () => {
    const board = items(impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Impact level' }), 'boards').find((i) => i.objectId === QBOARD.incident);
    expect(board?.consequence).toContain('(Jira kept matching some old names for over 15 minutes, others for under a minute), then it may show none');
    expect(board?.consequence).not.toMatch(/then shows none/);
  });
});

describe('automation: one item per rule, the worst part deciding', () => {
  it('removeFromFieldScheme: the seeded rule is one MAY_CHANGE item; the headline counts 3 objects that may change', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(items(r, 'automation').map(label)).toEqual([`MAY_CHANGE F-29 ${RULE} APPS`]);
    expect(items(r, 'automation')[0]?.evidence).toBe('trigger.value.fields[0].value: customfield_10114; components[0].value: Severity; components[1].value.comment: {{issue.Severity}}');
    expect(items(r, 'automation')[0]?.consequence).toMatch(/^Its trigger "jira.issue.field.changed" watches a field that is unavailable in APPS, so the rule may no longer fire there/);
    expect(r.headline).toBe('Removing "Severity" from field scheme "Quillbrook Apps field scheme" breaks 1 thing (any values stored in 1 project); 3 things may change.');
  });

  it('an Edit/Create action in the rule makes it BREAKS F-21', () => {
    const s = fs();
    s.automation!.refs.push({ ruleId: RULE, ruleName: 'Escalate S1 incidents', state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.edit', fieldId: QF.severity, form: 'ID', asWritten: 'customfield_10114', path: 'components[2].value', projectIds: [QP.APPS] });
    const rule = items(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), 'automation');
    expect(rule.map(label)).toEqual([`BREAKS F-21 ${RULE} APPS`]);
    expect(rule[0]?.consequence).toMatch(/^Its action "jira.issue.edit" can no longer set the field in APPS: .*; its trigger .*; its action "jira.issue.comment" reads a field .*; its condition "jira.jql.condition" still matches any values stored in APPS .* \(an automation rule was not run\)$/);
  });

  it('delete and rename: one item per rule (delete 6 objects break, rename 3; filter 10053 sorts only)', () => {
    const del = impactOf(fs(), QF.severity, { kind: 'delete' });
    expect(items(del, 'automation').map(label)).toEqual([`BREAKS F-07 ${RULE} APPS`]);
    expect(del.totals.BREAKS).toBe(6);
    const ren = impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Impact level' });
    expect(items(ren, 'automation').map(label)).toEqual([`BREAKS F-04 ${RULE} APPS`]);
    expect(ren.headline).toBe('Renaming "Severity" to "Impact level" breaks 3 things across 2 projects; 1 thing may change.');
  });

  it('hide and removeFromScreen: a rule with two Edit/Create actions is one item', () => {
    const s = quillbrookSnapshot();
    s.automation!.refs.push({ ...s.automation!.refs[3]!, componentType: 'jira.issue.create', path: 'components[1].value.operations[0].field.value' });
    expect(items(impactOf(s, F.severity, { kind: 'hide', configId: '10401' }), 'automation')).toHaveLength(1);
    const scr = items(impactOf(s, F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsCreate }), 'automation');
    expect(scr).toHaveLength(1);
    expect(scr[0]?.what).toBe('Rule "Mirror severity to customer impact" (ENABLED) refers to "Severity" in its action "jira.issue.edit" by id (customfield_10050) and its action "jira.issue.create" by id (customfield_10050)');
  });
});

describe('removeFromFieldScheme on some work types: the field stays on the others', () => {
  it('Story Points off Epic in scheme 1 (the test site): the boards may change, not break', () => {
    const r = impactOf(fs(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.epic] });
    expect(items(r, 'boards').map(label)).toEqual([`MAY_CHANGE F-13 ${QBOARD.papi} PAPI`, `MAY_CHANGE F-13 ${QBOARD.platform} PAPI`]);
    expect(items(r, 'boards')[0]?.consequence).toBe('"Story Points" leaves "Epic" issues in PAPI but stays on "Story" issues there, so the board\'s estimates of "Epic" issues may stop (which work types the board shows was not read)');
    expect(r.headline).toBe('Removing "Story Points" from field scheme "Default Field Scheme" for "Epic" issues breaks 1 thing (any values stored in 1 project); 2 things may change.');
  });

  it('Severity off Bug in scheme 36: validator, screen, JQL and automation sentences name Bug; notCovered says workflows are not mapped to work types', () => {
    const s = fs();
    s.automation!.refs.push({ ruleId: 'r2', ruleName: 'Copy severity', state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.edit', fieldId: QF.severity, form: 'ID', asWritten: 'customfield_10114', path: 'components[0].value', projectIds: [QP.APPS] });
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug] });
    const startWork = items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/21`);
    // A removal from some work types was not tested, so the sentence says so
    expect(startWork?.consequence).toBe('Transition "Start work" in APPS is expected to stop requiring "Severity" on "Bug" issues: Jira skipped a field the project\'s field scheme did not hold, whatever ignoreContext said, when the field left a project\'s whole field scheme (a removal from some work types was not tested); on other work types it still requires it (which work type uses which workflow was not read)');
    expect(items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/41`)?.consequence).toContain('The field is no longer available on "Bug" issues in APPS');
    expect(items(r, 'screens')[0]?.consequence).toBe('Users in APPS no longer see the field on "Quillbrook incident screen" for "Bug" issues, although the screen still lists it');
    expect(items(r, 'jql')[0]?.consequence).toBe('The JQL stays valid and still matches any values stored in APPS, although the field is hidden on "Bug" issues there');
    expect(items(r, 'automation').find((i) => i.objectId === RULE)?.consequence).toContain('unavailable on "Bug" issues in APPS');
    // an Edit/Create action in a project that keeps the field on other work types may change, not break
    const copy = items(r, 'automation').find((i) => i.objectId === 'r2');
    expect(copy).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-21' });
    expect(copy?.consequence).toContain('can no longer set the field on "Bug" issues in APPS');
    expect(copy?.consequence).toContain('which work types the rule acts on was not read');
    expect(r.notCovered).toContain(WORKFLOW_WORK_TYPES_LINE);
    expect(impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }).notCovered).not.toContain(WORKFLOW_WORK_TYPES_LINE);
    // the whole scheme: the action breaks as before
    expect(items(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), 'automation').find((i) => i.objectId === 'r2')).toMatchObject({ effect: 'BREAKS', rule: 'F-21' });
  });
});

describe('setRequiredInFieldScheme: the live-count JQL covers only work types that become required', () => {
  it('drops a work type that is already required', () => {
    const s = fs();
    // scheme 36: Story Points on Story and Epic, Story already required
    s.fieldSchemeItems[2] = { ...s.fieldSchemeItems[2]!, workTypeRequired: [{ workTypeId: WT.story, isRequired: true }, { workTypeId: WT.epic, isRequired: false }] };
    const r = impactOf(s, QF.storyPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    expect(items(r, 'data')[0]?.evidence).toBe(`project in (APPS) AND issuetype in (${WT.epic}) AND cf[10067] is EMPTY`);
    expect(items(r, 'data')[0]?.what).toBe('"Epic" issues in APPS without a value in "Story Points"');
  });

  it('projects that become required on different work types get one clause each', () => {
    const s = fs();
    s.fieldSchemes[4] = { ...s.fieldSchemes[4]!, projectIds: [QP.APPS, QP.PAPI] };
    s.fieldSchemes[0] = { ...s.fieldSchemes[0]!, projectIds: [QP.PDASH] };
    // PAPI already requires Story Points on Story; APPS on nothing
    s.fieldSchemeItems[2] = { ...s.fieldSchemeItems[2]!, workTypeRequired: [{ workTypeId: WT.story, isRequired: false }, { workTypeId: WT.epic, isRequired: false }] };
    s.projectWorkTypes = s.projectWorkTypes!.map((p) => (p.projectId === QP.PAPI ? { ...p, workTypeIds: [WT.epic] } : p));
    const r = impactOf(s, QF.storyPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    expect(items(r, 'data')[0]?.evidence).toBe(`((project in (APPS) AND issuetype in (${WT.story}, ${WT.epic})) OR (project in (PAPI) AND issuetype in (${WT.epic}))) AND cf[10067] is EMPTY`);
  });
});

describe('removeFromScreen x a validator on the transition screen (F-30 BREAKS) honours field schemes', () => {
  it('nothing blocks in a project whose scheme does not hold the field; such projects are left out', () => {
    const s = fs();
    s.workflows[0] = { ...s.workflows[0]!, projectIds: [QP.PAPI] };
    expect(items(impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), 'workflows')).toEqual([]);
    s.workflows[0] = { ...s.workflows[0]!, projectIds: [QP.PAPI, QP.APPS] };
    expect(items(impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), 'workflows').map(label)).toEqual([`BREAKS F-30 ${WORKFLOW}/21 APPS`]);
  });
});

describe('rename to a system field name (F-16)', () => {
  it('flags that JQL by the new name means the system field, and names cf[N]', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Summary' });
    const clash = items(r, 'jql').find((i) => i.rule === 'F-16');
    expect(clash).toMatchObject({ effect: 'MAY_CHANGE', objectKind: 'issues', objectId: 'summary', objectName: 'System field "Summary"' });
    expect(clash?.consequence).toContain('JQL that says "Summary" means the system field, not this one');
    expect(clash?.consequence).toContain('cf[10114]');
    // a system field's clause name counts too
    expect(items(impactOf(fs(), QF.severity, { kind: 'rename', newName: 'createdDate' }), 'jql').some((i) => i.rule === 'F-16' && i.objectId === 'created')).toBe(true);
    expect(items(impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Impact level' }), 'jql').some((i) => i.rule === 'F-16')).toBe(false);
  });
});

describe('one item per board', () => {
  it('a sub-filter naming the field and the filter the board is built on are one board item', () => {
    const s = fs();
    s.boards[2]!.subFilterJql = 'Severity is not EMPTY';
    s.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: QBOARD.incident, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
    const r = impactOf(s, QF.severity, { kind: 'delete' });
    const boardRows = all(r).filter((i) => i.objectKind === 'board' && i.objectId === QBOARD.incident);
    expect(boardRows).toHaveLength(1);
    expect(boardRows[0]).toMatchObject({ area: 'boards', effect: 'BREAKS', rule: 'F-06' });
    expect(boardRows[0]?.what).toBe('Board "Quillbrook incident board" is built on filter "Open S1 incidents", which names "Severity"; its sub-filter names "Severity" by name as Severity');
  });

  it('a board estimating with the field on a filter that names it is one item (F-13 with the filter use joined)', () => {
    const s = fs();
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: QFILTER.nextRelease, subId: null, fieldId: QF.storyPoints, form: 'NAME', asWritten: '"Story Points"', place: 'where' });
    // The cover reads the JQL text, so the text says the clause the row records
    const next = s.filters.find((f) => f.id === QFILTER.nextRelease)!;
    next.jql = `"Story Points" > 3 AND ${next.jql}`;
    const r = impactOf(s, QF.storyPoints, { kind: 'delete' });
    const platform = items(r, 'boards').filter((i) => i.objectId === QBOARD.platform);
    // Filter 10056 names no project, so the board reaches where Story Points is available (APPS, PAPI)
    expect(platform.map(label)).toEqual([`BREAKS F-13 ${QBOARD.platform} PAPI,APPS`]);
    expect(platform[0]?.what).toBe('Board "Platform API board" estimates with "Story Points"; it is built on filter "Next release plan", which names "Story Points"; its filter does not limit the projects, so the board can show issues from every project');
  });
});

describe('narrowContext x data (field-configuration sites): no claim about search', () => {
  it('the data row leaves search to the JQL rows', () => {
    const data = items(impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.APPS] }), 'data')[0];
    expect(data?.consequence).not.toContain('search or edit');
    expect(data?.consequence).toContain('whether search still matches them was not tested (see the JQL rows)');
  });
});
