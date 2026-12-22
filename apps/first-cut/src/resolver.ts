// The resolver: the ten methods of src/api.ts over the store and the Jira seam. Every method answers `Answer<T>`;
// a thrown error becomes `{ ok: false, error: { code, message } }` and never a stack trace. An AnswerError carries its
// own code and plain message (BAD_REQUEST for a malformed change, NOT_ON_THIS_SITE for a change that does not fit the
// site's field model); otherwise the code is the error's message when that message is an UPPER_SNAKE token
// (FIELD_NOT_FOUND, NO_SNAPSHOT, CRAWL_RUNNING, ...), else INTERNAL. The error answer and the payload checks live in
// src/resolver-deps.ts, which the fixture transport (ui/src/transport-fixture.ts) uses too.
//
// Every method Forge dispatches first passes an admin gate (makeAdminGate): the caller's accountId must hold Jira's
// global ADMINISTER permission, else the answer is FORBIDDEN (ADMIN_CHECK_FAILED when Jira does not answer the check;
// when Jira refuses it because the app's hourly quota of Jira calls is spent, the message names when to try again).
//
// Nothing outlives an invocation: Forge's Node.js runtime rules forbid keeping customer or tenant data in global state
// between invocations, so the resolver keeps no snapshot, admin answer or other site data at module level. Each
// snapshot-backed call reads what it needs from KVS. snapshot.coverage reads only the run's status and the automation
// import's summary (coverageFromStatus), not the whole snapshot, to spare Forge's per-installation KVS read quota
// (4000 read units a minute, one unit per 10 KB read). fields.list, field.options and the "Make required" count read
// only the arrays their answer is built from (readSnapshotParts with FIELDS_LIST_PARTS, FIELD_PAGE_PARTS,
// REQUIRED_COUNT_PARTS); field.options also answers the field's own FieldSummary, so the Field page asks for no
// fields.list page (each page reads every list array); field.impact reads the whole snapshot, since every change kind can reach any array. An
// automation export sent in parts is staged part by part and stored once, at its last part (importAutomationPart), so a
// part's storage cost follows its own size, not the size of everything imported before it.
//
// The app stores no field description (an admin's free text can name a person): field.options reads the field's
// description live from Jira (readLiveFieldDescription) and answers it as `liveDescription`; it is never written to KVS
// or a log, and a failed read leaves it out and changes nothing else in the answer.
//
// No @forge platform import here: `buildResolverDefinitions(deps)` takes the seams, and src/index.ts passes the Forge
// adapters. @forge/resolver itself is a plain dispatcher (no platform calls), so it runs in tests as it does in Forge.
import Resolver from '@forge/resolver';
import type { Answer, AnswerOf, MethodName, PayloadOf } from './api';
import { METHOD_NAMES, RESUME_WAITING_RUN_MS } from './api';
import { SHARE_WAIT_CAUSE, nextDelaySeconds, parseWaitCursor, resumeWaitingRun } from './crawl/long-wait';
import type { JiraFetch } from './jira/fetch';
import type { AutomationImport, CrawlStatus, Snapshot, Stage } from './model/types';
import { STAGES, emptySnapshot, numericFieldId } from './model/types';
import type { KvsLike } from './store/kvs';
import { outsideSchemeWarning } from './impact/outside-schemes';
import { StoredValueIncompleteError } from './store/snapshot-store';
import type { ArrayKey, CrawlWait, SnapshotStore } from './store/snapshot-store';
import {
  ADMIN_CHECK_FAILED, AnswerError, ERROR_MESSAGES, FORBIDDEN, JQL_CHECK_PATH, checkChangeAgainst, clearImportStaging, coverageOf, emptyValuesJql, crawlStartPayloadOf, fieldIdOf, fieldOptionsAnswerOf, fieldsListAnswerOf, fieldsListOffsetOf, importAutomationPart, jiraAdminCheck, jiraLongWaitOf, jqlCheckErrorsOf, makeRunId,
  packImpactReport, pageImpactOf, parseChange, parseValueCountPayload, readLiveFieldDescription, toAnswerError, uncountableAnswer, VALUE_COUNT_APPROXIMATE_NOTE, valueCountStatusNote,
} from './resolver-deps';
import type { AdminCheck, FieldOptionsAnswer } from './resolver-deps';

export {
  ADMIN_CHECK_FAILED,
  AnswerError,
  BAD_REQUEST,
  ERROR_MESSAGES,
  FORBIDDEN,
  IMPORT_PARTS_MISSING,
  IMPORT_STAGING_KEY,
  importAutomationPart,
  jiraAdminCheck,
  FIELD_CONFIGURATIONS_REFUSAL,
  FIELD_NAME_MAX,
  LOCKED_CONTEXT_REFUSAL,
  LOCKED_FIELD_REFUSAL,
  NAME_TOO_LONG_REFUSAL,
  NOTHING_NEWLY_REQUIRED,
  NOT_ON_THIS_SITE,
  SAME_NAME_REFUSAL,
  UNKNOWN_MODEL_REFUSAL,
  checkChangeAgainst,
  configLacksFieldRefusal,
  contextsReadIn,
  coverageOf,
  emptyValuesJql,
  fieldOptionsAnswerOf,
  jiraLongWaitOf,
  JIRA_QUOTA_REASON_PREFIX,
  LONG_RETRY_AFTER_S,
  longWaitTime,
  makeBaseUrlProvider,
  mergeAutomationImport,
  mergeAutomationImportPart,
  nameLengthRefusal,
  parseChange,
  parseValueCountPayload,
  readLiveFieldDescription,
  renameRefusal,
  schemeChangeRefusal,
  schemeLacksFieldForRemoveRefusal,
  schemeLacksFieldRefusal,
  schemeRemoveNotAllowedRefusal,
  schemeRequiredNotAllowedRefusal,
  screenLacksFieldRefusal,
  siteBaseUrl,
  toAnswerError,
  unlistedContextProjectIds,
  unreachedConfigIds,
  VALUE_COUNT_APPROXIMATE_NOTE,
  VALUE_COUNT_RETRY,
  valueCountNoteAsksRetry,
  valueCountStatusNote,
  workTypeRequiredByScheme,
  workTypesByScheme,
} from './resolver-deps';
export type { AdminCheck, FieldOptionsAnswer, JiraLongWait, RequiredInScope, ValueCountPayload } from './resolver-deps';

