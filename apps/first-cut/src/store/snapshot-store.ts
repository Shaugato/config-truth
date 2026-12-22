// Where a crawl's output lives in KVS, and how the impact engine reads it back as one Snapshot.
//
// Keys (all under `ct:`):
//   ct:crawl:current                 CrawlStatus of the running or last run
//   ct:crawl:next                    { runId, stage, cursor } of the one queue event the crawl chain expects next,
//                                    written before the consumer pushes it and removed when an invocation takes it up,
//                                    so a re-delivered or stale event finds no match and does nothing
//   ct:crawl:wait                    CrawlWait: the run that is waiting out a long wait Jira asked for (its hourly app
//                                    quota), the stage and cursor it goes on from, until when, and how often it waited
//                                    (src/crawl/long-wait.ts); no personal data
//   ct:crawl:points                  HourPoints { hour, points }: the points of Jira's hourly app pool the crawl spent in
//                                    that UTC hour, across invocations and runs (src/crawl/long-wait.ts
//                                    HOURLY_SHARE_POINTS); one small value, replaced each hour; no personal data
//   ct:snap:latest                   { runId, asOf } of the last completed run
//   ct:snap:<runId>:status           the CrawlStatus a run finished with, written before ct:snap:latest names it, so the
//                                    latest snapshot keeps its stage metas (and so its field model) while another run is
//                                    current (a re-crawl that is running, or one that failed)
//   ct:snap:<runId>:<arrayKey>:meta  { chunks: number, count: number, parts?: { [n]: k }, gen?: g }
//   ct:snap:<runId>:<arrayKey>:g<g>:<n>  one chunk of write generation g: an array of records, kept under CHUNK_BYTES
//                                    when serialised (generation 0, a meta without `gen`, is a value stored before
//                                    generations: its chunks are ct:snap:<runId>:<arrayKey>:<n>)
//   ct:snap:<runId>:<arrayKey>:g<g>:<n>.<j>  part j of chunk n when that chunk is one record too big for one value (a
//                                    field scheme holding ~12,000 fields): the chunk's JSON text cut into k pieces of
//                                    { part: string }, each under CHUNK_BYTES; the meta's `parts` names such chunks
//   ct:snap:<runId>:warnings:<stage>(:meta, :g<g>:<n>)  the full warnings of a stage of the status the run finished
//                                    with, when ct:snap:<runId>:status is too big to hold them (see STATUS_INLINE_BYTES)
//   ct:crawl:current:warnings:<stage>(:meta, :g<g>:<n>)  the same for ct:crawl:current (outside ct:snap:, so removing
//                                    a failed run's keys leaves the status page its warnings)
//   ct:auto:import                   AutomationImport without its refs and rule ids, plus { chunks, refCount, parts?,
//                                    gen?, ids: { chunks, count, parts?, gen } } (independent of runs): one meta naming
//                                    both the refs' and the rule ids' chunks, so the two are swapped by one set
//   ct:auto:import:g<g>:<n>          one chunk of the import's refs (split into <n>.<j> parts the same way)
//   ct:auto:import:ids:g<g>:<n>      one chunk of the rule ids (an export of ~6,300 rules has more ids than one value
//                                    holds)
//   ct:auto:import:ids               only in an import stored by an earlier version: { chunks, count, parts?, gen? } of the
//                                    rule ids; read when ct:auto:import has no `ids`, removed by the next write
// Every chunked value is written atomically: the chunks of a new generation go under new keys, then one set of the meta
// names that generation, and only then are the old generation's keys removed. A write that fails part way leaves the
// meta naming the old generation, whose keys it never touched, so a reader gets the previous value whole, never a mix.
// A reader that took the old meta just before the swap can find the old keys gone: it reads the meta again and the
// value it now names (readConsistent); a chunk missing under a meta that did not change throws, never a shorter value.
// A delete removes the meta before the chunks, so no meta is ever left naming chunks that are gone.
//   ct:site:baseUrl                  { baseUrl } of the site, from GET /rest/api/3/serverInfo (independent of runs)
//   ct:run:<runId>                   { runId, oldRecords } the run index: one small value per run that has keys under
//                                    ct:snap:<runId>:, written before the run's first write and removed last by
//                                    deleteRun. deleteRunsExcept learns which runs exist by listing ct:run: (the Forge
//                                    query returns each key with its value, so listing ct:snap: would read every chunk
//                                    of every run). `oldRecords`: when the run was indexed, an array scrubStoredRecords
//                                    cleans was already stored (a run an earlier version started), so scrubRun is due
//   ct:runs:indexed                  { v: 1 } once indexLegacyRuns has listed ct:snap: and indexed every run it found
//                                    (the runs earlier versions stored had no ct:run: key); { v: 1, gaveUp: true } when
//                                    it stopped after LEGACY_LISTING_MAX_TRIES invocations without reaching the end.
//                                    The run ct:snap:latest names is indexed by name first, so the snapshot an earlier
//                                    version published goes when the next run is published, whatever the listing does.
//                                    The listing reads at most LEGACY_LISTING_SLICE_BYTES of values per crawl
//                                    invocation (the Forge query answers each key with its value, and Forge meters reads
//                                    per installation per minute), one page at a time
//   ct:runs:indexing                 { cursor, tries } where that listing goes on at the next invocation (the cursor of
//                                    the next page, null to start over), and how many invocations it has taken
// Chunk size is measured in UTF-8 bytes (what Forge's 240 KiB value limit counts), not in UTF-16 code units.
// Personal data: the app stores none. Versions up to 3.3.0 stored each saved filter's owner (ownerAccountId,
// ownerDisplayName) and saved, quick and sub-filter JQL as written (account ids in user clauses), versions up to 3.4.0
// stored field, field-scheme and screen descriptions as written (an admin's text can hold an owner's email), and
// versions up to 3.5.0 stored field descriptions with only account-id and email shaped text replaced (a person's name
// stayed). No description is stored now.
// Every array read goes through scrubStoredRecords, so such a record is never served. Reads never write (overlapping writers of one
// array could leave its meta naming chunks another one deleted): the consumer rewrites a published run's arrays scrubbed
// (scrubRun), and a finished crawl deletes every other run, so what an earlier version stored leaves KVS when the first
// crawl after the upgrade finishes.
import type { AutomationImport, AutomationRef, CrawlStatus, Snapshot, Stage, StageMeta } from '../model/types';
import { STAGES, STAGE_OUTPUTS, emptySnapshot } from '../model/types';
import { hasAccountIdOrEmail, redactJqlUsers } from '../crawl/jql-redact';
import type { KvsLike } from './kvs';
import type { HourPoints } from '../crawl/long-wait';
import { keepCountingLineLast } from '../crawl/shared';

export const CHUNK_BYTES = 150_000;
const KEY_CURRENT = 'ct:crawl:current';
const KEY_NEXT_EVENT = 'ct:crawl:next';
const KEY_WAIT = 'ct:crawl:wait';
const KEY_HOUR_POINTS = 'ct:crawl:points';

/**
 * A run that stopped calling Jira because Jira asked for a long wait (src/crawl/long-wait.ts): it goes on from `stage`
 * at `cursor` (the stage's last checkpoint) once `until` has passed.
 */
