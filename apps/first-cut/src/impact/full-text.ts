// Full-text search clauses (`text ~ "..."`, `textFields ~ "..."`) and the free-text custom fields they also search.
// The crawl takes `text` and `textFields` for JQL's own clauses (src/crawl/jql-refs.ts JQL_OWN_CLAUSES), so a JQL text
// that searches with them records no reference to any custom field. Yet Jira's `text` clause also searches every custom
// field with the free-text searcher: a read-only probe on the test site, 22 Dec 2026, found `text ~ "\"Accounts\""`
// returning two issues whose only match was their "Affected service" value (a single-line text field; summary,
// description, comment and environment matched none, and `text ~ ... AND NOT "Affected service" ~ ...` returned none).
// So deleting such a field may drop issues out of those searches: a clause by name on a field in the trash matched
// nothing [E4], but what `text ~` does with a field in the trash was not tested. Rename and removal from a field scheme
// are not expected to change it (no name is involved, and values stay searchable after a field leaves a scheme [E2]),
// so only delete gets these rows. Read from the stored JQL here, as the record of references is a fixed contract.
import { FILTER_CLAUSES, tokeniseJql, type JqlToken } from '../crawl/jql-refs';
import type { BoardRec, FieldRec, FilterRec, JqlFieldRef, Snapshot } from '../model/types';
import {
  boardLocationOut, boardReachIds, boardShownIds, boardSubject, filterBeyondIds, filterBeyondNotes, filterProjectIds, jqlSourceSubject, listKeys, otherProjectsValuesNote, q, reachKeys, unresolvedProjectsNote, unrecordedProject, verdict, type JqlSource, type Subject,
} from './dependents';
import { onDeadProjects } from './dead-projects';
import { isAvailable, type SnapshotIndex } from './index';
import { fieldsUnknownToJql, idleUnseenDoubt, jqlCoverIds, maybeLiveProjectValues } from './jql-scope';
import { fit, keyList, named } from './summary';
import type { ImpactItem } from './types';
import { IDLE_UNSEEN_DOUBT } from './verdicts';

/** Jira's free-text searcher: the custom fields `text ~` also searches (single-line and paragraph text fields). */
export const FREE_TEXT_SEARCHER = 'com.atlassian.jira.plugin.system.customfieldtypes:textsearcher';

/** Whether `text ~` also searches the field's values. */
export function isFreeTextField(field: FieldRec): boolean {
  return field.searcherKey === FREE_TEXT_SEARCHER;
}

export { fullTextClause, negatedFullText } from './full-text-clauses';
import { fullTextClause } from './full-text-clauses';

/** Where the search sits: a filter, a board's quick filter or sub-filter, a board built on a filter, or both of a board's. */
type Where = 'filter' | 'quick' | 'sub' | 'board' | 'both';

/**
 * Whether issues can match the search through the field (narrowed): 'held' where it is, or may be, available; 'hidden'
 * when, on a site that runs field schemes, it is available in none of the projects the text can return issues from, so
 * only values hidden there from an earlier field scheme can match [E2]; 'outside' the same on any other site (field
 * configurations, or a field model the crawl could not tell), where nothing was read or tested about values outside
 * where the field is available; 'idle' when no field scheme a live project uses holds the field (fieldsUnknownToJql),
 * so every value it holds is hidden.
 */
type Reach = 'held' | 'hidden' | 'outside' | 'idle';

const WHOSE: Record<Where, string> = { filter: 'Its', quick: 'Its', sub: "Its sub-filter's", board: "Its filter's", both: "Its filter's and its sub-filter's" };
const SUMMARY_WHOSE: Record<Where, string> = { filter: 'Its', quick: 'Its', sub: "Its sub-filter's", board: "Its filter's", both: 'Both its' };

