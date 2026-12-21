// A first-call refusal on a RESUMED invocation (the listing re-read after a checkpoint) must not wipe
// what earlier invocations stored, nor record the stage as "not licensed". It fails the stage, which keeps its reason.
// The consumer then removes the failed stage's records (dropFailedStageRecords; test/crawl/failed-stage-records.test.ts),
// so a published run never serves part of a stage every report says was not read.
import { describe, expect, it } from 'vitest';
import { runCrawlEvent, wasSkipped } from '../../src/crawl/consumer';
import { boardsStage } from '../../src/crawl/boards';
import { fieldConfigsStage } from '../../src/crawl/field-configs';
import { requestTypesStage } from '../../src/crawl/request-types';
import type { StageRunner } from '../../src/crawl/stage';
import type { CrawlStatus, Stage } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { FIELD_CONFIGS_RAW, DEFAULT_CONFIG_FIELDS_RAW, DEV_CONFIG_FIELDS_RAW } from '../fixtures/jira/field-configs';
import { PROJECTS } from '../fixtures/jira/site';
import { RUN_ID, fakeCtx, seed } from './fake-ctx';
import type { FakeCtx } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const board = (id: number) => ({ id, name: `Board ${id}`, type: 'kanban', location: { projectId: 10036, projectKey: 'APPS' } });
const BOARD_ROUTES: Route[] = [
  { path: '/rest/agile/1.0/board?includePrivate=true', paged: { items: [board(1), board(2)], style: 'offset', pageSize: 50 } },
  { path: /board\/\d+\/configuration/, body: { filter: { id: '10052' } } },
  { path: /board\/\d+\/quickfilter/, paged: { items: [], style: 'offset', pageSize: 50 } },
  { path: /board\/\d+\/project/, paged: { items: [{ id: '10036' }], style: 'offset', pageSize: 50 } },
];

