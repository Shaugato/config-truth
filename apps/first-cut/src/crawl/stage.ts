// How a crawl stage runs. Each stage reads earlier stages' arrays from the store, calls Jira through the seam,
// and writes its own arrays. A stage may stop early (time budget) and return a cursor; the consumer calls it again.
import type { JiraFetch, CallCounter } from '../jira/fetch';
import type { Snapshot, Stage, StageMeta } from '../model/types';
import type { SnapshotStore } from '../store/snapshot-store';

export interface StageContext {
  runId: string;
  fetch: JiraFetch;
  store: SnapshotStore;
  counter: CallCounter;
  /** records a plain statement about something the stage could not read; shown on the coverage page */
  warn(message: string): void;
  log(line: string): void;
  /**
   * true when the invocation's time budget is nearly spent, the stage has spent CHECKPOINT_POINTS points of Jira's
   * hourly app quota in this invocation, or the crawl has spent this installation's share of the hour's pool
   * (HOURLY_SHARE_POINTS; src/crawl/long-wait.ts); the stage should checkpoint and return a cursor
   */
  outOfTime(): boolean;
  /**
   * The points spent so far in this invocation stop counting toward the points checkpoint. A stage that lists its whole
   * input again on every invocation calls it once that list is read: otherwise a list that alone costs CHECKPOINT_POINTS
   * would make every invocation checkpoint after one item, and pay for the list again each time. Absent outside the
   * consumer.
   */
  startPointsCount?(): void;
  /** the invocation's clock in ms (the consumer's deps.now); absent outside the consumer, where Date.now is used */
  now?: () => number;
  /**
   * The ms left before the platform stops the invocation (the consumer's hard limit, not its budget); retries that would
   * run too close to it are not made (src/jira/fetch.ts RETRY_RESERVE_MS). Absent outside the consumer: no limit.
   */
  msLeft?: () => number;
  /** reads an array an earlier stage wrote for this run */
  read<K extends ArrayKey>(key: K): Promise<Snapshot[K]>;
  /** replaces an array for this run */
  write<K extends ArrayKey>(key: K, records: Snapshot[K]): Promise<void>;
  /** the cursor the stage returned last time, when resuming; null on the first call */
  cursor: string | null;
  /**
   * The run's stage metas as the consumer holds them (earlier stages final), so a stage can follow an earlier stage's
   * outcome (fieldConfigs follows fieldSchemes). Absent outside the consumer (unit tests): the stage then decides alone.
   */
  stages?: Readonly<Record<Stage, StageMeta>>;
  /**
   * Records a warning that holds only until the stage finishes: the consumer puts it first on the stage's warnings
   * (outside the warning cap), keeps it through a wait for Jira and when the stage fails, and removes it when the stage
   * finishes. The fieldSchemes stage uses it to say the site runs field schemes once it has listed one
   * (src/impact/schemes-site.ts FIELD_SCHEMES_SEEN_WARNING_START). Absent outside the consumer.
   */
  stopLine?(message: string): void;
}

export type ArrayKey = Exclude<keyof Snapshot, 'runId' | 'asOf' | 'stages' | 'automation'>;

export type StageResult = { done: true; count: number } | { done: false; cursor: string; count: number };

export interface StageRunner {
  stage: Stage;
  /** the stages whose arrays this one reads */
  needs: readonly Stage[];
  run(ctx: StageContext): Promise<StageResult>;
}