export interface CrawlWait {
  runId: string;
  stage: Stage;
  /** the cursor the stage goes on from (its last checkpoint; null: the stage starts over) */
  cursor: string | null;
  /** ISO time after which the crawl calls Jira again */
  until: string;
  /** the wait was Jira's hourly app quota (else a Retry-After over a minute) */
  quota: boolean;
  /** the quota pool Jira named, when it named one */
  pool: 'global' | 'tenant' | null;
  /** how many times this run has waited */
  waits: number;
  /** how many waits in a row stopped this stage at the same cursor (no checkpoint between them) */
  sameCursorWaits: number;
  /** how many times this run has waited at this stage */
  stageWaits: number;
  /**
   * how many of this stage's waits came at a checkpoint (cursor not null), so the stage kept records it read before the
   * wait; a wait with no checkpoint yet starts the stage over. Absent in a record an earlier version wrote
   * (src/crawl/long-wait.ts checkpointWaitsOf).
   */
  checkpointWaits?: number;
  /**
   * The wait is the app's own: this installation spent its hourly share of Jira's pool (src/crawl/long-wait.ts
   * nextShareWait), not a wait Jira asked for. Absent (false) in a wait Jira asked for and in a record an earlier
   * version wrote.
   */
  share?: boolean;
  /**
   * checkpointWaits counted by what each wait was for (src/crawl/long-wait.ts checkpointKindsOf), so the stage's waited
   * line names the right cause. Absent in a record an earlier version wrote.
   */
  checkpointWaitKinds?: WaitKinds;
  /**
   * How many waits in a row for this installation's hourly share came after an invocation in which the stage spent at
   * least half the share listing its input again and read almost nothing past that list (src/crawl/long-wait.ts
   * relistBound). Absent (0) in a wait Jira asked for and in a record an earlier version wrote.
   */
  relistBoundWaits?: number;
}

/** Waits counted by kind: this installation's hourly share (share), Jira's hourly quota (quota), a long Retry-After (asked). */
export interface WaitKinds {
  share: number;
  quota: number;
  asked: number;
}

/** The queue event the crawl chain expects next (see ct:crawl:next above). */
export interface ExpectedEvent {
  runId: string;
  stage: Stage;
  cursor: string | null;
}
const KEY_LATEST = 'ct:snap:latest';
const KEY_AUTO = 'ct:auto:import';
const KEY_BASE_URL = 'ct:site:baseUrl';
const RUN_INDEX_PREFIX = 'ct:run:';
const KEY_RUNS_INDEXED = 'ct:runs:indexed';
const KEY_RUNS_INDEXING = 'ct:runs:indexing';

/**
 * Bytes of values one invocation's slice of the ct:snap: listing may read (indexLegacyRuns). Forge meters KVS reads per
 * installation per minute (4000 units of 10 KB, about 40 MB: developer.atlassian.com/platform/forge/limits-kvs-ce);
 * a slice stays far under that, so the crawl's own reads in the same minute are not refused. A slice can pass it by one
 * page (LEGACY_LISTING_PAGE values of at most 240 KiB).
 */
export const LEGACY_LISTING_SLICE_BYTES = 8_000_000;
/** Keys per page of that listing. */
export const LEGACY_LISTING_PAGE = 20;
/**
 * Invocations the listing may take before it is given up (ct:runs:indexed gaveUp): 100 slices read some 800 MB, more
 * than the runs any earlier version left on a site would hold. It bounds the reads when a saved cursor keeps failing.
 */
export const LEGACY_LISTING_MAX_TRIES = 100;

/** Where the ct:snap: listing of indexLegacyRuns goes on (ct:runs:indexing). */
interface LegacyListingProgress {
  cursor: string | null;
  tries: number;
}

/** What one call of indexLegacyRuns did. */
export interface LegacyIndexing {
  /** runs it put in the run index */
  found: string[];
  /** the listing reached the end (or was done before): every run earlier versions stored is in the index */
  done: boolean;
  /** the listing was given up after LEGACY_LISTING_MAX_TRIES invocations: keys of a run it did not reach may stay */
  gaveUp: boolean;
  /** the error a page of the listing got (the listing goes on at a later call); absent when none did */
  error?: unknown;
}

/** True for Forge KVS's rate-limit refusal (HTTP 429, or a code naming the limit). */
function isKvsRateLimit(err: unknown): boolean {
  if (err === null || typeof err !== 'object') return false;
  const e = err as { code?: unknown; responseDetails?: { status?: unknown } };
  return e.code === 'TOO_MANY_REQUESTS' || e.code === 'RATE_LIMIT_EXCEEDED' || e.responseDetails?.status === 429;
}

/** The key of a run's entry in the run index (see ct:run:<runId> above). */
export function runIndexKey(runId: string): string {
  return `${RUN_INDEX_PREFIX}${runId}`;
}

/** A run's entry in the run index. */
interface RunIndexEntry {
  runId: string;
  oldRecords: boolean;
}

export type ArrayKey = Exclude<keyof Snapshot, 'runId' | 'asOf' | 'stages' | 'automation'>;

/** Every array key any stage writes. */
export const ARRAY_KEYS: readonly ArrayKey[] = [...new Set(STAGES.flatMap((s) => STAGE_OUTPUTS[s] as readonly ArrayKey[]))];

export function snapKey(runId: string, arrayKey: ArrayKey, part: number | 'meta'): string {
  return `ct:snap:${runId}:${arrayKey}:${part}`;
}

/** The key of the CrawlStatus a completed run finished with. 'status' is not an ArrayKey, so it never meets a chunk key. */
export function runStatusKey(runId: string): string {
  return `ct:snap:${runId}:status`;
}

/** The key of chunk `part` of a run's array in write generation `gen` (0: a value stored before generations). */
export function snapChunkKey(runId: string, arrayKey: ArrayKey, gen: number, part: number): string {
  return gen === 0 ? snapKey(runId, arrayKey, part) : `ct:snap:${runId}:${arrayKey}:g${gen}:${part}`;
}

export function autoKey(part: number, gen = 0): string {
  return gen === 0 ? `${KEY_AUTO}:${part}` : `${KEY_AUTO}:g${gen}:${part}`;
}

const KEY_AUTO_IDS = `${KEY_AUTO}:ids`;

export function autoIdsKey(part: number, gen = 0): string {
  return gen === 0 ? `${KEY_AUTO_IDS}:${part}` : `${KEY_AUTO_IDS}:g${gen}:${part}`;
}

/** The base key of the full warnings of a stage, kept outside a status too big to hold them (see setCurrent). */
export function warningsKey(owner: 'current' | { runId: string }, stage: Stage): string {
  return owner === 'current' ? `${KEY_CURRENT}:warnings:${stage}` : `ct:snap:${owner.runId}:warnings:${stage}`;
}

/** The UTF-8 size of one record's JSON plus its separating comma. */
export function recordBytes(r: unknown): number {
  return Buffer.byteLength(JSON.stringify(r), 'utf8') + 1;
}

/**
 * Splits records into chunks whose JSON stays under `limit` bytes. A single oversized record gets its own chunk; the
 * store then writes that chunk's JSON text in parts (splitText), so no record is ever too big to store.
 */
export function chunkRecords<T>(records: readonly T[], limit = CHUNK_BYTES): T[][] {
  const chunks: T[][] = [];
  let current: T[] = [];
  let size = 2;
  for (const r of records) {
    const len = recordBytes(r);
    if (current.length > 0 && size + len > limit) {
      chunks.push(current);
      current = [];
      size = 2;
    }
    current.push(r);
    size += len;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
}

/** Bytes a part value adds around its text: `{"part":` and `}`. */
const PART_OVERHEAD = Buffer.byteLength('{"part":}', 'utf8');

/**
 * Cuts a JSON text into pieces whose stored value ({ part: piece }, the piece JSON-escaped) stays under `limit` UTF-8
 * bytes. Never cuts between the two halves of a surrogate pair. Joining the pieces gives the text back.
 */
export function splitText(text: string, limit = CHUNK_BYTES): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < text.length) {
    let len = Math.min(text.length - i, limit);
    for (;;) {
      let end = i + len;
      const last = text.charCodeAt(end - 1);
      if (end < text.length && last >= 0xd800 && last <= 0xdbff) end = end - 1 > i ? end - 1 : end + 1;
      const piece = text.slice(i, end);
      const bytes = Buffer.byteLength(JSON.stringify(piece), 'utf8') + PART_OVERHEAD;
      if (bytes <= limit || end - i <= 2) {
        out.push(piece);
        i = end;
        break;
      }
      len = Math.max(1, Math.floor(((end - i) * limit) / bytes) - 1);
    }
  }
  return out;
}

