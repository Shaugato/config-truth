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
// - The crawl also waits, the same way, once it has spent this installation's share of the hour's pool
//   (HOURLY_SHARE_POINTS, below), so one site's crawl never spends the pool every other site needs.
import type { JiraLongWait } from '../jira/fetch';
import { longWaitCause, longWaitTime } from '../jira/fetch';
import type { CrawlStatus, Stage, StageMeta } from '../model/types';
import type { CrawlWait, SnapshotStore, WaitKinds } from '../store/snapshot-store';
import { placeWarning } from './shared';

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

/**
 * The line a waiting stage shows: why it waits and when the crawl goes on. `atCheckpoint` false: the wait came before
 * the stage's first checkpoint, so the stage keeps nothing it read before the wait and starts again from its beginning.
 */
export function waitingWarning(stage: Stage, wait: JiraLongWait, resumeAt: Date, now: Date, atCheckpoint = true): string {
  const when = longWaitTime({ until: resumeAt, quota: wait.quota }, now);
  const how = atCheckpoint ? `the crawl goes on from this stage's last checkpoint after ${when}` : `the crawl starts this stage again after ${when}`;
  return `${stage}: waiting: ${longWaitCause(wait)}${poolNote(wait.pool)}; ${how}`;
}

// ---------- this installation's share of the hourly pool ----------
//
// Jira's default pool of 65,000 points an hour is shared by every installation of the app (see the header). A crawl that
// called at full speed until Jira refused would spend all of it within minutes on a mid-size site, and then every other
// installation, whose pages each make an admin check, would be refused until the top of the hour. So one
// installation's crawl spends at most HOURLY_SHARE_POINTS in a UTC hour (ct:crawl:points, HourPoints, counts what the
// crawl spent in the current hour across its invocations and runs). Once the share is spent the stage checkpoints (or
// the next stage is not started), and the run waits until the next UTC hour (plus RESET_MARGIN_S) through the same chain
// of delayed events as a wait Jira asks for. Such a wait is the app's own choice, so it does not count toward MAX_WAITS
// or MAX_SAME_CURSOR_WAITS: a large crawl takes as many hours as its points need. The stage shows shareWaitingWarning.
// The share is counted from the points the app estimates (src/jira/fetch.ts callPoints), so it can be off by the
// difference to Jira's own count, and the crawl can pass it by the cost of the one item a stage was reading, or of a
// whole stage that does not checkpoint (projects, fields: on a site with 1,500 custom fields the fields stage costs
// about 3,100 points). The app's own page calls (the admin check) are not counted.

/** Points of Jira's hourly app pool one installation's crawl aims to spend in one UTC hour (under a quarter of it); it can pass it by one item or one stage that does not checkpoint (see above). */
export const HOURLY_SHARE_POINTS = 15_000;
/** Jira's default hourly pool, shared by every installation of the app (see the header). */
export const APP_HOURLY_POOL_POINTS = 65_000;

/** The points the crawl spent in one UTC hour (ct:crawl:points). */
export interface HourPoints {
  /** the UTC hour, `YYYY-MM-DDTHH` (utcHourOf) */
  hour: string;
  points: number;
}

/** The UTC hour a time falls in, as HourPoints names it: `2026-12-22T09`. */
export function utcHourOf(t: Date): string {
  return t.toISOString().slice(0, 13);
}

/** When a crawl that spent its hourly share calls Jira again: the start of the next UTC hour plus RESET_MARGIN_S. */
export function shareResumeTime(now: Date): Date {
  const HOUR = 3_600_000;
  return new Date(Math.floor(now.getTime() / HOUR) * HOUR + HOUR + RESET_MARGIN_S * 1000);
}

