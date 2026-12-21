import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { BOARD, CONFIG, F, FILTER, REQUEST_TYPE, SCREEN, quillbrookSnapshot } from '../fixtures/snapshot';
import { areaCounts, effects, items, totals } from './helpers';

describe('impactOf: delete', () => {
  const report = impactOf(quillbrookSnapshot(), F.severity, { kind: 'delete' });

  it('groups in the fixed area order with the expected counts', () => {
    expect(report.groups.map((g) => g.area)).toEqual(['data', 'jql', 'boards', 'workflows', 'portal', 'automation', 'screens', 'fieldConfigs', 'contexts']);
    // one item per automation rule: "Escalate Sev-1 incidents" has three references, "Mirror severity" one
    expect(areaCounts(report)).toEqual({ data: 1, jql: 4, boards: 2, workflows: 3, portal: 1, automation: 2, screens: 3, fieldConfigs: 1, contexts: 2 });
    // the cf[N] board, the two required-field validators and the field configuration that requires the field may
    // change, not break (jira-behaviour-evidence E4)
    expect(totals(report)).toEqual({ BREAKS: 10, MAY_CHANGE: 4, COSMETIC: 5, NONE: 0 });
  });

  it('stored values: one BREAKS F-11 item reaching every project (global context)', () => {
    const [data] = items(report, 'data');
    expect(data).toMatchObject({ effect: 'BREAKS', rule: 'F-11', objectKind: 'issues', objectId: F.severity, projectKeys: ['APPS', 'ITS', 'PAPI', 'PDASH'] });
    expect(data?.consequence).toBe('Values stop showing and editing at once (a "~" clause by cf[N] still returned the stored values in the 30 s after the trash; on fields in the trash for a month, every cf[N] clause tried matched no issue, "is EMPTY" included); the field and its values sit in the custom-field trash for 60 days and can be restored with all data, then are deleted for good');
    // the stored-values row opens the issues that hold a value (the field admin page showed none of them)
    expect(data?.link).toBe('/issues/?jql=' + encodeURIComponent('cf[10050] is not EMPTY'));
  });

  it('JQL: every filter and quick filter naming the field breaks (F-06), with the JQL as evidence', () => {
    expect(effects(report, 'jql')).toEqual(['BREAKS F-06', 'BREAKS F-06', 'BREAKS F-06', 'BREAKS F-06']);
    const [openSev1, triage, highSev, quick] = items(report, 'jql');
    expect(openSev1).toMatchObject({ objectKind: 'filter', objectId: FILTER.openSev1, objectName: 'Open Sev-1 incidents', projectKeys: ['ITS'], link: '/issues/?filter=10600' });
    expect(openSev1?.what).toBe('Filter "Open Sev-1 incidents" names "Severity" by name in its where clause as Severity');
    expect(openSev1?.evidence).toBe('project = ITS AND Severity = "Sev-1" AND resolution = EMPTY');
    expect(openSev1?.consequence).toBe("The filter's JQL names a field in the trash: Jira's JQL validation reports \"Field 'Severity' does not exist or you do not have permission to view it.\"; search by that name returns no issues, so the filter and every board, dashboard gadget and subscription on it get none; restoring the field from the trash within 60 days repairs it");
    // a filter reaches the projects of the boards built on it (location and board projects) and those it is shared with
    expect(triage).toMatchObject({ objectId: FILTER.triageBoard, projectKeys: ['APPS', 'ITS'] });
    expect(triage?.what).toContain('by id in its where clause as cf[10050]');
    expect(highSev).toMatchObject({ objectId: FILTER.highSeverityBugs, projectKeys: ['APPS'] });
    expect(quick).toMatchObject({ objectKind: 'quickFilter', objectId: `${BOARD.incidentTriage}/10800`, projectKeys: ['APPS', 'ITS'], evidence: 'Severity = "Sev-1"', link: '/secure/RapidBoard.jspa?rapidView=10700' });
    expect(quick?.what).toBe('Quick filter "Sev-1 only" on board "Incident triage" names "Severity" by name as Severity');
  });

  it('boards: both boards sit on filters that name the field (F-06): by name the board empties, by cf[N] it may look unchanged (E4)', () => {
    expect(effects(report, 'boards')).toEqual(['MAY_CHANGE F-06', 'BREAKS F-06']);
    const [triage, bugs] = items(report, 'boards');
    expect(triage).toMatchObject({ objectKind: 'board', objectId: BOARD.incidentTriage, projectKeys: ['APPS', 'ITS'], consequence: "The board's filter names a field in the trash: Jira's JQL validation reports \"Field 'cf[10050]' does not exist or you do not have permission to view it.\"; whether its \"is not EMPTY\" clause by cf[N] still matches the stored values while the field is in the trash was not tested (a \"~\" clause by cf[N] still returned the stored values in the 30 s after the trash; on fields in the trash for a month, every cf[N] clause tried matched no issue, \"is EMPTY\" included), so the issues the board shows through that clause may stay or drop out; restoring the field from the trash within 60 days repairs it" });
    expect(bugs?.consequence).toBe("The board's filter names a field in the trash: Jira's JQL validation reports \"Field 'Severity' does not exist or you do not have permission to view it.\"; search by that name returns no issues, so the board shows none; restoring the field from the trash within 60 days repairs it");
    expect(triage?.what).toBe('Board "Incident triage" is built on filter "Severity triage board", which names "Severity"');
    expect(bugs).toMatchObject({ objectId: BOARD.appsBugs, projectKeys: ['APPS'] });
  });

  it('workflows (E4): required-field validators stop checking (MAY_CHANGE), the post function fails (BREAKS), naming the workflow and its projects', () => {
    expect(effects(report, 'workflows')).toEqual(['MAY_CHANGE F-09', 'MAY_CHANGE F-09', 'BREAKS F-09']);
    const [resolve, escalate, triage] = items(report, 'workflows');
    expect(resolve).toMatchObject({ objectKind: 'transition', objectId: 'its-incident/31', objectName: 'Resolve (ITS incident workflow)', projectKeys: ['ITS'] });
    expect(resolve?.what).toBe('Validator "Field required" on transition "Resolve" (to "Resolved") in workflow "ITS incident workflow" names "Severity"');
    expect(resolve?.consequence).toBe('Transition "Resolve" no longer requires "Severity" while the field is in the trash: Jira lets it complete without a value; workflow "ITS incident workflow" is used in ITS');
    expect(resolve?.evidence).toBe('FieldRequiredValidator at configuration.fieldIds[0]; the transition shows a screen; workflow scheme "ITS workflow scheme"; tested for a built-in required-field validator: it keeps naming the field while the field is in the trash, and restoring the field brings the old behaviour back');
    // ViewWorkflow.jspa is a dead link on the test site; the transition page redirects to the new editor with the transition selected
    expect(resolve?.link).toBe('/secure/admin/workflows/ViewWorkflowTransition.jspa?workflowMode=live&workflowName=ITS%20incident%20workflow&workflowTransition=31');
    expect(escalate?.evidence).toBe('FieldRequiredValidator at configuration.fieldIds[0]; the transition shows no screen; workflow scheme "ITS workflow scheme"; tested for a built-in required-field validator: it keeps naming the field while the field is in the trash, and restoring the field brings the old behaviour back');
    expect(triage?.consequence).toBe('Transition "Triage" fails while the field is in the trash: Jira answers with a 422, "We can\'t perform this action because a rule in this work item\'s workflow references the Severity field, which is in the trash. Ask your Jira admin to restore the field or remove the rule from the workflow." (the wording Jira gave when a post function named a different field in the trash); workflow "APPS bug workflow" is used in APPS');
  });

  it('portal: the request type with the field required breaks (F-12)', () => {
    const [rt] = items(report, 'portal');
    expect(rt).toMatchObject({
      effect: 'BREAKS', rule: 'F-12', objectKind: 'requestType', objectId: REQUEST_TYPE.reportIncident, projectKeys: ['ITS'],
      what: 'Request type "Report an incident" in ITS has "Severity" on its portal form as a required field',
      consequence: 'The form drops the field; new requests no longer capture it',
      link: '/jira/servicedesk/projects/ITS/settings/request-types/request-type/10900',
    });
  });

  it('automation: one item per rule; a trigger on the field makes it F-07, else F-08; project rules link into the project (by its type), global rules into settings', () => {
    expect(effects(report, 'automation')).toEqual(['BREAKS F-07', 'BREAKS F-08']);
    const [escalate, mirror] = items(report, 'automation');
    expect(escalate).toMatchObject({ objectKind: 'automationRule', objectId: '101', objectName: 'Escalate Sev-1 incidents', projectKeys: ['ITS'], link: '/jira/servicedesk/projects/ITS/settings/automate#/rule/101' });
    expect(escalate?.what).toBe('Rule "Escalate Sev-1 incidents" (ENABLED) refers to "Severity" in its trigger "jira.issue.field.changed" by id (customfield_10050), its condition "jira.jql.condition" by name (Severity) and its action "jira.issue.comment" by name ({{issue.Severity}})');
    expect(escalate?.consequence).toBe('Its trigger "jira.issue.field.changed" watches a field that no longer exists, so the rule stops running; its condition "jira.jql.condition" at components[0].rawValue and its action "jira.issue.comment" at components[2].value.comment refer to a field that no longer exists, so the action fails or the rule behaves differently (an automation rule was not run)');
    expect(escalate?.evidence).toBe('trigger.value.fields[0]: customfield_10050; components[0].rawValue: Severity; components[2].value.comment: {{issue.Severity}}; Atlassian: a trashed field is removed from any automations, advanced workflow functions, or third-party apps that use it');
    expect(mirror).toMatchObject({ objectId: '103', projectKeys: [], link: '/jira/settings/automation#/rule/103' });
    // a rule with one reference keeps the one-reference wording
    expect(mirror?.what).toBe('Rule "Mirror severity to customer impact" (ENABLED) refers to "Severity" by id in its action "jira.issue.edit": customfield_10050');
  });

  it('screens and contexts are cosmetic (F-10), a field configuration that requires the field may change, screens carry the scheme chain', () => {
    expect(effects(report, 'screens')).toEqual(['COSMETIC F-10', 'COSMETIC F-10', 'COSMETIC F-10']);
    const [create, viewEdit, appsBug] = items(report, 'screens');
    expect(create).toMatchObject({ objectKind: 'screen', objectId: SCREEN.itsCreate, objectName: 'ITS incident create', projectKeys: ['ITS'], consequence: 'The field leaves the screen while it is in the trash; restoring it puts it back', link: '/secure/admin/ConfigureFieldScreen.jspa?id=10100' });
    expect(create?.evidence).toBe('Screen "ITS incident create" -> scheme "ITS incidents" (create) -> issue type screen scheme "ITS" -> project ITS');
    expect(viewEdit?.evidence).toBe('Screen "ITS incident view and edit" -> scheme "ITS incidents" (default) -> issue type screen scheme "ITS" -> project ITS');
    expect(appsBug?.projectKeys).toEqual(['APPS']);
    expect(effects(report, 'fieldConfigs')).toEqual(['MAY_CHANGE F-10']);
    expect(items(report, 'fieldConfigs')[0]).toMatchObject({ objectId: CONFIG.itsIncident, projectKeys: ['ITS'], what: 'Field configuration "ITS incident fields" makes "Severity" required', consequence: 'It requires the field; whether Jira still refuses creates in ITS without it while the field is in the trash was not tested (a required-field validator on a field in the trash stopped checking it); restoring the field should bring the setting back (not tested)' });
    expect(effects(report, 'contexts')).toEqual(['COSMETIC F-10', 'COSMETIC F-10']);
    expect(items(report, 'contexts')[0]?.what).toBe('Context "Default Configuration Scheme for Severity" applies "Severity" to every project except ITS, which has its own context, all issue types');
    // Jira puts a project in one context per field: ITS has its own, so the global context reaches the other three
    expect(items(report, 'contexts')[0]?.projectKeys).toEqual(['APPS', 'PAPI', 'PDASH']);
    expect(items(report, 'contexts')[1]?.what).toBe('Context "Severity for ITS incidents" applies "Severity" to ITS, 1 issue type');
  });

  it('headline counts every breaking item; projects are those the broken objects reach, the stored values add their own count', () => {
    expect(report.headline).toBe('Deleting "Severity" breaks 10 things across 2 projects (any values stored in 4 projects); 4 things may change.');
    expect(report).toMatchObject({ fieldId: F.severity, fieldName: 'Severity', change: { kind: 'delete' }, asOf: '2026-12-18T09:00:00.000Z' });
  });

  it('a field used only as a board estimation statistic breaks that board (F-13)', () => {
    const r = impactOf(quillbrookSnapshot(), F.storyPoints, { kind: 'delete' });
    expect(areaCounts(r)).toEqual({ data: 1, boards: 1, screens: 2, contexts: 1 });
    expect(items(r, 'boards')[0]).toMatchObject({ effect: 'BREAKS', rule: 'F-13', objectId: BOARD.incidentTriage, evidence: 'estimationFieldId=customfield_10016' });
    expect(items(r, 'boards')[0]?.consequence).toContain('The estimation statistic becomes unavailable');
    // board "Incident triage" sits in ITS and shows APPS issues too
    expect(r.headline).toBe('Deleting "Story points estimate" breaks 2 things across 2 projects (any values stored in 4 projects).');
  });

  it('rank fields break every board that ranks by them (F-13), the filters that sort by them (F-06) and so the boards on those filters', () => {
    const r = impactOf(quillbrookSnapshot(), F.rank, { kind: 'delete' });
    // one item per board: its rank use (BREAKS F-13) and its filter sorting by Rank (MAY_CHANGE F-06) are one row
    expect(effects(r, 'boards')).toEqual(['BREAKS F-13', 'BREAKS F-13']);
    expect(items(r, 'boards')[0]?.what).toBe('Board "Incident triage" ranks issues with "Rank"; it is built on filter "Severity triage board", which names "Rank"');
    expect(items(r, 'boards')[0]?.consequence).toContain("the board's filter sorts by a field in the trash");
    expect(effects(r, 'jql')).toEqual(['BREAKS F-06', 'BREAKS F-06', 'BREAKS F-06']);
    expect(items(r, 'jql')[0]?.what).toContain('in its ORDER BY as Rank');
    // ORDER BY only: Jira's sort error, not the unknown-field error (read-only probe P1)
    expect(items(r, 'jql')[0]?.consequence).toContain(`Jira's JQL validation reports "Not able to sort using field 'Rank'."`);
  });

  it('a field nothing depends on breaks nothing the crawl can see', () => {
    const s = quillbrookSnapshot();
    s.fields.push({ ...s.fields[0]!, id: 'customfield_10099', name: 'Vendor reference', clauseNames: ['cf[10099]', 'Vendor reference'] });
    const r = impactOf(s, 'customfield_10099', { kind: 'delete' });
    expect(r.headline).toBe('Deleting "Vendor reference" breaks 1 thing (any stored values).');
    expect(areaCounts(r)).toEqual({ data: 1 });
    expect(items(r, 'data')[0]?.projectKeys).toEqual([]);
  });
});

