// Regression tests for the impact engine.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fieldOptions, impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { byNameClauseUse } from '../../src/impact/jql-scope';
import { SUMMARY_MAX, summaryFits } from '../../src/impact/summary';
import { BY_NAME_NOT_GROUP, BY_NAME_OR_KEPT, DELETE_JQL_ALSO_SORTS } from '../../src/impact/verdicts';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { plannedChanges } from '../../scripts/crawl-local';
import { pageImpactOf } from '../../src/resolver-deps';
import { QF, QFILTER, QP, QRT, QS, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const find = (r: ImpactReport, kind: string, id: string): ImpactItem | undefined => all(r).find((i) => i.objectKind === kind && i.objectId === id);
const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const LIVE_DIR = new URL('scripts/out/live/', ROOT);
const LIVE_SNAPSHOT = new URL('snapshot.json', LIVE_DIR);
const live = (): Snapshot => JSON.parse(readFileSync(LIVE_SNAPSHOT, 'utf8')) as Snapshot;
const owner = { sharing: 'private', favouritedCount: 0, subscriptionCount: 0 };

/** The fixture with filter 10091 (by name, `jql`) and board 91 built on it. */
function withNameFilter(jql: string): Snapshot {
  const s = fs();
  s.filters.push({ id: '10091', name: 'Apps severe or highest', jql, sharedProjectIds: [], ...owner } as never);
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10091', subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' } as never);
  const base = s.boards[0]!;
  s.boards.push({ ...base, id: '91', name: 'Severe or highest', filterId: '10091', quickFilters: [], subFilterJql: null, estimationFieldId: null, rankFieldId: null });
  return s;
}

describe('delete x filter 10053 states only the sort effect, never "search still returned the same issues"', () => {
  it('filter 10053 (cf[N] is not EMPTY ... ORDER BY Severity): the sort clause says search drops that sort key, and "whatever it returns" may come back in another order', () => {
    const f = find(impactOf(fs(), QF.severity, { kind: 'delete' }), 'filter', QFILTER.byImpact);
    expect(f).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(f!.consequence).toContain('so the issues it matches through that clause may still come back or drop out');
    expect(f!.consequence).toContain(DELETE_JQL_ALSO_SORTS(`"Not able to sort using field 'Severity'."`));
    expect(f!.consequence).toContain('for an unknown sort field, search dropped that sort key and sorted by the others (seen for a never-existing and a trashed field), so whatever it returns may come back in another order');
    expect(f!.consequence).not.toContain('search still returned the same issues');
    // no delete sentence says "the same issues" after saying they may drop out
    for (const item of all(impactOf(fs(), QF.severity, { kind: 'delete' }))) {
      if (item.consequence.includes('drop out')) expect(item.consequence).not.toContain('returned the same issues');
    }
  });
});

