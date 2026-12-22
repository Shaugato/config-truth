// The engine on a FIELD-SCHEMES site (docs/field-schemes.md 4.3, 4.6, 4.7), over the seeded Quillbrook state of the test site.
import { describe, expect, it } from 'vitest';
import { fieldOptions, fieldSummaries, impactOf } from '../../src/impact/engine';
import { FIELD_SCHEMES_REFUSAL } from '../../src/impact/field-model';
import { buildIndex } from '../../src/impact/index';
import { CREATE_ACTIONS_LINE, PRODUCT_MANAGED_CAVEAT, REST_INTEGRATIONS_LINE } from '../../src/impact/text';
import { F, P, quillbrookSnapshot } from '../fixtures/snapshot';
import { QBOARD, QF, QFILTER, QP, QRT, QS, QSCREEN, RULE, WORKFLOW, WT, quillbrookFieldSchemesSnapshot } from './fixtures-fs';
import { areaCounts, effects, items } from './helpers';

const fs = quillbrookFieldSchemesSnapshot;
const label = (i: { effect: string; rule: string; objectId: string; projectKeys: string[] }): string => `${i.effect} ${i.rule} ${i.objectId} ${i.projectKeys.join(',')}`;

describe('index on a field-schemes snapshot', () => {
  const ix = buildIndex(fs());

  it('reads the model from the fieldSchemes stage', () => {
    expect(ix.fieldModel).toBe('fieldSchemes');
    expect(buildIndex(quillbrookSnapshot()).fieldModel).toBe('fieldConfigurations');
    const failed = fs();
    failed.stages.fieldSchemes = { ...failed.stages.fieldSchemes, status: 'failed', error: 'HTTP 500' };
    expect(buildIndex(failed).fieldModel).toBe('unknown');
  });

  it('fieldProjectIds follows the schemes and ignores the global contexts', () => {
    expect(ix.fieldProjectIds(QF.severity)).toEqual([QP.ITS, QP.APPS]);
    expect(ix.fieldProjectIds(QF.effortPoints)).toEqual([QP.ITS, QP.APPS]);
    expect(ix.fieldProjectIds(QF.targetRelease).sort()).toEqual([QP.APPS, QP.PAPI, QP.PDASH, QP.ITS].sort());
    // Story Points is restricted to Epic and Story; PDASH offers neither
    expect(ix.fieldProjectIds(QF.storyPoints).sort()).toEqual([QP.APPS, QP.PAPI].sort());
  });

  it('keeps the context rule on field-configuration and unknown snapshots', () => {
    // PDASH is team-managed there: a global context does not reach it
    expect(buildIndex(quillbrookSnapshot()).fieldProjectIds(F.severity)).toEqual([P.ITS, P.APPS, P.PAPI]);
    const unknown = fs();
    unknown.stages.fieldSchemes = { ...unknown.stages.fieldSchemes, status: 'failed' };
    expect(buildIndex(unknown).fieldProjectIds(QF.severity)).toEqual([QP.APPS, QP.ITS, QP.PAPI, QP.PDASH]);
  });

  it('schemeOfProject, fieldSchemesOf, schemeItem, fieldWorkTypesIn, projectWorkTypes, requirementIn', () => {
    expect(ix.schemeOfProject(QP.APPS)?.id).toBe(QS.apps);
    expect(ix.schemeOfProject(QP.PDASH)?.id).toBe(QS.defaultScheme);
    expect(ix.schemeOfProject('99999')).toBeNull();
    expect(ix.fieldSchemesOf(QF.severity).map((s) => s.id)).toEqual([QS.its, QS.apps]);
    expect(ix.schemeItem(QS.apps, QF.severity)).toMatchObject({ isRequired: true, canRemove: true });
    expect(ix.schemeItem(QS.its, QF.severity)).toBeNull();
    expect(ix.fieldWorkTypesIn(QF.severity, QP.APPS)).toBe('all');
    expect(ix.fieldWorkTypesIn(QF.severity, QP.PAPI)).toEqual([]);
    expect(ix.fieldWorkTypesIn(QF.storyPoints, QP.PAPI)).toEqual([WT.epic, WT.story]);
    expect(ix.fieldWorkTypesIn(QF.storyPoints, QP.PDASH)).toEqual([]);
    expect(ix.projectWorkTypes(QP.PDASH)).toEqual([WT.task, WT.subtask]);
    expect(ix.workTypesById.get(WT.bug)?.name).toBe('Bug');
    expect(ix.requirementIn(QF.severity, QP.APPS)).toEqual({ workTypeIds: 'all', source: 'field scheme "Quillbrook Apps field scheme"' });
    expect(ix.requirementIn(QF.severity, QP.ITS)).toBeNull();
    const perType = fs();
    perType.fieldSchemeItems[0] = { ...perType.fieldSchemeItems[0]!, isRequired: false, workTypeRequired: [{ workTypeId: WT.bug, isRequired: true }] };
    expect(buildIndex(perType).requirementIn(QF.severity, QP.APPS)).toEqual({ workTypeIds: [WT.bug], source: 'field scheme "Quillbrook Apps field scheme"' });
  });
});

