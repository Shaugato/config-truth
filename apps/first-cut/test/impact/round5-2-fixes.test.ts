// Regression tests for the impact engine (a case reported twice shares one test).
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { byNameClauseUse } from '../../src/impact/jql-scope';
import { summaryFits } from '../../src/impact/summary';
import {
  BY_NAME_NOT_GROUP, BY_NAME_OR_KEPT, REMOVE_FS_BOARD_VERDICT, REMOVE_FS_JQL_CONDITION, REMOVE_FS_JQL_OUTSIDE_SUMMARY, REMOVE_FS_JQL_VERDICT,
  SCREEN_SCHEME_WORK_TYPES_NOT_KEPT, SET_REQUIRED_DATA_SUMMARY, SET_REQUIRED_HIDDEN_FORM_VERDICT,
} from '../../src/impact/verdicts';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QP, QRT, QS, QSCREEN, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const find = (r: ImpactReport, kind: string, id: string): ImpactItem | undefined => all(r).find((i) => i.objectKind === kind && i.objectId === id);
const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const LIVE_SNAPSHOT = new URL('scripts/out/live/snapshot.json', ROOT);
const live = (): Snapshot => JSON.parse(readFileSync(LIVE_SNAPSHOT, 'utf8')) as Snapshot;
const owner = { sharing: 'private', favouritedCount: 0, subscriptionCount: 0 };

/** The fixture with filter 10091 (`jql`, naming Severity by name in its where clause) and board 91 built on it. */
function withNameFilter(jql: string, s: Snapshot = fs()): Snapshot {
  s.filters.push({ id: '10091', name: 'Apps severe or highest', jql, sharedProjectIds: [], ...owner } as never);
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10091', subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' } as never);
  const base = s.boards[0]!;
  s.boards.push({ ...base, id: '91', name: 'Severe or highest', filterId: '10091', quickFilters: [], subFilterJql: null, estimationFieldId: null, rankFieldId: null });
  return s;
}

/** Every field-scheme change of every Quillbrook field: whole scheme and each single work type of the scheme's projects. */
function schemeChanges(s: Snapshot): [string, ChangeSpec][] {
  const out: [string, ChangeSpec][] = [];
  for (const fieldId of [QF.severity, QF.customerImpact, QF.affectedService, QF.effortPoints, QF.targetRelease, QF.rootCause]) {
    for (const scheme of s.fieldSchemes ?? []) {
      if (!scheme.fieldIds.includes(fieldId)) continue;
      out.push([fieldId, { kind: 'removeFromFieldScheme', schemeId: scheme.id }]);
      out.push([fieldId, { kind: 'setRequiredInFieldScheme', schemeId: scheme.id, required: true }]);
      out.push([fieldId, { kind: 'setRequiredInFieldScheme', schemeId: scheme.id, required: false }]);
      const types = [...new Set(scheme.projectIds.flatMap((p) => (s.projectWorkTypes ?? []).find((x) => x.projectId === p)?.workTypeIds ?? []))];
      for (const t of types) {
        out.push([fieldId, { kind: 'removeFromFieldScheme', schemeId: scheme.id, workTypeIds: [t] }]);
        out.push([fieldId, { kind: 'setRequiredInFieldScheme', schemeId: scheme.id, required: true, workTypeIds: [t] }]);
        out.push([fieldId, { kind: 'setRequiredInFieldScheme', schemeId: scheme.id, required: false, workTypeIds: [t] }]);
      }
    }
  }
  return out;
}

describe('removeFromFieldScheme NONE summaries hedge "any stored values" as the consequence does', () => {
  it('filter 10056 and board 43 on Target release date out of scheme 1: "still matches any stored values", never "the stored values"', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    for (const i of [...items(r, 'jql'), ...items(r, 'boards')].filter((x) => x.effect === 'NONE')) {
      expect(i.consequence).toContain('still matches any values stored in');
      // filter 10056 sorts by the field too: the summary says its order was not tested
      expect(i.summary).toMatch(/(still )?matches any stored values \((sorting in [A-Z, ]+|issue order) not tested\)$/);
      expect(i.summary).not.toContain('the stored values');
    }
    expect(REMOVE_FS_JQL_VERDICT.summary()).toBe('Not affected: the JQL stays valid and still matches any stored values');
    expect(REMOVE_FS_BOARD_VERDICT.summary()).toBe("Not affected: the board's JQL stays valid and still matches any stored values");
    expect(REMOVE_FS_JQL_CONDITION.keptSummary).toBe('Not affected: its JQL still matches any stored values');
  });
});