/** What the rows say, by where the search sits and how issues can match it through the field (Reach). */
function sentence(clauses: readonly string[], field: string, where: Where, reach: Reach, doubt: boolean): string {
  const board = where !== 'filter' && where !== 'quick';
  const lose = board ? 'issues the board showed only through those values may drop out of it'
    : 'issues it found only through those values may drop out of its results';
  const both = where === 'both';
  const names = [...new Set(clauses)];
  const ops = names.map((c) => `${c} ~`).join(' and ');
  const jira = names.length > 1 ? `Jira's ${names.join(' and ')} clauses search` : `Jira's ${names[0] ?? 'text'} clause searches`;
  const open = `${WHOSE[where]} full-text ${both ? 'searches' : 'search'} (${ops}) also ${both ? 'search' : 'searches'} the values of ${q(field)}, as ${jira} every free-text custom field (a read-only probe found issues that matched only through such a field)`;
  if (reach === 'idle') {
    const text = `${open}; no field scheme a live project uses holds the field, so its values are already hidden in every project, yet search still returned the values of a field in no field scheme in the minutes watched; ${lose} while the field is in the trash (not tested for a field in no field scheme)`;
    return doubt ? `${text}; ${IDLE_UNSEEN_DOUBT}` : text;
  }
  if (reach === 'hidden') {
    const from = board ? 'the board can show issues from' : 'it can return issues from';
    return `${open}; the field is not available in any project ${from}, so issues there can match through it only by values hidden from an earlier field scheme (a clause by name still matched such values; text ~ on them was not tested); ${lose} while the field is in the trash (not tested)`;
  }
  if (reach === 'outside') {
    const from = board ? 'the board can show issues from' : 'it can return issues from';
    return `${open}; the field is not available in any project ${from}, and whether issues there still hold values in it, and whether text ~ matches such values, was not read or tested; ${lose} while the field is in the trash (not tested)`;
  }
  return `${open}; ${lose} while the field is in the trash (not tested: a clause by name on a field in the trash matched nothing)`;
}

function summaryOf(clauses: readonly string[], field: string, where: Where, reach: Reach, doubt: boolean): string {
  const lead = SUMMARY_WHOSE[where];
  const names = [...new Set(clauses)];
  const label = names.length === 1 ? `${names[0] ?? 'text'} ~` : 'full-text';
  const search = where === 'both' ? `${label} searches` : `${label} search`;
  const hidden = reach === 'hidden' || (reach === 'idle' && !doubt);
  const through = hidden ? 'hidden values of' : 'issues through';
  return fit(...named(field, (f) => `${lead} ${search} may stop matching ${through} ${f} (not tested)`),
    `${lead} ${search} may stop matching ${through} this field (not tested)`,
    `${lead} ${search} may stop matching ${hidden ? 'hidden values' : 'issues'} (not tested)`);
}

/** A JqlSource for a text that writes no reference to the field: jqlSourceSubject needs one row to say what it is. */
function sourceOf(sourceKind: JqlFieldRef['sourceKind'], sourceId: string, subId: string | null, field: FieldRec, clause: string): JqlSource {
  return { sourceKind, sourceId, subId, refs: [{ sourceKind, sourceId, subId, fieldId: field.id, form: 'NAME', asWritten: clause, place: 'where' }] };
}

/**
 * The projects among `cover` (those a JQL text or board can return issues from) where issues can hold a value in the
 * field: where it is available, or may be (availabilityIn 'unknown'), and any project the app did not record (whether
 * it has the field is not known). A full-text search matches an issue through the field when the issue holds a value in
 * it: a read-only probe on the test site, 22 Dec 2026, found `project = PAPI AND text ~ "\"Accounts\""` returning none
 * in a project whose field scheme does not hold "Affected service" (and never did), while the same search returned two
 * issues in a project whose scheme does.
 */
function mayHoldIn(ix: SnapshotIndex, field: FieldRec, cover: readonly string[]): { held: string[]; unsure: boolean } {
  const avail = (p: string): boolean | 'unknown' => (ix.projectsById.has(p) ? isAvailable(ix.availabilityIn(field.id, p)) : 'unknown');
  const held = cover.filter((p) => avail(p) !== false);
  return { held, unsure: held.some((p) => avail(p) === 'unknown') };
}

/** Whose row it is: a filter's, or one on a board (the board itself, its quick filter or its sub-filter). */
type Who = { kind: 'filter'; filter: FilterRec } | { kind: 'board'; board: BoardRec };