/** The key of part j of a chunk stored in parts. */
export function partKey(chunkKey: string, j: number): string {
  return `${chunkKey}.${j}`;
}

/** chunk index -> number of parts, for the chunks stored in parts */
type Parts = Record<string, number>;

interface ChunkMeta {
  chunks: number;
  count: number;
  parts?: Parts;
  /** the write generation whose keys hold the chunks (absent: 0, a value stored before generations) */
  gen?: number;
}

/** Where one chunked value's chunks are: how many, their write generation, and which are stored in parts. */
interface ChunkDesc {
  chunks: number;
  gen: number;
  parts?: Parts;
}

/** A chunk key for write generation `gen`. */
type GenKey = (part: number, gen: number) => string;

function genOf(meta: { gen?: unknown } | null | undefined): number {
  const g = meta?.gen;
  return typeof g === 'number' && Number.isInteger(g) && g > 0 ? g : 0;
}

function partsOf(meta: { parts?: unknown } | null | undefined): Parts {
  const p = meta?.parts;
  if (!p || typeof p !== 'object') return {};
  const out: Parts = {};
  for (const [k, v] of Object.entries(p as Record<string, unknown>)) if (typeof v === 'number' && v > 0) out[k] = v;
  return out;
}

/** A status whose JSON is over this many UTF-8 bytes keeps the warnings of its biggest stages outside its own value. */
export const STATUS_INLINE_BYTES = 160 * 1024;
/** At most this many bytes of warnings stay inline for a stage whose full warnings are kept outside the status. */
export const STAGE_INLINE_WARNING_BYTES = 4 * 1024;
/** A warning longer than this is cut in the inline copy. */
const INLINE_LINE_CHARS = 300;
const OVERFLOW_RE = /^… and (\d+) more warnings? not kept$/;

/** A status as stored: the stages named in warningsOutside hold a short copy; their full warnings are under warningsKey. */
type StoredStatus = CrawlStatus & { warningsOutside?: unknown };
type StatusOwner = 'current' | { runId: string };

const jsonBytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8');

/** One warning cut for the inline copy: at a `;` when the line lists fields, never inside a surrogate pair. */
function cutLine(w: string): string {
  if (w.length <= INLINE_LINE_CHARS) return w;
  let cut = w.slice(0, INLINE_LINE_CHARS);
  const semi = cut.lastIndexOf(';');
  if (semi > INLINE_LINE_CHARS / 2) cut = cut.slice(0, semi + 1);
  const last = cut.charCodeAt(cut.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut} …`;
}

/**
 * The short copy of a stage's warnings that stays inline when the full list is kept outside the status: the first lines,
 * each cut to INLINE_LINE_CHARS, within STAGE_INLINE_WARNING_BYTES, then a line counting what it left out (merged with
 * the stage's own counting line). Only a reader that cannot get the full list back ever sees it.
 */
export function inlineWarnings(warnings: readonly string[]): string[] {
  warnings = countingLineLast(warnings);
  const lastLine = warnings[warnings.length - 1];
  const overflow = lastLine === undefined ? null : OVERFLOW_RE.exec(lastLine);
  const lines = overflow ? warnings.slice(0, -1) : warnings;
  const out: string[] = [];
  let used = 2 + 48; // the brackets, and room for the counting line
  for (const w of lines) {
    const line = cutLine(w);
    const b = jsonBytes(line) + 1;
    if (used + b > STAGE_INLINE_WARNING_BYTES) break;
    out.push(line);
    used += b;
  }
  const n = lines.length - out.length + (overflow ? Number(overflow[1]) : 0);
  if (n > 0) out.push(`… and ${n} more warning${n === 1 ? '' : 's'} not kept`);
  return out;
}

/**
 * The warnings with the stage's counting line (`… and N more warnings not kept`) last: a status an earlier version
 * stored can have a stage's waited line after it, and every reader looks for it as the last line. The same array when
 * it is already last (or there is none); never changes `warnings`.
 */
function countingLineLast(warnings: readonly string[]): readonly string[] {
  const copy = [...warnings];
  keepCountingLineLast(copy);
  return copy.every((w, i) => w === warnings[i]) ? warnings : copy;
}

/** A status whose stages' warnings each have their counting line last (countingLineLast); the same status when they do. */
function withCountingLinesLast(status: CrawlStatus): CrawlStatus {
  let stages: CrawlStatus['stages'] | null = null;
  for (const s of STAGES) {
    const meta = status.stages[s];
    if (!meta || !Array.isArray(meta.warnings)) continue;
    const warnings = countingLineLast(meta.warnings);
    if (warnings === meta.warnings) continue;
    stages ??= { ...status.stages };
    stages[s] = { ...meta, warnings: [...warnings] };
  }
  return stages ? { ...status, stages } : status;
}

/** FNV-1a of a text, to tell whether the warnings kept outside already hold this list. */
function textSig(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${text.length}:${h.toString(16)}`;
}

/**
 * What ct:auto:import holds: the import without its refs (in ct:auto:import:<n>) and rule ids (in ct:auto:import:ids:<n>).
 * An import stored before the ids moved out keeps `ruleIds` here (and one stored before the refs moved out, `refs`).
 */
type AutoMeta = Omit<AutomationImport, 'refs' | 'ruleIds'> & {
  chunks: number;
  refCount: number;
  refs?: AutomationRef[];
  ruleIds?: string[];
  parts?: Parts;
  gen?: number;
  /** where the rule ids are; absent in an import stored before: then ct:auto:import:ids names them */
  ids?: ChunkDesc & { count: number };
};

function isIdsDesc(v: unknown): v is ChunkDesc & { count: number } {
  return !!v && typeof v === 'object' && typeof (v as { chunks?: unknown }).chunks === 'number';
}

/**
 * A chunk or part that a meta names is not in KVS. In normal running this only happens to a read that took the meta
 * just before a replace (or a delete) of the value removed the old generation's keys: the read is then repeated on the
 * meta as it is now. It is never answered as a shorter value.
 */
export class StoredValueIncompleteError extends Error {
  constructor(readonly key: string) {
    super(`KVS: ${key} is missing; the stored value is incomplete`);
    this.name = 'StoredValueIncompleteError';
  }
}

/**
 * The stage metas getCurrent answered with their short inline copy because their full warnings were not stored for the
 * run. Kept in memory only: such a meta is never saved as the stage's warnings (packStatus) nor served as a snapshot.
 */
const shortCopies = new WeakSet<StageMeta>();

/** Whether a stage meta read back by getCurrent holds only the short copy of its warnings (see readStatus). */
export function hasShortWarnings(meta: StageMeta | undefined): boolean {
  return !!meta && shortCopies.has(meta);
}