describe('no consequence or summary carries Markdown backticks', () => {
  const changesOf = (s: Snapshot, fieldId: string): ChangeSpec[] => [
    { kind: 'delete' }, { kind: 'rename', newName: 'Renamed' }, ...s.screens.map((sc): ChangeSpec => ({ kind: 'removeFromScreen', screenId: sc.id })),
    ...schemeChanges(s).filter(([f]) => f === fieldId).map(([, c]) => c),
  ];
  it('every report of every Quillbrook field on the fixture (delete rows for filter 10053 and the data row included)', () => {
    const s = fs();
    for (const fieldId of [QF.severity, QF.customerImpact, QF.affectedService, QF.effortPoints, QF.targetRelease, QF.rootCause]) {
      for (const change of changesOf(s, fieldId)) {
        for (const i of all(impactOf(s, fieldId, change))) {
          expect(`${i.consequence} | ${i.summary}`).not.toContain('`');
        }
      }
    }
    const del = impactOf(s, QF.severity, { kind: 'delete' });
    expect(items(del, 'data')[0]?.consequence).toContain('a "~" clause by cf[N] still returned the stored values');
    expect(items(del, 'jql')[1]?.consequence).toContain('whether its "is not EMPTY" clause by cf[N]');
  });

  it.runIf(existsSync(LIVE_SNAPSHOT))('the same over the live test-site snapshot', () => {
    const s = live();
    for (const fieldId of [QF.severity, QF.targetRelease]) {
      for (const i of all(impactOf(s, fieldId, { kind: 'delete' }))) expect(`${i.consequence} | ${i.summary}`).not.toContain('`');
    }
  });
});

describe('delete and removeFromFieldScheme workflow summaries name their subject and project', () => {
  it('delete: "Start work stops requiring Severity while the field is in the trash" (no ambiguous "it")', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'delete' });
    expect(find(r, 'transition', `${WORKFLOW}/21`)?.summary).toBe('Start work stops requiring Severity while the field is in the trash');
  });

  it('removeFromFieldScheme 35: Reopen names ITS, as Start work does; with work types it names them', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    expect(find(r, 'transition', `${WORKFLOW}/41`)?.summary).toBe('Reopen may fail in ITS once the field leaves (not tested)');
    expect(find(r, 'transition', `${WORKFLOW}/21`)?.summary).toBe('Start work stops requiring Severity in ITS');
    const typed = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: ['10050'] });
    const reopen = find(typed, 'transition', `${WORKFLOW}/41`);
    expect(reopen?.summary).toMatch(/^Reopen may fail (on "Ask a question" issues|on some work types) in ITS once the field leaves \(not tested\)$/);
    expect(summaryFits(reopen!.summary)).toBe(true);
  });
});

describe('delete x a field-scheme row says the scheme keeps listing the field while it is in the trash [E4]', () => {
  it('summary and consequence follow E4: kept, without allowedOperations, restored with the field', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'delete' });
    // scheme 35 does not require Severity (scheme 36, which does, gets the row of a required entry)
    const row = find(r, 'fieldScheme', QS.its);
    expect(row).toMatchObject({ effect: 'COSMETIC', rule: 'F-10', summary: 'Stays listed in the scheme while the field is in the trash' });
    expect(row?.consequence).toBe('"Jira Service Management Field Configuration Scheme for Space ITS" keeps listing the field while it is in the trash (Jira\'s API lists no allowed operations for that entry meanwhile), and restoring the field brings its place back as it was');
    expect(row?.consequence).not.toContain('goes with the field');
  });
});

