// Stage `boards`. Lists boards twice, both with includePrivate=true (private boards come last, without name or type):
// GET /rest/agile/1.0/board (Jira Software's default, projectTypeLocation=software) and GET /rest/agile/1.0/board
// ?projectTypeLocation=service_desk (boards located in a JSM project, which the default list leaves out: test-site board 41
// "ITS"; the two values cannot share one call, `software,service_desk` answers 400 "Invalid project type location.").
// The lists are merged by id. Each list is paged with one entry of overlap (pageOffsetOverlapping): a page is taken
// only when it holds a board already listed, so a board deleted while the list is read cannot move the next unread one onto a
// page already read. A 400/401/403/404 on the service-desk list is a warning when a service-desk project was
// recorded (its boards are missing), else a log line; on a resume it keeps the stored boards located in a
// service-desk project. Per board: GET /rest/agile/1.0/board/{id}/configuration (400/403/404: a warning, and the board's other
// reads are skipped), /quickfilter (paged) and, only when the board's filter JQL was not read (no configuration, no
// filter, the filter could not be read, or its JQL names a project value no recorded project matches), /project (paged; 400/403/404 is a warning and an empty list; with neither
// the configuration nor the filter read, BoardRec.projectIds stays empty, which it reads as unread). Projects: Jira
// lists a project for a board when the board's filter JQL guarantees issues from it, or when an issue of it is on the
// board now (jira-software.json, /board/{boardId}/project), so the list alone cannot tell "names no project" from
// "names projects", and with the JQL read it adds nothing the JQL does not give: a project limit holds every project
// the list could name, and with none every recorded project is stored. The filter's JQL decides (jqlProjectSet): with a guaranteed
// project set, BoardRec.projectIds is the projects the JQL names (plus the list, when it was read; an AND-ed `filter = 10052` limits them
// as filter 10052's where clause does; a project clause is `project` or any clause name GET /field gives the system
// project field, `spaceJira` on the test site, and a bracketed `project[x]` / `filter[x]` reads as `project` / `filter`: the
// same rule as the engine's jqlProjectScope and headIs, jqlClauseHeadsOf); with none (no project clause,
// or one inside an OR, negated, or by function), every project the projects stage recorded (test-site board 43,
// filter '"Target release date" <= endOfMonth(1) ...'). A filter naming only a deleted project gives an empty set: the
// board shows nothing. When the filter's JQL was not read, an empty list records every project (logged). A board
// filter the filters stage did not store is read by id (GET /rest/api/3/filter/{id}, for the projects) and is always a
// warning: the board's use of the fields its JQL names is in no report. A board located in a user's profile (list entry
// with no project, configuration location type 'user') keeps projectKey and projectId null: the location's key and id
// are then the user's, which the app does not store.
// Quick filter and sub-filter JQL go through jql-redact.ts before they are stored (user values become "(user)", as for
// saved filters), then jql-refs.ts; their saved-filter clauses (`filter = 10052`) inherit the
// where-clause rows of the filters they name (filter-inclusions.ts). Writes `boards`; APPENDS board-sourced rows to the
// `jqlFieldRefs` the filters stage wrote (the board's main filter is covered there). A 401/403/404 on the software list
// of a fresh run means no Jira Software: boards is written empty and jqlFieldRefs is left as it was; on a resume it
// fails the stage, so it does not read as unlicensed (the consumer then removes the boards read before the checkpoint:
// dropFailedStageRecords). Cursor:
// `<seq>:list<n>:<id of the last board read>`. At a checkpoint `boards` holds the whole merged list: the n boards read
// so far, then the list entries not read yet (in list order); a resume reads on from entry n of that stored list and
// does not list the boards again. Each listing costs 1 point per page plus 1 per board (Jira's hourly app quota), so a
// list read again on every invocation would cost about as much as the boards themselves on a site with thousands, and
// one that alone costs CHECKPOINT_POINTS (src/crawl/long-wait.ts) would leave room for one board per invocation. A
// board deleted since the list was read answers 404 and gets the usual warning; one made since is not read (as for a
// board made after the list was read in one invocation). A cursor of the older form `<seq>:<id>` (a run checkpointed
// before this form) lists the boards again, reads every listed board the store does not hold yet, and drops stored
// boards (and their refs) no longer listed.
import { JiraHttpError, collect, jiraJson, pageOffset, query } from '../jira/fetch';
import type { BoardRec, FilterRec, JqlFieldRef, ProjectRec } from '../model/types';
import { filterLookup, inheritedBoardRefs } from './filter-inclusions';
import { logDisplayNameRefs, parseFilter } from './filters';
import type { InclusionNotes, InclusionTargets } from './filter-inclusions';
import { findJqlFieldRefsWith, jqlClauseHeadsOf, jqlProjectSet, jqlRefIndex, type JqlClauseHeads } from './jql-refs';
import type { IncludedFilters, JqlFilterInclusion, JqlRefIndex } from './jql-refs';
import { jqlUserFieldsOf, redactJqlUsers } from './jql-redact';
import type { JqlUserFields } from './jql-redact';
import type { StageContext, StageRunner } from './stage';
import { asObj, collectFirstCall, collectItem, cursorParts, fetchOpts, idStr, isItemMissOrForbidden, isSkipStatus, pageOffsetOverlapping, seqCursor, str, uniq } from './shared';

