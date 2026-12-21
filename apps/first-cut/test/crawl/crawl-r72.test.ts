// Regressions (crawl).
// 1. Privacy: saved-filter, quick-filter and sub-filter JQL was stored as Jira returned it, so a user clause
//    (`assignee = 712020:<uuid>`, Jira Cloud's saved form) put account ids into KVS and into impact evidence. The JQL
//    now goes through jql-redact.ts before it is stored: user values become "(user)", field references stay.
// 2. Privacy: a board located in a user's profile (configuration location type 'user') was stored with the user's
//    location key and id as its projectKey / projectId.
// 3. Privacy: snapshots stored by 3.3.0 keep each filter's ownerAccountId and ownerDisplayName (and unredacted JQL);
//    they were served as stored until a new crawl completed. Reads now scrub them (and, since 7.3, never write); the
//    consumer rewrites a published run scrubbed (scrubRun) and the next finished crawl deletes the old run.
// 4. README: the crawl table's screens row now lists GET /rest/api/3/issuetypescreenscheme/mapping.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { boardsStage } from '../../src/crawl/boards';
import { runCrawlEvent } from '../../src/crawl/consumer';
import type { CrawlEvent } from '../../src/crawl/consumer';
import { filtersStage, parseFilter } from '../../src/crawl/filters';
import { jqlUserFieldsOf, redactJqlUsers, USER_PLACEHOLDER } from '../../src/crawl/jql-redact';
import { findJqlFieldRefs, findJqlFilterInclusions, jqlProjectSet } from '../../src/crawl/jql-refs';
import { STAGE_RUNNERS } from '../../src/crawl/registry';
import type { BoardRec, CrawlStatus, FieldRec, FilterRec } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore, runIndexKey, scrubStoredRecords } from '../../src/store/snapshot-store';
import { BOARDS_RAW, BOARD_1_CONFIG_RAW, BOARD_1_PROJECTS_RAW, FILTERS_RAW } from '../fixtures/jira/filters-boards';
import { FIELDS, PROJECTS, SYSTEM_FIELDS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';

const UUID_ID = '712020:0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';
const HEX_ID = '5b10a2844c20165700ede21f';
const QM_ID = 'qm:1a2b3c4d-1a2b-4c3d-8e9f-1a2b3c4d5e6f:0f9e8d7c-6b5a-4c3d-9e8f-7a6b5c4d3e2f';
const ANY_ACCOUNT_ID = /\b(?:[0-9a-f]{24}|\d{6}:[0-9a-f-]{36}|qm:[0-9a-f-]{36})/i;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.]+/;

/** A custom user picker (single) and a multi-user picker, as the fields stage records them. */
const USER_FIELDS: FieldRec[] = [
  {
    id: 'customfield_10050', name: 'Incident owner', typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:userpicker', schemaType: 'user', schemaItems: null,
    searcherKey: null, isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: ['cf[10050]', 'Incident owner'],
  },
  {
    id: 'customfield_10051', name: 'Reviewers', typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:multiuserpicker', schemaType: 'array', schemaItems: 'user',
    searcherKey: null, isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: ['cf[10051]', 'Reviewers'],
  },
];
const ALL_FIELDS = [...FIELDS, ...USER_FIELDS];
const users = jqlUserFieldsOf(ALL_FIELDS);
const refsOf = (jql: string) => findJqlFieldRefs(jql, ALL_FIELDS, SYSTEM_FIELDS);