describe('F-26 create-screen summaries follow the number of create screens', () => {
  it('Target release date required in scheme 1: PAPI (three create screens) "lack", PDASH (one) "lacks"', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    expect(find(r, 'project', QP.PAPI)?.summary).toBe('Creates in PAPI are refused without Target release date, which the create screens lack');
    expect(find(r, 'project', QP.PDASH)?.summary).toBe('Creates in PDASH are refused without Target release date, which the create screen lacks');
  });

  it('every PAPI create screen holding the field: MAY_CHANGE "the create screens show the field"', () => {
    const s = fs();
    for (const screenId of [QSCREEN.papiDefault, QSCREEN.papiBug, QSCREEN.papiEpic]) s.screenFieldUses.push({ fieldId: QF.targetRelease, screenId });
    const r = impactOf(s, QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    expect(find(r, 'project', QP.PAPI)).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26', summary: 'Creating issues in PAPI now needs a value, and the create screens show the field' });
    // ITS has one create screen: singular
    const its = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    expect(find(its, 'project', QP.ITS)?.summary).toBe('Creating issues in ITS now needs a value, and the create screen shows the field');
  });
});

describe('which work type uses which screen scheme is read by the crawl but not kept, never "not read"', () => {
  it('the notCovered line and the "some create screens" F-26 sentence', () => {
    const s = fs();
    s.screenFieldUses.push({ fieldId: QF.targetRelease, screenId: QSCREEN.papiDefault });
    const r = impactOf(s, QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    expect(r.notCovered).toContain('Which work type uses which screen scheme inside an issue type screen scheme: read, but not kept; screens are followed to projects, not to work types');
    const papi = find(r, 'project', QP.PAPI);
    expect(papi).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    expect(papi?.consequence).toContain(SCREEN_SCHEME_WORK_TYPES_NOT_KEPT);
    for (const i of all(r)) expect(i.consequence).not.toMatch(/which screen scheme (is )?not read|does not read which work type uses which screen scheme/);
    expect(read('src/crawl/screens.ts')).toContain('/rest/api/3/issuetypescreenscheme/mapping');
  });
});

describe('the hidden-form make-required row names the create screens that show the field', () => {
  it('Severity required in 35: request types 38 and 39 say "the create screen of ITS ("Quillbrook incident screen") shows the field"', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    for (const id of [QRT.emailed, QRT.report]) {
      const rt = find(r, 'requestType', id);
      expect(rt).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-28', summary: 'If a channel uses its form, its requests are expected to be refused' });
      expect(rt?.consequence).toContain('; the create screen of ITS ("Quillbrook incident screen") shows the field, so a create there can still supply the field; which channels');
    }
    expect(SET_REQUIRED_HIDDEN_FORM_VERDICT.consequence('"X"', 'why', 'the create screens of KEY ("A", "B") all show the field'))
      .toContain('so customers never see that form; the create screens of KEY ("A", "B") all show the field, so a create there can still supply the field; which channels');
  });
});

describe('the make-required data row says what may change', () => {
  it('an edit screen holds the field: "Editing issues without a value in APPS may now ask for one (not tested)"', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    expect(items(r, 'data')[0]).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26', summary: 'Editing issues without a value in APPS may now ask for one (not tested)' });
    expect(items(r, 'data')[0]?.consequence).toContain('an edit there may ask for a value (not tested)');
  });

  it('no edit screen holds it: no screen asks for one, a REST edit can set it, as the consequence says (never "only")', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    const data = items(r, 'data')[0];
    expect(data?.summary).toBe('Issues without a value in PAPI, PDASH: no screen asks for one, a REST edit can set it');
    expect(data?.consequence).toContain('a REST edit can still set it on issues without one');
  });

  it('mixed, and never the reassurance alone', () => {
    expect(SET_REQUIRED_DATA_SUMMARY('APPS', 'PAPI')).toBe('Edits in APPS may ask for a value (not tested), in PAPI no screen asks for one');
    for (const [fieldId, change] of schemeChanges(fs())) {
      for (const i of items(impactOf(fs(), fieldId, change), 'data')) {
        expect(i.summary).not.toContain('not blocked by API edits');
        expect(summaryFits(i.summary)).toBe(true);
      }
    }
  });
});

