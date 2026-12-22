// Runs crawl stages from a queue event: one invocation runs as many stages as its time budget allows, checkpoints
// through the store, and pushes the next event when stages remain. A stale or re-delivered event does nothing
// (acceptEvent): one of another run, or of a run no longer running; one naming a stage that is already done, failed
// or skipped; and one naming a stage that is not the event the chain expects next. Before every push the consumer
// records the event it expects (ct:crawl:next: run, stage, cursor), and the invocation that takes it up removes the
// record before it runs anything, so a second delivery of the same event, or an older checkpoint event of the stage,
// finds no match. Only the first event of a run (no stage) runs without a record, and only while every stage is still
// pending. (KVS has no compare-and-set: two copies delivered at the same instant can still both pass.)
// A new stage is not started once less than STAGE_START_RESERVE_MS of the budget is left, so a stage that starts late
// still has the reserve (plus Forge's 300 s past the budget) before the hard kill.
// A stage also checkpoints once it has spent CHECKPOINT_POINTS of Jira's hourly app quota in the invocation, and a long
// wait from Jira (its hourly app quota) makes the run wait and go on from the stage's last checkpoint, rather than end
// (src/crawl/long-wait.ts). Jira's default pool is shared by every installation of the app, so the crawl also keeps to
// this installation's hourly share (HOURLY_SHARE_POINTS, counted in ct:crawl:points): once the UTC hour's share is spent
// the stage checkpoints, or the next stage is not started, and the run waits until the next hour through the same
// chain of delayed events (waitForShare). A stage that hands back the checkpoint it started from fails at once
// (noProgressError) rather than being handed over to make the same calls again without end.
import type { CallCounter, JiraFetch } from '../jira/fetch';
import { JiraLongWaitError, longWaitCause, longWaitTime } from '../jira/fetch';
import type { CrawlStatus, JqlFieldRef, Snapshot, Stage, StageMeta } from '../model/types';
import { STAGES, STAGE_OUTPUTS } from '../model/types';
import type { SnapshotStore } from '../store/snapshot-store';
import { SKIP_MARKER, SKIP_MODEL_MARKER, addWarning, placeWarning } from './shared';
import {
  CHECKPOINT_POINTS, HOURLY_SHARE_POINTS, MAX_RELIST_BOUND_SHARE_WAITS, MAX_SAME_CURSOR_WAITS, checkpointKindsOf, relistBound, relistBoundError, relistBoundWaitsOf, checkpointWaitsOf, dropWaitLines, nextCrawlWait, nextDelaySeconds, nextShareWait, parseWaitCursor, shareResumeTime,
  shareWaitingWarning, showWaited, showWaiting, stoppedAfterWaitsError, utcHourOf, waitCursor, waitingWarning, waitsSpent,
} from './long-wait';
import type { CrawlWait } from '../store/snapshot-store';
import type { ArrayKey, StageContext, StageRunner } from './stage';

export interface CrawlEvent {
  runId: string;
  /** the stage to run first; when absent, the first stage not yet terminal */
  stage?: Stage;
  /** a cursor the stage returned; only meaningful with `stage` */
  cursor?: string | null;
}

export interface ConsumerDeps {
  store: SnapshotStore;
  fetch: JiraFetch;
  runners: readonly StageRunner[];
  /** pushes an event; `delayInSeconds` (at most 900 in Forge) delays it */
  enqueue: (event: CrawlEvent, options?: { delayInSeconds?: number }) => Promise<void>;
  now: () => Date;
  /** points of Jira's hourly app quota a stage may spend in one invocation before it checkpoints (default CHECKPOINT_POINTS) */
  checkpointPoints?: number;
  /**
   * points of Jira's hourly app pool the crawl of this installation spends at most in one UTC hour, across invocations
   * and runs (default HOURLY_SHARE_POINTS; src/crawl/long-wait.ts)
   */
  hourlySharePoints?: number;
  /** how long one invocation may work before it hands over to the next event (Forge allows 900 s) */
  budgetMs?: number;
  /** a new stage is not started when less than this much of the budget is left */
  reserveMs?: number;
  /**
   * When the platform stops the invocation, in ms from its start (Forge: FORGE_INVOCATION_LIMIT_MS). Jira calls are not
   * retried when the retry would run too close to it (src/jira/fetch.ts RETRY_RESERVE_MS).
   */
  hardLimitMs?: number;
  log?: (line: string) => void;
  /**
   * Keep a failed run's arrays (scripts/crawl-local.ts dumps them to show what the run read). In Forge nothing reads
   * them, so by default a failed run's finish removes them.
   */
  keepFailedRun?: boolean;
  /** bytes one invocation's slice of the search for runs earlier versions stored may read (default LEGACY_LISTING_SLICE_BYTES) */
  legacySliceBytes?: number;
}

/**
 * The start of the error of a stage stopped because it handed back the checkpoint it started from: the next invocation
 * would make the same calls and reach the same checkpoint, without end, and each hop keeps the run live (so a new
 * crawl is refused) while it spends this site's hourly share of Jira's app pool. Every stage's cursor moves on with each
 * checkpoint (a sequence number, an index past what it read, or a count of what it left out), so this only happens to a
 * stage that cannot get past something.
 */
export const NO_PROGRESS_ERROR_START = 'the stage stopped at the checkpoint it started from';

