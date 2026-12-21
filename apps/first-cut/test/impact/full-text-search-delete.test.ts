// Delete x a free-text custom field (Jira's free-text searcher) and the saved searches that use a full-text clause
// (`text ~ "..."`, `textFields ~ "..."`). Jira's `text` clause also searches every free-text custom field: a read-only
// probe on the test site, 22 Dec 2026, found `text ~ "\"Accounts\""` returning two issues whose only match was their
// Affected service value. The crawl records no field reference for `text`, so the engine reads the stored JQL: each
// filter, quick filter and sub-filter that writes such a clause, and each board built on such a filter, gets one
// MAY_CHANGE F-06 row on delete (what `text ~` does with a field in the trash was not tested). Rename, scheme removal and
// other field types get none.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { fullTextClause, fullTextMayBeIncluded } from '../../src/impact/full-text';
import { FULL_TEXT_INCLUDED_LINE } from '../../src/impact/text';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const SEARCH = '10091';
const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

/** The fixture with a saved full-text search on ITS, used as the incident board's filter, and a quick filter that writes one. */
function withFullText(): Snapshot {
  const s = fs();
  s.filters.push({ id: SEARCH, name: 'Checkout incidents', jql: 'project = ITS AND text ~ "checkout" ORDER BY created DESC', sharing: 'project', sharedProjectIds: [QP.ITS], favouritedCount: 1, subscriptionCount: 0 });
  const board = s.boards.find((b) => b.id === QBOARD.incident)!;
  board.filterId = SEARCH;
  board.quickFilters.push({ id: '60', name: 'Mentions refunds', jql: 'textFields ~ "refund"' });
  return s;
}

describe('fullTextClause', () => {
  it('finds a where clause on text or textFields, as written', () => {
    expect(fullTextClause('project = ITS AND text ~ "card"')).toBe('text');
    expect(fullTextClause('(textFields ~ "card" OR priority = High)')).toBe('textFields');
    expect(fullTextClause('TEXT ~ card')).toBe('TEXT');
  });

  it('ignores a value that reads "text", other clauses, and ORDER BY', () => {
    expect(fullTextClause('summary ~ text')).toBeNull();
    expect(fullTextClause('summary ~ "severity" ORDER BY created DESC')).toBeNull();
    expect(fullTextClause('"Affected service" ~ "checkout"')).toBeNull();
    expect(fullTextClause('')).toBeNull();
    expect(fullTextClause(null)).toBeNull();
  });
});

describe('delete of a free-text field x full-text searches', () => {
  const r = impactOf(withFullText(), QF.affectedService, { kind: 'delete' });

  it('the filter that writes text ~ gets a MAY_CHANGE F-06 row that says what was not tested', () => {
    const f = all(r).find((i) => i.objectKind === 'filter' && i.objectId === SEARCH)!;
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', area: 'jql' });
    // the notes on the projects it reaches follow the row's own sentence, as on every JQL row
    expect(f.what).toBe('Filter "Checkout incidents" searches with text ~, which also searches "Affected service"; a board built on it is located in APPS, outside the project its JQL names, so the row names it too');
    expect(f.consequence).toContain('Its full-text search (text ~) also searches the values of "Affected service"');
    expect(f.consequence).toContain('issues it found only through those values may drop out of its results while the field is in the trash (not tested');
    expect(f.summary).toBe('Its text ~ search may stop matching issues through Affected service (not tested)');
    expect(f.projectKeys).toContain('ITS');
  });

  it('the board built on it, and the quick filter that writes textFields ~, get rows too', () => {
    const board = all(r).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.incident)!;
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', area: 'boards' });
    expect(board.consequence).toContain("Its filter's full-text search (text ~)");
    const quick = all(r).find((i) => i.objectKind === 'quickFilter' && i.objectId === `${QBOARD.incident}/60`)!;
    expect(quick).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06' });
    expect(quick.summary).toBe('Its textFields ~ search may stop matching issues through Affected service (not tested)');
  });

  it('nothing is counted as broken by these rows, and every summary fits', () => {
    expect(all(r).filter((i) => i.consequence.includes('full-text search') && i.effect === 'BREAKS')).toEqual([]);
    for (const i of all(r)) expect(summaryFits(i.summary)).toBe(true);
  });

  it('a field that is not free-text gets no full-text row (Severity, a select list)', () => {
    const sev = impactOf(withFullText(), QF.severity, { kind: 'delete' });
    expect(all(sev).some((i) => i.objectId === SEARCH)).toBe(false);
  });

  it('rename and removal from a field scheme give no full-text row', () => {
    const rename = impactOf(withFullText(), QF.affectedService, { kind: 'rename', newName: 'Service touched' });
    expect(all(rename).some((i) => i.objectId === SEARCH)).toBe(false);
    const removal = impactOf(withFullText(), QF.affectedService, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    expect(all(removal).some((i) => i.objectId === SEARCH)).toBe(false);
  });

  it('the seeded decoy (summary ~ "severity") is never a full-text search', () => {
    const plain = impactOf(fs(), QF.affectedService, { kind: 'delete' });
    expect(all(plain).some((i) => i.objectId === QFILTER.decoy)).toBe(false);
  });
});

describe('Not covered: full-text searches taken through a saved-filter clause', () => {
  it('listed on the delete of a free-text field when some JQL takes another filter and a filter writes text ~', () => {
    const s = withFullText();
    s.filters.push({ id: '10092', name: 'Checkout incidents this week', jql: `filter = ${SEARCH} AND created >= -7d`, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
    expect(fullTextMayBeIncluded(s)).toBe(true);
    expect(impactOf(s, QF.affectedService, { kind: 'delete' }).notCovered).toContain(FULL_TEXT_INCLUDED_LINE);
    expect(impactOf(s, QF.severity, { kind: 'delete' }).notCovered).not.toContain(FULL_TEXT_INCLUDED_LINE);
    expect(impactOf(s, QF.affectedService, { kind: 'rename', newName: 'Service touched' }).notCovered).not.toContain(FULL_TEXT_INCLUDED_LINE);
  });

  it('left out when no JQL takes another filter', () => {
    expect(fullTextMayBeIncluded(withFullText())).toBe(false);
    expect(impactOf(withFullText(), QF.affectedService, { kind: 'delete' }).notCovered).not.toContain(FULL_TEXT_INCLUDED_LINE);
  });
});