describe('delete and rename on a field-schemes site', () => {
  it('delete Severity: values only where a scheme holds it; one item per filter; the field scheme rows are cosmetic (F-10), but one that requires the field may change', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'delete' });
    expect(items(r, 'data')[0]?.projectKeys).toEqual(['APPS', 'ITS']);
    expect(items(r, 'jql').map(label)).toEqual(['BREAKS F-06 10052 APPS,ITS', 'BREAKS F-06 10053 APPS,ITS']);
    const byImpact = items(r, 'jql')[1];
    expect(byImpact?.what).toBe('Filter "Severity by customer impact" names "Severity" by id in its where clause as cf[10114] and by name in its ORDER BY as Severity; its JQL does not limit the projects, but it matches only issues with a value in "Severity", so it can return issues from APPS, ITS, where the field is available (issues in other projects may still hold hidden values in it, which JQL still matches)');
    // the where clause names it by id, only as `cf[10114] is not EMPTY`: strict validation fails; E4 saw a `~` clause by
    // cf[N] still match in the 30 s after the trash, an `is not EMPTY` one was never tried;
    // its ORDER BY Severity adds Jira's sort error, and search drops that sort (read-only probe P1)
    expect(byImpact?.consequence).toBe("The filter's JQL names a field in the trash: Jira's JQL validation reports \"Field 'cf[10114]' does not exist or you do not have permission to view it.\"; whether its \"is not EMPTY\" clause by cf[N] still matches the stored values while the field is in the trash was not tested (a \"~\" clause by cf[N] still returned the stored values in the 30 s after the trash; on fields in the trash for a month, every cf[N] clause tried matched no issue, \"is EMPTY\" included), so the issues it matches through that clause may still come back or drop out; its ORDER BY names the field too, and validation also reports \"Not able to sort using field 'Severity'.\"; for an unknown sort field, search dropped that sort key and sorted by the others (seen for a never-existing and a trashed field), so whatever it returns may come back in another order; restoring the field from the trash within 60 days repairs it");
    expect(items(r, 'boards').map(label)).toEqual(['BREAKS F-06 42 APPS,ITS']);
    expect(items(r, 'workflows').map(label)).toEqual([`MAY_CHANGE F-09 ${WORKFLOW}/21 APPS,ITS`, `BREAKS F-09 ${WORKFLOW}/41 APPS,ITS`]);
    expect(items(r, 'workflows')[0]?.evidence).toContain('workflow scheme "Quillbrook incident workflow scheme"');
    expect(items(r, 'fieldSchemes').map(label)).toEqual(['COSMETIC F-10 35 ITS', 'MAY_CHANGE F-10 36 APPS']);
    expect(items(r, 'fieldSchemes')[1]).toMatchObject({
      objectKind: 'fieldScheme', objectName: 'Quillbrook Apps field scheme', link: null,
      what: 'Field scheme "Quillbrook Apps field scheme" holds "Severity" (required); used by APPS',
      consequence: '"Quillbrook Apps field scheme" keeps listing the field while it is in the trash (Jira\'s API lists no allowed operations for that entry meanwhile), and restoring the field brings its place back as it was; it is required there; whether Jira still refuses creates in APPS without it while the field is in the trash was not tested (a required-field validator on a field in the trash stopped checking it), and the entry cannot be made optional meanwhile',
      summary: 'Creates in APPS may still require Severity while it is in the trash (not tested)',
    });
    expect(items(r, 'contexts')[0]?.what).toBe('Context "Default field context for Severity" holds the options and default-value setting of "Severity" for every project, all issue types (field schemes decide where the field is available)');
    expect(items(r, 'contexts')[0]?.projectKeys).toEqual(['APPS', 'ITS']);
    expect(r.groups.map((g) => g.area)).toEqual(['data', 'jql', 'boards', 'workflows', 'automation', 'screens', 'fieldSchemes', 'contexts']);
    // one item per automation rule (the seeded rule has three references)
    expect(r.headline).toBe('Deleting "Severity" breaks 6 things across 2 projects (any values stored in 2 projects); 2 things may change.');
  });

  it('delete Target release date: the filter naming it twice is one item, quoted as Jira names the clause; three scheme rows', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'delete' });
    expect(items(r, 'jql').map(label)).toEqual(['BREAKS F-06 10056 APPS,ITS,PAPI,PDASH']);
    expect(items(r, 'jql')[0]?.consequence).toContain("Field 'Target release date' does not exist");
    // Filter 10056 and board 43 name no project, so they reach where the field is available (all four)
    expect(items(r, 'boards').map(label)).toEqual(['BREAKS F-06 43 APPS,ITS,PAPI,PDASH']);
    expect(items(r, 'fieldSchemes').map((i) => i.objectId)).toEqual([QS.defaultScheme, QS.its, QS.apps]);
    expect(r.headline).toBe('Deleting "Target release date" breaks 3 things across 4 projects (any values stored in 4 projects).');
  });

  it('rename: the worst reference in a JQL text decides; field schemes hold the field by id (F-05)', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Incident severity' });
    expect(effects(r, 'jql')).toEqual(['BREAKS F-01', 'MAY_CHANGE F-01']);
    // filter 10053 names Severity by name only in its ORDER BY; its where clause says cf[10114]
    // only in ORDER BY: Jira's sort error (P1 saw it for a trashed and a never-existing field, not for an old name)
    expect(items(r, 'jql')[1]?.consequence).toBe("The JQL still sorts by the old name, and Jira's JQL validation likely reports \"Not able to sort using field 'Severity'.\" (seen for a trashed and a never-existing field; sorting by a renamed field's old name was not tested); the where clause names the field only by cf[10114], which a rename leaves alone, so the same issues come back, but maybe in another order: for an unknown sort field, search returned the same issues sorted by the remaining sort keys only");
    expect(effects(r, 'boards')).toEqual(['BREAKS F-01']);
    expect(effects(r, 'fieldSchemes')).toEqual(['COSMETIC F-05', 'COSMETIC F-05']);
    expect(items(r, 'fieldSchemes')[0]?.consequence).toBe('The scheme holds the field by id; it shows the new name');
    const td = impactOf(fs(), QF.targetRelease, { kind: 'rename', newName: 'Release date' });
    expect(items(td, 'jql')[0]?.consequence).toContain("Field 'Target release date' does not exist");
    expect(td.headline).toBe('Renaming "Target release date" to "Release date" breaks 2 things across 4 projects.');
  });

  it('a JQL text with only id references stays NONE (F-02) as one item', () => {
    const s = fs();
    s.jqlFieldRefs = s.jqlFieldRefs.filter((r) => !(r.sourceId === QFILTER.byImpact && r.form === 'NAME' && r.fieldId === QF.severity));
    expect(effects(impactOf(s, QF.severity, { kind: 'rename', newName: 'X' }), 'jql')).toEqual(['BREAKS F-01', 'NONE F-02']);
  });
});

