// A full-text clause inside a group that a NOT negates matches no issue, whatever else the group holds: read-only probes
// on the test site, 22 Dec 2026 (APPS has 12 issues, 2 of which `text ~ "\"Accounts\""` finds, none with priority
// Highest): `project = APPS AND NOT (text ~ "\"Accounts\"" OR priority = Highest)` returned 0 (the same group by field
// name returned 10), `NOT (text ~ ... AND priority = Highest)` returned 0 (plain logic gives 12), `NOT (text ~ ... AND
// priority != Highest)` returned 0, and `NOT (summary ~ "zzqqxxnomatch" OR text ~ ...)` returned 0. So a delete cannot
// drop any issue from such a clause: the filter gets no full-text row, and the Fields page does not count it.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { fullTextClause } from '../../src/impact/full-text';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { pageFieldSummaries } from '../../src/resolver-deps';
import { QF, QP, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

const NEGATED_GROUPS = [
  'project = APPS AND NOT (text ~ "disk" OR priority = High)',
  'project = APPS AND NOT (text ~ "disk" AND priority = High)',
  'project = APPS AND NOT (text ~ "disk" AND priority != Highest)',
  'project = APPS AND NOT (summary ~ "zzqqxxnomatch" OR text ~ "disk")',
  'project = APPS AND NOT (priority = High AND (status = Done OR textFields ~ "disk"))',
  'project = APPS AND !(text ~ "disk" OR priority = High)',
  'NOT ((text ~ "disk") OR priority = High) ORDER BY created DESC',
];

describe('fullTextClause: a clause under a negated group', () => {
  it('is not a full-text search, with an OR or an AND beside it, first or last in the group, or in a nested group', () => {
    for (const jql of NEGATED_GROUPS) expect(fullTextClause(jql), jql).toBeNull();
  });

  it('still counts after the negated group closes, under an even number of NOTs, or beside a NOT IN list', () => {
    expect(fullTextClause('NOT (priority = High OR status = Done) AND text ~ "disk"')).toBe('text');
    expect(fullTextClause('NOT NOT (text ~ "disk" OR priority = High)')).toBe('text');
    expect(fullTextClause('NOT (NOT text ~ "disk" OR priority = High)')).toBe('text');
    expect(fullTextClause('status NOT IN (Done, Closed) AND (text ~ "disk" OR priority = High)')).toBe('text');
    expect(fullTextClause('priority is not EMPTY AND textFields ~ "disk"')).toBe('textFields');
  });
});

describe('delete of a free-text field x a filter whose text ~ sits under a negated group', () => {
  function withFilters(): Snapshot {
    const s = fs();
    NEGATED_GROUPS.forEach((jql, n) => {
      s.filters.push({ id: `9100${n}`, name: `Negated search ${n + 1}`, jql, sharing: 'project', sharedProjectIds: [QP.APPS], favouritedCount: 1, subscriptionCount: 0 });
    });
    s.boards.push({ id: '910', name: 'Negated search board', type: 'kanban', filterId: '91000', projectKey: 'APPS', projectId: QP.APPS, projectIds: [QP.APPS], estimationFieldId: null, rankFieldId: null, quickFilters: [{ id: '71', name: 'Not disk', jql: 'NOT (text ~ "disk" OR priority = High)' }], subFilterJql: 'NOT (summary ~ "x" OR text ~ "disk")' });
    return s;
  }

  it('no filter, board, quick filter or sub-filter row says issues may drop out', () => {
    const r = impactOf(withFilters(), QF.affectedService, { kind: 'delete' });
    expect(all(r).filter((i) => i.objectId.startsWith('9100') || i.objectId.startsWith('910'))).toEqual([]);
    expect(all(r).some((i) => i.consequence.includes('full-text search'))).toBe(false);
  });

  it('the Fields page does not count them for any free-text field', () => {
    for (const id of [QF.affectedService, QF.rootCause]) {
      const base = pageFieldSummaries(fs()).fields.find((f) => f.field.id === id)!;
      const withNot = pageFieldSummaries(withFilters()).fields.find((f) => f.field.id === id)!;
      expect(withNot.counts.filters, id).toBe(base.counts.filters);
      expect(withNot.counts.boards, id).toBe(base.counts.boards);
    }
  });
});