describe('the removeFromFieldScheme data summary says "the field", not "it"', () => {
  it('scheme 36: "Values in APPS stay stored but no longer show or edit until the field is added back"; with a work type it keeps ITS and the limit', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(items(r, 'data')[0]?.summary).toBe('Values in APPS stay stored but no longer show or edit until the field is added back');
    const typed = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: ['10049'] });
    const data = items(typed, 'data')[0];
    expect(data?.summary).toMatch(/^Values (on "Submit a request or incident" issues|on some work types) in ITS (stay stored but )?no longer show or edit/);
    expect(data?.summary).not.toMatch(/until it is added back/);
  });
});

describe('summaries keep the work types a field-scheme change names', () => {
  it('every non-NONE row whose consequence names "<W> issues" names W or says "some" in its summary (fixture sweep)', () => {
    const s = fs();
    const name = new Map((s.workTypes ?? []).map((w) => [w.id, w.name]));
    let checked = 0;
    for (const [fieldId, change] of schemeChanges(s)) {
      if (change.kind === 'delete' || change.kind === 'rename' || !('workTypeIds' in change) || change.workTypeIds === undefined) continue;
      const names = change.workTypeIds.map((t) => name.get(t) ?? t);
      for (const i of all(impactOf(s, fieldId, change))) {
        expect(summaryFits(i.summary)).toBe(true);
        if (i.effect === 'NONE' || !names.some((n) => new RegExp(`"${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"(?:(?:, | and | or )"[^"]+")* issues`).test(i.consequence))) continue;
        checked++;
        const ok = names.some((n) => i.summary.includes(n)) || /\bsome\b|chosen work types|the issues that lose/i.test(i.summary);
        expect({ fieldId, change, summary: i.summary, ok }).toEqual({ fieldId, change, summary: i.summary, ok: true });
      }
    }
    expect(checked).toBeGreaterThan(0);
    for (const i of all(impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: ['10049'] }))) {
      expect(i.summary).not.toContain('there now needs');
    }
  });

  it.runIf(existsSync(LIVE_SNAPSHOT))('the reported cases on the live snapshot', () => {
    const s = live();
    const row = (fieldId: string, change: ChangeSpec, id: string) => all(impactOf(s, fieldId, change)).find((i) => i.area === 'screens' && i.objectId === id)!;
    const task = row('customfield_10118', { kind: 'setRequiredInFieldScheme', schemeId: '1', required: true, workTypeIds: ['10012'] }, '10037');
    expect(task.effect).toBe('BREAKS');
    expect(task.summary).toMatch(/Task|some work types/);
    expect(row('customfield_10114', { kind: 'setRequiredInFieldScheme', schemeId: '35', required: true, workTypeIds: ['10050'] }, '10039').summary).toMatch(/Ask a question|some work types/);
    expect(row('customfield_10117', { kind: 'setRequiredInFieldScheme', schemeId: '35', required: true, workTypeIds: ['10049'] }, '10039').summary).toMatch(/Submit a request or incident|some work types/i);
  });

  it('summaries fit for very long field, work type and scheme names (every fallback fits)', () => {
    const s = fs();
    for (const f of s.fields) f.name = `${f.name} with a very long descriptive name that keeps going on and on`;
    for (const w of s.workTypes ?? []) w.name = `${w.name} work type with an unusually long display name`;
    for (const sc of s.fieldSchemes ?? []) sc.name = `${sc.name} with a very long scheme name for testing`;
    for (const [fieldId, change] of schemeChanges(s)) {
      for (const i of all(impactOf(s, fieldId, change))) expect({ summary: i.summary, fits: summaryFits(i.summary) }).toEqual({ summary: i.summary, fits: true });
    }
  });
});

describe('the make-required headline does not count the data row as a thing that may change', () => {
  it('Customer impact required in 36: "2 things may change (and any issues without a value in 1 project)"; totals unchanged', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    const may = all(r).filter((i) => i.effect === 'MAY_CHANGE');
    expect(may.some((i) => i.area === 'data')).toBe(true);
    expect(r.totals.MAY_CHANGE).toBe(may.length);
    expect(r.headline).toContain(`but ${may.length - 1} things may change (and any issues without a value in 1 project).`);
  });

  // "now lack a required value", not "may need one" (round5-3-fixes.test.ts)
  it('with BREAKS rows: "; any issues without a value in 2 projects now lack a required value" when nothing else may change', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    expect(r.headline).toMatch(/breaks 2 things across 2 projects; any issues without a value in 2 projects now lack a required value\.$/);
  });
});

