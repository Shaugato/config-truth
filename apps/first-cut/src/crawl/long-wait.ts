// What a crawl does when Jira asks the app to stop calling for a while: its hourly app quota is spent (a 429 whose
// RateLimit-Reason starts with jira-quota), or a 429 asks for more than a minute (src/jira/fetch.ts JiraLongWaitError).
//
// Jira's rule (developer.atlassian.com/cloud/jira/platform/rate-limiting/, read 22 Dec 2026): each read costs 1 point
// plus 1 per object it returns; by default one pool of 65,000 points an hour is shared by every installation of the app
// ("Your app shares a single 65,000 point hourly quota across all tenants"), and a spent pool refuses every call until
// the top of the next UTC hour. One crawl of a mid-size site can cost more than that: a field-configuration site with
// 1,500 custom fields and 40 field configurations spends about 62,000 points on the configurations' items alone (Jira
// lists every field in each configuration and the endpoint takes no filter). So a crawl stopped by the quota must go
// on after the reset, not start over: a new crawl would spend the same points and stop at the same place every hour.
//
// How it goes on (src/crawl/consumer.ts):
// - A stage checkpoints (returns a cursor; the consumer hands over) once it has spent CHECKPOINT_POINTS points in an
//   invocation, as it does when the time budget is spent. So a stop loses at most about that many points of reading.
// - On a long wait the stage's work since its last checkpoint is dropped (its warnings are put back as they were; its
//   records are only stored at checkpoints), the stage stays `running`, and the run waits: ct:crawl:wait (CrawlWait)
//   says where it goes on and until when, the stage shows a `<stage>: waiting: ...` line, and the expected-event record
//   names a wait event (cursor `wait:<hop>:...`, waitCursor). Forge delays one queued event by at most 900 s
//   (developer.atlassian.com/platform/forge/runtime-reference/async-events-api/: "delayed up to 15 minutes"), so the
//   wait is a chain of delayed events, each refreshing lastEventAt (the run is not taken for dead: STALE_RUN_MS is
//   20 minutes) and naming the next hop in the record, so a second delivery of a hop finds no match and does nothing.
// - Once the wait is over the stage runs again from that checkpoint, and its waiting line becomes a line saying the
//   stage was read across a wait (what it read before and after is from different times). That line is only shown
//   when some wait of the stage came at a checkpoint: a stage that waited before its first checkpoint starts over and
//   keeps nothing it read before the wait, so it only loses its waiting line.
// - A run that waited MAX_WAITS times, or MAX_SAME_CURSOR_WAITS times in a row at the same checkpoint (each time Jira
//   stopped it again before its next checkpoint, so what it read after each wait was dropped: other installations may
//   spend the pool first), stops as before: the stored snapshot stays.
// - A stage that fails, after its waits or for any other reason, loses its waiting and waited lines (dropWaitLines):
//   its stored records are removed, and its error says what happened.
// - The stored snapshot stays published the whole time: a waiting run is still running, and only a finished one
//   replaces it.
import type { JiraLongWait } from '../jira/fetch';
import { longWaitCause, longWaitTime } from '../jira/fetch';
import type { CrawlStatus, Stage, StageMeta } from '../model/types';
import type { CrawlWait, SnapshotStore } from '../store/snapshot-store';

/** Forge's longest delay for one queued event, in seconds (see the header). */
export const MAX_EVENT_DELAY_S = 900;
/** Seconds the crawl waits past the time Jira named, so its first call does not land before the reset. */
export const RESET_MARGIN_S = 60;
/**
 * Points a stage may spend in one invocation before it checkpoints. About a sixth of the default hourly pool: a stop
 * for the quota then loses at most this much reading (plus one item), and a stage still gets well past its checkpoint
 * in one hour's pool.
 */
export const CHECKPOINT_POINTS = 10_000;
/** A run stops for good after this many waits (a day of hourly waits). */
export const MAX_WAITS = 24;
/** A run stops for good when this many waits in a row stopped it at the same checkpoint. */
export const MAX_SAME_CURSOR_WAITS = 3;

const WAIT_PREFIX = 'wait:';

/** The cursor of a wait event: the hop number and the stage cursor the run goes on from (`-` for none). */
export function waitCursor(hop: number, cursor: string | null): string {
  return `${WAIT_PREFIX}${hop}:${cursor === null ? '-' : `=${cursor}`}`;
}