const PAGE = 50;
export const SOFTWARE_BOARDS_PATH = `/rest/agile/1.0/board${query({ includePrivate: true })}`;
export const SERVICE_DESK_BOARDS_PATH = `/rest/agile/1.0/board${query({ projectTypeLocation: 'service_desk', includePrivate: true })}`;

/** A board list entry's id (the lists are read with one entry of overlap between pages, deduplicated by it). */
const boardIdOf = (raw: unknown): string | null => idStr(asObj(raw)?.['id']);

function parseBoardListEntry(raw: unknown): BoardRec | null {
  const o = asObj(raw);
  const id = o ? idStr(o['id']) : null;
  if (!o || id === null) return null;
  const loc = asObj(o['location']);
  return {
    id,
    name: str(o['name']) ?? '',
    type: str(o['type']) ?? '',
    filterId: null,
    projectKey: loc ? str(loc['projectKey']) : null,
    projectId: loc ? idStr(loc['projectId']) : null,
    projectIds: [],
    estimationFieldId: null,
    rankFieldId: null,
    quickFilters: [],
    subFilterJql: null,
  };
}

/** `customfield_NNNNN` from Jira's numeric rankCustomFieldId or a field id string. */
function fieldIdOf(v: unknown): string | null {
  if (typeof v === 'number' && Number.isFinite(v)) return `customfield_${v}`;
  if (typeof v === 'string' && /^\d+$/.test(v)) return `customfield_${v}`;
  return str(v);
}

interface BoardInputs {
  projects: readonly ProjectRec[];
  filtersById: ReadonlyMap<string, FilterRec>;
  /** board filters the filters stage did not store, read by id once per invocation: the filter, or the refused status */
  lateFilters: Map<string, FilterRec | number | null>;
  /** the custom user fields, for redactJqlUsers */
  users: JqlUserFields;
  /** which clause heads are the project clause (`spaceJira` too) and which bracketed names are custom fields' (jqlProjectSet) */
  heads: JqlClauseHeads;
}

/** id, key or name (letter case ignored) of a recorded project -> its id */
function projectResolver(projects: readonly ProjectRec[]): (value: string) => string | null {
  const ids = new Map<string, string>();
  for (const p of projects) {
    ids.set(p.id, p.id);
    ids.set(p.key.toLowerCase(), p.id);
    if (p.name.trim() !== '') ids.set(p.name.trim().toLowerCase(), p.id);
  }
  return (value) => ids.get(value.trim()) ?? ids.get(value.trim().toLowerCase()) ?? null;
}

/**
 * The filters a saved-filter clause value names, for the board's projects: by id, or by name in any letter case (a name
 * several filters share names each), among the filters stored and those read by id for a board (Jira's own JQL, so
 * following them is exact). Matches the impact engine's filtersNamed (src/impact/jql-scope.ts) on the stored filters.
 */
function includedFilters(inputs: BoardInputs): IncludedFilters {
  return (value) => {
    const v = value.trim();
    const all = [...inputs.filtersById.values(), ...[...inputs.lateFilters.values()].filter((f): f is FilterRec => typeof f === 'object' && f !== null)];
    const out: FilterRec[] = [];
    for (const f of all) if ((f.id === v || f.name.trim().toLowerCase() === v.toLowerCase()) && !out.some((o) => o.id === f.id)) out.push(f);
    return out;
  };
}

