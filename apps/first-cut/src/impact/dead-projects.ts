// A JQL text whose project clause names only projects the app knows nothing of (jql-scope.ts deadProjectClause): Jira
// keeps a saved filter when its project is deleted, so an old site holds many such texts, and they already fail
// validation and return no issues. Every change's row for such a text (a filter, a quick filter, or a board on one) is
// said as holding only if those projects are live: nothing changes if they were deleted. A text whose where clause holds
// a negated full-text clause in a shape that empties the query (`project = APPS AND NOT text ~ x`; full-text-clauses.ts
// fullTextClausesIn) returned no issue at all on the test site, so every change's row for it says it may already return
// none (onNegatedFullText).
import type { SnapshotIndex } from './index';
import type { ImpactItem } from './types';
import { deadProjectClause, type DeadProjectClause } from './jql-scope';
import { BOARD_SHOWS_NONE_CLAUSES, clausesOf, lowerFirst } from './dependents';
import { fit, lowerLead } from './summary';
import { DEAD_PROJECTS_LEAD, anyKeyShaped } from './verdicts';
import { fullTextClausesIn } from './full-text-clauses';

interface DeadText {
  dead: DeadProjectClause;
  /** 'the filter', 'the quick filter', "the board's filter", "the board's sub-filter" */
  whose: string;
  /** 'it returns' or 'the board shows' */
  shows: string;
}

function deadIn(ix: SnapshotIndex, jql: string | null | undefined): DeadProjectClause | null {
  return jql === null || jql === undefined || jql.trim() === '' ? null : deadProjectClause(ix, jql);
}

/** A board shows nothing when its filter or its sub-filter returns nothing (they are AND-ed). */
function boardDead(ix: SnapshotIndex, boardId: string): DeadText | null {
  const board = ix.boardsById.get(boardId);
  if (!board) return null;
  const filter = board.filterId === null ? undefined : ix.filtersById.get(board.filterId);
  const byFilter = deadIn(ix, filter?.jql);
  if (byFilter !== null) return { dead: byFilter, whose: "the board's filter", shows: 'the board shows' };
  const bySub = deadIn(ix, board.subFilterJql);
  return bySub === null ? null : { dead: bySub, whose: "the board's sub-filter", shows: 'the board shows' };
}

/** The dead project clause of the JQL an item's object runs, or null. */
export function deadTextOf(ix: SnapshotIndex, item: Pick<ImpactItem, 'objectKind' | 'objectId'>): DeadText | null {
  if (item.objectKind === 'filter') {
    const dead = deadIn(ix, ix.filtersById.get(item.objectId)?.jql);
    return dead === null ? null : { dead, whose: 'the filter', shows: 'it returns' };
  }
  if (item.objectKind === 'quickFilter') {
    const at = item.objectId.indexOf('/');
    const boardId = at < 0 ? item.objectId : item.objectId.slice(0, at);
    const quickId = at < 0 ? '' : item.objectId.slice(at + 1);
    const quick = ix.boardsById.get(boardId)?.quickFilters.find((f) => f.id === quickId);
    const dead = deadIn(ix, quick?.jql);
    if (dead !== null) return { dead, whose: 'the quick filter', shows: 'it returns' };
    return boardDead(ix, boardId);
  }
  if (item.objectKind === 'board') return boardDead(ix, item.objectId);
  return null;
}

interface NegatedText {
  /** the negated full-text clause as written: 'text', 'textFields' */
  clause: string;
  /** 'the filter', 'the quick filter', "the board's filter", "the board's sub-filter" */
  whose: string;
  /** 'it returns', 'it matches' or 'the board shows' */
  shows: string;
}

/**
 * The negated full-text clause that empties the query an item's object runs (full-text-clauses.ts fullTextClausesIn),
 * or null. A board runs its filter and its sub-filter AND-ed, and a quick filter runs AND-ed with both, so a clause
 * that is only an operand of one text's top-level OR still empties the query once another text is AND-ed to it (a
 * read-only probe on the test site, 22 Dec 2026: board 42's issue list with the extra JQL `NOT text ~ "zzqqx" OR
 * project = APPS` held none of the 2 APPS issues it shows with `project = APPS`). A quick filter names its own clause
 * first, then its board's.
 */
