// The engine side of two crawl and page changes.
// (1) Crawl: JQL that takes another saved filter's query (`filter = 10052`) carries rows written
//     `filter = 10052 -> Severity`. The engine must not quote that text as a field name nor claim Jira's validation
//     reports an error on the including JQL (P2: `filter = 10000` passes strict validation though 10000's own JQL fails
//     on an unknown project; an unknown field inside an included filter was not tested).
// (2) Page: the "Issues without a value" and "Issues may hold values" rows open an issue search, not the field page.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { linkFor } from '../../src/impact/links';
import { emptyValuesJql, pageImpactOf } from '../../src/resolver-deps';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { FilterRec, JqlFieldRef, Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

/** The fixture plus filter 10060 `filter = "Open S1 incidents" AND assignee is EMPTY`, 10063 taking 10060, and a board on 10060. */
function withInclusions(): Snapshot {
  const s = fs();
  const base = s.filters.find((f) => f.id === QFILTER.openS1)!;
  const mk = (id: string, name: string, jql: string): FilterRec => ({ ...base, id, name, jql, sharing: 'private', sharedProjectIds: [] });
  s.filters.push(mk('10060', 'My unassigned S1s', 'filter = "Open S1 incidents" AND assignee is EMPTY'));
  s.filters.push(mk('10063', 'Wrapper', 'savedFilter in (10060)'));
  const ref = (sourceId: string, asWritten: string, form: JqlFieldRef['form'] = 'NAME'): JqlFieldRef =>
    ({ sourceKind: 'filter', sourceId, subId: null, fieldId: QF.severity, form, asWritten, place: 'where' });
  s.jqlFieldRefs.push(ref('10060', 'filter = 10052 -> Severity'), ref('10063', 'filter = 10060 -> filter = 10052 -> Severity'));
  const board = s.boards.find((b) => b.id === QBOARD.incident)!;
  s.boards.push({ ...board, id: '77', name: 'Unassigned S1 board', filterId: '10060', subFilterJql: null, quickFilters: [], estimationFieldId: null, rankFieldId: null });
  return s;
}

describe('JQL that reaches the field through a saved-filter clause', () => {
  it('delete: the including filter is MAY_CHANGE, says it takes filter 10052, and quotes no validation error for itself', () => {
    const r = impactOf(withInclusions(), QF.severity, { kind: 'delete' });
    const own = all(r).find((i) => i.objectKind === 'filter' && i.objectId === QFILTER.openS1);
    expect(own?.effect).toBe('BREAKS');
    const inc = all(r).find((i) => i.objectKind === 'filter' && i.objectId === '10060');
    expect(inc).toMatchObject({ effect: 'MAY_CHANGE', rule: own?.rule, area: 'jql' });
    expect(inc?.what).toBe('Filter "My unassigned S1s" names "Severity" through filter "Open S1 incidents" (10052), whose JQL names it by name in its where clause as Severity');
    expect(inc?.consequence).toContain("The filter's JQL takes the query of filter \"Open S1 incidents\" (10052), so what it returns depends on what that filter returns");
    // P2: validation gave no error for `filter = 10000` (an unknown project inside); an unknown field was not tested
    expect(inc?.consequence).toContain("whether Jira's JQL validation of this JQL reports an unknown field inside that filter was not tested");
    expect(inc?.consequence).toContain('was not tested');
    for (const i of all(r)) {
      expect(i.what).not.toContain('->');
      expect(i.consequence).not.toContain('->');
      expect(i.consequence).not.toContain("Field 'filter");
    }
    expect(inc?.evidence).toContain('filter "Open S1 incidents" (10052): project in (APPS, ITS)');
  });

  it('two hops: 10063 takes 10060, which takes 10052', () => {
    const r = impactOf(withInclusions(), QF.severity, { kind: 'delete' });
    const inc = all(r).find((i) => i.objectKind === 'filter' && i.objectId === '10063');
    expect(inc?.effect).toBe('MAY_CHANGE');
    expect(inc?.what).toBe('Filter "Wrapper" names "Severity" through filter "My unassigned S1s" (10060), which takes filter "Open S1 incidents" (10052), whose JQL names it by name in its where clause as Severity');
    expect(inc?.consequence).toContain('takes the query of filter "My unassigned S1s" (10060), which takes filter "Open S1 incidents" (10052)');
  });

  it('a board built on an including filter gets its own item under Boards', () => {
    const r = impactOf(withInclusions(), QF.severity, { kind: 'delete' });
    const board = all(r).find((i) => i.objectKind === 'board' && i.objectId === '77');
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', area: 'boards' });
    expect(board?.what).toContain('is built on filter "My unassigned S1s", which reaches "Severity" through filter "Open S1 incidents" (10052)');
    expect(board?.consequence).toContain("The board's filter takes the query of filter \"Open S1 incidents\" (10052)");
  });

  it('rename: by name inside 10052 makes the including filter MAY_CHANGE; a cf[N] row inside stays NONE', () => {
    const r = impactOf(withInclusions(), QF.severity, { kind: 'rename', newName: 'Incident severity' });
    expect(all(r).find((i) => i.objectId === '10060' && i.objectKind === 'filter')?.effect).toBe('MAY_CHANGE');
    const s = withInclusions();
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10064', subId: null, fieldId: QF.severity, form: 'ID', asWritten: 'filter = 10053 -> cf[10114]', place: 'where' });
    s.filters.push({ ...s.filters.find((f) => f.id === '10060')!, id: '10064', name: 'Takes 10053', jql: 'filter = 10053' });
    const rr = impactOf(s, QF.severity, { kind: 'rename', newName: 'Incident severity' });
    const byId = all(rr).find((i) => i.objectId === '10064' && i.objectKind === 'filter');
    // 10053 says Severity by name in its ORDER BY, so its own row is MAY_CHANGE; 10064 takes only its where cf[N] row
    // (as when 10064 has an ORDER BY of its own), which a rename leaves alone
    expect(all(rr).find((i) => i.objectId === QFILTER.byImpact && i.objectKind === 'filter')?.effect).toBe('MAY_CHANGE');
    expect(byId).toMatchObject({ effect: 'NONE', rule: 'F-02' });
    expect(byId?.consequence).toContain('name the field by cf[N], an id a rename leaves alone');
  });

  it('removeFromFieldScheme with another scheme still holding the field: the including filter is NONE', () => {
    const r = impactOf(withInclusions(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const inc = all(r).find((i) => i.objectId === '10060' && i.objectKind === 'filter');
    expect(inc?.effect).toBe('NONE');
    expect(inc?.consequence).toContain("the change leaves that filter's results as its own item says");
  });

  it('without an inclusion row the report is unchanged (no extra filter items)', () => {
    const plain = impactOf(fs(), QF.severity, { kind: 'delete' });
    expect(all(plain).filter((i) => i.consequence.includes('takes the query of'))).toEqual([]);
  });
});

describe('issue-search links on the stored-values rows', () => {
  it('linkFor issues renders /issues/?jql= with the JQL encoded', () => {
    expect(linkFor({ kind: 'issues', jql: 'project in (ITS) AND cf[10114] is EMPTY' })).toBe('/issues/?jql=project%20in%20(ITS)%20AND%20cf%5B10114%5D%20is%20EMPTY');
  });

  it('"Make required": the "without a value" row opens exactly the search the live count uses', () => {
    const s = fs();
    // the row as the page gets it (the resolver quotes the project keys in its JQL)
    const r = pageImpactOf(s, QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const row = all(r).find((i) => i.area === 'data' && i.evidence !== null && / is EMPTY$/.test(i.evidence));
    expect(row).toBeDefined();
    expect(row?.link).toBe(`/issues/?jql=${encodeURIComponent(row!.evidence!)}`);
    expect(row?.evidence).toBe(emptyValuesJql(s, QF.effortPoints, { schemeId: QS.its }));
  });

  it('removeFromFieldScheme: the "Issues in X may hold values" row opens the issues there that hold a value', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const row = all(r).find((i) => i.area === 'data');
    expect(row?.link).toBe(`/issues/?jql=${encodeURIComponent('project in (ITS) AND cf[10114] is not EMPTY')}`);
  });

  it('delete: the "Issues may hold values" row opens cf[N] is not EMPTY', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'delete' });
    const row = all(r).find((i) => i.area === 'data');
    expect(row?.link).toBe(`/issues/?jql=${encodeURIComponent('cf[10114] is not EMPTY')}`);
  });
});
