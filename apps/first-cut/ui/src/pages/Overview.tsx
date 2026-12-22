// Overview: the crawl (per-stage status, Start crawl, a live activity trace while it runs), the latest snapshot's
// "as of", what the snapshot could not read, and how the app reads the site.
import { useEffect, useMemo, useRef, useState } from 'react';
import { RESUME_WAITING_RUN_MS } from '../../../src/api';
import type { CrawlStatus } from '../../../src/model/types';
import { STAGES } from '../../../src/model/types';
import { Empty, ErrorNotice, Loading, NotCoveredList, Notice, StatusBadge } from '../components';
import { READ_SPAN_NOTE_MS, STAGE_EXPLAINER, STAGE_LABEL, durationLabel, failedRunOutcome, fieldModelOfCoverage, formatDateTime, formatTime, isModelSkip, modelSkipNote, notCoveredLines, plural, readSpanOf, relativeTime, schemesUnreadOfCoverage, traceLines, utcMinute, warningText } from '../format';
import { useAction, useAnswer, usePageVisible } from '../hooks';
import type { Transport } from '../transport';

/**
 * How often the Overview reads crawl.status while a run is going. Every crawl.status call on Forge makes one Jira call
 * (the admin check, POST /rest/api/3/permissions/check), and that call counts against Jira's hourly quota on the app's
 * calls, which by default every site that installs the app shares (JIRA_QUOTA_NOTE). The stage table changes only a few
 * times per stage, so the page reads it every `firstMs` and, while an answer says the same as the one before, waits twice
 * as long each time, up to `maxMs`; a change (or a new run) starts again at `firstMs`. A hidden tab does not read it at all.
 * The fixture (`?fixture=1`) makes no Jira call and advances one stage per read, so it reads every `fixtureMs`.
 */
export interface PollTiming {
  firstMs: number;
  maxMs: number;
  fixtureMs: number;
  /**
   * The wait between reads while the run waits out Jira's hourly limit (a stage shows a `<stage>: waiting:` line). Jira
   * refuses the admin check then too, so reading every `maxMs` would only spend the shared limit; the run goes on by
   * itself. Left out: WAITING_POLL_MS.
   */
  waitingMs?: number;
  /** How long past the time Jira named (AnswerErrorBody.retryAt) the page waits before reading again. Left out: QUOTA_READ_MARGIN_MS. */
  quotaMarginMs?: number;
}

export const WAITING_POLL_MS = 5 * 60_000;
/**
 * While Jira refuses the admin check for a long wait (its hourly limit on the app's calls is used up), every
 * crawl.status read is refused too, so the page reads again only after the time Jira named, plus this margin: a waiting
 * crawl calls Jira again 60 s after that time (src/crawl/long-wait.ts RESET_MARGIN_S).
 */
export const QUOTA_READ_MARGIN_MS = 2 * 60_000;
/** The longest the page waits for a time Jira named before reading again (the hourly limit is never longer than this). */
export const QUOTA_READ_MAX_MS = 65 * 60_000;

export const POLL_TIMING: PollTiming = { firstMs: 5000, maxMs: 30000, fixtureMs: 3000 };

/**
 * The wait before the next crawl.status read after a read refused for a long wait that ends at `retryAt`: until that
 * time plus the margin (at least `firstMs`, at most QUOTA_READ_MAX_MS). A time that is not a time, or one already passed
 * with the margin (the page's clock is ahead of Jira's, or Jira refused again for the same time), waits `waitingMs`.
 */
export function retryReadMs(retryAt: string | undefined, nowMs: number, t: PollTiming = POLL_TIMING): number {
  const at = retryAt === undefined ? Number.NaN : Date.parse(retryAt);
  const left = at + (t.quotaMarginMs ?? QUOTA_READ_MARGIN_MS) - nowMs;
  if (Number.isNaN(left) || left <= 0) return t.waitingMs ?? WAITING_POLL_MS;
  return Math.min(QUOTA_READ_MAX_MS, Math.max(t.firstMs, left));
}

/**
 * The time (ms since the epoch) before which a crawl.status read refused for a long wait ending at `retryAt` is not
 * repeated: that time plus the margin. 0 for a time that is not a time (nothing is held back then).
 */
export function quotaDeadlineMs(retryAt: string | undefined, t: PollTiming = POLL_TIMING): number {
  const at = retryAt === undefined ? Number.NaN : Date.parse(retryAt);
  return Number.isNaN(at) ? 0 : at + (t.quotaMarginMs ?? QUOTA_READ_MARGIN_MS);
}

/** The wait before the next crawl.status read: `firstMs` after an answer that changed something, else twice the last wait, at most `maxMs`. */
export function nextPollMs(lastMs: number, changed: boolean, t: PollTiming = POLL_TIMING): number {
  return changed ? t.firstMs : Math.min(Math.max(lastMs, t.firstMs) * 2, t.maxMs);
}

/**
 * Jira's hourly quota on an app's REST calls (developer.atlassian.com/cloud/jira/platform/rate-limiting): on the default
 * tier one quota is shared by every site that installs the app, and once it is spent Jira refuses the app's calls until
 * the next full UTC hour.
 */
