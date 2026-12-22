// Regression tests for the impact engine.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addWarning } from '../../src/crawl/shared';
import { shortenWorkTypes, swapFieldName, unsureSummary } from '../../src/impact/change-scheme';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import { totalsOf } from '../../src/impact/text';
import { REMOVE_FS_VALIDATOR_VERDICT } from '../../src/impact/verdicts';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QFILTER, QBOARD, QP, QRT, QS, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const ROOT = new URL('../../', import.meta.url);
const LIVE_SNAPSHOT = new URL('scripts/out/live/snapshot.json', ROOT);
const live = (): Snapshot => JSON.parse(readFileSync(LIVE_SNAPSHOT, 'utf8')) as Snapshot;
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8').replace(/\s+/g, ' ');
const transition = (r: ImpactReport, id: string): ImpactItem | undefined => items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/${id}`);
const JSM_TWO = [WT.submitRequest, WT.askQuestion];
// work-type names are said sorted by name (work-type-name-order.test.ts)
const TWO_WORDS = '"Ask a question" and "Submit a request or incident"';
const ITS_SCHEME = 'Jira Service Management Field Configuration Scheme for Space ITS';

/** The snapshot with a project also listed on another field scheme, and the fieldSchemes warning the crawl gives for it. */
function alsoOn(s: Snapshot, projectId: string, key: string, schemeId: string): Snapshot {
  s.fieldSchemes = (s.fieldSchemes ?? []).map((sc) => (sc.id === schemeId ? { ...sc, projectIds: [...sc.projectIds, projectId] } : sc));
  const on = (s.fieldSchemes ?? []).filter((sc) => sc.projectIds.includes(projectId)).map((sc) => sc.id);
  const warnings = [...s.stages.fieldSchemes.warnings];
  addWarning(warnings, `fieldSchemes: project ${key} is listed on schemes ${on.join(', ')}; the app cannot tell which one Jira uses`);
  s.stages.fieldSchemes.warnings = warnings;
  return s;
}

describe('work-type names that hold "or" are quoted and joined with "and" in the headline and the JQL rows', () => {
  it('Severity out of 35 for Submit a request or incident and Ask a question: headline, filters and board name two work types', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: JSM_TWO });
    expect(r.headline.startsWith(`Removing "Severity" from field scheme "${ITS_SCHEME}" for ${TWO_WORDS} issues breaks`)).toBe(true);
    expect(r.headline).not.toMatch(/incident or Ask/);
    const filter = items(r, 'jql').find((i) => i.objectId === QFILTER.openS1)!;
    expect(filter.effect).toBe('NONE');
    expect(filter.consequence).toBe(`The JQL stays valid and still matches any values stored in ITS, although the field is hidden on ${TWO_WORDS} issues there`);
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.incident)!;
    expect(board.consequence).toContain(`although the field is hidden on ${TWO_WORDS} issues there`);
    for (const i of all(r)) {
      expect(i.consequence).not.toMatch(/Submit a request or incident or Ask a question/);
      expect(i.summary).not.toMatch(/Submit a request or incident or Ask a question/);
      expect(summaryFits(i.summary)).toBe(true);
    }
  });

  it('one work type alone is quoted too: "for "Submit a request or incident" issues" never reads as two', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.submitRequest] });
    expect(r.headline).toContain('for "Submit a request or incident" issues breaks');
    expect(items(r, 'fieldSchemes')[0]?.consequence).toContain('it is no longer available on "Submit a request or incident" issues in ITS');
  });

  it.runIf(existsSync(LIVE_SNAPSHOT))('live snapshot: the JQL rerun case (scheme 35, 10049 and 10050)', () => {
    const r = impactOf(live(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: '35', workTypeIds: ['10049', '10050'] });
    expect(r.headline).toContain(`for ${TWO_WORDS} issues breaks 1 thing`);
    expect(items(r, 'jql').find((i) => i.objectId === '10052')?.consequence).toBe(`The JQL stays valid and still matches any values stored in ITS, although the field is hidden on ${TWO_WORDS} issues there`);
  });
});

describe('workflow rows and headlines with two JSM work types are not ambiguous', () => {
  it('removeFromFieldScheme 35 for both: Start work and Reopen name the two quoted work types', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: JSM_TWO });
    expect(transition(r, '21')?.consequence).toContain(`is expected to stop requiring "Severity" on ${TWO_WORDS} issues:`);
    expect(transition(r, '41')?.consequence).toContain(`The field is no longer available on ${TWO_WORDS} issues in ITS;`);
  });

  it('setRequired 35 for both: the FS-01 scheme row, the screens row and the headline name the two quoted work types', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: JSM_TWO });
    expect(r.headline).toContain(`for ${TWO_WORDS} issues breaks`);
    expect(items(r, 'fieldSchemes')[0]?.consequence).toBe(`"Severity" becomes required in "${ITS_SCHEME}" for ${TWO_WORDS} issues`);
    const screens = items(r, 'screens').find((i) => i.rule === 'F-26')!;
    expect(screens.consequence).toContain(`${TWO_WORDS} issues in ITS`);
    for (const i of all(r)) expect(`${i.consequence} ${i.summary}`).not.toMatch(/incident or Ask a question/);
  });

  it('shortenWorkTypes reads a quoted list with a name that holds "or" as one phrase', () => {
    const names = ['Submit a request or incident', 'Ask a question', 'Bug'];
    expect(shortenWorkTypes(`Reopen may fail on ${TWO_WORDS} issues in ITS once the field leaves (not tested)`, names))
      .toBe('Reopen may fail on some work types in ITS once the field leaves (not tested)');
    expect(shortenWorkTypes(`Reopen may fail on ${TWO_WORDS} issues in ITS`)).toBe('Reopen may fail on some work types in ITS');
    // a bare id (an unknown work type) is a name too
    expect(shortenWorkTypes('Values on "Bug" and "10099" issues in APPS', names)).toBe('Values on some work types in APPS');
  });
});

describe('the validator summary keeps the project when it drops the work types', () => {
  it('Severity out of 35 for Submit a request or incident: "Start work may stop requiring Severity on some work types in ITS (not tested)"', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.submitRequest] });
    expect(transition(r, '21')?.summary).toBe('Start work may stop requiring Severity on some work types in ITS (not tested)');
    expect(transition(r, '41')?.summary).toBe('Reopen may fail on some work types in ITS once the field leaves (not tested)');
  });

  it('the verdict lists the located form before the one without the project', () => {
    const long = ' on "Submit a request or incident" issues';
    expect(REMOVE_FS_VALIDATOR_VERDICT.summary('ITS', 'Start work', 'Severity', long, false)).toBe('Start work may stop requiring Severity on some work types in ITS (not tested)');
    expect(REMOVE_FS_VALIDATOR_VERDICT.summary('ITS', 'Start work', 'Severity', ' on "Bug" issues', false)).toBe('Start work may stop requiring Severity on "Bug" issues in ITS (not tested)');
  });
});

describe('a work-type list is quoted names joined with "and"; "or" only where one of them is meant', () => {
  it('make Story Points required in 36 for Bug and Story: "for "Bug" and "Story" issues" in the headline and the scheme row', () => {
    const r = impactOf(fs(), QF.storyPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true, workTypeIds: [WT.bug, WT.story] });
    expect(r.headline).toMatch(/^Making "Story Points" required in field scheme "Quillbrook Apps field scheme" for "Bug" and "Story" issues /);
    const scheme = items(r, 'fieldSchemes')[0]!;
    expect(scheme.summary).toBe('Story Points becomes required in this scheme for "Story" issues');
    expect(scheme.consequence).toBe('"Story Points" becomes required in "Quillbrook Apps field scheme" for "Story" issues');
  });

  it('remove Severity from 36 for every APPS work type: the headline lists them with commas and a final "and"', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.epic, WT.task, WT.subtask, WT.story, WT.bug] });
    expect(r.headline).toContain('for "Bug", "Epic", "Story", "Sub-task" and "Task" issues breaks');
  });

  it('a request type whose work type was not recorded keeps "or": it creates one of them', () => {
    const s = fs();
    const rt = s.requestTypes.find((x) => x.id === QRT.report)!;
    rt.portalFieldIds = [QF.severity];
    rt.issueTypeId = null;
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: JSM_TWO });
    expect(items(r, 'portal')[0]?.consequence).toMatch(/^If the request type creates "Ask a question" or "Submit a request or incident" issues: the field is no longer available on those issues in ITS, .*; the crawl did not record its work type$/);
  });

  it('the scheme row\'s setting and the "only on" stop quote the names', () => {
    const s = fs();
    const item = s.fieldSchemeItems.find((i) => i.schemeId === QS.apps && i.fieldId === QF.severity)!;
    item.workTypeIds = [WT.bug, WT.story];
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.epic] });
    expect(all(r).map((i) => i.consequence)).toEqual(['Nothing changes: in "Quillbrook Apps field scheme" the field is only on "Bug" and "Story" issues']);
    expect(all(r)[0]?.what).toContain('(required on "Bug" and "Story" only)');
  });

  it.runIf(existsSync(LIVE_SNAPSHOT))('live snapshot: Effort points required in 36 for Bug and Story', () => {
    const r = impactOf(live(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: '36', required: true, workTypeIds: ['10015', '10014'] });
    expect(r.headline).toContain('for "Bug" and "Story" issues breaks');
    expect(items(r, 'fieldSchemes')[0]?.summary).toBe('Effort points becomes required in this scheme for "Bug" and "Story" issues');
  });

  it('README and docs/field-schemes.md describe the quoted "and" list', () => {
    expect(read('README.md')).toContain('Work-type names are quoted and joined with "and"');
    expect(read('docs/field-schemes.md')).toContain('work-type names are quoted and joined with "and"');
  });
});

describe('the unsure-scheme summary swaps only the field\'s own mention, never the transition\'s name', () => {
  it('Resolve renamed "Confirm Customer impact and severity", ITS also on 36: the summary keeps the transition name', () => {
    const s = alsoOn(fs(), QP.ITS, 'ITS', QS.apps);
    for (const ref of s.workflowRuleRefs) if (ref.transitionId === '31') ref.transitionName = 'Confirm Customer impact and severity';
    const row = transition(impactOf(s, QF.customerImpact, { kind: 'removeFromFieldScheme', schemeId: QS.its }), '31')!;
    expect(`${row.effect} ${row.rule}`).toBe('MAY_CHANGE F-09');
    expect(row.summary).toBe('Confirm Customer impact and severity stops requiring the field, if ITS uses this scheme');
    expect(row.summary).not.toContain('Confirm the field');
    expect(summaryFits(row.summary)).toBe(true);
  });

  it('swapFieldName: the mention outside the kept names, else none', () => {
    expect(swapFieldName('Confirm Customer impact and severity stops requiring Customer impact', 'Customer impact', ['Confirm Customer impact and severity']))
      .toBe('Confirm Customer impact and severity stops requiring the field');
    // a transition named exactly as the field: which mention is the field's cannot be told
    expect(swapFieldName('Severity stops requiring Severity', 'Severity', ['Severity'])).toBeNull();
    // two mentions and nothing kept: left alone
    expect(swapFieldName('Severity stops requiring Severity', 'Severity')).toBeNull();
    expect(swapFieldName('Start work stops requiring Severity', 'Severity', ['Start work'])).toBe('Start work stops requiring the field');
    expect(unsureSummary('Confirm Customer impact and severity stops requiring Customer impact in ITS', 'MAY_CHANGE', 'MAY_CHANGE', 'ITS', 'uses', 'Customer impact', [], ['Confirm Customer impact and severity']))
      .toBe('Confirm Customer impact and severity stops requiring the field, if ITS uses this scheme');
  });
});

describe('the stored values count once in the headline, whatever work types each project loses', () => {
  it('Target release date out of scheme 1 for Task and Story (PDASH has no Story): one F-11 row, "breaks 1 thing"', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.task, WT.story] });
    const data = items(r, 'data');
    expect(data).toHaveLength(1);
    expect(`${data[0]!.effect} ${data[0]!.rule} ${data[0]!.projectKeys.join(',')}`).toBe('BREAKS F-11 PAPI,PDASH');
    expect(data[0]!.what).toBe('"Story" and "Task" issues in PAPI and "Task" issues in PDASH may hold values in "Target release date"');
    expect(data[0]!.consequence).toBe('Values on "Story" and "Task" issues in PAPI and on "Task" issues in PDASH stay stored but no longer show or edit there (JQL still matches them) until the field is added back to "Default Field Scheme"; adding it back brings every value back');
    expect(data[0]!.link).toContain(encodeURIComponent('((project in (PAPI) AND issuetype in (10012, 10014)) OR (project in (PDASH) AND issuetype in (10012))) AND cf[10118] is not EMPTY'));
    expect(summaryFits(data[0]!.summary)).toBe(true);
    expect(r.headline).toContain('breaks 1 thing (any values stored in 2 projects)');
    expect(totalsOf(all(r)).BREAKS).toBe(1);
    // the same reach for Task alone counts the same
    const task = impactOf(fs(), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.task] });
    expect(task.headline).toContain('breaks 1 thing (any values stored in 2 projects)');
  });

  it.runIf(existsSync(LIVE_SNAPSHOT))('live snapshot: the reported case P1', () => {
    const r = impactOf(live(), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: '1', workTypeIds: ['10012', '10014'] });
    expect(items(r, 'data')).toHaveLength(1);
    expect(r.headline).toContain('breaks 1 thing (any values stored in 2 projects)');
  });
});

describe('delete never names, counts or judges a deleted project of a workflow', () => {
  const DEAD = 'ct-seed-wf-it-desk';
  function withDeadWorkflow(projectIds: string[]): Snapshot {
    const s = fs();
    s.workflows.push({ id: DEAD, name: DEAD, isDefault: false, schemeIds: [], projectIds, transitionCount: 2 });
    const base = { workflowId: DEAD, workflowName: DEAD, toStatusName: null, fieldId: QF.severity, hasScreen: false, transitionScreenId: null };
    s.workflowRuleRefs.push(
      { ...base, transitionId: '91', transitionName: 'Update severity', ruleKind: 'postFunction', ruleType: 'system:update-field', ruleSubType: null, path: 'parameters.field', ignoreContext: null },
      { ...base, transitionId: '92', transitionName: 'Check severity', ruleKind: 'validator', ruleType: 'system:validate-field-value', ruleSubType: 'fieldRequired', path: 'parameters.fieldsRequired', ignoreContext: true },
    );
    return s;
  }
  const row = (r: ImpactReport, id: string): ImpactItem | undefined => items(r, 'workflows').find((i) => i.objectId === `${DEAD}/${id}`);

  it('a workflow whose only project was deleted: both rows NONE, no id named, the headline counts APPS and ITS only', () => {
    const r = impactOf(withDeadWorkflow(['10003']), QF.severity, { kind: 'delete' });
    for (const id of ['91', '92']) {
      const i = row(r, id)!;
      expect(i.effect).toBe('NONE');
      expect(i.projectKeys).toEqual([]);
      expect(i.summary).toBe('Not affected: no live project uses this workflow');
      expect(i.consequence).toMatch(/^Nothing changes: no live project uses workflow "ct-seed-wf-it-desk" \(the project it lists, 10003, is not visible to the app, and no field scheme lists it as not deleted\)/);
    }
    expect(r.headline).toMatch(/across 2 projects/);
    const before = impactOf(fs(), QF.severity, { kind: 'delete' });
    expect(totalsOf(all(r)).BREAKS).toBe(totalsOf(all(before)).BREAKS);
  });

  it('a workflow on a live and a deleted project names only the live one', () => {
    const r = impactOf(withDeadWorkflow([QP.APPS, '10003']), QF.severity, { kind: 'delete' });
    const post = row(r, '91')!;
    expect(post.effect).toBe('BREAKS');
    expect(post.projectKeys).toEqual(['APPS']);
    expect(post.consequence).toContain('is used in APPS');
    expect(post.consequence).not.toContain('10003');
    expect(row(r, '92')?.consequence).not.toContain('10003');
    expect(row(r, '92')?.summary).not.toContain('10003');
  });

  it('rename rows on such a workflow name no deleted project either', () => {
    const r = impactOf(withDeadWorkflow(['10003']), QF.severity, { kind: 'rename', newName: 'Impact level' });
    for (const i of items(r, 'workflows').filter((x) => x.objectId.startsWith(DEAD))) expect(i.projectKeys).toEqual([]);
  });
});