export function noProgressError(cursor: string): Error {
  return new Error(`${NO_PROGRESS_ERROR_START} (${cursor}), so it was not run again: it would repeat the same Jira calls without end`);
}

export const DEFAULT_BUDGET_MS = 600_000;
export const STAGE_START_RESERVE_MS = 300_000;
/** Forge stops an async event's invocation 900 s after it starts. */
export const FORGE_INVOCATION_LIMIT_MS = 900_000;
/** stages whose failure makes the whole run failed (nothing useful can be shown without them) */
export const CORE_STAGES: readonly Stage[] = ['projects', 'fields'];

export function nextStage(status: CrawlStatus, after?: Stage): Stage | null {
  const start = after ? STAGES.indexOf(after) + 1 : 0;
  for (let i = start; i < STAGES.length; i++) {
    const s = STAGES[i]!;
    const st = status.stages[s].status;
    if (st === 'pending' || st === 'running') return s;
  }
  return null;
}

/**
 * A stage whose first call answered 401, 403 or 404 writes nothing and warns `<stage>: <status> on first call <path>; ...`
 * (skipReason in src/crawl/shared.ts); the page shows it as skipped, not done, so the coverage list is honest. A per-item
 * warning (`contexts: 404 on the context list of customfield_X`) has no `on first call` marker and is not a skip by itself.
 * A stage that found its model unused on the site (`fieldConfigs: not used on this site; ...`, SKIP_MODEL_MARKER) is
 * skipped too.
 * So is a stage that read nothing (count 0) because what it found was refused: a per-item `<stage>: 400|401|403 on ...`
 * warning (every service desk's request types, or every form, answered 403), or `<stage>: no ... is visible to the app`
 * (NO_DESK_VISIBLE, or unseenDeskWarning for one service-desk project whose desk the app cannot see). Shown as done, that gap would be missing from the report's Not covered list, which names only
 * failed and skipped stages. A per-item 404 with count 0 is not a skip: the item was deleted during the crawl.
 */
export function wasSkipped(stage: Stage, meta: StageMeta): boolean {
  if (meta.count !== 0) return false;
  const re = new RegExp(`^${stage}: (401|403|404) ${SKIP_MARKER}`);
  const unused = `${stage}: ${SKIP_MODEL_MARKER}`;
  const refused = new RegExp(`^${stage}: (400|401|403) on `);
  const unseen = new RegExp(`^${stage}: no [^;]* is visible to the app`);
  return meta.warnings.some((w) => re.test(w) || w.startsWith(unused) || refused.test(w) || unseen.test(w));
}

/** The first line of an error, as the status records it (no stack). */
export function errorLine(e: unknown): string {
  const text = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return (text.split('\n')[0] ?? '').slice(0, 500);
}

/** The warning a run gets when every stage ended but its snapshot could not be stored (see markRunFailed). */
export function publishFailedWarning(stage: Stage, line: string): string {
  return `${stage}: every stage ended, but the snapshot could not be stored (${line})`;
}

/**
 * The consumer's last resort when runCrawlEvent itself threw (a KVS value over the limit, a queue push refused) or the
 * invocation is about to be killed: the run, if it is still the current running one, becomes failed, with the error on
 * the stage that was running. Between two stages no stage is running (a hand-over whose queue push was refused: the
 * finished stage is done, the next is still pending), so the error goes on the first pending stage, the one the
 * hand-over named, as src/crawl-retry.ts does; otherwise the reason would be recorded nowhere the status page shows.
 * When every stage has ended, the throw came from finish(), which publishes before it marks the run done: if
 * ct:snap:latest already names the run, the snapshot is stored and the run becomes done; otherwise it becomes failed
 * and the reason goes on the last stage as a warning (publishFailedWarning), since no stage failed.
 * True when the status was changed.
 */
export async function markRunFailed(store: SnapshotStore, runId: string, err: unknown, now: Date): Promise<boolean> {
  const status = await store.getCurrent();
  if (!status || status.runId !== runId || status.state !== 'running') return false;
  const line = errorLine(err);
  const at = now.toISOString();
  const metas = STAGES.map((s) => status.stages[s]);
  const failed = metas.find((m) => m.status === 'running') ?? metas.find((m) => m.status === 'pending');
  if (failed) {
    failed.status = 'failed';
    failed.startedAt ??= at;
    failed.finishedAt = at;
    failed.error = line;
    // the run ends here: a waiting line (the crawl goes on after ...) or a line about reading across a wait no longer holds
    dropWaitLines(failed);
  } else {
    const latest = await store.getLatest();
    if (latest?.runId === runId) {
      // published: only the last save of ct:crawl:current (or the removal of older runs) failed
      const stored = await store.getRunStatus(runId);
      status.state = 'done';
      status.finishedAt = stored?.finishedAt ?? (latest.asOf || at);
      status.lastEventAt = at;
      await store.setCurrent(status);
      return true;
    }
    // a run whose core stage did not complete is never published, so only a completed run gets the reason
    if (CORE_STAGES.every((s) => status.stages[s].status === 'done')) {
      const lastStage = STAGES[STAGES.length - 1]!;
      placeWarning(status.stages[lastStage].warnings, publishFailedWarning(lastStage, line));
    }
  }
  status.state = 'failed';
  status.finishedAt = at;
  status.lastEventAt = at;
  await store.setCurrent(status);
  return true;
}