export interface ResolverDeps {
  store: SnapshotStore;
  fetch: JiraFetch;
  /** puts the run on the crawl queue; the consumer (src/crawl/consumer.ts) runs the stages */
  enqueueCrawl: (runId: string) => Promise<void>;
  /**
   * Pushes one crawl event as the consumer does (src/forge/queue.ts enqueueCrawlEvent), delayed when asked. crawl.start
   * uses it to go on with a run that was waiting out Jira's hourly limit when its chain of delayed wait events stopped
   * (src/crawl/long-wait.ts resumeWaitingRun). Left out, crawl.start always starts a new run.
   */
  enqueueCrawlEvent?: (event: { runId: string; stage: Stage; cursor: string | null }, options?: { delayInSeconds?: number }) => Promise<void>;
  appInfo: () => { appVersion: string | null; environment: string | null };
  now: () => Date;
  baseUrl: () => Promise<string | null>;
  /** random source for run ids; tests pass a fixed one */
  random?: () => number;
  /**
   * Whether an account is a Jira admin, for the gate buildResolverDefinitions puts in front of every method. Left out,
   * the gate asks Jira through `fetch` (jiraAdminCheck). buildResolverMethods (the local runner) has no caller and no gate.
   */
  isJiraAdmin?: AdminCheck;
  /**
   * The stored automation import's summary without its refs and rule ids (automationSummaryOf: its KVS meta, one small
   * read): null when no import is stored, undefined when the meta does not hold the summary. snapshot.coverage uses it to
   * answer without reading the whole snapshot. Left out (or undefined), snapshot.coverage reads the whole snapshot.
   */
  automationSummary?: () => Promise<AutomationSummary | null | undefined>;
  /**
   * Where the parts of an automation import sent in several calls wait for the last one (src/resolver-deps.ts
   * importAutomationPart, under ct:auto:import:staging): the KVS. Left out (the local runner), each part is merged into
   * the stored import as it arrives, which reads and rewrites the whole import on every part.
   */
  importStaging?: KvsLike;
}

/** What snapshot.coverage reads of the automation import. */
export type AutomationSummary = Pick<AutomationImport, 'importedAt' | 'ruleCount'>;

/**
 * The KVS key of the stored automation import's meta (src/store/snapshot-store.ts, ct:auto:import): the import without
 * its refs and rule ids, plus the descriptors of their chunks. A clear deletes it.
 */
export const AUTOMATION_META_KEY = 'ct:auto:import';

/** The automationSummary dep over a KVS: importedAt and ruleCount from the import's meta. One small KVS read. */
export function automationSummaryOf(kvs: Pick<KvsLike, 'get'>): () => Promise<AutomationSummary | null | undefined> {
  return async () => {
    const meta = await kvs.get<Record<string, unknown>>(AUTOMATION_META_KEY);
    if (meta === undefined || meta === null) return null;
    const { importedAt, ruleCount } = meta;
    return typeof importedAt === 'string' && typeof ruleCount === 'number' ? { importedAt, ruleCount } : undefined;
  };
}

/**
 * The arrays fields.list reads: those src/impact/engine.ts fieldSummaries (and the index it builds) uses for the counts
 * and the reach, the filters (src/resolver-deps.ts pageFieldSummaries counts the `text ~` searches with a free-text
 * field's filters and boards, and the crawl records no reference for them), plus the automation import. Not read: workflows and
 * workflow schemes, screens and screen schemes, system fields, work types, field configurations and their schemes.
 * test/resolver.test.ts ("KVS reads: ...") checks on every fixture that the answer equals the one from the whole snapshot.
 */
export const FIELDS_LIST_PARTS: readonly ArrayKey[] = [
  'fields', 'projects', 'contexts', 'screenFieldUses', 'fieldConfigItems', 'workflowRuleRefs', 'jqlFieldRefs', 'filters', 'boards', 'requestTypes',
  'fieldSchemes', 'fieldSchemeItems', 'projectWorkTypes',
];

/**
 * The arrays fieldOptions and withWorkTypesByScheme use (projects, contexts, screens, field configurations and their
 * schemes, field schemes, work types). No automation import, filters, JQL references, boards, request types or workflows.
 */
export const FIELD_OPTIONS_PARTS: readonly ArrayKey[] = [
  'fields', 'projects', 'contexts', 'screens', 'screenFieldUses', 'fieldConfigs', 'fieldConfigItems', 'fieldConfigSchemes',
  'fieldSchemes', 'fieldSchemeItems', 'workTypes', 'projectWorkTypes',
];

/**
 * The arrays field.options reads (with the automation import): FIELD_OPTIONS_PARTS and FIELDS_LIST_PARTS, since its
 * answer carries the field's own FieldSummary. The Field page then needs no fields.list call: on a site whose list
 * takes several pages, each page reads every list array again, and the Field page would read them all to show one row.
 */
export const FIELD_PAGE_PARTS: readonly ArrayKey[] = [...new Set<ArrayKey>([...FIELD_OPTIONS_PARTS, ...FIELDS_LIST_PARTS])];

/**
 * The arrays the "Make required" count (field.valueCount with requiredIn) reads: what checkChangeAgainst and the
 * engine's data row for that change (src/impact/change-scheme.ts, F-26: the projects and work types that become
 * required) are built from. The other rows of that report are not part of the answer.
 */
export const REQUIRED_COUNT_PARTS: readonly ArrayKey[] = ['fields', 'projects', 'fieldSchemes', 'fieldSchemeItems', 'workTypes', 'projectWorkTypes'];

/** How many times a snapshot read is tried when a finishing crawl replaces the snapshot under it. */
export const SNAPSHOT_READ_ATTEMPTS = 3;

/** A run whose last event is older than this is treated as dead and may be restarted. */
export const STALE_RUN_MS = 20 * 60 * 1000;

type Handler<M extends MethodName> = (payload: PayloadOf<M>) => Promise<AnswerOf<M>>;
type Handlers = { [M in MethodName]: Handler<M> };

export function pendingStatus(runId: string, startedAt: string): CrawlStatus {
  return { runId, startedAt, finishedAt: null, state: 'running', stages: emptySnapshot(runId, startedAt).stages, lastEventAt: null };
}

/** True when the status says running and its last sign of life is less than STALE_RUN_MS old. */
export function isLiveRun(status: CrawlStatus | null, now: Date): boolean {
  if (!status || status.state !== 'running') return false;
  const last = Date.parse(status.lastEventAt ?? status.startedAt);
  if (!Number.isFinite(last)) return false;
  return now.getTime() - last < STALE_RUN_MS;
}