describe('removeFromScreen on a field-schemes site', () => {
  it('Severity off the incident screen: creating in APPS breaks (F-26, required by scheme 36), not in ITS; Start work breaks (F-30)', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    const f26 = items(r, 'screens').filter((i) => i.rule === 'F-26');
    expect(f26.map(label)).toEqual(['BREAKS F-26 10036 APPS']);
    expect(f26[0]?.what).toBe('"Severity" is required in APPS by field scheme "Quillbrook Apps field scheme", and screen "Quillbrook incident screen" is its create screen');
    expect(f26[0]?.consequence).toBe('Jira refuses to create issues in APPS without "Severity" ("Severity is required.", the wording Jira gave when a REST create left out a different required field), and "Severity" is no longer on the create screen "Quillbrook incident screen", so creating them through the UI is expected to fail (the UI create form was not tested); creates through the API or automation must set it, and integrations that read Jira\'s create metadata are not told about it; users in APPS no longer see the field on this screen when creating, editing or viewing issues');
    // one item per project: APPS is the BREAKS row only, ITS the cosmetic one
    expect(items(r, 'screens').map(label)).toEqual([`COSMETIC F-32 ${QSCREEN.incident} APPS,ITS`, 'BREAKS F-26 10036 APPS', 'COSMETIC F-10 10039 ITS']);
    expect(r.totals).toEqual({ BREAKS: 2, MAY_CHANGE: 0, COSMETIC: 2, NONE: 0 });
    expect(effects(r, 'workflows')).toEqual(['BREAKS F-30']);
    expect(r.headline).toBe('Removing "Severity" from screen "Quillbrook incident screen" breaks 2 things across 2 projects.');
  });

  it('F-26 honours the work types the scheme requires the field for', () => {
    const s = fs();
    s.fieldSchemeItems[0] = { ...s.fieldSchemeItems[0]!, isRequired: false, workTypeRequired: [{ workTypeId: WT.bug, isRequired: true }] };
    const r = impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    expect(items(r, 'screens').find((i) => i.rule === 'F-26')?.consequence).toBe('Jira refuses to create "Bug" issues in APPS without "Severity" ("Severity is required.", the wording Jira gave when a REST create left out a different required field), and "Severity" is no longer on the create screen "Quillbrook incident screen", so creating them through the UI is expected to fail (the UI create form was not tested); creates through the API or automation must set it, and integrations that read Jira\'s create metadata are not told about it; users in APPS no longer see the field on this screen when creating, editing or viewing issues');
  });

  it('an optional field breaks no creation; a screenless validator blocks where no edit screen holds the field (F-30)', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    expect(items(r, 'screens').some((i) => i.rule === 'F-26')).toBe(false);
    expect(items(r, 'workflows').map(label)).toEqual([`BREAKS F-30 ${WORKFLOW}/31 APPS,ITS`]);
  });

  it('a project whose field scheme does not hold the field gets a NONE row, not a claim', () => {
    const s = fs();
    s.issueTypeScreenSchemes[2] = { ...s.issueTypeScreenSchemes[2]!, projectIds: [QP.APPS, QP.ITS, QP.PAPI] };
    const r = impactOf(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    const papi = items(r, 'screens').find((i) => i.objectId === QP.PAPI);
    expect(papi).toMatchObject({ effect: 'NONE', rule: 'F-10', consequence: 'Nothing changes in PAPI: its field scheme "Default Field Scheme" does not hold the field, so users there never saw it' });
  });
});