/** A save refused because a stage holds only the short copy of its warnings (see packStatus). */
export class ShortWarningsSaveError extends Error {
  constructor(readonly stages: readonly Stage[]) {
    super(`the full warnings of the ${stages.join(', ')} stage${stages.length === 1 ? '' : 's'} could not be read back from storage, so the crawl status was not saved with only their first lines`);
    this.name = 'ShortWarningsSaveError';
  }
}

/** How many times one chunked value is read when its meta keeps changing under the read. */
export const CHUNKED_READ_ATTEMPTS = 4;

/** The keys a stored FilterRec may have; any other key (an owner stored by 3.3.0 or earlier) is dropped when read. */
const FILTER_KEYS: readonly string[] = ['id', 'name', 'jql', 'sharing', 'sharedProjectIds', 'favouritedCount', 'subscriptionCount'];

const redactText = (v: unknown): unknown => (typeof v === 'string' ? redactJqlUsers(v) : v);

function scrubFilter(r: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of FILTER_KEYS) if (k in r) out[k] = k === 'jql' ? redactText(r[k]) : r[k];
  return out;
}

function scrubBoard(r: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...r };
  // a board in a user's profile: 3.3.0 stored the user's location key and id as its project
  for (const k of ['projectKey', 'projectId']) if (typeof out[k] === 'string' && hasAccountIdOrEmail(out[k] as string)) out[k] = null;
  if (typeof out['subFilterJql'] === 'string') out['subFilterJql'] = redactText(out['subFilterJql']);
  if (Array.isArray(out['quickFilters'])) {
    out['quickFilters'] = out['quickFilters'].map((q: unknown) => (q && typeof q === 'object' && !Array.isArray(q) ? { ...(q as Record<string, unknown>), jql: redactText((q as Record<string, unknown>)['jql']) } : q));
  }
  return out;
}

/**
 * A field's, field scheme's or screen's description is not stored (src/crawl/fields.ts parseSearchedField,
 * field-schemes.ts parseScheme, screens.ts parseScreen): an admin's free text can name a person.
 */
function dropDescription(r: Record<string, unknown>): Record<string, unknown> {
  return typeof r['description'] === 'string' ? { ...r, description: null } : r;
}

const SCRUBS: Partial<Record<ArrayKey, (r: Record<string, unknown>) => Record<string, unknown>>> = {
  filters: scrubFilter,
  boards: scrubBoard,
  fields: dropDescription,
  fieldSchemes: dropDescription,
  screens: dropDescription,
};

/**
 * The records of one array with the personal data an earlier version stored taken out: a filter keeps only the
 * FilterRec keys (no owner), and filter, quick filter and sub-filter JQL go through redactJqlUsers (account ids, emails
 * and system user clause values become "(user)"); a board's project key or id shaped like an account id becomes null;
 * a field's, field scheme's or screen's description becomes null. Other arrays are answered as they are. `changed`: whether any record differs from what was
 * stored.
 */
export function scrubStoredRecords(arrayKey: ArrayKey, records: readonly unknown[]): { records: unknown[]; changed: boolean } {
  const scrub = SCRUBS[arrayKey] ?? null;
  if (scrub === null) return { records: [...records], changed: false };
  let changed = false;
  const out = records.map((r) => {
    if (!r || typeof r !== 'object' || Array.isArray(r)) return r;
    const s = scrub(r as Record<string, unknown>);
    if (!changed && JSON.stringify(s) !== JSON.stringify(r)) changed = true;
    return s;
  });
  return { records: out, changed };
}

/** The arrays an earlier version could have stored personal data in (scrubStoredRecords). */
const SCRUBBED_KEYS: readonly ArrayKey[] = ['filters', 'boards', 'fields', 'fieldSchemes', 'screens'];

/** How many times readSnapshot re-reads the latest run when the run it was reading is replaced (and deleted) under it. */
const SNAPSHOT_RUN_ATTEMPTS = 3;

export class SnapshotStore {
  /** the runs this store has seen in the run index (or put there), so each write does not read ct:run:<runId> again */
  private readonly indexedRuns = new Set<string>();

  constructor(private readonly kvs: KvsLike) {}

  /**
   * Puts a run in the run index (ct:run:<runId>) before its first write under ct:snap:<runId>:, unless it is there.
   * `oldRecords` is true when one of the arrays scrubStoredRecords cleans is already stored for the run: the run was
   * started by an earlier version, which wrote it with no index entry.
   */
  private async indexRun(runId: string): Promise<void> {
    if (this.indexedRuns.has(runId)) return;
    const key = runIndexKey(runId);
    if ((await this.kvs.get(key)) == null) {
      let oldRecords = false;
      for (const k of SCRUBBED_KEYS) {
        if ((await this.kvs.get(snapKey(runId, k, 'meta'))) != null) {
          oldRecords = true;
          break;
        }
      }
      const entry: RunIndexEntry = { runId, oldRecords };
      await this.kvs.set(key, entry);
    }
    this.indexedRuns.add(runId);
  }

  /**
   * Whether a run's arrays may hold personal data an earlier version stored, so scrubRun is due: true when the run index
   * says an earlier version wrote them, or when the run has no index entry (it cannot be told).
   */
  async runMayHoldOldRecords(runId: string): Promise<boolean> {
    const entry = await this.kvs.get<Partial<RunIndexEntry>>(runIndexKey(runId));
    return entry == null || entry.oldRecords !== false;
  }

  /**
   * The running or last run's status, with every stage's warnings whole (see setCurrent). A KVS error while reading the
   * warnings kept outside is thrown, never answered as the short copy. Only when their meta is gone (or names another
   * run) and the status did not change does a stage keep its short copy, marked (hasShortWarnings) so that no save
   * stores it as the stage's warnings.
   */
  async getCurrent(): Promise<CrawlStatus | null> {
    return this.readStatus(KEY_CURRENT, 'current', true);
  }

  /**
   * Saves ct:crawl:current, one KVS value (Forge: 240 KiB). When the status is over STATUS_INLINE_BYTES (a stage's folded
   * per-field warning line lists thousands of fields), the warnings of its biggest stages are first written as a
   * chunked value of their own (warningsKey), and the status keeps a short copy of them; getCurrent puts the full lists
   * back, so every reader sees the warnings whole.
   */
  async setCurrent(status: CrawlStatus): Promise<void> {
    await this.kvs.set(KEY_CURRENT, await this.packStatus(status, 'current'));
  }

  /** The status to store: the status itself when small enough, else with the biggest stages' warnings kept outside. */
  private async packStatus(status: CrawlStatus, owner: StatusOwner): Promise<StoredStatus> {
    // a short copy is never stored as a stage's warnings: the per-field marks it cut off would read as "read". A failed
    // run is never published, so its status may keep the short copy (with its counting line) and record why it failed.
    const short = STAGES.filter((s) => hasShortWarnings(status.stages[s]));
    if (short.length > 0 && status.state !== 'failed') throw new ShortWarningsSaveError(short);
    let total = jsonBytes(status);
    if (total <= STATUS_INLINE_BYTES) return status;
    const stages = { ...status.stages };
    const outside: Stage[] = [];
    const bySize = STAGES.map((s) => [s, jsonBytes(status.stages[s]?.warnings ?? [])] as const).sort((a, b) => b[1] - a[1]);
    for (const [stage, size] of bySize) {
      if (total <= STATUS_INLINE_BYTES) break;
      const meta = status.stages[stage];
      if (!meta) continue;
      const inline = inlineWarnings(meta.warnings);
      const inlineSize = jsonBytes(inline);
      if (inlineSize >= size) continue;
      await this.writeWarnings(owner, status.runId, stage, meta.warnings);
      stages[stage] = { ...meta, warnings: inline };
      outside.push(stage);
      total -= size - inlineSize;
    }
    return outside.length === 0 ? status : { ...status, stages, warningsOutside: outside };
  }

