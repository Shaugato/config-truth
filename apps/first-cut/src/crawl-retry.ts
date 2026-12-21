// A crawl event that Forge delivers again after the invocation running it ended in an error (src/index.ts crawlConsumer).
//
// Forge re-delivers an async event, with `retryContext` set, when the invocation that took it up hit the 900 s timeout,
// ran out of memory, or ended in another platform error (developer.atlassian.com/platform/forge/runtime-reference/
// async-events-api/, Retries; @forge/events InvocationErrorCode). The consumer catches every error it can and never
// asks for a retry itself, so a re-delivery means the platform ended the invocation. An invocation that took the event
// up has already taken up the expected-event record (ct:crawl:next) and saved its stage as `running`, so
// src/crawl/consumer.ts acceptEvent ignores the re-delivery as "not the event the crawl expects next", and without this
// check nothing would ever end the run: it stays `running` with no consumer until the 20-minute stale window lets a new
// crawl replace it.
//
// So, before the event reaches runCrawlEvent: a re-delivery (any retry reason) for the current running run, that the
// consumer would turn away, while no expected-event record of the run exists (nothing was handed over), ends the run:
// - a stage still running or pending is marked failed with a plain error naming the reason, and loses its waiting and
//   waited lines (src/crawl/long-wait.ts dropWaitLines), since the crawl does not go on. The run is not re-run: a
//   stage that was killed once at 900 s or for memory is likely to be killed again, and a failed run with the reason is
//   something the admin can act on.
// - when every stage had ended, the invocation stopped inside finish() (src/crawl/consumer.ts), which publishes before
//   it saves the run as done: if ct:snap:latest already names the run, the snapshot is stored and the run is marked
//   done; otherwise it is marked failed with publishFailedWarning, as markRunFailed does.
// Every other event (no retryContext; another run; a run no longer running; a run with its expected-event record, which
// covers an invocation that never took the event up; an event the consumer accepts, such as a first event whose
// invocation died before any stage started) goes to runCrawlEvent as before.
import type { CrawlEvent } from './crawl/consumer';
import { CORE_STAGES, publishFailedWarning } from './crawl/consumer';
import { dropWaitLines } from './crawl/long-wait';
import type { CrawlStatus } from './model/types';
import { STAGES } from './model/types';
import type { SnapshotStore } from './store/snapshot-store';

/** The part of @forge/events RetryContext this check reads. */
export interface CrawlRetryContext {
  retryCount: number;
  retryReason: string;
}

/** The error the stopped stage records. */
export function killedInvocationError(reason: string): string {
  if (reason === 'FUNCTION_OUT_OF_MEMORY' || reason === 'FUNCTION_TIME_OUT') {
    const why = reason === 'FUNCTION_OUT_OF_MEMORY' ? 'it ran out of memory' : 'it ran past the 900-second limit';
    return `Forge stopped the crawl at this stage (${why}) and delivered its event again; the stage did not finish. Start a new crawl.`;
  }
  return `Forge stopped the crawl at this stage (Forge's reason: ${reason}) and delivered its event again; the stage did not finish. Start a new crawl.`;
}

/** 'run': hand the event to runCrawlEvent; 'marked-failed' / 'marked-done': the run was ended here. */
export type RetryOutcome = 'run' | 'marked-failed' | 'marked-done';

/** Whether runCrawlEvent would run this event without an expected-event record (src/crawl/consumer.ts acceptEvent). */
function acceptedWithoutRecord(event: CrawlEvent, status: CrawlStatus): boolean {
  if (!event.stage) return STAGES.every((s) => status.stages[s].status === 'pending');
  const meta = status.stages[event.stage];
  return meta.status === 'pending' && !STAGES.some((s) => status.stages[s].status === 'running');
}

/**
 * Handles a retried crawl event as the header explains. 'marked-failed' or 'marked-done' when the run was ended here;
 * 'run' when the event should go to runCrawlEvent.
 */
export async function handleRetriedCrawlEvent(
  event: CrawlEvent,
  retry: CrawlRetryContext | undefined,
  store: SnapshotStore,
  now: Date,
  log: (line: string) => void,
): Promise<RetryOutcome> {
  if (!retry) return 'run';
  const at = event.stage ? ` at ${event.stage}` : '';
  const status = await store.getCurrent();
  if (!status || status.runId !== event.runId || status.state !== 'running') return 'run';
  const expected = await store.getExpectedEvent();
  if (expected && expected.runId === event.runId) {
    // a record of this run: the event itself was never taken up, or the stopped invocation had handed over already
    log(`crawl event${at} delivered again (retry ${retry.retryCount}, ${retry.retryReason}); the run's expected-event record is there, so it is handled as usual`);
    return 'run';
  }
  if (acceptedWithoutRecord(event, status)) {
    log(`crawl event${at} delivered again (retry ${retry.retryCount}, ${retry.retryReason}); no stage had started, so it runs`);
    return 'run';
  }
  const iso = now.toISOString();
  const metas = STAGES.map((s) => ({ stage: s, meta: status.stages[s] }));
  const stopped = metas.find((m) => m.meta.status === 'running') ?? metas.find((m) => m.meta.status === 'pending');
  if (stopped) {
    stopped.meta.status = 'failed';
    stopped.meta.startedAt ??= iso;
    stopped.meta.finishedAt = iso;
    stopped.meta.error = killedInvocationError(retry.retryReason);
    // the run ends here: a waiting line (the crawl goes on after ...) or a line about reading across a wait no longer holds
    dropWaitLines(stopped.meta);
  } else {
    // every stage had ended: the invocation stopped inside finish()
    const latest = await store.getLatest();
    if (latest?.runId === event.runId) {
      const stored = await store.getRunStatus(event.runId);
      status.state = 'done';
      status.finishedAt = stored?.finishedAt ?? (latest.asOf || iso);
      status.lastEventAt = iso;
      await store.setCurrent(status);
      log(`crawl event${at} delivered again (retry ${retry.retryCount}, ${retry.retryReason}); the run's snapshot was already stored, so it is marked done`);
      return 'marked-done';
    }
    if (CORE_STAGES.every((s) => status.stages[s].status === 'done')) {
      const lastStage = STAGES[STAGES.length - 1]!;
      status.stages[lastStage].warnings.push(publishFailedWarning(lastStage, `Forge stopped the invocation: ${retry.retryReason}`));
    }
  }
  status.state = 'failed';
  status.finishedAt = iso;
  status.lastEventAt = iso;
  await store.setCurrent(status);
  log(`crawl event${at} delivered again after Forge stopped its invocation (${retry.retryReason}); run marked failed${stopped ? ` at ${stopped.stage}` : ''}`);
  return 'marked-failed';
}