/** waitCursor read back; null for any other cursor (a stage's own cursors never start with `wait:`). */
export function parseWaitCursor(cursor: string | null | undefined): { hop: number; cursor: string | null } | null {
  if (typeof cursor !== 'string' || !cursor.startsWith(WAIT_PREFIX)) return null;
  const rest = cursor.slice(WAIT_PREFIX.length);
  const colon = rest.indexOf(':');
  if (colon < 0) return null;
  const hop = Number(rest.slice(0, colon));
  const tail = rest.slice(colon + 1);
  if (!Number.isSafeInteger(hop) || hop < 0) return null;
  if (tail === '-') return { hop, cursor: null };
  if (tail.startsWith('=')) return { hop, cursor: tail.slice(1) };
  return null;
}

/** Seconds to delay the next wait event: the time left (with RESET_MARGIN_S), at most MAX_EVENT_DELAY_S, at least 1. */
export function nextDelaySeconds(until: Date, now: Date): number {
  const left = Math.ceil((until.getTime() - now.getTime()) / 1000);
  return Math.max(1, Math.min(MAX_EVENT_DELAY_S, left));
}

/** The time the crawl calls Jira again: the time Jira named plus RESET_MARGIN_S. */
export function resumeTime(wait: JiraLongWait): Date {
  return new Date(wait.until.getTime() + RESET_MARGIN_S * 1000);
}

function poolNote(pool: CrawlWait['pool'] | undefined): string {
  return pool === 'global' ? ' (one limit for every site that has the app installed)' : '';
}

/** The line a waiting stage shows: why it waits and when the crawl goes on. */
export function waitingWarning(stage: Stage, wait: JiraLongWait, resumeAt: Date, now: Date): string {
  return `${stage}: waiting: ${longWaitCause(wait)}${poolNote(wait.pool)}; the crawl goes on from this stage's last checkpoint after ${longWaitTime({ until: resumeAt, quota: wait.quota }, now)}`;
}

const waitingRe = (stage: Stage) => new RegExp(`^${stage}: waiting: `);
const waitedRe = (stage: Stage) => new RegExp(`^${stage}: read across `);

/** The line a stage keeps once it went on after `n` waits that came at a checkpoint (n >= 1). */
export function waitedWarning(stage: Stage, n: number, quota: boolean): string {
  const what = quota ? 'Jira’s hourly limit on this app’s calls' : 'Jira, which asked the app to wait';
  return `${stage}: read across ${n === 1 ? 'a wait' : `${n} waits`} for ${what}, so what it read before and after ${n === 1 ? 'the wait' : 'a wait'} is from different times`;
}

/** Puts the stage's waiting line in place of any earlier waiting line. */
export function showWaiting(meta: StageMeta, line: string): void {
  meta.warnings = [...meta.warnings.filter((w) => !waitingRe(meta.stage).test(w)), line];
}

/**
 * Replaces the stage's waiting line (and any earlier waited line) by the waited line for `n` waits at a checkpoint
 * (checkpointWaitsOf). With n = 0 every wait of the stage came before its first checkpoint: the stage started over
 * after it, so all it keeps was read after the wait, and only the waiting line goes.
 */
export function showWaited(meta: StageMeta, n: number, quota: boolean): void {
  const rest = meta.warnings.filter((w) => !waitingRe(meta.stage).test(w) && !waitedRe(meta.stage).test(w));
  meta.warnings = n > 0 ? [...rest, waitedWarning(meta.stage, n, quota)] : rest;
}

/**
 * Drops the stage's waiting and waited lines. For a stage that failed: its stored records are removed
 * (dropFailedStageRecords), so a line about what it read before and after a wait describes records the snapshot no
 * longer holds, and a waiting line no longer applies. The stage's error says what happened.
 */
export function dropWaitLines(meta: StageMeta): void {
  meta.warnings = meta.warnings.filter((w) => !waitingRe(meta.stage).test(w) && !waitedRe(meta.stage).test(w));
}

/**
 * How many of the stage's waits came at a checkpoint. A record an earlier version wrote has no count: then every wait
 * of the stage is counted when the last one came at a checkpoint, and none when it did not.
 */
