// Delete x a free-text custom field on a site that still uses field configurations: a `text ~` search that can return
// issues only from projects the field's contexts do not cover keeps its MAY_CHANGE row, but says nothing about field
// schemes. What was observed of values hidden from an earlier field scheme [E2] is field-schemes behaviour; whether
// issues outside a field's contexts hold values in it, and whether text ~ matches them, was not read or tested.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { P, quillbrookSnapshot } from '../fixtures/snapshot';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const VENDOR_NOTE = 'customfield_10400';

/** The field-configurations fixture with "Vendor note" (free-text searcher, one context on APPS) and a search on PAPI. */
function withVendorNote(): Snapshot {
  const s = quillbrookSnapshot();
  s.fields.push({
    id: VENDOR_NOTE, name: 'Vendor note', typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield', schemaType: 'string', schemaItems: null,
    searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:textsearcher', isLocked: false, lastUsedType: 'NO_INFORMATION', lastUsedAt: null,
    screensCount: 0, contextsCount: 1, description: null, clauseNames: ['cf[10400]', 'Vendor note'],
  });
  s.contexts.push({ fieldId: VENDOR_NOTE, id: '10990', name: 'Vendor note for APPS', isGlobalContext: false, isAnyIssueType: true, projectIds: [P.APPS], issueTypeIds: [] });
  s.filters.push({ id: '10095', name: 'Refund mentions in the API project', jql: 'project = PAPI AND text ~ "refund"', sharing: 'private', sharedProjectIds: [], favouritedCount: 1, subscriptionCount: 0 });
  return s;
}

describe('a text ~ search outside the field\'s contexts, on a field-configurations site', () => {
  const r = impactOf(withVendorNote(), VENDOR_NOTE, { kind: 'delete' });
  const f = all(r).find((i) => i.objectKind === 'filter' && i.objectId === '10095')!;

  it('keeps a MAY_CHANGE F-06 row naming PAPI', () => {
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['PAPI'] });
  });

  it('never speaks of field schemes or of what a clause by name matched', () => {
    for (const text of [f.what, f.consequence, f.summary]) {
      expect(text).not.toContain('field scheme');
      expect(text).not.toContain('a clause by name still matched');
      expect(text).not.toContain('hidden values');
    }
  });

  it('says the values there were not read and text ~ on them was not tested', () => {
    expect(f.what).toBe('Filter "Refund mentions in the API project" searches with text ~, which also searches "Vendor note"; its JQL can return issues from PAPI, but "Vendor note" is available in none of them (whether issues there still hold values in it was not read)');
    expect(f.consequence).toContain('; the field is not available in any project it can return issues from, and whether issues there still hold values in it, and whether text ~ matches such values, was not read or tested; issues it found only through those values may drop out of its results while the field is in the trash (not tested)');
    expect(f.summary).toBe('Its text ~ search may stop matching issues through Vendor note (not tested)');
    expect(summaryFits(f.summary)).toBe(true);
  });
});

/**
 * The field-configurations fixture with "Vendor note" (one context on APPS), an open `text ~` filter, an open by-name
 * filter and a board built on the by-name filter: each can return issues from every project, but only APPS can match
 * through the field.
 */
function withOpenSearches(): Snapshot {
  const s = withVendorNote();
  s.filters.push(
    { id: '10096', name: 'Refund mentions anywhere', jql: 'text ~ "refund"', sharing: 'private', sharedProjectIds: [], favouritedCount: 1, subscriptionCount: 0 },
    { id: '10097', name: 'Vendor notes about refunds', jql: '"Vendor note" ~ "refund"', sharing: 'private', sharedProjectIds: [], favouritedCount: 1, subscriptionCount: 0 },
  );
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10097', subId: null, fieldId: VENDOR_NOTE, form: 'NAME', asWritten: '"Vendor note"', place: 'where' });
  s.boards.push({ id: '930', name: 'Refund follow-up', type: 'kanban', filterId: '10097', projectKey: 'APPS', projectId: P.APPS, projectIds: [P.ITS, P.APPS, P.PAPI, P.PDASH], estimationFieldId: null, rankFieldId: null, quickFilters: [], subFilterJql: null });
  return s;
}

const NOT_READ = '(whether issues in other projects still hold values in it, and whether JQL matches them, was not read or tested)';

describe('open searches that only some projects can match through, on a field-configurations site', () => {
  for (const kind of ['delete', 'rename'] as const) {
    const change = kind === 'delete' ? { kind } as const : { kind, newName: 'Supplier note' } as const;
    const r = impactOf(withOpenSearches(), VENDOR_NOTE, change);
    const find = (k: string, id: string): ImpactItem | undefined => all(r).find((i) => i.objectKind === k && i.objectId === id);

    it(`${kind}: no filter or board row states the field-schemes result as fact`, () => {
      const rows = all(r).filter((i) => i.objectKind === 'filter' || i.objectKind === 'board');
      expect(rows.length).toBeGreaterThan(0);
      for (const i of rows) {
        for (const text of [i.what, i.consequence, i.summary]) {
          expect(text).not.toContain('hidden values');
          expect(text).not.toContain('which JQL still matches');
        }
      }
    });

    it(`${kind}: the by-name filter and the board on it say what was not read`, () => {
      expect(find('filter', '10097')?.what).toContain(`, but it matches only issues with a value in "Vendor note", so it can return issues from APPS, where the field is available ${NOT_READ}`);
      expect(find('board', '930')?.what).toContain(`, but the board matches only issues with a value in "Vendor note", so it can show issues from APPS, where the field is available ${NOT_READ}`);
    });
  }

  it('delete: the open text ~ filter says only APPS can match through the field, and what was not read', () => {
    const r = impactOf(withOpenSearches(), VENDOR_NOTE, { kind: 'delete' });
    const f = all(r).find((i) => i.objectKind === 'filter' && i.objectId === '10096')!;
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['APPS'] });
    expect(f.what).toBe(`Filter "Refund mentions anywhere" searches with text ~, which also searches "Vendor note"; its JQL can return issues from every project, but only issues in APPS, where "Vendor note" is available, can match through the field ${NOT_READ}`);
  });
});
