// Regression tests for the impact engine.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { onlyNotEmptyClauses } from '../../src/impact/jql-scope';
import { deleteCaseOf } from '../../src/impact/change-delete';
import { REQUIRED_MESSAGE_SEEN, TRASHED_BY_ID_AT_FIRST, TRASHED_BY_ID_LATER } from '../../src/impact/verdicts';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QRT, QS, QSCREEN, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const find = (r: ImpactReport, kind: string, id: string): ImpactItem | undefined => all(r).find((i) => i.objectKind === kind && i.objectId === id);
const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const owner = { sharing: 'private', favouritedCount: 0, subscriptionCount: 0 };
const GONE = `Jira's JQL validation reports "Field 'cf[10114]' does not exist or you do not have permission to view it."`;
const RESTORE = 'restoring the field from the trash within 60 days repairs it';
const NOT_EMPTY_UNTESTED = `whether its "is not EMPTY" clause by cf[N] still matches the stored values while the field is in the trash was not tested (${TRASHED_BY_ID_AT_FIRST}; ${TRASHED_BY_ID_LATER})`;

/** Live-like snapshot plus filter 10091 (and board 91 on it) whose JQL is given, naming Severity by cf[10114] in its where clause. */
function withIdFilter(jql: string): Snapshot {
  const s = fs();
  s.filters.push({ id: '10091', name: 'Severity by id', jql, sharedProjectIds: [], ...owner });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10091', subId: null, fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' });
  s.boards.push({ ...s.boards[0]!, id: '91', name: 'Severity board', filterId: '10091', quickFilters: [], subFilterJql: null, estimationFieldId: null, rankFieldId: null });
  return s;
}

describe('delete x filter 10053, whose only clause on Severity is `cf[10114] is not EMPTY`', () => {
  it('onlyNotEmptyClauses: every clause on the field only asks for a value', () => {
    const ix = buildIndex(fs());
    const sev = ix.fieldsById.get(QF.severity)!;
    expect(onlyNotEmptyClauses(ix, 'cf[10114] is not EMPTY AND "Customer impact" in ("High") ORDER BY Severity ASC', sev)).toBe(true);
    expect(onlyNotEmptyClauses(ix, 'cf[10114] != EMPTY', sev)).toBe(true);
    expect(onlyNotEmptyClauses(ix, 'cf[10114] not in (EMPTY, NULL)', sev)).toBe(true);
    expect(onlyNotEmptyClauses(ix, 'NOT cf[10114] is EMPTY', sev)).toBe(true);
    expect(onlyNotEmptyClauses(ix, 'NOT (cf[10114] = EMPTY OR project = APPS)', sev)).toBe(true);
    expect(onlyNotEmptyClauses(ix, 'cf[10114] is not EMPTY AND cf[10114] = "S1 Critical"', sev)).toBe(false);
    expect(onlyNotEmptyClauses(ix, 'cf[10114] ~ "S1*"', sev)).toBe(false);
    expect(onlyNotEmptyClauses(ix, 'cf[10114] is EMPTY', sev)).toBe(false);
    expect(onlyNotEmptyClauses(ix, 'cf[10114] != "S1 Critical"', sev)).toBe(false);
    expect(onlyNotEmptyClauses(ix, 'project = APPS ORDER BY cf[10114]', sev)).toBe(false);
    // the delete case: an EMPTY clause still decides first, then `is not EMPTY`, else the value-clause case
    const s = ix.fieldsById.get(QF.severity)!;
    expect(deleteCaseOf(ix, s, 'byId', 'cf[10114] is not EMPTY')).toBe('byIdNotEmpty');
    expect(deleteCaseOf(ix, s, 'byId', 'cf[10114] is not EMPTY OR cf[10114] is EMPTY')).toBe('byIdSomeEmpty');
    expect(deleteCaseOf(ix, s, 'byId', 'cf[10114] = "S1 Critical"')).toBe('byId');
    expect(deleteCaseOf(ix, s, 'byName', 'Severity is not EMPTY')).toBe('byName');
  });

  it('filter 10053: BREAKS F-06, and the sentence says an `is not EMPTY` clause was not tested on a trashed field, never "the results may look unchanged"', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'delete' });
    const f = find(r, 'filter', QFILTER.byImpact);
    expect(f).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(f?.consequence).toBe(`The filter's JQL names a field in the trash: ${GONE}; ${NOT_EMPTY_UNTESTED}, so the issues it matches through that clause may still come back or drop out; its ORDER BY names the field too, and validation also reports "Not able to sort using field 'Severity'."; for an unknown sort field, search dropped that sort key and sorted by the others (seen for a never-existing and a trashed field), so whatever it returns may come back in another order; ${RESTORE}`);
    expect(f?.consequence).not.toContain('may look unchanged');
    expect(f?.consequence).not.toContain('search by cf[N] still returned its stored values');
  });

  it('a board on such a filter, a sub-filter and a quick filter say the same: MAY_CHANGE for the board, BREAKS for the quick filter', () => {
    const s = withIdFilter('project = APPS AND cf[10114] is not EMPTY');
    s.boards[0]!.subFilterJql = 'cf[10114] != EMPTY';
    s.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: QBOARD.apps, subId: null, fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' });
    s.boards[2]!.quickFilters.push({ id: '61', name: 'Has severity', jql: 'NOT cf[10114] is EMPTY' });
    s.jqlFieldRefs.push({ sourceKind: 'board_quick_filter', sourceId: QBOARD.incident, subId: '61', fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' });
    const r = impactOf(s, QF.severity, { kind: 'delete' });
    const board = find(r, 'board', '91');
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06' });
    expect(board?.consequence).toBe(`The board's filter names a field in the trash: ${GONE}; ${NOT_EMPTY_UNTESTED}, so the issues the board shows through that clause may stay or drop out; ${RESTORE}`);
    const sub = find(r, 'board', QBOARD.apps);
    expect(sub).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06' });
    expect(sub?.consequence).toBe(`The sub-filter's JQL names a field in the trash: ${GONE}; ${NOT_EMPTY_UNTESTED}, so the issues the board shows through that clause may stay or drop out; ${RESTORE}`);
    const quick = find(r, 'quickFilter', `${QBOARD.incident}/61`);
    expect(quick).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(quick?.consequence).toBe(`The quick filter's JQL names a field in the trash: ${GONE}; ${NOT_EMPTY_UNTESTED}, so the issues it matches through that clause may still come back or drop out; ${RESTORE}`);
  });

  it('README says which cf[N] clause E4 tried, and that `is not EMPTY` was not', () => {
    expect(read('README.md')).toContain('`cf[N] is not EMPTY`, `!= EMPTY`, `not in (EMPTY)`, `NOT cf[N] is EMPTY`: never tried on a field in the trash that held values');
  });
});