function isTerminal(meta: StageMeta): boolean {
  return meta.status === 'done' || meta.status === 'failed' || meta.status === 'skipped';
}

function allTerminal(status: CrawlStatus): boolean {
  return STAGES.every((s) => isTerminal(status.stages[s]));
}

/**
 * Whether an event of the current running run may run, and the stage it starts at; null (with the reason logged) for a
 * stale or re-delivered one. Takes up (removes) the expected-event record when the event matches it.
 */
async function acceptEvent(event: CrawlEvent, status: CrawlStatus, deps: ConsumerDeps, log: (l: string) => void): Promise<Stage | null> {
  if (!event.stage) {
    if (STAGES.some((s) => status.stages[s].status !== 'pending')) {
      log(`crawl event for ${event.runId} without a stage ignored: the run has already started`);
      return null;
    }
    return nextStage(status);
  }
  const meta = status.stages[event.stage];
  if (isTerminal(meta)) {
    log(`crawl event for ${event.runId} at ${event.stage} ignored: that stage is already ${meta.status}`);
    return null;
  }
  const cursor = event.cursor ?? null;
  const expected = await deps.store.getExpectedEvent();
  if (expected && expected.runId === event.runId && expected.stage === event.stage && expected.cursor === cursor) {
    await deps.store.clearExpectedEvent();
    return event.stage;
  }
  // no record for it: a pending stage may still start when no invocation is running a stage of the run
  if (meta.status === 'pending' && !STAGES.some((s) => status.stages[s].status === 'running')) return event.stage;
  log(`crawl event for ${event.runId} at ${event.stage}${cursor === null ? '' : ` cursor ${cursor}`} ignored: it is not the event the crawl expects next`);
  return null;
}

/** Records the event the chain expects, then pushes it (in that order, so the event never arrives before its record). */
async function handOver(deps: ConsumerDeps, event: { runId: string; stage: Stage; cursor?: string }, options?: { delayInSeconds: number }): Promise<void> {
  await deps.store.setExpectedEvent({ runId: event.runId, stage: event.stage, cursor: event.cursor ?? null });
  if (options) await deps.enqueue(event, options);
  else await deps.enqueue(event);
}

/**
 * An event of a waiting run (its cursor is a waitCursor; src/crawl/long-wait.ts). It is taken only when the
 * expected-event record names it. Before the wait is over it refreshes lastEventAt and pushes the next hop, delayed by
 * up to 900 s ('waiting'); once it is over it takes up the record, turns the stage's waiting line into its waited line,
 * and the stage runs again from its checkpoint ('wake'). Anything else is a re-delivered or stale copy ('ignored').
 */
async function takeWaitEvent(
  event: CrawlEvent & { stage: Stage },
  hop: { hop: number; cursor: string | null },
  status: CrawlStatus,
  deps: ConsumerDeps,
  log: (l: string) => void,
): Promise<'ignored' | 'waiting' | 'wake'> {
  const expected = await deps.store.getExpectedEvent();
  if (!expected || expected.runId !== event.runId || expected.stage !== event.stage || expected.cursor !== (event.cursor ?? null)) {
    log(`wait event for ${event.runId} at ${event.stage} (hop ${hop.hop}) ignored: it is not the event the crawl expects next`);
    return 'ignored';
  }
  const meta = status.stages[event.stage];
  if (isTerminal(meta)) {
    log(`wait event for ${event.runId} at ${event.stage} ignored: that stage is already ${meta.status}`);
    return 'ignored';
  }
  const wait = await deps.store.getCrawlWait();
  // Start a new crawl may have replaced the run since its status was read (it clears the expected-event and wait
  // records, then writes the new run): read the current run again before anything is written, so this event never
  // writes the replaced run back over the new one (src/resolver.ts crawl.start, confirmStarted)
  const current = await deps.store.getCurrent();
  if (!current || current.runId !== event.runId || current.state !== 'running') {
    log(`wait event for ${event.runId} at ${event.stage} (hop ${hop.hop}) ignored: current run is ${current?.runId ?? 'none'}${current && current.runId === event.runId ? ` (${current.state})` : ''}`);
    return 'ignored';
  }
  const now = deps.now();
  const until = wait !== null && wait.runId === event.runId ? new Date(wait.until) : now;
  if (now.getTime() < until.getTime()) {
    status.lastEventAt = now.toISOString();
    await save(deps, status);
    const delayInSeconds = nextDelaySeconds(until, now);
    await handOver(deps, { runId: event.runId, stage: event.stage, cursor: waitCursor(hop.hop + 1, hop.cursor) }, { delayInSeconds });
    log(`${event.stage}: still waiting for Jira until ${until.toISOString()}; next check in ${delayInSeconds} s`);
    return 'waiting';
  }
  await deps.store.clearExpectedEvent();
  // the waited line only when the stage kept records from before a wait (some wait of it came at a checkpoint)
  const mine = wait !== null && wait.runId === event.runId;
  // with no record of the wait its cause is not known, so the waited line names none
  showWaited(meta, mine ? checkpointWaitsOf(wait) : hop.cursor !== null ? 1 : 0, mine ? checkpointKindsOf(wait) : null);
  log(`${event.stage}: the wait for Jira is over; going on from ${hop.cursor === null ? 'the start of the stage' : `checkpoint ${hop.cursor}`}`);
  return 'wake';
}

