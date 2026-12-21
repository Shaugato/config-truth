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
import type { JiraFetch } from '../jira/fetch';
import type { CrawlStatus, Snapshot, Stage, StageMeta } from '../model/types';
import { STAGES } from '../model/types';
import type { SnapshotStore } from '../store/snapshot-store';
import { SKIP_MARKER, SKIP_MODEL_MARKER, addWarning } from './shared';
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
  enqueue: (event: CrawlEvent) => Promise<void>;
  now: () => Date;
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
      status.stages[lastStage].warnings.push(publishFailedWarning(lastStage, line));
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
async function handOver(deps: ConsumerDeps, event: { runId: string; stage: Stage; cursor?: string }): Promise<void> {
  await deps.store.setExpectedEvent({ runId: event.runId, stage: event.stage, cursor: event.cursor ?? null });
  await deps.enqueue(event);
}

export async function runCrawlEvent(event: CrawlEvent, deps: ConsumerDeps): Promise<{ ran: Stage[]; handedOver: boolean }> {
  const log = deps.log ?? (() => undefined);
  const budgetMs = deps.budgetMs ?? DEFAULT_BUDGET_MS;
  const reserveMs = deps.reserveMs ?? STAGE_START_RESERVE_MS;
  const invocationStart = deps.now().getTime();
  const outOfTime = () => deps.now().getTime() - invocationStart > budgetMs;
  const noTimeForAnotherStage = () => deps.now().getTime() - invocationStart > budgetMs - reserveMs;
  const hardLimitMs = deps.hardLimitMs ?? FORGE_INVOCATION_LIMIT_MS;
  const msLeft = () => hardLimitMs - (deps.now().getTime() - invocationStart);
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

  let stage: Stage | null = await acceptEvent(event, status, deps, log);
  if (stage === null) return { ran, handedOver: false };
  // the run has written nothing yet: the one time a listing of ct:snap: reads only the runs already stored
  if (STAGES.every((s) => status.stages[s].status === 'pending')) await indexLegacyRuns(deps, log);
  let cursor: string | null = event.stage ? (event.cursor ?? null) : null;

  while (stage !== null) {
    const meta: StageMeta = status.stages[stage];
    const runner = deps.runners.find((r) => r.stage === stage);
    const failedNeed = runner?.needs.find((n) => status.stages[n].status === 'failed');
    if (!runner || failedNeed) {
      meta.status = 'skipped';
      meta.finishedAt = deps.now().toISOString();
      meta.warnings.push(!runner ? `${stage}: not read (no stage runner)` : `${stage}: not read because the ${failedNeed} stage failed`);
      await save(deps, status);
      stage = nextStage(status, stage);
      cursor = null;
      continue;
    }

    meta.status = 'running';
    meta.startedAt ??= deps.now().toISOString();
    status.lastEventAt = deps.now().toISOString();
    await save(deps, status);
    ran.push(stage);

    const counter = { calls: 0 };
    const ctx: StageContext = {
      runId: status.runId,
      fetch: deps.fetch,
      store: deps.store,
      counter,
      warn: (m) => addWarning(meta.warnings, m),
      log,
      outOfTime,
      now: () => deps.now().getTime(),
      msLeft,
      read: <K extends ArrayKey>(key: K): Promise<Snapshot[K]> => deps.store.readArray(status.runId, key),
      write: async <K extends ArrayKey>(key: K, records: Snapshot[K]) => {
        await deps.store.writeArray(status.runId, key, records);
      },
      cursor,
      stages: status.stages,
    };

    try {
      const result = await runner.run(ctx);
      meta.calls += counter.calls;
      meta.count = result.count;
      if (!result.done) {
        status.lastEventAt = deps.now().toISOString();
        await save(deps, status);
        log(`${stage}: checkpoint at ${result.cursor} after ${counter.calls} calls; handing over`);
        await handOver(deps, { runId: status.runId, stage, cursor: result.cursor });
        return { ran, handedOver: true };
      }
      meta.status = wasSkipped(stage, meta) ? 'skipped' : 'done';
      meta.finishedAt = deps.now().toISOString();
      log(`${stage}: ${meta.status}, ${result.count} records in ${counter.calls} calls`);
    } catch (e) {
      meta.calls += counter.calls;
      meta.status = 'failed';
      meta.finishedAt = deps.now().toISOString();
      meta.error = errorLine(e);
      log(`${stage}: failed: ${meta.error}`);
    }
    status.lastEventAt = deps.now().toISOString();
    await save(deps, status);

    stage = nextStage(status, stage);
    cursor = null;
    if (stage !== null && noTimeForAnotherStage()) {
      log(`budget spent; handing over at ${stage}`);
      await handOver(deps, { runId: status.runId, stage });
      return { ran, handedOver: true };
    }
  }

  if (allTerminal(status)) await finish(deps, status, log);
  return { ran, handedOver: false };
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
 * Indexes the runs earlier versions stored (SnapshotStore indexLegacyRuns), when a run starts. A KVS error is logged,
 * not thrown: the crawl goes on, and the next crawl start tries again.
 */
async function indexLegacyRuns(deps: ConsumerDeps, log: (l: string) => void): Promise<void> {
  try {
    const found = await deps.store.indexLegacyRuns();
    if (found.length > 0) log(`runs an earlier version of the app stored: ${found.join(', ')}; a finished crawl removes them, except the latest snapshot`);
  } catch (e) {
    log(`runs an earlier version of the app stored could not be looked for now (${errorLine(e)}); they are looked for when the next crawl starts`);
  }
}
