// The manifest's handlers:
//   index.handler        → function resolver        (jira:adminPage ct-first-cut-admin)
//   index.crawlConsumer  → function crawl-consumer  (consumer crawl-queue-consumer, queue crawl-queue, 900 s)
// Nothing tenant-specific lives at module level: `handler` holds only the seams (the KVS, Jira and queue adapters), and
// every snapshot, admin answer and caller is read within one invocation and dropped with it (Forge's Node.js runtime
// rules forbid keeping customer or tenant data in global state between invocations).
import { errorLine, markRunFailed, runCrawlEvent } from './crawl/consumer';
import { handleRetriedCrawlEvent } from './crawl-retry';
import type { CrawlRetryContext } from './crawl-retry';
import type { CrawlEvent } from './crawl/consumer';
import { STAGE_RUNNERS } from './crawl/registry';
import { forgeAppInfo, forgeJiraFetch } from './forge/jira';
import { forgeKvs } from './forge/kvs';
import { enqueueCrawlEvent } from './forge/queue';
import { automationSummaryOf, buildResolverDefinitions, siteBaseUrl } from './resolver';
import { SnapshotStore } from './store/snapshot-store';

function store(): SnapshotStore {
  return new SnapshotStore(forgeKvs());
}

export const handler = buildResolverDefinitions({
  store: store(),
  fetch: forgeJiraFetch(),
  enqueueCrawl: (runId: string) => enqueueCrawlEvent({ runId }),
  enqueueCrawlEvent,
  appInfo: forgeAppInfo,
  now: () => new Date(),
  baseUrl: () => siteBaseUrl(store(), forgeJiraFetch()),
  automationSummary: automationSummaryOf(forgeKvs()),
  importStaging: forgeKvs(),
});

/** The part of the @forge/events AsyncEvent the consumer reads: the body it was pushed with, and retryContext on a re-delivery. */
export async function crawlConsumer(event: { body?: unknown; retryContext?: CrawlRetryContext }): Promise<void> {
  const body = event.body as Partial<CrawlEvent> | undefined;
  if (!body || typeof body.runId !== 'string') {
    console.log(`crawl consumer: ignoring an event without a runId`);
    return;
  }
  const runId = body.runId;
  const crawlEvent: CrawlEvent = { runId, ...(body.stage ? { stage: body.stage } : {}), cursor: body.cursor ?? null };
  const log = (line: string) => console.log(`crawl ${runId}: ${line}`);
  try {
    // a re-delivery after Forge stopped the invocation (timeout, memory, platform error) would be turned away and leave the run running
    if ((await handleRetriedCrawlEvent(crawlEvent, event.retryContext, store(), new Date(), log)) !== 'run') return;
    await runCrawlEvent(
      crawlEvent,
      {
        store: store(),
        fetch: forgeJiraFetch(),
        runners: STAGE_RUNNERS,
        enqueue: enqueueCrawlEvent,
        now: () => new Date(),
        log,
      },
    );
  } catch (e) {
    // a throw out of runCrawlEvent (a KVS value over the limit, a refused queue push) must not leave the run `running`
    console.log(`crawl ${runId}: consumer failed: ${errorLine(e)}`);
    try {
      const marked = await markRunFailed(store(), runId, e, new Date());
      console.log(`crawl ${runId}: ${marked ? 'run marked failed' : 'run status left as it was (not the current running run)'}`);
    } catch (e2) {
      console.log(`crawl ${runId}: could not mark the run failed: ${errorLine(e2)}`);
    }
  }
}