/**
 * Makes the run wait after `stage` got a long wait from Jira (src/crawl/long-wait.ts): the stage's warnings go back to
 * what they were when it started in this invocation (it runs again from `cursor`, its last checkpoint, and adds them
 * again), plus its waiting line; the stage stays running; ct:crawl:wait records the wait; the first wait event is
 * recorded and pushed, delayed.
 */
async function waitForJira(deps: ConsumerDeps, status: CrawlStatus, stage: Stage, cursor: string | null, warningsBefore: string[], stopLines: readonly string[], w: CrawlWait, e: JiraLongWaitError, log: (l: string) => void): Promise<void> {
  const meta = status.stages[stage];
  const now = deps.now();
  const until = new Date(w.until);
  meta.warnings = warningsBefore;
  // a line that holds until the stage finishes (StageContext.stopLine) stays: the stage has not finished
  keepStopLines(meta, stopLines);
  showWaiting(meta, waitingWarning(stage, e.wait, until, now, cursor !== null));
  status.lastEventAt = now.toISOString();
  await save(deps, status);
  await deps.store.setCrawlWait(w);
  const delayInSeconds = nextDelaySeconds(until, now);
  await handOver(deps, { runId: status.runId, stage, cursor: waitCursor(0, cursor) }, { delayInSeconds });
  log(`${stage}: ${longWaitCause(e.wait)}; waiting until ${w.until} (wait ${w.waits} of the run), then going on from ${cursor === null ? 'the start of the stage' : `checkpoint ${cursor}`}`);
}

/**
 * Makes the run wait because this installation spent its hourly share of Jira's pool (src/crawl/long-wait.ts
 * HOURLY_SHARE_POINTS): `stage` goes on from `cursor` (a checkpoint it returned; null: it has not started) after the next
 * UTC hour starts. Nothing read is dropped, so the stage's warnings stay; it gets the share's waiting line; ct:crawl:wait
 * records the wait (not counted toward MAX_WAITS or MAX_SAME_CURSOR_WAITS; `relistBoundWaits` as nextShareWait takes it);
 * the first wait event is recorded and pushed, delayed.
 */
async function waitForShare(
  deps: ConsumerDeps, status: CrawlStatus, stage: Stage, cursor: string | null, share: number, spent: number, log: (l: string) => void, relistBoundWaits?: number,
): Promise<void> {
  const meta = status.stages[stage];
  const now = deps.now();
  const until = shareResumeTime(now);
  const w = nextShareWait(await deps.store.getCrawlWait(), status.runId, stage, cursor, until, relistBoundWaits);
  showWaiting(meta, shareWaitingWarning(stage, share, until, now, cursor !== null));
  status.lastEventAt = now.toISOString();
  await save(deps, status);
  await deps.store.setCrawlWait(w);
  const delayInSeconds = nextDelaySeconds(until, now);
  await handOver(deps, { runId: status.runId, stage, cursor: waitCursor(0, cursor) }, { delayInSeconds });
  log(`${stage}: this site's crawl spent about ${spent} points of Jira's hourly app pool in the hour from ${utcHourOf(now)}:00 UTC (its share is ${share}); waiting until ${w.until}, then going on from ${cursor === null ? 'the start of the stage' : `checkpoint ${cursor}`}`);
}