const label = (board: BoardRec) => (board.name === '' ? `board ${board.id}` : `board ${board.id} (${board.name})`);

async function fillBoard(ctx: StageContext, board: BoardRec, inputs: BoardInputs): Promise<void> {
  const base = `/rest/agile/1.0/board/${encodeURIComponent(board.id)}`;
  let cfgRead = false;
  try {
    const cfg = asObj(await jiraJson<unknown>(ctx.fetch, `${base}/configuration`, {}, fetchOpts(ctx)));
    if (cfg) {
      cfgRead = true;
      // a private board comes in the list without name or type
      if (board.name === '') board.name = str(cfg['name']) ?? '';
      if (board.type === '') board.type = str(cfg['type']) ?? '';
      board.filterId = idStr(asObj(cfg['filter'])?.['id']);
      board.estimationFieldId = fieldIdOf(asObj(asObj(cfg['estimation'])?.['field'])?.['fieldId']);
      board.rankFieldId = fieldIdOf(asObj(cfg['ranking'])?.['rankCustomFieldId']);
      const sub = str(asObj(cfg['subQuery'])?.['query']);
      board.subFilterJql = sub !== null && sub.trim() !== '' ? redactJqlUsers(sub, inputs.users) : null;
      const loc = asObj(cfg['location']);
      // type 'user': a board in a user's profile, whose key and id are the user's (agile spec: type project | user)
      const locType = loc ? str(loc['type']) : null;
      if (loc && (locType === null || locType.toLowerCase() === 'project')) {
        board.projectKey = board.projectKey ?? str(loc['projectKey']) ?? str(loc['key']);
        board.projectId = board.projectId ?? idStr(loc['projectId']) ?? idStr(loc['id']);
      }
    }
  } catch (e) {
    if (!isItemMissOrForbidden(e)) throw e;
    if (e.status === 403) {
      ctx.warn(`boards: 403 on ${base}/configuration; ${label(board)} could not be read (a private board or one the app may not see): its filter, quick filters, estimation and rank are not known`);
      return;
    }
    ctx.warn(`boards: ${e.status} on ${base}/configuration; the configuration of ${label(board)} could not be read`);
  }
  const filter = cfgRead && board.filterId !== null ? await boardFilter(ctx, board, board.filterId, inputs) : null;
  const rows = await collectItem<unknown>(
    ctx,
    pageOffset<unknown>(ctx.fetch, `${base}/quickfilter`, PAGE, fetchOpts(ctx)),
    (e: JiraHttpError) => `boards: ${e.status} on ${base}/quickfilter; the quick filters of ${label(board)} could not be read`,
    isItemMissOrForbidden,
  );
  for (const raw of rows) {
    const o = asObj(raw);
    const id = o ? idStr(o['id']) : null;
    if (!o || id === null) continue;
    board.quickFilters.push({ id, name: str(o['name']) ?? '', jql: redactJqlUsers(str(o['jql']) ?? '', inputs.users) });
  }
  // With the configuration and the filter read, the filter's JQL alone decides (boardProjectIds): Jira's list holds only
  // projects the JQL guarantees or whose issues are on the board now, which the JQL's project limit already holds (or,
  // with no limit, every recorded project does), so the call would change nothing. It is still made when the JQL names
  // a project value no recorded project matches (one the projects stage did not record, or a deleted one): then the
  // JQL's set can be short of what Jira lists.
  if (cfgRead && board.filterId !== null && filter !== null && namesOnlyRecordedProjects(filter, inputs)) {
    board.projectIds = boardProjectIds(ctx, board, [], cfgRead, filter, inputs);
    return;
  }
  let projects: unknown[];
  try {
    projects = await collect(pageOffset<unknown>(ctx.fetch, `${base}/project`, PAGE, fetchOpts(ctx)));
  } catch (e) {
    if (!isItemMissOrForbidden(e)) throw e;
    ctx.warn(`boards: ${e.status} on ${base}/project; the projects ${label(board)} shows issues from could not be read`);
    // the configuration and the filter still give the projects: the filter's project limit, or every project
    board.projectIds = boardProjectIds(ctx, board, [], cfgRead, filter, inputs);
    return;
  }
  const listed = uniq(projects.flatMap((raw) => {
    const id = idStr(asObj(raw)?.['id']);
    return id === null ? [] : [id];
  }));
  board.projectIds = boardProjectIds(ctx, board, listed, cfgRead, filter, inputs);
}