describe('impactOf: rename', () => {
  const report = impactOf(quillbrookSnapshot(), F.severity, { kind: 'rename', newName: 'Incident severity' });

  it('JQL by name breaks (F-01), by cf[N] is unaffected (F-02)', () => {
    expect(effects(report, 'jql')).toEqual(['BREAKS F-01', 'NONE F-02', 'BREAKS F-01', 'BREAKS F-01']);
    expect(items(report, 'jql')[0]?.consequence).toBe("The JQL still says the old name, and Jira's JQL validation reports \"Field 'Severity' does not exist or you do not have permission to view it.\"; results may look unchanged for a while (Jira kept matching some old names for over 15 minutes, others for under a minute), then it may return no issues");
    expect(items(report, 'jql')[1]?.consequence).toBe('cf[N] is an id, unaffected by the rename');
    expect(items(report, 'jql')[3]?.consequence).toContain('then it may match no issues');
  });

  it('boards follow their filter: by id unaffected, by name broken', () => {
    expect(effects(report, 'boards')).toEqual(['NONE F-02', 'BREAKS F-01']);
    // E1 saw board 45 keep its issues and never saw a board empty after a rename
    expect(items(report, 'boards')[1]).toMatchObject({ objectId: BOARD.appsBugs, consequence: "The board's filter still says the old name, and Jira's JQL validation reports \"Field 'Severity' does not exist or you do not have permission to view it.\"; the board may keep showing its issues for a while (Jira kept matching some old names for over 15 minutes, others for under a minute), then it may show none" });
  });

  it('automation: one item per rule; a reference by name (F-04, F-03) decides it over one by id (F-02)', () => {
    expect(effects(report, 'automation')).toEqual(['BREAKS F-04', 'NONE F-02']);
    const [escalate, mirror] = items(report, 'automation');
    // A JQL condition follows the saved-JQL rename evidence (E1), not "fails at once"
    expect(escalate?.consequence).toBe('Its condition "jira.jql.condition" still says the old name, and Jira\'s JQL validation reports "Field \'Severity\' does not exist or you do not have permission to view it."; its search may keep matching for a while (Jira kept matching some old names for over 15 minutes, others for under a minute), then it may match no issues, so the rule may stop acting on them; the smart value {{issue.Severity}} in its action "jira.issue.comment" still says the old name and resolves to nothing, so the rule behaves differently; its trigger "jira.issue.field.changed" refers to the field by id, unaffected by the rename (an automation rule was not run)');
    expect(mirror?.consequence).toBe('Its action "jira.issue.edit" refers to the field by id, unaffected by the rename');
  });

  it('workflows, portal, screens, configurations and contexts only show the new name (F-05)', () => {
    expect(effects(report, 'workflows')).toEqual(['COSMETIC F-05', 'COSMETIC F-05', 'COSMETIC F-05']);
    expect(effects(report, 'portal')).toEqual(['COSMETIC F-05']);
    expect(items(report, 'portal')[0]?.consequence).toBe('The form shows the new name unless the request type sets its own display name for the field');
    expect(effects(report, 'screens')).toEqual(['COSMETIC F-05', 'COSMETIC F-05', 'COSMETIC F-05']);
    expect(effects(report, 'fieldConfigs')).toEqual(['COSMETIC F-05']);
    expect(effects(report, 'contexts')).toEqual(['COSMETIC F-05', 'COSMETIC F-05']);
    expect(areaCounts(report)).toEqual({ jql: 4, boards: 2, workflows: 3, portal: 1, automation: 2, screens: 3, fieldConfigs: 1, contexts: 2 });
    expect(totals(report)).toEqual({ BREAKS: 5, MAY_CHANGE: 0, COSMETIC: 10, NONE: 3 });
    expect(report.headline).toBe('Renaming "Severity" to "Incident severity" breaks 5 things across 2 projects.');
  });

  it('a new name that another field already has adds a MAY_CHANGE ambiguity item (F-16)', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'rename', newName: 'customer IMPACT' });
    const clash = items(r, 'jql').find((i) => i.rule === 'F-16');
    // Matched by JQL clause name, and said as not tested
    expect(clash).toMatchObject({ effect: 'MAY_CHANGE', objectKind: 'issues', objectId: F.customerImpact, projectKeys: ['APPS', 'ITS'], what: 'A custom field that answers to "customer IMPACT" in JQL already exists: "Customer impact" (customfield_10051)' });
    expect(clash?.consequence).toContain('may then mean either field, or Jira may ask for cf[N] instead (not tested');
    expect(r.totals.MAY_CHANGE).toBe(1);
    expect(impactOf(quillbrookSnapshot(), F.severity, { kind: 'rename', newName: 'Severity' }).totals.MAY_CHANGE).toBe(0);
  });
});