export const JIRA_QUOTA_NOTE =
  'Jira limits the calls an app makes in an hour, and by default every site that installs the app shares one limit. When it is used up, Jira refuses the app’s calls until the next full hour (UTC): until then the pages cannot check that you are a Jira admin, and a crawl waits and then goes on from its last checkpoint. A crawl spends about a quarter of that limit in an hour (a stage that cannot stop part way can take it a little over) and then waits for the next hour, so a large site’s crawl can take several hours; the stored snapshot stays in use until the crawl finishes.';

/** Shown while the run waits out Jira's hourly limit (the stage's own line says until when). */
export const WAITING_NOTE =
  'The crawl is waiting for Jira’s hourly limit on this app’s calls. It goes on by itself from its last checkpoint; the stage’s warning says when. The stored snapshot stays in use until the crawl finishes.';
/**
 * Shown while the run waits because this site's crawl spent its own share of Jira's hourly limit (src/crawl/long-wait.ts
 * shareWaitingWarning): Jira has not refused anything, the crawl holds back so other sites keep their part of the limit.
 */
export const WAITING_SHARE_NOTE =
  'The crawl is waiting for the next hour: it spent this site’s share of Jira’s hourly limit on this app’s calls, which every site that installs the app shares. It goes on by itself from its last checkpoint; the stage’s warning says when. The stored snapshot stays in use until the crawl finishes.';
/**
 * WAITING_SHARE_NOTE when the share was spent before the waiting stage started (the stage is still pending, and its line
 * says the crawl starts it after the wait): the stage has no checkpoint, it starts from the beginning.
 */
export const WAITING_SHARE_NEXT_STAGE_NOTE =
  'The crawl is waiting for the next hour: it spent this site’s share of Jira’s hourly limit on this app’s calls, which every site that installs the app shares. It starts its next stage by itself after the wait; that stage’s warning says when. The stored snapshot stays in use until the crawl finishes.';
/**
 * Shown while the run waits for another long wait Jira asked for (a Retry-After over a minute that is not the hourly
 * limit: src/jira/fetch.ts jiraLongWaitOf); the stage's own line gives the cause and the time.
 */
export const WAITING_OTHER_NOTE =
  'The crawl is waiting because Jira asked the app to wait. It goes on by itself from its last checkpoint; the stage’s warning says when. The stored snapshot stays in use until the crawl finishes.';
/**
 * Shown after the refusal's own message (which names the time) when a crawl.status read is refused for a long wait while
 * the last read showed a running crawl.
 */
export const STATUS_WAIT_NOTE =
  'The crawl status below is from the last read. This page reads it again by itself after that time. A crawl that Jira refuses in the same way waits and then goes on from its last checkpoint; the stored snapshot stays in use until it finishes.';
/**
 * Shown when a waiting run has been silent for 20 minutes (its delayed queue event was lost) and Start crawl can still go
 * on with it (crawl.status `resumable`). Start a new crawl (crawl.start `fresh`) is offered next to Continue crawl.
 */
export const STALE_WAITING_NOTE =
  'The crawl was waiting for Jira’s hourly limit and has been silent for more than 20 minutes: its queued wait stopped. Continue crawl goes on from its last checkpoint, and the stages it finished keep what they read before. Start a new crawl reads everything again.';
/**
 * Shown next to Start a new crawl while the run waits for the next hour on this site's share of the hourly limit
 * (crawl.status `replaceable`).
 */
export const REPLACE_SHARE_WAIT_NOTE =
  'Start a new crawl stops this crawl and reads everything again from the start: what this crawl has read so far is not used. The new crawl keeps to the same hourly share, so it also waits for the next hour once that share is spent.';

/**
 * REPLACE_SHARE_WAIT_NOTE, and, when the run began reading more than READ_SPAN_NOTE_MS before `now` (the earliest start
 * of its stages, as readSpanOf counts a stored snapshot's span), when that was: what its first stages read is then older
 * than the time it will finish by at least that much. A run that has read for less than that, or has started no stage
 * yet, gets the note alone.
 */
export function replaceShareWaitNote(run: CrawlStatus | null, now: Date): string {
  const starts = run === null ? [] : STAGES.map((s) => run.stages[s].startedAt).filter((t): t is string => t !== null).map((t) => Date.parse(t)).filter((t) => Number.isFinite(t));
  if (starts.length === 0) return REPLACE_SHARE_WAIT_NOTE;
  const first = Math.min(...starts);
  const span = now.getTime() - first;
  if (span <= READ_SPAN_NOTE_MS) return REPLACE_SHARE_WAIT_NOTE;
  const hours = Math.floor(span / READ_SPAN_NOTE_MS);
  return `${REPLACE_SHARE_WAIT_NOTE} This crawl began reading at ${formatDateTime(new Date(first).toISOString())}, more than ${plural(hours, 'hour')} ago, so what its first stages read is older than the time it will finish.`;
}

