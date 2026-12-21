// Delete x a free-text custom field, for a saved full-text search (`text ~`) that can return issues only from projects
// where the field is not available. Such a search may still match issues through the field: values stored there under
// an earlier field scheme are hidden, yet a clause by name still matched such values [E2], and for a field no field
// scheme a live project uses holds, search still returned its values in the minutes watched [E3]. So every such search
// keeps a MAY_CHANGE F-06 row that says the match is only through hidden values, and the Fields page counts exactly the
// filters and boards the delete report lists for the field (src/resolver-deps.ts pageFieldSummaries).
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { pageFieldSummaries } from '../../src/resolver-deps';
import { QF, QP, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const deleteOf = (s: Snapshot, fieldId: string): ImpactReport => impactOf(s, fieldId, { kind: 'delete' });

/** The fixture with a quick search on PAPI (where neither Affected service nor Root cause is available) and a board on it. */
function withPapiSearch(): Snapshot {
  const s = fs();
  s.filters.push({ id: '90000', name: 'Accounts in the API project', jql: 'project = PAPI AND text ~ "Accounts"', sharing: 'project', sharedProjectIds: [QP.PAPI], favouritedCount: 1, subscriptionCount: 0 });
  s.boards.push({ id: '900', name: 'API accounts', type: 'kanban', filterId: '90000', projectKey: 'PAPI', projectId: QP.PAPI, projectIds: [QP.PAPI], estimationFieldId: null, rankFieldId: null, quickFilters: [], subFilterJql: null });
  return s;
}

/** The fixture with Affected service taken out of every field scheme (the crawl's claim line too), and two searches on ITS. */
function idleAffectedService(): Snapshot {
  const s = fs();
  for (const sc of s.fieldSchemes) sc.fieldIds = sc.fieldIds.filter((f) => f !== QF.affectedService);
  s.fieldSchemeItems = s.fieldSchemeItems.filter((i) => i.fieldId !== QF.affectedService);
  s.stages.fieldSchemes.warnings.push('fieldSchemes: 1 custom field is in no field scheme and is available in no company-managed project: Affected service (customfield_10116)');
  s.filters.push({ id: '10091', name: 'Checkout incidents', jql: 'project = ITS AND text ~ "checkout"', sharing: 'project', sharedProjectIds: [QP.ITS], favouritedCount: 1, subscriptionCount: 0 });
  s.filters.push({ id: '10092', name: 'Checkout by service', jql: 'project = ITS AND "Affected service" ~ "checkout"', sharing: 'project', sharedProjectIds: [QP.ITS], favouritedCount: 1, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10092', subId: null, fieldId: QF.affectedService, form: 'NAME', asWritten: '"Affected service"', place: 'where' });
  return s;
}

describe('a text ~ search on projects where the field is not available keeps its row', () => {
  it('the PAPI search and its board each get a MAY_CHANGE F-06 row on hidden values, for both free-text fields', () => {
    for (const id of [QF.affectedService, QF.rootCause]) {
      const r = deleteOf(withPapiSearch(), id);
      const filter = all(r).find((i) => i.objectKind === 'filter' && i.objectId === '90000');
      const board = all(r).find((i) => i.objectKind === 'board' && i.objectId === '900');
      expect(filter, id).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['PAPI'] });
      expect(board, id).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['PAPI'] });
      expect(filter!.consequence).toContain('can match through it only by values hidden from an earlier field scheme');
      expect(filter!.consequence).toContain('text ~ on them was not tested');
      for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
    }
  });

  it('a field no field scheme a live project uses holds: the text ~ filter gets the idle row beside the by-name one', () => {
    const r = deleteOf(idleAffectedService(), QF.affectedService);
    const byName = all(r).find((i) => i.objectId === '10092')!;
    expect(byName.consequence).toContain('search still returned the values of a field in no field scheme');
    const text = all(r).find((i) => i.objectKind === 'filter' && i.objectId === '10091')!;
    expect(text).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['ITS'] });
    expect(text.consequence).toBe('Its full-text search (text ~) also searches the values of "Affected service", as Jira\'s text clause searches every free-text custom field (a read-only probe found issues that matched only through such a field); no field scheme a live project uses holds the field, so its values are already hidden in every project, yet search still returned the values of a field in no field scheme in the minutes watched; issues it found only through those values may drop out of its results while the field is in the trash (not tested for a field in no field scheme)');
    expect(text.summary).toBe('Its text ~ search may stop matching hidden values of Affected service (not tested)');
  });
});

describe('the Fields page counts the full-text filters and boards the delete report lists', () => {
  const reportIds = (r: ImpactReport): { filters: string[]; boards: string[] } => {
    const rows = all(r).filter((i) => i.rule === 'F-06' && i.consequence.includes('full-text search'));
    return {
      filters: rows.filter((i) => i.objectKind === 'filter').map((i) => i.objectId).sort(),
      // a quick filter's item is on its board ('<board>/<quick>')
      boards: [...new Set(rows.filter((i) => i.objectKind === 'board' || i.objectKind === 'quickFilter').map((i) => i.objectId.split('/')[0]!))].sort(),
    };
  };

  it('a `project = <project without the field> AND text ~` filter and its board: counted once each, and listed', () => {
    const s = withPapiSearch();
    const page = pageFieldSummaries(s).fields;
    for (const id of [QF.affectedService, QF.rootCause]) {
      const summary = page.find((f) => f.field.id === id)!;
      const listed = reportIds(deleteOf(s, id));
      expect(listed.filters, id).toEqual(['90000']);
      expect(listed.boards, id).toEqual(['900']);
      // the base fixture has no other filter or board that names these fields
      expect(summary.counts.filters, id).toBe(listed.filters.length);
      expect(summary.counts.boards, id).toBe(listed.boards.length);
    }
  });

  it('an idle free-text field: both filters counted, both listed', () => {
    const s = idleAffectedService();
    const summary = pageFieldSummaries(s).fields.find((f) => f.field.id === QF.affectedService)!;
    const r = deleteOf(s, QF.affectedService);
    expect(summary.counts.filters).toBe(2);
    expect(['10091', '10092'].every((id) => all(r).some((i) => i.objectKind === 'filter' && i.objectId === id))).toBe(true);
  });
});
