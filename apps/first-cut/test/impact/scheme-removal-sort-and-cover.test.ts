// removeFromFieldScheme while another live scheme holds the field: a JQL text whose where clause names the field and
// whose ORDER BY sorts by it too says the sort by values hidden in R was not tested (E2 counted issues, not their
// order), and a text whose project clause cannot be resolved keeps "as before" next to "match the same issues".
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const row = (r: ImpactReport, kind: string, id: string): ImpactItem => all(r).find((i) => i.objectKind === kind && i.objectId === id)!;
const SORT_TAIL = '; its ORDER BY sorts by the field too, and whether search still sorts the issues by the values hidden there was not tested';

function withFilter(s: Snapshot, id: string, jql: string, places: ('where' | 'orderBy')[]): Snapshot {
  s.filters = [...s.filters, { id, name: `Filter ${id}`, jql, sharing: 'project', sharedProjectIds: [QP.ITS], favouritedCount: 0, subscriptionCount: 0 }];
  for (const place of places) s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place });
  return s;
}

const removeIts = { kind: 'removeFromFieldScheme', schemeId: QS.its } as const;

describe('removeFromFieldScheme: a where clause on the field and an ORDER BY on it too', () => {
  it('`Severity = x ORDER BY Severity`: still matches any values stored in ITS, and the sort was not tested', () => {
    const s = withFilter(fs(), '20201', 'project = ITS AND Severity = "S1 Critical" ORDER BY Severity ASC', ['where', 'orderBy']);
    const f = row(impactOf(s, QF.severity, removeIts), 'filter', '20201');
    expect(f).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    expect(f.consequence).toBe(`The JQL stays valid and still matches any values stored in ITS, although the field is hidden there${SORT_TAIL}`);
    expect(f.summary).toBe('Not affected: still matches any stored values (sorting in ITS not tested)');
    expect(summaryFits(f.summary)).toBe(true);
  });

  it('an EMPTY clause with the same ORDER BY: the same issues as before, sorting not tested', () => {
    const s = withFilter(fs(), '20202', 'project = ITS AND Severity is EMPTY ORDER BY Severity DESC', ['where', 'orderBy']);
    const f = row(impactOf(s, QF.severity, removeIts), 'filter', '20202');
    expect(f.consequence.endsWith(SORT_TAIL)).toBe(true);
    expect(f.consequence).toContain('its clauses on the field match the same issues as before in ITS');
    expect(f.summary).toBe('Not affected: matches the same issues (sorting in ITS not tested)');
  });

  it('a sort key that is another field leaves the sentence alone', () => {
    const s = withFilter(fs(), '20203', 'project = ITS AND Severity = "S1 Critical" ORDER BY created DESC', ['where']);
    const f = row(impactOf(s, QF.severity, removeIts), 'filter', '20203');
    expect(f.consequence).toBe('The JQL stays valid and still matches any values stored in ITS, although the field is hidden there');
    expect(f.summary).toBe('Not affected: the JQL stays valid and still matches any stored values');
  });

  it('filter 10053 (`cf[10114] is not EMPTY ... ORDER BY Severity ASC`) says the sort in ITS was not tested', () => {
    const f = row(impactOf(fs(), QF.severity, removeIts), 'filter', QFILTER.byImpact);
    expect(f.consequence).toBe(`The JQL stays valid and still matches any values stored in ITS, although the field is hidden there${SORT_TAIL}`);
    expect(f.summary).toBe('Not affected: still matches any stored values (sorting in ITS not tested)');
  });

  it('board form: board 43 on filter 10056 (where and ORDER BY on Target release date) says the same', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    const b = row(r, 'board', QBOARD.platform);
    expect(b.effect).toBe('NONE');
    expect(b.consequence.startsWith('The board shows what its JQL returns: the JQL stays valid and still matches any values stored in')).toBe(true);
    expect(b.consequence.endsWith(SORT_TAIL)).toBe(true);
    // the long lead keeps the keys when they fit; else the short board lead does (never "their order", which reads as the values')
    expect(b.summary).toBe('Not affected: board JQL matches any stored values (sorting in PAPI, PDASH not tested)');
    expect(summaryFits(b.summary)).toBe(true);
  });
});

describe('removeFromFieldScheme: an unresolved project clause keeps "as before" after "match the same issues"', () => {
  it('`filter = 30000 AND Severity is EMPTY`: "match the same issues as before in APPS, as far as its project clause covers it"', () => {
    const s = withFilter(fs(), '20204', 'filter = 30000 AND Severity is EMPTY', ['where']);
    const f = row(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), 'filter', '20204');
    expect(f).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    expect(f.consequence).toBe("The JQL stays valid, and its clauses on the field match the same issues as before in APPS, as far as its project clause covers it, although the field is hidden there (after a field left a project's field scheme, a value clause and an is EMPTY clause on it counted the same issues as before)");
    expect(f.consequence).not.toContain('covers it as before');
  });
});