/**
 * The board's filter. Only the filters stage reads a filter's field uses (the board takes them through filterId), so a
 * filter it did not store (made or re-pointed after it ran, or not returned to the app) leaves the board's use of the
 * fields its JQL names out of every report: always a warning. GET /rest/api/3/filter/{id} (once per filter per
 * invocation) gives its JQL for the board's projects, or the status the warning names (the test site: an unknown id answers
 * 404 "The selected filter is not available to you ...").
 */
async function boardFilter(ctx: StageContext, board: BoardRec, filterId: string, inputs: BoardInputs): Promise<FilterRec | null> {
  const stored = inputs.filtersById.get(filterId);
  if (stored) return stored;
  const path = `/rest/api/3/filter/${encodeURIComponent(filterId)}${query({ overrideSharePermissions: true })}`;
  if (!inputs.lateFilters.has(filterId)) {
    try {
      inputs.lateFilters.set(filterId, parseFilter(await jiraJson<unknown>(ctx.fetch, path, {}, fetchOpts(ctx)), inputs.users));
    } catch (e) {
      if (!isItemMissOrForbidden(e)) throw e;
      inputs.lateFilters.set(filterId, e.status);
    }
  }
  const late = inputs.lateFilters.get(filterId) ?? null;
  if (typeof late === 'number') {
    ctx.warn(`boards: ${late} on ${path}; the filter of ${label(board)} is not among the filters read and could not be read: the fields its JQL names are not known`);
    return null;
  }
  if (late === null) {
    ctx.warn(`boards: the filter ${filterId} of ${label(board)} is not among the filters read and its read gave no filter: the fields its JQL names are not known`);
    return null;
  }
  ctx.warn(`boards: the filter ${filterId} (${late.name}) of ${label(board)} is not among the filters read: its JQL was read for the board's projects only, so the fields it names are not in the reports`);
  return late;
}

/**
 * True when every project value the filter's JQL names (through saved-filter clauses too) is a recorded project's id,
 * key or name, so the JQL's project set (jqlProjectSet) is whole and Jira's /project list cannot add to it.
 */
function namesOnlyRecordedProjects(filter: FilterRec, inputs: BoardInputs): boolean {
  const resolve = projectResolver(inputs.projects);
  let unmatched = false;
  jqlProjectSet(filter.jql, (value) => {
    const id = resolve(value);
    if (id === null) unmatched = true;
    return id;
  }, includedFilters(inputs), inputs.heads);
  return !unmatched;
}

/** BoardRec.projectIds from Jira's list and the board filter's JQL (see the header). */
function boardProjectIds(ctx: StageContext, board: BoardRec, listed: string[], cfgRead: boolean, filter: FilterRec | null, inputs: BoardInputs): string[] {
  const all = inputs.projects.map((p) => p.id);
  if (!cfgRead || board.filterId === null) return listed;
  if (!filter) {
    if (listed.length === 0 && all.length > 0) {
      ctx.log(`boards: ${label(board)} lists no project and its filter ${board.filterId} was not read, so every project is recorded`);
      return [...all];
    }
    return listed;
  }
  const named = jqlProjectSet(filter.jql, projectResolver(inputs.projects), includedFilters(inputs), inputs.heads);
  if (named === null) {
    if (all.length > 0) ctx.log(`boards: the filter ${board.filterId} of ${label(board)} restricts no project, so every project is recorded`);
    return uniq([...all, ...listed]);
  }
  return uniq([...listed, ...named]);
}

interface BoardRefInputs {
  /** built once per invocation from the fields (jqlRefIndex), not once per quick filter */
  index: JqlRefIndex;
  lookup: (inc: JqlFilterInclusion) => InclusionTargets;
  filterRefs: ReadonlyMap<string, readonly JqlFieldRef[]>;
  notes: InclusionNotes;
}