/**
 * True when crawl.start without `fresh` goes on with `status` instead of starting a new run (resumeWaitingRun): the run
 * is running but not live (its chain of wait events stopped), it has been silent for less than RESUME_WAITING_RUN_MS,
 * and the records of its wait (ct:crawl:wait and the expected wait event) are its own. Past that silence the stages the
 * run finished are too old to publish under the "as of" of a run that finishes now, so a new run starts.
 */
export async function waitingRunResumable(store: Pick<SnapshotStore, 'getCrawlWait' | 'getExpectedEvent'>, status: CrawlStatus | null, now: Date): Promise<boolean> {
  if (!status || status.state !== 'running' || isLiveRun(status, now)) return false;
  const last = Date.parse(status.lastEventAt ?? status.startedAt);
  if (!Number.isFinite(last) || now.getTime() - last >= RESUME_WAITING_RUN_MS) return false;
  const [wait, expected] = await Promise.all([store.getCrawlWait(), store.getExpectedEvent()]);
  return wait !== null && wait.runId === status.runId && expected !== null && expected.runId === status.runId && parseWaitCursor(expected.cursor) !== null;
}

/**
 * True when some stage of `status` shows a waiting line (`<stage>: waiting: ...`, src/crawl/long-wait.ts showWaiting),
 * whatever the wait's cause: the same test the Overview page uses to call a run waiting (ui/src/pages/Overview.tsx
 * waitingCause).
 */
export function showsWaitingLine(status: CrawlStatus): boolean {
  return STAGES.some((s) => status.stages[s].warnings.some((w) => w.startsWith(`${s}: waiting: `)));
}

/**
 * How long before its wait ends a run waiting on this installation's hourly share can still be replaced
 * (shareWaitReplaceable): the delayed event that wakes the run is due at the end of the wait, and must not start reading
 * while crawl.start replaces the run.
 */
export const SHARE_REPLACE_MARGIN_MS = 2 * 60 * 1000;

/**
 * True when `status` is a run that only waits for the next UTC hour because this installation spent its hourly share of
 * Jira's pool (src/crawl/long-wait.ts nextShareWait), so Start a new crawl (crawl.start `fresh`) may replace it although
 * it is live. A share wait counts toward no limit of the run's waits, so on a large site such a run lasts as many hours
 * as its points need, and its delayed wait events keep it live the whole time: without this the admin could neither stop
 * nor restart it. Only while nothing of the run reads (shareWaitOf): the replace window is open while the wait ends more
 * than SHARE_REPLACE_MARGIN_MS from now. A new run keeps to the same hourly share (ct:crawl:points counts every run of the
 * installation), so replacing the run spends no more of Jira's pool in the hour.
 */
export async function shareWaitReplaceable(store: Pick<SnapshotStore, 'getCrawlWait' | 'getExpectedEvent'>, status: CrawlStatus | null, now: Date): Promise<boolean> {
  const wait = await shareWaitOf(store, status);
  // not near the run's next wait event either (shareReplaceState, SHARE_HOP_GUARD_MS)
  return wait !== null && status !== null && shareReplaceState(status, wait.until, now).replaceable;
}

/**
 * The run's own wait on this installation's hourly share, when `status` is a running run that only waits on it: the
 * stage ct:crawl:wait names shows the share's waiting line and has not finished (it is 'running' when the wait came at
 * one of its checkpoints, or 'pending' when the share was spent before it started: a stage that does not checkpoint, the
 * last batch of a stage, or an earlier run that spent the hour's share), ct:crawl:wait is a share wait of the run, and
 * the expected-event record names the run's wait event. `until`: when the wait ends (ms since the epoch). Null
 * otherwise, and for a wait whose end is not a time.
 */
export async function shareWaitOf(store: Pick<SnapshotStore, 'getCrawlWait' | 'getExpectedEvent'>, status: CrawlStatus | null): Promise<{ until: number; record: CrawlWait } | null> {
  if (!status || status.state !== 'running' || shareWaitingStages(status).length === 0) return null;
  const [wait, expected] = await Promise.all([store.getCrawlWait(), store.getExpectedEvent()]);
  if (wait === null || wait.runId !== status.runId || wait.share !== true) return null;
  if (!shareWaitingStages(status).includes(wait.stage)) return null;
  if (expected === null || expected.runId !== status.runId || parseWaitCursor(expected.cursor) === null) return null;
  const until = Date.parse(wait.until);
  return Number.isFinite(until) ? { until, record: wait } : null;
}

/**
 * The stages of the run that show the waiting line of a wait on this installation's hourly share and have not finished
 * ('running', or 'pending' when the run waits before the stage starts).
 */
function shareWaitingStages(status: CrawlStatus): Stage[] {
  return STAGES.filter((s) => {
    const meta = status.stages[s];
    return (meta.status === 'running' || meta.status === 'pending') && meta.warnings.some((w) => w.startsWith(`${s}: waiting: ${SHARE_WAIT_CAUSE}`));
  });
}

/**
 * The CRAWL_RUNNING refusal of Start a new crawl (crawl.start `fresh`) for a run that waits on this site's share but
 * whose wait ends within SHARE_REPLACE_MARGIN_MS: it goes on by itself in a moment, so it is no longer replaced. Also
 * from half a minute before its last wait event when that event leaves no replace window after it (shareWindowEndsAtHop).
 */
export const SHARE_WAIT_ENDING_REFUSAL =
  'The crawl is about to go on by itself after its wait for the next hour, so it can no longer be replaced. Wait for it to finish.';

/**
 * How long before the next wait event of a share-waiting run is due Start a new crawl (crawl.start `fresh`) stops
 * replacing the run, until that event has been handled. Each such event (src/crawl/consumer.ts takeWaitEvent) reads the
 * run's status and wait records and then writes the status and its next event: a replace between those reads and writes
 * would be undone, the old run written back over the new one. The event is pushed with its delay right after it writes
 * the status's lastEventAt, and a delayed event is not delivered early, so it is due no sooner than
 * nextShareHopDueMs says.
 */
export const SHARE_HOP_GUARD_MS = 30 * 1000;