describe('impactOf: notCovered and errors', () => {
  it('lists failed and skipped stages with their reasons, the automation import, and what this version never reads', () => {
    const s = quillbrookSnapshot();
    s.stages.boards = { ...s.stages.boards, status: 'skipped', warnings: ['boards: 403, Jira Software not licensed'] };
    s.stages.requestTypes = { ...s.stages.requestTypes, status: 'failed', warnings: [], error: 'HTTP 500 from /rest/servicedeskapi/servicedesk' };
    expect(impactOf(s, F.severity, { kind: 'delete' }).notCovered).toEqual([
      // the stage skipped because the site runs the other field model is not a gap
      'Field schemes: not used on this site, which runs field configurations; those were read instead',
      'Boards were not read: boards: 403, Jira Software not licensed',
      'Request types were not read: HTTP 500 from /rest/servicedeskapi/servicedesk',
      'Automation rules: from the export imported 2026-12-18T09:30:00.000Z, 3 rules',
      'JSM queues and SLAs, Forms (ProForma), issue layouts and notification schemes: not read by this version',
      'Which work type uses which screen scheme inside an issue type screen scheme: read, but not kept; screens are followed to projects, not to work types',
      'Board swimlanes, card colours, card layout and the detail view: not read by this version',
      'Dashboards and gadgets, Confluence macros, other apps and integrations: not read by this version',
      'Workflow rules from other apps: a field they name only by its display name, or inside a script, is not found',
    ]);
  });

  it('without an automation import, says so and how to add one', () => {
    const s = quillbrookSnapshot();
    s.automation = null;
    const r = impactOf(s, F.severity, { kind: 'delete' });
    expect(r.notCovered).toEqual([
      'Field schemes: not used on this site, which runs field configurations; those were read instead',
      'Automation rules: not read (Forge cannot read them); import an export on the Automation page',
      'JSM queues and SLAs, Forms (ProForma), issue layouts and notification schemes: not read by this version',
      'Which work type uses which screen scheme inside an issue type screen scheme: read, but not kept; screens are followed to projects, not to work types',
      'Board swimlanes, card colours, card layout and the detail view: not read by this version',
      'Dashboards and gadgets, Confluence macros, other apps and integrations: not read by this version',
      'Workflow rules from other apps: a field they name only by its display name, or inside a script, is not found',
    ]);
    expect(r.groups.some((g) => g.area === 'automation')).toBe(false);
  });

  it('throws FIELD_NOT_FOUND for an unknown field', () => {
    expect(() => impactOf(quillbrookSnapshot(), 'customfield_99999', { kind: 'delete' })).toThrow('FIELD_NOT_FOUND');
  });
});
