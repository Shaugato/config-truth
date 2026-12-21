// A JQL text whose project clause names only projects the app knows nothing of (jql-scope.ts deadProjectClause): Jira
// keeps a saved filter when its project is deleted, so an old site holds many such texts, and they already fail
// validation and return no issues. Every change's row for such a text (a filter, a quick filter, or a board on one) is
// said as holding only if those projects are live: nothing changes if they were deleted.
import type { SnapshotIndex } from './index';
import type { ImpactItem } from './types';
import { deadProjectClause, type DeadProjectClause } from './jql-scope';
import { lowerFirst } from './dependents';
import { fit, lowerLead } from './summary';
import { DEAD_PROJECTS_LEAD, anyKeyShaped } from './verdicts';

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

/**
 * A JQL row (a filter, quick filter or sub-filter row, or a board built on a filter) for a text whose project clause
 * names only projects the app knows nothing of: the row's own sentence, said as holding only if those projects are
 * live (DEAD_PROJECTS_LEAD); BREAKS becomes MAY_CHANGE (if they were deleted nothing changes), other effects stay.
 * Any other row is returned as it is.
 */
export function onDeadProjects(ix: SnapshotIndex, item: ImpactItem): ImpactItem {
  const found = deadTextOf(ix, item);
  if (found === null) return item;
  const { dead, whose, shows } = found;
  const one = dead.values.length === 1;
  const list = dead.values.length <= 1 ? (dead.values[0] ?? '') : `${dead.values.slice(0, -1).join(', ')} and ${dead.values[dead.values.length - 1]}`;
  const is = one ? 'is' : 'are';
  const effect = item.effect === 'BREAKS' ? 'MAY_CHANGE' : item.effect;
  const consequence = `${DEAD_PROJECTS_LEAD(dead.values, dead.clause, whose, shows)}, ${lowerFirst(item.consequence)}`;
  // a key-shaped value may be a former key of a project the app can see (DEAD_PROJECTS_LEAD), so its summary only says
  // the app does not know the key; "no project the app can see matches" is kept for numeric ids
  const unknownTo = anyKeyShaped(dead.values) ? `${one ? 'a key' : 'keys'} the app does not know` : 'which no project the app can see matches';
  const summary = effect === 'NONE'
    ? fit(`Not affected: its JQL names only ${list}, ${unknownTo}`, `Not affected: its JQL names only ${list}`, 'Not affected: its JQL names only projects the app does not know')
    : effect === 'COSMETIC'
      ? fit(`${item.summary}, if ${list} ${is} live`, `A visible change only if ${list} ${is} live`, 'A visible change only if the projects its JQL names are live')
      : fit(`If ${list} ${is} live: ${lowerLead(item.summary)}`, `May change only if ${list} ${is} live, which the app cannot tell`, 'May change only if the projects its JQL names are live');
  return { ...item, effect, consequence, summary };
}
