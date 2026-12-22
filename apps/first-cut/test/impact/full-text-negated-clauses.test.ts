// A negated full-text clause (`NOT text ~ x`) matches no issue: a read-only probe on the test site, 22 Dec 2026, found
// `project = APPS AND NOT text ~ "\"Accounts\""` returning none of APPS's 12 issues, though only 2 match the search itself
// (the control `project = APPS AND NOT "Affected service" ~ "\"Accounts\""` returned 10). So the delete of a free-text
// field cannot drop any issue from it, and such a text gets no full-text row. `text !~` is refused by Jira's validation
// ("The operator '!~' is not supported by the 'text' field."), so no saved text has it.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { fullTextClause } from '../../src/impact/full-text';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { pageFieldSummaries } from '../../src/resolver-deps';
import { QF, QP, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

describe('fullTextClause and negation', () => {
  it('a clause after NOT or !, or alone in a negated group, is not a full-text search', () => {
    expect(fullTextClause('NOT text ~ "card"')).toBeNull();
    expect(fullTextClause('project = ITS AND NOT text ~ "Accounts"')).toBeNull();
    expect(fullTextClause('!text ~ card')).toBeNull();
    expect(fullTextClause('project = ITS AND NOT (textFields ~ "card")')).toBeNull();
    expect(fullTextClause('NOT ((text ~ card))')).toBeNull();
    expect(fullTextClause('text !~ card')).toBeNull();
  });

  it('an even run of NOT, or a later positive clause, still counts', () => {
    expect(fullTextClause('NOT NOT text ~ card')).toBe('text');
    // a negated full-text clause beside it does not stop the other from searching: whether the query returns any issue
    // is said on the rows (dead-projects.ts onNegatedFullText), not by leaving the search out
    expect(fullTextClause('NOT text ~ card AND textFields ~ refund')).toBe('textFields');
    expect(fullTextClause('priority = High AND NOT status = Done AND text ~ card')).toBe('text');
  });
});

describe('delete of a free-text field x a negated full-text clause', () => {
  it('the filter gets no row, and the Fields page does not count it', () => {
    const s = fs();
    s.filters.push({ id: '90001', name: 'Incidents without Accounts', jql: 'project = ITS AND NOT text ~ "Accounts"', sharing: 'project', sharedProjectIds: [QP.ITS], favouritedCount: 1, subscriptionCount: 0 });
    const r = impactOf(s, QF.affectedService, { kind: 'delete' });
    expect(all(r).some((i) => i.objectId === '90001')).toBe(false);
    expect(all(r).some((i) => i.consequence.includes('full-text search'))).toBe(false);
    const base = pageFieldSummaries(fs()).fields.find((f) => f.field.id === QF.affectedService)!;
    const withNot = pageFieldSummaries(s).fields.find((f) => f.field.id === QF.affectedService)!;
    expect(withNot.counts.filters).toBe(base.counts.filters);
  });
});