function refsOfBoard(board: BoardRec, inputs: BoardRefInputs): JqlFieldRef[] {
  const out: JqlFieldRef[] = [];
  const push = (sourceKind: 'board_quick_filter' | 'board_sub_filter', subId: string | null, jql: string, what: string) => {
    for (const r of findJqlFieldRefsWith(jql, inputs.index)) {
      out.push({ sourceKind, sourceId: board.id, subId, fieldId: r.fieldId, form: r.form, asWritten: r.asWritten, place: r.place });
    }
    out.push(...inheritedBoardRefs({ sourceKind, boardId: board.id, subId, label: what, jql }, inputs.lookup, inputs.filterRefs, inputs.notes));
  };
  for (const q of board.quickFilters) if (q.jql.trim() !== '') push('board_quick_filter', q.id, q.jql, `quick filter ${q.id} (${q.name}) of ${label(board)}`);
  if (board.subFilterJql !== null) push('board_sub_filter', null, board.subFilterJql, `the sub-filter of ${label(board)}`);
  return out;
}

/**
 * The boards located in service-desk projects (absent from the default list). Null when Jira refused the list: a
 * warning when a service-desk project was recorded (those boards are missing), else a log line.
 */
async function serviceDeskBoards(ctx: StageContext, projects: readonly ProjectRec[]): Promise<unknown[] | null> {
  try {
    return await collect(pageOffsetOverlapping<unknown>(ctx, 'boards', SERVICE_DESK_BOARDS_PATH, PAGE, boardIdOf));
  } catch (e) {
    if (!(isSkipStatus(e) || (e instanceof JiraHttpError && e.status === 400))) throw e;
    const desks = projects.filter((p) => p.typeKey === 'service_desk');
    const text = `boards: ${e.status} on ${e.path}; boards located in service-desk projects could not be listed`;
    if (desks.length > 0) ctx.warn(`${text} (${desks.map((p) => p.key).join(', ')})`);
    else ctx.log(`${text}; no service-desk project was recorded`);
    return null;
  }
}

/** `list<n>:<id>`: the stored list's read count and the last board read; null for any other cursor (or none). */
export function boardsListCursor(cursor: string | null): { read: number } | null {
  const m = /^list(\d+):/.exec(cursorParts(cursor).tail ?? '');
  return m ? { read: Number(m[1]) } : null;
}

/** The boards a run has not started yet: both lists merged by id; null (after writing empty arrays) without Jira Software. */
async function listBoards(ctx: StageContext, projects: readonly ProjectRec[]): Promise<{ list: BoardRec[]; deskListed: boolean } | null> {
  const raw = await collectFirstCall<unknown>(ctx, 'boards', pageOffsetOverlapping<unknown>(ctx, 'boards', SOFTWARE_BOARDS_PATH, PAGE, boardIdOf), 'Jira Software is not licensed or the app may not read boards');
  if (raw === null) return null;
  const deskRaw = await serviceDeskBoards(ctx, projects);
  const list: BoardRec[] = [];
  const ids = new Set<string>();
  for (const r of [...raw, ...(deskRaw ?? [])]) {
    const b = parseBoardListEntry(r);
    if (!b || ids.has(b.id)) continue;
    ids.add(b.id);
    list.push(b);
  }
  return { list, deskListed: deskRaw !== null };
}