export async function runCrawlEvent(event: CrawlEvent, deps: ConsumerDeps): Promise<{ ran: Stage[]; handedOver: boolean }> {
  const log = deps.log ?? (() => undefined);
  const budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  const reserveMs = deps.reserveMs ?? STAGE_START_RESERVE_MS;
  const invocationStart = deps.now().getTime();
  // the last time the invocation read the clock: the hourly share follows it, so the share adds no clock reads
  let seenAt = invocationStart;
  const clock = (): Date => {
    const d = deps.now();
    seenAt = d.getTime();
    return d;
  };
  const checkpointPoints = deps.checkpointPoints ?? CHECKPOINT_POINTS;
  // the counter of the stage running now: it checkpoints once it has spent checkpointPoints in this invocation, so a
  // stop for Jira's hourly app quota loses at most about that much reading
  let stageCounter: CallCounter = { calls: 0, points: 0 };
  // the points the stage had spent when it called startPointsCount (its list read again on a resume): not counted
  let stagePointsBase = 0;
  // this installation's hourly share of Jira's pool (src/crawl/long-wait.ts): the points of the UTC hour `hour` stored
  // before this invocation (hourBase) plus what this invocation spent since that hour began (from invocationAtHour)
  const share = deps.hourlySharePoints ?? HOURLY_SHARE_POINTS;
  let spentBefore = 0; // points of the stages this invocation ran before the current one
  const invocationPoints = () => spentBefore + (stageCounter.points ?? 0);
  let hour = utcHourOf(new Date(invocationStart));
  let hourBase = 0;
  let invocationAtHour = 0;
  let recorded: { hour: string; points: number } | null = null;
  const hourPoints = (): number => {
    const h = utcHourOf(new Date(seenAt));
    if (h !== hour) {
      // a new UTC hour began during the invocation: Jira's pool starts again, and so does the share
      hour = h;
      hourBase = 0;
      invocationAtHour = invocationPoints();
    }
    return hourBase + invocationPoints() - invocationAtHour;
  };
  const shareSpent = () => hourPoints() >= share;
  // stores the hour's points (ct:crawl:points) when they changed; a KVS error is logged, not thrown: the crawl goes on,
  // and the next invocation counts from what was stored before
  const recordPoints = async (): Promise<void> => {
    const points = hourPoints();
    if (recorded !== null && recorded.hour === hour && recorded.points === points) return;
    try {
      await deps.store.setHourPoints({ hour, points });
      recorded = { hour, points };
    } catch (e) {
      log(`the points the crawl spent this hour could not be stored now (${errorLine(e)}); the next invocation counts from the points stored before`);
    }
  };
  const outOfTime = () => clock().getTime() - invocationStart > budgetMs || (stageCounter.points ?? 0) - stagePointsBase >= checkpointPoints || shareSpent();
  const noTimeForAnotherStage = () => clock().getTime() - invocationStart > budgetMs - reserveMs;
  const hardLimitMs = deps.hardLimitMs ?? FORGE_INVOCATION_LIMIT_MS;
  const msLeft = () => hardLimitMs - (clock().getTime() - invocationStart);
  const ran: Stage[] = [];

  const status = await deps.store.getCurrent();
  if (!status || status.runId !== event.runId) {
    log(`crawl event for ${event.runId} ignored: current run is ${status?.runId ?? 'none'}`);
    return { ran, handedOver: false };
  }
  if (status.state !== 'running') {
    log(`crawl event for ${event.runId} ignored: run is ${status.state}`);
    return { ran, handedOver: false };
  }

  const hop = event.stage ? parseWaitCursor(event.cursor) : null;
  let stage: Stage | null;
  let cursor: string | null;
  if (hop !== null && event.stage) {
    const taken = await takeWaitEvent({ ...event, stage: event.stage }, hop, status, deps, log);
    if (taken !== 'wake') return { ran, handedOver: taken === 'waiting' };
    stage = event.stage;
    cursor = hop.cursor;
  } else {
    stage = await acceptEvent(event, status, deps, log);
    if (stage === null) return { ran, handedOver: false };
    cursor = event.stage ? (event.cursor ?? null) : null;
  }
  // until the runs earlier versions stored are all in the run index: one bounded slice of that search per invocation
  await indexLegacyRuns(deps, log);
  const stored = await deps.store.getHourPoints();
  hour = utcHourOf(new Date(seenAt));
  hourBase = stored !== null && stored.hour === hour ? stored.points : 0;
  recorded = stored;

  while (stage !== null) {
    const meta: StageMeta = status.stages[stage];
    const runner = deps.runners.find((r) => r.stage === stage);
    const failedNeed = runner?.needs.find((n) => status.stages[n].status === 'failed');
    if (!runner || failedNeed) {
      meta.status = 'skipped';
      meta.finishedAt = clock().toISOString();
      meta.warnings.push(!runner ? `${stage}: not read (no stage runner)` : `${stage}: not read because the ${failedNeed} stage failed`);
      await save(deps, status);
      stage = nextStage(status, stage);
      cursor = null;
      continue;
    }

    // this installation's hourly share is spent (by earlier invocations, an earlier run, or the stage before): the
    // stage starts, or goes on from its checkpoint, in the next UTC hour
    if (shareSpent()) {
      await waitForShare(deps, status, stage, cursor, share, hourPoints(), log);
      return { ran, handedOver: true };
    }

    meta.status = 'running';
    meta.startedAt ??= clock().toISOString();
    status.lastEventAt = clock().toISOString();
    await save(deps, status);
    ran.push(stage);

    const counter: CallCounter = { calls: 0, points: 0 };
    spentBefore += stageCounter.points ?? 0;
    stageCounter = counter;
    stagePointsBase = 0;
    // the stage's warnings as it starts here: a wait for Jira puts them back, since the stage runs again from `cursor`
    const warningsBefore = [...meta.warnings];
    // the lines that hold until the stage finishes (StageContext.stopLine): kept through a wait and a failure, removed
    // when it finishes. One an earlier invocation recorded is in warningsBefore, and the stage records it again here.
    const stopLines: string[] = [];
    const ctx: StageContext = {
      runId: status.runId,
      fetch: deps.fetch,
      store: deps.store,
      counter,
      warn: (m) => addWarning(meta.warnings, m),
      log,
      outOfTime,
      startPointsCount: () => {
        stagePointsBase = counter.points ?? 0;
      },
      now: () => clock().getTime(),
      msLeft,
      read: <K extends ArrayKey>(key: K): Promise<Snapshot[K]> => deps.store.readArray(status.runId, key),
      write: async <K extends ArrayKey>(key: K, records: Snapshot[K]) => {
        await deps.store.writeArray(status.runId, key, records);
      },
      cursor,
      stages: status.stages,
      stopLine: (m) => {
        if (!stopLines.includes(m)) stopLines.push(m);
        keepStopLines(meta, stopLines);
      },
    };

    // the cursor of a checkpoint the stage returned; handed over after the try, so that a refused queue push (or a KVS
    // error while saving) is not taken for the stage failing: it propagates to the caller, which marks the run failed
    // and unpublished (markRunFailed), as a refused push between two stages does
    let checkpoint: string | null = null;
    try {
      const result = await runner.run(ctx);
      // no progress: failed here (the catch below records the points and calls once), never handed over
      if (!result.done && result.cursor === cursor) throw noProgressError(result.cursor);
      await recordPoints();
      meta.calls += counter.calls;
      meta.count = result.count;
      if (!result.done) {
        checkpoint = result.cursor;
      } else {
        // the stage finished: what its stop lines said no longer holds
        meta.warnings = meta.warnings.filter((w) => !stopLines.includes(w));
        meta.status = wasSkipped(stage, meta) ? 'skipped' : 'done';
        meta.finishedAt = clock().toISOString();
        log(`${stage}: ${meta.status}, ${result.count} records in ${counter.calls} calls (about ${counter.points ?? 0} points of Jira's hourly app quota)`);
      }
    } catch (e) {
      await recordPoints();
      meta.calls += counter.calls;
      let stopError: string | null = null;
      if (e instanceof JiraLongWaitError) {
        const w = nextCrawlWait(await deps.store.getCrawlWait(), status.runId, stage, cursor, e.wait);
        if (!waitsSpent(w)) {
          await waitForJira(deps, status, stage, cursor, warningsBefore, stopLines, w, e, log);
          return { ran, handedOver: true };
        }
        // waited too often: the run stops as a run did before it could wait (stopForLongWait below)
        const sameCursor = w.sameCursorWaits > MAX_SAME_CURSOR_WAITS;
        stopError = stoppedAfterWaitsError(e.wait, e.at, { waits: sameCursor ? w.sameCursorWaits - 1 : w.waits - 1, sameCursor, atStart: cursor === null });
      }
      meta.status = 'failed';
      meta.finishedAt = clock().toISOString();
      // the failed stage's records are removed below, so a line about reading across a wait (or waiting) goes too
      dropWaitLines(meta);
      // the stage did not finish, so its stop lines hold (they survive dropFailedStageRecords and stopForLongWait)
      keepStopLines(meta, stopLines);
      meta.error = e instanceof JiraLongWaitError ? (stopError ?? longWaitStageError(e)) : errorLine(e);
      log(`${stage}: failed: ${meta.error}`);
      await dropFailedStageRecords(deps.store, status.runId, stage, meta, log);
      if (e instanceof JiraLongWaitError) {
        await stopForLongWait(deps, status, stage, e, log);
        return { ran, handedOver: false };
      }
    }
    status.lastEventAt = clock().toISOString();
    await save(deps, status);
    if (checkpoint !== null && shareSpent()) {
      log(`${stage}: checkpoint at ${checkpoint} after ${counter.calls} calls`);
      // a stage held back by listing its input again in every hour's share fails rather than wait without end
      // (src/crawl/long-wait.ts relistBound)
      const held = relistBound(stagePointsBase, counter.points ?? 0, share);
      const relisted = held ? relistBoundWaitsOf(await deps.store.getCrawlWait(), status.runId, stage) + 1 : 0;
      if (relisted < MAX_RELIST_BOUND_SHARE_WAITS) {
        await waitForShare(deps, status, stage, checkpoint, share, hourPoints(), log, relisted);
        return { ran, handedOver: true };
      }
      meta.status = 'failed';
      meta.finishedAt = clock().toISOString();
      dropWaitLines(meta);
      keepStopLines(meta, stopLines);
      meta.error = relistBoundError(stagePointsBase, share, relisted);
      log(`${stage}: failed: ${meta.error}`);
      await dropFailedStageRecords(deps.store, status.runId, stage, meta, log);
      status.lastEventAt = clock().toISOString();
      await save(deps, status);
      checkpoint = null;
    }
    if (checkpoint !== null) {
      log(`${stage}: checkpoint at ${checkpoint} after ${counter.calls} calls; handing over`);
      await handOver(deps, { runId: status.runId, stage, cursor: checkpoint });
      return { ran, handedOver: true };
    }

    stage = nextStage(status, stage);
    cursor = null;
    // with the share spent, the loop's first step makes the run wait for the next hour at that stage
    if (stage !== null && !shareSpent() && noTimeForAnotherStage()) {
      log(`budget spent; handing over at ${stage}`);
      await handOver(deps, { runId: status.runId, stage });
      return { ran, handedOver: true };
    }
  }

  if (allTerminal(status)) await finish(deps, status, log);
  return { ran, handedOver: false };
}