  /**
   * The status under `key` with the full warnings of the stages kept outside put back. A KVS error is thrown. A stage
   * whose full warnings are not there for this run (their meta is gone, or names another run) gets the status read
   * again: a status that changed meanwhile is unpacked anew (up to CHUNKED_READ_ATTEMPTS reads). When it did not change,
   * `shortCopyOk` (ct:crawl:current, for the status page) answers the stage's short copy, marked by hasShortWarnings;
   * otherwise StoredValueIncompleteError is thrown (a run's own status: readSnapshot then re-reads the latest run).
   */
  private async readStatus(key: string, owner: StatusOwner, shortCopyOk: boolean): Promise<CrawlStatus | null> {
    let lastJson: string | null = null;
    for (let attempt = 0; ; attempt++) {
      const stored = await this.kvs.get<StoredStatus>(key);
      if (!stored) return null;
      const json = JSON.stringify(stored);
      const { status, missing } = await this.unpackStatus(stored, owner);
      if (missing.length === 0) return status;
      if (json !== lastJson && attempt + 1 < CHUNKED_READ_ATTEMPTS) {
        lastJson = json;
        continue;
      }
      const first = this.warningsKeyOf(owner, missing[0]!).metaKey;
      if (!shortCopyOk) throw new StoredValueIncompleteError(first);
      for (const s of missing) shortCopies.add(status.stages[s]);
      return status;
    }
  }

  /**
   * A stored status with the full warnings of the stages kept outside put back; `missing` names the stages whose full
   * warnings are not stored for this run (they keep the short copy). A KVS error, or a chunk gone under an unchanged meta
   * (StoredValueIncompleteError), is thrown: it is never answered as the short copy.
   */
  private async unpackStatus(stored: StoredStatus, owner: StatusOwner): Promise<{ status: CrawlStatus; missing: Stage[] }> {
    const { warningsOutside, ...stillStored } = stored;
    // every stage's counting line last, as every reader expects (a status an earlier version stored may not have it so)
    const status = withCountingLinesLast(stillStored);
    if (!Array.isArray(warningsOutside) || warningsOutside.length === 0) return { status, missing: [] };
    const stages = { ...status.stages };
    const missing: Stage[] = [];
    await Promise.all(
      warningsOutside.map(async (stage: unknown) => {
        if (typeof stage !== 'string' || !(STAGES as readonly string[]).includes(stage)) return;
        const s = stage as Stage;
        if (!stages[s]) return;
        const full = await this.readWarnings(owner, status.runId, s);
        if (full) stages[s] = { ...stages[s], warnings: [...countingLineLast(full)] };
        else {
          stages[s] = { ...stages[s], warnings: [...stages[s].warnings] };
          missing.push(s);
        }
      }),
    );
    return { status: { ...status, stages }, missing: STAGES.filter((s) => missing.includes(s)) };
  }

  private warningsKeyOf(owner: StatusOwner, stage: Stage): { metaKey: string; keyOf: GenKey } {
    const base = warningsKey(owner, stage);
    return { metaKey: `${base}:meta`, keyOf: (i, g) => `${base}:g${g}:${i}` };
  }

  /** Writes a stage's full warnings outside the status, unless the value there already holds exactly this list. */
  private async writeWarnings(owner: StatusOwner, runId: string, stage: Stage, warnings: readonly string[]): Promise<void> {
    const { metaKey, keyOf } = this.warningsKeyOf(owner, stage);
    const sig = textSig(JSON.stringify(warnings));
    const old = await this.kvs.get<{ runId?: unknown; sig?: unknown }>(metaKey);
    if (old && old.runId === runId && old.sig === sig) return;
    await this.writeChunks(warnings, keyOf, metaKey, (n) => ({ chunks: n, count: warnings.length, runId, sig }));
  }

  /**
   * A stage's full warnings kept outside the status of this run; null only when none are stored for this run (no meta,
   * or a meta of another run). A read that overlaps a rewrite of them is repeated on the new meta (readConsistent); any
   * other failure (a KVS error, a chunk gone under an unchanged meta) is thrown, never answered as null.
   */
  private async readWarnings(owner: StatusOwner, runId: string, stage: Stage): Promise<string[] | null> {
    const { metaKey, keyOf } = this.warningsKeyOf(owner, stage);
    return this.readConsistent<ChunkMeta & { runId?: unknown }, string[] | null>(
      metaKey,
      async (meta) => (meta.runId !== runId ? null : this.readChunks<string>(meta, keyOf)),
      null,
    );
  }

  async getExpectedEvent(): Promise<ExpectedEvent | null> {
    return (await this.kvs.get<ExpectedEvent>(KEY_NEXT_EVENT)) ?? null;
  }

  async setExpectedEvent(event: ExpectedEvent): Promise<void> {
    await this.kvs.set(KEY_NEXT_EVENT, { runId: event.runId, stage: event.stage, cursor: event.cursor });
  }

  async clearExpectedEvent(): Promise<void> {
    await this.kvs.delete(KEY_NEXT_EVENT);
  }

  async getCrawlWait(): Promise<CrawlWait | null> {
    return (await this.kvs.get<CrawlWait>(KEY_WAIT)) ?? null;
  }

  async setCrawlWait(wait: CrawlWait): Promise<void> {
    await this.kvs.set(KEY_WAIT, { ...wait });
  }

  async clearCrawlWait(): Promise<void> {
    await this.kvs.delete(KEY_WAIT);
  }

  /** The points the crawl spent in the UTC hour the record names (ct:crawl:points); null when none is stored or it is unreadable. */
  async getHourPoints(): Promise<HourPoints | null> {
    const v = await this.kvs.get<HourPoints>(KEY_HOUR_POINTS);
    if (!v || typeof v.hour !== 'string' || typeof v.points !== 'number' || !Number.isFinite(v.points)) return null;
    return { hour: v.hour, points: v.points };
  }

  async setHourPoints(record: HourPoints): Promise<void> {
    await this.kvs.set(KEY_HOUR_POINTS, { hour: record.hour, points: record.points });
  }

  async getLatest(): Promise<{ runId: string; asOf: string } | null> {
    return (await this.kvs.get<{ runId: string; asOf: string }>(KEY_LATEST)) ?? null;
  }

  async setLatest(runId: string, asOf: string): Promise<void> {
    await this.kvs.set(KEY_LATEST, { runId, asOf });
  }

  /** Keeps the status a run finished with under the run's own keys (call it before setLatest names the run). */
  async setRunStatus(status: CrawlStatus): Promise<void> {
    await this.indexRun(status.runId);
    await this.kvs.set(runStatusKey(status.runId), await this.packStatus(status, { runId: status.runId }));
  }

  /**
   * The status a run finished with, with every stage's warnings whole (see setCurrent). Never the short copy: a KVS error
   * is thrown, and full warnings that are not stored for the run throw StoredValueIncompleteError.
   */
  async getRunStatus(runId: string): Promise<CrawlStatus | null> {
    return this.readStatus(runStatusKey(runId), { runId }, false);
  }

