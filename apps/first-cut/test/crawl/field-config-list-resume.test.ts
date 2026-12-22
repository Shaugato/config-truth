// fieldConfigs stores the whole configuration list at its first invocation (`fieldConfigs`), and a resume goes on from
// that list without listing the configurations again. Listing on every resume would cost 1 point per page plus 1 per
// configuration of Jira's hourly app quota each time, and those points would count toward the 10,000-point checkpoint
// (src/crawl/long-wait.ts), so each invocation would read fewer configurations. Boards resume the same way.
import { describe, expect, it } from 'vitest';
import type { ConsumerDeps, CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { fieldConfigsStage } from '../../src/crawl/field-configs';
import { CHECKPOINT_POINTS } from '../../src/crawl/long-wait';
import { projectsStage } from '../../src/crawl/projects';
import { callPoints } from '../../src/jira/fetch';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { CrawlStatus } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';

function answer(status: number, body: unknown): JiraResponse {
  return { status, headers: { get: () => null }, text: async () => JSON.stringify(body) };
}

/** A site with `configs` field configurations of `fields` items each; `deleted` answer 404 once `deleteAfter` item reads were made. */
function site(configs: number, fields: number, deleted: ReadonlySet<number> = new Set(), deleteAfter = Number.POSITIVE_INFINITY) {
  const points = { list: 0, all: 0, listCalls: 0, itemReads: 0 };
  const fetch: JiraFetch = async (path) => {
    const q = new URLSearchParams(path.split('?')[1] ?? '');
    const startAt = Number(q.get('startAt') ?? 0);
    const max = Number(q.get('maxResults') ?? 50);
    let body: unknown;
    let m: RegExpExecArray | null;
    if (path.startsWith('/rest/api/3/project/search')) body = { startAt: 0, maxResults: 100, total: 1, isLast: true, values: [{ id: '10036', key: 'APPS', name: 'Harbour Apps', projectTypeKey: 'software' }] };
    else if (path.startsWith('/rest/api/3/fieldconfiguration?')) {
      const values = Array.from({ length: Math.max(0, Math.min(max, configs - startAt)) }, (_, i) => ({ id: 10000 + startAt + i, name: `Config ${startAt + i}`, isDefault: startAt + i === 0 }));
      body = { startAt, maxResults: max, total: configs, isLast: startAt + values.length >= configs, values };
      points.list += callPoints(body);
      points.listCalls += 1;
    } else if ((m = /^\/rest\/api\/3\/fieldconfiguration\/(\d+)\/fields/.exec(path))) {
      if (startAt === 0) points.itemReads += 1;
      if (deleted.has(Number(m[1])) && points.itemReads > deleteAfter) return answer(404, { errorMessages: ['The field configuration was not found.'] });
      const values = Array.from({ length: Math.max(0, Math.min(max, fields - startAt)) }, (_, i) => ({ id: `customfield_${20000 + startAt + i}`, isHidden: false, isRequired: (startAt + i) % 97 === 0 }));
      body = { startAt, maxResults: max, total: fields, isLast: startAt + values.length >= fields, values };
    } else if (path.startsWith('/rest/api/3/fieldconfigurationscheme')) body = { startAt: 0, maxResults: 50, total: 0, isLast: true, values: [] };
    else return answer(404, {});
    points.all += callPoints(body);
    return answer(200, body);
  };
  return { fetch, points };
}

async function crawl(s: ReturnType<typeof site>) {
  const store = new SnapshotStore(memoryKvs());
  const st: CrawlStatus = { runId: 'r1', startedAt: '2026-12-22T09:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot('r1', '').stages, lastEventAt: null };
  await store.setCurrent(st);
  const queue: CrawlEvent[] = [{ runId: 'r1' }];
  let invocations = 0;
  // the points checkpoint alone: no hourly share (test/crawl/hourly-share.test.ts) and a clock that does not move. The
  // fields stage has no runner here, so the run ends failed: its arrays are kept to be read below
  const deps: ConsumerDeps = {
    store, fetch: s.fetch, runners: [projectsStage, fieldConfigsStage], now: () => new Date('2026-12-22T09:00:00.000Z'), enqueue: async (e) => void queue.push(e),
    hourlySharePoints: Number.POSITIVE_INFINITY, keepFailedRun: true,
  };
  while (queue.length > 0) {
    invocations += 1;
    expect(invocations).toBeLessThan(500);
    await runCrawlEvent(queue.shift()!, deps);
  }
  return { status: await store.getCurrent(), invocations, items: await store.readArray('r1', 'fieldConfigItems'), configs: await store.readArray('r1', 'fieldConfigs') };
}

describe('fieldConfigs: a resume goes on from the stored configuration list', () => {
  it.each([
    [300, 1500],
    [1000, 500],
  ])('%i configurations of %i fields: the configurations are listed once, and each invocation reads about 10,000 points of items', async (configs, fields) => {
    const s = site(configs, fields);
    const r = await crawl(s);
    expect(r.status?.stages.fieldConfigs.status).toBe('done');
    expect(new Set(r.items.map((i) => i.configId)).size).toBe(configs);
    // pages of 50, each after the first overlapping the one before by one configuration (pageOffsetOverlapping): one
    // listing costs a point per page and per configuration handed back, the overlapping ones too
    const listCalls = Math.ceil((configs - 1) / 49);
    const oneListing = configs + (listCalls - 1) + listCalls;
    expect(s.points.list).toBe(oneListing);
    expect(s.points.listCalls).toBe(listCalls);
    // the items alone set the number of invocations: one per CHECKPOINT_POINTS of them, plus the projects' and the last
    const itemPoints = s.points.all - s.points.list;
    expect(r.invocations).toBeLessThanOrEqual(Math.ceil(itemPoints / CHECKPOINT_POINTS) + 2);
  }, 120_000);

  it('a configuration deleted after the list was read answers 404: a warning, and the configurations after it are still read', async () => {
    // 6 configurations of 6,000 fields (about 6,000 points each): one checkpoint after every second configuration;
    // configuration 10003 is deleted once the first two were read
    const s = site(6, 6000, new Set([10003]), 2);
    const r = await crawl(s);
    expect(r.status?.stages.fieldConfigs.status).toBe('done');
    expect(s.points.listCalls).toBe(1);
    expect(r.configs.map((c) => c.id)).toEqual(['10000', '10001', '10002', '10003', '10004', '10005']);
    expect(new Set(r.items.map((i) => i.configId))).toEqual(new Set(['10000', '10001', '10002', '10004', '10005']));
    expect(r.status?.stages.fieldConfigs.warnings).toEqual(['fieldConfigs: 404 on /rest/api/3/fieldconfiguration/10003/fields; the fields of configuration 10003 could not be read']);
  });
});