function negatedTextOf(ix: SnapshotIndex, item: Pick<ImpactItem, 'objectKind' | 'objectId'>): NegatedText | null {
  const texts: { jql: string | null | undefined; whose: string; shows: string }[] = [];
  let boardId: string | null = null;
  if (item.objectKind === 'filter') texts.push({ jql: ix.filtersById.get(item.objectId)?.jql, whose: 'the filter', shows: 'it returns' });
  else if (item.objectKind === 'quickFilter') {
    const at = item.objectId.indexOf('/');
    boardId = at < 0 ? item.objectId : item.objectId.slice(0, at);
    const quickId = at < 0 ? '' : item.objectId.slice(at + 1);
    texts.push({ jql: ix.boardsById.get(boardId)?.quickFilters.find((f) => f.id === quickId)?.jql, whose: 'the quick filter', shows: 'it matches' });
  } else if (item.objectKind === 'board') boardId = item.objectId;
  else return null;
  if (boardId !== null) {
    const board = ix.boardsById.get(boardId);
    if (!board) return null;
    const filter = board.filterId === null ? undefined : ix.filtersById.get(board.filterId);
    texts.push({ jql: filter?.jql, whose: "the board's filter", shows: 'the board shows' }, { jql: board.subFilterJql, whose: "the board's sub-filter", shows: 'the board shows' });
  }
  const found = fullTextClausesIn(texts.map((t) => t.jql)).find((s) => s.negated !== null);
  const text = found === undefined ? undefined : texts[found.at];
  return found?.negated == null || text === undefined ? null : { clause: found.negated, whose: text.whose, shows: text.shows };
}

/** A row onNegatedFullText rewrote, with what onDeadProjects needs to word a summary for both readings at once. */
interface NegatedRow {
  item: ImpactItem;
  /** whether the row kept BREAKS for its own validation error (a filter or quick filter row, or a board row whose BREAKS is not an empty board) */
  kept: boolean;
  /** 'it returns any issues', 'it matches any issues' or 'the board shows any issues' */
  any: string;
  /** the negated full-text clause as written: 'text', 'textFields' */
  clause: string;
}

/**
 * A JQL row for a text whose where clause holds a negated full-text clause that empties the query
 * (full-text-clauses.ts fullTextClausesIn: `project = APPS AND NOT text ~ x`, `Severity is not EMPTY AND NOT text ~ x`):
 * read-only probes on the test site, 22 Dec 2026, found Jira's search returning no issue at all for such a query, but no
 * issue there held a description, so whether a site whose issues do hold one behaves the same was not tested. A filter
 * or quick filter row that BREAKS says Jira's validation fails after the change, which happens whatever the search
 * returns: it stays BREAKS, and the row adds that the query may already return no issues. That is decided by what the
 * row's BREAKS rests on, not by which text holds the clause: a quick filter whose own JQL fails validation stays BREAKS
 * when the clause sits in its board's filter too, and so does a board row whose BREAKS is its filter's or sub-filter's
 * validation error (rename's F-01: "... then it may show none"). A board's BREAKS row that rests on an empty board
 * (delete's "so the board shows none", BOARD_SHOWS_NONE_CLAUSES) and every MAY_CHANGE row becomes MAY_CHANGE, said as
 * holding only if the query returns issues at all; when such a row opens on a validation error ("Jira's JQL validation
 * reports ..."), that opening is said before the condition, since it holds whatever the search returns. Null for any
 * other row, and when the text holds no such clause.
 */
function onNegatedFullText(ix: SnapshotIndex, item: ImpactItem): NegatedRow | null {
  const found = negatedTextOf(ix, item);
  // a NONE or COSMETIC row claims no change in what the query returns: it is left to the dead-project reading
  if (found === null || (item.effect !== 'BREAKS' && item.effect !== 'MAY_CHANGE')) return null;
  const { clause, whose, shows } = found;
  const board = shows === 'the board shows';
  const none = board ? 'show no issues' : shows === 'it matches' ? 'match no issues' : 'return no issues';
  const who = board ? 'the board' : 'it';
  const seen = `the where clause of ${whose} holds a negated full-text clause (NOT ${clause} ~) in a shape for which Jira's search returned no issues in read-only probes (22 Dec 2026, on a site where no issue held a description; not tested where issues hold one)`;
  const boardRow = item.objectKind === 'board';
  // a board row whose BREAKS is an empty board (delete by name, or a filter that matches only empty values) rests on
  // what the search returns; rename's board row rests on its filter's validation error, as a filter row does
  const emptyBoard = boardRow && clausesOf(item.consequence).some((c) => BOARD_SHOWS_NONE_CLAUSES.includes(lowerFirst(c)));
  if (item.effect === 'BREAKS' && !emptyBoard && /validation/i.test(item.consequence)) {
    const quick = item.objectKind === 'quickFilter';
    const own = boardRow ? 'show no issues' : quick ? 'match no issues' : 'return no issues';
    const subject = boardRow ? 'the board' : 'it';
    // the clause in the board's filter or sub-filter: the board shows nothing, so neither does a quick filter on it
    const already = boardRow ? `the board may ${none}` : board ? `the board, and so the quick filter on it, may ${none}` : `it may ${none}`;
    const error = !boardRow && board ? "the quick filter's validation error" : 'the validation error';
    const consequence = `${item.consequence}; ${seen}, so ${already} before this change already, but ${error} is new either way`;
    const lead = boardRow ? 'Its JQL stops validating' : 'JQL stops validating';
    const summary = fit(`${lead}, ${subject} may already ${own} (NOT ${clause} ~)`, `${lead}, ${subject} may already ${own}`);
    return { item: { ...item, consequence, summary }, kept: true, any: '', clause };
  }
  const any = board ? 'the board shows any issues' : shows === 'it matches' ? 'it matches any issues' : 'it returns any issues';
  // an opening that quotes Jira's validation error holds whatever the search returns: said before the condition
  const [first = '', ...rest] = clausesOf(item.consequence);
  const quotesError = rest.length > 0 && VALIDATION_REPORTS_RE.test(first);
  const branch = `${upperFirst(seen)}, so ${who} may ${none} before and after this change; if ${any}: ${lowerFirst(quotesError ? rest.join('; ') : item.consequence)}`;
  const consequence = quotesError ? `${first}; ${lowerFirst(branch)}` : branch;
  // a summary that says the JQL stops validating is not put under the condition either
  const stops = `${boardRow ? 'Its JQL' : 'JQL'} ${/validation likely reports/i.test(first) ? 'may stop' : 'stops'} validating`;
  const summary = quotesError
    ? fit(...(/validat/i.test(item.summary) ? [] : [`If ${any} despite NOT ${clause} ~: ${lowerLead(item.summary)}`]), `${stops}, ${who} may already ${none} (NOT ${clause} ~)`, `${stops}, ${who} may already ${none}`)
    : fit(`If ${any} despite NOT ${clause} ~: ${lowerLead(item.summary)}`, `May change only if ${any} despite NOT ${clause} ~`, 'May change only if its JQL returns any issues');
  return { item: { ...item, effect: 'MAY_CHANGE', consequence, summary }, kept: false, any, clause };
}