describe('"<F> is required." was seen only for another field, in a REST create', () => {
  const NEW = `the wording Jira gave when a REST create left out a different required field`;

  it('F-28 rows of Severity required in scheme 35 (36, 37 BREAKS; 38, 39 MAY_CHANGE) quote the message with where its form was seen', () => {
    expect(REQUIRED_MESSAGE_SEEN).toBe(NEW);
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const portal = items(r, 'portal');
    expect(portal.map((i) => `${i.effect} ${i.rule} ${i.objectId}`).sort()).toEqual([`BREAKS F-28 ${QRT.submit}`, `BREAKS F-28 ${QRT.ask}`, `MAY_CHANGE F-28 ${QRT.emailed}`, `MAY_CHANGE F-28 ${QRT.report}`]);
    expect(portal.find((i) => i.objectId === QRT.ask)?.consequence).toMatch(/^Jira refuses a create without "Severity" \("Severity is required\.", the wording Jira gave when a REST create left out a different required field\), and the portal form of "Ask a question" does not show the field/);
    expect(portal.find((i) => i.objectId === QRT.report)?.consequence).toContain(`Jira refuses a create without "Severity" ("Severity is required.", ${NEW})`);
  });

  it('no sentence on any change of the six fields says the message was "seen for a REST create" bare; every quoted "<F> is required." says where its form was seen', () => {
    const changes: ChangeSpec[] = [
      { kind: 'delete' },
      { kind: 'removeFromScreen', screenId: QSCREEN.incident },
      ...[QS.defaultScheme, QS.its, QS.apps].map((schemeId): ChangeSpec => ({ kind: 'setRequiredInFieldScheme', schemeId, required: true })),
    ];
    let quoted = 0;
    for (const field of [QF.severity, QF.customerImpact, QF.affectedService, QF.effortPoints, QF.targetRelease, QF.rootCause]) {
      for (const change of changes) {
        for (const item of all(impactOf(fs(), field, change))) {
          expect(item.consequence).not.toContain('seen for a REST create');
          if (/ is required\."/.test(item.consequence)) {
            quoted += 1;
            expect(item.consequence).toContain(NEW);
          }
        }
      }
    }
    expect(quoted).toBeGreaterThan(20);
  });
});

