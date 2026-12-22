// Helpers every stage runner uses: JSON narrowing at the REST boundary, the failure policy (first-call 401/403/404 is a
// skip, per-item 400/404 is a warning, anything else propagates), cursor parsing, record merging on resume, and the
// per-stage warning cap. Calls nothing itself; writes nothing itself.
import { JiraHttpError, collect, fetchOffsetPage, jiraJson } from '../jira/fetch';
import type { JiraClientOptions, JiraInit } from '../jira/fetch';
import type { StageContext } from './stage';

/** The options every jiraJson/pageOffset call gets from a stage. */
export function fetchOpts(ctx: StageContext): JiraClientOptions {
  return { counter: ctx.counter, log: ctx.log, ...(ctx.now ? { now: ctx.now } : {}), ...(ctx.msLeft ? { msLeft: ctx.msLeft } : {}) };
}

/** A loosely typed JSON object as the REST boundary hands it over. */
export type Json = Record<string, unknown>;

export function asObj(v: unknown): Json | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null;
}

export function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** A Jira id as a string, whether Jira sent a number or a string; null for anything else. */
export function idStr(v: unknown): string | null {
  if (typeof v === 'string') return v.length > 0 ? v : null;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return null;
}

export function str(v: unknown): string | null {
  return typeof v === 'string' ? v : null;
}

export function num(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v);
  return null;
}

export function bool(v: unknown): boolean {
  return v === true;
}

export function isCustomFieldId(id: string): boolean {
  return /^customfield_\d+$/.test(id);
}

/** 401/403/404 on a stage's first call: the product is not licensed or the app is not permitted. */
export function isSkipStatus(e: unknown): e is JiraHttpError {
  return e instanceof JiraHttpError && (e.status === 401 || e.status === 403 || e.status === 404);
}

/** 400/404 on a per-item call: that one item cannot be read. */
export function isItemMiss(e: unknown): e is JiraHttpError {
  return e instanceof JiraHttpError && (e.status === 400 || e.status === 404);
}

/** 400/403/404 on a per-item call, for products where the app may be refused item by item (JSM service desks). */
export function isItemMissOrForbidden(e: unknown): e is JiraHttpError {
  return isItemMiss(e) || (e instanceof JiraHttpError && e.status === 403);
}

/**
 * The warning a stage records when its first call answered 401/403/404 and it was skipped. The `on first call` marker is
 * what the consumer's wasSkipped matches, so a per-item `<stage>: 404 on <path>` warning never reads as a skip.
 */
export function skipReason(stage: string, e: JiraHttpError, explanation: string): string {
  return `${stage}: ${e.status} on first call ${e.path}; ${explanation}`;
}

export const SKIP_MARKER = 'on first call ';

/**
 * The marker of a stage that ran but found its Jira model unused on the site (fieldConfigs on a field-schemes site:
 * `fieldConfigs: not used on this site; ...`). The consumer's wasSkipped matches `^<stage>: not used on this site`, so
 * the stage shows as skipped, not done.
 */
export const SKIP_MODEL_MARKER = 'not used on this site';

/** The init every `/rest/api/3/config/fieldschemes*` call carries: those operations are x-experimental. */
export const EXPERIMENTAL_API: JiraInit = { headers: { 'X-ExperimentalApi': 'opt-in' } };

/**
 * Collects a paged listing that is a stage's first call. Returns null (after warning) when the first page of a fresh
 * run (`ctx.cursor === null`) answers 401/403/404; any other error, a 401/403/404 on a later page, or one on a resumed
 * invocation (the listing re-read after a checkpoint, when the stage must not read as unlicensed) propagates, so the
 * stage fails with its reason (and the consumer removes the records stored so far: dropFailedStageRecords).
 */
export async function collectFirstCall<T>(ctx: StageContext, stage: string, pages: AsyncGenerator<T[], void, void>, explanation: string): Promise<T[] | null> {
  const out: T[] = [];
  let first = ctx.cursor === null;
  for (;;) {
    let next: IteratorResult<T[], void>;
    try {
      next = await pages.next();
    } catch (e) {
      if (first && isSkipStatus(e)) {
        ctx.warn(skipReason(stage, e, explanation));
        return null;
      }
      throw e;
    }
    first = false;
    if (next.done) return out;
    out.push(...next.value);
  }
}