/**
 * When the next wait event of a run waiting until `until` (ms since the epoch) is due: the run's lastEventAt (written by
 * the event or wait that pushed it, just before the push) plus the delay it was pushed with (src/crawl/long-wait.ts
 * nextDelaySeconds). Null when lastEventAt is not a time.
 */
export function nextShareHopDueMs(status: CrawlStatus, until: number): number | null {
  const last = Date.parse(status.lastEventAt ?? '');
  if (!Number.isFinite(last)) return null;
  return last + (until > last ? nextDelaySeconds(new Date(until), new Date(last)) * 1000 : 0);
}

/**
 * The CRAWL_RUNNING refusal of Start a new crawl within SHARE_HOP_GUARD_MS of the waiting run's next wait event, or
 * after it is due while it has not been handled yet.
 */
export const SHARE_WAIT_HOP_REFUSAL =
  'The waiting crawl is about to record its wait again, so it cannot be replaced right now. Try Start a new crawl again in a minute.';

/**
 * How long after it was due a wait event of a share-waiting run that has not been handled counts as late (its lastEventAt
 * has not moved on). A delayed event is normally handled within seconds of its time; one this late may never come (a
 * lost event), and the run then stays live, and not replaceable, until STALE_RUN_MS after its last event.
 */
export const SHARE_HOP_LATE_MS = 60 * 1000;

/**
 * How long after the next wait event is due the page reads crawl.status again to see Start a new crawl offered again
 * (crawl.status `replaceCheckAt`): time for the event to be handled.
 */
export const SHARE_HOP_READ_MARGIN_MS = 20 * 1000;

/**
 * True when a share-waiting run's next wait event, due at `hop` (ms since the epoch), leaves no replace window after it:
 * the wait (until `until`) ends SHARE_REPLACE_MARGIN_MS or less after the page reads the status again once the event is
 * handled (`hop` plus SHARE_HOP_READ_MARGIN_MS). The window that closes for that event then closes for good: the run goes
 * on by itself when its wait ends. Hops are MAX_EVENT_DELAY_S apart, so this is the last hop of some waits.
 */
export function shareWindowEndsAtHop(hop: number, until: number): boolean {
  return until - SHARE_REPLACE_MARGIN_MS <= hop + SHARE_HOP_READ_MARGIN_MS;
}

/** The part of the crawl.status answer that says whether, and until when, Start a new crawl replaces a share-waiting run. */
export type ShareReplaceState = Pick<AnswerOf<'crawl.status'>, 'replaceable' | 'replaceableUntil' | 'replaceHeld' | 'nextCheckAt' | 'replaceCheckAt' | 'staleAt'> & { replaceable: boolean };

/**
 * Whether Start a new crawl (crawl.start `fresh`) replaces `status`, a live run waiting on this site's share until `until`
 * (ms since the epoch), at `now`, and what the page needs to keep its button right without reading the status more often:
 * - replaceable until the earlier of the wait's end less SHARE_REPLACE_MARGIN_MS and SHARE_HOP_GUARD_MS before the run's
 *   next wait event (nextShareHopDueMs). When the window closes for that event, `nextCheckAt` and `replaceCheckAt` (the
 *   event's time plus SHARE_HOP_READ_MARGIN_MS) say when it reopens;
 * - held ('due') from SHARE_HOP_GUARD_MS before that event until SHARE_HOP_LATE_MS after it, while it has not been
 *   handled. `replaceCheckAt`: when the page reads the status again;
 * - held ('late') after that: the event may never come. `staleAt`: when the run counts as stalled (its last event plus
 *   STALE_RUN_MS), and a new crawl can be started; the page reads the status again then;
 * - not replaceable, and not held, within SHARE_REPLACE_MARGIN_MS of the wait's end (it goes on by itself) or when the
 *   run's lastEventAt is not a time;
 * - when the next wait event comes so near the wait's end that no window is left once it is handled
 *   (shareWindowEndsAtHop): replaceable until SHARE_HOP_GUARD_MS before the event with no `nextCheckAt` or
 *   `replaceCheckAt` (nothing is offered again), and from then on not replaceable and not held, as within the margin.
 * crawl.status answers this and crawl.start refuses on the same terms, so the page never offers a start that is refused.
 */
export function shareReplaceState(status: CrawlStatus, until: number, now: Date): ShareReplaceState {
  const t = now.getTime();
  const iso = (ms: number) => new Date(ms).toISOString();
  const end = until - SHARE_REPLACE_MARGIN_MS;
  if (end <= t) return { replaceable: false };
  const hop = nextShareHopDueMs(status, until);
  if (hop === null) return { replaceable: false };
  const guardFrom = hop - SHARE_HOP_GUARD_MS;
  // the window opens again after the event only when the wait still ends more than SHARE_REPLACE_MARGIN_MS after the
  // page reads the status again (replaceCheckAt): otherwise it closes for good at the event's guard (shareWindowEndsAtHop)
  const reopens = !shareWindowEndsAtHop(hop, until);
  if (t < guardFrom) {
    if (end <= guardFrom) return { replaceable: true, replaceableUntil: iso(end) };
    if (!reopens) return { replaceable: true, replaceableUntil: iso(guardFrom) };
    return { replaceable: true, replaceableUntil: iso(guardFrom), nextCheckAt: iso(hop), replaceCheckAt: iso(hop + SHARE_HOP_READ_MARGIN_MS) };
  }
  // from the event's guard to the margin before the wait's end: nothing to offer again, the run goes on by itself
  if (!reopens) return { replaceable: false };
  if (t < hop + SHARE_HOP_LATE_MS) {
    const again = t < hop + SHARE_HOP_READ_MARGIN_MS ? hop + SHARE_HOP_READ_MARGIN_MS : hop + SHARE_HOP_LATE_MS;
    return { replaceable: false, replaceHeld: 'due', nextCheckAt: iso(hop), replaceCheckAt: iso(again) };
  }
  // nextShareHopDueMs is null when lastEventAt is not a time, so it is one here
  const stale = Date.parse(status.lastEventAt ?? '') + STALE_RUN_MS;
  return { replaceable: false, replaceHeld: 'late', nextCheckAt: iso(hop), staleAt: iso(stale), replaceCheckAt: iso(stale + 1000) };
}

/** `ms` as HH:MM UTC, with the date when it is not the UTC date of `now`; rounded up to the minute when `up`. */
function utcMinute(ms: number, now: Date, up = false): string {
  const m = up ? Math.ceil(ms / 60_000) * 60_000 : Math.floor(ms / 60_000) * 60_000;
  const iso = new Date(m).toISOString();
  const hm = `${iso.slice(11, 16)} UTC`;
  return iso.slice(0, 10) === now.toISOString().slice(0, 10) ? hm : `${hm} on ${iso.slice(0, 10)}`;
}