describe('hide, narrowContext and fieldOptions on a field-schemes site', () => {
  it('hide and narrowContext (refused by the resolver) make no claim if the engine is asked anyway', () => {
    const hide = impactOf(fs(), QF.severity, { kind: 'hide', configId: '10000' });
    expect(hide.groups.flatMap((g) => g.items).map((i) => `${i.effect} ${i.area}`)).toEqual(['NONE fieldConfigs']);
    expect(items(hide, 'fieldConfigs')[0]?.consequence).toBe(FIELD_SCHEMES_REFUSAL);
    const narrow = impactOf(fs(), QF.severity, { kind: 'narrowContext', keepProjectIds: [QP.APPS] });
    expect(narrow.groups.flatMap((g) => g.items).map((i) => `${i.effect} ${i.area}`)).toEqual(['NONE contexts']);
    expect(narrow.headline).toBe('Narrowing the context of "Severity" to APPS breaks nothing the crawl can see.');
  });

  it('fieldOptions: the model, the schemes with a live project and how they hold the field, the work types; no field configurations', () => {
    const o = fieldOptions(fs(), QF.severity);
    expect(o.fieldModel).toBe('fieldSchemes');
    expect(o.projects.map((p) => p.key)).toEqual(['APPS', 'ITS']);
    expect(o.fieldConfigs).toEqual([]);
    expect(o.fieldSchemes).toEqual([
      { id: QS.its, name: 'Jira Service Management Field Configuration Scheme for Space ITS', isDefault: false, projectKeys: ['ITS'], holdsField: true, isRequired: false, workTypeIds: [], canRemove: true, canChangeRequired: true },
      { id: QS.apps, name: 'Quillbrook Apps field scheme', isDefault: false, projectKeys: ['APPS'], holdsField: true, isRequired: true, workTypeIds: [], canRemove: true, canChangeRequired: true },
      { id: QS.defaultScheme, name: 'Default Field Scheme', isDefault: true, projectKeys: ['PAPI', 'PDASH'], holdsField: false, isRequired: null, workTypeIds: [], canRemove: false, canChangeRequired: false },
    ]);
    expect(fieldOptions(fs(), QF.storyPoints).fieldSchemes.find((s) => s.id === QS.defaultScheme)).toMatchObject({ holdsField: true, isRequired: null, workTypeIds: [WT.epic, WT.story] });
    expect(o.workTypes.map((w) => w.name)).toEqual(['Ask a question', 'Bug', 'Emailed request', 'Epic', 'Story', 'Sub-task', 'Submit a request or incident', 'Task']);
  });

  it('fieldOptions on a field-configuration site: only configurations that reach a project, no schemes', () => {
    const s = quillbrookSnapshot();
    s.fieldConfigs.push({ id: '10499', name: 'Old unused configuration', isDefault: false });
    const o = fieldOptions(s, F.severity);
    expect(o.fieldModel).toBe('fieldConfigurations');
    expect(o.fieldConfigs.map((c) => c.id)).toEqual(['10401', '10400']);
    expect(o.fieldSchemes).toEqual([]);
    // PDASH is team-managed: the global context does not reach it, so it is not offered
    expect(o.projects.map((p) => p.key)).toEqual(['APPS', 'ITS', 'PAPI']);
  });

  it('fieldSummaries: project reach comes from the schemes (-1 only when every project has the field)', () => {
    const reach = Object.fromEntries(fieldSummaries(fs()).map((x) => [x.field.name, x.projectReach]));
    expect(reach).toMatchObject({ Severity: 2, 'Target release date': -1, 'Story Points': 2 });
  });

  it('notCovered: the skipped fieldConfigs stage is not a failure; the field-schemes lines are listed', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'delete' });
    expect(r.notCovered[0]).toBe("Field configurations: not used on this site, which runs Jira's field schemes; those were read instead");
    expect(r.notCovered.some((l) => l.includes('were not read'))).toBe(false);
    // the crawl asked every project which product fields Jira makes available outside its field scheme: no caveat
    expect(r.notCovered).not.toContain(PRODUCT_MANAGED_CAVEAT);
    expect(r.notCovered).toContain(REST_INTEGRATIONS_LINE);
    expect(r.notCovered).toContain('Board swimlanes, card colours, card layout and the detail view: not read by this version');
    expect(r.notCovered).not.toContain(CREATE_ACTIONS_LINE);
    expect(impactOf(quillbrookSnapshot(), F.severity, { kind: 'delete' }).notCovered).not.toContain(PRODUCT_MANAGED_CAVEAT);
  });
});