/**
 * Shown, with Start a new crawl disabled, while the run waiting on this site's share is about to record its wait again
 * (crawl.status `replaceHeld` 'due', or `replaceableUntil` passed with `replaceCheckAt` set): the resolver does not replace
 * it until that is recorded, and the page reads the status again at `replaceCheckAt`.
 */
export const REPLACE_HELD_DUE_NOTE =
  'The waiting crawl is about to record its wait again, so it cannot be replaced for a moment. This page offers Start a new crawl again once that is recorded.';

/**
 * Shown, with Start a new crawl disabled, when the waiting run's next check is over a minute late (crawl.status
 * `replaceHeld` 'late'): it may never come, and the run then counts as stalled at `staleAt`, when the page reads the
 * status again and a new crawl can be started. The times are UTC, as in the stage's wait line below the card and the
 * resolver's refusal for the same state (src/resolver.ts shareWaitLateRefusal: `staleAt` rounded up to the minute).
 */
export function replaceHeldLateNote(nextCheckAt: string | undefined, staleAt: string | undefined, now: Date = new Date()): string {
  const due = nextCheckAt === undefined ? 'The waiting crawl’s next check' : `The waiting crawl’s check due at ${utcMinute(nextCheckAt, now)}`;
  const from = staleAt === undefined ? '20 minutes after its last check' : `from ${utcMinute(staleAt, now, true)}, 20 minutes after its last check`;
  return `${due} has not been recorded yet, so the crawl cannot be replaced now. If the check comes, Start a new crawl is offered again. If the crawl stays silent, a new crawl can be started ${from}.`;
}

/**
 * Whether the run waits on this site's share before a stage starts: the stage showing the share's waiting line is still
 * pending (src/crawl/consumer.ts waits between stages when a stage that does not checkpoint, or the last batch of one,
 * spent the share, or an earlier run spent the hour's share). Its line then says the crawl starts the stage after the wait.
 */
export function shareWaitBeforeStage(run: CrawlStatus | null): boolean {
  if (!run || run.state !== 'running') return false;
  return STAGES.some((s) => {
    const m = run.stages[s];
    return m.status === 'pending' && m.warnings.some((w) => w.startsWith(`${s}: waiting: `) && /share of Jira.s hourly limit/.test(w));
  });
}
/** STALE_WAITING_NOTE for a wait on this site's share of the hourly limit (WAITING_SHARE_NOTE). */
export const STALE_WAITING_SHARE_NOTE =
  'The crawl was waiting for the next hour, after spending this site’s share of Jira’s hourly limit, and has been silent for more than 20 minutes: its queued wait stopped. Continue crawl goes on from its last checkpoint, and the stages it finished keep what they read before. Start a new crawl reads everything again.';
/** STALE_WAITING_NOTE for a wait that is not the hourly limit (WAITING_OTHER_NOTE). */
export const STALE_WAITING_OTHER_NOTE =
  'The crawl was waiting because Jira asked the app to wait, and has been silent for more than 20 minutes: its queued wait stopped. Continue crawl goes on from its last checkpoint, and the stages it finished keep what they read before. Start a new crawl reads everything again.';
/**
 * Shown when a waiting run went silent and Start crawl can no longer go on with it (crawl.status `resumable` false):
 * it has been silent for RESUME_WAITING_RUN_MS or more (`silentLong`), or the record of where it goes on from is gone.
 */
export function staleWaitingEndedNote(cause: WaitCause, silentLong: boolean): string {
  const end = silentLong
    ? 'has been silent for more than a day, so it is not continued: the stages it finished were read too long ago.'
    : 'its queued wait stopped, and the record of where it would go on from is gone, so it cannot be continued.';
  return `The crawl ${waitedWhy(cause)}, and ${end} Restart crawl reads everything again.`;
}

/**
 * Shown when a waiting run went silent and whether Start crawl can go on with it could not be checked (crawl.status
 * `resumableUnread`: a read of its wait records failed, so they may well still be there). Try again reads the status
 * again; Restart crawl starts a new run.
 */
export function staleWaitingUnreadNote(cause: WaitCause): string {
  return `The crawl ${waitedWhy(cause)}, and its queued wait stopped. Whether it can be continued from its last checkpoint could not be checked, because reading its wait record failed. Try again checks once more. Restart crawl reads everything again.`;
}

/** The run's wait, by cause, as the stalled-run notes say it. */
function waitedWhy(cause: WaitCause): string {
  return cause === 'quota'
    ? 'was waiting for Jira’s hourly limit'
    : cause === 'share'
      ? 'was waiting for the next hour, after spending this site’s share of Jira’s hourly limit'
      : 'was waiting because Jira asked the app to wait';
}

/** True when a stage of the run shows that it waits out a long wait from Jira (src/crawl/long-wait.ts waitingWarning). */
export function isWaitingRun(run: CrawlStatus | null): boolean {
  return waitingCause(run) !== null;
}

/** Why a run waits: Jira's hourly limit is used up, this site's crawl spent its own share of it, or Jira asked for a wait. */
export type WaitCause = 'quota' | 'share' | 'other';