/**
 * The projects among `ids` the row names whether or not issues there can match through the field, and why, as every
 * other JQL row names them: those a filter is shared with, and the location of a board built on it or the projects such
 * a board's sub-filter names (filterBeyondIds, filterBeyondNotes); a board's own location. Only recorded projects
 * outside `named` (those the row already names).
 */
function beyond(ix: SnapshotIndex, who: Who, ids: readonly string[], named: readonly string[]): { ids: string[]; notes: string[] } {
  const keep = (p: string): boolean => !named.includes(p) && ix.projectsById.has(p);
  if (who.kind === 'filter') {
    const extra = filterBeyondIds(ix, who.filter, ids).filter(keep);
    return { ids: extra, notes: filterBeyondNotes(ix, who.filter, extra) };
  }
  const loc = who.board.projectId;
  if (loc === null || !ids.includes(loc) || !keep(loc)) return { ids: [], notes: [] };
  const key = ix.projectKey(loc);
  return { ids: [loc], notes: [`the board is located in ${key}, so the row names ${key} too`] };
}

/**
 * The row's subject, and how issues can match the search through the field (Reach). Narrowed to the projects where
 * issues can hold a visible value in the field (mayHoldIn) when that leaves some of `cover` (the projects the text or
 * board can return issues from) out: it then names those, any project among `ids` (the projects the row would name)
 * the app did not record, which reachKeys notes, and the projects it names for another reason, with the same notes as
 * every other JQL row (beyond: shares, a board's location). `subject` as it is, with every note on the projects it
 * reaches, when none is left out or the cover is not known, and for a field no field scheme a live project uses holds
 * ('idle': its values are hidden everywhere). When the field is available in none of the cover's projects, the row
 * stays and names the cover's projects (and any project the app did not record that it reaches and that may be live:
 * one known not to be live, which reachKeys drops, never decides the row): on a site that runs field schemes ('hidden'), values stored there under an
 * earlier field scheme are hidden, yet a clause by name still matched such values [E2], so the search may still match
 * issues through them; on any other site ('outside'), nothing was read or tested about such values, and the row says so.
 * When only some are left out, the note on the others is the same per site (otherProjectsValuesNote).
 * `texts`: the JQL texts the cover comes from (AND-ed). When a project clause among them also names a value no project
 * the app can see answers to that may be a live project the app cannot browse (`project in (OLDPROJ, APPS)`:
 * jql-scope.ts maybeLiveProjectValues), the cover leaves that project out and the field may be available there, so a
 * cover without the field never gives the 'hidden' or 'outside' row: the row stays 'held', as for an unknown cover.
 */
function narrowed(ix: SnapshotIndex, field: FieldRec, subject: Subject, own: string, ids: readonly string[], cover: readonly string[] | null, who: Who, texts: readonly (string | null | undefined)[]): { subject: Subject; reach: Reach } {
  if (fieldsUnknownToJql(ix)?.has(field.id) === true) return { subject, reach: 'idle' };
  if (cover === null) return { subject, reach: 'held' };
  const { held, unsure } = mayHoldIn(ix, field, cover);
  // a project the app did not record that the row reaches (a share, a board's location) and that may be live: reachKeys
  // notes it; one known not to be live (unrecordedProject 'notLive') reachKeys drops, so it changes nothing here
  const unrecorded = ids.filter((p) => !cover.includes(p) && !ix.projectsById.has(p) && unrecordedProject(ix, p) !== 'notLive');
  if (held.length === cover.length) return { subject, reach: 'held' };
  const everyProject = ix.snapshot.projects.every((p) => cover.includes(p.id));
  const from = everyProject ? 'every project' : keyList(ix.projectKeys(cover));
  const lead = who.kind === 'filter' ? `its JQL can return issues from ${from}` : `the board can show issues from ${from}`;
  // whether issues can match through the field rests on the cover alone: a project the row reaches only through a share
  // or a board's location returns no issue to the text, so it never turns a cover without the field into a 'held' one
  const none = held.length === 0;
  if (none && maybeLiveProjectValues(ix, texts).length > 0) return { subject, reach: 'held' };
  const named = none ? [...cover, ...unrecorded] : [...held, ...unrecorded];
  const also = beyond(ix, who, ids, named);
  const reach = reachKeys(ix, [...named, ...also.ids]);
  let note: string;
  if (none) {
    const why = ix.schemesSite ? 'issues there may still hold values hidden from an earlier field scheme, which JQL still matches' : 'whether issues there still hold values in it was not read';
    note = `${lead}, but ${q(field.name)} is available in none of them (${why})`;
  } else {
    const only = held.length === 0 ? `but ${q(field.name)} is available in none of them` : `but only issues in ${listKeys(ix.projectKeys(held))}, where ${q(field.name)} is ${unsure ? 'or may be ' : ''}available, can match through the field`;
    note = `${lead}, ${only} ${otherProjectsValuesNote(ix.schemesSite)}`;
  }
  // a filter whose project clause also names values no project the app can see answers to keeps that note
  const unresolved = who.kind === 'filter' ? unresolvedProjectsNote(ix, who.filter.jql) : null;
  const what = [own, note, ...(unresolved === null ? [] : [unresolved]), ...also.notes, ...(reach.note === null ? [] : [reach.note])].join('; ');
  return { subject: { ...subject, projectKeys: reach.keys, what }, reach: !none ? 'held' : ix.schemesSite ? 'hidden' : 'outside' };
}