/**
 * The rows of the array the filters and boards stages share (STAGE_OUTPUTS: jqlFieldRefs) that each of them writes: the
 * filters stage the filter rows, the boards stage the quick filter and sub-filter rows.
 */
const SHARED_REF_OWNER: Partial<Record<Stage, (r: JqlFieldRef) => boolean>> = {
  filters: (r) => r.sourceKind === 'filter',
  boards: (r) => r.sourceKind !== 'filter',
};

/**
 * A failed stage leaves nothing in the run: the records it stored at earlier checkpoints, or earlier in the invocation
 * that failed, are removed, and its count becomes 0. Otherwise a run published with that stage failed (finish publishes
 * whenever the core stages are done; stopForLongWait too when no snapshot is stored yet) would serve part of the stage:
 * every report lists the stage under Not covered as "<Stage> were not read: <reason>", and would still show rows built
 * from the part read (a filter that breaks, while filters "were not read"), with nothing saying the list stops part way.
 * jqlFieldRefs, which the filters and boards stages share, loses only the failed stage's rows (SHARED_REF_OWNER). A core
 * stage's records stay: its failure fails the run, which is never published, and scripts/crawl-local.ts (keepFailedRun)
 * dumps what such a run read. A KVS error here is thrown: runCrawlEvent's caller then marks the run failed
 * (markRunFailed), so a run holding part of a failed stage is never published. Answers how many records were removed
 * (null when a stored array recorded no count).
 */