/**
 * Why the run waits, from its stages' `<stage>: waiting: <cause>...` lines (src/crawl/long-wait.ts waitingWarning, whose
 * cause is src/jira/fetch.ts longWaitCause, and shareWaitingWarning): 'share' when a line's cause names this site's
 * share of Jira's hourly limit (the crawl holds back on its own), 'quota' when it names Jira's hourly limit, 'other' for
 * any other long wait (Jira asked the app to wait), null when no stage waits. The page's note then names only the cause
 * the stage's own line names.
 */
export function waitingCause(run: CrawlStatus | null): WaitCause | null {
  if (!run || run.state !== 'running') return null;
  let cause: WaitCause | null = null;
  for (const s of STAGES) {
    for (const w of run.stages[s].warnings) {
      const prefix = `${s}: waiting: `;
      if (!w.startsWith(prefix)) continue;
      const said = w.slice(prefix.length).split(';')[0] ?? '';
      if (/share of Jira.s hourly limit/.test(said)) return 'share';
      if (/hourly limit/.test(said)) return 'quota';
      cause = 'other';
    }
  }
  return cause;
}

/** The note for a live waiting run, by cause (`beforeStage`: a share wait before its stage started, shareWaitBeforeStage). */
function waitingNoteOf(cause: WaitCause, beforeStage: boolean): string {
  if (cause === 'share') return beforeStage ? WAITING_SHARE_NEXT_STAGE_NOTE : WAITING_SHARE_NOTE;
  return cause === 'quota' ? WAITING_NOTE : WAITING_OTHER_NOTE;
}

/** The note for a stalled waiting run that Continue crawl goes on with, by cause. */
function staleWaitingNoteOf(cause: WaitCause | null): string {
  return cause === 'quota' ? STALE_WAITING_NOTE : cause === 'share' ? STALE_WAITING_SHARE_NOTE : STALE_WAITING_OTHER_NOTE;
}

/** Under Stages when crawl.status could not be read (its error is shown above, under Latest snapshot). */
export const STATUS_UNREAD_STAGES = 'The crawl status could not be read, so the stages are not shown. Try again above.';
/** Under Activity when crawl.status could not be read. */
export const STATUS_UNREAD_ACTIVITY = 'The crawl status could not be read, so the activity is not shown.';
/** The disabled Start crawl button's title when crawl.status could not be read. */
export const STATUS_UNREAD_START = 'The crawl status could not be read, so whether a crawl is running is not known. Try again above, then start a crawl.';