describe('removeFromFieldScheme', () => {
  it('the test site acceptance: Severity out of scheme 36', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(areaCounts(r)).toEqual({ data: 1, jql: 2, boards: 1, workflows: 2, automation: 1, screens: 1, fieldSchemes: 1 });
    expect(items(r, 'fieldSchemes')[0]).toMatchObject({ effect: 'COSMETIC', rule: 'F-10', objectId: QS.apps, consequence: 'The field leaves "Quillbrook Apps field scheme"; it is no longer available in APPS' });
    expect(items(r, 'data')[0]).toMatchObject({ effect: 'BREAKS', rule: 'F-11', projectKeys: ['APPS'], consequence: 'Values in APPS stay stored but no longer show or edit there (JQL still matches them) until the field is added back to "Quillbrook Apps field scheme"; adding it back brings every value back' });
    expect(items(r, 'screens')[0]).toMatchObject({ effect: 'COSMETIC', rule: 'F-10', objectKind: 'project', objectId: QP.APPS, consequence: 'Users in APPS no longer see the field on "Quillbrook incident screen", although the screen still lists it' });
    expect(items(r, 'workflows').map(label)).toEqual([`MAY_CHANGE F-09 ${WORKFLOW}/21 APPS`, `MAY_CHANGE F-09 ${WORKFLOW}/41 APPS`]);
    // E2/E3: the required-field validator stops checking a field outside the project's scheme, whatever ignoreContext says
    expect(items(r, 'workflows')[0]?.consequence).toBe('Transition "Start work" in APPS no longer requires "Severity": Jira skips a field the project\'s field scheme does not hold, whatever ignoreContext says');
    expect(items(r, 'workflows')[1]?.consequence).toBe('The field is no longer available in APPS; what the "Update field" post function on transition "Reopen" does there was not tested (with the field in the trash, Jira refused the transition)');
    // E2: scheme 35 (ITS, a live project) still holds Severity, so the JQL stays valid and keeps matching stored values
    expect(items(r, 'jql').map(label)).toEqual(['NONE F-29 10052 APPS,ITS', 'NONE F-29 10053 APPS,ITS']);
    expect(items(r, 'jql')[0]?.consequence).toBe('The JQL stays valid and still matches any values stored in APPS, although the field is hidden there');
    // the board built on filter 10052 follows its filter
    expect(items(r, 'boards').map(label)).toEqual(['NONE F-29 42 APPS,ITS']);
    // one item per rule, its three places in "what"; a trigger does not read the field, it stops firing
    expect(items(r, 'automation').map(label)).toEqual([`MAY_CHANGE F-29 ${RULE} APPS`]);
    expect(items(r, 'automation')[0]?.what).toBe('Rule "Escalate S1 incidents" (ENABLED) refers to "Severity" in its trigger "jira.issue.field.changed" by id (customfield_10114), its condition "jira.jql.condition" by name (Severity) and its action "jira.issue.comment" by name ({{issue.Severity}})');
    // the JQL condition follows the JQL rows (E2); only the smart value reads the hidden issue value
    expect(items(r, 'automation')[0]?.consequence).toBe('Its trigger "jira.issue.field.changed" watches a field that is unavailable in APPS, so the rule may no longer fire there; its action "jira.issue.comment" reads a field that is unavailable in APPS, so it may find no value there; its condition "jira.jql.condition" still matches any values stored in APPS (JQL kept matching after a scheme removal while another live scheme held the field) (an automation rule was not run)');
    expect(r.headline).toBe('Removing "Severity" from field scheme "Quillbrook Apps field scheme" breaks 1 thing (any values stored in 1 project); 3 things may change.');
    const noImport = fs();
    noImport.automation = null;
    expect(areaCounts(impactOf(noImport, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps })).automation).toBeUndefined();
  });

  it('gives one data item for a scheme used by several projects (live: Target release date out of the default scheme)', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    expect(items(r, 'data').map(label)).toEqual([`BREAKS F-11 ${QF.targetRelease} PAPI,PDASH`]);
    expect(items(r, 'data')[0]?.consequence).toBe('Values in PAPI, PDASH stay stored but no longer show or edit there (JQL still matches them) until the field is added back to "Default Field Scheme"; adding it back brings every value back');
    expect(r.headline).toMatch(/breaks 1 thing \(any values stored in 2 projects\)/);
  });

  it('E3: the last scheme with a live project holding the field says so, and every JQL item breaks with Jira\'s error as written', () => {
    const s = fs();
    s.fieldSchemes[3] = { ...s.fieldSchemes[3]!, fieldIds: s.fieldSchemes[3]!.fieldIds.filter((f) => f !== QF.severity) };
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(items(r, 'fieldSchemes')[0]?.consequence).toBe('The field leaves "Quillbrook Apps field scheme"; it is no longer available in APPS; "Quillbrook Apps field scheme" is the last field scheme with a live project that holds it, so it is then available in no company-managed project');
    expect(items(r, 'jql').map(label)).toEqual(['BREAKS F-29 10052 APPS,ITS', 'BREAKS F-29 10053 APPS']);
    expect(items(r, 'jql')[0]?.consequence).toBe("No other field scheme with a live project holds the field, so it becomes unknown to JQL by name and by cf[N]: Jira's JQL validation reports \"Field 'Severity' does not exist or you do not have permission to view it.\"; search still returned the stored values in the minutes after, so results may look unchanged at first");
    // filter 10053 names it by id in its where clause, and Jira quotes that form
    expect(items(r, 'jql')[1]?.consequence).toContain("\"Field 'cf[10114]' does not exist or you do not have permission to view it.\"");
    // taking it off some work types only is not the last removal
    const some = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug] });
    expect(items(some, 'jql')[0]).toMatchObject({ effect: 'NONE', consequence: 'The JQL stays valid and still matches any values stored in APPS, although the field is hidden on "Bug" issues there' });
  });

  it('E2d: a scheme no live project uses does not keep the field known, so the removal is still the last', () => {
    const s = fs();
    s.fieldSchemes[3] = { ...s.fieldSchemes[3]!, fieldIds: s.fieldSchemes[3]!.fieldIds.filter((f) => f !== QF.severity) };
    // CTSIT's scheme holds Severity too, but its project is gone
    s.fieldSchemes[1] = { ...s.fieldSchemes[1]!, fieldIds: [...s.fieldSchemes[1]!.fieldIds, QF.severity] };
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(effects(r, 'jql')).toEqual(['BREAKS F-29', 'BREAKS F-29']);
    expect(items(r, 'fieldSchemes')[0]?.consequence).toContain('is the last field scheme with a live project that holds it');
  });

  it('NONE when the scheme does not hold the field, when Jira does not allow removing it, or on work types it is not on', () => {
    const notHeld = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    expect(notHeld.groups.flatMap((g) => g.items).map((i) => `${i.effect} ${i.rule} ${i.consequence}`)).toEqual(['NONE F-10 Nothing changes: the field is not in "Default Field Scheme"']);
    const s = fs();
    s.fieldSchemeItems[0] = { ...s.fieldSchemeItems[0]!, canRemove: false };
    const locked = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(locked.groups.flatMap((g) => g.items).map((i) => `${i.effect} ${i.consequence}`)).toEqual(['NONE Jira does not allow removing this field from the scheme']);
    const offTypes = impactOf(fs(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.bug] });
    expect(offTypes.groups.flatMap((g) => g.items).map((i) => `${i.effect} ${i.consequence}`)).toEqual(['NONE Nothing changes: in "Default Field Scheme" the field is only on "Epic" and "Story" issues']);
    expect(impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: '999' }).groups[0]?.items[0]).toMatchObject({ effect: 'NONE', objectName: 'field scheme 999' });
  });

  it('a scheme no live project uses: the scheme row only', () => {
    const s = fs();
    s.fieldSchemes[1] = { ...s.fieldSchemes[1]!, fieldIds: [QF.severity] };
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.ctsit });
    expect(r.groups.flatMap((g) => g.items).map((i) => i.consequence)).toEqual(['The field leaves "Jira Service Management Field Configuration Scheme for Space CTSIT"; no live project uses the scheme, so nothing else changes']);
  });

  it('work types: only projects offering them, values on those issues; a board estimating with the field may change where it stays on other work types (F-13)', () => {
    const r = impactOf(fs(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.story] });
    expect(items(r, 'fieldSchemes')[0]?.consequence).toBe('The field leaves "Default Field Scheme" for "Story" issues; it is no longer available on "Story" issues in PAPI');
    expect(items(r, 'data').map((i) => `${label(i)} ${i.consequence}`)).toEqual(['BREAKS F-11 customfield_10067 PAPI Values on "Story" issues in PAPI stay stored but no longer show or edit there (JQL still matches them) until the field is added back to "Default Field Scheme"; adding it back brings every value back']);
    // scheme 1 keeps Story Points on Epic in PAPI, so the boards still estimate Epic issues
    expect(items(r, 'boards').map(label)).toEqual([`MAY_CHANGE F-13 ${QBOARD.papi} PAPI`, `MAY_CHANGE F-13 ${QBOARD.platform} PAPI`]);
    expect(items(r, 'boards')[0]?.consequence).toBe('"Story Points" leaves "Story" issues in PAPI but stays on "Epic" issues there, so the board\'s estimates of "Story" issues may stop (which work types the board shows was not read)');
    expect(r.headline).toBe('Removing "Story Points" from field scheme "Default Field Scheme" for "Story" issues breaks 1 thing (any values stored in 1 project); 2 things may change.');
    // off every work type it has there, the boards break
    const both = impactOf(fs(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.story, WT.epic] });
    expect(items(both, 'boards').map(label)).toEqual([`BREAKS F-13 ${QBOARD.papi} PAPI`, `BREAKS F-13 ${QBOARD.platform} PAPI`]);
    expect(items(both, 'boards')[0]?.consequence).toBe('"Story Points" leaves PAPI, so no project whose issues the board shows has the field afterwards: estimates can no longer be entered or seen on its issues (issue views, edit and create drop the field there), and its estimation statistic, sprint commitment and velocity figures are expected to stop; the values stay stored and JQL still matches them, but what a board\'s estimates do with such hidden values was not tested');
  });

  it('portal: a request type with the field on its form breaks (F-12) when its work type is affected; the no-portal wording', () => {
    const s = fs();
    const rt = s.requestTypes.find((x) => x.id === QRT.report)!;
    rt.portalFieldIds = [QF.severity];
    rt.requiredFieldIds = [QF.severity];
    const all = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    expect(items(all, 'portal').map(label)).toEqual(['BREAKS F-12 39 ITS']);
    expect(items(all, 'portal')[0]?.what).toBe('Request type "Report an incident" in ITS has "Severity" on its request form as a required field (no request type group, so not shown on the customer portal)');
    expect(items(all, 'portal')[0]?.consequence).toBe(`The field is no longer available in ITS, and the request type form requires it: Jira refused a REST create that set a field no longer in the project's field scheme ("Field 'customfield_10114' cannot be set. It is not on the appropriate screen, or unknown."), so requests raised through the form may be refused, or the form may lose the field (the request type form was not tested)`);
    expect(items(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.askQuestion] }), 'portal')).toEqual([]);
    expect(items(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.submitRequest] }), 'portal').map(label)).toEqual(['BREAKS F-12 39 ITS']);
    rt.issueTypeId = null;
    const unknown = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.submitRequest] });
    expect(items(unknown, 'portal')[0]).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-12', consequence: `If the request type creates "Submit a request or incident" issues: the field is no longer available on those issues in ITS, and the request type form requires it: Jira refused a REST create that set a field no longer in the project's field scheme ("Field 'customfield_10114' cannot be set. It is not on the appropriate screen, or unknown."), so requests raised through the form may be refused, or the form may lose the field (the request type form was not tested); the crawl did not record its work type` });
  });

  it('automation: a scoped Edit/Create action breaks (F-21); a global rule may change (F-29)', () => {
    const s = fs();
    s.automation!.refs.push({ ruleId: 'r2', ruleName: 'Copy severity', state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.edit', fieldId: QF.severity, form: 'ID', asWritten: 'customfield_10114', path: 'components[0].value', projectIds: [QP.APPS] });
    s.automation!.refs.push({ ruleId: 'r3', ruleName: 'Global severity sync', state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.edit', fieldId: QF.severity, form: 'ID', asWritten: 'customfield_10114', path: 'components[0].value', projectIds: [] });
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const scoped = items(r, 'automation').find((i) => i.objectId === 'r2');
    // E2: Jira's REST answer for a write to a field the project's scheme does not hold
    expect(scoped).toMatchObject({ effect: 'BREAKS', rule: 'F-21', consequence: 'Its action "jira.issue.edit" can no longer set the field in APPS: Jira refuses REST edits and creates of a field the project\'s field scheme does not hold with "Field \'customfield_10114\' cannot be set. It is not on the appropriate screen, or unknown." (an automation rule was not run)' });
    const global = items(r, 'automation').find((i) => i.objectId === 'r3');
    expect(global).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29', projectKeys: ['APPS'], consequence: 'The rule is global, so it also runs in APPS, where the field is unavailable: its action "jira.issue.edit" cannot set it there (an automation rule was not run)' });
  });
});

describe('setRequiredInFieldScheme', () => {
  it('the test site acceptance: Customer impact required in scheme 35 breaks "Report an incident" (39) and "Submit a request or incident" (36) (F-28)', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const portal = items(r, 'portal');
    // 39 has no request type group and ITS's create screen shows the field: which channels use its form was not read
    expect(portal.filter((i) => i.objectId === QRT.report || i.objectId === QRT.submit).map(label)).toEqual(['BREAKS F-28 36 ITS', 'MAY_CHANGE F-28 39 ITS']);
    // E5 tested a REST create only; the sentence names its form and says the API still works when it sets the field
    expect(portal.find((i) => i.objectId === QRT.report)?.consequence).toBe('The request form of "Report an incident" does not show the field, which becomes required: Jira refuses a create without "Customer impact" ("Customer impact is required.", the wording Jira gave when a REST create left out a different required field), so requests raised through that form cannot supply it and are expected to be refused (the form itself was not tested); the request type has no request type group, so customers never see that form; the create screen of ITS ("Quillbrook incident screen") shows the field, so a create there can still supply the field; which channels use this form (email, if one is set up) was not read');
    expect(portal.find((i) => i.objectId === QRT.submit)?.consequence).toBe('Jira refuses a create without "Customer impact" ("Customer impact is required.", the wording Jira gave when a REST create left out a different required field), and the portal form of "Submit a request or incident" does not show the field, so requests raised through that form cannot supply it and are expected to be refused (the portal and email were not tested); Jira REST creates (POST /rest/api/3/issue) that set the field still work; the JSM request API was not tested');
    // scheme-wide: every request type of ITS lacks the field on its form
    expect(portal.map((i) => i.objectId)).toEqual([QRT.ask, QRT.submit, QRT.emailed, QRT.report]);
    expect(items(r, 'fieldSchemes')[0]).toMatchObject({ effect: 'COSMETIC', rule: 'FS-01', consequence: '"Customer impact" becomes required in "Jira Service Management Field Configuration Scheme for Space ITS"' });
    expect(items(r, 'screens').map((i) => `${label(i)} ${i.consequence}`)).toEqual(['MAY_CHANGE F-26 10039 ITS Creating issues in ITS now needs a value: Jira refuses a create without it with "Customer impact is required." (the wording Jira gave when a REST create left out a different required field; the UI create form was not tested)']);
    // E5: existing issues without a value were not blocked by an API edit of other fields or a screenless transition
    expect(items(r, 'data')[0]).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26', evidence: 'project in (ITS) AND cf[10115] is EMPTY', consequence: 'Existing issues without a value are not blocked by an API edit of other fields or by a transition without a screen; the edit screen marks the field required, so an edit there may ask for a value (not tested)' });
    // Start work shows the incident screen, which holds Customer impact: Jira marks it required there
    // Resolve's required-field validator on Customer impact already requires it: a NONE FS-01 row
    expect(items(r, 'workflows').map(label)).toEqual([`MAY_CHANGE F-26 ${WORKFLOW}/21 ITS`, `NONE FS-01 ${WORKFLOW}/31 ITS`]);
    expect(r.groups.some((g) => g.area === 'jql' || g.area === 'boards')).toBe(false);
    expect(r.notCovered).toContain(CREATE_ACTIONS_LINE);
    expect(r.headline).toBe('Making "Customer impact" required in field scheme "Jira Service Management Field Configuration Scheme for Space ITS" breaks 2 things across 1 project; 4 things may change (and any issues without a value in 1 project).');
  });

  it('for one work type: only the request types of that work type (36 and 39)', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.submitRequest] });
    expect(items(r, 'portal').map(label)).toEqual(['BREAKS F-28 36 ITS', 'MAY_CHANGE F-28 39 ITS']);
    expect(items(r, 'data')[0]?.evidence).toBe('project in (ITS) AND issuetype in (10049) AND cf[10115] is EMPTY');
    expect(items(r, 'data')[0]?.what).toBe('"Submit a request or incident" issues in ITS without a value in "Customer impact"');
    expect(r.headline.startsWith('Making "Customer impact" required in field scheme "Jira Service Management Field Configuration Scheme for Space ITS" for "Submit a request or incident" issues breaks 1 thing across 1 project')).toBe(true);
  });

  it('a request type whose form already requires the field, or holds it as a hidden preset, is not listed', () => {
    const s = fs();
    s.requestTypes.find((x) => x.id === QRT.report)!.portalFieldIds = [QF.customerImpact];
    s.requestTypes.find((x) => x.id === QRT.report)!.requiredFieldIds = [QF.customerImpact];
    const r = impactOf(s, QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.submitRequest] });
    expect(items(r, 'portal').map((i) => i.objectId)).toEqual([QRT.submit]);
    const hidden = fs();
    hidden.requestTypes.find((x) => x.id === QRT.report)!.hiddenFieldIds = [QF.customerImpact];
    const h = impactOf(hidden, QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.submitRequest] });
    expect(items(h, 'portal').map((i) => i.objectId)).toEqual([QRT.submit]);
    // A form that shows it as optional is expected to start asking for it
    const optional = fs();
    optional.requestTypes.find((x) => x.id === QRT.report)!.portalFieldIds = [QF.customerImpact];
    const o = impactOf(optional, QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.submitRequest] });
    expect(items(o, 'portal').map((i) => `${i.effect} ${i.objectId}`)).toEqual([`BREAKS ${QRT.submit}`, `MAY_CHANGE ${QRT.report}`]);
  });

  it('create screens without the field: nobody can create those issues (F-26 BREAKS)', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    expect(items(r, 'screens').map(label)).toEqual(['BREAKS F-26 10037 PAPI', 'BREAKS F-26 10038 PDASH']);
    // E5: createmeta omits a required field that is on no create screen, and a create without it is refused
    expect(items(r, 'screens')[1]?.consequence).toBe('Jira refuses to create issues in PDASH without "Target release date" ("Target release date is required.", the wording Jira gave when a REST create left out a different required field), and the create screen "PDASH: Project Management Default Issue Screen" does not show it, so creating them through the UI is expected to fail (the UI create form was not tested); creates through the API or automation must set it, and integrations that read Jira\'s create metadata are not told about it');
    // PAPI has three create screens (one screen scheme per work type), none of them holding the field
    expect(items(r, 'screens')[0]?.what).toBe('The create screens of PAPI ("PAPI: Scrum Default Issue Screen", "PAPI: Scrum Bug Screen", "PAPI: Scrum Epic Screen") do not show "Target release date"');
    expect(items(r, 'screens')[0]?.consequence).toMatch(/^Jira refuses to create issues in PAPI without "Target release date" \("Target release date is required.", the wording Jira gave when a REST create left out a different required field\), and the create screens "PAPI: Scrum Default Issue Screen", /);
    const story = impactOf(fs(), QF.storyPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true, workTypeIds: [WT.story] });
    expect(items(story, 'screens').map((i) => `${label(i)} ${i.consequence.split(' (')[0]}`)).toEqual(['BREAKS F-26 10037 PAPI Jira refuses to create "Story" issues in PAPI without "Story Points"']);
  });

  it('a project with some create screens holding the field may change; one with none recorded may change', () => {
    const s = fs();
    s.screenFieldUses.push({ fieldId: QF.targetRelease, screenId: QSCREEN.papiDefault });
    s.issueTypeScreenSchemes[1] = { ...s.issueTypeScreenSchemes[1]!, projectIds: [] };
    const r = impactOf(s, QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    expect(items(r, 'screens').map(label)).toEqual(['MAY_CHANGE F-26 10037 PAPI', 'MAY_CHANGE F-26 10038 PDASH']);
    expect(items(r, 'screens')[0]?.consequence).toBe('Jira refuses to create issues in PAPI without "Target release date" ("Target release date is required.", the wording Jira gave when a REST create left out a different required field), and "PAPI: Scrum Bug Screen", "PAPI: Scrum Epic Screen" do not show it, so creating issues of the work types that use them through the UI is expected to fail (the UI create form was not tested); which work type uses which screen scheme is read by the crawl but not kept');
    expect(items(r, 'screens')[1]?.consequence).toBe('Creating issues in PDASH now needs a value; the crawl could not check whether the create screen shows the field');
  });

  it('NONE when already required, not held, or Jira does not allow it', () => {
    const one = (r: ReturnType<typeof impactOf>): string[] => r.groups.flatMap((g) => g.items).map((i) => `${i.effect} ${i.rule} ${i.consequence}`);
    expect(one(impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true }))).toEqual(['NONE FS-01 Already required in "Quillbrook Apps field scheme"; nothing changes']);
    expect(one(impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true }))).toEqual(['NONE FS-01 Nothing changes: the field is not in "Default Field Scheme"; add it to the scheme first']);
    expect(one(impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: false }))).toEqual(['NONE FS-02 Already optional in "Jira Service Management Field Configuration Scheme for Space ITS"; nothing changes']);
    const s = fs();
    s.fieldSchemeItems.push({ schemeId: QS.its, fieldId: QF.customerImpact, isRequired: false, workTypeIds: [], workTypeRequired: [], canRemove: false, canChangeRequired: false });
    expect(one(impactOf(s, QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }))).toEqual(['NONE FS-01 Jira does not allow changing whether this field is required']);
  });

  it('the test site acceptance: Severity optional in scheme 36: the scheme row is cosmetic, the Start work validator NONE (it still requires Severity)', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    expect(items(r, 'fieldSchemes')[0]).toMatchObject({ effect: 'COSMETIC', rule: 'FS-02', consequence: '"Severity" becomes optional in "Quillbrook Apps field scheme"' });
    expect(items(r, 'workflows').map(label)).toEqual([`NONE FS-02 ${WORKFLOW}/21 APPS`, `NONE FS-02 ${WORKFLOW}/41 APPS`]);
    expect(items(r, 'workflows')[0]?.consequence).toBe('Transition "Start work" in APPS still requires "Severity" through its validator; its screen "Quillbrook incident screen" stops marking the field required (seen in the transitions metadata)');
    expect(r.headline).toBe('Making "Severity" optional in field scheme "Quillbrook Apps field scheme" breaks nothing the crawl can see.');
    expect(r.notCovered).not.toContain(CREATE_ACTIONS_LINE);
  });

  it('Create issue actions, when an import records them: scoped ones that do not set the field break (F-27), global ones may change', () => {
    const s = fs();
    Object.assign(s.automation!, {
      createActions: [
        { ruleId: 'c1', ruleName: 'Open follow-up', projectIds: [QP.ITS], issueTypeIds: [], setFieldIds: [] },
        { ruleId: 'c2', ruleName: 'Sets it', projectIds: [QP.ITS], issueTypeIds: [], setFieldIds: [QF.customerImpact] },
        { ruleId: 'c3', ruleName: 'Anywhere', projectIds: [], issueTypeIds: [], setFieldIds: [] },
        { ruleId: 'c4', ruleName: 'Other type', projectIds: [QP.ITS], issueTypeIds: [WT.askQuestion], setFieldIds: [] },
      ],
    });
    const r = impactOf(s, QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.submitRequest] });
    expect(items(r, 'automation').map(label)).toEqual(['BREAKS F-27 c1 ITS', 'MAY_CHANGE F-27 c3 ITS']);
    expect(items(r, 'automation')[0]?.consequence).toBe("The rule's Create issue action fails: it does not set the now-required field");
    expect(r.notCovered).not.toContain(CREATE_ACTIONS_LINE);
  });
});