/** The projects a board shows issues from (boardShownIds), for a quick filter on it when one is given. */
function boardCover(ix: SnapshotIndex, board: BoardRec, field: FieldRec, quickFilterId: string | null = null): string[] {
  const ids = quickFilterId === null ? boardShownIds(ix, board, field) : boardReachIds(ix, board, field, quickFilterId);
  return boardLocationOut(ix, board) === null ? ids : ids.filter((p) => p !== board.projectId);
}

/** One MAY_CHANGE F-06 row. */
function row(ix: SnapshotIndex, area: 'jql' | 'boards', at: { subject: Subject; reach: Reach }, clauses: readonly string[], field: FieldRec, where: Where): ImpactItem {
  const doubt = at.reach === 'idle' && idleUnseenDoubt(ix);
  return onDeadProjects(ix, verdict(area, 'MAY_CHANGE', 'F-06', at.subject, sentence(clauses, field.name, where, at.reach, doubt), summaryOf(clauses, field.name, where, at.reach, doubt)));
}

/**
 * delete x a free-text custom field: one MAY_CHANGE F-06 row per filter, quick filter and sub-filter whose own JQL
 * searches with `text ~` or `textFields ~` (not negated: fullTextClause), and per board built on such a filter (one row
 * when its sub-filter searches so too). Every such text gets a row: one that can return issues only from projects where
 * the field is not available says issues there match through it only by hidden values (narrowed 'hidden'), or, on a
 * site that does not run field schemes, that whether they hold values in it was not read (narrowed 'outside'). Empty for
 * any other field. src/resolver-deps.ts pageFieldSummaries counts the same filters and boards for the field.
 */
export function fullTextDeleteItems(ix: SnapshotIndex, field: FieldRec): ImpactItem[] {
  if (!isFreeTextField(field)) return [];
  const items: ImpactItem[] = [];
  const name = field.name;
  const searching = new Map<string, string>();
  for (const filter of ix.snapshot.filters) {
    const clause = fullTextClause(filter.jql);
    if (clause === null) continue;
    searching.set(filter.id, clause);
    const own = `Filter ${q(filter.name)} searches with ${clause} ~, which also searches ${q(name)}`;
    const base = jqlSourceSubject(ix, sourceOf('filter', filter.id, null, field, clause), field, own);
    if (base === null) continue;
    items.push(row(ix, 'jql', narrowed(ix, field, base, own, filterProjectIds(ix, filter, field), jqlCoverIds(ix, filter.jql, field), { kind: 'filter', filter }, [filter.jql]), [clause], field, 'filter'));
  }
  for (const board of ix.snapshot.boards) items.push(...boardRows(ix, board, field, searching));
  return items;
}

/** The saved filter a board is built on, when the snapshot holds it. */
const boardFilterOf = (ix: SnapshotIndex, board: BoardRec): { jql: string } | undefined => (board.filterId === null ? undefined : ix.filtersById.get(board.filterId));