export function OverviewPage({ transport, pollTiming = POLL_TIMING }: { transport: Transport; pollTiming?: PollTiming }) {
  const status = useAnswer(transport, 'crawl.status', {}, 'status');
  const coverage = useAnswer(transport, 'snapshot.coverage', {}, 'coverage');
  const start = useAction(transport, 'crawl.start');
  const [now, setNow] = useState(() => new Date());

  const current: CrawlStatus | null = status.load.value?.current ?? null;
  /**
   * No crawl.status answer has been read yet (the first read is loading, or it failed): whether a run exists or is
   * going is not known, so the page says neither "no crawl has run" nor offers Start crawl. `current` alone is null both
   * then and when no run exists.
   */
  const statusUnknown = !status.load.value;
  const statusUnread = statusUnknown && status.load.state === 'error';
  const running = current?.state === 'running';
  /** running but silent for 20 minutes: the consumer died; the resolver allows a restart */
  const stale = running && status.load.value?.live === false;
  /** a stage waits out a long wait from Jira */
  const cause = waitingCause(current);
  const waiting = cause !== null;
  /**
   * a stale run that Start crawl goes on with (resolver crawl.status `resumable`: a waiting run whose wait records are
   * kept, silent for less than RESUME_WAITING_RUN_MS); any other stale run is replaced by a new run
   */
  const resumable = stale && status.load.value?.resumable === true;
  /**
   * a live run that only waits for the next hour on this site's share of Jira's hourly limit (resolver crawl.status
   * `replaceable`): such waits count toward no limit, so a large site's crawl can wait for many hours, and Start a new
   * crawl is the way to stop it and read everything again
   */
  /**
   * the last moment Start a new crawl replaces the run (crawl.status `replaceableUntil`), ms since the epoch: the page
   * stops offering it then, since the resolver refuses it after that and the next read of the status may come later
   */
  const replaceableUntil = Date.parse(status.load.value?.replaceableUntil ?? '');
  const replaceWindowPassed = Number.isFinite(replaceableUntil) && now.getTime() >= replaceableUntil;
  const replaceable = running && !stale && status.load.value?.replaceable === true && !replaceWindowPassed;
  /**
   * Start a new crawl is held (shown disabled, with why) while the resolver refuses it only because of the waiting run's
   * next wait event: 'due' while that event is near or due (crawl.status `replaceHeld`, or a replace window that closed
   * for it, `replaceCheckAt` set), 'late' once it is over a minute late. crawl.start refuses then with the same reason
   */
  const replaceHeld: 'due' | 'late' | null =
    !running || stale
      ? null
      : (status.load.value?.replaceHeld ?? (status.load.value?.replaceable === true && replaceWindowPassed && status.load.value.replaceCheckAt !== undefined ? 'due' : null));
  /**
   * when the page reads the status again to see whether Start a new crawl is offered again (crawl.status
   * `replaceCheckAt`), ms since the epoch: only while the window is open or held, since the regular reads while a run
   * waits are 5 minutes apart and a wait event comes up to every 15 minutes
   */
  const replaceCheckAt = replaceable || replaceHeld !== null ? Date.parse(status.load.value?.replaceCheckAt ?? '') : Number.NaN;
  /** the replaceCheckAt values already read again for: each one is read at most once, so a page clock ahead of the resolver's cannot loop */
  const replaceChecked = useRef<Set<number>>(new Set());
  useEffect(() => {
    if (!running || stale || status.load.value?.replaceable !== true || !Number.isFinite(replaceableUntil)) return;
    const left = replaceableUntil - Date.now();
    if (left <= 0) {
      if (now.getTime() < replaceableUntil) setNow(new Date());
      return;
    }
    // a timer longer than about 24.8 days fires at once; a share wait is never that long
    const h = setTimeout(() => setNow(new Date()), Math.min(left + 50, 2 ** 31 - 1));
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, stale, replaceableUntil, status.load.value?.replaceable]);
  /** the stale run has been silent for RESUME_WAITING_RUN_MS or more (by this page's clock): too old to go on with */
  const silentLong = stale && current !== null && now.getTime() - Date.parse(current.lastEventAt ?? current.startedAt) >= RESUME_WAITING_RUN_MS;
  /**
   * a stale run for which whether Start crawl goes on with it could not be checked (crawl.status `resumableUnread`: a read
   * of its wait records failed): not said to be gone, and Try again reads the status again. Only for a run that shows a
   * waiting line (`waiting`), the one case whose note (staleWaitingUnreadNote) says what Try again does: a run that never
   * waited has nothing to continue, and gets only Restart crawl
   */
  const resumeUnread = stale && waiting && !resumable && !silentLong && status.load.value?.resumableUnread === true;
  /**
   * The last read was refused because Jira asked the app to wait a long time (its hourly limit on the app's calls is
   * used up), while the read before showed a running crawl. Every read until the time Jira named is refused the same way
   * (each one is the admin check), so the page shows the wait, not an error, and reads again only after that time. Only
   * for a live run: the page does not poll a stale one, so it would never read again by itself, and the error notice's
   * Try again (its message names the time) is then the way to read it.
   */
  const statusRetryAt = running && !stale && status.load.state === 'error' ? status.load.error.retryAt : undefined;
  const statusWait = statusRetryAt !== undefined;

  const fixture = transport.kind === 'fixture';
  const visible = usePageVisible();
  const [pollMs, setPollMs] = useState(() => (fixture ? pollTiming.fixtureMs : pollTiming.firstMs));
  /** one more for every crawl.status answer (or failure): the next read is timed from the last answer, never stacked */
  const [answers, setAnswers] = useState(0);
  /** what the last crawl.status answer said about the run, to tell whether the next one changed anything */
  const lastRun = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (status.load.state === 'loading') return;
    const said = status.load.state === 'ok' ? JSON.stringify(status.load.value.current) : undefined;
    const changed = said !== undefined && said !== lastRun.current;
    if (said !== undefined) lastRun.current = said;
    // a failed read (a rate limit, an outage) waits longer too, as an answer that changed nothing does
    setPollMs((ms) => (fixture ? pollTiming.fixtureMs : nextPollMs(ms, changed, pollTiming)));
    setAnswers((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.load]);

  const polling = running && !stale && visible;
  /**
   * the time Jira named plus the margin (ms since the epoch), while statusWait: before it a read would be refused the
   * same way. The deadline itself, not the time the next read is timed for: a tab shown after the deadline reads at once
   */
  const statusWaitUntil = useRef(0);
  useEffect(() => {
    if (!polling) return;
    const delay = statusWait
      ? retryReadMs(statusRetryAt, Date.now(), pollTiming)
      : waiting && !fixture
        ? Math.max(pollMs, pollTiming.waitingMs ?? WAITING_POLL_MS)
        : pollMs;
    statusWaitUntil.current = statusWait ? quotaDeadlineMs(statusRetryAt, pollTiming) : 0;
    const h = setTimeout(() => {
      status.reload();
      setNow(new Date());
    }, delay);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [polling, pollMs, answers, waiting, statusWait, statusRetryAt]);

  // the read at replaceCheckAt (Start a new crawl held or about to be): at most once per time the resolver named, and
  // never sooner than `firstMs`, so a page clock ahead of the resolver's makes no run of reads. Not while a read is
  // refused for a long wait (statusWait): that read would be refused the same way
  useEffect(() => {
    if (!polling || status.load.state !== 'ok' || !Number.isFinite(replaceCheckAt) || replaceChecked.current.has(replaceCheckAt)) return;
    const at = replaceCheckAt;
    const delay = Math.min(Math.max(at - Date.now(), pollTiming.firstMs), 2 ** 31 - 1);
    const h = setTimeout(() => {
      replaceChecked.current.add(at);
      status.reload();
      setNow(new Date());
    }, delay);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [polling, status.load.state, replaceCheckAt]);

  // a tab shown again while a run is going reads the status at once, not after the wait it had reached
  const wasVisible = useRef(visible);
  useEffect(() => {
    const shownAgain = visible && !wasVisible.current;
    wasVisible.current = visible;
    // a read refused for a long wait is not repeated before the time Jira named: it would be refused the same way
    if (shownAgain && running && !stale && !(statusWait && Date.now() < statusWaitUntil.current)) {
      status.reload();
      setNow(new Date());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // The page reads coverage once when it opens. It reads it again only when that answer is not about the snapshot the
  // status names (crawl.status latestRunId): a crawl that finishes while the page is open, or one that was published
  // between the two first reads. Every snapshot.coverage call on Forge makes one Jira call (the admin check) and a few
  // KVS reads, so opening the page on a finished run must not read it twice; a run that fails stores no snapshot
  // (src/crawl/consumer.ts finish), so it changes nothing here. At most one re-read per stored run: an answer that still
  // disagrees, or a failed re-read, is left to Try again.
  const statusLatest = status.load.value ? status.load.value.latestRunId : undefined;
  const firstLatest = useRef<string | null | undefined>(undefined);
  const coverageReadAgainFor = useRef<string | null>(null);
  useEffect(() => {
    if (statusLatest === undefined) return;
    if (firstLatest.current === undefined) firstLatest.current = statusLatest;
    if (statusLatest === null || coverage.load.state === 'loading') return;
    if (coverageReadAgainFor.current === statusLatest) return;
    const outdated =
      coverage.load.state === 'ok'
        ? coverage.load.value.runId !== statusLatest
        : // NO_SNAPSHOT while the status names a snapshot, or any refusal from before a crawl finished on this page
          coverage.load.error.code === 'NO_SNAPSHOT' || statusLatest !== firstLatest.current;
    if (!outdated) return;
    coverageReadAgainFor.current = statusLatest;
    coverage.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [statusLatest, coverage.load]);

  /** the run the stored snapshot is from; null when no crawl has stored one */
  const latestRunId = status.load.value?.latestRunId ?? null;
  const trace = useMemo(() => traceLines(current, latestRunId), [current, latestRunId]);
  // the last answer stays while coverage reloads (after a run finishes), so the list does not flash to the never-read lines
  const notCovered = useMemo(() => notCoveredLines(coverage.load.value ?? null), [coverage.load]);

  /**
   * After a start: the reload of the status made once crawl.start answered (useAnswer valueTick), and the running run the
   * start was pressed to replace, if any (Start a new crawl, Restart crawl)
   */
  const [afterStart, setAfterStart] = useState<{ tick: number; replacing: string | null } | null>(null);

  /** `fresh`: a new run even when the stale run could be continued (Start a new crawl, Restart crawl) */
  async function onStart(fresh: boolean) {
    const replacing = fresh && current?.state === 'running' ? current.runId : null;
    await start.run(fresh ? { fresh: true } : {});
    // read the status whatever the answer: a refusal (CRAWL_RUNNING) means another tab or admin started a run, which the
    // page then shows and polls like its own
    const tick = status.reload();
    setAfterStart({ tick, replacing });
  }

  /** the run this page started, as the status now reports it: null until the status names it */
  const startedRunId = start.value && !start.error ? start.value.runId : null;
  const startedRun = startedRunId !== null && current?.runId === startedRunId ? current : null;
  /**
   * A status read after the start answered names another run as the current one: the run this page started is not the
   * current run (its queued event finds another run current and does nothing, src/crawl/consumer.ts runCrawlEvent), so
   * the page no longer says it was queued. Only a read made after the start counts: one made before it names the old run.
   */
  const startOvertaken = startedRunId !== null && afterStart !== null && status.valueTick >= afterStart.tick && current !== null && current.runId !== startedRunId;
  /** ...and that run is the one the start was to replace, still running: it wrote its status back at the same moment */
  const replacedKept = startOvertaken && afterStart?.replacing === current?.runId && running ? current : null;

  const latestAsOf = status.load.value?.latestAsOf ?? null;
  const model = fieldModelOfCoverage(coverage.load.state === 'ok' ? coverage.load.value : null);
  /** a field-schemes site whose field schemes were not read: said as the Fields and Field pages say it */
  const schemesUnread = schemesUnreadOfCoverage(coverage.load.state === 'ok' ? coverage.load.value : null);
  /**
   * a snapshot read over more than an hour (a crawl that waited for Jira's hourly limit, or for this site's share of it):
   * its "as of" is when the crawl finished, so the Latest snapshot card says when reading began. Only while the coverage
   * answer is of the snapshot the status names as the latest
   */
  const readSpan = coverage.load.state === 'ok' && coverage.load.value.asOf === latestAsOf ? readSpanOf(coverage.load.value) : null;

  return (
    <div>
      <h1 className="page-title">Overview</h1>
      <p className="page-lede">
        Config Truth reads your Jira site through the REST API, stores one snapshot, and answers what a change to a custom field would break: the exact object, the exact reason, a link, and an honest list of what it could not read.
      </p>

      <div className="card-row">
        <div className="card">
          <h2 className="section-title">Latest snapshot</h2>
          {status.load.state === 'loading' && !status.load.value ? <Loading what="crawl status" /> : null}
          {status.load.state === 'error' && !statusWait ? <ErrorNotice error={status.load.error} title="Could not read the crawl status" onRetry={status.reload} /> : null}
          {statusWait && status.load.state === 'error' ? (
            <Notice kind="info">
              {status.load.error.message} {STATUS_WAIT_NOTE}
            </Notice>
          ) : null}
          {status.load.value ? (
            <dl className="kv">
              <dt>As of</dt>
              <dd>{latestAsOf ? `${formatDateTime(latestAsOf)} (${relativeTime(latestAsOf, now)})` : 'No completed crawl yet'}</dd>
              <dt>Run</dt>
              <dd className="mono">{status.load.value.latestRunId ?? '-'}</dd>
              {readSpan !== null ? (
                <>
                  <dt>Read over</dt>
                  <dd>
                    more than {plural(readSpan.hours, 'hour')}, from {formatDateTime(readSpan.from)}: what the first stages read is older than the as of
                  </dd>
                </>
              ) : null}
              <dt>Current state</dt>
              <dd>{current ? <StatusBadge status={current.state === 'running' ? 'running' : current.state === 'done' ? 'done' : 'failed'} /> : <span className="muted">no run yet</span>}</dd>
              {coverage.load.state === 'ok' ? (
                <>
                  <dt>Field model</dt>
                  <dd>
                    {model === 'fieldSchemes'
                      ? 'Field schemes (where a field is available and required is set per field scheme)'
                      : model === 'fieldConfigurations'
                        ? 'Field configurations and contexts'
                        : schemesUnread
                          ? 'Field schemes (not read: the Field schemes stage did not finish)'
                          : <span className="muted">not known: the Field schemes stage did not finish</span>}
                  </dd>
                </>
              ) : null}
            </dl>
          ) : null}
        </div>
        <div className="card">
          <h2 className="section-title">Crawl</h2>
          <p className="muted small">
            Ten stages, read in order through <code>asApp()</code> REST calls. A stage that Jira refuses (no Jira Software, no JSM) is skipped and listed under Not covered, never guessed.
          </p>
          <p className="muted small">{JIRA_QUOTA_NOTE}</p>
          <div className="toolbar">
            <button
              type="button"
              className="btn btn--primary"
              onClick={() => onStart(stale && !resumable)}
              disabled={(running && !stale) || start.pending || status.load.state === 'loading' || statusUnknown}
              title={statusUnread ? STATUS_UNREAD_START : undefined}
            >
              {running && !stale ? 'Crawl running…' : start.pending ? 'Starting…' : resumable ? 'Continue crawl' : stale ? 'Restart crawl' : 'Start crawl'}
            </button>
            {resumable || replaceable || replaceHeld !== null ? (
              <button
                type="button"
                className="btn"
                onClick={() => onStart(true)}
                disabled={replaceHeld !== null || start.pending || status.load.state === 'loading'}
                title={replaceHeld === 'due' ? REPLACE_HELD_DUE_NOTE : replaceHeld === 'late' ? replaceHeldLateNote(status.load.value?.nextCheckAt, status.load.value?.staleAt) : undefined}
              >
                Start a new crawl
              </button>
            ) : null}
            {resumeUnread ? (
              <button
                type="button"
                className="btn"
                onClick={() => {
                  status.reload();
                  setNow(new Date());
                }}
                disabled={start.pending || status.load.state === 'loading'}
              >
                Try again
              </button>
            ) : null}
          </div>
          {resumable ? <Notice kind="warning">{staleWaitingNoteOf(cause)}</Notice> : null}
          {stale && !resumable && cause !== null ? <Notice kind="warning">{resumeUnread ? staleWaitingUnreadNote(cause) : staleWaitingEndedNote(cause, silentLong)}</Notice> : null}
          {stale && !resumable && !waiting ? <Notice kind="warning">The last run has been silent for 20 minutes: its consumer stopped without reporting. Restart to run it again.</Notice> : null}
          {cause !== null && !stale ? <Notice kind="info">{waitingNoteOf(cause, shareWaitBeforeStage(current))}</Notice> : null}
          {replaceable ? <Notice kind="info">{replaceShareWaitNote(current, now)}</Notice> : null}
          {replaceHeld === 'due' ? <Notice kind="info">{REPLACE_HELD_DUE_NOTE}</Notice> : null}
          {replaceHeld === 'late' ? <Notice kind="warning">{replaceHeldLateNote(status.load.value?.nextCheckAt, status.load.value?.staleAt)}</Notice> : null}
          {start.error ? <ErrorNotice error={start.error} title="The crawl did not start" /> : null}
          {startedRunId !== null && !stale && !startOvertaken && (!startedRun || startedRun.state === 'running') ? (
            <Notice kind="success">
              Crawl <code>{startedRunId}</code> queued. This page checks its progress while it runs.
            </Notice>
          ) : null}
          {replacedKept ? (
            <Notice kind="warning">
              Crawl <code>{startedRunId}</code> was queued, but the crawl it was to replace (<code>{replacedKept.runId}</code>) is the current run again, so <code>{startedRunId}</code> is not running.
            </Notice>
          ) : null}
          {startedRun?.state === 'done' ? (
            <Notice kind="success">
              Crawl <code>{startedRun.runId}</code> finished and stored its snapshot.
            </Notice>
          ) : null}
          {startedRun?.state === 'failed' ? (
            <Notice kind="warning">
              Crawl <code>{startedRun.runId}</code> failed; {failedRunOutcome(startedRun.runId, latestRunId)} The stages below show which one stopped and why.
            </Notice>
          ) : null}
        </div>
      </div>

      <h2 className="section-title">Stages</h2>
      {statusUnknown ? (
        statusUnread ? <p className="muted">{STATUS_UNREAD_STAGES}</p> : null
      ) : !current ? (
        <Empty>No crawl has run yet. Start one above; the stages appear here as they run.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Stage</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">Records</th>
                <th scope="col" className="num">Calls</th>
                <th scope="col">Duration</th>
                <th scope="col">Warnings</th>
              </tr>
            </thead>
            <tbody>
              {STAGES.map((s) => {
                const m = current.stages[s];
                const modelSkip = isModelSkip(m);
                return (
                  <tr key={s}>
                    <td>{STAGE_LABEL[s]}</td>
                    <td>{modelSkip ? <span className="badge badge--notused">Not used</span> : <StatusBadge status={m.status} />}</td>
                    <td className={`num${m.count === 0 ? ' num--zero' : ''}`}>{m.count}</td>
                    <td className={`num${m.calls === 0 ? ' num--zero' : ''}`}>{m.calls}</td>
                    <td>{m.status === 'pending' ? '-' : durationLabel(m.startedAt, m.finishedAt, now)}</td>
                    <td>
                      {modelSkip ? <span className="muted small" title={m.warnings.join('\n')}>{modelSkipNote(m, current.stages.fieldSchemes)}</span> : null}
                      {!modelSkip && m.error ? <span className="small">{m.error}</span> : null}
                      {modelSkip ? null : m.warnings.length > 0 ? (
                        <ul className="warnings small">
                          {m.warnings.map((w, i) => (
                            <li key={i}>{warningText(s, w)}</li>
                          ))}
                        </ul>
                      ) : m.error ? null : (
                        <span className="muted">none</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="section-title">Activity</h2>
      {statusUnknown ? (
        statusUnread ? <p className="muted">{STATUS_UNREAD_ACTIVITY}</p> : null
      ) : trace.length === 0 ? (
        <Empty>Nothing read yet. The trace of each stage appears here while a crawl runs and stays as the record of what was read.</Empty>
      ) : (
        <ol className="trace" aria-live="polite" aria-label="Crawl activity">
          {trace.map((l, i) => (
            <li key={i} className={`trace__line trace__line--${l.kind === 'warning' ? 'warning' : l.status}`}>
              <span className="trace__time">{formatTime(l.at)}</span>
              <span className="trace__dot" aria-hidden="true" />
              <span className="trace__text">{l.text}</span>
            </li>
          ))}
        </ol>
      )}

      <h2 className="section-title">Not covered</h2>
      <p className="muted small">What this snapshot did not read. Every impact report lists these lines, and adds any that apply only to the change it judges; nothing in it is inferred.</p>
      {coverage.load.state === 'loading' && !coverage.load.value ? <Loading what="coverage" /> : null}
      {coverage.load.state === 'error' && coverage.load.error.code !== 'NO_SNAPSHOT' ? <ErrorNotice error={coverage.load.error} title="Could not read the coverage" onRetry={coverage.reload} /> : null}
      {coverage.load.state === 'error' && coverage.load.error.code === 'NO_SNAPSHOT' ? <p className="muted">No snapshot yet, so nothing has been read. Until a crawl completes, everything below is not covered.</p> : null}
      {/* while coverage loads, or when it could not be read, there is no list: the never-read lines alone would read as the
          whole answer. With no snapshot (NO_SNAPSHOT) they are the whole answer. */}
      {coverage.load.value || (coverage.load.state === 'error' && coverage.load.error.code === 'NO_SNAPSHOT') ? <NotCoveredList lines={notCovered} /> : null}

      <details className="disclosure">
        <summary>How it reads your site</summary>
        <ol className="stage-list">
          {STAGES.map((s) => (
            <li key={s}>
              <b>{STAGE_LABEL[s]}</b>
              <span>{STAGE_EXPLAINER[s]}</span>
            </li>
          ))}
        </ol>
        <p className="muted small">Every call is app-level (asApp), read-only, and counted in the table above. The app writes nothing to Jira.</p>
      </details>
    </div>
  );
}