export const boardsStage: StageRunner = {
  stage: 'boards',
  needs: ['projects', 'fields', 'filters'],
  async run(ctx) {
    const existingRefs = await ctx.read('jqlFieldRefs');
    const projects = await ctx.read('projects');
    const fromList = boardsListCursor(ctx.cursor);
    const storedList = fromList === null ? null : await ctx.read('boards');
    // the boards read in earlier invocations (kept), the boards left to read, and every board id the run still lists
    let boards: BoardRec[];
    let todo: BoardRec[];
    const listedIds = new Set<string>();
    if (fromList !== null && storedList !== null && storedList.length >= fromList.read) {
      boards = storedList.slice(0, fromList.read);
      todo = storedList.slice(fromList.read);
      for (const b of storedList) listedIds.add(b.id);
      ctx.log(`boards: going on from the board list stored at the first checkpoint: ${todo.length} of ${storedList.length} boards left`);
    } else {
      // a fresh run, a cursor of the older form, or a stored list shorter than the cursor says (never left out silently:
      // the boards are listed again and every listed board the store does not hold is read)
      if (fromList !== null) ctx.log(`boards: the stored board list holds ${storedList?.length ?? 0} boards, fewer than the ${fromList.read} the checkpoint read; listing the boards again`);
      const listed = await listBoards(ctx, projects);
      if (listed === null) {
        await ctx.write('boards', []);
        await ctx.write('jqlFieldRefs', existingRefs);
        return { done: true, count: 0 };
      }
      for (const b of listed.list) listedIds.add(b.id);
      // a resume from a cursor of the older form: the boards read before it are in the store
      // (of a short stored list, only the entries before the checkpoint's count can have been read)
      const stored: BoardRec[] = storedList !== null && fromList !== null ? storedList.slice(0, fromList.read) : ctx.cursor === null ? [] : await ctx.read('boards');
      // the service-desk list was refused on this resume: stored boards located in a service-desk project are kept
      if (!listed.deskListed) {
        const desks = new Set(projects.filter((p) => p.typeKey === 'service_desk').map((p) => p.id));
        for (const b of stored) if (b.projectId !== null && desks.has(b.projectId)) listedIds.add(b.id);
      }
      const gone = stored.filter((b) => !listedIds.has(b.id));
      if (gone.length > 0) ctx.log(`boards: ${gone.map((b) => b.id).join(', ')} no longer listed since the checkpoint; dropped`);
      boards = stored.filter((b) => listedIds.has(b.id));
      const read = new Set(boards.map((b) => b.id));
      todo = listed.list.filter((b) => !read.has(b.id));
    }
    // the lists are read (or were stored): only the boards' own reads count toward the points checkpoint
    ctx.startPointsCount?.();
    const fields = await ctx.read('fields');
    const systemFields = await ctx.read('systemFields');
    const filters = await ctx.read('filters');
    const inputs: BoardInputs = { projects, filtersById: new Map(filters.map((f) => [f.id, f])), lateFilters: new Map(), users: jqlUserFieldsOf(fields, systemFields), heads: jqlClauseHeadsOf(systemFields) };
    const filterRefs = new Map<string, JqlFieldRef[]>();
    for (const r of existingRefs) if (r.sourceKind === 'filter') filterRefs.set(r.sourceId, [...(filterRefs.get(r.sourceId) ?? []), r]);
    // An unread inclusion is a warning (it reaches Not covered) unless the filters stage itself was not read: then Not
    // covered already names that stage, and one warning per inclusion would only repeat it. Decided from the stage's
    // outcome, not from the list: a filters stage that ran and found none (done, count 0) still warns. Outside the
    // consumer (no stage metas) it warns.
    const filtersNotRead = ctx.stages !== undefined && ctx.stages.filters.status !== 'done';
    const notes: InclusionNotes = filtersNotRead
      ? { warn: (t) => ctx.log(`${t} (the filters stage was ${ctx.stages?.filters.status ?? 'not run'})`), log: (t) => ctx.log(t) }
      : { warn: (t) => ctx.warn(t), log: (t) => ctx.log(t) };
    const refInputs: BoardRefInputs = { index: jqlRefIndex(fields, systemFields), lookup: filterLookup(filters), filterRefs, notes };

    const added: BoardRec[] = [];
    // `left`: the list entries not read yet, stored after the boards read so a resume goes on from the stored list
    const finish = async (left: readonly BoardRec[]) => {
      const readNow = [...boards, ...added];
      const redone = new Set(added.map((b) => b.id));
      const kept = existingRefs.filter((r) => r.sourceKind === 'filter' || (listedIds.has(r.sourceId) && !redone.has(r.sourceId)));
      await ctx.write('boards', [...readNow, ...left]);
      const fresh = added.flatMap((b) => refsOfBoard(b, refInputs));
      logDisplayNameRefs(ctx, 'boards', fresh, fields, systemFields);
      await ctx.write('jqlFieldRefs', [...kept, ...fresh]);
      const last = added[added.length - 1];
      return left.length === 0 || !last
        ? ({ done: true, count: readNow.length } as const)
        : ({ done: false, cursor: seqCursor(ctx.cursor, `list${readNow.length}:${last.id}`), count: readNow.length } as const);
    };

    for (let i = 0; i < todo.length; i++) {
      const board = todo[i];
      if (!board) continue;
      await fillBoard(ctx, board, inputs);
      added.push(board);
      if (ctx.outOfTime() && i + 1 < todo.length) return finish(todo.slice(i + 1));
    }
    return finish([]);
  },
};