/**
 * The CRAWL_RUNNING refusal of Start a new crawl while the waiting run's wait event, due at `nextCheckAt`, is more than
 * SHARE_HOP_LATE_MS late (shareReplaceState 'late'). `staleAt`: when the run counts as stalled.
 */
export function shareWaitLateRefusal(nextCheckAt: string, staleAt: string, now: Date): string {
  const minutes = Math.round(STALE_RUN_MS / 60_000);
  return (
    `The waiting crawl's check due at ${utcMinute(Date.parse(nextCheckAt), now)} has not been recorded yet, so the crawl cannot be replaced now. ` +
    `If the check comes, Start a new crawl can replace it. If the crawl stays silent, a new crawl can be started from ${utcMinute(Date.parse(staleAt), now, true)}, ${minutes} minutes after its last check.`
  );
}

/**
 * The CRAWL_RUNNING answer of Start a new crawl when, once the new run was queued, the run it replaced is the current run
 * again: a wait event of that run wrote its status at the same moment. The new run's queued event then finds another
 * run current and does nothing.
 */
export const REPLACED_RUN_KEPT_REFUSAL =
  'The crawl it was to replace recorded its wait at the same moment and is still the current run, so the new crawl did not start. Try Start a new crawl again in a minute.';

/**
 * The CRAWL_RUNNING answer of crawl.start when, once the new run was queued, another run is the current one: a start from
 * another page at the same moment. The new run's queued event then finds another run current and does nothing.
 */
export const OTHER_RUN_STARTED_REFUSAL =
  'Another crawl was started at the same moment and is now the current run, so this one did not start.';