describe('redactJqlUsers: user values in saved JQL become "(user)", field references stay', () => {
  it('assignee = 712020:<uuid> AND Severity = x: no account id is kept and the Severity reference is', () => {
    const jql = `assignee = ${UUID_ID} AND Severity = x`;
    const out = redactJqlUsers(jql, users);
    expect(out).toBe(`assignee = ${USER_PLACEHOLDER} AND Severity = x`);
    expect(out).not.toMatch(ANY_ACCOUNT_ID);
    expect(refsOf(out)).toEqual(refsOf(jql));
    expect(refsOf(out).map((r) => r.fieldId)).toEqual(['customfield_10001']);
  });

  it('replaces every user clause value: lists, quoted ids, emails, display names, history BY, user functions', () => {
    const cases: [string, string][] = [
      [`reporter in (${UUID_ID}, "${HEX_ID}") AND Severity = "S1 Critical"`, 'reporter in ("(user)", "(user)") AND Severity = "S1 Critical"'],
      [`assignee = "${UUID_ID}" ORDER BY created DESC`, 'assignee = "(user)" ORDER BY created DESC'],
      ['assignee = "mia.okafor@example.com"', 'assignee = "(user)"'],
      ['Assignee = "Mia Okafor" OR creator != \'Tomas Lindqvist\'', 'Assignee = "(user)" OR creator != "(user)"'],
      [`status changed BY ${HEX_ID} AFTER "2026-01-01"`, 'status changed BY "(user)" AFTER "2026-01-01"'],
      [`assignee changed FROM "Mia Okafor" TO ${UUID_ID} DURING ("2026-01-01", "2026-02-01")`, 'assignee changed FROM "(user)" TO "(user)" DURING ("2026-01-01", "2026-02-01")'],
      [`assignee was in ("Mia Okafor") BY ${HEX_ID} BEFORE 2026-03-01`, 'assignee was in ("(user)") BY "(user)" BEFORE 2026-03-01'],
      [`approval = approver(${UUID_ID}, "${HEX_ID}")`, 'approval = approver("(user)", "(user)")'],
      [`issuekey in updatedBy("${UUID_ID}", "-7d")`, 'issuekey in updatedBy("(user)", "-7d")'],
      [`watcher = ${QM_ID}`, 'watcher = "(user)"'],
      ['"Request participants" = "Quillbrook Admin"', '"Request participants" = "(user)"'],
      // custom user pickers, by name, by cf[N] and by customfield_N
      ['"Incident owner" = "Mia Okafor" AND cf[10051] in ("Tomas Lindqvist") AND customfield_10050 is not EMPTY', '"Incident owner" = "(user)" AND cf[10051] in ("(user)") AND customfield_10050 is not EMPTY'],
      // an id or email outside a user clause: only the matching part of a quoted text
      [`summary ~ "ask mia@example.com or ${HEX_ID}" AND labels = ${HEX_ID}`, 'summary ~ "ask (user) or (user)" AND labels = "(user)"'],
    ];
    for (const [jql, want] of cases) {
      const out = redactJqlUsers(jql, users);
      expect(out, jql).toBe(want);
      expect(out, jql).not.toMatch(ANY_ACCOUNT_ID);
      expect(out, jql).not.toMatch(EMAIL);
      expect(refsOf(out), jql).toEqual(refsOf(jql));
      // applying it again changes nothing
      expect(redactJqlUsers(out, users), jql).toBe(out);
    }
  });

  it('leaves alone what names no person: keywords, currentUser(), group names, project and saved-filter values, ORDER BY', () => {
    const kept = [
      'assignee = currentUser() AND assignee is not EMPTY ORDER BY assignee ASC, Severity DESC',
      'assignee in membersOf("jira-administrators") AND reporter is EMPTY',
      'project in (APPS, ITS) AND filter = 10052 AND filter in ("Open S1 incidents") AND Severity = "S1 Critical"',
      'cf[10114] is not EMPTY AND "Customer impact" in ("High", "Medium") ORDER BY Severity ASC',
      'summary ~ "severity" AND status changed AFTER -7d',
      '',
    ];
    for (const jql of kept) expect(redactJqlUsers(jql, users), jql).toBe(jql);
    const mixed = `project = APPS AND assignee = ${UUID_ID} AND filter = "Open S1 incidents"`;
    const out = redactJqlUsers(mixed, users);
    const resolve = (v: string) => (v === 'APPS' ? '10036' : null);
    expect(jqlProjectSet(out, resolve)).toEqual(jqlProjectSet(mixed, resolve));
    expect(findJqlFilterInclusions(out)).toEqual(findJqlFilterInclusions(mixed));
  });
});