/** 15000 as `15,000`. */
function thousands(n: number): string {
  return String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** The start of the cause in shareWaitingWarning, after `<stage>: waiting: `. */
export const SHARE_WAIT_CAUSE = 'this site’s share of Jira’s hourly limit on this app’s calls is used up';

/**
 * The line a stage shows while the run waits because this installation spent its hourly share. `atCheckpoint` false:
 * the stage has not started (the share was spent before it), so it starts after the wait.
 */
export function shareWaitingWarning(stage: Stage, share: number, resumeAt: Date, now: Date, atCheckpoint: boolean): string {
  const when = longWaitTime({ until: resumeAt, quota: true }, now);
  const how = atCheckpoint ? `the crawl goes on from this stage's last checkpoint after ${when}` : `the crawl starts this stage after ${when}`;
  return `${stage}: waiting: ${SHARE_WAIT_CAUSE} (a crawl spends about ${thousands(share)} of the ${thousands(APP_HOURLY_POOL_POINTS)} points an hour that every site with the app installed shares); ${how}`;
}

/**
 * The CrawlWait for a wait on this installation's hourly share at `stage`/`cursor`. It is not counted toward MAX_WAITS
 * or MAX_SAME_CURSOR_WAITS (`waits` stays; `sameCursorWaits` stays only when the run waits at the same place again, else
 * it starts at 0), but it is one of the stage's waits, and one at a checkpoint when `cursor` is not null (the stage's
 * waited line counts it).
 */
export function nextShareWait(prior: CrawlWait | null, runId: string, stage: Stage, cursor: string | null, until: Date, relistBoundWaits?: number): CrawlWait {
  const same = prior !== null && prior.runId === runId;
  const sameStage = same && prior.stage === stage;
  const relisted = relistBoundWaits ?? (sameStage ? (prior.relistBoundWaits ?? 0) : 0);
  return {
    runId,
    stage,
    cursor,
    until: until.toISOString(),
    quota: true,
    pool: null,
    waits: same ? prior.waits : 0,
    sameCursorWaits: sameStage && prior.cursor === cursor ? prior.sameCursorWaits : 0,
    stageWaits: (sameStage ? prior.stageWaits : 0) + 1,
    checkpointWaits: (sameStage ? checkpointWaitsOf(prior) : 0) + (cursor !== null ? 1 : 0),
    checkpointWaitKinds: addKind(sameStage ? checkpointKindsOf(prior) : null, cursor !== null ? 'share' : null),
    share: true,
    ...(relisted > 0 ? { relistBoundWaits: relisted } : {}),
  };
}

// ---------- a stage held back by listing its input again ----------
//
// A stage that lists its whole input again on every invocation (StageContext.startPointsCount marks where that list
// ends) pays for the list in every hour's share. When the list alone costs about the share, the stage reads one item an
// hour and the run never ends: share waits do not count toward MAX_WAITS, and each comes at a new checkpoint. So a stage
// that waits for the share MAX_RELIST_BOUND_SHARE_WAITS times in a row after such an invocation fails (relistBoundError).
// The stages that list their input again keep it at their first checkpoint (boards, fieldConfigs) or go on from a list
// position (workflows), so this only stops a stage whose list cannot be kept.

/** A stage fails after this many share waits in a row, each after an invocation that relistBound says was held back. */
export const MAX_RELIST_BOUND_SHARE_WAITS = 2;

/**
 * True when an invocation of a stage that ended at a checkpoint for the share was held back by its list: it spent at
 * least half the share listing its input again (`relistPoints`, the points before startPointsCount) and under a tenth of
 * the share past that list (`stagePoints` is all it spent).
 */
export function relistBound(relistPoints: number, stagePoints: number, share: number): boolean {
  return relistPoints >= share / 2 && stagePoints - relistPoints < share / 10;
}

/** The share waits in a row that relistBound said were held back, of `runId` at `stage` (0 for another run or stage). */
export function relistBoundWaitsOf(prior: CrawlWait | null, runId: string, stage: Stage): number {
  return prior !== null && prior.runId === runId && prior.stage === stage ? (prior.relistBoundWaits ?? 0) : 0;
}

/** The error of a stage stopped because listing its input again took about all of each hour's share. */
export function relistBoundError(relistPoints: number, share: number, waits: number): string {
  return `the stage lists all of its input again each time it goes on, and in ${waits} hours in a row that list alone cost about ${thousands(relistPoints)} of the ${thousands(share)} points this site's crawl spends an hour, so it read almost nothing past the list; it was stopped rather than left waiting without end`;
}

const waitingRe = (stage: Stage) => new RegExp(`^${stage}: waiting: `);
const waitedRe = (stage: Stage) => new RegExp(`^${stage}: read across `);

/** What a stage waited for, as its waited line names it. */
const WAIT_KIND_TEXT: Record<keyof WaitKinds, string> = {
  share: 'this site’s share of Jira’s hourly limit on this app’s calls',
  quota: 'Jira’s hourly limit on this app’s calls',
  asked: 'Jira, which asked the app to wait',
};
const WAIT_KIND_ORDER: readonly (keyof WaitKinds)[] = ['share', 'quota', 'asked'];

/**
 * The line a stage keeps once it went on after `n` waits that came at a checkpoint (n >= 1). `kinds` counts those waits
 * by what they were for (checkpointKindsOf); when it is not known (null, or its counts do not add up to n) the line
 * names no cause rather than guess one.
 */
export function waitedWarning(stage: Stage, n: number, kinds: WaitKinds | null): string {
  const waits = n === 1 ? 'a wait' : `${n} waits`;
  const tail = `so what it read before and after ${n === 1 ? 'the wait' : 'a wait'} is from different times`;
  const parts = kinds === null ? [] : WAIT_KIND_ORDER.filter((k) => kinds[k] > 0).map((k) => ({ count: kinds[k], what: WAIT_KIND_TEXT[k] }));
  const known = parts.reduce((sum, p) => sum + p.count, 0) === n;
  if (!known || parts.length === 0) return `${stage}: read across ${waits}, ${tail}`;
  const [only] = parts;
  if (parts.length === 1 && only) return `${stage}: read across ${waits} for ${only.what}, ${tail}`;
  const each = parts.map((p) => `${p.count} for ${p.what}`);
  const listed = `${each.slice(0, -1).join(', ')} and ${each[each.length - 1]}`;
  return `${stage}: read across ${waits} (${listed}), ${tail}`;
}

/**
 * Puts the stage's waiting line in place of any earlier waiting line, where a kept warning goes (src/crawl/shared.ts
 * placeWarning): never after the stage's counting line, which readers look for as its last line.
 */
export function showWaiting(meta: StageMeta, line: string): void {
  const rest = meta.warnings.filter((w) => !waitingRe(meta.stage).test(w));
  placeWarning(rest, line);
  meta.warnings = rest;
}

/**
 * Replaces the stage's waiting line (and any earlier waited line) by the waited line for `n` waits at a checkpoint
 * (checkpointWaitsOf), counted by kind (checkpointKindsOf; null: not known). With n = 0 every wait of the stage came
 * before its first checkpoint: the stage started over after it, so all it keeps was read after the wait, and only the
 * waiting line goes. The waited line goes where a kept warning goes (placeWarning), never after the counting line.
 */
export function showWaited(meta: StageMeta, n: number, kinds: WaitKinds | null): void {
  const rest = meta.warnings.filter((w) => !waitingRe(meta.stage).test(w) && !waitedRe(meta.stage).test(w));
  if (n > 0) placeWarning(rest, waitedWarning(meta.stage, n, kinds));
  meta.warnings = rest;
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

/** The kind of one wait: the app's own hourly share, Jira's hourly quota, or a Retry-After over a minute. */
function kindOf(w: Pick<CrawlWait, 'quota' | 'share'>): keyof WaitKinds {
  return w.share === true ? 'share' : w.quota ? 'quota' : 'asked';
}

/**
 * The stage's waits at a checkpoint (checkpointWaitsOf), counted by kind. A record an earlier version wrote has no
 * counts: then all of them are counted as the kind of its last wait (the only one it records).
 */
export function checkpointKindsOf(w: CrawlWait): WaitKinds {
  const k = w.checkpointWaitKinds;
  if (k && [k.share, k.quota, k.asked].every((x) => Number.isSafeInteger(x) && x >= 0)) return { share: k.share, quota: k.quota, asked: k.asked };
  const out: WaitKinds = { share: 0, quota: 0, asked: 0 };
  out[kindOf(w)] = checkpointWaitsOf(w);
  return out;
}

/** `prior` (none: all 0) with one more wait of `kind` (null: the wait was not at a checkpoint, so nothing is added). */
function addKind(prior: WaitKinds | null, kind: keyof WaitKinds | null): WaitKinds {
  const out: WaitKinds = prior ? { ...prior } : { share: 0, quota: 0, asked: 0 };
  if (kind !== null) out[kind] += 1;
  return out;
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
    checkpointWaitKinds: addKind(same && prior.stage === stage ? checkpointKindsOf(prior) : null, cursor !== null ? kindOf({ quota: wait.quota }) : null),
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