describe('the live outputs are the current engine\'s answer', () => {
  it.runIf(existsSync(LIVE_SNAPSHOT))('every report in scripts/out/live/impact equals the page\'s answer (pageImpactOf: impactOf with the issue-search project keys quoted) over scripts/out/live/snapshot.json for its own change', () => {
    const snap = live();
    let checked = 0;
    for (const dir of readdirSync(new URL('impact/', LIVE_DIR))) {
      for (const file of readdirSync(new URL(`impact/${dir}/`, LIVE_DIR))) {
        const saved = JSON.parse(readFileSync(new URL(`impact/${dir}/${file}`, LIVE_DIR), 'utf8')) as Partial<ImpactReport>;
        if (saved.change === undefined || saved.groups === undefined) continue; // options.json, valueCount.json
        // the runner writes field.impact's answer, which is pageImpactOf (src/resolver.ts)
        const fresh = JSON.parse(JSON.stringify(pageImpactOf(snap, dir, saved.change as ChangeSpec))) as ImpactReport;
        expect({ file: `${dir}/${file}`, report: saved }).toEqual({ file: `${dir}/${file}`, report: fresh });
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('making a field optional for some work types says the screen stops marking it required on those issues', () => {
  it('Severity optional in 36 for Bug: Start work stays NONE FS-02; the screen clause says "on Bug issues" and that which work type uses which workflow was not read', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false, workTypeIds: [WT.bug] });
    const wf = items(r, 'workflows');
    expect(wf.map((i) => `${i.effect} ${i.rule} ${i.objectId} ${i.projectKeys.join(',')}`)).toEqual([`NONE FS-02 ${WORKFLOW}/21 APPS`, `NONE FS-02 ${WORKFLOW}/41 APPS`]);
    expect(wf[0]?.consequence).toBe('Transition "Start work" in APPS still requires "Severity" through its validator; its screen "Quillbrook incident screen" stops marking the field required on "Bug" issues (seen in the transitions metadata; which work type uses which workflow was not read)');
  });

  it('every work type (no workTypeIds) keeps the earlier sentence, with no "on ... issues"', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    expect(items(r, 'workflows')[0]?.consequence).toBe('Transition "Start work" in APPS still requires "Severity" through its validator; its screen "Quillbrook incident screen" stops marking the field required (seen in the transitions metadata)');
  });

  it('README row and docs/field-schemes.md say the same', () => {
    expect(read('README.md')).toContain('with work types given, "stops marking the field required on `<W>` issues" and "which work type uses which workflow was not read"');
    expect(read('docs/field-schemes.md')).toContain('stops marking the field required on `<W>` issues (seen in the transitions metadata; which work type uses which workflow was not read)');
  });
});

describe('a data row for some work types names the work type as the noun, once', () => {
  it('removeFromFieldScheme 36 for Bug: \'Bug issues in APPS may hold values in "Severity"\'', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug] });
    const data = items(r, 'data');
    expect(data.map((i) => i.what)).toEqual(['"Bug" issues in APPS may hold values in "Severity"']);
    expect(data[0]!.what.match(/issues/g)?.length).toBe(1);
  });

  it('setRequired 35 for Submit a request: \'Submit a request or incident issues in ITS without a value in "Customer impact"\'', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.submitRequest] });
    const data = items(r, 'data');
    expect(data.map((i) => i.what)).toEqual(['"Submit a request or incident" issues in ITS without a value in "Customer impact"']);
  });

  it('every work type keeps "Issues in X"', () => {
    expect(items(impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), 'data').map((i) => i.what))
      .toEqual(['Issues in APPS may hold values in "Severity"']);
    expect(items(impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'data').map((i) => i.what))
      .toEqual(['Issues in ITS without a value in "Customer impact"']);
  });
});

