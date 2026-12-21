// Regressions (crawl).
// 1. Retries after the budget: an earlier version stopped every retry of a call that got no answer once the invocation's budget
//    (600 s) was spent, so one reset connection on the item a stage was finishing, or on the calls after a listing that
//    ended past the budget, failed the stage (and the run, for the core stage fields) instead of letting it checkpoint.
//    Now only the hard limit counts: a retry (of a rejection or of a 429/5xx) is not made when its wait would leave less
//    than RETRY_RESERVE_MS before the platform stops the invocation (Forge: 900 s from its start).
// 2. Privacy: the filters stage stored each saved filter's owner (account id and display name). It no longer asks Jira
//    for the owner and stores neither, and no stored record of a crawl holds an account id, a user name or an email.
import { describe, expect, it } from 'vitest';
import { FORGE_INVOCATION_LIMIT_MS, runCrawlEvent } from '../../src/crawl/consumer';
import type { CrawlEvent } from '../../src/crawl/consumer';
import { contextsStage } from '../../src/crawl/contexts';
import { fieldsStage } from '../../src/crawl/fields';
import { filtersStage, parseFilter } from '../../src/crawl/filters';
import { STAGE_RUNNERS } from '../../src/crawl/registry';
import type { StageRunner } from '../../src/crawl/stage';
import { parseAutomationExport } from '../../src/automation/parse-export';
import { RETRY_RESERVE_MS, jiraJson } from '../../src/jira/fetch';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { CrawlStatus, FieldRec } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';
import { EXPORT_FIELDS, EXPORT_RULES } from '../fixtures/automation-export';
import { FILTERS_RAW } from '../fixtures/jira/filters-boards';
import { FIELD_LIST_RAW, FIELD_SEARCH_RAW, FIELDS, PROJECTS_RAW, SYSTEM_FIELDS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';

const res = (status: number, body: unknown, retryAfter: string | null = null): JiraResponse => ({
  status,
  headers: { get: (n: string) => (n.toLowerCase() === 'retry-after' ? retryAfter : null) },
  text: async () => JSON.stringify(body),
});
const page = (values: unknown[]) => ({ startAt: 0, maxResults: 50, total: values.length, isLast: true, values });

function field(n: number): FieldRec {
  return {
    id: `customfield_${10000 + n}`, name: `Field ${n}`, typeKey: null, schemaType: null, schemaItems: null, searcherKey: null, isLocked: false,
    lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: [],
  };
}

async function setup(runId: string) {
  const kvs = memoryKvs();
  const store = new SnapshotStore(kvs);
  const status: CrawlStatus = { runId, startedAt: '2026-12-21T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
  await store.setCurrent(status);
  return { store, kvs };
}

/** Makes jiraJson's default sleep (a real setTimeout) advance the fake clock instead of waiting. */
async function withFakeTimers<T>(advance: (ms: number) => void, body: () => Promise<T>): Promise<T> {
  const realSetTimeout = globalThis.setTimeout;
  (globalThis as { setTimeout: unknown }).setTimeout = ((fn: () => void, ms: number) => {
    advance(ms);
    return realSetTimeout(fn, 0);
  }) as never;
  try {
    return await body();
  } finally {
    (globalThis as { setTimeout: unknown }).setTimeout = realSetTimeout;
  }
}

const onlyStage = (runner: StageRunner): StageRunner[] => STAGES.map((s) => (s === runner.stage ? runner : { stage: s, needs: [], run: async () => ({ done: true, count: 1 }) }));

/** Contexts over 20 fields, one second per call; field 5's project mapping is rejected once with a reset connection. */
function contextsSeam(clock: { t: number }) {
  let rejected = 0;
  const fetch: JiraFetch = async (path) => {
    clock.t += 1000;
    if (path.startsWith('/rest/api/3/field/customfield_10005/context/projectmapping') && rejected === 0) {
      rejected += 1;
      throw new TypeError('fetch failed: read ECONNRESET');
    }
    if (/\/context\/projectmapping/.test(path)) return res(200, page([]));
    if (/\/field\/customfield_\d+\/context/.test(path)) return res(200, page([{ id: '1', name: 'c', isGlobalContext: false, isAnyIssueType: true }]));
    return res(200, page([]));
  };
  return { fetch, rejected: () => rejected };
}

describe('a quick network error after the budget is spent is retried while the hard limit is far', () => {
  it('contexts: a reset connection on the field being read when the budget runs out is retried; the stage checkpoints', async () => {
    const runId = 'r71-ctx';
    const { store } = await setup(runId);
    await store.writeArray(runId, 'projects', []);
    await store.writeArray(runId, 'fields', Array.from({ length: 20 }, (_, i) => field(i)));
    const clock = { t: Date.parse('2026-12-21T00:01:00.000Z') };
    const seam = contextsSeam(clock);
    const events: CrawlEvent[] = [];
    const logs: string[] = [];
    // budget 11 s: it is spent during field 5's context list; its project mapping is the next call
    await withFakeTimers((ms) => void (clock.t += ms), () =>
      runCrawlEvent({ runId }, { store, fetch: seam.fetch, runners: onlyStage(contextsStage), enqueue: async (e) => void events.push(e), now: () => new Date(clock.t), budgetMs: 11_000, reserveMs: 0, log: (l) => logs.push(l) }),
    );
    const cur = await store.getCurrent();
    expect(seam.rejected()).toBe(1);
    expect(cur?.stages.contexts.status).toBe('running');
    expect(cur?.stages.contexts.error).toBeNull();
    expect(events).toEqual([{ runId, stage: 'contexts', cursor: expect.any(String) }]);
    expect(logs.some((l) => l.includes('retry 1/4 after a network error on /rest/api/3/field/customfield_10005/context/projectmapping'))).toBe(true);
    // field 5 was read whole: its context is stored
    expect((await store.readArray(runId, 'contexts')).some((c) => c.fieldId === 'customfield_10005')).toBe(true);
  });

  it('fields (core): a socket hang up on GET /field after a listing that ended past the budget is retried; the stage is done', async () => {
    const runId = 'r71-fields';
    const { store } = await setup(runId);
    const clock = { t: Date.parse('2026-12-21T00:01:00.000Z') };
    let rejected = 0;
    const fetch: JiraFetch = async (path) => {
      if (path.startsWith('/rest/api/3/field/search')) {
        clock.t += 12_000; // the listing is slow and ends past the budget
        return res(200, page([{ id: 'customfield_10001', name: 'A', schema: { type: 'string' } }]));
      }
      clock.t += 100;
      if (path === '/rest/api/3/field' && rejected === 0) {
        rejected += 1;
        throw new TypeError('fetch failed: socket hang up');
      }
      if (path === '/rest/api/3/field') return res(200, [{ id: 'customfield_10001', name: 'A', custom: true, clauseNames: ['A'] }]);
      return res(200, page([]));
    };
    await withFakeTimers((ms) => void (clock.t += ms), () =>
      runCrawlEvent({ runId }, { store, fetch, runners: onlyStage(fieldsStage), enqueue: async () => undefined, now: () => new Date(clock.t), budgetMs: 10_000, reserveMs: 0 }),
    );
    const cur = await store.getCurrent();
    expect(rejected).toBe(1);
    expect(cur?.stages.fields.status).toBe('done');
    expect(cur?.stages.fields.error).toBeNull();
  });

  it('near the hard limit (default 900 s) the same reset connection is not retried: only that stage fails, the invocation ends in time', async () => {
    const runId = 'r71-hard';
    const { store } = await setup(runId);
    await store.writeArray(runId, 'projects', []);
    await store.writeArray(runId, 'fields', Array.from({ length: 20 }, (_, i) => field(i)));
    const start = Date.parse('2026-12-21T00:01:00.000Z');
    const clock = { t: start };
    const seam = contextsSeam(clock);
    // each call takes 1 s, except that the call before field 5's project mapping takes long enough to leave less than
    // RETRY_RESERVE_MS + the 1 s backoff before Forge's limit when the reset comes
    const slowThenSeam: JiraFetch = async (path, init) => {
      if (path.startsWith('/rest/api/3/field/customfield_10005/context?')) clock.t = start + FORGE_INVOCATION_LIMIT_MS - RETRY_RESERVE_MS - 500 - 1000;
      return seam.fetch(path, init);
    };
    const logs: string[] = [];
    const events: CrawlEvent[] = [];
    await withFakeTimers((ms) => void (clock.t += ms), () =>
      runCrawlEvent({ runId }, { store, fetch: slowThenSeam, runners: onlyStage(contextsStage), enqueue: async (e) => void events.push(e), now: () => new Date(clock.t), reserveMs: 0, log: (l) => logs.push(l) }),
    );
    const cur = await store.getCurrent();
    expect(seam.rejected()).toBe(1);
    expect(cur?.stages.contexts.status).toBe('failed');
    expect(cur?.stages.contexts.error).toContain('ECONNRESET');
    expect(clock.t - start).toBeLessThan(FORGE_INVOCATION_LIMIT_MS);
    expect(logs.filter((l) => l.startsWith('no retry on /rest/api/3/field/customfield_10005/context/projectmapping') && l.endsWith('after a network error: too little time left before the invocation is stopped'))).toHaveLength(1);
    expect(logs.some((l) => l.startsWith('retry '))).toBe(false);
  });

  it('jiraJson: a retry is made only when its wait still leaves RETRY_RESERVE_MS; the same guard covers a 429 Retry-After wait', async () => {
    const resetOnce = () => {
      let n = 0;
      const fetch: JiraFetch = async () => {
        n += 1;
        if (n === 1) throw new TypeError('fetch failed: read ECONNRESET');
        return res(200, { ok: true });
      };
      return { fetch, calls: () => n };
    };
    const sleep = async () => undefined;
    // first backoff is 1 s
    const enough = resetOnce();
    await expect(jiraJson(enough.fetch, '/rest/api/3/field', {}, { sleep, msLeft: () => RETRY_RESERVE_MS + 1000 })).resolves.toEqual({ ok: true });
    expect(enough.calls()).toBe(2);
    const short = resetOnce();
    await expect(jiraJson(short.fetch, '/rest/api/3/field', {}, { sleep, msLeft: () => RETRY_RESERVE_MS + 999 })).rejects.toThrow('ECONNRESET');
    expect(short.calls()).toBe(1);

    const rateLimitedOnce = () => {
      let n = 0;
      const waits: number[] = [];
      const fetch: JiraFetch = async () => {
        n += 1;
        return n === 1 ? res(429, {}, '60') : res(200, { ok: true });
      };
      return { fetch, calls: () => n, waits, sleep: async (ms: number) => void waits.push(ms) };
    };
    const room = rateLimitedOnce();
    await expect(jiraJson(room.fetch, '/rest/api/3/field', {}, { sleep: room.sleep, msLeft: () => RETRY_RESERVE_MS + 60_000 })).resolves.toEqual({ ok: true });
    expect(room.waits).toEqual([60_000]);
    const noRoom = rateLimitedOnce();
    const logs: string[] = [];
    await expect(jiraJson(noRoom.fetch, '/rest/api/3/field', {}, { sleep: noRoom.sleep, msLeft: () => RETRY_RESERVE_MS + 59_999, log: (l) => logs.push(l) })).rejects.toMatchObject({ status: 429 });
    expect(noRoom.waits).toEqual([]);
    expect(noRoom.calls()).toBe(1);
    expect(logs).toEqual(['no retry on /rest/api/3/field after 429: too little time left before the invocation is stopped']);
    // without msLeft (outside the consumer) nothing changes
    const free = rateLimitedOnce();
    await expect(jiraJson(free.fetch, '/rest/api/3/field', {}, { sleep: free.sleep })).resolves.toEqual({ ok: true });
  });

  it('the consumer hands each stage the time left before its hard limit (hardLimitMs, default 900 s)', async () => {
    const runId = 'r71-msleft';
    const { store } = await setup(runId);
    const seen: (number | undefined)[] = [];
    const probe: StageRunner = { stage: 'projects', needs: [], run: async (ctx) => {
      seen.push(ctx.msLeft?.());
      return { done: true, count: 0 };
    } };
    const t = Date.parse('2026-12-21T00:01:00.000Z');
    await runCrawlEvent({ runId }, { store, fetch: async () => res(200, {}), runners: onlyStage(probe), enqueue: async () => undefined, now: () => new Date(t) });
    expect(seen).toEqual([FORGE_INVOCATION_LIMIT_MS]);
    const run2 = 'r71-msleft-2';
    const s2 = await setup(run2);
    await runCrawlEvent({ runId: run2 }, { store: s2.store, fetch: async () => res(200, {}), runners: onlyStage(probe), enqueue: async () => undefined, now: () => new Date(t), hardLimitMs: Number.POSITIVE_INFINITY });
    expect(seen[1]).toBe(Number.POSITIVE_INFINITY);
  });
});

/** Account ids as Atlassian Cloud writes them: 24 hex characters, or `<6 digits>:<uuid>`. */
const ACCOUNT_ID = /\b(?:[0-9a-f]{24}|\d{6}:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/;
const REAL_SHAPED_ID = '712020:0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

describe('no saved-filter owner (or any other account id, user name or email) is stored', () => {
  const FILTER_PATH = '/rest/api/3/filter/search?expand=jql,sharePermissions,subscriptions,favouritedCount&overrideSharePermissions=true&orderBy=id';

  it('the filters stage does not ask for the owner, and a filter record has no owner fields even when Jira sends one', async () => {
    const raw = {
      ...FILTERS_RAW[0]!,
      owner: { accountId: REAL_SHAPED_ID, displayName: 'Quillbrook Admin', emailAddress: 'owner@example.com' },
      sharePermissions: [{ id: 1, type: 'user', user: { accountId: '5b10a2844c20165700ede21f', displayName: 'Mia Okafor' } }, { id: 2, type: 'project', project: { id: '10000' } }],
      subscriptions: { size: 1, items: [{ id: 7, user: { accountId: '5b10a2844c20165700ede21f', displayName: 'Mia Okafor' } }] },
    };
    const rec = parseFilter(raw);
    expect(rec).toEqual({ id: '10010', name: 'Critical open bugs', jql: FILTERS_RAW[0]!.jql, sharing: 'user,project', sharedProjectIds: ['10000'], favouritedCount: 4, subscriptionCount: 1 });

    const jira = fakeJira([{ path: FILTER_PATH, paged: { items: [raw, ...FILTERS_RAW.slice(1)], style: 'offset', pageSize: 100 } }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    await seed(f, 'systemFields', SYSTEM_FIELDS);
    expect(await filtersStage.run(f.ctx)).toEqual({ done: true, count: 3 });
    expect(jira.calls.map(decodeURIComponent)).toEqual([`${FILTER_PATH}&startAt=0&maxResults=100`]);
    expect(jira.calls.every((c) => !decodeURIComponent(c).includes('owner'))).toBe(true);
    for (const stored of await f.ctx.read('filters')) {
      expect(Object.keys(stored).sort()).toEqual(['favouritedCount', 'id', 'jql', 'name', 'sharedProjectIds', 'sharing', 'subscriptionCount']);
    }
  });

  it('after a whole crawl and an automation import, no stored KVS value holds an account id, a user name or an email', async () => {
    const runId = '20261221T000000Z-priv';
    const { store, kvs } = await setup(runId);
    const withOwner = FILTERS_RAW.map((r, i) => ({ ...r, owner: { accountId: i === 0 ? REAL_SHAPED_ID : '5b10a2844c20165700ede21f', displayName: 'Quillbrook Admin', emailAddress: 'owner@example.com' } }));
    const jira = fakeJira([
      { path: /\/rest\/api\/3\/project\/search/, paged: { items: PROJECTS_RAW, style: 'offset', pageSize: 100 } },
      { path: /\/rest\/api\/3\/field\/search/, paged: { items: FIELD_SEARCH_RAW, style: 'offset', pageSize: 50 } },
      { path: /\/rest\/api\/3\/field$/, body: FIELD_LIST_RAW },
      // Jira would send the owner only when asked; this route sends it anyway, to show the crawl drops it
      { path: /\/rest\/api\/3\/filter\/search/, paged: { items: withOwner, style: 'offset', pageSize: 100 } },
    ]);
    let event: CrawlEvent = { runId };
    const queue: CrawlEvent[] = [];
    for (let i = 0; i < 20; i++) {
      const before = queue.length;
      await runCrawlEvent(event, { store, fetch: jira.fetch, runners: STAGE_RUNNERS, enqueue: async (e) => void queue.push(e), now: () => new Date('2026-12-21T00:00:00Z') });
      if (queue.length === before) break;
      event = queue[queue.length - 1]!;
    }
    expect((await store.getLatest())?.runId).toBe(runId);
    expect((await store.readSnapshot(runId))?.filters.length).toBe(FILTERS_RAW.length);
    // an export whose rules carry author and actor account ids
    const rules = EXPORT_RULES.map((r) => ({ ...r, authorAccountId: REAL_SHAPED_ID, actor: { type: 'ACCOUNT_ID', value: '5b10a2844c20165700ede21f' } }));
    const parsed = parseAutomationExport({ rules }, EXPORT_FIELDS);
    expect(parsed.refs.length).toBeGreaterThan(0);
    await store.setAutomation({ importedAt: '2026-12-21T00:00:00Z', ruleCount: parsed.ruleCount, ruleIds: parsed.ruleIds, refs: parsed.refs });

    const kvsMap = (kvs as ReturnType<typeof memoryKvs>).map;
    expect(kvsMap.size).toBeGreaterThan(0);
    for (const [key, value] of kvsMap) {
      expect(value, key).not.toMatch(ACCOUNT_ID);
      expect(value, key).not.toMatch(/"(?:owner|ownerAccountId|ownerDisplayName|accountId|displayName|emailAddress|authorAccountId|actor)"/);
      expect(value, key).not.toContain('Quillbrook Admin');
      expect(value, key).not.toContain('Mia Okafor');
      expect(value, key).not.toContain('Tomas Lindqvist');
      expect(value, key).not.toMatch(/[\w.+-]+@[\w-]+\.[\w.]+/);
    }
  });
});
