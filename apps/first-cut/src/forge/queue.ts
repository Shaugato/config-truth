// The Forge adapter for the crawl queue. Nothing else in src/ imports @forge/events.
import { Queue } from '@forge/events';
import type { CrawlEvent } from '../crawl/consumer';
import { MAX_EVENT_DELAY_S } from '../crawl/long-wait';

export const CRAWL_QUEUE = 'crawl-queue';

/**
 * Pushes one crawl event, delayed by `delayInSeconds` when given. Forge delays an event by at most 900 s ("The events
 * processing can be delayed up to 15 minutes using the delayInSeconds setting":
 * developer.atlassian.com/platform/forge/runtime-reference/async-events-api/; @forge/events refuses more), so a longer
 * delay is cut to MAX_EVENT_DELAY_S and the consumer chains wait events (src/crawl/long-wait.ts).
 */
export async function enqueueCrawlEvent(event: CrawlEvent, options: { delayInSeconds?: number } = {}): Promise<void> {
  const queue = new Queue({ key: CRAWL_QUEUE });
  const delay = options.delayInSeconds;
  const delayInSeconds = delay === undefined || !(delay > 0) ? undefined : Math.min(MAX_EVENT_DELAY_S, Math.ceil(delay));
  await queue.push({ body: { ...event } as Record<string, unknown>, ...(delayInSeconds === undefined ? {} : { delayInSeconds }) });
}
