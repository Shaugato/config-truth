// The Forge adapter for the crawl queue. Nothing else in src/ imports @forge/events.
import { Queue } from '@forge/events';
import type { CrawlEvent } from '../crawl/consumer';

export const CRAWL_QUEUE = 'crawl-queue';

export async function enqueueCrawlEvent(event: CrawlEvent): Promise<void> {
  const queue = new Queue({ key: CRAWL_QUEUE });
  await queue.push({ body: { ...event } as Record<string, unknown> });
}