function boardRows(ix: SnapshotIndex, board: BoardRec, field: FieldRec, searching: ReadonlyMap<string, string>): ImpactItem[] {
  const out: ImpactItem[] = [];
  const name = field.name;
  const viaFilter = board.filterId === null ? undefined : searching.get(board.filterId);
  const sub = fullTextClause(board.subFilterJql);
  if (board.filterId !== null && viaFilter !== undefined) {
    const filter = ix.filtersById.get(board.filterId);
    const builtOn = `Board ${q(board.name)} is built on filter ${q(filter?.name ?? board.filterId)}, which searches with ${viaFilter} ~`;
    // its sub-filter searches with a full-text clause too: one row says both (the board shows what both match)
    const own = sub === null ? builtOn : `${builtOn}; its sub-filter searches with ${sub} ~, which also searches ${q(name)}`;
    const evidence = [filter?.jql ?? null, sub === null ? null : board.subFilterJql].filter((t): t is string => t !== null && t !== '').join('; ');
    const subject = boardSubject(ix, board, own, evidence === '' ? null : evidence, field);
    out.push(row(ix, 'boards', narrowed(ix, field, subject, own, boardReachIds(ix, board, field), boardCover(ix, board, field), { kind: 'board', board }, [filter?.jql, board.subFilterJql]), sub === null ? [viaFilter] : [viaFilter, sub], field, sub === null ? 'board' : 'both'));
  } else if (sub !== null) {
    const own = `The sub-filter of board ${q(board.name)} searches with ${sub} ~, which also searches ${q(name)}`;
    const base = jqlSourceSubject(ix, sourceOf('board_sub_filter', board.id, null, field, sub), field, own);
    if (base !== null) out.push(row(ix, 'jql', narrowed(ix, field, base, own, boardReachIds(ix, board, field), boardCover(ix, board, field), { kind: 'board', board }, [boardFilterOf(ix, board)?.jql, board.subFilterJql]), [sub], field, 'sub'));
  }
  for (const quick of board.quickFilters) {
    const clause = fullTextClause(quick.jql);
    if (clause === null) continue;
    const own = `Quick filter ${q(quick.name)} on board ${q(board.name)} searches with ${clause} ~, which also searches ${q(name)}`;
    const base = jqlSourceSubject(ix, sourceOf('board_quick_filter', board.id, quick.id, field, clause), field, own);
    if (base === null) continue;
    out.push(row(ix, 'jql', narrowed(ix, field, base, own, boardReachIds(ix, board, field, quick.id), boardCover(ix, board, field, quick.id), { kind: 'board', board }, [boardFilterOf(ix, board)?.jql, board.subFilterJql, quick.jql]), [clause], field, 'quick'));
  }
  return out;
}

/** Whether the JQL has a saved-filter clause (`filter = 10052`, `savedFilter in (...)`) in its where clause. */
function hasFilterClause(jql: string | null | undefined): boolean {
  if (jql === null || jql === undefined || jql === '') return false;
  let tokens: JqlToken[];
  try {
    tokens = tokeniseJql(jql);
  } catch {
    return false;
  }
  return tokens.some((t, i) => t.kind === 'word' && FILTER_CLAUSES.has(t.lower) && tokens[i + 1]?.kind === 'op');
}

/**
 * Whether a full-text search may reach a JQL text through a saved-filter clause, which fullTextDeleteItems does not
 * follow: some filter writes `text ~` and some filter, quick filter or sub-filter takes another filter's query. The
 * delete report of a free-text field then says so under Not covered (text.ts FULL_TEXT_INCLUDED_LINE).
 */
export function fullTextMayBeIncluded(snapshot: Pick<Snapshot, 'filters' | 'boards'>): boolean {
  if (!snapshot.filters.some((f) => fullTextClause(f.jql) !== null)) return false;
  const texts = [...snapshot.filters.map((f) => f.jql), ...snapshot.boards.flatMap((b) => [b.subFilterJql, ...b.quickFilters.map((qf) => qf.jql)])];
  return texts.some(hasFilterClause);
}