export async function dropFailedStageRecords(store: SnapshotStore, runId: string, stage: Stage, meta: StageMeta, log: (l: string) => void): Promise<number | null> {
  if (CORE_STAGES.includes(stage)) return 0;
  let removed: number | null = 0;
  for (const key of STAGE_OUTPUTS[stage]) {
    const count = await store.arrayCount(runId, key as ArrayKey);
    if (count === 0) continue;
    if (key === 'jqlFieldRefs') {
      const owned = SHARED_REF_OWNER[stage];
      if (owned === undefined) throw new Error(`${stage}: no owner rule for the shared jqlFieldRefs rows`);
      const refs = await store.readArray(runId, 'jqlFieldRefs');
      const kept = refs.filter((r) => !owned(r));
      if (kept.length === refs.length) continue;
      await store.writeArray(runId, 'jqlFieldRefs', kept);
      if (removed !== null) removed += refs.length - kept.length;
      continue;
    }
    await store.writeArray(runId, key as ArrayKey, []);
    removed = removed === null || count === null ? null : removed + count;
  }
  meta.count = 0;
  if (removed !== 0) {
    log(`${stage}: ${removed === null ? 'the' : removed} records it stored before it failed were removed from the run, so reports show the stage as not read`);
  }
  return removed;
}

/**
 * The error a stage records when Jira answered with a long wait (JiraLongWaitError: the hourly app quota is spent, or a
 * Retry-After over a minute): what happened and when a new crawl can work, in the words the status page shows.
 */
export function longWaitStageError(e: JiraLongWaitError): string {
  return `${longWaitCause(e.wait)}, so the crawl stopped. Start a new crawl after ${longWaitTime(e.wait, e.at)}`;
}

/**
 * Puts the stage's stop lines (StageContext.stopLine) first on its warnings, each once. They go in front of the warning
 * cap (src/crawl/shared.ts addWarning), so a stage with many warnings never loses one.
 */
function keepStopLines(meta: StageMeta, lines: readonly string[]): void {
  const missing = lines.filter((l) => !meta.warnings.includes(l));
  if (missing.length > 0) meta.warnings = [...missing, ...meta.warnings];
}

/** The warning each stage not yet read gets when the crawl stopped for a long wait. */
export function longWaitSkipWarning(stage: Stage, e: JiraLongWaitError): string {
  return `${stage}: not read because ${longWaitCause(e.wait)}`;
}

/**
 * Ends the run after `failedStage` got a long wait from Jira once the run may not wait again (src/crawl/long-wait.ts
 * waitsSpent: it waited MAX_WAITS times, or MAX_SAME_CURSOR_WAITS times in a row at one checkpoint): every call until then gets the same answer, so no later
 * stage is started (each would fail on its first call, after waiting for nothing). Each stage not yet read is skipped
 * with longWaitSkipWarning. When a snapshot is stored, the run fails and is not published: the stored snapshot stays,
 * rather than one where the stages after the stop are missing. With none stored the run ends as any other does
 * (finish): published when its core stages are done, so the stages read before the stop are shown, and the stopped
 * ones are in Not covered.
 */
async function stopForLongWait(deps: ConsumerDeps, status: CrawlStatus, failedStage: Stage, e: JiraLongWaitError, log: (l: string) => void): Promise<void> {
  const at = deps.now().toISOString();
  for (const s of STAGES) {
    const m = status.stages[s];
    if (s === failedStage || isTerminal(m)) continue;
    m.status = 'skipped';
    m.finishedAt = at;
    placeWarning(m.warnings, longWaitSkipWarning(s, e));
  }
  status.lastEventAt = at;
  log(`run ${status.runId} stopped at ${failedStage}: ${longWaitStageError(e)}`);
  const latest = await deps.store.getLatest();
  if (latest === null || latest.runId === status.runId) {
    await save(deps, status);
    await finish(deps, status, log);
    return;
  }
  status.finishedAt = at;
  status.state = 'failed';
  await save(deps, status);
  log(`run ${status.runId} failed: the snapshot of run ${latest.runId} stays`);
  await clearWait(deps, status.runId, log);
  await removeOtherRuns(deps, [latest.runId, ...(deps.keepFailedRun ? [status.runId] : [])], log);
}

/**
 * Removes ct:crawl:wait once its run has ended. A KVS error is logged, not thrown: the run is already saved, and a wait
 * record of a run that is not the current running one is never acted on (src/crawl/long-wait.ts).
 */
async function clearWait(deps: ConsumerDeps, runId: string, log: (l: string) => void): Promise<void> {
  try {
    const wait = await deps.store.getCrawlWait();
    if (wait !== null && wait.runId === runId) await deps.store.clearCrawlWait();
  } catch (e) {
    log(`the record of the run's wait for Jira could not be removed now (${errorLine(e)}); it names an ended run, so nothing acts on it`);
  }
}

