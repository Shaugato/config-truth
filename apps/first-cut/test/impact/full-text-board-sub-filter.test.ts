// Delete x a free-text custom field, for a board whose filter and sub-filter both search with a full-text clause: the
// board gets one row that says both searches once ("Its filter's and its sub-filter's full-text searches ..."), not the
// same long sentence twice. A board whose only full-text search is its sub-filter opens on the sub-filter.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const boardItem = (r: ImpactReport, id: string): ImpactItem[] => all(r).filter((i) => i.objectKind === 'board' && i.objectId === id);

function withBoard(subFilterJql: string | null, filterJql = 'project = APPS AND text ~ "Accounts"'): Snapshot {
  const s = fs();
  s.filters.push({ id: '90002', name: 'Accounts in Apps', jql: filterJql, sharing: 'project', sharedProjectIds: [QP.APPS], favouritedCount: 1, subscriptionCount: 0 });
  s.boards.push({ id: '901', name: 'Accounts work', type: 'kanban', filterId: '90002', projectKey: 'APPS', projectId: QP.APPS, projectIds: [QP.APPS], estimationFieldId: null, rankFieldId: null, quickFilters: [], subFilterJql });
  return s;
}

describe('a board whose filter and sub-filter both search with text ~', () => {
  it('gets one item whose consequence says the full-text sentence once, for both searches', () => {
    const r = impactOf(withBoard('text ~ "x"'), QF.affectedService, { kind: 'delete' });
    const items = boardItem(r, '901');
    expect(items).toHaveLength(1);
    const b = items[0]!;
    expect(b).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', area: 'boards', projectKeys: ['APPS'] });
    expect(b.consequence).toBe('Its filter\'s and its sub-filter\'s full-text searches (text ~) also search the values of "Affected service", as Jira\'s text clause searches every free-text custom field (a read-only probe found issues that matched only through such a field); issues the board showed only through those values may drop out of it while the field is in the trash (not tested: a clause by name on a field in the trash matched nothing)');
    expect(b.consequence.split('also search').length).toBe(2);
    expect(b.what).toBe('Board "Accounts work" is built on filter "Accounts in Apps", which searches with text ~; its sub-filter searches with text ~, which also searches "Affected service"');
    expect(b.evidence).toBe('project = APPS AND text ~ "Accounts"; text ~ "x"');
    expect(summaryFits(b.summary)).toBe(true);
    expect(b.summary).toBe('Both its text ~ searches may stop matching issues through Affected service (not tested)');
  });

  it('two different clauses are both named, once', () => {
    const b = boardItem(impactOf(withBoard('textFields ~ "x"'), QF.affectedService, { kind: 'delete' }), '901')[0]!;
    expect(b.consequence).toMatch(/^Its filter's and its sub-filter's full-text searches \(text ~ and textFields ~\) also search the values of "Affected service", as Jira's text and textFields clauses search every free-text custom field/);
    expect(summaryFits(b.summary)).toBe(true);
  });

  it('a board whose sub-filter alone searches with text ~ opens on the sub-filter', () => {
    const b = boardItem(impactOf(withBoard('text ~ "x"', 'project = APPS ORDER BY created DESC'), QF.affectedService, { kind: 'delete' }), '901')[0]!;
    expect(b.consequence).toMatch(/^Its sub-filter's full-text search \(text ~\) also searches the values of "Affected service"/);
    expect(b.summary).toBe("Its sub-filter's text ~ search may stop matching issues through the field (not tested)");
  });

  it('a board whose filter alone searches with text ~ opens on the filter, as before', () => {
    const b = boardItem(impactOf(withBoard(null), QF.affectedService, { kind: 'delete' }), '901')[0]!;
    expect(b.consequence).toMatch(/^Its filter's full-text search \(text ~\) also searches the values of "Affected service"/);
  });
});