/** An opening that quotes Jira's validation error ("Jira's JQL validation reports ...", "... likely reports ..."). */
const VALIDATION_REPORTS_RE = /\bvalidation (?:likely )?reports\b/i;

const upperFirst = (s: string): string => `${s.charAt(0).toUpperCase()}${s.slice(1)}`;

/**
 * A JQL row (a filter, quick filter or sub-filter row, or a board built on a filter) for a text whose project clause
 * names only projects the app knows nothing of: the row's own sentence, said as holding only if those projects are
 * live (DEAD_PROJECTS_LEAD); BREAKS becomes MAY_CHANGE (if they were deleted nothing changes), other effects stay.
 * A row for a text whose query a negated full-text clause may empty is said so (onNegatedFullText); when its projects
 * may also be gone, that note sits inside the "if they are live" branch and the row is MAY_CHANGE, as for any other
 * dead-project text (the negated clause can only make the query return fewer issues). Any other row is returned as it
 * is.
 */
export function onDeadProjects(ix: SnapshotIndex, item: ImpactItem): ImpactItem {
  // a text whose query a negated full-text clause may empty is said so whether or not its projects are live
  const negated = onNegatedFullText(ix, item);
  const found = deadTextOf(ix, item);
  if (found === null) return negated?.item ?? item;
  const inner = negated?.item ?? item;
  const { dead, whose, shows } = found;
  const one = dead.values.length === 1;
  const list = dead.values.length <= 1 ? (dead.values[0] ?? '') : `${dead.values.slice(0, -1).join(', ')} and ${dead.values[dead.values.length - 1]}`;
  const is = one ? 'is' : 'are';
  const effect = inner.effect === 'BREAKS' ? 'MAY_CHANGE' : inner.effect;
  const consequence = `${DEAD_PROJECTS_LEAD(dead.values, dead.clause, whose, shows)}, ${lowerFirst(inner.consequence)}`;
  // a key-shaped value may be a former key of a project the app can see (DEAD_PROJECTS_LEAD), so its summary only says
  // the app does not know the key; "no project the app can see matches" is kept for numeric ids
  const unknownTo = anyKeyShaped(dead.values) ? `${one ? 'a key' : 'keys'} the app does not know` : 'which no project the app can see matches';
  // a row the negated clause made conditional already: both conditions are named, not nested in one another's words
  const both = negated !== null && !negated.kept
    ? [`May change only if ${list} ${is} live and ${negated.any} despite NOT ${negated.clause} ~`, `May change only if ${list} ${is} live and its JQL returns any issues`]
    : [];
  const summary = effect === 'NONE'
    ? fit(`Not affected: its JQL names only ${list}, ${unknownTo}`, `Not affected: its JQL names only ${list}`, 'Not affected: its JQL names only projects the app does not know')
    : effect === 'COSMETIC'
      ? fit(`${inner.summary}, if ${list} ${is} live`, `A visible change only if ${list} ${is} live`, 'A visible change only if the projects its JQL names are live')
      : fit(...both, `If ${list} ${is} live: ${lowerLead(inner.summary)}`, `May change only if ${list} ${is} live, which the app cannot tell`, 'May change only if the projects its JQL names are live');
  return { ...inner, effect, consequence, summary };
}