async function save(deps: ConsumerDeps, status: CrawlStatus): Promise<void> {
  await deps.store.setCurrent(status);
}

/**
 * Ends a run whose stages are all terminal. A run whose core stage did not complete is failed: its arrays are removed
 * (unless keepFailedRun), and so is every other run's except the latest snapshot. A completed run is published first
 * (its status under its own keys, then ct:snap:latest), and only then is ct:crawl:current saved as done, so a KVS
 * failure while publishing leaves the run running and markRunFailed can record it (failed, or done when ct:snap:latest
 * already names the run). Then every other run's keys are removed: the previous latest, and any run that failed, was
 * replaced while stale, or was killed before it finished (deleteRunsExcept), so no run's arrays stay in KVS for good.
 * A KVS error while removing them is logged: the runs stay in the run index, and removing them is tried again after
 * the next finished crawl.
 */
async function finish(deps: ConsumerDeps, status: CrawlStatus, log: (l: string) => void): Promise<void> {
  const coreFailed = CORE_STAGES.some((s) => status.stages[s].status !== 'done');
  const finishedAt = deps.now().toISOString();
  if (coreFailed) {
    status.finishedAt = finishedAt;
    status.state = 'failed';
    await save(deps, status);
    log(`run ${status.runId} failed: a core stage did not complete`);
    await clearWait(deps, status.runId, log);
    const latest = await deps.store.getLatest();
    const keep = [...(latest ? [latest.runId] : []), ...(deps.keepFailedRun ? [status.runId] : [])];
    await removeOtherRuns(deps, keep, log);
    return;
  }
  // the stage metas go with the run, before ct:snap:latest names it: a later run that becomes current (or fails) must
  // not take the field model and coverage away from this snapshot
  await deps.store.setRunStatus({ ...status, state: 'done', finishedAt });
  await deps.store.setLatest(status.runId, finishedAt);
  status.finishedAt = finishedAt;
  status.state = 'done';
  await save(deps, status);
  log(`run ${status.runId} is the latest snapshot`);
  await clearWait(deps, status.runId, log);
  await scrubPublished(deps, status.runId, log);
  await removeOtherRuns(deps, [status.runId], log);
}

/**
 * A run that was going when the app was upgraded can hold records its stages stored then (filter owners and JQL with
 * account ids up to 3.3.0; field, field-scheme and screen descriptions up to 3.5.0): the published run's
 * arrays are rewritten without them (SnapshotStore scrubRun). A KVS error here is logged: readSnapshot still serves the records scrubbed, and the next finished crawl
 * deletes this run.
 */
async function scrubPublished(deps: ConsumerDeps, runId: string, log: (l: string) => void): Promise<void> {
  try {
    // a run this version started and wrote (the run index says so) holds no such record: its arrays are not read again
    if (!(await deps.store.runMayHoldOldRecords(runId))) return;
    const rewritten = await deps.store.scrubRun(runId);
    if (rewritten.length > 0) log(`run ${runId}: ${rewritten.join(', ')} rewritten without personal data an earlier version stored`);
  } catch (e) {
    log(`run ${runId}: personal data an earlier version stored could not be removed now (${errorLine(e)}); the next finished crawl removes it`);
  }
}

/**
 * Removes every run's keys but `keep`. A KVS error is logged, not thrown: the run is already saved (done or failed), and
 * the runs left stay in the run index, so removing them is tried again after the next finished crawl.
 */
async function removeOtherRuns(deps: ConsumerDeps, keep: readonly string[], log: (l: string) => void): Promise<void> {
  try {
    const removed = await deps.store.deleteRunsExcept(keep);
    if (removed.runIds.length > 0) log(`removed ${removed.keys} keys of ${removed.runIds.join(', ')}`);
  } catch (e) {
    log(`the keys of earlier runs could not all be removed now (${errorLine(e)}); they are tried again after the next finished crawl`);
  }
}

/**
 * Indexes the runs earlier versions stored (SnapshotStore indexLegacyRuns: the latest snapshot by name, the others by a
 * listing of ct:snap: read one bounded slice per invocation), at each crawl invocation until that is done. A KVS error
 * is logged, not thrown: the crawl goes on, and the next invocation goes on with the search.
 */
async function indexLegacyRuns(deps: ConsumerDeps, log: (l: string) => void): Promise<void> {
  try {
    const r = await deps.store.indexLegacyRuns(deps.legacySliceBytes);
    if (r.found.length > 0) log(`runs an earlier version of the app stored: ${r.found.join(', ')}; a finished crawl removes them, except the latest snapshot`);
    if (r.error !== undefined) log(`runs an earlier version of the app stored could not all be looked for now (${errorLine(r.error)}); the search goes on at the next invocation`);
    else if (r.gaveUp) log('the search for runs an earlier version of the app stored was given up after too many invocations; keys of a run it did not reach may stay stored');
    else if (!r.done) log('the search for runs an earlier version of the app stored goes on at the next invocation');
  } catch (e) {
    log(`runs an earlier version of the app stored could not all be looked for now (${errorLine(e)}); the search goes on at the next invocation`);
  }
}