describe('filters stage: stored JQL holds no account id', () => {
  const FILTER_PATH = '/rest/api/3/filter/search?expand=jql,sharePermissions,subscriptions,favouritedCount&overrideSharePermissions=true&orderBy=id';

  it('a filter whose JQL names users by account id is stored with "(user)" and the same field references', async () => {
    const raw = [
      { id: '10100', name: 'Team triage', jql: `assignee in (${UUID_ID}, ${HEX_ID}) AND Severity = Critical`, sharePermissions: [], subscriptions: [], favouritedCount: 0 },
      { id: '10101', name: 'Owned by Mia', jql: `"Incident owner" = "Mia Okafor" ORDER BY cf[10002] DESC`, sharePermissions: [], subscriptions: [], favouritedCount: 0 },
    ];
    const jira = fakeJira([{ path: FILTER_PATH, paged: { items: raw, style: 'offset', pageSize: 100 } }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', ALL_FIELDS);
    await seed(f, 'systemFields', SYSTEM_FIELDS);
    expect(await filtersStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    const stored = await f.ctx.read('filters');
    expect(stored.map((x) => x.jql)).toEqual(['assignee in ("(user)", "(user)") AND Severity = Critical', '"Incident owner" = "(user)" ORDER BY cf[10002] DESC']);
    const refs = await f.ctx.read('jqlFieldRefs');
    expect(refs.map((r) => `${r.sourceId} ${r.fieldId} ${r.asWritten} ${r.place}`)).toEqual([
      '10100 customfield_10001 Severity where',
      '10101 customfield_10050 "Incident owner" where',
      '10101 customfield_10002 cf[10002] orderBy',
    ]);
    for (const [key, value] of (f.kvs as ReturnType<typeof memoryKvs>).map) {
      expect(value, key).not.toMatch(ANY_ACCOUNT_ID);
      expect(value, key).not.toContain('Mia Okafor');
    }
  });

  it('parseFilter without the user fields still replaces account ids and system user clauses', () => {
    const f = parseFilter({ id: '1', name: 'x', jql: `reporter = "Mia Okafor" OR cf[10050] = ${UUID_ID}` });
    expect(f?.jql).toBe('reporter = "(user)" OR cf[10050] = "(user)"');
  });
});

describe('boards stage: quick filters, sub-filters and user-located boards', () => {
  const routes = (configOf: Record<string, unknown>, quick: unknown[]) => [
    { path: '/rest/agile/1.0/board?includePrivate=true', paged: { items: [BOARDS_RAW[0], { id: 8, name: 'Personal board', type: 'kanban', location: { userId: 10, userAccountId: UUID_ID, displayName: 'Quillbrook Admin', name: 'Quillbrook Admin' } }], style: 'offsetNoTotal' as const, pageSize: 50 } },
    { path: '/rest/agile/1.0/board/1/configuration', body: { ...BOARD_1_CONFIG_RAW, subQuery: { query: `assignee != ${HEX_ID}` } } },
    { path: '/rest/agile/1.0/board/1/quickfilter', paged: { items: quick, style: 'offsetNoTotal' as const, pageSize: 50 } },
    { path: '/rest/agile/1.0/board/1/project', paged: { items: BOARD_1_PROJECTS_RAW, style: 'offsetNoTotal' as const, pageSize: 50 } },
    { path: '/rest/agile/1.0/board/8/configuration', body: configOf },
    { path: '/rest/agile/1.0/board/8/quickfilter', paged: { items: [], style: 'offsetNoTotal' as const, pageSize: 50 } },
    { path: '/rest/agile/1.0/board/8/project', paged: { items: [], style: 'offsetNoTotal' as const, pageSize: 50 } },
  ];

  it('stores quick-filter and sub-filter JQL with "(user)" and a user-located board with no project', async () => {
    const quick = [
      { id: 21, name: 'Mine', jql: `assignee = ${UUID_ID} AND Severity = Critical` },
      { id: 22, name: 'Unassigned', jql: 'assignee is EMPTY' },
    ];
    const userConfig = { id: 8, name: 'Personal board', type: 'kanban', location: { type: 'user', key: UUID_ID, id: UUID_ID, name: 'Quillbrook Admin' } };
    const jira = fakeJira(routes(userConfig, quick));
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fields', ALL_FIELDS);
    await seed(f, 'systemFields', SYSTEM_FIELDS);
    await seed(f, 'filters', FILTERS_RAW.map((r) => parseFilter(r)!));
    await seed(f, 'jqlFieldRefs', []);
    await boardsStage.run(f.ctx);
    const boards = await f.ctx.read('boards');
    const b1 = boards.find((b) => b.id === '1')!;
    expect(b1.quickFilters).toEqual([
      { id: '21', name: 'Mine', jql: 'assignee = "(user)" AND Severity = Critical' },
      { id: '22', name: 'Unassigned', jql: 'assignee is EMPTY' },
    ]);
    expect(b1.subFilterJql).toBe('assignee != "(user)"');
    expect(b1.projectKey).toBe('DEV');
    const b8 = boards.find((b) => b.id === '8')!;
    expect(b8.projectKey).toBeNull();
    expect(b8.projectId).toBeNull();
    const refs = await f.ctx.read('jqlFieldRefs');
    expect(refs.map((r) => `${r.sourceKind} ${r.subId} ${r.fieldId}`)).toEqual(['board_quick_filter 21 customfield_10001']);
    for (const [key, value] of (f.kvs as ReturnType<typeof memoryKvs>).map) {
      expect(value, key).not.toMatch(ANY_ACCOUNT_ID);
      expect(value, key).not.toContain('Quillbrook Admin');
    }
  });

  it('a configuration location with no type (older answers) still gives the project', async () => {
    const jira = fakeJira(routes({ id: 8, name: 'Personal board', type: 'kanban', location: { key: 'OPS', id: '10002' } }, []));
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fields', FIELDS);
    await seed(f, 'systemFields', SYSTEM_FIELDS);
    await seed(f, 'filters', []);
    await seed(f, 'jqlFieldRefs', []);
    await boardsStage.run(f.ctx);
    const b8 = (await f.ctx.read('boards')).find((b) => b.id === '8')!;
    expect([b8.projectKey, b8.projectId]).toEqual(['OPS', '10002']);
  });
});

describe('store: personal data a 3.3.0 snapshot holds is never served and is removed from KVS', () => {
  const RUN = '20261220T000000Z-old';
  const oldFilter = { id: '10052', name: 'Open S1 incidents', jql: `project in (APPS, ITS) AND Severity = "S1 Critical" AND assignee = ${UUID_ID}`, sharing: 'project', sharedProjectIds: ['10036'], favouritedCount: 0, subscriptionCount: 1, ownerAccountId: UUID_ID, ownerDisplayName: 'Quillbrook Admin' };
  const oldBoard: BoardRec = {
    id: '8', name: 'Personal board', type: 'kanban', filterId: '10052', projectKey: UUID_ID, projectId: UUID_ID, projectIds: ['10036'], estimationFieldId: null, rankFieldId: null,
    quickFilters: [{ id: '21', name: 'Mine', jql: `assignee = ${HEX_ID}` }], subFilterJql: `reporter = ${HEX_ID}`,
  };

  async function oldStore() {
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    const status: CrawlStatus = { runId: RUN, startedAt: '2026-12-20T00:00:00.000Z', finishedAt: '2026-12-20T00:10:00.000Z', state: 'done', stages: emptySnapshot(RUN, '').stages, lastEventAt: null };
    await store.writeArray(RUN, 'filters', [oldFilter as unknown as FilterRec]);
    await store.writeArray(RUN, 'boards', [oldBoard]);
    await store.writeArray(RUN, 'projects', PROJECTS);
    await store.setRunStatus(status);
    await store.setCurrent(status);
    await store.setLatest(RUN, status.finishedAt!);
    return { kvs, store };
  }

  // Reads used to write the scrubbed arrays back, which made resolver reads KVS writers; overlapping reads
  // could leave the filters meta naming chunks another read had deleted. Reads now never write; the publishing consumer
  // (scrubRun) and the next finished crawl (deleteRunsExcept) remove the old records.
  it('readSnapshot serves filters without owners and JQL without ids, and writes nothing to KVS', async () => {
    const { kvs, store } = await oldStore();
    expect([...kvs.map.values()].some((v) => v.includes('ownerAccountId'))).toBe(true);
    const before = new Map(kvs.map);
    const snap = await store.readSnapshot();
    expect(snap?.filters).toEqual([{ id: '10052', name: 'Open S1 incidents', jql: 'project in (APPS, ITS) AND Severity = "S1 Critical" AND assignee = "(user)"', sharing: 'project', sharedProjectIds: ['10036'], favouritedCount: 0, subscriptionCount: 1 }]);
    expect(snap?.boards[0]).toEqual({ ...oldBoard, projectKey: null, projectId: null, quickFilters: [{ id: '21', name: 'Mine', jql: 'assignee = "(user)"' }], subFilterJql: 'reporter = "(user)"' });
    expect(snap?.projects).toEqual(PROJECTS);
    expect(JSON.stringify(snap)).not.toMatch(ANY_ACCOUNT_ID);
    expect(JSON.stringify(snap)).not.toMatch(/ownerAccountId|ownerDisplayName|Quillbrook Admin/);
    expect(kvs.map).toEqual(before);
    expect(await store.readSnapshot()).toEqual(snap);
  });

  it('overlapping reads of a 3.3.0 run make no KVS set or delete, and a later read still gets the snapshot whole', async () => {
    const { kvs, store } = await oldStore();
    const writes: string[] = [];
    const watched = { ...kvs, set: async (k: string, v: unknown) => { writes.push(`set ${k}`); await kvs.set(k, v); }, delete: async (k: string) => { writes.push(`delete ${k}`); await kvs.delete(k); } };
    const readers = [1, 2, 3].map(() => new SnapshotStore(watched));
    const snaps = await Promise.all(readers.map((r) => r.readSnapshot()));
    expect(writes).toEqual([]);
    for (const s of snaps) expect(s).toEqual(snaps[0]);
    expect(await store.readSnapshot()).toEqual(snaps[0]);
  });

  it('scrubRun (the consumer, at publish) then leaves KVS holding neither owners nor ids', async () => {
    const { kvs, store } = await oldStore();
    const snap = await store.readSnapshot();
    expect(await store.scrubRun(RUN)).toEqual(['filters', 'boards']);
    for (const [key, value] of kvs.map) {
      expect(value, key).not.toMatch(ANY_ACCOUNT_ID);
      expect(value, key).not.toMatch(/ownerAccountId|ownerDisplayName|Quillbrook Admin/);
    }
    expect(await store.readSnapshot()).toEqual(snap);
  });

  it('readArray scrubs too (a stage resumed after the upgrade reads clean records)', async () => {
    const { store } = await oldStore();
    const [f] = await store.readArray(RUN, 'filters');
    expect(Object.keys(f!).sort()).toEqual(['favouritedCount', 'id', 'jql', 'name', 'sharedProjectIds', 'sharing', 'subscriptionCount']);
    expect(scrubStoredRecords('projects', PROJECTS)).toEqual({ records: PROJECTS, changed: false });
    expect(scrubStoredRecords('filters', [parseFilter(FILTERS_RAW[0])!]).changed).toBe(false);
  });

  it('a run that was going when the app was upgraded is published without the owners its filters stage stored', async () => {
    const runId = '20261221T000000Z-upgrade';
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    const stages = emptySnapshot(runId, '').stages;
    // stages up to filters ran under 3.3.0 (projects, fields, contexts, screens, fieldSchemes, fieldConfigs, workflows, filters)
    const doneBefore = ['projects', 'fields', 'contexts', 'screens', 'fieldSchemes', 'fieldConfigs', 'workflows', 'filters'] as const;
    for (const s of doneBefore) stages[s] = { ...stages[s], status: 'done', startedAt: '2026-12-21T00:00:00.000Z', finishedAt: '2026-12-21T00:00:01.000Z' };
    await store.setCurrent({ runId, startedAt: '2026-12-21T00:00:00.000Z', finishedAt: null, state: 'running', stages, lastEventAt: null });
    await store.writeArray(runId, 'projects', PROJECTS);
    await store.writeArray(runId, 'fields', FIELDS);
    await store.writeArray(runId, 'systemFields', SYSTEM_FIELDS);
    await store.writeArray(runId, 'filters', [oldFilter as unknown as FilterRec]);
    // 3.3.0 kept no run index: the run has no ct:run: entry, and the upgraded app starts with a new store
    await kvs.delete(runIndexKey(runId));
    const upgraded = new SnapshotStore(kvs);
    const jira = fakeJira([
      { path: /\/rest\/agile\/1\.0\/board/, status: 404 },
      { path: /\/rest\/servicedeskapi\/servicedesk/, status: 404 },
    ]);
    const queue: CrawlEvent[] = [];
    let event: CrawlEvent = { runId, stage: 'boards' };
    for (let i = 0; i < 10; i++) {
      const before = queue.length;
      await runCrawlEvent(event, { store: upgraded, fetch: jira.fetch, runners: STAGE_RUNNERS, enqueue: async (e) => void queue.push(e), now: () => new Date('2026-12-21T00:01:00Z') });
      if (queue.length === before) break;
      event = queue[queue.length - 1]!;
    }
    expect((await upgraded.getLatest())?.runId).toBe(runId);
    // published, and no page has read the snapshot yet: KVS already holds no owner
    for (const [key, value] of kvs.map) {
      expect(value, key).not.toMatch(ANY_ACCOUNT_ID);
      expect(value, key).not.toMatch(/ownerAccountId|ownerDisplayName|Quillbrook Admin/);
    }
  });
});

describe('README crawl table', () => {
  it('the screens row lists the issue type screen scheme mapping call the stage makes', () => {
    const readme = readFileSync(join(__dirname, '..', '..', 'README.md'), 'utf8');
    const row = readme.split('\n').find((l) => l.startsWith('| screens |'));
    expect(row).toContain('`GET /rest/api/3/issuetypescreenscheme/mapping?issueTypeScreenSchemeId=...`');
    expect(row).toContain('400/403/404');
  });
});