describe('project keys are listed in key order, not in the order Jira lists a scheme\'s projects', () => {
  it('scheme 1 listing PDASH before PAPI: rows, sentences, summaries and links say "PAPI, PDASH"', () => {
    const s = fs();
    const scheme = s.fieldSchemes!.find((x) => x.id === QS.defaultScheme)!;
    scheme.projectIds = [QP.PDASH, QP.PAPI, ...scheme.projectIds.filter((p) => p !== QP.PDASH && p !== QP.PAPI)];
    const r = impactOf(s, QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    const data = items(r, 'data')[0]!;
    expect(data.summary).toBe('Values in PAPI, PDASH stay stored but no longer show or edit until the field is added back');
    expect(data.evidence === null || !data.evidence.includes('PDASH, PAPI')).toBe(true);
    expect(decodeURIComponent(data.link ?? '')).toContain('project in (PAPI, PDASH)');
    expect(data.projectKeys).toEqual(['PAPI', 'PDASH']);
    for (const i of all(r)) expect(i.consequence).not.toContain('PDASH, PAPI');
    const req = impactOf(s, QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    expect(items(req, 'screens').map((i) => i.projectKeys.join(','))).toEqual(['PAPI', 'PDASH']);
  });
});

describe('delete x a by-name clause under a NOT over a group follows three-valued logic [P3 NOT-group probe]', () => {
  const ix = () => buildIndex(fs());
  it('byNameClauseUse: NOT over an OR group is "all"; NOT over an AND group is "some" and flagged; a NOT group OR-ed with another clause is "some"', () => {
    const i = ix();
    const sev = i.fieldsById.get(QF.severity)!;
    expect(byNameClauseUse(i, 'project = APPS AND NOT (Severity = "S1 Critical" OR priority = Highest)', sev)).toEqual({ use: 'all', underGroupNot: false });
    expect(byNameClauseUse(i, 'project = APPS AND NOT (Severity = "S1 Critical" AND priority = Highest)', sev)).toEqual({ use: 'some', underGroupNot: true });
    expect(byNameClauseUse(i, 'NOT (Severity = "S1 Critical" OR priority = Highest) OR project = ITS', sev)).toEqual({ use: 'some', underGroupNot: true });
    expect(byNameClauseUse(i, 'project = APPS AND (Severity = "S1 Critical" OR priority = Highest)', sev)).toEqual({ use: 'some', underGroupNot: false });
    expect(byNameClauseUse(i, 'NOT (NOT Severity = "S1 Critical")', sev).use).toBe('all');
  });

  it('NOT (F OR G): the filter returns no issues (BREAKS) and the board shows none (BREAKS), not MAY_CHANGE', () => {
    const r = impactOf(withNameFilter('project in (APPS, ITS) AND NOT (Severity = "S1 Critical" OR priority = Highest)'), QF.severity, { kind: 'delete' });
    expect(find(r, 'filter', '10091')).toMatchObject({ effect: 'BREAKS', rule: 'F-06', summary: 'Returns no issues once Severity is in the trash' });
    expect(find(r, 'filter', '10091')?.consequence).toContain('search by that name returns no issues');
    expect(find(r, 'board', '91')).toMatchObject({ effect: 'BREAKS', rule: 'F-06', summary: 'The board shows no issues once Severity is in the trash' });
  });

  it('NOT (F AND G): the filter loses only some issues and says what search keeps under the NOT, never "OR-ed"', () => {
    const r = impactOf(withNameFilter('project = APPS AND NOT (Severity = "S1 Critical" AND priority = Highest)'), QF.severity, { kind: 'delete' });
    const filter = find(r, 'filter', '10091')!;
    expect(filter.effect).toBe('BREAKS');
    expect(filter.consequence).toContain(`; ${BY_NAME_NOT_GROUP}, so the filter loses the issues it matched only through that clause`);
    expect(filter.consequence).not.toContain(BY_NAME_OR_KEPT);
    expect(filter.consequence).not.toContain('was not tried');
    expect(find(r, 'board', '91')).toMatchObject({ effect: 'MAY_CHANGE' });
    expect(find(r, 'board', '91')?.consequence).toContain(BY_NAME_NOT_GROUP);
  });

  it('README records the NOT-group probe', () => {
    const readme = read('README.md');
    expect(readme).toContain('- P3 NOT-group probe (section P3c');
    expect(readme).toContain('an OR group under a NOT, such as `project = APPS AND NOT (Severity = "S1 Critical" OR priority = Highest)`');
    expect(readme).not.toContain('A NOT over a group holding such\n  a clause was not tried');
  });
});

describe('rename x a by-name clause OR-ed with others says it may lose some issues, never "no issues"', () => {
  const OR = 'project = APPS AND (Severity = "S1 Critical" OR priority = Highest)';
  it('filter: BREAKS F-01, "may lose the issues it matched only through that clause"; board on it: MAY_CHANGE, "may show fewer"', () => {
    const r = impactOf(withNameFilter(OR), QF.severity, { kind: 'rename', newName: 'Sev' });
    const filter = find(r, 'filter', '10091')!;
    expect(filter).toMatchObject({ effect: 'BREAKS', rule: 'F-01', summary: 'JQL stops validating at once, and may lose some issues later' });
    expect(filter.consequence).toContain('then it may lose the issues it matched only through that clause (once search no longer knows the old name: ');
    expect(filter.consequence).toContain(BY_NAME_OR_KEPT);
    expect(filter.consequence).not.toContain('may return no issues');
    const board = find(r, 'board', '91')!;
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-01', summary: "The board's filter stops validating, the board may later show fewer issues" });
    expect(board.consequence).toContain('then it may show fewer: those it showed only through that clause drop out');
    expect(board.consequence).not.toContain('show none');
  });

  it('a sub-filter of that shape: MAY_CHANGE; AND-ed and NOT-over-OR texts keep "may return no issues" and BREAKS', () => {
    const s = fs();
    const board = s.boards.find((b) => b.id === QBOARD.papi)!;
    board.subFilterJql = 'Severity = "S1 Critical" OR priority = Highest';
    s.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: QBOARD.papi, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' } as never);
    const sub = find(impactOf(s, QF.severity, { kind: 'rename', newName: 'Sev' }), 'board', QBOARD.papi)!;
    expect(sub).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-01', summary: 'The sub-filter stops validating, the board may later show fewer issues' });
    for (const jql of ['project = APPS AND Severity = "S1 Critical"', 'project = APPS AND NOT (Severity = "S1 Critical" OR priority = Highest)']) {
      const r = impactOf(withNameFilter(jql), QF.severity, { kind: 'rename', newName: 'Sev' });
      expect(find(r, 'filter', '10091')).toMatchObject({ effect: 'BREAKS', summary: 'JQL stops validating at once, and may return no issues later' });
      expect(find(r, 'board', '91')).toMatchObject({ effect: 'BREAKS' });
    }
  });

  it('README has the rename rows', () => {
    expect(read('README.md')).toContain('| rename | jql | filter or quick filter that says the name in a clause it can match issues without');
  });
});

describe('the removeFromFieldScheme "outside R" summary never says the covered projects keep the field', () => {
  it('filter on PAPI only, Severity out of scheme 35: NONE F-29 "covers none of the projects that lose the field"', () => {
    const s = fs();
    s.filters.push({ id: '10092', name: 'PAPI without severity', jql: 'project in (PAPI) AND Severity is EMPTY', sharedProjectIds: [], ...owner } as never);
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10092', subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' } as never);
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const f = find(r, 'filter', '10092')!;
    expect(f).toMatchObject({ effect: 'NONE', rule: 'F-29', summary: 'Not affected: the JQL covers none of the projects that lose the field' });
    expect(f.consequence).toContain('covers only PAPI, not ITS');
    expect(REMOVE_FS_JQL_OUTSIDE_SUMMARY(true)).toBe('Not affected: the board covers none of the projects that lose the field');
  });
});