describe('delete by cf[N] is bounded by what E4 watched (30 s) and what a month in the trash showed', () => {
  it('a value clause by cf[N]: "in the 30 s after the trash ... at first", then fields in the trash for a month matched nothing; no "while the field was in the trash"', () => {
    const r = impactOf(withIdFilter('project = APPS AND cf[10114] = "S1 Critical"'), QF.severity, { kind: 'delete' });
    const f = find(r, 'filter', '10091');
    expect(f).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(f?.consequence).toBe(`The filter's JQL names a field in the trash: ${GONE}; a "~" clause by cf[N] still returned the stored values in the 30 s after the trash, so the results may look unchanged at first; on fields in the trash for a month, every cf[N] clause tried matched no issue, "is EMPTY" included, so later the issues it matched through the field may drop out; ${RESTORE}`);
    const board = find(r, 'board', '91');
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06' });
    expect(board?.consequence).toBe(`The board's filter names a field in the trash: ${GONE}; ${TRASHED_BY_ID_AT_FIRST}, so the board may look unchanged at first; ${TRASHED_BY_ID_LATER}, so later the issues it shows through the field may drop out; ${RESTORE}`);
    for (const item of all(r)) {
      expect(item.consequence).not.toContain('while the field was in the trash');
      expect(item.consequence).not.toContain('deleted for good was not tested');
    }
  });

  it('a sub-filter and a quick filter by cf[N] value clause, and the stored-values row, carry the same bound', () => {
    const s = fs();
    s.boards[0]!.subFilterJql = 'cf[10114] in ("S1 Critical", "S2 Major")';
    s.jqlFieldRefs.push({ sourceKind: 'board_sub_filter', sourceId: QBOARD.apps, subId: null, fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' });
    s.boards[2]!.quickFilters.push({ id: '62', name: 'S1', jql: 'cf[10114] = "S1 Critical"' });
    s.jqlFieldRefs.push({ sourceKind: 'board_quick_filter', sourceId: QBOARD.incident, subId: '62', fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' });
    const r = impactOf(s, QF.severity, { kind: 'delete' });
    expect(find(r, 'board', QBOARD.apps)?.consequence).toBe(`The sub-filter's JQL names a field in the trash: ${GONE}; ${TRASHED_BY_ID_AT_FIRST}, so the board may look unchanged at first; ${TRASHED_BY_ID_LATER}, so later the issues it shows through the field may drop out; ${RESTORE}`);
    expect(find(r, 'quickFilter', `${QBOARD.incident}/62`)?.consequence).toBe(`The quick filter's JQL names a field in the trash: ${GONE}; ${TRASHED_BY_ID_AT_FIRST}, so the quick filter may still match them at first; ${TRASHED_BY_ID_LATER}, so later the issues it matched through the field may drop out; ${RESTORE}`);
    expect(items(r, 'data')[0]?.consequence).toMatch(/^Values stop showing and editing at once \(a "~" clause by cf\[N\] still returned the stored values in the 30 s after the trash; on fields in the trash for a month, every cf\[N\] clause tried matched no issue, "is EMPTY" included\); /);
  });

  it('an EMPTY clause beside others keeps its "drop out" and bounds what the other clauses still match', () => {
    const r = impactOf(withIdFilter('cf[10114] is EMPTY OR cf[10114] = "S1 Critical"'), QF.severity, { kind: 'delete' });
    expect(find(r, 'filter', '10091')?.consequence).toContain(`what it matches through its other clauses may look unchanged at first (${TRASHED_BY_ID_AT_FIRST}; ${TRASHED_BY_ID_LATER})`);
  });

  it('README and docs/field-schemes.md bound the cf[N] search to the 30 s E4 watched', () => {
    const readme = read('README.md');
    expect(readme).not.toContain('search still returned the stored values while the field was in the trash');
    expect(readme).not.toContain('may look unchanged while the field is in the trash');
    expect(readme).toContain('in the 30 s after the trash');
    expect(read('docs/field-schemes.md')).toContain('JQL by `cf[N]` fails validation but a `~` clause by it still returned the stored values at +0 s and +30 s');
  });
});