describe('delete x a by-name clause OR-ed with others never says the filter or board gets none', () => {
  // A NOT over an OR group holding the clause is "all" (three-valued logic, P3 NOT-group probe in docs/jira-behaviour-evidence.md), see round5-2-fixes.test.ts
  it('byNameClauseUse: AND-ed and NOT over the one clause are "all"; OR-ed is "some"; a NOT over an OR group is "all"', () => {
    const ix = buildIndex(fs());
    const sev = ix.fieldsById.get(QF.severity)!;
    expect(byNameClauseUse(ix, 'project = APPS AND Severity = "S1 Critical" ORDER BY created DESC', sev)).toEqual({ use: 'all', underGroupNot: false });
    expect(byNameClauseUse(ix, 'project = APPS AND NOT Severity = "S1 Critical"', sev).use).toBe('all');
    expect(byNameClauseUse(ix, 'project = APPS AND (Severity = "S1 Critical" OR priority = Highest)', sev)).toEqual({ use: 'some', underGroupNot: false });
    expect(byNameClauseUse(ix, 'Severity = "S1 Critical" OR priority = Highest', sev).use).toBe('some');
    expect(byNameClauseUse(ix, 'project = APPS AND NOT (Severity = "S1 Critical" OR priority = Highest)', sev)).toEqual({ use: 'all', underGroupNot: false });
  });

  it('filter `project = APPS AND (Severity = "S1 Critical" OR priority = Highest)`: filter BREAKS F-06 without "get none"; its board MAY_CHANGE, "may show fewer"', () => {
    const r = impactOf(withNameFilter('project = APPS AND (Severity = "S1 Critical" OR priority = Highest)'), QF.severity, { kind: 'delete' });
    const filter = find(r, 'filter', '10091');
    expect(filter).toMatchObject({ effect: 'BREAKS', rule: 'F-06', summary: 'JQL stops validating, issues matched only through Severity drop out' });
    expect(filter!.consequence).toBe(`The filter's JQL names a field in the trash: Jira's JQL validation reports "Field 'Severity' does not exist or you do not have permission to view it."; ${BY_NAME_OR_KEPT}, so the filter loses the issues it matched only through that clause; restoring the field from the trash within 60 days repairs it`);
    expect(filter!.consequence).not.toContain('get none');
    const board = find(r, 'board', '91');
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', summary: 'The board may show fewer issues: those shown only through Severity drop out' });
    expect(board!.consequence).toContain('so the board may show fewer issues: those it showed only through that clause drop out');
    expect(board!.consequence).not.toContain('shows none');
  });

  it('a NOT over an AND group holding the clause: the byNameSome rows, with what search keeps under the NOT', () => {
    const r = impactOf(withNameFilter('project = APPS AND NOT (Severity = "S1 Critical" AND priority = Highest) ORDER BY Severity'), QF.severity, { kind: 'delete' });
    expect(find(r, 'filter', '10091')?.consequence).toContain(`; ${BY_NAME_NOT_GROUP}, so the filter loses`);
    expect(find(r, 'board', '91')).toMatchObject({ effect: 'MAY_CHANGE' });
  });

  it('the AND-ed and the NOT-over-one-clause forms (0 issues in the probe) keep "get none" and the board BREAKS', () => {
    for (const jql of ['project = APPS AND Severity = "S1 Critical" AND priority = Highest', 'project = APPS AND NOT Severity = "S1 Critical"']) {
      const r = impactOf(withNameFilter(jql), QF.severity, { kind: 'delete' });
      expect(find(r, 'filter', '10091')?.consequence).toContain('so the filter and every board, dashboard gadget and subscription on it get none');
      expect(find(r, 'board', '91')).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    }
  });

  it('README rows and Basis record the OR observation', () => {
    const readme = read('README.md');
    expect(readme).toContain('by name in a clause OR-ed with others (`project = APPS AND (Severity = "S1 Critical" OR priority = Highest)`)');
    expect(readme).toContain('- P3 OR probe (section P3c; a read-only probe on the test site, 21 Dec 2026, a trashed and a never-existing field)');
  });
});

describe('removeFromFieldScheme for some work types says the portal field leaves "<work type> issues in KEY"', () => {
  it('Severity out of 35 for Submit a request, on the form of request type 36: "no longer available on Submit a request or incident issues in ITS"', () => {
    const s = fs();
    const rt = s.requestTypes.find((x) => x.id === QRT.submit)!;
    rt.portalFieldIds = [QF.severity];
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.submitRequest] });
    const portal = items(r, 'portal');
    expect(portal.map((i) => `${i.effect} ${i.rule} ${i.objectId}`)).toEqual([`BREAKS F-12 ${QRT.submit}`]);
    expect(portal[0]?.consequence).toBe(`The field is no longer available on "Submit a request or incident" issues in ITS, so the request type form is expected to lose it; Jira refused a REST create that set a field no longer in the project's field scheme ("Field 'customfield_10114' cannot be set. It is not on the appropriate screen, or unknown."), so requests that still send a value in it may be refused instead (the request type form was not tested)`);
  });

  it('every work type keeps "no longer available in ITS"', () => {
    const s = fs();
    s.requestTypes.find((x) => x.id === QRT.submit)!.portalFieldIds = [QF.severity];
    const portal = items(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its }), 'portal');
    expect(portal[0]?.consequence).toBe(`The field is no longer available in ITS, so the request type form is expected to lose it; Jira refused a REST create that set a field no longer in the project's field scheme ("Field 'customfield_10114' cannot be set. It is not on the appropriate screen, or unknown."), so requests that still send a value in it may be refused instead (the request type form was not tested)`);
  });

  it('README row 213 and docs/field-schemes.md 4.6 say the same', () => {
    expect(read('README.md')).toContain('the sentence says "no longer available on `<work type>` issues in `<KEY>`"');
    expect(read('docs/field-schemes.md')).toContain('"The field is no longer available on `<work type>` issues in `<KEY>`, so the request type form is expected to lose it; ..."');
  });
});