  /**
   * Writes a chunked value atomically: the chunks under keyOf(i, g) of a new write generation g (one past the old
   * meta's), then the meta naming g, then removes the old generation's keys. A chunk whose JSON is over CHUNK_BYTES (one
   * record too big for a chunk) is written as parts under keyOf(i, g).<j>, and the meta's `parts` says so. When a set
   * fails before the meta is written, the old meta still names the old generation, whose keys were not touched, so a
   * reader gets the previous value whole; the new generation's keys written so far are left for the next write of the
   * same generation (or deleteRun's listing) to replace.
   */
  private async writeChunks(records: readonly unknown[], keyOf: GenKey, metaKey: string, meta: (chunks: number) => object): Promise<number> {
    const old = await this.kvs.get<{ chunks?: unknown; parts?: unknown; gen?: unknown }>(metaKey);
    const oldKeys = old ? this.chunkKeys(old, keyOf) : [];
    const gen = genOf(old) + 1;
    const desc = await this.writeChunkData(records, keyOf, gen);
    const m = { ...meta(desc.chunks), gen };
    await this.kvs.set(metaKey, desc.parts ? { ...m, parts: desc.parts } : m);
    for (const key of oldKeys) await this.kvs.delete(key);
    return desc.chunks;
  }

  /**
   * Writes the chunks (and parts) of one chunked value under generation `gen`, without any meta: the caller sets the
   * meta that names them. Answers the descriptor a meta holds for them.
   */
  private async writeChunkData(records: readonly unknown[], keyOf: GenKey, gen: number): Promise<ChunkDesc> {
    const chunks = chunkRecords(records);
    const parts: Parts = {};
    for (let i = 0; i < chunks.length; i++) {
      const json = JSON.stringify(chunks[i]);
      if (Buffer.byteLength(json, 'utf8') <= CHUNK_BYTES) {
        await this.kvs.set(keyOf(i, gen), chunks[i]);
        continue;
      }
      const pieces = splitText(json);
      for (let j = 0; j < pieces.length; j++) await this.kvs.set(partKey(keyOf(i, gen), j), { part: pieces[j] });
      parts[String(i)] = pieces.length;
    }
    return Object.keys(parts).length > 0 ? { chunks: chunks.length, gen, parts } : { chunks: chunks.length, gen };
  }

  /**
   * The records of the chunks a meta names. Throws StoredValueIncompleteError when a chunk or a part it names is absent:
   * a value is answered whole or not at all.
   */
  private async readChunks<T>(meta: { chunks?: unknown; parts?: unknown; gen?: unknown }, keyOf: GenKey): Promise<T[]> {
    const count = typeof meta.chunks === 'number' ? meta.chunks : 0;
    const parts = partsOf(meta);
    const gen = genOf(meta);
    const read = async (i: number): Promise<T[]> => {
      const k = parts[String(i)];
      if (!k) {
        const chunk = await this.kvs.get<T[]>(keyOf(i, gen));
        if (!Array.isArray(chunk)) throw new StoredValueIncompleteError(keyOf(i, gen));
        return chunk;
      }
      const pieces = await Promise.all(Array.from({ length: k }, (_, j) => this.kvs.get<{ part?: unknown }>(partKey(keyOf(i, gen), j))));
      const missing = pieces.findIndex((p) => typeof p?.part !== 'string');
      if (missing >= 0) throw new StoredValueIncompleteError(partKey(keyOf(i, gen), missing));
      return JSON.parse(pieces.map((p) => p!.part as string).join('')) as T[];
    };
    const chunks = await Promise.all(Array.from({ length: count }, (_, i) => read(i)));
    return chunks.flat() as T[];
  }

  /**
   * Reads the meta under metaKey and then the value it names (`read`). When a chunk it names is gone, the meta is read
   * again: a meta that changed (the value was replaced, or removed, during the read) is read anew, up to
   * CHUNKED_READ_ATTEMPTS times; a meta that did not change names a value that is truly incomplete, and the error is
   * rethrown. Answers `absent` when there is no meta (any longer).
   */
  private async readConsistent<M, R>(metaKey: string, read: (meta: M) => Promise<R>, absent: R): Promise<R> {
    let lastMeta: string | null = null;
    let lastError: unknown = null;
    for (let attempt = 0; attempt < CHUNKED_READ_ATTEMPTS; attempt++) {
      const meta = await this.kvs.get<M>(metaKey);
      if (meta === undefined || meta === null) return absent;
      const metaJson = JSON.stringify(meta);
      if (lastMeta !== null && metaJson === lastMeta) throw lastError;
      try {
        return await read(meta);
      } catch (e) {
        if (!(e instanceof StoredValueIncompleteError)) throw e;
        lastMeta = metaJson;
        lastError = e;
      }
    }
    throw lastError;
  }

  /** Every key a chunked value uses, from its meta: the chunks of its generation, and the parts of chunks stored in parts. */
  private chunkKeys(meta: { chunks?: unknown; parts?: unknown; gen?: unknown } | null | undefined, keyOf: GenKey): string[] {
    const count = typeof meta?.chunks === 'number' ? meta.chunks : 0;
    const parts = partsOf(meta);
    const gen = genOf(meta);
    const keys: string[] = [];
    for (let i = 0; i < count; i++) {
      const k = parts[String(i)] ?? 0;
      if (k === 0) keys.push(keyOf(i, gen));
      for (let j = 0; j < k; j++) keys.push(partKey(keyOf(i, gen), j));
    }
    return keys;
  }

  /** Writes one array of a run, replacing any earlier chunks of the same array. */
  async writeArray<K extends ArrayKey>(runId: string, arrayKey: K, records: Snapshot[K]): Promise<{ chunks: number }> {
    await this.indexRun(runId);
    const chunks = await this.writeChunks(records as readonly unknown[], (i, g) => snapChunkKey(runId, arrayKey, g, i), snapKey(runId, arrayKey, 'meta'), (n) => ({ chunks: n, count: records.length }));
    return { chunks };
  }

  /**
   * How many records one array of a run holds, from its meta alone (one KVS read): 0 when it was never written; null
   * when a meta names chunks but records no count (a meta an earlier version may have written).
   */
  async arrayCount(runId: string, arrayKey: ArrayKey): Promise<number | null> {
    const meta = await this.kvs.get<{ chunks?: unknown; count?: unknown }>(snapKey(runId, arrayKey, 'meta'));
    if (meta === undefined || meta === null) return 0;
    if (typeof meta.count === 'number') return meta.count;
    return typeof meta.chunks === 'number' && meta.chunks > 0 ? null : 0;
  }

  /**
   * One array of a run, whole: [] when it was never written (or was removed during the read). A read that overlaps a
   * rewrite of the array is repeated on the new meta; a chunk missing under an unchanged meta throws
   * StoredValueIncompleteError, never a shorter array.
   */
  async readArray<K extends ArrayKey>(runId: string, arrayKey: K): Promise<Snapshot[K]> {
    return (await this.readArrayScrubbed(runId, arrayKey)).records as Snapshot[K];
  }

  /** readArray, and whether the stored records held personal data that scrubStoredRecords took out. */
  private async readArrayScrubbed(runId: string, arrayKey: ArrayKey): Promise<{ records: unknown[]; changed: boolean }> {
    const keyOf: GenKey = (i, g) => snapChunkKey(runId, arrayKey, g, i);
    const records = await this.readConsistent<ChunkMeta, unknown[]>(snapKey(runId, arrayKey, 'meta'), (meta) => this.readChunks<unknown>(meta, keyOf), []);
    return scrubStoredRecords(arrayKey, records);
  }

  /**
   * Rewrites a run's filters, boards, fields, field schemes and screens when they hold personal data an earlier version stored (scrubStoredRecords):
   * the scrubbed records as a new generation, the old keys removed. An array never written is left alone. Answers the
   * arrays rewritten. Only for a run no stage is writing (a published one): the consumer calls it when it publishes.
   */
  async scrubRun(runId: string): Promise<ArrayKey[]> {
    const rewritten: ArrayKey[] = [];
    for (const k of SCRUBBED_KEYS) {
      if ((await this.kvs.get(snapKey(runId, k, 'meta'))) == null) continue;
      const { records, changed } = await this.readArrayScrubbed(runId, k);
      if (!changed) continue;
      await this.writeArray(runId, k, records as never);
      rewritten.push(k);
    }
    return rewritten;
  }