const DESK_ROUTES: Route[] = [
  { path: '/rest/servicedeskapi/servicedesk', paged: { items: [{ id: '34', projectId: '10039', projectKey: 'ITS' }], style: 'servicedesk', pageSize: 50 } },
  { path: '/rest/servicedeskapi/servicedesk/34/requesttype', paged: { items: [{ id: '36', name: 'Submit a request' }, { id: '39', name: 'Report an incident' }], style: 'servicedesk', pageSize: 50 } },
  { path: /\/requesttype\/\d+\/field/, body: { requestTypeFields: [{ fieldId: 'customfield_10114', visible: true, required: false }] } },
];
const ITS = { id: '10039', key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', simplified: false };

const CONFIG_ROUTES: Route[] = [
  { path: '/rest/api/3/fieldconfiguration', paged: { items: FIELD_CONFIGS_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/fieldconfiguration/10000/fields', paged: { items: DEFAULT_CONFIG_FIELDS_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/fieldconfiguration/10100/fields', paged: { items: DEV_CONFIG_FIELDS_RAW, style: 'offset', pageSize: 50 } },
];

interface Case {
  name: string;
  runner: StageRunner;
  ok: Route[];
  listing: string;
  stored: 'boards' | 'requestTypes' | 'fieldConfigItems';
  seedFirst: (f: FakeCtx) => Promise<void>;
  /** when the first invocation runs out of time (default after the first item) */
  outOfTimeAfter?: number;
  /**
   * The cursor to resume from instead of the one the first invocation returned. Boards and fieldConfigs: a resume from
   * the list stored at the checkpoint (`<seq>:list<n>:<id>`, `<seq>:list:<id>`) lists nothing again, so only a cursor of
   * the older form `<seq>:<id>` re-reads the listing.
   */
  resumeCursor?: string;
}

const CASES: Case[] = [
  {
    name: 'boards',
    runner: boardsStage,
    ok: BOARD_ROUTES,
    listing: '/rest/agile/1.0/board?includePrivate=true',
    stored: 'boards',
    resumeCursor: '1:1',
    seedFirst: async (f) => {
      await seed(f, 'fields', []);
      await seed(f, 'systemFields', []);
      await seed(f, 'jqlFieldRefs', []);
    },
  },
  { name: 'requestTypes', runner: requestTypesStage, ok: DESK_ROUTES, listing: '/rest/servicedeskapi/servicedesk', stored: 'requestTypes', seedFirst: async (f) => seed(f, 'projects', [ITS]) },
  // a resume from the list stored at the first invocation (`<seq>:list:<id>`) lists nothing again, so only a cursor of
  // the older form `<seq>:<id>` re-reads the listing
  { name: 'fieldConfigs', runner: fieldConfigsStage, ok: CONFIG_ROUTES, listing: '/rest/api/3/fieldconfiguration', stored: 'fieldConfigItems', seedFirst: async (f) => seed(f, 'projects', PROJECTS), outOfTimeAfter: 2, resumeCursor: '1:10100' },
];

/** The first invocation checkpoints after one item; answers the context, its cursor and what it stored. */
async function checkpointed(c: Case): Promise<{ first: FakeCtx; cursor: string; stored: unknown[] }> {
  const first = fakeCtx(fakeJira(c.ok).fetch, { outOfTimeAfter: c.outOfTimeAfter ?? 1 });
  await c.seedFirst(first);
  const r = await c.runner.run(first.ctx);
  if (r.done) throw new Error(`${c.name} did not checkpoint`);
  const stored = (await first.ctx.read(c.stored)) as unknown[];
  expect(stored.length).toBeGreaterThan(0);
  return { first, cursor: c.resumeCursor ?? r.cursor, stored };
}

describe('a first-call refusal on a resumed invocation', () => {
  for (const c of CASES) {
    it.each([401, 403, 404])(`${c.name}: a %i on the re-read listing fails the stage and keeps what was stored`, async (status) => {
      const { first, cursor, stored } = await checkpointed(c);
      const refused = fakeJira([{ path: c.listing, status }]);
      const second = fakeCtx(refused.fetch, { store: first.store, kvs: first.kvs, cursor });
      await expect(c.runner.run(second.ctx)).rejects.toMatchObject({ status });
      expect(await second.ctx.read(c.stored)).toEqual(stored);
      expect(second.warnings.some((w) => w.includes('on first call'))).toBe(false);
    });

    it(`${c.name}: through the consumer the resumed stage is failed with its reason, not skipped as unlicensed, and leaves nothing`, async () => {
      const { first, cursor, stored } = await checkpointed(c);
      const run: CrawlStatus = { runId: RUN_ID, startedAt: '2026-12-20T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(RUN_ID, '').stages, lastEventAt: null };
      const at = STAGES.indexOf(c.runner.stage);
      for (const s of STAGES.slice(0, at)) run.stages[s].status = 'done';
      run.stages[c.runner.stage].status = 'running';
      run.stages[c.runner.stage].count = stored.length;
      await first.store.setCurrent(run);
      await first.store.setExpectedEvent({ runId: RUN_ID, stage: c.runner.stage, cursor });
      const refused = fakeJira([{ path: c.listing, status: 401 }]);
      await runCrawlEvent(
        { runId: RUN_ID, stage: c.runner.stage, cursor },
        { store: first.store, fetch: refused.fetch, runners: [c.runner], enqueue: async () => undefined, now: () => new Date() },
      );
      const meta = (await first.store.getCurrent())!.stages[c.runner.stage as Stage];
      expect(meta.status).toBe('failed');
      expect(meta.error).toMatch(/401/);
      expect(wasSkipped(c.runner.stage, meta)).toBe(false);
      expect(meta.count).toBe(0);
      expect(await first.store.readArray(RUN_ID, c.stored)).toEqual([]);
    });
  }

  it('a fresh run still skips the stage on a first-call refusal (the product is not licensed)', async () => {
    const f = fakeCtx(fakeJira([{ path: '/rest/agile/1.0/board?includePrivate=true', status: 401 }]).fetch);
    await CASES[0]!.seedFirst(f);
    expect(await boardsStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(f.warnings[0]).toMatch(/^boards: 401 on first call /);
  });
});