/** The ten methods as plain async functions of their payload (they throw; `wrap` turns throws into Answers). */
export function buildHandlers(deps: ResolverDeps): Handlers {
  const { store, fetch: jiraFetch } = deps;

  /**
   * The latest snapshot, read whole. A crawl that finishes names its run in ct:snap:latest and then deletes the previous
   * run's keys (src/crawl/consumer.ts finish), so a read that started on the previous run can find some of its arrays
   * gone, and the store answers a missing array as empty. A run's keys are deleted only after ct:snap:latest stops
   * naming it, so when ct:snap:latest still names the run once every array has been read, nothing of it was deleted
   * during the read; otherwise the read is repeated on the new run. A partial snapshot is never answered as whole.
   */
  async function readWholeSnapshot(): Promise<Snapshot> {
    for (let attempt = 0; attempt < SNAPSHOT_READ_ATTEMPTS; attempt++) {
      const snap = await store.readSnapshot();
      if (!snap) throw new Error('NO_SNAPSHOT');
      const latest = await store.getLatest();
      if (latest?.runId === snap.runId) return snap;
    }
    throw new Error('SNAPSHOT_CHANGED');
  }

  /** The latest snapshot, read whole from KVS on every call (nothing is kept between invocations). */
  async function snapshotOrThrow(): Promise<Snapshot> {
    return readWholeSnapshot();
  }

  /**
   * The latest snapshot with only the given arrays (and, with `automation`, the automation import) read from KVS; every
   * other array is empty. Its stages and asOf come from the run's own status, as in a whole read. The same consistency
   * rule as readWholeSnapshot: ct:snap:latest must still name the run once everything has been read, else the read is
   * repeated on the new run; a chunk gone while the run is still latest throws. A run stored without its own status
   * falls back to the whole read (which then takes ct:crawl:current's stages). For a method whose answer uses only these
   * arrays, the answer is the same as from the whole snapshot, for a fraction of the KVS read units.
   */
  async function readSnapshotParts(keys: readonly ArrayKey[], opts: { automation: boolean }): Promise<Snapshot> {
    for (let attempt = 0; attempt < SNAPSHOT_READ_ATTEMPTS; attempt++) {
      const latest = await store.getLatest();
      if (!latest) throw new Error('NO_SNAPSHOT');
      let status: CrawlStatus | null;
      let arrays: (readonly [ArrayKey, unknown])[];
      let automation: AutomationImport | null = null;
      try {
        status = await store.getRunStatus(latest.runId);
        if (status === null || status.runId !== latest.runId) {
          if ((await store.getLatest())?.runId !== latest.runId) continue;
          return readWholeSnapshot();
        }
        [arrays, automation] = await Promise.all([
          Promise.all(keys.map(async (k) => [k, await store.readArray(latest.runId, k)] as const)),
          opts.automation ? store.getAutomation() : Promise.resolve(null),
        ]);
      } catch (e) {
        // a finishing crawl deleting this run's keys during the read: read the new run
        if (e instanceof StoredValueIncompleteError && (await store.getLatest())?.runId !== latest.runId) continue;
        throw e;
      }
      if ((await store.getLatest())?.runId !== latest.runId) continue;
      const snap = emptySnapshot(latest.runId, latest.asOf);
      snap.stages = status.stages;
      if (!snap.asOf) snap.asOf = status.finishedAt ?? status.startedAt;
      for (const [k, records] of arrays) (snap as unknown as Record<string, unknown>)[k] = records;
      snap.automation = automation;
      return snap;
    }
    throw new Error('SNAPSHOT_CHANGED');
  }

  /**
   * The snapshot.coverage answer from the latest run's own status (ct:snap:<runId>:status) and the automation import's
   * summary: the only parts of a snapshot coverageOf reads (stages, asOf, runId, automation importedAt and ruleCount).
   * A few small KVS reads instead of the whole snapshot. As in readWholeSnapshot, ct:snap:latest is read again at the
   * end, and a read that a finishing crawl overlapped is repeated on the new run. Null when this path cannot answer as a
   * whole read would (no automationSummary dep, a run stored without its own status, an import meta without its
   * summary): the caller then reads the whole snapshot.
   */
  async function coverageFromStatus(): Promise<AnswerOf<'snapshot.coverage'> | null> {
    const summaryOf = deps.automationSummary;
    if (!summaryOf) return null;
    for (let attempt = 0; attempt < SNAPSHOT_READ_ATTEMPTS; attempt++) {
      const latest = await store.getLatest();
      if (!latest) throw new Error('NO_SNAPSHOT');
      let status: CrawlStatus | null;
      try {
        status = await store.getRunStatus(latest.runId);
      } catch (e) {
        // the run's warnings kept outside its status went missing: a finishing crawl deleting this run, or damage
        if (e instanceof StoredValueIncompleteError && (await store.getLatest())?.runId !== latest.runId) continue;
        throw e;
      }
      if (status === null || status.runId !== latest.runId) {
        if ((await store.getLatest())?.runId !== latest.runId) continue;
        return null;
      }
      const summary = await summaryOf();
      if (summary === undefined) return null;
      // The Not covered line about product fields outside field schemes maps the project keys its warning names to
      // projects, so that one case also reads the (small) projects array; without it every key would miss and the line
      // would claim the crawl found more fields than it names.
      const projects = outsideSchemeWarning(status.stages.fieldSchemes) ? await store.readArray(latest.runId, 'projects') : null;
      if ((await store.getLatest())?.runId !== latest.runId) continue;
      const snap = emptySnapshot(latest.runId, latest.asOf);
      snap.stages = status.stages;
      if (projects) snap.projects = projects;
      if (!snap.asOf) snap.asOf = status.finishedAt ?? status.startedAt;
      snap.automation = summary === null ? null : { importedAt: summary.importedAt, ruleCount: summary.ruleCount, ruleIds: [], refs: [] };
      return coverageOf(snap);
    }
    throw new Error('SNAPSHOT_CHANGED');
  }

  /** The long wait (Jira's hourly app quota) a Jira answer asks for, with the time it was judged at; null for any other answer. */
  function longWaitOf(res: Parameters<typeof jiraLongWaitOf>[0]): { wait: NonNullable<ReturnType<typeof jiraLongWaitOf>>; now: Date } | null {
    const now = deps.now();
    const wait = jiraLongWaitOf(res, now);
    return wait === null ? null : { wait, now };
  }

  /**
   * After a refused resume push: puts `prior` back as the run's lastEventAt when the stored status is still the run's
   * and still holds the time the resume wrote (`written`). A store read or write that fails here is left out: the push's
   * own error is the answer.
   */
  async function restoreLastEventAt(runId: string, prior: string | null, written: string): Promise<void> {
    try {
      const status = await store.getCurrent();
      if (!status || status.runId !== runId || status.state !== 'running' || status.lastEventAt !== written) return;
      status.lastEventAt = prior;
      await store.setCurrent(status);
    } catch {
      // the run then looks live until STALE_RUN_MS, as before this guard
    }
  }

  /**
   * After crawl.start queued `runId`: the run must still be the current one. Another writer may have put its own run
   * there between this start's setCurrent and now (a wait event of the run this start replaced, which read its status
   * before the replace and wrote it back after; or a start from another page). The queued event of `runId` then finds
   * another run current and does nothing (src/crawl/consumer.ts runCrawlEvent), so the page must not be told the run
   * started. When the replaced run is current again, its wait record, cleared by the replace, is put back, so its next
   * wait event goes on waiting rather than seeing no record. A failed read here answers the start as it was queued.
   */
  async function confirmStarted(runId: string, replaced: { runId: string; wait: CrawlWait } | null): Promise<void> {
    let cur: CrawlStatus | null;
    try {
      cur = await store.getCurrent();
    } catch {
      return;
    }
    if (cur === null || cur.runId === runId) return;
    if (replaced !== null && cur.runId === replaced.runId) {
      try {
        if ((await store.getCrawlWait()) === null) await store.setCrawlWait(replaced.wait);
      } catch {
        // the run's next wait event then finds no record of its wait (src/crawl/consumer.ts takeWaitEvent)
      }
      throw new AnswerError('CRAWL_RUNNING', REPLACED_RUN_KEPT_REFUSAL);
    }
    throw new AnswerError('CRAWL_RUNNING', OTHER_RUN_STARTED_REFUSAL);
  }

  return {
    'crawl.status': async () => {
      const now = deps.now();
      const [current, latest] = await Promise.all([store.getCurrent(), store.getLatest()]);
      const live = isLiveRun(current, now);
      const answer = { current, live, latestRunId: latest?.runId ?? null, latestAsOf: latest?.asOf ?? null };
      // a live run that only waits for the next hour on this site's share: whether Start a new crawl may replace it (the
      // wait records are read only when a stage shows the share's waiting line). A failed read answers false
      if (live && current !== null && current.state === 'running' && shareWaitingStages(current).length > 0) {
        let wait: { until: number } | null = null;
        try {
          wait = await shareWaitOf(store, current);
        } catch {
          wait = null;
        }
        if (wait === null) return { ...answer, replaceable: false };
        // the same terms crawl.start refuses on, including the run's next wait event: the page hides or holds Start a
        // new crawl at replaceableUntil, which may come before its next read of the status, and reads it again at
        // replaceCheckAt
        return { ...answer, ...shareReplaceState(current, wait.until, now) };
      }
      // only for a stalled run (the page polls a live one, and reads nothing more for it): whether Start crawl goes on
      // with it. A failed read of the wait records answers false with resumableUnread when a stage shows a waiting line:
      // whether the run can be continued is then not known (the records may well be there), and the page says so and
      // offers to read the status again. A run that shows no waiting line never waited at the place it stopped (the
      // consumer saves the line before it writes the wait records, and removes it only after it clears the expected
      // event), so there is nothing to continue and nothing to read again: plain false
      if (current?.state !== 'running' || live) return answer;
      let resumable = false;
      try {
        resumable = deps.enqueueCrawlEvent !== undefined && (await waitingRunResumable(store, current, now));
      } catch {
        return showsWaitingLine(current) ? { ...answer, resumable: false, resumableUnread: true } : { ...answer, resumable: false };
      }
      return { ...answer, resumable };
    },

    'crawl.start': async (payload) => {
      // the shape is checked before the store is read
      const { fresh } = crawlStartPayloadOf(payload);
      const now = deps.now();
      const current = await store.getCurrent();
      /** the live share-waiting run this start replaces, and the wait record it had */
      let replaced: { runId: string; wait: CrawlWait } | null = null;
      if (isLiveRun(current, now)) {
        // a live run is replaced only when the page asks for a new run and the run only waits on this site's hourly share
        if (!fresh) throw new Error('CRAWL_RUNNING');
        const wait = await shareWaitOf(store, current);
        if (wait === null) throw new Error('CRAWL_RUNNING');
        if (wait.until - now.getTime() <= SHARE_REPLACE_MARGIN_MS) throw new AnswerError('CRAWL_RUNNING', SHARE_WAIT_ENDING_REFUSAL);
        // not near the run's next wait event, nor once it is due and not handled yet: that event reads the run's records
        // and then writes its status back, so a replace in between would be undone (SHARE_HOP_GUARD_MS)
        // (shareReplaceState, the terms crawl.status answers on). An event more than SHARE_HOP_LATE_MS late may never
        // come: the refusal then says when a new crawl can be started instead of "in a minute"
        const state = shareReplaceState(current!, wait.until, now);
        if (!state.replaceable) {
          if (state.replaceHeld === 'late' && state.nextCheckAt !== undefined && state.staleAt !== undefined) {
            throw new AnswerError('CRAWL_RUNNING', shareWaitLateRefusal(state.nextCheckAt, state.staleAt, now));
          }
          // the next wait event leaves no window after it (shareWindowEndsAtHop): nothing to try again in a minute
          const hop = nextShareHopDueMs(current!, wait.until);
          if (state.replaceHeld === undefined && hop !== null && shareWindowEndsAtHop(hop, wait.until)) {
            throw new AnswerError('CRAWL_RUNNING', SHARE_WAIT_ENDING_REFUSAL);
          }
          throw new AnswerError('CRAWL_RUNNING', SHARE_WAIT_HOP_REFUSAL);
        }
        // its queued wait event then finds another run current, and no record naming it, and does nothing; its arrays
        // are removed once a later run finishes (src/crawl/consumer.ts removeOtherRuns)
        await store.clearExpectedEvent();
        await store.clearCrawlWait();
        replaced = { runId: current!.runId, wait: wait.record };
      }
      // a run waiting out Jira's hourly limit whose wait events stopped goes on from its last checkpoint: a new run would
      // spend the same points again and stop at the same place. Not when the page asks for a new run (`fresh`, Start a new
      // crawl), and not after RESUME_WAITING_RUN_MS of silence (waitingRunResumable): the stages the run finished would
      // be published under the date it finishes, however long ago they were read
      if (!fresh && current?.state === 'running' && deps.enqueueCrawlEvent && (await waitingRunResumable(store, current, now))) {
        let resumed: string | null;
        try {
          resumed = await resumeWaitingRun(store, deps.enqueueCrawlEvent, now);
        } catch (e) {
          // the queue refused the push (rate limit, invocation limit): nothing goes on with the run, so it must not look
          // live for STALE_RUN_MS with Start crawl refused as CRAWL_RUNNING. The run gets back the lastEventAt it had (it
          // stays stale, and Continue crawl is offered again); a status that moved on since (an event of the run did
          // arrive) is left as it is
          await restoreLastEventAt(current.runId, current.lastEventAt, now.toISOString());
          throw e;
        }
        if (resumed !== null) return { runId: resumed };
      }
      const runId = makeRunId(now, deps.random ?? Math.random);
      const status = pendingStatus(runId, now.toISOString());
      await store.setCurrent(status);
      try {
        await deps.enqueueCrawl(runId);
      } catch (e) {
        // the push was refused (rate limit, payload, invocation limit): the run never starts, so it must not sit `running`
        status.state = 'failed';
        status.finishedAt = deps.now().toISOString();
        status.stages.projects.status = 'failed';
        status.stages.projects.error = `the crawl could not be queued: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500);
        await store.setCurrent(status);
        throw e;
      }
      await confirmStarted(runId, replaced);
      return { runId };
    },

    'snapshot.coverage': async () => (await coverageFromStatus()) ?? coverageOf(await snapshotOrThrow()),

    'fields.list': async (payload) => {
      // the offset is checked before the store is read
      const offset = fieldsListOffsetOf(payload);
      const snap = await readSnapshotParts(FIELDS_LIST_PARTS, { automation: true });
      // Forge refuses an invoke answer over 5 MB: a site with thousands of custom fields gets the list in pages
      return fieldsListAnswerOf(snap, offset);
    },

    'field.impact': async (payload) => {
      const fieldId = fieldIdOf(payload);
      // the shape is checked before the store is read; the fit to the snapshot (field model, scheme, screen, name) after
      const change = parseChange((payload as Record<string, unknown>)['change']);
      const snap = await snapshotOrThrow();
      checkChangeAgainst(snap, change, fieldId);
      // Forge refuses an invoke answer over 5 MB: a report over the budget shares its project key lists, then leaves rows out
      return packImpactReport(pageImpactOf(snap, fieldId, change));
    },

    'field.options': async (payload) => {
      const fieldId = fieldIdOf(payload);
      // the description is read from Jira while the snapshot's arrays are read from KVS; it never fails the answer
      const [snap, liveDescription] = await Promise.all([readSnapshotParts(FIELD_PAGE_PARTS, { automation: true }), readLiveFieldDescription(jiraFetch, fieldId)]);
      // with the field's own row of the field list, so the Field page never reads the whole list for one field
      const answer: FieldOptionsAnswer = fieldOptionsAnswerOf(snap, fieldId);
      return liveDescription === undefined ? answer : { ...answer, liveDescription };
    },

    'field.valueCount': async (payload) => {
      // { fieldId }: the issues with a value. { fieldId, requiredIn: { schemeId, workTypeIds? } }: the issues without a
      // value that making the field required there leaves, counted with the engine's own JQL (never JQL from the page)
      const { fieldId, requiredIn } = parseValueCountPayload(payload);
      const numeric = numericFieldId(fieldId);
      if (!numeric) throw new Error('INVALID_FIELD_ID');
      const jql = requiredIn ? emptyValuesJql(await readSnapshotParts(REQUIRED_COUNT_PARTS, { automation: false }), fieldId, requiredIn) : `cf[${numeric}] is not EMPTY`;
      // Jira's search counts 0 (200) for JQL whose operator the field does not support (Rank, SLA fields,
      // Organizations): the strict parse comes first, and a count is shown only for JQL that parses clean
      const check = await jiraFetch(JQL_CHECK_PATH, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ queries: [jql] }),
      });
      if (check.status < 200 || check.status >= 300) {
        // a 429 or 5xx note ends with "Try again in a moment.", and the page offers Try again next to it; a 429 for
        // Jira's hourly app quota names when to try again instead
        return { count: null, approximate: true, jql, note: valueCountStatusNote('check', check.status, longWaitOf(check)) };
      }
      let checkBody: unknown = null;
      try {
        checkBody = JSON.parse(await check.text());
      } catch {
        checkBody = null;
      }
      const errors = jqlCheckErrorsOf(checkBody);
      if (errors === null) return { count: null, approximate: true, jql, note: 'Jira answered the JQL check without a result, so no count is shown.' };
      if (errors.length > 0) return uncountableAnswer(jql, errors);
      const res = await jiraFetch('/rest/api/3/search/approximate-count', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ jql }),
      });
      if (res.status < 200 || res.status >= 300) {
        return { count: null, approximate: true, jql, note: valueCountStatusNote('count', res.status, longWaitOf(res)) };
      }
      const text = await res.text();
      let count: number | null = null;
      try {
        const body = JSON.parse(text) as { count?: unknown };
        count = typeof body.count === 'number' && Number.isFinite(body.count) ? body.count : null;
      } catch {
        count = null;
      }
      return {
        count,
        approximate: true,
        jql,
        note: count === null ? 'Jira answered without a count.' : VALUE_COUNT_APPROXIMATE_NOTE,
      };
    },

    'automation.import': async (payload) =>
      // a split export is imported file by file: each file adds its rules, replacing a rule already imported; the parts
      // of one file sent in several calls are one import, staged and stored at the last part (importAutomationPart)
      importAutomationPart(
        { getAutomation: () => store.getAutomation(), setAutomation: (v) => store.setAutomation(v), ...(deps.importStaging ? { staging: deps.importStaging } : {}), now: () => deps.now().toISOString() },
        payload,
      ),

    'automation.clear': async () => {
      // an import still being sent in parts goes too: its next part is then refused, never stored on its own
      if (deps.importStaging) await clearImportStaging(deps.importStaging);
      await store.setAutomation(null);
      return { cleared: true };
    },

    'site.info': async () => {
      const info = deps.appInfo();
      const baseUrl = await deps.baseUrl();
      return { baseUrl, appVersion: info.appVersion, environment: info.environment };
    },
  };
}

/** Wraps one handler so it answers `Answer<T>` and never throws. */
export function wrap<M extends MethodName>(handler: Handler<M>): (payload: unknown) => Promise<Answer<AnswerOf<M>>> {
  return async (payload) => {
    try {
      const value = await handler((payload ?? {}) as PayloadOf<M>);
      return { ok: true, value };
    } catch (err) {
      return { ok: false, error: toAnswerError(err) };
    }
  };
}

export type ResolverDefinitions = ReturnType<Resolver['getDefinitions']>;
export type ResolverMethods = { [M in MethodName]: (payload: unknown) => Promise<Answer<AnswerOf<M>>> };

/** The wrapped methods keyed by name: what the page can invoke. */
export function buildResolverMethods(deps: ResolverDeps): ResolverMethods {
  const h = buildHandlers(deps);
  return {
    'crawl.status': wrap(h['crawl.status']),
    'crawl.start': wrap(h['crawl.start']),
    'snapshot.coverage': wrap(h['snapshot.coverage']),
    'fields.list': wrap(h['fields.list']),
    'field.impact': wrap(h['field.impact']),
    'field.options': wrap(h['field.options']),
    'field.valueCount': wrap(h['field.valueCount']),
    'automation.import': wrap(h['automation.import']),
    'automation.clear': wrap(h['automation.clear']),
    'site.info': wrap(h['site.info']),
  };
}

/** The part of the @forge/resolver request context the gate reads (filled from the invocation's principal). */
interface CallerContext {
  accountId?: unknown;
}

/**
 * The gate in front of every method. Jira shows the jira:adminPage only to Jira admins, but that display rule does not
 * guard the resolver: anyone who can reach Forge's invoke endpoint for the extension can call it, and every method
 * answers from app reads made with the app user's admin rights (private filters and their JQL, the site's whole
 * configuration) or changes the store (automation.clear, automation.import, crawl.start). So each call's accountId (@forge/resolver's
 * req.context.accountId, from the invocation's principal) must hold Jira's global ADMINISTER permission. No accountId
 * is FORBIDDEN without asking Jira (asked without one, Jira answers for the app user). Jira is asked on every call:
 * no answer is kept between calls (Forge's runtime rules forbid tenant data in global state, and an account id is
 * personal data), so a refusal, a grant taken away or a failed check counts from the next call. Answers null when the
 * call may go on, else the error answer.
 */
export function makeAdminGate(check: AdminCheck): (context: CallerContext | undefined) => Promise<Answer<never> | null> {
  return async (context) => {
    const accountId = typeof context?.accountId === 'string' ? context.accountId.trim() : '';
    if (accountId === '') return { ok: false, error: { code: FORBIDDEN, message: ERROR_MESSAGES[FORBIDDEN] ?? FORBIDDEN } };
    try {
      if (await check(accountId)) return null;
      return { ok: false, error: { code: FORBIDDEN, message: ERROR_MESSAGES[FORBIDDEN] ?? FORBIDDEN } };
    } catch (err) {
      const e = toAnswerError(err);
      return { ok: false, error: e.code === ADMIN_CHECK_FAILED ? e : { code: ADMIN_CHECK_FAILED, message: ERROR_MESSAGES[ADMIN_CHECK_FAILED] ?? ADMIN_CHECK_FAILED } };
    }
  };
}

/**
 * What `index.handler` exports: `new Resolver()` with every method of src/api.ts defined, then `getDefinitions()`.
 * Every method first passes the admin gate (makeAdminGate); `deps.isJiraAdmin` replaces the check through the Jira
 * seam (jiraAdminCheck) in tests. The definitions hold only the seams: no answer, snapshot or caller is kept in them
 * between invocations.
 */
export function buildResolverDefinitions(deps: ResolverDeps): ResolverDefinitions {
  const gate = makeAdminGate(deps.isJiraAdmin ?? jiraAdminCheck(deps.fetch, deps.now));
  const resolver = new Resolver();
  for (const name of METHOD_NAMES) {
    resolver.define(name, async (req: { payload: unknown; context?: CallerContext }) => {
      const denied = await gate(req.context);
      if (denied) return denied;
      // built per call, so nothing one call reads is left for the next
      const method = buildResolverMethods(deps)[name] as (payload: unknown) => Promise<Answer<unknown>>;
      return method(req.payload);
    });
  }
  return resolver.getDefinitions();
}