describe('every ImpactItem carries a one-line summary', () => {
  it('summaryFits: at most 90 characters, no semicolon, not empty', () => {
    expect(SUMMARY_MAX).toBe(90);
    expect(summaryFits('x'.repeat(90))).toBe(true);
    expect(summaryFits('x'.repeat(91))).toBe(false);
    expect(summaryFits('a; b')).toBe(false);
    expect(summaryFits('')).toBe(false);
  });

  it.runIf(existsSync(LIVE_SNAPSHOT))('every item of every live report (plannedChanges over scripts/out/live/snapshot.json) has a summary of 1-90 characters with no ";" and no quoted Jira error', () => {
    const snap = live();
    let checked = 0;
    for (const field of snap.fields) {
      let changes;
      try {
        changes = plannedChanges(field, fieldOptions(snap, field.id));
      } catch {
        continue;
      }
      for (const { change } of changes) {
        for (const item of all(impactOf(snap, field.id, change))) {
          const where = `${field.name} ${change.kind} ${item.objectKind}:${item.objectId}: ${item.summary}`;
          expect(typeof item.summary, where).toBe('string');
          expect(item.summary.length, where).toBeGreaterThan(0);
          expect(item.summary.length, where).toBeLessThanOrEqual(90);
          expect(item.summary, where).not.toContain(';');
          expect(item.summary, where).not.toMatch(/does not exist or you do not have permission|Not able to sort|is required\./);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('every item of every fixture change kind has a summary that fits', () => {
    const changes: ChangeSpec[] = [
      { kind: 'delete' }, { kind: 'rename', newName: 'Incident severity' },
      { kind: 'removeFromFieldScheme', schemeId: QS.apps }, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.submitRequest] },
      { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false, workTypeIds: [WT.bug] },
      { kind: 'hide', configId: '10000' }, { kind: 'narrowContext', keepProjectIds: [QP.APPS] },
    ];
    for (const fieldId of Object.values(QF)) {
      for (const change of changes) {
        for (const item of all(impactOf(fs(), fieldId, change))) expect(summaryFits(item.summary), `${fieldId} ${change.kind}: ${item.summary}`).toBe(true);
      }
    }
  });

  it('Severity delete: the exact summary of each item', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'delete' });
    expect(Object.fromEntries(all(r).map((i) => [`${i.effect} ${i.objectKind}:${i.objectId}`, i.summary]))).toEqual({
      'BREAKS issues:customfield_10114': 'Values stop showing at once, and can be restored from the trash for 60 days',
      'BREAKS filter:10052': 'Returns no issues once Severity is in the trash',
      'BREAKS filter:10053': 'JQL stops validating, its matches through Severity may stay or drop out',
      'BREAKS board:42': 'The board shows no issues once Severity is in the trash',
      [`MAY_CHANGE transition:${WORKFLOW}/21`]: 'Start work stops requiring Severity while the field is in the trash',
      [`BREAKS transition:${WORKFLOW}/41`]: 'Reopen fails while Severity is in the trash',
      'BREAKS automationRule:01900000-0000-7000-8000-00000000a001': 'The rule stops running: its trigger watches Severity, which is deleted',
      'COSMETIC screen:10062': 'The field leaves the screen, restoring it puts it back',
      'COSMETIC fieldScheme:35': 'Stays listed in the scheme while the field is in the trash',
      'MAY_CHANGE fieldScheme:36': 'Creates in APPS may still require Severity while it is in the trash (not tested)',
      'COSMETIC context:10237': 'The context goes to the trash with the field',
    });
  });

  it('README documents ImpactItem.summary', () => {
    expect(read('README.md')).toContain('one-line `summary` (at most 90 characters, no semicolons, no quoted Jira error text, never more than the consequence\nsays;');
  });
});