export function checkpointWaitsOf(w: CrawlWait): number {
  return w.checkpointWaits ?? (w.cursor !== null ? w.stageWaits : 0);
}

/**
 * The error a stage records when the run stops for good after its waits (MAX_WAITS, MAX_SAME_CURSOR_WAITS). For waits
 * in a row at one place, `atStart` says that place is the start of the stage (no checkpoint yet).
 */
export function stoppedAfterWaitsError(wait: JiraLongWait, at: Date, why: { waits: number; sameCursor: boolean; atStart?: boolean }): string {
  const how = why.sameCursor
    ? why.atStart
      ? `it waited ${why.waits} times in a row at the start of this stage, and each time Jira stopped it again before the stage reached its first checkpoint`
      : `it waited ${why.waits} times in a row at the same checkpoint of this stage, and each time Jira stopped it again before the stage reached its next checkpoint`
    : `it had waited ${why.waits} times without finishing`;
  return `${longWaitCause(wait)}, so the crawl stopped (${how}). Start a new crawl after ${longWaitTime(wait, at)}`;
}

/** The CrawlWait after one more wait of `runId` at `stage`/`cursor`, counted on from the run's earlier waits. */
export function nextCrawlWait(prior: CrawlWait | null, runId: string, stage: Stage, cursor: string | null, wait: JiraLongWait): CrawlWait {
  const same = prior !== null && prior.runId === runId;
  return {
    runId,
    stage,
    cursor,
    until: resumeTime(wait).toISOString(),
    quota: wait.quota,
    pool: wait.pool ?? null,
    waits: (same ? prior.waits : 0) + 1,
    sameCursorWaits: same && prior.stage === stage && prior.cursor === cursor ? prior.sameCursorWaits + 1 : 1,
    stageWaits: same && prior.stage === stage ? prior.stageWaits + 1 : 1,
    checkpointWaits: (same && prior.stage === stage ? checkpointWaitsOf(prior) : 0) + (cursor !== null ? 1 : 0),
  };
}

/** True when a run may not wait again (it stops for good instead). */
export function waitsSpent(w: CrawlWait): boolean {
  return w.waits > MAX_WAITS || w.sameCursorWaits > MAX_SAME_CURSOR_WAITS;
}

/**
 * For crawl.start: a run that is waiting out a long wait but whose chain of wait events stopped (the run went silent
 * past STALE_RUN_MS: a delayed event lost) goes on instead of a new run starting over. Pushes the event the run's
 * expected-event record names again (delayed until the wait is over), refreshes lastEventAt, and answers the run id;
 * null when the current run is not a waiting one (then a new run may start). A second copy of a wait event that is
 * still queued does nothing: the first to arrive names the next hop in the record.
 * lastEventAt is refreshed before the push (an event that arrives at once must find the run's status as this call left
 * it, not have its progress overwritten by this call afterwards). When the push is refused the run's earlier
 * lastEventAt is put back before the error propagates: the run then still reads as stalled, so the next Start crawl
 * tries again, rather than reading as live for STALE_RUN_MS with nothing queued.
 */
export async function resumeWaitingRun(
  store: SnapshotStore,
  enqueue: (event: { runId: string; stage: Stage; cursor: string | null }, options?: { delayInSeconds?: number }) => Promise<void>,
  now: Date,
): Promise<string | null> {
  const status: CrawlStatus | null = await store.getCurrent();
  if (!status || status.state !== 'running') return null;
  const wait = await store.getCrawlWait();
  const expected = await store.getExpectedEvent();
  if (!wait || wait.runId !== status.runId || !expected || expected.runId !== status.runId || parseWaitCursor(expected.cursor) === null) return null;
  const before = status.lastEventAt;
  const stamp = now.toISOString();
  status.lastEventAt = stamp;
  await store.setCurrent(status);
  const until = new Date(wait.until);
  try {
    await enqueue({ runId: status.runId, stage: expected.stage, cursor: expected.cursor }, until > now ? { delayInSeconds: nextDelaySeconds(until, now) } : {});
  } catch (e) {
    // only when nothing else wrote the run since (a late copy of a wait event would have moved lastEventAt on)
    const current = await store.getCurrent();
    if (current && current.runId === status.runId && current.lastEventAt === stamp) {
      current.lastEventAt = before;
      await store.setCurrent(current);
    }
    throw e;
  }
  return status.runId;
}