  /**
   * Reads the completed snapshot named by ct:snap:latest (or a given run). Null when no crawl has completed. The stage
   * metas come from the status the run finished with (ct:snap:<runId>:status); only when that is missing (a run still
   * going, or one stored before that key existed) from ct:crawl:current, and only when that is the same run.
   * A finishing crawl names its run in ct:snap:latest and then deletes the previous run's keys, so a read of the latest
   * run can find a chunk gone (StoredValueIncompleteError) or an array removed (read as []): when ct:snap:latest names
   * another run once the read is over, the read is repeated on that run (up to SNAPSHOT_RUN_ATTEMPTS reads; the last
   * one is answered as read, and src/resolver.ts snapshotOrThrow checks ct:snap:latest again). A chunk gone while
   * ct:snap:latest still names the run (or of a run given by id) throws, never a partial snapshot.
   */
  async readSnapshot(runId?: string): Promise<Snapshot | null> {
    for (let attempt = 1; ; attempt++) {
      const latest = runId ? { runId, asOf: '' } : await this.getLatest();
      if (!latest) return null;
      let snap: Snapshot;
      try {
        snap = await this.readSnapshotOf(latest);
      } catch (e) {
        if (runId || !(e instanceof StoredValueIncompleteError) || attempt >= SNAPSHOT_RUN_ATTEMPTS) throw e;
        const now = await this.getLatest();
        if (!now || now.runId === latest.runId) throw e;
        continue;
      }
      if (runId || attempt >= SNAPSHOT_RUN_ATTEMPTS) return snap;
      const now = await this.getLatest();
      if (!now || now.runId === latest.runId) return snap;
    }
  }

  /** One run's snapshot, as stored; it writes nothing (see the header: records are served scrubbed). */
  private async readSnapshotOf(latest: { runId: string; asOf: string }): Promise<Snapshot> {
    const [runStatus, automation, arrays] = await Promise.all([
      this.getRunStatus(latest.runId),
      this.getAutomation(),
      Promise.all(ARRAY_KEYS.map(async (k) => [k, await this.readArrayScrubbed(latest.runId, k)] as const)),
    ]);
    // ct:crawl:current only when the run's own status is missing (a run stored before that key existed)
    const current = runStatus && runStatus.runId === latest.runId ? null : await this.getCurrent();
    const status = runStatus && runStatus.runId === latest.runId ? runStatus : current && current.runId === latest.runId ? current : null;
    // a snapshot is never judged on the short copy of a stage's warnings
    const short = status ? STAGES.find((s) => hasShortWarnings(status.stages[s])) : undefined;
    if (short) throw new StoredValueIncompleteError(`${warningsKey('current', short)}:meta`);
    const snap = emptySnapshot(latest.runId, latest.asOf);
    if (status) snap.stages = status.stages;
    if (!snap.asOf && status) snap.asOf = status.finishedAt ?? status.startedAt;
    for (const [k, { records }] of arrays) (snap as unknown as Record<string, unknown>)[k] = records;
    snap.automation = automation;
    return snap;
  }

  /**
   * Removes every key of a run: each array's meta, then the chunks it named (the same for the stage warnings its status
   * kept outside), then whatever a listing of ct:snap:<runId>: still finds: by then only keys no meta names (chunks of a
   * write or a delete that stopped part way), so the listing does not read the run's data. Its run index entry goes
   * last, so a later deleteRunsExcept still finds a run whose delete stopped part way.
   * The meta goes first, so a delete that stops part way never leaves a meta naming chunks that are gone (a reader would
   * get StoredValueIncompleteError for good); the chunks it leaves are found by the prefix listing of a later delete.
   * Answers how many keys were deleted.
   */
  async deleteRun(runId: string): Promise<number> {
    let removed = 0;
    for (const k of ARRAY_KEYS) {
      const metaKey = snapKey(runId, k, 'meta');
      const meta = await this.kvs.get<ChunkMeta>(metaKey);
      if (!meta) continue;
      const keys = this.chunkKeys(meta, (i, g) => snapChunkKey(runId, k, g, i));
      await this.kvs.delete(metaKey);
      for (const key of keys) await this.kvs.delete(key);
      removed += keys.length + 1;
    }
    // the stage warnings its status kept outside (written before the status, so looked for whether or not it exists)
    for (const stage of STAGES) {
      const { metaKey, keyOf } = this.warningsKeyOf({ runId }, stage);
      const meta = await this.kvs.get<ChunkMeta>(metaKey);
      if (!meta) continue;
      const keys = this.chunkKeys(meta, keyOf);
      await this.kvs.delete(metaKey);
      for (const key of keys) await this.kvs.delete(key);
      removed += keys.length + 1;
    }
    if ((await this.kvs.get(runStatusKey(runId))) != null) {
      await this.kvs.delete(runStatusKey(runId));
      removed += 1;
    }
    const leftovers = await this.kvs.listKeys(`ct:snap:${runId}:`);
    for (const key of leftovers) await this.kvs.delete(key);
    await this.kvs.delete(runIndexKey(runId));
    this.indexedRuns.delete(runId);
    return removed + leftovers.length;
  }

  /**
   * Removes the keys of every run except `keep` (the latest snapshot, and the current run while it is wanted): a
   * failed run, one replaced while it was stale, or one killed before it finished leaves its arrays behind, and no
   * other call removes them. Finds the runs by listing the run index (`ct:run:`, one small value per run), never
   * `ct:snap:` (the Forge query answers each key with its value: that would read every chunk of the run kept and of
   * each run removed, and on a large site the per-minute read limit refuses it). A run an earlier version stored has
   * no index entry until indexLegacyRuns finds it. The runs go one by one, so a run whose delete fails stays in the
   * index for the next call. Answers the runs removed and how many keys went.
   */
  async deleteRunsExcept(keep: readonly string[]): Promise<{ runIds: string[]; keys: number }> {
    const keeping = new Set(keep);
    const runIds = new Set<string>();
    for (const key of await this.kvs.listKeys(RUN_INDEX_PREFIX)) {
      const runId = key.slice(RUN_INDEX_PREFIX.length);
      if (runId !== '' && !keeping.has(runId)) runIds.add(runId);
    }
    let keys = 0;
    for (const runId of runIds) keys += await this.deleteRun(runId);
    return { runIds: [...runIds], keys };
  }