/** Collects a per-item paged listing; a 400/404 (or whatever `miss` accepts) becomes a warning and an empty result. */
export async function collectItem<T>(ctx: StageContext, pages: AsyncGenerator<T[], void, void>, warning: (e: JiraHttpError) => string, miss: (e: unknown) => e is JiraHttpError = isItemMiss): Promise<T[]> {
  try {
    return await collect(pages);
  } catch (e) {
    if (miss(e)) {
      ctx.warn(warning(e));
      return [];
    }
    throw e;
  }
}

/** Parses a numeric index cursor; 0 when there is none or it is unreadable. */
export function cursorIndex(cursor: string | null): number {
  if (cursor === null) return 0;
  const n = Number(cursor);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

/**
 * Resume cursors that do not point into a list by position: `<seq>:<tail>`, where seq counts the stage's checkpoints
 * (so every cursor of a run differs, which the consumer's expected-event record relies on) and tail names what was
 * read last (an id, or `<deskId>:<rtId>`, or a startAt). A stage resumes from what its store holds and from the ids
 * in the tail, never from an index into a list it fetches again: an item deleted (or added, or renamed) between two
 * invocations would shift every later item by one place, and the item that moved under the old index would never
 * be read. A cursor without a `<seq>:` prefix (one written before this format) reads as seq 0 with that tail.
 */
export function seqCursor(previous: string | null, tail: string): string {
  return `${cursorParts(previous).seq + 1}:${tail}`;
}

export function cursorParts(cursor: string | null): { seq: number; tail: string | null } {
  if (cursor === null) return { seq: 0, tail: null };
  const m = /^(\d+):(.*)$/.exec(cursor);
  if (!m) return { seq: 0, tail: cursor };
  return { seq: Number(m[1]), tail: m[2] ?? '' };
}

/** The startAt a paged stage's cursor holds: a bare number (`<n>`) or `<seq>:<n>`; 0 when unreadable. */
export function startAtOf(cursor: string | null): number {
  return cursorIndex(cursorParts(cursor).tail);
}

/**
 * Walks an offset-paged listing that is a stage's first call, from the cursor's startAt, handing each page to `onPage`.
 * Answers `skipped` (after warning) when the very first page of a fresh run answers 401/403/404; `nextStartAt` when the
 * stage ran out of time with pages left (the cursor to return); null when the listing is complete. `total` is the
 * total the last page fetched reported (null when Jira sent none, or when skipped).
 */
export async function pageFromCursor<T>(
  ctx: StageContext,
  stage: string,
  path: string,
  pageSize: number,
  explanation: string,
  onPage: (values: T[]) => void,
  /**
   * For a listing in a stable order (orderBy=id): on a resume, the page is taken from `backoff` places before the
   * cursor's startAt, and only once its first value `wasRead` (is already in the store); otherwise earlier items were
   * deleted since the checkpoint, so it backs off further (doubling, down to 0). In a stable order the items read
   * before form a prefix of the list, so once a read item sits at startAt nothing unread lies before it. It does not
   * checkpoint again until it has read past the cursor's startAt, so every invocation makes progress.
   */
  anchor?: { backoff: number; wasRead: (value: T) => boolean },
): Promise<{ skipped: boolean; nextStartAt: number | null; total: number | null }> {
  const resumeAt = ctx.cursor === null ? 0 : startAtOf(ctx.cursor);
  let startAt = resumeAt;
  let first = ctx.cursor === null;
  let total: number | null = null;
  if (anchor && resumeAt > 0) {
    let step = Math.max(1, anchor.backoff);
    startAt = Math.max(0, resumeAt - step);
    for (;;) {
      const page = await fetchOffsetPage<T>(ctx.fetch, path, startAt, pageSize, fetchOpts(ctx));
      const head = page.values[0];
      if (startAt === 0 || (head !== undefined && anchor.wasRead(head))) {
        if (startAt < resumeAt - Math.max(1, anchor.backoff)) ctx.log(`${stage}: items before the checkpoint at ${resumeAt} were removed since; resumed from ${startAt}`);
        onPage(page.values);
        total = page.total;
        if (page.next === null) return { skipped: false, nextStartAt: null, total };
        startAt = page.next;
        // a page smaller than the backoff ends before the checkpoint: read on past it before checkpointing again
        if (ctx.outOfTime() && startAt > resumeAt) return { skipped: false, nextStartAt: startAt, total };
        break;
      }
      step *= 2;
      startAt = Math.max(0, resumeAt - step);
    }
  }
  for (;;) {
    let page: { values: T[]; next: number | null; total: number | null };
    try {
      page = await fetchOffsetPage<T>(ctx.fetch, path, startAt, pageSize, fetchOpts(ctx));
    } catch (e) {
      if (first && isSkipStatus(e)) {
        ctx.warn(skipReason(stage, e, explanation));
        return { skipped: true, nextStartAt: null, total: null };
      }
      throw e;
    }
    first = false;
    onPage(page.values);
    total = page.total;
    if (page.next === null) return { skipped: false, nextStartAt: null, total };
    startAt = page.next;
    if (ctx.outOfTime() && startAt > resumeAt) return { skipped: false, nextStartAt: startAt, total };
  }
}

/** Keeps the last record per key: existing records first, then the new ones replace same-key entries. */
export function mergeByKey<T>(existing: readonly T[], added: readonly T[], keyOf: (r: T) => string): T[] {
  const map = new Map<string, T>();
  for (const r of existing) map.set(keyOf(r), r);
  for (const r of added) map.set(keyOf(r), r);
  return [...map.values()];
}

/** Splits an array into chunks of at most `size` (Jira caps repeated-id query params, e.g. 50 projectIds). */
export function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function uniq(values: readonly string[]): string[] {
  return [...new Set(values)];
}

/**
 * Cursor paging as the newer Jira endpoints do it: the body holds `{ <listKey>: { values: [], nextPageToken? } }` (or
 * `values`/`nextPageToken` at the top level) and the next page is `?nextPageToken=<token>`. Returns every value.
 */
export async function collectCursorPages(ctx: StageContext, path: string, listKey: string | null): Promise<unknown[]> {
  const out: unknown[] = [];
  let token: string | null = null;
  for (let guard = 0; guard < 1000; guard++) {
    const sep = path.includes('?') ? '&' : '?';
    const url = token === null ? path : `${path}${sep}nextPageToken=${encodeURIComponent(token)}`;
    const body = asObj(await jiraJson<unknown>(ctx.fetch, url, {}, fetchOpts(ctx)));
    const list = listKey === null ? body : asObj(body?.[listKey]);
    const values = asArr(list?.['values']);
    out.push(...values);
    const next = str(list?.['nextPageToken']);
    if (next === null || next === '' || values.length === 0 || next === token) return out;
    token = next;
  }
  return out;
}

/** At most this many warnings are kept per stage; the rest collapse into one counting line (ct:crawl:current is one KVS value). */
export const MAX_WARNINGS = 50;
const OVERFLOW_RE = /^… and (\d+) more warnings? not kept$/;

/**
 * A per-field read failure that is never dropped past the cap, because a reader looks the field up in it: the contexts
 * stage's (contexts.ts; the engine reads ` of <fieldId>;` as "contexts unknown") and the screens stage's (screens.ts
 * screensOfField; the resolver reads `/field/<fieldId>/screens` as "screens not read", without it a field whose screens
 * were not read looks like a field on no screen). Past the cap every further field of a kind goes into one line. That
 * line has no length limit here: src/store/snapshot-store.ts keeps the warnings of a stage outside ct:crawl:current
 * when the status grows too big for one KVS value, and gives them back whole on every read.
 */
interface FoldedKind {
  /** the per-field warning: status (1) and the key that marks the field (2) */
  unread: RegExp;
  /** the start of the folded line, up to and with its statuses: count (1), statuses (2); cheap on a line of any length */
  head: RegExp;
  /** how the key marks its field in either line (what a reader looks for) */
  mark: (key: string) => string;
  /** how the folded line lists the key */
  item: (key: string) => string;
  /** the keys a folded line lists (its text after the head) */
  keysOf: (listed: string) => string[];
  /** the folded line's text before its list */
  lineHead: (count: number, statuses: readonly string[]) => string;
}

const plural = (n: number) => `${n} more field${n === 1 ? '' : 's'}`;

const FOLDED_KINDS: readonly FoldedKind[] = [
  {
    unread: /^contexts: (\d{3}) on .+ of (\S+); its contexts could not be read$/,
    head: /^contexts: the contexts of (\d+) more fields? could not be read \(([\d, ]+)\), so where they apply is unknown:/,
    mark: (fieldId) => ` of ${fieldId};`,
    item: (fieldId) => ` of ${fieldId};`,
    keysOf: (listed) => [...listed.matchAll(/ of (\S+);/g)].map((m) => m[1] ?? ''),
    lineHead: (count, statuses) => `contexts: the contexts of ${plural(count)} could not be read (${statuses.join(', ')}), so where they apply is unknown:`,
  },
  {
    // key: the path as screensOfField writes it, without /rest/api/3 (`/field/customfield_10114/screens`)
    unread: /^screens: (\d{3}) on \/rest\/api\/3(\/field\/[^/\s]+\/screens); the screens of \S+ could not be listed/,
    head: /^screens: the screens of (\d+) more fields? could not be listed \(([\d, ]+)\), so which screens hold them is unknown:/,
    mark: (path) => `${path};`,
    item: (path) => ` ${path};`,
    keysOf: (listed) => [...listed.matchAll(/ (\/field\/[^/\s]+\/screens);/g)].map((m) => m[1] ?? ''),
    lineHead: (count, statuses) => `screens: the screens of ${plural(count)} could not be listed (${statuses.join(', ')}), so which screens hold them is unknown:`,
  },
];

/** The stage prefix (`contexts: `) of a warning, or ''. */
const stagePrefix = (w: string) => /^\w+: /.exec(w)?.[0] ?? '';

/**
 * Warnings the impact engine reads back as data, kept whatever the cap: each is written at most once per stage run (a
 * summary line, not one per item), so keeping them costs at most a few lines. The fieldSchemes stage writes them in its
 * closing check (src/crawl/field-schemes.ts outsideSchemeWarnings and checkConsistency), after one warning per live
 * project the app cannot see, so on a site with dozens of archived projects they would otherwise be the ones dropped:
 * - where Jira lists a custom field as available outside the project's field scheme (src/impact/outside-schemes.ts
 *   outsideAvailability; without it a JSM product field reads as unavailable in the service project that has it);
 * - the company-managed projects that were not asked that (src/impact/text.ts reads it for a Not covered line);
 * - the custom fields in no field scheme a project uses, listed or not by Jira (outside-schemes.ts unplacedAvailability).
 * Matched by text, not imported, as field-schemes.ts imports this file; test/crawl/warning-cap-data-lines.test.ts
 * runs every one of those texts through it.
 */
const KEPT_PAST_CAP: readonly RegExp[] = [
  /^fieldSchemes: Jira lists \d+ custom fields? as available in a project whose field scheme does not hold (?:it|them) /,
  /^fieldSchemes: \d+ company-managed projects? (?:was|were) not asked which product fields Jira makes available there /,
  /^fieldSchemes: \d+ custom fields? (?:is|are) (?:in no field scheme|only in field schemes no project uses)/,
];

/** Whether `w` is a warning addWarning keeps past the cap (KEPT_PAST_CAP). */
export function keptPastCap(w: string): boolean {
  return w.startsWith('fieldSchemes: ') && KEPT_PAST_CAP.some((re) => re.test(w));
}


/** Where the stage's counting line (`… and N more warnings not kept`) is, wherever it is; -1 when there is none. */
function countingLineIndex(warnings: readonly string[]): number {
  for (let i = warnings.length - 1; i >= 0; i--) {
    const w = warnings[i];
    // the counting line is short; a regex over a long folded line would read all of it
    if (w !== undefined && w.length <= 80 && OVERFLOW_RE.test(w)) return i;
  }
  return -1;
}

/**
 * How many warnings the stage did not keep past the cap (its counting line, wherever it is in the list); 0 when it
 * kept them all.
 */
export function droppedWarningCount(warnings: readonly string[]): number {
  const i = countingLineIndex(warnings);
  return i < 0 ? 0 : Number(OVERFLOW_RE.exec(warnings[i] ?? '')?.[1] ?? 0);
}

/**
 * Moves the counting line to the end of the list when another line came after it (a list an earlier version stored put
 * a stage's waited line there), so every reader that looks for it as the last line finds it. Changes the array in place.
 */
export function keepCountingLineLast(warnings: string[]): void {
  const i = countingLineIndex(warnings);
  if (i < 0 || i === warnings.length - 1) return;
  const [line] = warnings.splice(i, 1);
  if (line !== undefined) warnings.push(line);
}

/**
 * Puts a line where addWarning puts a kept warning (before the folded lines, else before the counting line), whatever
 * the cap: for the lines the crawl itself writes about a stage (src/crawl/long-wait.ts showWaiting, showWaited), which
 * must never be dropped and must never come after the counting line, which every reader looks for as the last line.
 */
export function placeWarning(warnings: string[], line: string): void {
  if (warnings.includes(line)) return;
  keepCountingLineLast(warnings);
  const firstFolded = warnings.findIndex((w) => foldedKindOf(warnings, w) !== null);
  const counting = countingLineIndex(warnings);
  warnings.splice(firstFolded >= 0 ? firstFolded : counting >= 0 ? counting : warnings.length, 0, line);
}

/**
 * What addWarning knows of a folded line it built, so adding a field costs the same at 10 fields as at 10,000 (no
 * rescan of the line): valid only while the array still holds exactly that line.
 */
interface FoldState {
  line: string;
  list: string;
  keys: Set<string>;
  statuses: Set<string>;
}
const foldCache = new WeakMap<string[], Map<FoldedKind, FoldState>>();

/**
 * The kind of folded line `w` is, or null. A line addWarning built last is known by the cache without reading it (a
 * regex over a line that grows by concatenation would copy all of it on every call).
 */
function foldedKindOf(warnings: string[], w: string): FoldedKind | null {
  const byKind = foldCache.get(warnings);
  for (const kind of FOLDED_KINDS) if (byKind?.get(kind)?.line === w) return kind;
  if (w.length > 0 && w.charCodeAt(w.length - 1) !== 0x3b) return null; // a folded line ends with its last `;`
  return FOLDED_KINDS.find((k) => k.head.test(w)) ?? null;
}

function foldStateOf(warnings: string[], kind: FoldedKind, line: string): FoldState {
  const cached = foldCache.get(warnings)?.get(kind);
  if (cached && cached.line === line) return cached;
  const head = kind.head.exec(line);
  const list = head ? line.slice(head[0].length) : '';
  const statuses = head ? (head[2] ?? '').split(', ').filter((x) => x !== '') : [];
  return { line, list, keys: new Set(kind.keysOf(list)), statuses: new Set(statuses) };
}

function remember(warnings: string[], kind: FoldedKind, state: FoldState): void {
  let byKind = foldCache.get(warnings);
  if (!byKind) foldCache.set(warnings, (byKind = new Map()));
  byKind.set(kind, state);
}

/**
 * Adds a warning once, within the cap; past the cap the last line counts what was dropped. A field whose contexts or
 * whose screens could not be read is never dropped: past the cap its id goes into one line per kind listing every such
 * field (FOLDED_KINDS). A warning the engine reads as data (KEPT_PAST_CAP) is never dropped and does not count toward
 * the cap. Line order: the kept warnings, then the folded lines, then the counting line.
 */
export function addWarning(warnings: string[], message: string): void {
  if (warnings.includes(message)) return;
  keepCountingLineLast(warnings);
  const last = warnings[warnings.length - 1];
  // the counting line is short; the last line is often a long folded one, which a regex would read whole every call
  const overflow = last === undefined || last.length > 80 ? null : OVERFLOW_RE.exec(last);
  const isFolded = warnings.map((w) => foldedKindOf(warnings, w));
  const firstFolded = isFolded.findIndex((k) => k !== null);
  const foldedCount = isFolded.filter((k) => k !== null).length;
  const dataCount = warnings.filter((w, i) => isFolded[i] === null && keptPastCap(w)).length;
  const kept = warnings.length - (overflow ? 1 : 0) - foldedCount - dataCount;
  if (kept < MAX_WARNINGS || keptPastCap(message)) {
    const at = firstFolded >= 0 ? firstFolded : overflow ? warnings.length - 1 : warnings.length;
    warnings.splice(at, 0, message);
    return;
  }
  for (const kind of FOLDED_KINDS) {
    const unread = kind.unread.exec(message);
    if (!unread) continue;
    const [, status = '', key = ''] = unread;
    const prefix = stagePrefix(message);
    const foldedAt = isFolded.indexOf(kind);
    const state = foldedAt >= 0 ? foldStateOf(warnings, kind, warnings[foldedAt] ?? '') : { line: '', list: '', keys: new Set<string>(), statuses: new Set<string>() };
    // already recorded for this field (another of its calls failed): nothing to add
    if (state.keys.has(key)) return remember(warnings, kind, state);
    if (warnings.some((w, i) => i !== foldedAt && isFolded[i] === null && w.startsWith(prefix) && w.includes(kind.mark(key)))) return;
    state.keys.add(key);
    state.statuses.add(status);
    state.list += kind.item(key);
    state.line = kind.lineHead(state.keys.size, [...state.statuses].sort()) + state.list;
    if (foldedAt >= 0) warnings[foldedAt] = state.line;
    else warnings.splice(overflow ? warnings.length - 1 : warnings.length, 0, state.line);
    remember(warnings, kind, state);
    return;
  }
  const n = overflow ? Number(overflow[1]) + 1 : 1;
  const line = `… and ${n} more warning${n === 1 ? '' : 's'} not kept`;
  if (overflow) warnings[warnings.length - 1] = line;
  else warnings.push(line);
}