  /**
   * Puts the runs earlier versions stored (no ct:run: entry) in the run index, once per installation; deleteRunsExcept
   * then removes each of them but the ones it keeps. Called at every crawl invocation until it is done.
   * The run ct:snap:latest names is indexed first, by name: the snapshot an earlier version published goes when the next
   * run is published, even while the listing below cannot finish. The other runs (failed or killed runs an earlier
   * version could not remove) are found by listing `ct:snap:`, which reads every value it lists: one page at a time, at
   * most `maxBytes` (LEGACY_LISTING_SLICE_BYTES) per call, going on at the next call from the cursor ct:runs:indexing
   * keeps. At the end it sets ct:runs:indexed. A page that fails ends the call with its error (a later call goes on),
   * and a saved cursor that the query no longer takes (an error other than the read limit, on the first page) is
   * dropped, so a later call starts over. Any other KVS error is thrown. After LEGACY_LISTING_MAX_TRIES calls without reaching the end the listing is given up and
   * ct:runs:indexed set. Without listKeysPage (a KVS seam that only lists whole) the listing is made at once.
   */
  async indexLegacyRuns(maxBytes: number = LEGACY_LISTING_SLICE_BYTES): Promise<LegacyIndexing> {
    if ((await this.kvs.get(KEY_RUNS_INDEXED)) != null) return { found: [], done: true, gaveUp: false };
    const found: string[] = [];
    const seen = new Set<string>();
    const take = async (runId: string): Promise<void> => {
      if (seen.has(runId)) return;
      seen.add(runId);
      if (this.indexedRuns.has(runId) || (await this.kvs.get(runIndexKey(runId))) != null) {
        this.indexedRuns.add(runId);
        return;
      }
      await this.indexRun(runId);
      found.push(runId);
    };
    const latest = await this.getLatest();
    if (latest && latest.runId !== '') await take(latest.runId);
    const runOf = (key: string): string | null => {
      const rest = key.slice('ct:snap:'.length);
      const colon = rest.indexOf(':');
      return colon > 0 ? rest.slice(0, colon) : null;
    };
    const listPage = this.kvs.listKeysPage?.bind(this.kvs);
    if (!listPage) {
      for (const key of await this.kvs.listKeys('ct:snap:')) {
        const runId = runOf(key);
        if (runId !== null) await take(runId);
      }
      await this.kvs.set(KEY_RUNS_INDEXED, { v: 1 });
      return { found, done: true, gaveUp: false };
    }
    const saved = await this.kvs.get<Partial<LegacyListingProgress>>(KEY_RUNS_INDEXING);
    const tries = (typeof saved?.tries === 'number' ? saved.tries : 0) + 1;
    const savedCursor = typeof saved?.cursor === 'string' ? saved.cursor : null;
    if (tries > LEGACY_LISTING_MAX_TRIES) {
      await this.kvs.set(KEY_RUNS_INDEXED, { v: 1, gaveUp: true });
      await this.kvs.delete(KEY_RUNS_INDEXING);
      return { found, done: true, gaveUp: true };
    }
    let cursor = savedCursor;
    let bytes = 0;
    let pages = 0;
    for (;;) {
      let page;
      try {
        page = await listPage('ct:snap:', { cursor, limit: LEGACY_LISTING_PAGE });
      } catch (e) {
        const dropCursor = pages === 0 && cursor !== null && !isKvsRateLimit(e);
        await this.kvs.set(KEY_RUNS_INDEXING, { cursor: dropCursor ? null : cursor, tries } satisfies LegacyListingProgress);
        return { found, done: false, gaveUp: false, error: e };
      }
      pages += 1;
      for (const key of page.keys) {
        const runId = runOf(key);
        if (runId !== null) await take(runId);
      }
      bytes += page.bytes;
      if (page.cursor === null) {
        await this.kvs.set(KEY_RUNS_INDEXED, { v: 1 });
        await this.kvs.delete(KEY_RUNS_INDEXING);
        return { found, done: true, gaveUp: false };
      }
      cursor = page.cursor;
      if (bytes >= maxBytes) {
        await this.kvs.set(KEY_RUNS_INDEXING, { cursor, tries } satisfies LegacyListingProgress);
        return { found, done: false, gaveUp: false };
      }
    }
  }

  /**
   * The stored import, whole: its summary, refs and rule ids all from the one meta that names them. A read that overlaps
   * a replace (an automation.import part landing) is repeated on the new meta, so it answers the old import or the new
   * one, never the old summary with refs or ids missing; a chunk missing under an unchanged meta throws
   * StoredValueIncompleteError.
   */
  async getAutomation(): Promise<AutomationImport | null> {
    return this.readConsistent<AutoMeta, AutomationImport | null>(KEY_AUTO, (meta) => this.readAutomation(meta), null);
  }

  private async readAutomation(meta: AutoMeta): Promise<AutomationImport> {
    const { chunks, refCount: _refCount, refs: legacyRefs, ruleIds: legacyIds, parts, gen, ids: idsDesc, ...rest } = meta;
    const refs = Array.isArray(legacyRefs) ? legacyRefs : await this.readChunks<AutomationRef>({ chunks, parts, gen }, autoKey);
    let ruleIds: string[];
    if (isIdsDesc(idsDesc)) ruleIds = await this.readChunks<string>(idsDesc, autoIdsKey);
    else if (Array.isArray(legacyIds)) ruleIds = legacyIds;
    else {
      const ids = await this.kvs.get<ChunkMeta>(KEY_AUTO_IDS);
      ruleIds = ids ? await this.readChunks<string>(ids, autoIdsKey) : [];
    }
    return { ...rest, ruleIds, refs };
  }

  /**
   * Replaces the import atomically. The rule ids' chunks and the refs' chunks of a new write generation go under new keys,
   * then one set of ct:auto:import names both (its own refs descriptor and `ids`), and only then are the previous
   * import's keys removed. A write that fails part way leaves ct:auto:import naming the previous import, whose keys it
   * never touched, so getAutomation answers the previous import whole: never new ids next to old refs.
   * (An import stored by an earlier version names its ids in a separate ct:auto:import:ids meta; it is read, and removed by
   * the next write.)
   */
  async setAutomation(value: AutomationImport | null): Promise<void> {
    const old = await this.kvs.get<AutoMeta>(KEY_AUTO);
    const legacyIds = isIdsDesc(old?.ids) ? undefined : await this.kvs.get<ChunkMeta>(KEY_AUTO_IDS);
    const oldIds = isIdsDesc(old?.ids) ? old.ids : legacyIds;
    const oldKeys = [...this.chunkKeys(Array.isArray(old?.refs) ? null : old, autoKey), ...this.chunkKeys(oldIds, autoIdsKey)];
    if (value === null) {
      // the meta first, so a clear that stops part way never leaves ct:auto:import naming chunks that are gone
      await this.kvs.delete(KEY_AUTO);
      await this.kvs.delete(KEY_AUTO_IDS);
      for (const key of oldKeys) await this.kvs.delete(key);
      for (const key of await this.kvs.listKeys(`${KEY_AUTO}:`)) await this.kvs.delete(key);
      return;
    }
    const { refs, ruleIds, ...rest } = value;
    // one generation past both old ones, so no new key is a key the previous import still uses
    const gen = Math.max(genOf(old), genOf(oldIds)) + 1;
    const ids = await this.writeChunkData(ruleIds, autoIdsKey, gen);
    const refsDesc = await this.writeChunkData(refs, autoKey, gen);
    const meta: AutoMeta = { ...rest, chunks: refsDesc.chunks, refCount: refs.length, gen, ...(refsDesc.parts ? { parts: refsDesc.parts } : {}), ids: { ...ids, count: ruleIds.length } };
    await this.kvs.set(KEY_AUTO, meta);
    for (const key of oldKeys) await this.kvs.delete(key);
    if (legacyIds) await this.kvs.delete(KEY_AUTO_IDS);
  }

  /** The cached site base URL (https://<site>.atlassian.net), or null when never cached. */
  async getSiteBaseUrl(): Promise<string | null> {
    const v = await this.kvs.get<{ baseUrl?: unknown }>(KEY_BASE_URL);
    return v && typeof v.baseUrl === 'string' && v.baseUrl.length > 0 ? v.baseUrl : null;
  }

  async setSiteBaseUrl(baseUrl: string): Promise<void> {
    await this.kvs.set(KEY_BASE_URL, { baseUrl });
  }
}

export type { Stage };
