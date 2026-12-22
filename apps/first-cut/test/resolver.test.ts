// The resolver over memoryKvs + SnapshotStore + a fake Jira fetch. Every method answers Answer<T> and never throws.
import { describe, expect, it } from 'vitest';
import type { Answer, FieldSummary } from '../src/api';
import { METHOD_NAMES, RESUME_WAITING_RUN_MS } from '../src/api';
import type { JiraFetch, JiraInit } from '../src/jira/fetch';
import { FIELD_SCHEMES_REFUSAL } from '../src/impact/field-model';
import { STAGE_OUTPUTS, emptySnapshot } from '../src/model/types';
import type { AutomationRef, Snapshot } from '../src/model/types';
import { VALUE_COUNT_APPROXIMATE_NOTE, VALUE_COUNT_RETRY, jqlProjectKey, quoteJqlProjectKeys, configHidesFieldRefusal, configLacksFieldRefusal, contextsReadIn, emptyValuesJql, withWorkTypesByScheme, jqlCheckErrorsOf, makeRunId, narrowContextRefusal, siteBaseUrl, unsupportedJqlNote, valueCountNoteAsksRetry, valueCountStatusNote, workTypesByScheme } from '../src/resolver-deps';
import { notCovered } from '../src/impact/text';
import { fieldOptions, fieldSummaries, impactOf } from '../src/impact/engine';
import { FIELD_NAME_MAX, LOCKED_CONTEXT_REFUSAL, LOCKED_FIELD_REFUSAL, NAME_TOO_LONG_REFUSAL, schemeLacksFieldRefusal } from '../src/resolver';
import { ADMIN_CHECK_FAILED, FORBIDDEN, jiraAdminCheck, screenLacksFieldRefusal } from '../src/resolver';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  AnswerError, ERROR_MESSAGES, FIELD_CONFIGURATIONS_REFUSAL, NOTHING_NEWLY_REQUIRED, SAME_NAME_REFUSAL, STALE_RUN_MS, UNKNOWN_MODEL_REFUSAL, buildResolverDefinitions, buildResolverMethods,
  checkChangeAgainst, isLiveRun, mergeAutomationImport, parseChange, pendingStatus, renameRefusal, toAnswerError,
  SNAPSHOT_READ_ATTEMPTS, schemeLacksFieldForRemoveRefusal, schemeRemoveNotAllowedRefusal, schemeRequiredNotAllowedRefusal,
} from '../src/resolver';
import { createFixtureTransport } from '../ui/src/transport-fixture';
import { planImportBatches } from '../ui/src/import-batches';
import type { FieldOptionsAnswer, ResolverDeps } from '../src/resolver';
import { AUTOMATION_META_KEY, automationSummaryOf } from '../src/resolver';
import { coverageOf } from '../src/resolver-deps';
import type { KvsLike } from '../src/store/kvs';
import { FIXTURE_FIELD_DESCRIPTIONS, FIXTURE_VALUE_COUNTS, FX_FIELD, FX_SCHEME, fixtureJqlCheckErrors, fixtureSnapshot } from '../ui/src/fixture-snapshot';
import { FIELDS_LIST_ANSWER_BUDGET, fieldOptionsAnswerOf, fieldsListAnswerOf, pageFieldSummaries, jiraLongWaitOf, longWaitTime, IMPORT_PARTS_MISSING, IMPORT_STAGING_KEY, fieldsListPage, idleSchemeUseByField, idleSchemeUseMaps, packImpactReport, unseenSchemeUseOfUsedFields, utf8Length, readLiveFieldDescription, splitForStaging, unpackImpactReport } from '../src/resolver-deps';
import type { ImpactAnswer } from '../src/resolver-deps';
import { memoryKvs } from '../src/store/kvs';
import { CONFIG, F, FILTER, P, quillbrookSnapshot } from './fixtures/snapshot';
import { SnapshotStore } from '../src/store/snapshot-store';
import type { ArrayKey } from '../src/store/snapshot-store';
import { HOURLY_SHARE_POINTS, nextCrawlWait, nextShareWait, shareWaitingWarning, waitCursor, waitingWarning } from '../src/crawl/long-wait';
import { runCrawlEvent } from '../src/crawl/consumer';
import { outsideSchemeWarnings } from '../src/crawl/field-schemes';
import { SHARE_REPLACE_MARGIN_MS, SHARE_WAIT_ENDING_REFUSAL, shareWaitReplaceable, showsWaitingLine, waitingRunResumable } from '../src/resolver';
import { OTHER_RUN_STARTED_REFUSAL, REPLACED_RUN_KEPT_REFUSAL, SHARE_HOP_GUARD_MS, SHARE_WAIT_HOP_REFUSAL, nextShareHopDueMs } from '../src/resolver';
import { SHARE_HOP_LATE_MS, SHARE_HOP_READ_MARGIN_MS, shareReplaceState, shareWaitLateRefusal, shareWindowEndsAtHop } from '../src/resolver';
import { projectsStage } from '../src/crawl/projects';
import { fieldsStage } from '../src/crawl/fields';
import { crawlStartPayloadOf } from '../src/resolver-deps';
import { NOT_USED_WARNING } from '../src/crawl/field-configs';

const NOW = new Date('2026-12-20T03:15:00.000Z');

interface Call {
  path: string;
  init: JiraInit | undefined;
}

function fakeFetch(answer: (path: string, init?: JiraInit) => { status: number; body: unknown } = () => ({ status: 404, body: {} })) {
  const calls: Call[] = [];
  const fetch: JiraFetch = async (path, init) => {
    calls.push({ path, init });
    const a = answer(path, init);
    const text = typeof a.body === 'string' ? a.body : JSON.stringify(a.body);
    return { status: a.status, headers: { get: () => null }, text: async () => text };
  };
  return { fetch, calls };
}

/**
 * Jira for field.valueCount: the strict JQL check (POST /rest/api/3/jql/parse?validation=strict) answers each query
 * clean, or with `check` as its errors, or `check` itself when it is an answer; every other path answers `count`.
 */
function countingJira(count: { status: number; body: unknown }, check: readonly string[] | ((jql: string) => readonly string[]) | { status: number; body: unknown } = []) {
  return fakeFetch((path, init) => {
    if (path !== '/rest/api/3/jql/parse?validation=strict') return count;
    if (!Array.isArray(check) && typeof check !== 'function') return check as { status: number; body: unknown };
    const queries = (JSON.parse(init?.body ?? '{}') as { queries: string[] }).queries;
    return {
      status: 200,
      body: {
        queries: queries.map((query) => {
          const errors = typeof check === 'function' ? check(query) : (check as readonly string[]);
          return errors.length > 0 ? { query, errors } : { query, structure: [{ clauses: [] }] };
        }),
      },
    };
  });
}

function harness(o: { fetch?: JiraFetch; now?: Date; baseUrl?: string | null } = {}) {
  const kvs = memoryKvs();
  const store = new SnapshotStore(kvs);
  const enqueued: string[] = [];
  const deps: ResolverDeps = {
    store,
    fetch: o.fetch ?? fakeFetch().fetch,
    enqueueCrawl: async (runId) => {
      enqueued.push(runId);
    },
    appInfo: () => ({ appVersion: '1.2.3', environment: 'DEVELOPMENT' }),
    now: () => o.now ?? NOW,
    baseUrl: async () => (o.baseUrl === undefined ? 'https://example.atlassian.net' : o.baseUrl),
    random: () => 0.5,
    importStaging: kvs,
  };
  return { kvs, store, enqueued, deps, methods: buildResolverMethods(deps) };
}

function expectOk<T>(a: Answer<T>): T {
  if (!a.ok) throw new Error(`expected ok, got ${a.error.code}: ${a.error.message}`);
  return a.value;
}

function expectError<T>(a: Answer<T>, code: string): { code: string; message: string } {
  if (a.ok) throw new Error(`expected error ${code}, got ok`);
  expect(a.error.code).toBe(code);
  expect(typeof a.error.message).toBe('string');
  expect(a.error.message).not.toMatch(/\n\s+at /);
  return a.error;
}

/** Stores a whole snapshot as the crawl leaves it: every array, the stages in the current status, and the latest pointer. */
async function storeSnapshot(store: SnapshotStore, snap: Snapshot) {
  for (const key of Object.values(STAGE_OUTPUTS).flat() as ArrayKey[]) await store.writeArray(snap.runId, key, snap[key] as never);
  await store.setCurrent({ ...pendingStatus(snap.runId, snap.asOf), state: 'done', finishedAt: snap.asOf, stages: snap.stages });
  await store.setLatest(snap.runId, snap.asOf);
  if (snap.automation) await store.setAutomation(snap.automation);
}

/** The fixture's field-schemes snapshot turned into a field-configuration one: the fieldSchemes stage skipped on a 404. */
function fieldConfigurationsSnapshot(): Snapshot {
  const snap = fixtureSnapshot();
  snap.stages.fieldSchemes = {
    ...snap.stages.fieldSchemes,
    status: 'skipped',
    count: 0,
    warnings: ['fieldSchemes: 404 on first call /rest/api/3/config/fieldschemes; this site still uses field configurations (read by fieldConfigs)'],
  };
  snap.stages.fieldConfigs = { ...snap.stages.fieldConfigs, status: 'done', warnings: [] };
  snap.fieldSchemes = [];
  snap.fieldSchemeItems = [];
  snap.fieldConfigs = [{ id: '10000', name: 'Default Field Configuration', isDefault: true }];
  return snap;
}

/** The fixture snapshot with the fieldSchemes stage failed: the field model is unknown. */
function unknownModelSnapshot(): Snapshot {
  const snap = fixtureSnapshot();
  snap.stages.fieldSchemes = { ...snap.stages.fieldSchemes, status: 'failed', error: 'fieldSchemes: 500 on /rest/api/3/config/fieldschemes' };
  return snap;
}

async function writeSnapshot(store: SnapshotStore, runId = '20261219T100000Z-aaaa') {
  const snap = emptySnapshot(runId, '2026-12-19T10:05:00.000Z');
  snap.fields.push({
    id: 'customfield_10031',
    name: 'Severity',
    typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:select',
    schemaType: 'option',
    schemaItems: null,
    searcherKey: null,
    isLocked: false,
    lastUsedType: 'TRACKED',
    lastUsedAt: '2026-12-18T00:00:00.000Z',
    screensCount: 2,
    contextsCount: 1,
    description: null,
    clauseNames: ['Severity', 'cf[10031]'],
  });
  await store.writeArray(runId, 'fields', snap.fields);
  await store.setCurrent({ ...pendingStatus(runId, '2026-12-19T10:00:00.000Z'), state: 'done', finishedAt: snap.asOf });
  await store.setLatest(runId, snap.asOf);
  return snap;
}

describe('crawl.start / crawl.status', () => {
  it('writes a pending status for every stage, enqueues the run and answers the runId', async () => {
    const h = harness();
    const { runId } = expectOk(await h.methods['crawl.start']({}));
    expect(runId).toBe('20261220T031500Z-iiii');
    expect(h.enqueued).toEqual([runId]);
    const status = await h.store.getCurrent();
    expect(status?.runId).toBe(runId);
    expect(status?.state).toBe('running');
    expect(status?.startedAt).toBe(NOW.toISOString());
    expect(Object.keys(status?.stages ?? {})).toHaveLength(10);
    for (const s of Object.values(status?.stages ?? {})) expect(s.status).toBe('pending');
    const st = expectOk(await h.methods['crawl.status']({}));
    expect(st.current?.runId).toBe(runId);
    expect(st.live).toBe(true);
    expect(st.latestRunId).toBeNull();
    expect(st.latestAsOf).toBeNull();
  });

  it('refuses CRAWL_RUNNING while a live run is in progress (recent lastEventAt)', async () => {
    const h = harness();
    await h.store.setCurrent({ ...pendingStatus('r1', new Date(NOW.getTime() - 60 * 60_000).toISOString()), lastEventAt: new Date(NOW.getTime() - 5 * 60_000).toISOString() });
    const err = expectError(await h.methods['crawl.start']({}), 'CRAWL_RUNNING');
    expect(err.message).toMatch(/already running/);
    expect(h.enqueued).toEqual([]);
  });

  it('refuses CRAWL_RUNNING for a run just started with no event yet', async () => {
    const h = harness();
    await h.store.setCurrent(pendingStatus('r1', new Date(NOW.getTime() - 2 * 60_000).toISOString()));
    expectError(await h.methods['crawl.start']({}), 'CRAWL_RUNNING');
  });

  it('restarts a stale running run (lastEventAt older than 20 minutes)', async () => {
    const h = harness();
    await h.store.setCurrent({ ...pendingStatus('r1', new Date(NOW.getTime() - 3 * 60 * 60_000).toISOString()), lastEventAt: new Date(NOW.getTime() - STALE_RUN_MS - 1000).toISOString() });
    const { runId } = expectOk(await h.methods['crawl.start']({}));
    expect(runId).not.toBe('r1');
    expect(h.enqueued).toEqual([runId]);
    expect((await h.store.getCurrent())?.runId).toBe(runId);
  });

  it('starts when the last run is done or failed', async () => {
    const h = harness();
    await h.store.setCurrent({ ...pendingStatus('r1', NOW.toISOString()), state: 'failed', finishedAt: NOW.toISOString() });
    expectOk(await h.methods['crawl.start']({}));
  });

  it('isLiveRun edge cases', () => {
    expect(isLiveRun(null, NOW)).toBe(false);
    expect(isLiveRun({ ...pendingStatus('r', 'garbage') }, NOW)).toBe(false);
    expect(isLiveRun(pendingStatus('r', NOW.toISOString()), NOW)).toBe(true);
    expect(isLiveRun(pendingStatus('r', new Date(NOW.getTime() - STALE_RUN_MS).toISOString()), NOW)).toBe(false);
  });

  it('makeRunId compacts the ISO time and appends 4 characters', () => {
    expect(makeRunId(NOW, () => 0)).toBe('20261220T031500Z-0000');
    expect(makeRunId(NOW, () => 0.999999)).toBe('20261220T031500Z-zzzz');
    expect(makeRunId(NOW)).toMatch(/^20261220T031500Z-[0-9a-z]{4}$/);
  });
});

describe('snapshot methods', () => {
  it('answer NO_SNAPSHOT before any crawl completed', async () => {
    const h = harness();
    expectError(await h.methods['snapshot.coverage']({}), 'NO_SNAPSHOT');
    expectError(await h.methods['fields.list']({}), 'NO_SNAPSHOT');
    expectError(await h.methods['field.impact']({ fieldId: 'customfield_10031', change: { kind: 'delete' } }), 'NO_SNAPSHOT');
  });

  it('snapshot.coverage lists the ten stages in order with the automation import summary', async () => {
    const h = harness();
    const snap = await writeSnapshot(h.store);
    await h.store.setAutomation({ importedAt: '2026-12-19T12:00:00.000Z', ruleCount: 7, ruleIds: ['a'], refs: [] });
    const cov = expectOk(await h.methods['snapshot.coverage']({}));
    expect(cov.runId).toBe(snap.runId);
    expect(cov.asOf).toBe(snap.asOf);
    expect(cov.stages.map((s) => s.stage)).toEqual(['projects', 'fields', 'contexts', 'screens', 'fieldSchemes', 'fieldConfigs', 'workflows', 'filters', 'boards', 'requestTypes']);
    expect(cov.automation).toEqual({ importedAt: '2026-12-19T12:00:00.000Z', ruleCount: 7 });
  });

  it('fields.list and field.impact go through the engine and answer an Answer either way', async () => {
    const h = harness();
    await writeSnapshot(h.store);
    const list = await h.methods['fields.list']({});
    if (list.ok) {
      expect(list.value.asOf).toBe('2026-12-19T10:05:00.000Z');
      expect(list.value.fields.map((f) => f.field.id)).toEqual(['customfield_10031']);
    } else {
      // the engine stub still throws 'not built' while the impact builder fills it: the wrapper must still answer
      expect(list.error.code).toBe('INTERNAL');
      expect(list.error.message).toBe('not built');
    }
    const impact = await h.methods['field.impact']({ fieldId: 'customfield_10031', change: { kind: 'delete' } });
    if (impact.ok) {
      expect(impact.value.fieldId).toBe('customfield_10031');
      expect(impact.value.change).toEqual({ kind: 'delete' });
    } else {
      expect(impact.error.code).toBe('INTERNAL');
    }
    const missing = await h.methods['field.impact']({ fieldId: 'customfield_99999', change: { kind: 'delete' } });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(['FIELD_NOT_FOUND', 'INTERNAL']).toContain(missing.error.code);
  });

  it('field.options lists the projects, screens and field configurations the selectors can pick (field-configuration site)', async () => {
    const h = harness();
    const snap = quillbrookSnapshot();
    snap.stages.fieldSchemes = { ...snap.stages.fieldSchemes, status: 'skipped', warnings: ['fieldSchemes: 404 on first call /rest/api/3/config/fieldschemes; this site still uses field configurations (read by fieldConfigs)'] };
    await storeSnapshot(h.store, snap);
    const a = expectOk(await h.methods['field.options']({ fieldId: F.severity }));
    // PDASH is team-managed in this fixture: a global context does not reach it, so it is not offered
    expect(a.projects.map((p) => p.key)).toEqual(['APPS', 'ITS', 'PAPI']);
    expect(a.screens.length).toBeGreaterThan(0);
    expect(a.fieldConfigs.some((c) => c.isRequired)).toBe(true);
    expect(a.fieldConfigs[0]?.isRequired || a.fieldConfigs[0]?.isHidden).toBe(true);
    const bad = await h.methods['field.options']({ fieldId: 'customfield_1' });
    expect(bad.ok ? null : bad.error.code).toBe('FIELD_NOT_FOUND');
    const none = await h.methods['field.options']({});
    expect(none.ok ? null : none.error.code).toBe('BAD_PAYLOAD');
  });

  it('field.impact rejects a malformed change with BAD_REQUEST (and a bad envelope with BAD_PAYLOAD) before touching the store', async () => {
    const h = harness();
    const kind = expectError(await h.methods['field.impact']({ fieldId: 'customfield_1', change: { kind: 'explode' } } as never), 'BAD_REQUEST');
    expect(kind.message).toMatch(/^Unknown change kind "explode"\. Known kinds: delete, rename, .*removeFromFieldScheme, setRequiredInFieldScheme\.$/);
    expect(expectError(await h.methods['field.impact']({ fieldId: 'customfield_1', change: { kind: 'rename' } } as never), 'BAD_REQUEST').message).toBe('rename needs newName.');
    expect(expectError(await h.methods['field.impact']({ fieldId: 'customfield_1', change: { kind: 'removeFromFieldScheme' } } as never), 'BAD_REQUEST').message).toBe('removeFromFieldScheme needs schemeId.');
    expectError(await h.methods['field.impact']({ change: { kind: 'delete' } } as never), 'BAD_PAYLOAD');
    expectError(await h.methods['field.impact'](undefined), 'BAD_PAYLOAD');
    // nothing was read: the store is still empty, so a valid change would have answered NO_SNAPSHOT
    expectError(await h.methods['field.impact']({ fieldId: 'customfield_1', change: { kind: 'delete' } }), 'NO_SNAPSHOT');
  });

  it('parseChange accepts every kind, and returns a clean object', () => {
    expect(parseChange({ kind: 'delete' })).toEqual({ kind: 'delete' });
    expect(parseChange({ kind: 'rename', newName: 'Sev' })).toEqual({ kind: 'rename', newName: 'Sev' });
    expect(parseChange({ kind: 'removeFromScreen', screenId: '1' })).toEqual({ kind: 'removeFromScreen', screenId: '1' });
    expect(parseChange({ kind: 'hide', configId: '2' })).toEqual({ kind: 'hide', configId: '2' });
    expect(parseChange({ kind: 'narrowContext', keepProjectIds: ['10000'] })).toEqual({ kind: 'narrowContext', keepProjectIds: ['10000'] });
    expect(parseChange({ kind: 'narrowContext', keepProjectIds: [] })).toEqual({ kind: 'narrowContext', keepProjectIds: [] });
    expect(parseChange({ kind: 'removeFromFieldScheme', schemeId: '36' })).toEqual({ kind: 'removeFromFieldScheme', schemeId: '36' });
    expect(parseChange({ kind: 'removeFromFieldScheme', schemeId: '36', workTypeIds: ['10015', '10012', '10015'] })).toEqual({ kind: 'removeFromFieldScheme', schemeId: '36', workTypeIds: ['10015', '10012'] });
    expect(parseChange({ kind: 'setRequiredInFieldScheme', schemeId: '35', required: true })).toEqual({ kind: 'setRequiredInFieldScheme', schemeId: '35', required: true });
    expect(parseChange({ kind: 'setRequiredInFieldScheme', schemeId: '36', required: false, workTypeIds: ['10015'] })).toEqual({ kind: 'setRequiredInFieldScheme', schemeId: '36', required: false, workTypeIds: ['10015'] });
  });

  it('parseChange refuses malformed changes with BAD_REQUEST and a plain message', () => {
    const msg = (v: unknown): string => {
      try {
        parseChange(v);
      } catch (e) {
        expect(e).toBeInstanceOf(AnswerError);
        expect((e as AnswerError).code).toBe('BAD_REQUEST');
        return (e as AnswerError).message;
      }
      throw new Error(`accepted ${JSON.stringify(v)}`);
    };
    expect(msg(null)).toBe('The change must be an object with a kind.');
    expect(msg(['delete'])).toBe('The change must be an object with a kind.');
    expect(msg({})).toMatch(/^Unknown change kind null\./);
    expect(msg({ kind: 'narrowContext', keepProjectIds: [1] })).toBe('narrowContext: keepProjectIds must be a list of project ids (strings); an empty list keeps no project.');
    expect(msg({ kind: 'rename', newName: '  ' })).toBe('rename: newName must be a non-empty string.');
    expect(msg({ kind: 'delete', force: true })).toBe('delete does not take "force".');
    expect(msg({ kind: 'removeFromFieldScheme', schemeId: 36 })).toBe('removeFromFieldScheme: schemeId must be a non-empty string.');
    expect(msg({ kind: 'removeFromFieldScheme', schemeId: '' })).toBe('removeFromFieldScheme: schemeId must be a non-empty string.');
    expect(msg({ kind: 'removeFromFieldScheme', schemeId: '36', workTypeIds: [] })).toBe('removeFromFieldScheme: workTypeIds must be a list of one or more work type ids (strings). Leave it out to mean every work type.');
    expect(msg({ kind: 'removeFromFieldScheme', schemeId: '36', workTypeIds: [10015] })).toMatch(/^removeFromFieldScheme: workTypeIds must be a list/);
    expect(msg({ kind: 'removeFromFieldScheme', schemeId: '36', workTypeIds: '10015' })).toMatch(/^removeFromFieldScheme: workTypeIds must be a list/);
    expect(msg({ kind: 'removeFromFieldScheme', schemeId: '36', required: true })).toBe('removeFromFieldScheme does not take "required".');
    expect(msg({ kind: 'setRequiredInFieldScheme', schemeId: '36' })).toBe('setRequiredInFieldScheme needs required.');
    expect(msg({ kind: 'setRequiredInFieldScheme', schemeId: '36', required: 'yes' })).toBe('setRequiredInFieldScheme: required must be true or false.');
    expect(msg({ kind: 'setRequiredInFieldScheme', schemeId: '36', required: true, workTypeIds: [''] })).toMatch(/^setRequiredInFieldScheme: workTypeIds must be a list/);
  });
});

describe('changes and the field model of the site', () => {
  const S = FX_FIELD.severity;

  it('a field-schemes snapshot refuses hide and narrowContext with the field-schemes answer (NOT_ON_THIS_SITE)', async () => {
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    for (const change of [{ kind: 'hide', configId: '10000' }, { kind: 'narrowContext', keepProjectIds: ['10036'] }] as const) {
      const err = expectError(await h.methods['field.impact']({ fieldId: S, change }), 'NOT_ON_THIS_SITE');
      expect(err.message).toBe(FIELD_SCHEMES_REFUSAL);
    }
  });

  it('a field-schemes snapshot checks the field scheme and work types a field-scheme change names', async () => {
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    const unknownScheme = expectError(await h.methods['field.impact']({ fieldId: S, change: { kind: 'removeFromFieldScheme', schemeId: '99' } }), 'BAD_REQUEST');
    expect(unknownScheme.message).toBe('Field scheme 99 is not in the snapshot. Pick one of the field schemes listed for the field, or run a new crawl.');
    const unknownWorkType = expectError(await h.methods['field.impact']({ fieldId: S, change: { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.its, required: true, workTypeIds: ['77777'] } }), 'BAD_REQUEST');
    expect(unknownWorkType.message).toBe('Work type 77777 is not in the snapshot.');
    // Bug (10015) is a work type of the site, but ITS (the only project on scheme 35) does not use it
    const unused = expectError(await h.methods['field.impact']({ fieldId: S, change: { kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.its, workTypeIds: ['10049', '10015'] } }), 'BAD_REQUEST');
    expect(unused.message).toBe('Bug (10015): no project using field scheme "Jira Service Management Field Configuration Scheme for Space ITS" has this work type.');
  });

  it('a field-schemes snapshot passes valid field-scheme changes, and the model-free kinds, to the engine', async () => {
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    const changes = [
      { kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.apps },
      { kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.its, workTypeIds: ['10049'] },
      { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.its, required: true },
      { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.apps, required: false, workTypeIds: ['10015', '10012'] },
      { kind: 'delete' },
      { kind: 'rename', newName: 'Incident severity' },
      { kind: 'removeFromScreen', screenId: '10062' },
    ] as const;
    for (const change of changes) {
      const a = await h.methods['field.impact']({ fieldId: S, change });
      // the resolver let it through; what the engine answers is the engine's (its own tests cover the verdicts)
      if (!a.ok) expect(['BAD_REQUEST', 'NOT_ON_THIS_SITE', 'BAD_PAYLOAD'], `${change.kind}: ${a.error.message}`).not.toContain(a.error.code);
      else expect(a.value.change).toEqual(change);
    }
  });

  it('a field-configuration snapshot refuses the field-scheme kinds with a matching plain sentence, and passes hide and narrowContext', async () => {
    const h = harness();
    await storeSnapshot(h.store, fieldConfigurationsSnapshot());
    for (const change of [{ kind: 'removeFromFieldScheme', schemeId: '36' }, { kind: 'setRequiredInFieldScheme', schemeId: '36', required: true }] as const) {
      const err = expectError(await h.methods['field.impact']({ fieldId: S, change }), 'NOT_ON_THIS_SITE');
      expect(err.message).toBe(FIELD_CONFIGURATIONS_REFUSAL);
    }
    for (const change of [{ kind: 'hide', configId: '10000' }, { kind: 'narrowContext', keepProjectIds: ['10036'] }] as const) {
      const a = await h.methods['field.impact']({ fieldId: S, change });
      if (!a.ok) expect(['BAD_REQUEST', 'NOT_ON_THIS_SITE']).not.toContain(a.error.code);
    }
  });

  it('a snapshot whose field model is unknown refuses every model-bound kind and still answers delete, rename and removeFromScreen', async () => {
    const h = harness();
    await storeSnapshot(h.store, unknownModelSnapshot());
    for (const change of [{ kind: 'hide', configId: '10000' }, { kind: 'narrowContext', keepProjectIds: [] }, { kind: 'removeFromFieldScheme', schemeId: '36' }, { kind: 'setRequiredInFieldScheme', schemeId: '36', required: true }] as const) {
      expect(expectError(await h.methods['field.impact']({ fieldId: S, change }), 'NOT_ON_THIS_SITE').message).toBe(UNKNOWN_MODEL_REFUSAL);
    }
    for (const change of [{ kind: 'delete' }, { kind: 'rename', newName: 'Sev' }, { kind: 'removeFromScreen', screenId: '10062' }] as const) {
      const a = await h.methods['field.impact']({ fieldId: S, change });
      if (!a.ok) expect(a.error.code).not.toBe('NOT_ON_THIS_SITE');
    }
  });

  it('checkChangeAgainst follows fieldModelOf, and a scheme whose projects have no work-type rows accepts any known work type', () => {
    const snap = fixtureSnapshot();
    expect(() => checkChangeAgainst(snap, { kind: 'delete' })).not.toThrow();
    expect(() => checkChangeAgainst(snap, { kind: 'hide', configId: '1' })).toThrow(FIELD_SCHEMES_REFUSAL);
    snap.projectWorkTypes = [];
    expect(() => checkChangeAgainst(snap, { kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.its, workTypeIds: ['10015'] })).not.toThrow();
    expect(() => checkChangeAgainst(snap, { kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.its, workTypeIds: ['nope'] })).toThrow('Work type nope is not in the snapshot.');
    const pre = fixtureSnapshot();
    delete (pre.stages as Partial<Snapshot['stages']>).fieldSchemes; // a snapshot from before the stage existed
    expect(() => checkChangeAgainst(pre, { kind: 'hide', configId: '1' })).toThrow(UNKNOWN_MODEL_REFUSAL);
  });

  it('field.options adds workTypesByScheme: the work types of each scheme\'s live projects, in the site\'s work type order', async () => {
    const h = harness();
    const snap = fixtureSnapshot();
    await storeSnapshot(h.store, snap);
    const a = expectOk(await h.methods['field.options']({ fieldId: S })) as FieldOptionsAnswer;
    expect(a.workTypesByScheme).toEqual({
      [FX_SCHEME.default]: ['10000', '10012', '10013', '10014', '10015'],
      [FX_SCHEME.its]: ['10012', '10013', '10049', '10050', '10051'],
      [FX_SCHEME.apps]: ['10000', '10012', '10013', '10014', '10015'],
    });
    expect(workTypesByScheme({ ...snap, projectWorkTypes: [] })).toEqual({});
  });
});

describe('the change must fit the snapshot (rename name, screen, field configuration)', () => {
  const S = FX_FIELD.severity;

  it('a rename to the current name is BAD_REQUEST "That is already the field\'s name.", after trimming', async () => {
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    for (const newName of ['Severity', ' Severity ', 'Severity\t']) {
      const err = expectError(await h.methods['field.impact']({ fieldId: S, change: { kind: 'rename', newName } }), 'BAD_REQUEST');
      expect(err.message).toBe(SAME_NAME_REFUSAL);
    }
  });

  it('a case-only rename is refused: Jira matches JQL field names without regard to case (strict parse and count, the test site 20 Dec 2026)', async () => {
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    for (const newName of ['severity', 'SEVERITY', ' sEvErItY ']) {
      const err = expectError(await h.methods['field.impact']({ fieldId: S, change: { kind: 'rename', newName } }), 'BAD_REQUEST');
      expect(err.message).toBe(`"${newName.trim()}" differs from "Severity" only in letter case. Jira matches field names in JQL without regard to case, so saved JQL keeps working; this app does not judge a rename that only changes case.`);
    }
    expect(renameRefusal('Severity', 'Incident severity')).toBeNull();
    expect(renameRefusal('Severity', 'Sev')).toBeNull();
  });

  it('a real rename is trimmed before the engine sees it, and still reports the JQL that says the old name', async () => {
    expect(parseChange({ kind: 'rename', newName: '  Incident severity ' })).toEqual({ kind: 'rename', newName: 'Incident severity' });
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    const rep = expectOk(await h.methods['field.impact']({ fieldId: S, change: { kind: 'rename', newName: ' Incident severity ' } }));
    expect(rep.change).toEqual({ kind: 'rename', newName: 'Incident severity' });
    expect(rep.headline).toContain('"Incident severity"');
    expect(rep.headline).not.toMatch(/" Incident severity "/);
  });

  it('removeFromScreen naming a screen the snapshot does not hold is BAD_REQUEST, not "breaks nothing"', async () => {
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    const err = expectError(await h.methods['field.impact']({ fieldId: S, change: { kind: 'removeFromScreen', screenId: '99999' } }), 'BAD_REQUEST');
    expect(err.message).toBe('Screen 99999 is not in the snapshot. Pick one of the screens listed for the field, or run a new crawl.');
    // a screen in the snapshot is evaluated (the engine answers NONE when the field is not on it)
    expect(expectOk(await h.methods['field.impact']({ fieldId: S, change: { kind: 'removeFromScreen', screenId: '10062' } })).change).toEqual({ kind: 'removeFromScreen', screenId: '10062' });
  });

  it('hide naming a field configuration the snapshot does not hold is BAD_REQUEST on a field-configuration site', async () => {
    const h = harness();
    await storeSnapshot(h.store, fieldConfigurationsSnapshot());
    const err = expectError(await h.methods['field.impact']({ fieldId: S, change: { kind: 'hide', configId: '424242' } }), 'BAD_REQUEST');
    expect(err.message).toBe('Field configuration 424242 is not in the snapshot. Pick one of the field configurations listed for the field, or run a new crawl.');
    const ok = await h.methods['field.impact']({ fieldId: S, change: { kind: 'hide', configId: '10000' } });
    if (!ok.ok) expect(ok.error.code).not.toBe('BAD_REQUEST');
  });

  it('checkChangeAgainst checks the rename only when it is given the field id', () => {
    const snap = fixtureSnapshot();
    expect(() => checkChangeAgainst(snap, { kind: 'rename', newName: 'Severity' })).not.toThrow();
    expect(() => checkChangeAgainst(snap, { kind: 'rename', newName: 'Severity' }, S)).toThrow(SAME_NAME_REFUSAL);
    expect(() => checkChangeAgainst(snap, { kind: 'rename', newName: 'Severity' }, 'customfield_99999')).not.toThrow();
  });
});

describe('the fixture transport answers exactly as the resolver does', () => {
  async function both<M extends Parameters<ReturnType<typeof createFixtureTransport>['invoke']>[0]>(method: M, payload: unknown) {
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    const resolver = await (h.methods[method] as (p: unknown) => Promise<Answer<unknown>>)(payload);
    const fixture = await createFixtureTransport().invoke(method, payload as never);
    return { resolver, fixture };
  }

  it('errors carry the same code and the same plain message', async () => {
    const cases: [Parameters<typeof both>[0], unknown][] = [
      ['field.impact', { fieldId: 'customfield_99999', change: { kind: 'delete' } }],
      ['field.impact', { fieldId: FX_FIELD.severity, change: { kind: 'rename', newName: 'severity' } }],
      ['field.impact', { fieldId: FX_FIELD.severity, change: { kind: 'removeFromScreen', screenId: '99999' } }],
      ['field.impact', { change: { kind: 'delete' } }],
      ['field.options', {}],
      ['field.options', { fieldId: 'customfield_99999' }],
      ['field.valueCount', {}],
      ['field.valueCount', { fieldId: 'summary' }],
      ['field.valueCount', { fieldId: FX_FIELD.severity, requiredIn: 'x' }],
      ['field.valueCount', { fieldId: FX_FIELD.severity, requiredIn: { schemeId: '424242' } }],
      ['field.valueCount', { fieldId: FX_FIELD.severity, requiredIn: { schemeId: FX_SCHEME.apps } }],
      ['field.valueCount', { fieldId: FX_FIELD.severity, requiredIn: { schemeId: FX_SCHEME.its, jql: 'project = X' } }],
      ['automation.import', { ruleCount: 1, ruleIds: ['x'], refs: 'nope' }],
      ['automation.import', { ruleCount: -1, ruleIds: [], refs: [] }],
    ];
    for (const [method, payload] of cases) {
      const { resolver, fixture } = await both(method, payload);
      expect(resolver.ok, `${method} ${JSON.stringify(payload)}`).toBe(false);
      expect(fixture, `${method} ${JSON.stringify(payload)}`).toEqual(resolver);
    }
    const missing = await both('field.impact', { fieldId: 'customfield_99999', change: { kind: 'delete' } });
    expect(missing.fixture).toEqual({ ok: false, error: { code: 'FIELD_NOT_FOUND', message: ERROR_MESSAGES['FIELD_NOT_FOUND'] } });
    expect(JSON.stringify(missing.fixture)).not.toContain('(fixture)');
  });
});

describe('field.valueCount', () => {
  it('POSTs the approximate-count JQL and parses the count', async () => {
    const f = countingJira({ status: 200, body: { count: 1284 } });
    const h = harness({ fetch: f.fetch });
    const v = expectOk(await h.methods['field.valueCount']({ fieldId: 'customfield_10031' }));
    expect(v).toMatchObject({ count: 1284, approximate: true, jql: 'cf[10031] is not EMPTY' });
    expect(v.note).toMatch(/Approximate/);
    // the strict JQL check first, then the count
    expect(f.calls).toHaveLength(2);
    expect(f.calls[0]?.path).toBe('/rest/api/3/jql/parse?validation=strict');
    expect(JSON.parse(f.calls[0]?.init?.body ?? '{}')).toEqual({ queries: ['cf[10031] is not EMPTY'] });
    const call = f.calls[1]!;
    expect(call.path).toBe('/rest/api/3/search/approximate-count');
    expect(call.init?.method).toBe('POST');
    expect(JSON.parse(call.init?.body ?? '{}')).toEqual({ jql: 'cf[10031] is not EMPTY' });
    expect(call.init?.headers?.['Content-Type']).toBe('application/json');
  });

  it('answers count null with a note on a non-2xx', async () => {
    const h = harness({ fetch: fakeFetch(() => ({ status: 429, body: '' })).fetch });
    const v = expectOk(await h.methods['field.valueCount']({ fieldId: 'customfield_10031' }));
    expect(v.count).toBeNull();
    expect(v.note).toMatch(/429/);
    const h2 = harness({ fetch: countingJira({ status: 403, body: { errorMessages: ['nope'] } }).fetch });
    const v2 = expectOk(await h2.methods['field.valueCount']({ fieldId: 'customfield_10031' }));
    expect(v2.count).toBeNull();
    expect(v2.note).toBe('Jira answered 403 to the count request.');
  });

  it('answers count null when the body has no count, and INVALID_FIELD_ID for a non custom field id', async () => {
    const h = harness({ fetch: countingJira({ status: 200, body: 'not json' }).fetch });
    const v = expectOk(await h.methods['field.valueCount']({ fieldId: 'customfield_10031' }));
    expect(v.count).toBeNull();
    expect(v.note).toMatch(/without a count/);
    expectError(await h.methods['field.valueCount']({ fieldId: 'summary' }), 'INVALID_FIELD_ID');
  });
});

describe('field.valueCount counts the issues without a value for "Make required in field scheme"', () => {
  const S = FX_FIELD.severity;

  it('counts the engine\'s own data-row JQL, rebuilt from the field, the scheme and the work types', async () => {
    const f = countingJira({ status: 200, body: { count: 1 } });
    const h = harness({ fetch: f.fetch });
    await storeSnapshot(h.store, fixtureSnapshot());
    const v = expectOk(await h.methods['field.valueCount']({ fieldId: S, requiredIn: { schemeId: FX_SCHEME.its } }));
    expect(v).toMatchObject({ count: 1, approximate: true, jql: 'project in (ITS) AND cf[10114] is EMPTY' });
    expect(JSON.parse(f.calls[0]?.init?.body ?? '{}')).toEqual({ queries: ['project in (ITS) AND cf[10114] is EMPTY'] });
    expect(JSON.parse(f.calls[1]?.init?.body ?? '{}')).toEqual({ jql: 'project in (ITS) AND cf[10114] is EMPTY' });
    // the JQL is the evidence of the data row field.impact shows for the same change
    const rep = expectOk(await h.methods['field.impact']({ fieldId: S, change: { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.its, required: true } }));
    expect(rep.groups.find((g) => g.area === 'data')?.items[0]?.evidence).toBe(v.jql);
    // with work types: the issuetype clause the engine writes
    const w = expectOk(await h.methods['field.valueCount']({ fieldId: S, requiredIn: { schemeId: FX_SCHEME.its, workTypeIds: ['10049'] } }));
    expect(w.jql).toBe('project in (ITS) AND issuetype in (10049) AND cf[10114] is EMPTY');
    // the plain count is unchanged
    expect(expectOk(await h.methods['field.valueCount']({ fieldId: S })).jql).toBe('cf[10114] is not EMPTY');
  });

  it('never takes JQL from the page; refuses a malformed scope, a scheme or work type the snapshot lacks, and a change that requires nothing new', async () => {
    const f = fakeFetch(() => ({ status: 200, body: { count: 1 } }));
    const h = harness({ fetch: f.fetch });
    await storeSnapshot(h.store, fixtureSnapshot());
    expect(expectError(await h.methods['field.valueCount']({ fieldId: S, requiredIn: { schemeId: FX_SCHEME.its, jql: 'project = X' } }), 'BAD_REQUEST').message).toBe('requiredIn does not take "jql".');
    expectError(await h.methods['field.valueCount']({ fieldId: S, requiredIn: [] }), 'BAD_REQUEST');
    expectError(await h.methods['field.valueCount']({ fieldId: S, requiredIn: { schemeId: '' } }), 'BAD_REQUEST');
    expectError(await h.methods['field.valueCount']({ fieldId: S, requiredIn: { schemeId: FX_SCHEME.its, workTypeIds: [] } }), 'BAD_REQUEST');
    expectError(await h.methods['field.valueCount']({ fieldId: S, requiredIn: { schemeId: '424242' } }), 'BAD_REQUEST');
    expectError(await h.methods['field.valueCount']({ fieldId: S, requiredIn: { schemeId: FX_SCHEME.its, workTypeIds: ['10000'] } }), 'BAD_REQUEST');
    // Severity is already required in the APPS scheme: no issue needs a value
    expect(expectError(await h.methods['field.valueCount']({ fieldId: S, requiredIn: { schemeId: FX_SCHEME.apps } }), 'BAD_REQUEST').message).toBe(NOTHING_NEWLY_REQUIRED);
    expectError(await h.methods['field.valueCount']({ fieldId: 'customfield_99999', requiredIn: { schemeId: FX_SCHEME.its } }), 'FIELD_NOT_FOUND');
    expect(f.calls).toHaveLength(0);
    // on a field-configuration site there is no field scheme to count in
    const h2 = harness({ fetch: f.fetch });
    await storeSnapshot(h2.store, fieldConfigurationsSnapshot());
    expectError(await h2.methods['field.valueCount']({ fieldId: S, requiredIn: { schemeId: FX_SCHEME.its } }), 'NOT_ON_THIS_SITE');
    // no snapshot: NO_SNAPSHOT, while the plain count needs none
    const h3 = harness({ fetch: f.fetch });
    expectError(await h3.methods['field.valueCount']({ fieldId: S, requiredIn: { schemeId: FX_SCHEME.its } }), 'NO_SNAPSHOT');
    expectOk(await h3.methods['field.valueCount']({ fieldId: S }));
  });
});

describe('field.options carries the per-work-type requirement flags', () => {
  it('workTypeRequiredByScheme holds each scheme\'s workTypeRequired for the field; a scheme without any is absent', async () => {
    const h = harness();
    const snap = fixtureSnapshot();
    for (const it of snap.fieldSchemeItems) if (it.fieldId === FX_FIELD.storyPoints && it.schemeId === FX_SCHEME.apps) it.workTypeRequired = it.workTypeRequired.map((w) => ({ ...w, isRequired: true }));
    await storeSnapshot(h.store, snap);
    const sp = expectOk(await h.methods['field.options']({ fieldId: FX_FIELD.storyPoints })) as FieldOptionsAnswer;
    expect(sp.workTypeRequiredByScheme).toEqual({
      [FX_SCHEME.default]: [{ workTypeId: '10000', isRequired: false }, { workTypeId: '10014', isRequired: false }],
      [FX_SCHEME.apps]: [{ workTypeId: '10000', isRequired: true }, { workTypeId: '10014', isRequired: true }],
    });
    const sev = expectOk(await h.methods['field.options']({ fieldId: FX_FIELD.severity })) as FieldOptionsAnswer;
    expect(sev.workTypeRequiredByScheme).toEqual({});
  });
});

describe('automation.import / automation.clear', () => {
  const ref: AutomationRef = {
    ruleId: '12',
    ruleName: 'Escalate Sev 1',
    state: 'ENABLED',
    componentKind: 'condition',
    componentType: 'jira.jql.condition',
    fieldId: 'customfield_10031',
    form: 'NAME',
    asWritten: 'Severity',
    path: 'components[0].value.jql',
    projectIds: ['10000'],
  };

  it('round-trips through the store and shows up in coverage', async () => {
    const h = harness();
    await writeSnapshot(h.store);
    const imp = expectOk(await h.methods['automation.import']({ ruleCount: 3, ruleIds: ['12', '13', '14'], refs: [ref] }));
    expect(imp).toEqual({ importedAt: NOW.toISOString(), refCount: 1 });
    expect(await h.store.getAutomation()).toEqual({ importedAt: NOW.toISOString(), ruleCount: 3, ruleIds: ['12', '13', '14'], refs: [ref] });
    const cov = expectOk(await h.methods['snapshot.coverage']({}));
    expect(cov.automation).toEqual({ importedAt: NOW.toISOString(), ruleCount: 3 });
    expect(expectOk(await h.methods['automation.clear']({}))).toEqual({ cleared: true });
    expect(await h.store.getAutomation()).toBeNull();
    expect(expectOk(await h.methods['snapshot.coverage']({})).automation).toBeNull();
  });

  it('rejects malformed payloads with BAD_PAYLOAD and stores nothing', async () => {
    const h = harness();
    expectError(await h.methods['automation.import']({ ruleCount: -1, ruleIds: [], refs: [] }), 'BAD_PAYLOAD');
    expectError(await h.methods['automation.import']({ ruleCount: 1, ruleIds: [1], refs: [] } as never), 'BAD_PAYLOAD');
    expectError(await h.methods['automation.import']({ ruleCount: 1, ruleIds: [], refs: [{ ruleId: 'x' }] } as never), 'BAD_PAYLOAD');
    expectError(await h.methods['automation.import']('nope' as never), 'BAD_PAYLOAD');
    expect(await h.store.getAutomation()).toBeNull();
  });

  it('a second file adds its rules to the first (a split export imported file by file), so no reference is dropped', async () => {
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    await h.store.setAutomation(null);
    const refOf = (ruleId: string, fieldId: string): AutomationRef => ({ ...ref, ruleId, ruleName: `Rule ${ruleId}`, fieldId, componentKind: 'action', componentType: 'jira.issue.edit', form: 'ID', asWritten: fieldId, projectIds: [] });
    expectOk(await h.methods['automation.import']({ ruleCount: 1, ruleIds: ['A'], refs: [refOf('A', FX_FIELD.customerImpact)] }));
    expectOk(await h.methods['automation.import']({ ruleCount: 1, ruleIds: ['B'], refs: [refOf('B', FX_FIELD.severity)] }));
    expect(expectOk(await h.methods['snapshot.coverage']({})).automation).toEqual({ importedAt: NOW.toISOString(), ruleCount: 2 });
    const stored = await h.store.getAutomation();
    expect(stored?.ruleIds).toEqual(['A', 'B']);
    expect(stored?.refs.map((r) => r.ruleId)).toEqual(['A', 'B']);
    // the first file's rule still shows on Customer impact's report
    const rep = expectOk(await h.methods['field.impact']({ fieldId: FX_FIELD.customerImpact, change: { kind: 'delete' } }));
    expect(rep.groups.filter((g) => g.area === 'automation').flatMap((g) => g.items.map((i) => i.objectId))).toContain('A');
  });

  it('mergeAutomationImport: a re-imported rule replaces its old references; the oldest import time of a kept rule stays', () => {
    const r = (ruleId: string, fieldId: string): AutomationRef => ({ ...ref, ruleId, fieldId });
    const first = mergeAutomationImport(null, { ruleCount: 2, ruleIds: ['A', 'B'], refs: [r('A', 'customfield_1'), r('B', 'customfield_2')] }, '2026-12-20T01:00:00.000Z');
    expect(first).toEqual({ importedAt: '2026-12-20T01:00:00.000Z', ruleCount: 2, ruleIds: ['A', 'B'], refs: [r('A', 'customfield_1'), r('B', 'customfield_2')] });
    const second = mergeAutomationImport(first, { ruleCount: 2, ruleIds: ['B', 'C'], refs: [r('B', 'customfield_9'), r('C', 'customfield_3')] }, '2026-12-20T02:00:00.000Z');
    expect(second).toEqual({ importedAt: '2026-12-20T01:00:00.000Z', ruleCount: 3, ruleIds: ['A', 'B', 'C'], refs: [r('A', 'customfield_1'), r('B', 'customfield_9'), r('C', 'customfield_3')] });
    // a file that replaces every stored rule makes the whole import as new as itself
    const all = mergeAutomationImport(second, { ruleCount: 3, ruleIds: ['A', 'B', 'C'], refs: [] }, '2026-12-20T03:00:00.000Z');
    expect(all).toEqual({ importedAt: '2026-12-20T03:00:00.000Z', ruleCount: 3, ruleIds: ['A', 'B', 'C'], refs: [] });
    // rules counted without an id are kept in the count
    expect(mergeAutomationImport(null, { ruleCount: 3, ruleIds: ['A'], refs: [] }, 'now').ruleCount).toBe(3);
  });

  it('fills missing optional ref fields with plain defaults', async () => {
    const h = harness();
    expectOk(await h.methods['automation.import']({ ruleCount: 1, ruleIds: ['1'], refs: [{ ruleId: '1', fieldId: 'customfield_1' } as never] }));
    const stored = await h.store.getAutomation();
    expect(stored?.refs[0]).toEqual({
      ruleId: '1',
      ruleName: '1',
      state: 'unknown',
      componentKind: 'unknown',
      componentType: 'unknown',
      fieldId: 'customfield_1',
      form: 'NAME',
      asWritten: 'customfield_1',
      path: '',
      projectIds: [],
    });
  });
});

describe('site.info and siteBaseUrl', () => {
  it('answers the base URL and app info from the deps', async () => {
    const h = harness();
    expect(expectOk(await h.methods['site.info']({}))).toEqual({ baseUrl: 'https://example.atlassian.net', appVersion: '1.2.3', environment: 'DEVELOPMENT' });
    const h2 = harness({ baseUrl: null });
    expect(expectOk(await h2.methods['site.info']({})).baseUrl).toBeNull();
  });

  it('siteBaseUrl reads serverInfo once and caches it under ct:site:baseUrl', async () => {
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    const f = fakeFetch(() => ({ status: 200, body: { baseUrl: 'https://example.atlassian.net/' } }));
    expect(await siteBaseUrl(store, f.fetch)).toBe('https://example.atlassian.net');
    expect(await kvs.get('ct:site:baseUrl')).toEqual({ baseUrl: 'https://example.atlassian.net' });
    expect(await siteBaseUrl(store, f.fetch)).toBe('https://example.atlassian.net');
    expect(f.calls).toHaveLength(1);
    expect(f.calls[0]!.path).toBe('/rest/api/3/serverInfo');
  });

  it('siteBaseUrl answers null (and caches nothing) when Jira fails', async () => {
    const store = new SnapshotStore(memoryKvs());
    expect(await siteBaseUrl(store, fakeFetch(() => ({ status: 500, body: '' })).fetch)).toBeNull();
    const throwing: JiraFetch = async () => {
      throw new Error('socket hang up');
    };
    expect(await siteBaseUrl(store, throwing)).toBeNull();
    expect(await store.getSiteBaseUrl()).toBeNull();
  });
});

describe('errors never escape', () => {
  it('toAnswerError keeps an AnswerError\'s code and first message line', () => {
    expect(toAnswerError(new AnswerError('NOT_ON_THIS_SITE', 'Plain words.\n    at x (y.ts:1:1)'))).toEqual({ code: 'NOT_ON_THIS_SITE', message: 'Plain words.' });
    expect(toAnswerError(new AnswerError('BAD_REQUEST', ''))).toEqual({ code: 'BAD_REQUEST', message: 'The change the page asked about is not valid.' });
  });

  it('toAnswerError maps UPPER_SNAKE messages to codes and everything else to INTERNAL without a stack', () => {
    expect(toAnswerError(new Error('FIELD_NOT_FOUND'))).toEqual({ code: 'FIELD_NOT_FOUND', message: expect.stringMatching(/not in the latest snapshot/) });
    expect(toAnswerError(new Error('SOME_NEW_CODE'))).toEqual({ code: 'SOME_NEW_CODE', message: 'SOME_NEW_CODE' });
    expect(toAnswerError(new Error('Jira answered 500 for /x'))).toEqual({ code: 'INTERNAL', message: 'Jira answered 500 for /x' });
    expect(toAnswerError('string thrown')).toEqual({ code: 'INTERNAL', message: 'string thrown' });
    expect(toAnswerError(undefined)).toEqual({ code: 'INTERNAL', message: expect.stringMatching(/went wrong/) });
    const withStack = new Error('boom\n    at somewhere (file.ts:1:1)');
    expect(toAnswerError(withStack).message).toBe('boom');
  });

  it('a throwing store or fetch becomes an INTERNAL answer, not a rejection', async () => {
    const h = harness();
    h.store.getCurrent = async () => {
      throw new Error('kvs is down');
    };
    const a = await h.methods['crawl.status']({});
    expect(a).toEqual({ ok: false, error: { code: 'INTERNAL', message: 'kvs is down' } });
    const h2 = harness({
      fetch: async () => {
        throw new Error('network');
      },
    });
    expect(await h2.methods['field.valueCount']({ fieldId: 'customfield_1' })).toEqual({ ok: false, error: { code: 'INTERNAL', message: 'network' } });
    h2.deps.enqueueCrawl = async () => {
      throw new Error('QUEUE_FULL');
    };
    expectError(await buildResolverMethods(h2.deps)['crawl.start']({}), 'QUEUE_FULL');
  });

  it('crawl.start whose queue push is refused leaves a failed status, never a running one', async () => {
    const h = harness();
    h.deps.enqueueCrawl = async () => {
      throw new Error('RateLimitError: too many pushes');
    };
    const methods = buildResolverMethods(h.deps);
    expectError(await methods['crawl.start']({}), 'INTERNAL');
    const status = await h.store.getCurrent();
    expect(status?.state).toBe('failed');
    expect(status?.finishedAt).toBe(NOW.toISOString());
    expect(status?.stages.projects).toMatchObject({ status: 'failed', error: 'the crawl could not be queued: RateLimitError: too many pushes' });
    expect(isLiveRun(status, NOW)).toBe(false);
    // a working queue can start the next run straight away
    h.deps.enqueueCrawl = async (runId) => {
      h.enqueued.push(runId);
    };
    const { runId } = expectOk(await buildResolverMethods(h.deps)['crawl.start']({}));
    expect(h.enqueued).toEqual([runId]);
    expect((await h.store.getCurrent())?.state).toBe('running');
  });

  it('buildResolverDefinitions defines every method of the contract and dispatches through @forge/resolver', async () => {
    const h = harness();
    // Every method is behind the admin gate; the caller is an admin, as Forge sends it (backendRuntimePayload.principal)
    const definitions = buildResolverDefinitions({ ...h.deps, isJiraAdmin: async () => true });
    const admin = { principal: { accountId: '712020:admin' } };
    for (const name of METHOD_NAMES) {
      const a = (await definitions({ call: { functionKey: name, payload: {} }, context: {} as never }, admin)) as Answer<unknown>;
      expect(typeof a.ok).toBe('boolean');
    }
    const info = (await definitions({ call: { functionKey: 'site.info' }, context: {} as never }, admin)) as Answer<{ baseUrl: string | null }>;
    expect(info).toEqual({ ok: true, value: { baseUrl: 'https://example.atlassian.net', appVersion: '1.2.3', environment: 'DEVELOPMENT' } });
    await expect(definitions({ call: { functionKey: 'nope' }, context: {} as never })).rejects.toThrow(/no definition/);
  });
});



describe('resolver answers the page relies on', () => {
  it('snapshot.coverage carries the engine\'s Not covered lines, the ones every report lists, and the fixture answers the same', async () => {
    const h = harness();
    const snap = fixtureSnapshot();
    snap.stages.fieldSchemes.warnings = ['fieldSchemes: 2 custom fields are in no field scheme and are available in no company-managed project'];
    await storeSnapshot(h.store, snap);
    const cov = expectOk(await h.methods['snapshot.coverage']({}));
    const stored = (await h.store.readSnapshot()) as Snapshot;
    expect(cov.notCovered).toEqual(notCovered(stored));
    expect(cov.notCovered.some((l) => l.includes('in no field scheme'))).toBe(false);
    const report = expectOk(await h.methods['field.impact']({ fieldId: FX_FIELD.severity, change: { kind: 'delete' } }));
    expect(report.notCovered.slice(0, cov.notCovered.length)).toEqual(cov.notCovered);
    const fx = createFixtureTransport();
    const fxCov = await fx.invoke('snapshot.coverage', {});
    expect(fxCov.ok && fxCov.value.notCovered).toEqual(notCovered(fx.backend.snapshot));
  });

  it('a rename to more than 255 characters is refused (Jira\'s limit on a field name); 255 is judged', async () => {
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    const long = 'x'.repeat(FIELD_NAME_MAX + 1);
    const err = expectError(await h.methods['field.impact']({ fieldId: FX_FIELD.severity, change: { kind: 'rename', newName: long } }), 'BAD_REQUEST');
    expect(err.message).toBe(NAME_TOO_LONG_REFUSAL);
    expect(renameRefusal('Severity', long)).toBe(NAME_TOO_LONG_REFUSAL);
    // surrounding spaces are trimmed before the limit is counted, as they are before the rename is judged
    expect(renameRefusal('Severity', ` ${'x'.repeat(FIELD_NAME_MAX)} `)).toBeNull();
    expectOk(await h.methods['field.impact']({ fieldId: FX_FIELD.severity, change: { kind: 'rename', newName: 'x'.repeat(FIELD_NAME_MAX) } }));
    // the limit holds for a field the snapshot does not have too (no field name to compare with)
    expect(() => checkChangeAgainst(fixtureSnapshot(), { kind: 'rename', newName: long }, 'customfield_99999')).toThrow(NAME_TOO_LONG_REFUSAL);
    expect(() => checkChangeAgainst(fixtureSnapshot(), { kind: 'rename', newName: long })).toThrow(NAME_TOO_LONG_REFUSAL);
  });
});

describe('resolver answers the page relies on, continued', () => {
  it('field.impact refuses Delete and Rename of a field Jira locks (Rank), as the page does; the fixture transport answers the same', async () => {
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    const fx = createFixtureTransport();
    for (const change of [{ kind: 'delete' }, { kind: 'rename', newName: 'Ranking' }]) {
      const err = expectError(await h.methods['field.impact']({ fieldId: FX_FIELD.rank, change }), 'BAD_REQUEST');
      expect(err.message).toBe(LOCKED_FIELD_REFUSAL);
      const fa = await fx.invoke('field.impact', { fieldId: FX_FIELD.rank, change: change as never });
      expect(fa.ok ? null : fa.error).toEqual(err);
    }
    expect(LOCKED_FIELD_REFUSAL).toBe('Jira locks this field: it cannot be deleted or renamed.');
    // an unlocked field is judged as before, and a locked field's other changes still reach the engine
    expect(expectOk(await h.methods['field.impact']({ fieldId: FX_FIELD.severity, change: { kind: 'delete' } })).headline).toMatch(/^Deleting/);
    // (Jira also refuses taking Rank out of a field scheme, so that change is refused too; see below)
    // (a screen that does not hold the field is refused, so Rank is put on screen 10062 for this check)
    const withRank = fixtureSnapshot();
    withRank.screenFieldUses.push({ fieldId: FX_FIELD.rank, screenId: '10062' });
    expect(() => checkChangeAgainst(withRank, { kind: 'removeFromScreen', screenId: '10062' }, FX_FIELD.rank)).not.toThrow();
    // without the field id (or for a field the snapshot lacks) the lock is not known, so nothing is refused for it
    expect(() => checkChangeAgainst(fixtureSnapshot(), { kind: 'delete' })).not.toThrow();
  });

  it('field.valueCount with requiredIn a scheme that does not hold the field says so, not "changes no work type"', async () => {
    const f = fakeFetch(() => ({ status: 200, body: { count: 1 } }));
    const h = harness({ fetch: f.fetch });
    await storeSnapshot(h.store, fixtureSnapshot());
    // Default Field Scheme does not hold Severity
    const err = expectError(await h.methods['field.valueCount']({ fieldId: FX_FIELD.severity, requiredIn: { schemeId: FX_SCHEME.default } }), 'BAD_REQUEST');
    expect(err.message).toBe(schemeLacksFieldRefusal('Default Field Scheme'));
    expect(err.message).toBe('Field scheme "Default Field Scheme" does not hold the field, so there is nothing to make required.');
    expect(err.message).not.toBe(NOTHING_NEWLY_REQUIRED);
    expect(f.calls).toHaveLength(0);
    // a scheme that holds the field and already requires it keeps the other reason; an unknown field stays FIELD_NOT_FOUND
    expect(expectError(await h.methods['field.valueCount']({ fieldId: FX_FIELD.severity, requiredIn: { schemeId: FX_SCHEME.apps } }), 'BAD_REQUEST').message).toBe(NOTHING_NEWLY_REQUIRED);
    expectError(await h.methods['field.valueCount']({ fieldId: 'customfield_99999', requiredIn: { schemeId: FX_SCHEME.default } }), 'FIELD_NOT_FOUND');
  });
});

describe('a multi-part automation import is one import', () => {
  const refOf = (ruleId: string, i: number): AutomationRef => ({
    ruleId, ruleName: `Rule ${ruleId}`, state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.edit', fieldId: 'customfield_10114', form: 'NAME',
    asWritten: 'Severity', path: `components[${i}].value.${'x'.repeat(3000)}`, projectIds: [],
  });
  // 300 rules with about 3 KB of references each: three parts under the 400 KB part size
  const ids = Array.from({ length: 300 }, (_, i) => `rule-${i}`);
  const file = { ruleCount: ids.length, ruleIds: ids, refs: ids.map((id, i) => refOf(id, i)) };

  async function importInParts(h: ReturnType<typeof harness>, at: string, f = file, importId = `imp-${at}`) {
    h.deps.now = () => new Date(at);
    const parts = planImportBatches(f);
    const answers: string[] = [];
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i] as (typeof parts)[number];
      answers.push(expectOk(await h.methods['automation.import']({ ...p.payload, part: { importId, index: i, count: parts.length } })).importedAt);
    }
    return { parts: parts.length, answers };
  }

  it('re-importing the same export in parts moves the stored import time forward, and every answer gives that time', async () => {
    const h = harness();
    await writeSnapshot(h.store);
    const first = await importInParts(h, '2026-12-19T00:00:00.000Z');
    expect(first.parts).toBe(3);
    expect((await h.store.getAutomation())?.importedAt).toBe('2026-12-19T00:00:00.000Z');
    const again = await importInParts(h, '2026-12-20T00:00:00.000Z');
    expect(again.answers).toEqual(['2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z', '2026-12-20T00:00:00.000Z']);
    const stored = await h.store.getAutomation();
    expect(stored?.importedAt).toBe('2026-12-20T00:00:00.000Z');
    expect(stored?.ruleCount).toBe(300);
    expect(stored?.refs).toHaveLength(300);
    // no in-progress state is left once the last part is in
    expect(stored && 'inProgress' in stored).toBe(false);
    expect(expectOk(await h.methods['snapshot.coverage']({})).automation).toEqual({ importedAt: '2026-12-20T00:00:00.000Z', ruleCount: 300 });
  });

  it('the parts keep the older time while the store still holds a rule from before (an earlier file, or a part not yet sent)', async () => {
    const h = harness();
    h.deps.now = () => new Date('2026-12-18T00:00:00.000Z');
    expectOk(await h.methods['automation.import']({ ruleCount: 1, ruleIds: ['other-file'], refs: [] }));
    await importInParts(h, '2026-12-19T00:00:00.000Z');
    // the rule of the other file is still in the import, so its older time stays
    expect((await h.store.getAutomation())?.importedAt).toBe('2026-12-18T00:00:00.000Z');

    // a re-import that stops after part 1: the old copies of parts 2 and 3 stay, so does the old time
    const h2 = harness();
    await importInParts(h2, '2026-12-19T00:00:00.000Z');
    h2.deps.now = () => new Date('2026-12-20T00:00:00.000Z');
    const parts = planImportBatches(file);
    expectOk(await h2.methods['automation.import']({ ...(parts[0] as (typeof parts)[number]).payload, part: { importId: 'stopped', index: 0, count: parts.length } }));
    expect((await h2.store.getAutomation())?.importedAt).toBe('2026-12-19T00:00:00.000Z');
    // a part out of order (or of another import) is refused: the parts before it are not all held, so nothing is stored
    expectError(await h2.methods['automation.import']({ ...(parts[2] as (typeof parts)[number]).payload, part: { importId: 'stopped', index: 2, count: parts.length } }), 'IMPORT_PARTS_MISSING');
    expect((await h2.store.getAutomation())?.importedAt).toBe('2026-12-19T00:00:00.000Z');
    // a one-call import that replaces every stored rule clears the leftover state and moves the time
    h2.deps.now = () => new Date('2026-12-21T00:00:00.000Z');
    expectOk(await h2.methods['automation.import']({ ruleCount: 300, ruleIds: ids, refs: [] }));
    const stored = await h2.store.getAutomation();
    expect(stored?.importedAt).toBe('2026-12-21T00:00:00.000Z');
    expect(stored && 'inProgress' in stored).toBe(false);
  });

  it('refuses a malformed part with BAD_PAYLOAD', async () => {
    const h = harness();
    for (const part of [{ importId: '', index: 0, count: 2 }, { importId: 'a', index: 2, count: 2 }, { importId: 'a', index: -1, count: 2 }, { importId: 'a', index: 0, count: 0 }, 'x']) {
      expectError(await h.methods['automation.import']({ ruleCount: 0, ruleIds: [], refs: [], part } as never), 'BAD_PAYLOAD');
    }
    expect(await h.store.getAutomation()).toBeNull();
  });
});

describe('a field-scheme change Jira refuses, or one that changes nothing, is refused, not "breaks nothing"', () => {
  const S = FX_FIELD.severity;

  it('removeFromFieldScheme / setRequiredInFieldScheme on Rank (allowedOperations without REMOVE / CHANGE_REQUIRED) is BAD_REQUEST with the page\'s words; the fixture answers the same', async () => {
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    const fx = createFixtureTransport();
    const cases = [
      [{ kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.apps }, schemeRemoveNotAllowedRefusal('Quillbrook Apps field scheme')],
      [{ kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.apps, required: true }, schemeRequiredNotAllowedRefusal('Quillbrook Apps field scheme')],
      [{ kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: false }, schemeRequiredNotAllowedRefusal('Default Field Scheme')],
    ] as const;
    for (const [change, text] of cases) {
      const err = expectError(await h.methods['field.impact']({ fieldId: FX_FIELD.rank, change }), 'BAD_REQUEST');
      expect(err.message).toBe(text);
      const fa = await fx.invoke('field.impact', { fieldId: FX_FIELD.rank, change: change as never });
      expect(fa.ok ? null : fa.error).toEqual(err);
    }
    expect(schemeRemoveNotAllowedRefusal('Quillbrook Apps field scheme')).toBe('Jira does not allow removing this field from field scheme "Quillbrook Apps field scheme".');
    expect(schemeRequiredNotAllowedRefusal('X')).toBe('Jira does not allow changing whether this field is required in field scheme "X".');
  });

  it('a scheme that does not hold the field, a work type the field is not on there, and the requirement the field already has are refused', async () => {
    const h = harness();
    const snap = fixtureSnapshot();
    // Severity in the ITS scheme only for Incident (10049)
    snap.fieldSchemeItems = [...snap.fieldSchemeItems, { schemeId: FX_SCHEME.its, fieldId: S, isRequired: null, workTypeIds: ['10049'], workTypeRequired: [], canRemove: true, canChangeRequired: true }];
    await storeSnapshot(h.store, snap);
    const names = new Map(snap.workTypes.map((w) => [w.id, w.name]));
    const refusals: [unknown, string][] = [
      [{ kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.default }, schemeLacksFieldForRemoveRefusal('Default Field Scheme')],
      [{ kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: true }, schemeLacksFieldRefusal('Default Field Scheme')],
      [{ kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: false }, 'Field scheme "Default Field Scheme" does not hold the field, so there is nothing to make optional.'],
      [
        { kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.its, workTypeIds: ['10050'] },
        `In field scheme "Jira Service Management Field Configuration Scheme for Space ITS" the field is only on ${names.get('10049')}, so nothing changes for ${names.get('10050')}.`,
      ],
      // Severity is required in the APPS scheme
      [{ kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.apps, required: true }, 'The field is already required in field scheme "Quillbrook Apps field scheme", so nothing changes.'],
      [
        { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.apps, required: true, workTypeIds: ['10015'] },
        `The field is already required in field scheme "Quillbrook Apps field scheme" for ${names.get('10015')}, so nothing changes.`,
      ],
      [{ kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.its, required: false }, 'The field is already optional in field scheme "Jira Service Management Field Configuration Scheme for Space ITS", so nothing changes.'],
    ];
    for (const [change, text] of refusals) {
      const err = expectError(await h.methods['field.impact']({ fieldId: S, change }), 'BAD_REQUEST');
      expect(err.message, JSON.stringify(change)).toBe(text);
    }
    expect(schemeLacksFieldForRemoveRefusal('Default Field Scheme')).toBe('Field scheme "Default Field Scheme" does not hold the field, so there is nothing to remove.');
    // the changes that do something still reach the engine, and its report is no all-clear headline from a stop row
    for (const change of [
      { kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.apps },
      { kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.its, workTypeIds: ['10049'] },
      { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.its, required: true },
      { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.apps, required: false },
    ] as const) {
      expect(expectOk(await h.methods['field.impact']({ fieldId: S, change })).change).toEqual(change);
    }
  });

  it('field.valueCount keeps its own answer for a scope already required, and refuses a scheme where Jira forbids the change', async () => {
    const f = fakeFetch(() => ({ status: 200, body: { count: 1 } }));
    const h = harness({ fetch: f.fetch });
    await storeSnapshot(h.store, fixtureSnapshot());
    expect(expectError(await h.methods['field.valueCount']({ fieldId: S, requiredIn: { schemeId: FX_SCHEME.apps } }), 'BAD_REQUEST').message).toBe(NOTHING_NEWLY_REQUIRED);
    expect(expectError(await h.methods['field.valueCount']({ fieldId: FX_FIELD.rank, requiredIn: { schemeId: FX_SCHEME.apps } }), 'BAD_REQUEST').message).toBe(schemeRequiredNotAllowedRefusal('Quillbrook Apps field scheme'));
    expect(f.calls).toHaveLength(0);
  });
});

describe('a read that overlaps the end of a re-crawl never answers a partial snapshot', () => {
  /** A store whose readSnapshot lets a finishing crawl replace the snapshot (setLatest, then delete the old run) mid-read. */
  async function racingHarness(finishes: number) {
    const h = harness();
    const OLD = fixtureSnapshot();
    const NEW = { ...fixtureSnapshot(), runId: 'NEW-1', asOf: '2026-12-20T05:00:00.000Z' };
    await storeSnapshot(h.store, OLD);
    await storeSnapshot(h.store, NEW);
    await h.store.setLatest(OLD.runId, OLD.asOf);
    const real = h.store.readSnapshot.bind(h.store);
    let left = finishes;
    let n = 0;
    h.store.readSnapshot = async (runId?: string) => {
      const latest = await h.store.getLatest();
      if (left > 0 && latest) {
        left--;
        // the crawl finishes between the read of ct:snap:latest and the read of the arrays
        const next = `NEW-${++n}`;
        if (next !== NEW.runId) await storeSnapshot(h.store, { ...NEW, runId: next });
        await h.store.setLatest(next, NEW.asOf);
        await h.store.deleteRunsExcept([next]);
        return real(runId ?? latest.runId);
      }
      return real(runId);
    };
    return { h, OLD, NEW };
  }

  it('field.impact re-reads the new snapshot instead of judging the half-deleted one', async () => {
    const { h } = await racingHarness(1);
    const full = harness();
    await storeSnapshot(full.store, fixtureSnapshot());
    const want = expectOk(await full.methods['field.impact']({ fieldId: FX_FIELD.severity, change: { kind: 'delete' } }));
    const got = expectOk(await h.methods['field.impact']({ fieldId: FX_FIELD.severity, change: { kind: 'delete' } }));
    expect(got.groups).toEqual(want.groups);
    expect(got.asOf).toBe('2026-12-20T05:00:00.000Z');
    expect(expectOk(await h.methods['fields.list']({})).fields.length).toBe(expectOk(await full.methods['fields.list']({})).fields.length);
  });

  it('without the re-check the same race answers a snapshot with arrays missing (what the reported race saw)', async () => {
    const { h, OLD } = await racingHarness(1);
    const partial = await h.store.readSnapshot();
    expect(partial?.runId).toBe(OLD.runId);
    expect(partial?.fields).toEqual([]);
    expect(OLD.fields.length).toBeGreaterThan(0);
  });

  it('a snapshot replaced on every attempt answers SNAPSHOT_CHANGED with a plain message, never a partial report', async () => {
    const { h } = await racingHarness(SNAPSHOT_READ_ATTEMPTS);
    const err = expectError(await h.methods['field.impact']({ fieldId: FX_FIELD.severity, change: { kind: 'delete' } }), 'SNAPSHOT_CHANGED');
    expect(err.message).toBe(ERROR_MESSAGES['SNAPSHOT_CHANGED']);
    expect(err.message).toBe('A crawl replaced the snapshot while it was being read. Try again in a moment.');
  });
});



describe('removeFromScreen for a screen the field is not on is refused, not "breaks nothing"', () => {
  it('Effort points on screen 10062 and Severity on screen 10050 are BAD_REQUEST with a plain sentence; the fixture transport answers the same', async () => {
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    const fx = createFixtureTransport();
    const cases = [
      { fieldId: FX_FIELD.effortPoints, screenId: '10062', text: '"Effort points" is not on screen "Quillbrook incident screen", so there is nothing to remove.' },
      { fieldId: FX_FIELD.severity, screenId: '10050', text: '"Severity" is not on screen "PAPI: Scrum Default Issue Screen", so there is nothing to remove.' },
    ];
    for (const c of cases) {
      const payload = { fieldId: c.fieldId, change: { kind: 'removeFromScreen', screenId: c.screenId } as const };
      const err = expectError(await h.methods['field.impact'](payload), 'BAD_REQUEST');
      expect(err.message).toBe(c.text);
      expect(err.message).toBe(screenLacksFieldRefusal(c.fieldId === FX_FIELD.severity ? 'Severity' : 'Effort points', c.screenId === '10062' ? 'Quillbrook incident screen' : 'PAPI: Scrum Default Issue Screen'));
      const fa = await fx.invoke('field.impact', payload);
      expect(fa.ok ? null : fa.error).toEqual(err);
    }
    // a screen that holds the field is judged as before
    const rep = expectOk(await h.methods['field.impact']({ fieldId: FX_FIELD.severity, change: { kind: 'removeFromScreen', screenId: '10062' } }));
    expect(rep.headline).not.toContain('breaks nothing');
  });

  it('is refused only when the snapshot knows the field\'s screens: not when the screens stage did not finish or the field\'s own list could not be read', () => {
    const change = { kind: 'removeFromScreen', screenId: '10062' } as const;
    expect(() => checkChangeAgainst(fixtureSnapshot(), change, FX_FIELD.effortPoints)).toThrow(/is not on screen/);
    const failed = fixtureSnapshot();
    failed.stages.screens = { ...failed.stages.screens, status: 'failed' };
    expect(() => checkChangeAgainst(failed, change, FX_FIELD.effortPoints)).not.toThrow();
    const unread = fixtureSnapshot();
    unread.stages.screens = { ...unread.stages.screens, warnings: [`screens: 400 on /rest/api/3/field/${FX_FIELD.effortPoints}/screens; the screens of ${FX_FIELD.effortPoints} could not be listed (locked or unsupported field)`] };
    expect(() => checkChangeAgainst(unread, change, FX_FIELD.effortPoints)).not.toThrow();
    // a warning about another field (even one whose id starts the same) does not lift the refusal
    const other = fixtureSnapshot();
    other.stages.screens = { ...other.stages.screens, warnings: ['screens: 400 on /rest/api/3/field/customfield_1011/screens; the screens of customfield_1011 could not be listed (locked or unsupported field)'] };
    expect(() => checkChangeAgainst(other, change, FX_FIELD.effortPoints)).toThrow(/is not on screen/);
    // without the field id, or for a field the snapshot lacks, nothing is known about its screens
    expect(() => checkChangeAgainst(fixtureSnapshot(), change)).not.toThrow();
    expect(() => checkChangeAgainst(fixtureSnapshot(), change, 'customfield_99999')).not.toThrow();
  });
});

describe('every resolver method is for Jira admins only', () => {
  /** What Forge passes: the invoke payload and backendRuntimePayload with the caller's principal and the install. */
  const invoke = (defs: ReturnType<typeof buildResolverDefinitions>, functionKey: string, payload: unknown, accountId?: string, installContext = 'ari:cloud:jira::site/aaaa') =>
    defs({ call: { functionKey, payload: payload as never }, context: {} as never }, { installContext, ...(accountId === undefined ? {} : { principal: { accountId } }) }) as Promise<Answer<unknown>>;

  function permissionFetch(granted: Record<string, string[] | number>) {
    return fakeFetch((path, init) => {
      if (path !== '/rest/api/3/permissions/check') return { status: 404, body: {} };
      expect(init?.method).toBe('POST');
      const body = JSON.parse(String(init?.body)) as { accountId?: string; globalPermissions?: string[] };
      expect(body.globalPermissions).toEqual(['ADMINISTER']);
      const g = body.accountId === undefined ? undefined : granted[body.accountId];
      if (g === undefined) return { status: 404, body: { errorMessages: ['The specified user does not exist.'], errors: {} } };
      if (typeof g === 'number') return { status: g, body: {} };
      return { status: 200, body: { projectPermissions: [], globalPermissions: g } };
    });
  }

  it('a caller without ADMINISTER gets FORBIDDEN from every method, and nothing is read or changed (automation.clear keeps the import, crawl.start queues nothing)', async () => {
    const pf = permissionFetch({ '712020:admin': ['ADMINISTER'], '712020:non-admin-user': [] });
    const h = harness({ fetch: pf.fetch });
    await storeSnapshot(h.store, fixtureSnapshot());
    const before = await h.store.getAutomation();
    expect(before).not.toBeNull();
    const defs = buildResolverDefinitions(h.deps);
    for (const name of METHOD_NAMES) {
      const a = await invoke(defs, name, name === 'field.impact' ? { fieldId: FX_FIELD.severity, change: { kind: 'delete' } } : { fieldId: FX_FIELD.severity });
      expect(a, `${name} with no caller`).toEqual({ ok: false, error: { code: FORBIDDEN, message: 'Only Jira admins can use Config Truth.' } });
      const b = await invoke(defs, name, {}, '712020:non-admin-user');
      expect(b, `${name} as a non-admin`).toEqual({ ok: false, error: { code: FORBIDDEN, message: ERROR_MESSAGES[FORBIDDEN] } });
    }
    expect(await h.store.getAutomation()).toEqual(before);
    expect(h.enqueued).toEqual([]);
    // the call without a caller never asked Jira (asked without an accountId, Jira answers for the app user, an admin)
    const checks = pf.calls.filter((c) => c.path === '/rest/api/3/permissions/check').map((c) => (JSON.parse(String(c.init?.body)) as { accountId?: string }).accountId);
    expect(checks.every((id) => id === '712020:non-admin-user')).toBe(true);
    // an unknown account (Jira answers 404) is FORBIDDEN too
    expect(await invoke(defs, 'fields.list', {}, '712020:nobody')).toEqual({ ok: false, error: { code: FORBIDDEN, message: ERROR_MESSAGES[FORBIDDEN] } });
  });

  it('a Jira admin gets the answers; the check goes through the Jira seam as POST /rest/api/3/permissions/check, once for every call', async () => {
    const pf = permissionFetch({ '712020:admin': ['ADMINISTER'] });
    const h = harness({ fetch: pf.fetch });
    await storeSnapshot(h.store, fixtureSnapshot());
    const defs = buildResolverDefinitions(h.deps);
    const [list, info, cov] = await Promise.all([invoke(defs, 'fields.list', {}, '712020:admin'), invoke(defs, 'site.info', {}, '712020:admin'), invoke(defs, 'snapshot.coverage', {}, '712020:admin')]);
    expect(list.ok && info.ok && cov.ok).toBe(true);
    // each call is its own invocation: no answer is kept between them
    expect(pf.calls.filter((c) => c.path === '/rest/api/3/permissions/check')).toHaveLength(3);
    expect(expectOk(await invoke(defs, 'automation.clear', {}, '712020:admin'))).toEqual({ cleared: true });
    expect(await h.store.getAutomation()).toBeNull();
  });

  it('no admin answer is kept between calls: a refusal, a grant and a grant taken away each count from the next call; a failed check says so (ADMIN_CHECK_FAILED)', async () => {
    const answers: (boolean | Error)[] = [];
    const asked: string[] = [];
    const check = async (accountId: string) => {
      asked.push(accountId);
      const a = answers.shift();
      if (a instanceof Error) throw a;
      return a ?? false;
    };
    const h = harness();
    const defs = buildResolverDefinitions({ ...h.deps, isJiraAdmin: check });
    answers.push(false, true, true);
    expect(await invoke(defs, 'crawl.status', {}, 'u1')).toMatchObject({ ok: false, error: { code: FORBIDDEN } });
    // made admin a moment later: the next call asks again and passes
    expect((await invoke(defs, 'crawl.status', {}, 'u1')).ok).toBe(true);
    expect((await invoke(defs, 'crawl.status', {}, 'u1')).ok).toBe(true);
    expect(asked).toEqual(['u1', 'u1', 'u1']);
    // the admin right taken away: the very next call is refused, never passed on an earlier grant
    answers.push(false);
    expect(await invoke(defs, 'crawl.status', {}, 'u1')).toMatchObject({ ok: false, error: { code: FORBIDDEN } });
    // another site asks for itself
    answers.push(false);
    expect(await invoke(defs, 'crawl.status', {}, 'u1', 'ari:cloud:jira::site/bbbb')).toMatchObject({ ok: false, error: { code: FORBIDDEN } });
    expect(asked).toHaveLength(5);
    // Jira does not answer the check: not a refusal of the user, and not a pass
    const pf = permissionFetch({ u2: 429 });
    const failing = buildResolverDefinitions(harness({ fetch: pf.fetch }).deps);
    const err = await invoke(failing, 'fields.list', {}, 'u2');
    expect(err).toEqual({ ok: false, error: { code: ADMIN_CHECK_FAILED, message: 'Config Truth could not check that you are a Jira admin: Jira answered 429 to the permission check. Try again in a moment.' } });
    answers.push(new Error('boom'));
    expect(await invoke(defs, 'crawl.status', {}, 'u3')).toEqual({ ok: false, error: { code: ADMIN_CHECK_FAILED, message: ERROR_MESSAGES[ADMIN_CHECK_FAILED] } });
  });

  it('jiraAdminCheck reads Jira\'s answer: ADMINISTER granted, [] or 404 is false, a body without the list throws ADMIN_CHECK_FAILED', async () => {
    const answer = (status: number, body: unknown) => fakeFetch(() => ({ status, body })).fetch;
    expect(await jiraAdminCheck(answer(200, { globalPermissions: ['ADMINISTER'], projectPermissions: [] }))('a')).toBe(true);
    expect(await jiraAdminCheck(answer(200, { globalPermissions: [], projectPermissions: [] }))('a')).toBe(false);
    expect(await jiraAdminCheck(answer(404, { errorMessages: ['The specified user does not exist.'] }))('a')).toBe(false);
    expect(await jiraAdminCheck(answer(200, {}))('')).toBe(false);
    await expect(jiraAdminCheck(answer(200, { projectPermissions: [] }))('a')).rejects.toMatchObject({ code: ADMIN_CHECK_FAILED });
    await expect(jiraAdminCheck(answer(200, 'not json'))('a')).rejects.toMatchObject({ code: ADMIN_CHECK_FAILED });
    await expect(jiraAdminCheck(answer(503, {}))('a')).rejects.toMatchObject({ code: ADMIN_CHECK_FAILED });
  });

  it('src/index.ts builds the definitions without stubbing the check, so Forge always asks Jira', () => {
    const src = readFileSync(fileURLToPath(new URL('../src/index.ts', import.meta.url)), 'utf8');
    expect(src).toContain('buildResolverDefinitions({');
    expect(src).not.toMatch(/isJiraAdmin/);
    // forge lint: no call written fetch('<path>' in src/
    for (const f of ['../src/resolver.ts', '../src/resolver-deps.ts']) expect(readFileSync(fileURLToPath(new URL(f, import.meta.url)), 'utf8')).not.toMatch(/(^|[^A-Za-z0-9_])fetch\(\s*['"`]/m);
  });
});

describe('field.valueCount shows no count for JQL Jira cannot use on the field', () => {
  // the test site, 21 Dec 2026 (read-only): the strict check refuses these, and search/approximate-count answers 200 with count 0
  const RANK_IS_NOT = "The operator 'is not' is not supported by the 'cf[10019]' field.";
  const SLA_IS_NOT = "The operator 'is not' can not be used on SLAs.";

  it('valueCount on Rank answers count null with the check\'s error, and never shows the 0 search counts', async () => {
    const f = countingJira({ status: 200, body: { count: 0 } }, [RANK_IS_NOT]);
    const h = harness({ fetch: f.fetch });
    const v = expectOk(await h.methods['field.valueCount']({ fieldId: 'customfield_10019' }));
    expect(v).toEqual({ count: null, approximate: true, jql: 'cf[10019] is not EMPTY', note: `Jira cannot count this field's values with JQL: ${RANK_IS_NOT}` });
    // the count is not asked for at all
    expect(f.calls.map((c) => c.path)).toEqual(['/rest/api/3/jql/parse?validation=strict']);
    const sla = expectOk(await harness({ fetch: countingJira({ status: 200, body: { count: 0 } }, [SLA_IS_NOT]).fetch }).methods['field.valueCount']({ fieldId: 'customfield_10070' }));
    expect(sla.count).toBeNull();
    expect(sla.note).toBe(`Jira cannot count this field's values with JQL: ${SLA_IS_NOT}`);
  });

  it('valueCount with requiredIn applies the same check to the "without a value" JQL', async () => {
    const isErr = "The operator 'is' is not supported by the 'cf[10114]' field.";
    const f = countingJira({ status: 200, body: { count: 0 } }, (q) => (/ is EMPTY$/.test(q) ? [isErr] : []));
    const h = harness({ fetch: f.fetch });
    await storeSnapshot(h.store, fixtureSnapshot());
    const v = expectOk(await h.methods['field.valueCount']({ fieldId: FX_FIELD.severity, requiredIn: { schemeId: FX_SCHEME.its } }));
    expect(v).toEqual({ count: null, approximate: true, jql: 'project in (ITS) AND cf[10114] is EMPTY', note: `Jira cannot count this field's values with JQL: ${isErr}` });
    expect(f.calls).toHaveLength(1);
  });

  it('valueCount names the operator error when the check gives several (Approvals)', async () => {
    const errs = ['Unknown Approval function. Please use one of the supported functions: pending()', "The operator 'is not' is not supported by the 'cf[10025]' field."];
    const v = expectOk(await harness({ fetch: countingJira({ status: 200, body: { count: 0 } }, errs).fetch }).methods['field.valueCount']({ fieldId: 'customfield_10025' }));
    expect(v.note).toBe(`Jira cannot count this field's values with JQL: ${errs[1]}`);
  });

  it('valueCount shows no count when the JQL check fails or answers an unknown shape', async () => {
    const count = { status: 200, body: { count: 0 } };
    const limited = expectOk(await harness({ fetch: countingJira(count, { status: 429, body: '' }).fetch }).methods['field.valueCount']({ fieldId: 'customfield_10031' }));
    expect(limited).toMatchObject({ count: null, note: 'Jira rate-limited the JQL check (429). Try again in a moment.' });
    const refused = expectOk(await harness({ fetch: countingJira(count, { status: 500, body: '' }).fetch }).methods['field.valueCount']({ fieldId: 'customfield_10031' }));
    expect(refused).toMatchObject({ count: null, note: 'Jira answered 500 to the JQL check, so no count is shown. Try again in a moment.' });
    for (const body of ['not json', { queries: [] }, { queries: [{ query: 'x', errors: 'bad' }] }, { count: 3 }]) {
      const odd = expectOk(await harness({ fetch: countingJira(count, { status: 200, body }).fetch }).methods['field.valueCount']({ fieldId: 'customfield_10031' }));
      expect(odd, JSON.stringify(body)).toMatchObject({ count: null, note: 'Jira answered the JQL check without a result, so no count is shown.' });
    }
    // a clean check still counts, 0 included
    const zero = expectOk(await harness({ fetch: countingJira(count).fetch }).methods['field.valueCount']({ fieldId: 'customfield_10117' }));
    expect(zero).toMatchObject({ count: 0, note: VALUE_COUNT_APPROXIMATE_NOTE });
  });

  it('jqlCheckErrorsOf reads the parse answer; unsupportedJqlNote prefers the operator error', () => {
    expect(jqlCheckErrorsOf({ queries: [{ query: 'a', structure: [] }] })).toEqual([]);
    expect(jqlCheckErrorsOf({ queries: [{ query: 'a', errors: ['x', ''] }] })).toEqual(['x']);
    expect(jqlCheckErrorsOf(null)).toBeNull();
    expect(jqlCheckErrorsOf({ queries: ['a'] })).toBeNull();
    expect(unsupportedJqlNote(['Field \'cf[10003]\' is not searchable.'])).toBe("Jira cannot count this field's values with JQL: Field 'cf[10003]' is not searchable.");
    expect(unsupportedJqlNote([])).toBe('Jira rejected the JQL, so no count is shown.');
  });

  it('the fixture preview and the resolver give the same Rank answer (the fixture applies the resolver\'s rule)', async () => {
    const tr = createFixtureTransport();
    for (const fieldId of [FX_FIELD.rank, FX_FIELD.severity, FX_FIELD.effortPoints]) {
      const fixture = await tr.invoke('field.valueCount', { fieldId });
      const count = FIXTURE_VALUE_COUNTS[fieldId];
      const live = await harness({ fetch: countingJira({ status: 200, body: { count: count ?? 0 } }, (q) => fixtureJqlCheckErrors(q)).fetch }).methods['field.valueCount']({ fieldId });
      if (!fixture.ok || !live.ok) throw new Error('expected ok');
      expect(fixture.value.count, fieldId).toBe(live.value.count);
      expect(fixture.value.jql, fieldId).toBe(live.value.jql);
      if (live.value.count === null) expect(fixture.value.note, fieldId).toBe(live.value.note);
    }
    const rank = await tr.invoke('field.valueCount', { fieldId: FX_FIELD.rank });
    expect(rank.ok && rank.value).toEqual({ count: null, approximate: true, jql: 'cf[10019] is not EMPTY', note: `Jira cannot count this field's values with JQL: ${RANK_IS_NOT}` });
  });
});

describe('a field-scheme change may name only work types the field is on in that scheme', () => {
  it('Story Points in the Default scheme (Epic and Story only): naming Epic and Task is BAD_REQUEST, for both changes and field.valueCount; the fixture answers the same', async () => {
    const h = harness();
    const snap = fixtureSnapshot();
    await storeSnapshot(h.store, snap);
    const fx = createFixtureTransport();
    const names = new Map(snap.workTypes.map((w) => [w.id, w.name]));
    const text = `In field scheme "Default Field Scheme" the field is only on ${names.get('10000')} and ${names.get('10014')}, so the change cannot name ${names.get('10012')}.`;
    for (const change of [
      { kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.default, workTypeIds: ['10000', '10012'] },
      { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: true, workTypeIds: ['10000', '10012'] },
    ] as const) {
      const err = expectError(await h.methods['field.impact']({ fieldId: FX_FIELD.storyPoints, change }), 'BAD_REQUEST');
      expect(err.message, change.kind).toBe(text);
      const fa = await fx.invoke('field.impact', { fieldId: FX_FIELD.storyPoints, change: change as never });
      expect(fa.ok ? null : fa.error).toEqual(err);
    }
    const f = fakeFetch(() => ({ status: 200, body: { count: 1 } }));
    const hv = harness({ fetch: f.fetch });
    await storeSnapshot(hv.store, snap);
    expect(expectError(await hv.methods['field.valueCount']({ fieldId: FX_FIELD.storyPoints, requiredIn: { schemeId: FX_SCHEME.default, workTypeIds: ['10000', '10012'] } }), 'BAD_REQUEST').message).toBe(text);
    expect(f.calls).toHaveLength(0);
    // the work types the field is on still reach the engine, and its headline names only them
    for (const change of [
      { kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.default, workTypeIds: ['10000'] },
      { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: true, workTypeIds: ['10000', '10014'] },
    ] as const) {
      const report = expectOk(await h.methods['field.impact']({ fieldId: FX_FIELD.storyPoints, change }));
      expect(report.headline, change.kind).not.toContain(names.get('10012') ?? '10012');
    }
  });
});

describe('a Forge storage rate limit is a plain answer, not INTERNAL', () => {
  it('a KVS 429 (ForgeKvsAPIError shape) or a TOO_MANY_REQUESTS code answers STORAGE_BUSY with plain words', async () => {
    const kvs429 = Object.assign(new Error('Too many requests'), { code: 'TOO_MANY_REQUESTS', responseDetails: { status: 429, statusText: 'Too Many Requests' } });
    const status429 = Object.assign(new Error('Unexpected error in Forge KVS API'), { code: 'UNKNOWN_ERROR', responseDetails: { status: 429 } });
    for (const err of [kvs429, status429]) {
      expect(toAnswerError(err)).toEqual({ code: 'STORAGE_BUSY', message: ERROR_MESSAGES['STORAGE_BUSY'] });
    }
    expect(ERROR_MESSAGES['STORAGE_BUSY']).toBe("Forge refused the app's storage call: the app used up its storage calls for this minute. Wait a minute and try again.");
    // a 500 from storage is not a rate limit
    expect(toAnswerError(Object.assign(new Error('boom'), { responseDetails: { status: 500 } })).code).toBe('INTERNAL');

    // automation.import whose store write is refused for the rate limit: the page gets STORAGE_BUSY
    const h = harness();
    await storeSnapshot(h.store, fixtureSnapshot());
    h.store.setAutomation = async () => {
      throw kvs429;
    };
    const ref = { ruleId: 'r1', ruleName: 'Escalate', state: 'ENABLED', componentKind: 'CONDITION', componentType: 'jira.issue.condition', fieldId: FX_FIELD.severity, form: 'ID', asWritten: FX_FIELD.severity, path: 'components[0]', projectIds: [] };
    const answer = await h.methods['automation.import']({ ruleCount: 1, ruleIds: ['r1'], refs: [ref] } as never);
    expect(answer).toEqual({ ok: false, error: { code: 'STORAGE_BUSY', message: ERROR_MESSAGES['STORAGE_BUSY'] } });
  });
});

// A refused or killed automation.import must not leave a torn import. The atomic swap of the
// stored import is the store's (src/store/snapshot-store.ts); the resolver's part is the merge: whatever a cut-off write
// left, the import the page then asks for stores each reference once, so the retry gives the import it would have given.
describe('an automation import retried after a refused storage write', () => {
  const refsFor = (from: number, to: number, tag: string) => {
    const ruleIds: string[] = [];
    const refs: AutomationRef[] = [];
    for (let i = from; i <= to; i++) {
      const ruleId = `rule-${String(i).padStart(4, '0')}`;
      ruleIds.push(ruleId);
      for (let j = 0; j < 10; j++) {
        refs.push({
          ruleId, ruleName: `Rule ${i} ${tag}`, state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.edit', fieldId: `customfield_${10100 + j}`,
          form: 'ID', asWritten: `customfield_${10100 + j}`, path: `components[${j}].value.operations[0].field.value.padding-padding-padding-padding`, projectIds: ['10036'],
        });
      }
    }
    return { ruleCount: ruleIds.length, ruleIds, refs };
  };
  const placeKey = (r: AutomationRef) => `${r.ruleId}|${r.fieldId}|${r.path}`;

  it('a 429 on the third chunk write answers STORAGE_BUSY; sending the same file again stores every reference exactly once', async () => {
    const inner = memoryKvs();
    let refuse: ((key: string) => boolean) | null = null;
    const kvs = {
      ...inner,
      async set(key: string, value: unknown) {
        if (refuse?.(key)) throw Object.assign(new Error('Too many requests'), { code: 'TOO_MANY_REQUESTS', responseDetails: { status: 429 } });
        await inner.set(key, value);
      },
    };
    const store = new SnapshotStore(kvs);
    const methods = buildResolverMethods({ ...harness().deps, store });
    const a = refsFor(1, 300, 'v1');
    expectOk(await methods['automation.import'](a));
    expect((await store.getAutomation())?.refs).toHaveLength(3000);

    // file B re-exports rules 1..50 with changed references; the third write of a chunk or part of the import is refused
    const b = refsFor(1, 50, 'v2');
    let writes = 0;
    refuse = (key) => key.startsWith('ct:auto:import:') && key !== 'ct:auto:import:ids' && ++writes === 3;
    expectError(await methods['automation.import'](b), 'STORAGE_BUSY');
    refuse = null;

    // the page says "wait a minute and try again": the same file again
    expectOk(await methods['automation.import'](b));
    const after = (await store.getAutomation())!;
    const keys = after.refs.map(placeKey);
    expect(new Set(keys).size).toBe(keys.length);
    expect(after.refs).toHaveLength(3000);
    const expected = [...a.refs.filter((r) => Number(r.ruleId.slice(5)) > 50), ...b.refs];
    expect(new Set(keys)).toEqual(new Set(expected.map(placeKey)));
    // rules 1..50 carry B's references only
    expect(after.refs.filter((r) => Number(r.ruleId.slice(5)) <= 50).every((r) => r.ruleName.endsWith('v2'))).toBe(true);
    expect(new Set(after.ruleIds).size).toBe(300);
    expect(after.ruleCount).toBe(300);
  });

  it('mergeAutomationImport keeps one reference per rule, field and path when the stored import holds one twice', () => {
    const r = (ruleId: string, fieldId: string, path: string): AutomationRef => ({ ruleId, ruleName: ruleId, state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.edit', fieldId, form: 'ID', asWritten: fieldId, path, projectIds: [] });
    const torn = { importedAt: '2026-12-20T01:00:00.000Z', ruleCount: 2, ruleIds: ['A', 'B'], refs: [r('A', 'customfield_1', 'p0'), r('A', 'customfield_1', 'p0'), r('A', 'customfield_1', 'p1'), r('B', 'customfield_2', 'p0'), r('B', 'customfield_2', 'p0')] };
    const merged = mergeAutomationImport(torn, { ruleCount: 1, ruleIds: ['B'], refs: [r('B', 'customfield_3', 'p0')] }, '2026-12-20T02:00:00.000Z');
    expect(merged.refs).toEqual([r('A', 'customfield_1', 'p0'), r('A', 'customfield_1', 'p1'), r('B', 'customfield_3', 'p0')]);
    // the same field at two places in one rule is two references
    expect(mergeAutomationImport(null, { ruleCount: 1, ruleIds: ['A'], refs: [r('A', 'customfield_1', 'p0'), r('A', 'customfield_1', 'p1')] }, 'now').refs).toHaveLength(2);
  });
});

// A requirement change that names work types whose requirement already matches next to ones it
// flips is refused, naming them (the engine's headline and FS-01 row would name every work type sent as changing).
// field.valueCount's requiredIn goes through the same check.
describe('requirement changes that name work types already at the asked requirement', () => {
  /** Story Points in the Default scheme: required for Epic (10000), optional for Story (10014) */
  function mixedSnapshot(): Snapshot {
    const snap = fixtureSnapshot();
    snap.fieldSchemeItems = snap.fieldSchemeItems.map((it) =>
      it.fieldId === FX_FIELD.storyPoints && it.schemeId === FX_SCHEME.default
        ? { ...it, isRequired: null, workTypeRequired: [{ workTypeId: '10000', isRequired: true }, { workTypeId: '10014', isRequired: false }] }
        : it,
    );
    return snap;
  }

  it('field.impact refuses a mixed list (BAD_REQUEST, naming the work types that do not change); each flipping list alone is judged', async () => {
    const h = harness();
    const snap = mixedSnapshot();
    await storeSnapshot(h.store, snap);
    const names = new Map(snap.workTypes.map((w) => [w.id, w.name]));
    const sp = FX_FIELD.storyPoints;
    const fx = createFixtureTransport();
    fx.backend.snapshot = mixedSnapshot();
    const cases: [unknown, string][] = [
      [
        { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: true, workTypeIds: ['10000', '10014'] },
        `In field scheme "Default Field Scheme" the field is already required for ${names.get('10000')}, so the change cannot name it.`,
      ],
      [
        { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: false, workTypeIds: ['10014', '10000'] },
        `In field scheme "Default Field Scheme" the field is already optional for ${names.get('10014')}, so the change cannot name it.`,
      ],
    ];
    for (const [change, text] of cases) {
      const err = expectError(await h.methods['field.impact']({ fieldId: sp, change }), 'BAD_REQUEST');
      expect(err.message, JSON.stringify(change)).toBe(text);
      // the page's fixture transport runs the same check
      const fa = await fx.invoke('field.impact', { fieldId: sp, change: change as never });
      expect(fa.ok ? null : fa.error).toEqual(err);
    }
    // the work types each change flips are judged, and the headline names only them
    const required = expectOk(await h.methods['field.impact']({ fieldId: sp, change: { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: true, workTypeIds: ['10014'] } }));
    // the part after " for " (the field's own name holds "Story")
    expect(required.headline.split(' for ')[1]).not.toContain(names.get('10000'));
    expect(required.headline.split(' for ')[1]).toContain(names.get('10014'));
    const optional = expectOk(await h.methods['field.impact']({ fieldId: sp, change: { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: false, workTypeIds: ['10000'] } }));
    expect(optional.headline.split(' for ')[1]).not.toContain(names.get('10014'));
    expect(optional.headline.split(' for ')[1]).toContain(names.get('10000'));
    // every named work type already at the asked requirement keeps its own refusal
    expect(expectError(await h.methods['field.impact']({ fieldId: sp, change: { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: true, workTypeIds: ['10000'] } }), 'BAD_REQUEST').message).toBe(
      `The field is already required in field scheme "Default Field Scheme" for ${names.get('10000')}, so nothing changes.`,
    );
    // no work type named: the scheme-wide change is judged (it changes Story)
    expectOk(await h.methods['field.impact']({ fieldId: sp, change: { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: true } }));
  });

  it('field.valueCount with requiredIn refuses the same mixed list before any Jira call', async () => {
    const f = fakeFetch(() => ({ status: 200, body: { count: 1 } }));
    const h = harness({ fetch: f.fetch });
    const snap = mixedSnapshot();
    await storeSnapshot(h.store, snap);
    const names = new Map(snap.workTypes.map((w) => [w.id, w.name]));
    const err = expectError(await h.methods['field.valueCount']({ fieldId: FX_FIELD.storyPoints, requiredIn: { schemeId: FX_SCHEME.default, workTypeIds: ['10000', '10014'] } }), 'BAD_REQUEST');
    expect(err.message).toBe(`In field scheme "Default Field Scheme" the field is already required for ${names.get('10000')}, so the change cannot name it.`);
    expect(f.calls).toHaveLength(0);
    // a scope already required keeps field.valueCount's own answer (allowSameRequirement)
    expect(expectError(await h.methods['field.valueCount']({ fieldId: FX_FIELD.storyPoints, requiredIn: { schemeId: FX_SCHEME.default, workTypeIds: ['10000'] } }), 'BAD_REQUEST').message).toBe(NOTHING_NEWLY_REQUIRED);
  });
});

// A count Jira did not give because of a rate limit or a server error says "Try again in a
// moment." (the page shows Try again next to it); a refusal does not.
describe('field.valueCount notes that ask to try again', () => {
  it('429 and 5xx notes end with VALUE_COUNT_RETRY, from the check and from the count; 400, 401, 403 and 404 do not', async () => {
    const ok = { status: 200, body: { count: 0 } };
    const run = async (count: { status: number; body: unknown }, check?: { status: number; body: unknown }) =>
      expectOk(await harness({ fetch: countingJira(count, check ?? []).fetch }).methods['field.valueCount']({ fieldId: 'customfield_10031' })).note;
    expect(await run(ok, { status: 429, body: '' })).toBe('Jira rate-limited the JQL check (429). Try again in a moment.');
    expect(await run(ok, { status: 503, body: '' })).toBe('Jira answered 503 to the JQL check, so no count is shown. Try again in a moment.');
    expect(await run(ok, { status: 403, body: '' })).toBe('Jira answered 403 to the JQL check, so no count is shown.');
    expect(await run({ status: 429, body: '' })).toBe('Jira rate-limited the count (429). Try again in a moment.');
    expect(await run({ status: 502, body: '' })).toBe('Jira answered 502 to the count request. Try again in a moment.');
    expect(await run({ status: 400, body: '' })).toBe('Jira rejected the JQL (400); the field may not be searchable.');
    expect(await run({ status: 404, body: '' })).toBe('Jira answered 404 to the count request.');
    for (const s of [429, 500, 503]) {
      expect(valueCountNoteAsksRetry(valueCountStatusNote('check', s))).toBe(true);
      expect(valueCountNoteAsksRetry(valueCountStatusNote('count', s))).toBe(true);
    }
    for (const s of [400, 401, 403, 404]) {
      expect(valueCountNoteAsksRetry(valueCountStatusNote('check', s))).toBe(false);
      expect(valueCountNoteAsksRetry(valueCountStatusNote('count', s))).toBe(false);
    }
    expect(VALUE_COUNT_RETRY).toBe('Try again in a moment.');
    expect(valueCountNoteAsksRetry(unsupportedJqlNote(["The operator 'is not' is not supported by the 'cf[10019]' field."]))).toBe(false);
    expect(valueCountNoteAsksRetry(null)).toBe(false);
  });
});

describe('field.options says how many live projects the snapshot holds', () => {
  it('r7.2 liveProjectCount is the snapshot\'s project count, so the page can say "all projects" for a scheme every project uses', async () => {
    const h = harness();
    const snap = fixtureSnapshot();
    await storeSnapshot(h.store, snap);
    const a = expectOk(await h.methods['field.options']({ fieldId: FX_FIELD.targetReleaseDate })) as FieldOptionsAnswer;
    expect(a.liveProjectCount).toBe(snap.projects.length);
    expect(a.liveProjectCount).toBe(4);
    // every scheme key is a live project key, so a scheme with liveProjectCount keys has every project
    for (const s of a.fieldSchemes) expect(s.projectKeys.length).toBeLessThanOrEqual(a.liveProjectCount ?? 0);
  });
});

describe('field.options lists the live projects\' keys', () => {
  it('r7.3 liveProjectKeys is every live project key, sorted, so a report row reaching all of them can say "all projects"', async () => {
    const h = harness();
    const snap = fixtureSnapshot();
    await storeSnapshot(h.store, snap);
    const a = expectOk(await h.methods['field.options']({ fieldId: FX_FIELD.targetReleaseDate })) as FieldOptionsAnswer;
    expect(a.liveProjectKeys).toEqual(snap.projects.map((p) => p.key).sort());
    expect(a.liveProjectKeys).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    expect(a.liveProjectKeys?.length).toBe(a.liveProjectCount);
    // the snapshot's own Delete report for the field: the rows that reach every project hold every one of these keys
    const r = expectOk(await h.methods['field.impact']({ fieldId: FX_FIELD.targetReleaseDate, change: { kind: 'delete' } })) as { groups: { items: { projectKeys: string[] }[] }[] };
    const every = r.groups.flatMap((g) => g.items).filter((it) => (a.liveProjectKeys ?? []).every((k) => it.projectKeys.includes(k)));
    expect(every.length).toBeGreaterThan(0);
  });
});

// ---------- hide and narrowContext checked against the snapshot ----------

describe('field-configuration sites: hide and narrowContext that change nothing, or name projects the field does not reach, are refused', () => {
  async function fieldConfigHarness(edit?: (s: Snapshot) => void) {
    const h = harness();
    const snap = quillbrookSnapshot();
    edit?.(snap);
    await storeSnapshot(h.store, snap);
    const impact = (fieldId: string, change: unknown) => h.methods['field.impact']({ fieldId, change });
    return { h, snap, impact };
  }

  it('hide in a field configuration that already hides the field is BAD_REQUEST with a plain sentence; another configuration is judged (Due by)', async () => {
    const { impact } = await fieldConfigHarness();
    const err = expectError(await impact(F.dueBy, { kind: 'hide', configId: CONFIG.itsIncident }), 'BAD_REQUEST');
    expect(err.message).toBe(configHidesFieldRefusal('ITS incident fields'));
    expect(err.message).toBe('Field configuration "ITS incident fields" already hides the field, so nothing changes.');
    // Severity has a global context, so the configuration APPS uses is one where hiding it changes something
    expect(expectOk(await impact(F.severity, { kind: 'hide', configId: CONFIG.defaultConfig })).change).toEqual({ kind: 'hide', configId: CONFIG.defaultConfig });
    // a configuration that requires the field (not hides it) is judged as before
    expect(expectOk(await impact(F.severity, { kind: 'hide', configId: CONFIG.itsIncident })).change).toEqual({ kind: 'hide', configId: CONFIG.itsIncident });
  });

  it('narrowContext keeping every project a non-global context reaches is BAD_REQUEST; keeping fewer, or none, is judged; a global context kept everywhere is judged', async () => {
    const { impact } = await fieldConfigHarness();
    // Customer impact: one context for ITS and APPS
    const all = expectError(await impact(F.customerImpact, { kind: 'narrowContext', keepProjectIds: [P.ITS, P.APPS] }), 'BAD_REQUEST');
    expect(all.message).toBe('"Customer impact" is available only in ITS and APPS today, so keeping every one of them changes nothing.');
    expect(expectOk(await impact(F.customerImpact, { kind: 'narrowContext', keepProjectIds: [P.ITS] })).change).toEqual({ kind: 'narrowContext', keepProjectIds: [P.ITS] });
    expect(expectOk(await impact(F.customerImpact, { kind: 'narrowContext', keepProjectIds: [] })).change).toEqual({ kind: 'narrowContext', keepProjectIds: [] });
    // Due by: one context for ITS only
    expect(expectError(await impact(F.dueBy, { kind: 'narrowContext', keepProjectIds: [P.ITS] }), 'BAD_REQUEST').message).toBe('"Due by" is available only in ITS today, so keeping that project changes nothing.');
    // Severity has a global context: keeping every project makes it a context for those projects only, a change
    // (every company-managed project: PDASH is team-managed, and a global context does not reach it)
    const every = [P.ITS, P.APPS, P.PAPI];
    expect(expectOk(await impact(F.severity, { kind: 'narrowContext', keepProjectIds: every })).change).toEqual({ kind: 'narrowContext', keepProjectIds: every });
    expect(expectError(await impact(F.severity, { kind: 'narrowContext', keepProjectIds: [...every, P.PDASH] }), 'BAD_REQUEST').message).toBe(
      '"Severity" does not reach project PDASH today, so keeping it is not a narrowing. Pick from the projects listed for the field.',
    );
  });

  it('a global context reaches a team-managed project only when a context lists it, as the engine counts it', async () => {
    const { h, impact } = await fieldConfigHarness((s) => {
      s.contexts.push({ id: '19999', fieldId: F.severity, name: 'Severity for PDASH', isGlobalContext: false, isAnyIssueType: true, projectIds: [P.PDASH], issueTypeIds: [] });
    });
    expect(expectOk(await h.methods['field.options']({ fieldId: F.severity })).projects.map((p) => p.key)).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    const every = [P.ITS, P.APPS, P.PAPI, P.PDASH];
    expect(expectOk(await impact(F.severity, { kind: 'narrowContext', keepProjectIds: every })).change).toEqual({ kind: 'narrowContext', keepProjectIds: every });
  });

  it('narrowContext naming a project the snapshot does not hold, or one the field does not reach, is BAD_REQUEST; a project named twice is kept once', async () => {
    const { impact } = await fieldConfigHarness();
    expect(expectError(await impact(F.customerImpact, { kind: 'narrowContext', keepProjectIds: ['99999'] }), 'BAD_REQUEST').message).toBe(
      'Project 99999 is not in the snapshot. Pick from the projects listed for the field, or run a new crawl.',
    );
    expect(expectError(await impact(F.customerImpact, { kind: 'narrowContext', keepProjectIds: [P.ITS, '99998', '99999'] }), 'BAD_REQUEST').message).toBe(
      'Projects 99998 and 99999 are not in the snapshot. Pick from the projects listed for the field, or run a new crawl.',
    );
    expect(expectError(await impact(F.customerImpact, { kind: 'narrowContext', keepProjectIds: [P.PAPI, P.PDASH] }), 'BAD_REQUEST').message).toBe(
      '"Customer impact" does not reach projects PAPI and PDASH today, so keeping them is not a narrowing. Pick from the projects listed for the field.',
    );
    expect(expectError(await impact(F.customerImpact, { kind: 'narrowContext', keepProjectIds: [P.ITS, P.PAPI] }), 'BAD_REQUEST').message).toBe(
      '"Customer impact" does not reach project PAPI today, so keeping it is not a narrowing. Pick from the projects listed for the field.',
    );
    const twice = expectOk(await impact(F.customerImpact, { kind: 'narrowContext', keepProjectIds: [P.ITS, P.ITS] }));
    expect(twice.change).toEqual({ kind: 'narrowContext', keepProjectIds: [P.ITS] });
    expect(twice.headline).not.toMatch(/ITS, ITS/);
    expect(parseChange({ kind: 'narrowContext', keepProjectIds: ['1', '1', '2'] })).toEqual({ kind: 'narrowContext', keepProjectIds: ['1', '2'] });
  });

  it('a field no context of which reaches a live project has nothing to restrict (BAD_REQUEST); one whose contexts list only projects the snapshot lacks loses the field there when none is kept', async () => {
    const { impact } = await fieldConfigHarness((s) => {
      for (const c of s.contexts) if (c.fieldId === F.dueBy) c.projectIds = [];
    });
    expect(expectError(await impact(F.dueBy, { kind: 'narrowContext', keepProjectIds: [] }), 'BAD_REQUEST').message).toBe(
      'No context of "Due by" reaches a project in the snapshot, so there is nothing to restrict.',
    );
    // an id the project list lacks (archived, deleted, or not browsable by the app): keeping none removes the field there
    const unseen = await fieldConfigHarness((s) => {
      for (const c of s.contexts) if (c.fieldId === F.dueBy) c.projectIds = ['424242'];
    });
    const report = expectOk(await unseen.impact(F.dueBy, { kind: 'narrowContext', keepProjectIds: [] }));
    expect(report.change).toEqual({ kind: 'narrowContext', keepProjectIds: [] });
    expect(report.groups.flatMap((g) => g.items).some((i) => i.projectKeys.includes('424242'))).toBe(true);
  });

  it('when the snapshot does not hold every context of the field, only unknown project ids are refused: the reach is not judged', async () => {
    const { impact } = await fieldConfigHarness((s) => {
      s.stages.contexts.warnings = [`contexts: 500 on /rest/api/3/field/${F.customerImpact}/context of ${F.customerImpact}; its contexts were not read`];
    });
    expect(expectOk(await impact(F.customerImpact, { kind: 'narrowContext', keepProjectIds: [P.PAPI] })).change).toEqual({ kind: 'narrowContext', keepProjectIds: [P.PAPI] });
    expect(expectOk(await impact(F.customerImpact, { kind: 'narrowContext', keepProjectIds: [P.ITS, P.APPS] })).change).toEqual({ kind: 'narrowContext', keepProjectIds: [P.ITS, P.APPS] });
    expectError(await impact(F.customerImpact, { kind: 'narrowContext', keepProjectIds: ['99999'] }), 'BAD_REQUEST');
    const failed = await fieldConfigHarness((s) => {
      s.stages.contexts.status = 'failed';
    });
    expect(expectOk(await failed.impact(F.dueBy, { kind: 'narrowContext', keepProjectIds: [P.ITS] })).change).toEqual({ kind: 'narrowContext', keepProjectIds: [P.ITS] });
  });

  it('the fixture transport applies the same refusals (it runs checkChangeAgainst)', async () => {
    const tr = createFixtureTransport();
    tr.backend.snapshot = quillbrookSnapshot();
    tr.backend.latest = { runId: tr.backend.snapshot.runId, asOf: tr.backend.snapshot.asOf };
    const hide = await tr.invoke('field.impact', { fieldId: F.dueBy, change: { kind: 'hide', configId: CONFIG.itsIncident } });
    expect(hide.ok ? null : hide.error).toEqual({ code: 'BAD_REQUEST', message: configHidesFieldRefusal('ITS incident fields') });
    const narrow = await tr.invoke('field.impact', { fieldId: F.customerImpact, change: { kind: 'narrowContext', keepProjectIds: ['99999'] } });
    expect(narrow.ok ? null : narrow.error.code).toBe('BAD_REQUEST');
  });

  it('field.options says whether a context of the field is global (Severity yes, Customer impact no), so the page knows when keeping every project is no change', async () => {
    const { h } = await fieldConfigHarness();
    expect((expectOk(await h.methods['field.options']({ fieldId: F.severity })) as FieldOptionsAnswer).hasGlobalContext).toBe(true);
    expect((expectOk(await h.methods['field.options']({ fieldId: F.customerImpact })) as FieldOptionsAnswer).hasGlobalContext).toBe(false);
    expect(narrowContextRefusal({ stages: quillbrookSnapshot().stages }, ['1'], undefined)).toBeNull();
  });

  it('field.options says whether the snapshot holds every context of the field (contextsKnown), and hasGlobalContext is false only then, the test narrowContextRefusal uses', async () => {
    const opts = async (edit: ((s: Snapshot) => void) | undefined, fieldId: string) => {
      const { h } = await fieldConfigHarness(edit);
      return expectOk(await h.methods['field.options']({ fieldId })) as FieldOptionsAnswer;
    };
    const whole = await opts(undefined, F.customerImpact);
    expect([whole.contextsKnown, whole.hasGlobalContext]).toEqual([true, false]);
    // Severity's global context not read: the context list warned for the field; the ITS context it holds is not the reach
    const sevUnread = (s: Snapshot) => {
      s.contexts = s.contexts.filter((c) => !(c.fieldId === F.severity && c.isGlobalContext));
      s.stages.contexts.warnings = [`contexts: 500 on the context list of ${F.severity}; its contexts could not be read`];
    };
    const sev = await opts(sevUnread, F.severity);
    expect([sev.contextsKnown, sev.hasGlobalContext]).toEqual([false, null]);
    expect(sev.projects.map((p) => p.id)).toEqual([P.ITS]);
    // the resolver judges the same keep list the page now sends
    const { h } = await fieldConfigHarness(sevUnread);
    expect(expectOk(await h.methods['field.impact']({ fieldId: F.severity, change: { kind: 'narrowContext', keepProjectIds: [P.ITS] } })).change).toEqual({ kind: 'narrowContext', keepProjectIds: [P.ITS] });
    // another field of the same snapshot is unaffected by that warning
    expect((await opts(sevUnread, F.customerImpact)).contextsKnown).toBe(true);
    // a global context the snapshot holds is global whatever else could not be read
    const partlyGlobal = await opts((s) => {
      s.stages.contexts.warnings = [`contexts: 500 on the context list of ${F.severity}; its contexts could not be read`];
    }, F.severity);
    expect([partlyGlobal.contextsKnown, partlyGlobal.hasGlobalContext]).toEqual([false, true]);
    // the stage failed: no field's contexts are known
    const failed = await opts((s) => {
      s.contexts = [];
      s.stages.contexts.status = 'failed';
    }, F.dueBy);
    expect([failed.contextsKnown, failed.hasGlobalContext, failed.projects]).toEqual([false, null, []]);
  });
});

// ---------- the snapshot kept in memory between calls ----------

describe('nothing a call reads outlives its invocation; snapshot.coverage reads the run status, not the whole snapshot', () => {
  /** A memory KVS that counts gets and Forge read units (10 KB of a value, rounded up; at least one per get). */
  function meteredKvs() {
    const inner = memoryKvs();
    const meter = { gets: 0, units: 0 };
    const kvs: KvsLike & { map: Map<string, string> } = {
      ...inner,
      async get<T>(key: string) {
        meter.gets++;
        const raw = inner.map.get(key);
        meter.units += Math.max(1, Math.ceil(Buffer.byteLength(raw ?? '', 'utf8') / 10240));
        return inner.get<T>(key);
      },
    };
    return { kvs, meter };
  }
  const invoke = (defs: ReturnType<typeof buildResolverDefinitions>, functionKey: string, payload: unknown, installContext = 'ari:cloud:jira::site/aaaa') =>
    defs({ call: { functionKey, payload: payload as never }, context: {} as never }, { installContext, principal: { accountId: '712020:admin' } }) as Promise<Answer<unknown>>;

  function meteredHarness() {
    const { kvs, meter } = meteredKvs();
    const store = new SnapshotStore(kvs);
    const deps: ResolverDeps = {
      store,
      fetch: fakeFetch().fetch,
      enqueueCrawl: async () => {},
      appInfo: () => ({ appVersion: '1.2.3', environment: 'DEVELOPMENT' }),
      now: () => NOW,
      baseUrl: async () => null,
      isJiraAdmin: async () => true,
      automationSummary: automationSummaryOf(kvs),
    };
    return { kvs, meter, store, deps, defs: buildResolverDefinitions(deps) };
  }
  /** As the consumer publishes a run: its arrays, its own status (ct:snap:<runId>:status), then ct:snap:latest. */
  async function publish(store: SnapshotStore, snap: Snapshot) {
    await storeSnapshot(store, snap);
    await store.setRunStatus({ ...pendingStatus(snap.runId, snap.asOf), state: 'done', finishedAt: snap.asOf, stages: snap.stages });
  }
  const wholeCoverage = async (store: SnapshotStore) => {
    const snap = await store.readSnapshot();
    if (!snap) throw new Error('no snapshot');
    return coverageOf(snap);
  };

  it('two sites served by one set of definitions: a call for site A after a call for site B reads A\'s storage again, and A\'s deleted snapshot is never answered', async () => {
    const sites = { a: meteredKvs(), b: meteredKvs() };
    let site: 'a' | 'b' = 'a';
    const routed: KvsLike = {
      get: (k) => sites[site].kvs.get(k),
      set: (k, v) => sites[site].kvs.set(k, v),
      delete: (k) => sites[site].kvs.delete(k),
      listKeys: (p) => sites[site].kvs.listKeys(p),
    };
    const store = new SnapshotStore(routed);
    const defs = buildResolverDefinitions({
      store, fetch: fakeFetch().fetch, enqueueCrawl: async () => {}, appInfo: () => ({ appVersion: null, environment: null }), now: () => NOW, baseUrl: async () => null,
      isJiraAdmin: async () => true, automationSummary: automationSummaryOf(routed),
    });
    const a = fixtureSnapshot();
    a.fields = a.fields.map((f) => ({ ...f, name: `SECRET-A ${f.name}` }));
    const b = { ...quillbrookSnapshot(), runId: a.runId };
    site = 'a';
    await publish(store, a);
    site = 'b';
    await publish(store, b);
    const names = async (s: 'a' | 'b') => {
      site = s;
      sites[s].meter.gets = 0;
      const v = expectOk(await invoke(defs, 'fields.list', {}, `ari:cloud:jira::site/${s}`)) as { fields: FieldSummary[] };
      return v.fields.map((f) => f.field.name);
    };
    expect((await names('a')).every((n) => n.startsWith('SECRET-A'))).toBe(true);
    expect((await names('b')).some((n) => n.startsWith('SECRET-A'))).toBe(false);
    // the second call for A reads A's storage whole again: nothing of the first call was kept
    expect((await names('a')).every((n) => n.startsWith('SECRET-A'))).toBe(true);
    expect(sites.a.meter.gets).toBeGreaterThan(20);
    // A's snapshot removed from A's storage: the next call says so, it never answers from memory
    site = 'a';
    await sites.a.kvs.delete('ct:snap:latest');
    for (const name of ['fields.list', 'snapshot.coverage', 'field.options'] as const) {
      expectError(await invoke(defs, name, { fieldId: FX_FIELD.severity }, 'ari:cloud:jira::site/a'), 'NO_SNAPSHOT');
    }
  });

  it('snapshot.coverage answers exactly as a whole read does from four small KVS reads: with an import, after a clear, and on a newer run', async () => {
    const c = meteredHarness();
    const snap = fixtureSnapshot();
    await publish(c.store, snap);
    expect(snap.automation).not.toBeNull();
    /** the answer, and the KVS gets and read units the call alone took */
    const coverage = async () => {
      c.meter.gets = 0;
      c.meter.units = 0;
      const value = expectOk(await invoke(c.defs, 'snapshot.coverage', {}));
      return { value, gets: c.meter.gets, units: c.meter.units };
    };
    const first = await coverage();
    expect(first.value).toEqual(await wholeCoverage(c.store));
    expect(first.gets).toBe(4);
    expect(first.units).toBe(4);
    await c.store.setAutomation(null);
    const cleared = await coverage();
    expect(cleared.value).toEqual(await wholeCoverage(c.store));
    expect((cleared.value as { automation: unknown }).automation).toBeNull();
    expect(cleared.gets).toBe(4);
    const next = { ...fieldConfigurationsSnapshot(), runId: 'run-2', asOf: '2026-12-21T01:00:00.000Z' };
    next.stages = { ...next.stages, contexts: { ...next.stages.contexts, warnings: ['contexts: 403 on the context list of customfield_10116; its contexts could not be read'] } };
    await publish(c.store, next);
    const newer = await coverage();
    expect(newer.value).toEqual(await wholeCoverage(c.store));
    expect((newer.value as { asOf: string; runId: string }).asOf).toBe('2026-12-21T01:00:00.000Z');
    expect((newer.value as { runId: string }).runId).toBe('run-2');
    expect(newer.gets).toBe(4);
  });

  it('snapshot.coverage names product fields outside field schemes exactly as a whole read does: it reads the projects their warning names', async () => {
    const c = meteredHarness();
    const snap = fixtureSnapshot();
    const project = snap.projects.find((p) => !p.simplified) ?? snap.projects[0]!;
    const field = snap.fields[0]!;
    const lines = outsideSchemeWarnings(new Map([[field.id, [project.key]]]), [], snap.fields);
    snap.stages = { ...snap.stages, fieldSchemes: { ...snap.stages.fieldSchemes, warnings: [...snap.stages.fieldSchemes.warnings, ...lines] } };
    await publish(c.store, snap);
    const whole = await wholeCoverage(c.store);
    const value = expectOk(await invoke(c.defs, 'snapshot.coverage', {}));
    expect(value).toEqual(whole);
    expect(JSON.stringify((value as { notCovered: unknown }).notCovered)).not.toMatch(/found more than it names/);
  });

  it('a crawl that finishes while snapshot.coverage reads is answered from the new run, never a mix of the two', async () => {
    const c = meteredHarness();
    const old = fixtureSnapshot();
    const next = { ...fieldConfigurationsSnapshot(), runId: 'run-2', asOf: '2026-12-21T02:00:00.000Z' };
    await publish(c.store, next);
    await publish(c.store, old);
    // the new run becomes latest just after the old run's status is read
    const get = c.kvs.get.bind(c.kvs);
    let flipped = false;
    c.kvs.get = async <T,>(key: string) => {
      const v = await get<T>(key);
      if (!flipped && key === `ct:snap:${old.runId}:status`) {
        flipped = true;
        await c.store.setLatest(next.runId, next.asOf);
      }
      return v;
    };
    const got = expectOk(await invoke(c.defs, 'snapshot.coverage', {})) as { runId: string; stages: { stage: string; status: string }[] };
    expect(flipped).toBe(true);
    expect(got.runId).toBe('run-2');
    expect(got).toEqual(await wholeCoverage(c.store));
  });

  it('snapshot.coverage reads the whole snapshot when the run has no status of its own or the import meta lacks its summary, and without the dep', async () => {
    const c = meteredHarness();
    const snap = fixtureSnapshot();
    // stored as before ct:snap:<runId>:status existed: the stages come from ct:crawl:current
    await storeSnapshot(c.store, snap);
    c.meter.gets = 0;
    expect(expectOk(await invoke(c.defs, 'snapshot.coverage', {}))).toEqual(await wholeCoverage(c.store));
    expect(c.meter.gets).toBeGreaterThan(20);
    await c.store.setRunStatus({ ...pendingStatus(snap.runId, snap.asOf), state: 'done', finishedAt: snap.asOf, stages: snap.stages });
    const meta = (await c.kvs.get<Record<string, unknown>>(AUTOMATION_META_KEY)) ?? {};
    await c.kvs.set(AUTOMATION_META_KEY, { ...meta, ruleCount: 'three' });
    expect(await automationSummaryOf(c.kvs)()).toBeUndefined();
    c.meter.gets = 0;
    expectOk(await invoke(c.defs, 'snapshot.coverage', {}));
    expect(c.meter.gets).toBeGreaterThan(20);
    await c.kvs.set(AUTOMATION_META_KEY, meta);
    const plain = buildResolverMethods({ ...c.deps, automationSummary: undefined });
    c.meter.gets = 0;
    expect(expectOk(await plain['snapshot.coverage']({}))).toEqual(await wholeCoverage(c.store));
    expect(c.meter.gets).toBeGreaterThan(20);
    await c.kvs.delete('ct:snap:latest');
    expectError(await invoke(c.defs, 'snapshot.coverage', {}), 'NO_SNAPSHOT');
  });

  it('automationSummaryOf reads importedAt and ruleCount from the store\'s import meta (AUTOMATION_META_KEY), null when none is stored', async () => {
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    const auto = fixtureSnapshot().automation;
    if (!auto) throw new Error('the fixture has no automation import');
    const summary = automationSummaryOf(kvs);
    expect(await summary()).toBeNull();
    await store.setAutomation(auto);
    expect(await summary()).toEqual({ importedAt: auto.importedAt, ruleCount: auto.ruleCount });
    await store.setAutomation(null);
    expect(await summary()).toBeNull();
    expect(await kvs.get(AUTOMATION_META_KEY)).toBeUndefined();
  });

  it('src/index.ts and src/resolver.ts keep no site data at module level: no snapshot cache, no admin answer map', () => {
    const index = readFileSync(fileURLToPath(new URL('../src/index.ts', import.meta.url)), 'utf8');
    const resolver = readFileSync(fileURLToPath(new URL('../src/resolver.ts', import.meta.url)), 'utf8');
    expect(index).toMatch(/automationSummary: automationSummaryOf\(forgeKvs\(\)\)/);
    for (const src of [index, resolver]) {
      expect(src).not.toMatch(/snapshotCache|makeSnapshotCache|ADMIN_CHECK_TTL_MS/);
      expect(src).not.toMatch(/new (Weak)?Map\(|new (Weak)?Set\(/);
    }
  });
});

// ---------- Hide in a field configuration no project with the field uses; contexts that list projects the snapshot lacks ----------

describe('field-configuration sites: Hide where no project has the field, and contexts that list projects the app cannot see', () => {
  async function fieldConfigSite(edit?: (s: Snapshot) => void) {
    const h = harness();
    const snap = quillbrookSnapshot();
    edit?.(snap);
    await storeSnapshot(h.store, snap);
    const impact = (fieldId: string, change: unknown) => h.methods['field.impact']({ fieldId, change });
    const options = async (fieldId: string) => expectOk(await h.methods['field.options']({ fieldId })) as FieldOptionsAnswer;
    return { impact, options };
  }

  it('Affected service (context: ITS only): field.options marks Default Field Configuration (APPS) unreached, and Hide there is BAD_REQUEST; ITS incident fields is judged', async () => {
    const { impact, options } = await fieldConfigSite();
    const o = await options(F.affectedService);
    expect(o.unreachedConfigIds).toEqual([CONFIG.defaultConfig]);
    const err = expectError(await impact(F.affectedService, { kind: 'hide', configId: CONFIG.defaultConfig }), 'BAD_REQUEST');
    expect(err.message).toBe(configLacksFieldRefusal('Default Field Configuration', 'Affected service'));
    expect(err.message).toBe('No project that uses field configuration "Default Field Configuration" has "Affected service" (its contexts do not reach them), so hiding it there changes nothing.');
    expect(expectOk(await impact(F.affectedService, { kind: 'hide', configId: CONFIG.itsIncident })).change).toEqual({ kind: 'hide', configId: CONFIG.itsIncident });
    // Due by: the configuration ITS uses hides it already, and APPS's is not reached: no Hide is left
    expect((await options(F.dueBy)).unreachedConfigIds).toEqual([CONFIG.defaultConfig]);
    expectError(await impact(F.dueBy, { kind: 'hide', configId: CONFIG.defaultConfig }), 'BAD_REQUEST');
    // a global context reaches every configuration's projects
    expect((await options(F.severity)).unreachedConfigIds).toEqual([]);
  });

  it('when the field\'s contexts were not all read, no configuration is called unreached and Hide is judged', async () => {
    const { impact, options } = await fieldConfigSite((s) => {
      s.stages.contexts.warnings = [`contexts: 500 on /rest/api/3/field/${F.affectedService}/context of ${F.affectedService}; its contexts were not read`];
    });
    expect((await options(F.affectedService)).unreachedConfigIds).toBeNull();
    expect(expectOk(await impact(F.affectedService, { kind: 'hide', configId: CONFIG.defaultConfig })).change).toEqual({ kind: 'hide', configId: CONFIG.defaultConfig });
  });

  it('a context that also lists a project the snapshot lacks: field.options names it, and keeping every listed project is judged, with that project losing the field', async () => {
    const { impact, options } = await fieldConfigSite((s) => {
      for (const c of s.contexts) if (c.fieldId === F.customerImpact) c.projectIds = [...c.projectIds, '10099'];
    });
    const o = await options(F.customerImpact);
    expect(o.unlistedContextProjectIds).toEqual(['10099']);
    expect(o.projects.map((p) => p.key).sort()).toEqual(['APPS', 'ITS']);
    const report = expectOk(await impact(F.customerImpact, { kind: 'narrowContext', keepProjectIds: [P.ITS, P.APPS] }));
    const lost = report.groups.flatMap((g) => g.items).filter((i) => i.projectKeys.includes('10099'));
    expect(lost.length).toBeGreaterThan(0);
    expect(lost.some((i) => i.effect === 'BREAKS')).toBe(true);
    // without the extra id the same change keeps every project and is refused, as before
    const plain = await fieldConfigSite();
    expect((await plain.options(F.customerImpact)).unlistedContextProjectIds).toEqual([]);
    expectError(await plain.impact(F.customerImpact, { kind: 'narrowContext', keepProjectIds: [P.ITS, P.APPS] }), 'BAD_REQUEST');
    // a global context covers every project: nothing is unlisted
    expect((await plain.options(F.severity)).unlistedContextProjectIds).toEqual([]);
  });

  it('contextsReadIn is the test field.options contextsKnown uses: a failed stage, or a warning naming the field, means not read', () => {
    const meta = (status: 'done' | 'failed', warnings: string[]) => ({ status, warnings });
    expect(contextsReadIn(meta('done', []), F.affectedService)).toBe(true);
    expect(contextsReadIn(meta('failed', []), F.affectedService)).toBe(false);
    expect(contextsReadIn(undefined, F.affectedService)).toBe(false);
    expect(contextsReadIn(meta('done', [`contexts: 403 on the context list of ${F.affectedService}; its contexts could not be read`]), F.affectedService)).toBe(false);
    expect(contextsReadIn(meta('done', [`contexts: 403 on the context list of ${F.affectedService}; its contexts could not be read`]), F.severity)).toBe(true);
  });
});

// ---------- field.valueCount says what the count covers ----------

describe('field.valueCount: the note says the count covers only the issues the app can browse', () => {
  it('a count, 0 included, carries VALUE_COUNT_APPROXIMATE_NOTE, which names projects and security levels the app cannot browse', async () => {
    const zero = expectOk(await harness({ fetch: countingJira({ status: 200, body: { count: 0 } }).fetch }).methods['field.valueCount']({ fieldId: 'customfield_10117' }));
    expect(zero).toMatchObject({ count: 0, approximate: true, note: VALUE_COUNT_APPROXIMATE_NOTE });
    expect(VALUE_COUNT_APPROXIMATE_NOTE).toBe(
      'Approximate count from the Jira search index of the issues the app can browse; issues in projects or under security levels the app cannot browse are not counted.',
    );
    const fx = await createFixtureTransport().invoke('field.valueCount', { fieldId: FX_FIELD.severity });
    expect(fx.ok && fx.value.note).toContain('issues the app can browse');
  });
});

// ---------- fields.list, field.options and the "Make required" count read only the arrays they use ----------

describe('KVS reads: fields.list, field.options and the Make-required count read only their arrays, with the whole-snapshot answer', () => {
  function recordingHarness(fetch: JiraFetch = fakeFetch().fetch) {
    const inner = memoryKvs();
    const read: string[] = [];
    const meter = { units: 0 };
    const kvs: KvsLike = {
      ...inner,
      async get<T>(key: string) {
        read.push(key);
        meter.units += Math.max(1, Math.ceil(Buffer.byteLength(inner.map.get(key) ?? '', 'utf8') / 10240));
        return inner.get<T>(key);
      },
    };
    const store = new SnapshotStore(kvs);
    const deps: ResolverDeps = {
      store, fetch, enqueueCrawl: async () => {}, appInfo: () => ({ appVersion: null, environment: null }), now: () => NOW, baseUrl: async () => null,
      isJiraAdmin: async () => true, automationSummary: automationSummaryOf(kvs),
    };
    return { inner, store, read, meter, methods: buildResolverMethods(deps) };
  }
  /** As the consumer publishes a run: its arrays, its own status, then ct:snap:latest. */
  async function publish(store: SnapshotStore, snap: Snapshot) {
    await storeSnapshot(store, snap);
    await store.setRunStatus({ ...pendingStatus(snap.runId, snap.asOf), state: 'done', finishedAt: snap.asOf, stages: snap.stages });
  }
  const liveSnapshot = (): Snapshot => JSON.parse(readFileSync(fileURLToPath(new URL('../scripts/out/live/snapshot.json', import.meta.url)), 'utf8')) as Snapshot;
  const fixtures: [string, () => Snapshot][] = [['quillbrook (field configurations)', quillbrookSnapshot], ['fixture (field schemes)', fixtureSnapshot], ['the test site live snapshot', liveSnapshot]];
  /** The arrays a call read, from the chunk and meta keys it got (ct:snap:<runId>:<array>:...). */
  const arraysRead = (keys: readonly string[], runId: string) =>
    new Set(keys.filter((k) => k.startsWith(`ct:snap:${runId}:`)).map((k) => k.slice(`ct:snap:${runId}:`.length).split(':')[0]!).filter((k) => k !== 'status'));

  for (const [name, make] of fixtures) {
    it(`${name}: fields.list and field.options answer exactly as from the whole snapshot`, async () => {
      const h = recordingHarness();
      const snap = make();
      await publish(h.store, snap);
      const whole = await h.store.readSnapshot();
      if (!whole) throw new Error('no snapshot');
      h.read.length = 0;
      const listAnswer = expectOk(await h.methods['fields.list']({}));
      expect(listAnswer).toEqual(fieldsListAnswerOf(whole, 0));
      expect(listAnswer).toMatchObject({ asOf: whole.asOf, fields: pageFieldSummaries(whole).fields, idleSchemeUse: idleSchemeUseByField(whole), unseenSchemeUseOfUsedFields: unseenSchemeUseOfUsedFields(whole), total: whole.fields.length });
      const listRead = arraysRead(h.read, snap.runId);
      // filters are read: a free-text field's `text ~` searches are counted from their JQL (pageFieldSummaries)
      for (const k of ['workflows', 'workflowSchemes', 'screens', 'screenSchemes', 'issueTypeScreenSchemes', 'systemFields', 'fieldConfigs', 'fieldConfigSchemes', 'workTypes']) expect(listRead.has(k), k).toBe(false);
      for (const f of whole.fields) {
        h.read.length = 0;
        const opts = expectOk(await h.methods['field.options']({ fieldId: f.id })) as FieldOptionsAnswer;
        expect(opts, f.id).toEqual(fieldOptionsAnswerOf(whole, f.id));
        expect(opts, f.id).toMatchObject(withWorkTypesByScheme(whole, fieldOptions(whole, f.id), f.id));
        // the field's own row of the list, as fields.list answers it from the whole snapshot
        expect(opts.summary, f.id).toEqual(pageFieldSummaries(whole).fields.find((x) => x.field.id === f.id));
        const optRead = arraysRead(h.read, snap.runId);
        for (const k of ['workflows', 'workflowSchemes', 'screenSchemes', 'issueTypeScreenSchemes', 'systemFields']) expect(optRead.has(k), `${f.id} ${k}`).toBe(false);
      }
    });
  }

  it('the "Make required" count asks Jira with the same JQL (or refuses with the same answer) as from the whole snapshot, for every field, scheme and single work type', async () => {
    for (const make of [fixtureSnapshot, liveSnapshot]) {
      const jira = countingJira({ status: 200, body: { count: 2 } });
      const h = recordingHarness(jira.fetch);
      const snap = make();
      await publish(h.store, snap);
      const whole = await h.store.readSnapshot();
      if (!whole) throw new Error('no snapshot');
      for (const f of whole.fields) {
        for (const scheme of whole.fieldSchemes) {
          for (const workTypeIds of [undefined, ...whole.workTypes.slice(0, 3).map((w) => [w.id])]) {
            const requiredIn = workTypeIds ? { schemeId: scheme.id, workTypeIds } : { schemeId: scheme.id };
            let expected: { jql: string } | { error: { code: string; message: string } };
            try {
              expected = { jql: emptyValuesJql(whole, f.id, requiredIn) };
            } catch (e) {
              expected = { error: toAnswerError(e) };
            }
            h.read.length = 0;
            const a = await h.methods['field.valueCount']({ fieldId: f.id, requiredIn } as never);
            const label = `${f.id} ${JSON.stringify(requiredIn)}`;
            if ('jql' in expected) expect(expectOk(a).jql, label).toBe(expected.jql);
            else expect(a.ok ? null : a.error, label).toEqual(expected.error);
            const read = arraysRead(h.read, snap.runId);
            for (const k of ['filters', 'jqlFieldRefs', 'boards', 'contexts', 'screenFieldUses', 'workflows', 'workflowRuleRefs']) expect(read.has(k), `${label} ${k}`).toBe(false);
          }
        }
      }
    }
  });

  it('fields.list and field.options cost fewer read units than a whole read (field.impact) on the test-site snapshot', async () => {
    const h = recordingHarness();
    const snap = liveSnapshot();
    await publish(h.store, snap);
    const fieldId = snap.fields[0]!.id;
    const unitsOf = async (run: () => Promise<unknown>) => {
      h.meter.units = 0;
      await run();
      return h.meter.units;
    };
    const list = await unitsOf(() => h.methods['fields.list']({}));
    const options = await unitsOf(() => h.methods['field.options']({ fieldId }));
    const impact = await unitsOf(() => h.methods['field.impact']({ fieldId, change: { kind: 'delete' } }));
    // the list reads the filters too (a free-text field counts the `text ~` searches), which on this small site is two
    // more keys of one unit each
    expect(list).toBeLessThan(impact * 0.8);
    expect(options).toBeLessThan(impact * 0.8);
  });

  it('a crawl that replaces the snapshot during a part read: the answer is the new run\'s, never a mix', async () => {
    const h = recordingHarness();
    const a = quillbrookSnapshot();
    await publish(h.store, a);
    const b = { ...quillbrookSnapshot(), runId: '20261221T000000Z-bbbb', asOf: '2026-12-21T00:00:00.000Z' };
    b.fields = b.fields.map((f) => ({ ...f, name: `${f.name} (new)` }));
    await publish(h.store, b);
    // a is latest again; the first read of a's fields array switches latest to b and deletes a's keys
    await h.store.setLatest(a.runId, a.asOf);
    let switched = false;
    const orig = h.store.readArray.bind(h.store);
    h.store.readArray = (async (runId: string, key: ArrayKey) => {
      if (!switched && runId === a.runId && key === 'fields') {
        switched = true;
        await h.store.setLatest(b.runId, b.asOf);
        await h.store.deleteRun(a.runId);
      }
      return orig(runId, key as never);
    }) as typeof h.store.readArray;
    const list = expectOk(await h.methods['fields.list']({}));
    expect(switched).toBe(true);
    expect(list.asOf).toBe(b.asOf);
    expect(list.fields.every((f) => f.field.name.endsWith('(new)'))).toBe(true);
  });
});

describe('automation.import sent in parts: each part costs storage for its own size, and the file is stored once', () => {
  /** A KVS that counts Forge's units: one per 10 KB read or written (at least one), and one per delete. */
  function meteredKvs() {
    const inner = memoryKvs();
    const units = { read: 0, write: 0 };
    const unitsOf = (json: string | undefined) => Math.max(1, Math.ceil(Buffer.byteLength(json ?? '', 'utf8') / 10240));
    const kvs: KvsLike & { map: Map<string, string> } = {
      map: inner.map,
      async get<T>(key: string) {
        units.read += unitsOf(inner.map.get(key));
        return inner.get<T>(key);
      },
      async set(key, value) {
        units.write += unitsOf(JSON.stringify(value));
        await inner.set(key, value);
      },
      async delete(key) {
        units.write += 1;
        await inner.delete(key);
      },
      async listKeys(prefix) {
        return inner.listKeys(prefix);
      },
    };
    return { kvs, units };
  }
  const refsFor = (rules: number, perRule: number) => {
    const ruleIds: string[] = [];
    const refs: AutomationRef[] = [];
    for (let i = 0; i < rules; i++) {
      const ruleId = `01900000-0000-7000-8000-${String(i).padStart(12, '0')}`;
      ruleIds.push(ruleId);
      for (let j = 0; j < perRule; j++) {
        refs.push({
          ruleId, ruleName: `Escalate incident rule ${i + 1}`, state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.edit', fieldId: `customfield_${10114 + j}`,
          form: 'NAME', asWritten: 'Severity', path: `components[${j}].value.operations[0].field.value`, projectIds: ['10036'],
        });
      }
    }
    return { ruleCount: rules, ruleIds, refs };
  };

  it('6,000 rules with 4 references each: every part but the last writes about its own size, and the whole import stays inside one minute of Forge\'s limits', async () => {
    const { kvs, units } = meteredKvs();
    const store = new SnapshotStore(kvs);
    const methods = buildResolverMethods({ ...harness().deps, store, importStaging: kvs, now: () => NOW });
    const file = refsFor(6000, 4);
    const parts = planImportBatches(file);
    expect(parts.length).toBeGreaterThan(15);
    const perPart: { read: number; write: number; bytes: number }[] = [];
    for (let i = 0; i < parts.length; i++) {
      const payload = { ...(parts[i] as (typeof parts)[number]).payload, part: { importId: 'big-file', index: i, count: parts.length } };
      const before = { ...units };
      expectOk(await methods['automation.import'](payload));
      perPart.push({ read: units.read - before.read, write: units.write - before.write, bytes: Buffer.byteLength(JSON.stringify(payload), 'utf8') });
    }
    const stored = await store.getAutomation();
    expect(stored?.ruleCount).toBe(6000);
    expect(stored?.ruleIds).toHaveLength(6000);
    expect(stored?.refs).toHaveLength(24000);
    // the same file sent in one call stores the same import
    expect(stored).toEqual(mergeAutomationImport(null, file, NOW.toISOString()));
    // no staged value is left
    expect([...kvs.map.keys()].filter((k) => k.startsWith(IMPORT_STAGING_KEY))).toEqual([]);
    const importUnits = [...kvs.map.entries()].filter(([k]) => k.startsWith('ct:auto:import')).reduce((n, [, v]) => n + Math.max(1, Math.ceil(Buffer.byteLength(v, 'utf8') / 10240)), 0);
    // a staged part writes its own size (a handful of values) plus the small index, never what earlier parts sent
    // (a staged piece holds the part's JSON as a string, so its quotes are escaped once more: up to a quarter larger)
    for (const p of perPart.slice(0, -1)) {
      expect(p.write).toBeLessThanOrEqual(Math.ceil((p.bytes * 1.25) / 10240) + 8);
      expect(p.read).toBeLessThanOrEqual(4);
    }
    // the last part reads the staged parts once and writes the import once
    const last = perPart.at(-1)!;
    expect(last.write).toBeLessThanOrEqual(importUnits * 1.3 + 200);
    const total = perPart.reduce((t, p) => ({ read: t.read + p.read, write: t.write + p.write }), { read: 0, write: 0 });
    // measured: 20 parts, the stored import 777 units; 935 read and 1,861 written in all, the last part 916 and 930
    // about twice the file in writes (staged, then stored), not the square of the parts (10,131 write units before)
    expect(total.write).toBeLessThan(importUnits * 2.6 + 300);
    expect(total.write).toBeLessThan(4000);
    expect(total.read).toBeLessThan(4000);
  }, 60000);

  it('a file whose import stops part way leaves the stored import as it was; its next part 0 starts again', async () => {
    const h = harness();
    expectOk(await h.methods['automation.import']({ ruleCount: 1, ruleIds: ['earlier'], refs: [] }));
    const before = await h.store.getAutomation();
    const parts = planImportBatches(refsFor(1500, 4));
    expect(parts.length).toBeGreaterThan(2);
    for (let i = 0; i < 2; i++) expectOk(await h.methods['automation.import']({ ...(parts[i] as (typeof parts)[number]).payload, part: { importId: 'stopped', index: i, count: parts.length } }));
    expect(await h.store.getAutomation()).toEqual(before);
    // a new import of the file: the stopped one's staged values go, and its own parts are stored whole
    for (let i = 0; i < parts.length; i++) expectOk(await h.methods['automation.import']({ ...(parts[i] as (typeof parts)[number]).payload, part: { importId: 'again', index: i, count: parts.length } }));
    const stored = await h.store.getAutomation();
    expect(stored?.ruleCount).toBe(1501);
    expect(stored?.refs).toHaveLength(6000);
    expect([...h.kvs.map.keys()].filter((k) => k.startsWith(IMPORT_STAGING_KEY))).toEqual([]);
  });

  it('a part sent again after a refused storage call is taken, and the file is stored whole; a part of another import is refused', async () => {
    const inner = memoryKvs();
    let refuseNext = false;
    const kvs: KvsLike = {
      ...inner,
      async set(key, value) {
        if (refuseNext && key.startsWith(IMPORT_STAGING_KEY)) {
          refuseNext = false;
          throw Object.assign(new Error('Too many requests'), { code: 'TOO_MANY_REQUESTS', responseDetails: { status: 429 } });
        }
        await inner.set(key, value);
      },
    };
    const store = new SnapshotStore(kvs);
    const methods = buildResolverMethods({ ...harness().deps, store, importStaging: kvs });
    const file = refsFor(1500, 4);
    const parts = planImportBatches(file);
    const send = (i: number, importId = 'retried') => methods['automation.import']({ ...(parts[i] as (typeof parts)[number]).payload, part: { importId, index: i, count: parts.length } });
    expectOk(await send(0));
    refuseNext = true;
    expectError(await send(1), 'STORAGE_BUSY');
    // a part of another import in between is refused, and changes nothing
    expectError(await send(1, 'other'), IMPORT_PARTS_MISSING);
    expectOk(await send(1));
    // the same part again (its answer was lost) is taken too
    expectOk(await send(1));
    for (let i = 2; i < parts.length; i++) expectOk(await send(i));
    expect(await store.getAutomation()).toEqual(mergeAutomationImport(null, file, NOW.toISOString()));
    expect(ERROR_MESSAGES[IMPORT_PARTS_MISSING]).toBe('The earlier parts of this import are no longer held (another import started, or the import was cleared), so this file was not imported. Import the file again.');
  });

  it('Clear import while a file is being sent removes its staged parts; the next part is refused and stores nothing', async () => {
    const h = harness();
    const parts = planImportBatches(refsFor(1500, 4));
    const send = (i: number) => h.methods['automation.import']({ ...(parts[i] as (typeof parts)[number]).payload, part: { importId: 'cleared', index: i, count: parts.length } });
    expectOk(await send(0));
    expectOk(await send(1));
    expect([...h.kvs.map.keys()].some((k) => k.startsWith(IMPORT_STAGING_KEY))).toBe(true);
    expectOk(await h.methods['automation.clear']({}));
    expect([...h.kvs.map.keys()].filter((k) => k.startsWith('ct:auto:'))).toEqual([]);
    expectError(await send(2), IMPORT_PARTS_MISSING);
    expect(await h.store.getAutomation()).toBeNull();
  });

  it('a staged value stays under 150 KB of UTF-8 and never splits a character', () => {
    const text = JSON.stringify({ refs: Array.from({ length: 30000 }, (_, i) => ({ ruleName: `Régle d’escalade ${i} 🚨 “S1”`, path: 'components[0].value' })) });
    const pieces = splitForStaging(text);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join('')).toBe(text);
    for (const p of pieces) {
      expect(Buffer.byteLength(JSON.stringify({ piece: p }), 'utf8')).toBeLessThanOrEqual(150_000);
      const last = p.charCodeAt(p.length - 1);
      expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
    }
  });

  it('the fixture transport stages the parts the same way: a failed part leaves the stored import as it was', async () => {
    const tr = createFixtureTransport();
    tr.backend.snapshot.automation = null;
    const parts = planImportBatches(refsFor(1500, 4));
    const a = await tr.invoke('automation.import', { ...(parts[0] as (typeof parts)[number]).payload, part: { importId: 'fx', index: 0, count: parts.length } } as never);
    expect(a.ok).toBe(true);
    expect(tr.backend.snapshot.automation).toBeNull();
  });

  it('src/index.ts gives the resolver the KVS for staging', () => {
    const src = readFileSync(fileURLToPath(new URL('../src/index.ts', import.meta.url)), 'utf8');
    expect(src).toContain('importStaging: forgeKvs()');
  });
});

describe('field.options reads the field\'s description live from Jira and never stores it', () => {
  const LIVE = 'Owner: Priya Raman (priya.raman@example.com). Ask before changing the options.';
  const searchPath = (id: string) => `/rest/api/3/field/search?type=custom&id=${id}`;
  function describingJira(answer: (path: string) => { status: number; body: unknown } | 'throw') {
    const calls: string[] = [];
    const fetch: JiraFetch = async (path) => {
      calls.push(path);
      const a = answer(path);
      if (a === 'throw') throw new Error('socket hang up');
      const text = typeof a.body === 'string' ? a.body : JSON.stringify(a.body);
      return { status: a.status, headers: { get: () => null }, text: async () => text };
    };
    return { fetch, calls };
  }
  const liveAnswer = (path: string) =>
    path === searchPath('customfield_10031')
      ? { status: 200, body: { total: 1, values: [{ id: 'customfield_10031', name: 'Severity', description: LIVE }] } }
      : { status: 404, body: {} };

  it('answers the description Jira holds now, not one a snapshot stored, from GET field/search filtered to the field id', async () => {
    const jira = describingJira(liveAnswer);
    const h = harness({ fetch: jira.fetch });
    const snap = await writeSnapshot(h.store);
    // a snapshot written by an earlier version, with a description stored in the field record
    await h.store.writeArray(snap.runId, 'fields', snap.fields.map((f) => ({ ...f, description: 'Stored text from an earlier crawl' })));
    const opts = expectOk(await h.methods['field.options']({ fieldId: 'customfield_10031' })) as FieldOptionsAnswer;
    expect(opts.liveDescription).toBe(LIVE);
    expect(jira.calls).toEqual([searchPath('customfield_10031')]);
  });

  it('an empty description is null ("none" on the page); a failed read leaves liveDescription out and the rest of the answer as it is', async () => {
    const empty = describingJira(() => ({ status: 200, body: { values: [{ id: 'customfield_10031', description: '' }] } }));
    const h0 = harness({ fetch: empty.fetch });
    await writeSnapshot(h0.store);
    expect((expectOk(await h0.methods['field.options']({ fieldId: 'customfield_10031' })) as FieldOptionsAnswer).liveDescription).toBeNull();

    const reference = harness();
    await writeSnapshot(reference.store);
    const plain = expectOk(await reference.methods['field.options']({ fieldId: 'customfield_10031' }));
    expect('liveDescription' in plain).toBe(false);
    const failures: ((path: string) => { status: number; body: unknown } | 'throw')[] = [
      () => ({ status: 500, body: 'oops' }),
      () => ({ status: 403, body: {} }),
      () => ({ status: 200, body: 'not json' }),
      () => ({ status: 200, body: { total: 0, values: [] } }),
      // Jira ignores an id filter it cannot use and lists other fields: never another field's description
      () => ({ status: 200, body: { values: [{ id: 'customfield_10027', description: 'Another field' }] } }),
      () => ({ status: 200, body: { values: [{ id: 'customfield_10031', description: { type: 'doc' } }] } }),
      () => 'throw',
    ];
    for (const fail of failures) {
      const h = harness({ fetch: describingJira(fail).fetch });
      await writeSnapshot(h.store);
      const a = expectOk(await h.methods['field.options']({ fieldId: 'customfield_10031' }));
      expect('liveDescription' in a).toBe(false);
      expect(a).toEqual(plain);
    }
  });

  it('a read that takes longer than the limit is dropped; an id that is not a custom field\'s is never sent', async () => {
    const slow: JiraFetch = () => new Promise(() => {});
    expect(await readLiveFieldDescription(slow, 'customfield_10031', 20)).toBeUndefined();
    const jira = describingJira(liveAnswer);
    expect(await readLiveFieldDescription(jira.fetch, 'summary')).toBeUndefined();
    expect(await readLiveFieldDescription(jira.fetch, 'customfield_10031,customfield_10032')).toBeUndefined();
    expect(jira.calls).toEqual([]);
    expect(await readLiveFieldDescription(jira.fetch, 'customfield_10031')).toBe(LIVE);
  });

  it('nothing is written to storage or a log: field.options makes no KVS write, and the text is in no stored value', async () => {
    const jira = describingJira(liveAnswer);
    const h = harness({ fetch: jira.fetch });
    await writeSnapshot(h.store);
    const before = new Map(h.kvs.map);
    const writes: string[] = [];
    const origSet = h.kvs.set.bind(h.kvs);
    const origDelete = h.kvs.delete.bind(h.kvs);
    h.kvs.set = async (key, value) => {
      writes.push(key);
      await origSet(key, value);
    };
    h.kvs.delete = async (key) => {
      writes.push(key);
      await origDelete(key);
    };
    const logged: unknown[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((k) => {
      const orig = console[k];
      console[k] = (...args: unknown[]) => {
        logged.push(...args);
      };
      return () => {
        console[k] = orig;
      };
    });
    try {
      const opts = expectOk(await h.methods['field.options']({ fieldId: 'customfield_10031' })) as FieldOptionsAnswer;
      expect(opts.liveDescription).toBe(LIVE);
    } finally {
      for (const restore of spies) restore();
    }
    expect(writes).toEqual([]);
    expect(h.kvs.map).toEqual(before);
    expect([...h.kvs.map.values()].some((v) => v.includes('Priya'))).toBe(false);
    expect(JSON.stringify(logged)).not.toContain('Priya');
  });

  it('the fixture snapshot stores no description; the fixture transport answers the seeded descriptions as the live read', async () => {
    expect(fixtureSnapshot().fields.every((f) => f.description === null)).toBe(true);
    expect(fixtureSnapshot().screens.every((s) => s.description === null)).toBe(true);
    expect(fixtureSnapshot().fieldSchemes.every((s) => s.description === null)).toBe(true);
    const tr = createFixtureTransport();
    const a = await tr.invoke('field.options', { fieldId: FX_FIELD.severity });
    expect(a.ok && (a.value as FieldOptionsAnswer).liveDescription).toBe(FIXTURE_FIELD_DESCRIPTIONS[FX_FIELD.severity]);
  });
});

describe('field.impact answer size: kept under Forge\'s 5 MB invoke answer limit', () => {
  /** quillbrookSnapshot with `projects` more projects and `filters` more filters shared with logged-in users that name Severity with no project clause. */
  function bigSite(projects: number, filters: number): Snapshot {
    const snap = quillbrookSnapshot();
    for (let i = 0; i < projects; i++) snap.projects.push({ id: String(20000 + i), key: `TEAM${i}`, name: `Team ${i}`, typeKey: 'software', simplified: false });
    const base = snap.filters.find((f) => f.id === FILTER.openSev1);
    const baseRef = snap.jqlFieldRefs.find((r) => r.sourceId === FILTER.openSev1);
    if (!base || !baseRef) throw new Error('no Open Sev-1 filter in the fixture');
    for (let i = 0; i < filters; i++) {
      const id = String(50000 + i);
      snap.filters.push({ ...base, id, name: `Team filter ${i}`, jql: 'Severity = "Sev-1" AND resolution = EMPTY ORDER BY created DESC', sharing: 'loggedin', sharedProjectIds: [] });
      snap.jqlFieldRefs.push({ ...baseRef, sourceId: id });
    }
    return snap;
  }
  const bytes = (v: unknown) => Buffer.byteLength(JSON.stringify(v), 'utf8');

  it('1000 projects and 1000 unscoped filters naming a global field: the Delete answer is under 5 MB and unpacks to the engine report', async () => {
    const h = harness();
    const snap = bigSite(1000, 1000);
    await storeSnapshot(h.store, snap);
    const answer = await h.methods['field.impact']({ fieldId: F.severity, change: { kind: 'delete' } });
    expect(bytes(answer)).toBeLessThan(5_000_000);
    const wire = expectOk(answer) as ImpactAnswer;
    // the project lists were shared, not cut: every row is there with every key
    expect(wire.trimmed).toBeUndefined();
    expect(wire.projectKeyLists?.length).toBeGreaterThan(0);
    const engine = impactOf(snap, F.severity, { kind: 'delete' });
    expect(bytes(engine)).toBeGreaterThan(5_000_000);
    expect(unpackImpactReport(wire)).toEqual(engine);
  }, 60000);

  it('a report within the budget is sent exactly as the engine made it', async () => {
    const h = harness();
    const snap = quillbrookSnapshot();
    await storeSnapshot(h.store, snap);
    const a = expectOk(await h.methods['field.impact']({ fieldId: F.severity, change: { kind: 'delete' } })) as ImpactAnswer;
    expect(a).toEqual(impactOf(snap, F.severity, { kind: 'delete' }));
    expect('projectKeyLists' in a).toBe(false);
  });

  it('still too large once the lists are shared: rows are left out least serious first, counted in trimmed; totals and the issues row stay', () => {
    const report = impactOf(bigSite(50, 300), F.severity, { kind: 'delete' });
    const full = bytes(report);
    // just under the whole report: the lists are shared and nothing is left out
    const shared = packImpactReport(report, full - 1);
    expect(shared.trimmed).toBeUndefined();
    expect(bytes(shared)).toBeLessThan(full);
    // a little under the shared size: some rows must go
    const budget = bytes(shared) - 3000;
    const cut = packImpactReport(report, budget);
    expect(bytes(cut)).toBeLessThanOrEqual(budget);
    const left = cut.trimmed?.leftOut;
    expect(left).toBeDefined();
    const unpacked = unpackImpactReport(cut);
    expect(unpacked.totals).toEqual(report.totals);
    expect(unpacked.headline).toBe(report.headline);
    const shown = unpacked.groups.flatMap((g) => g.items);
    const all = report.groups.flatMap((g) => g.items);
    for (const e of ['BREAKS', 'MAY_CHANGE', 'COSMETIC', 'NONE'] as const) {
      expect(shown.filter((i) => i.effect === e).length + (left?.[e] ?? 0)).toBe(all.filter((i) => i.effect === e).length);
    }
    // a more serious effect loses rows only once every less serious row is gone
    const order = ['NONE', 'COSMETIC', 'MAY_CHANGE', 'BREAKS'] as const;
    for (let k = 1; k < order.length; k++) {
      if ((left?.[order[k] as (typeof order)[number]] ?? 0) > 0) for (const less of order.slice(0, k)) expect(shown.some((i) => i.effect === less && i.objectKind !== 'issues')).toBe(false);
    }
    expect(shown.filter((i) => i.objectKind === 'issues')).toEqual(all.filter((i) => i.objectKind === 'issues'));
    // every row still shown has its own project keys back
    for (const it of shown) expect(all).toContainEqual(it);
  });
});

describe('a multi-part import whose last part was stored is not answered as failed when the staging cleanup fails', () => {
  const refsFor = (rules: number) => {
    const ruleIds: string[] = [];
    const refs: AutomationRef[] = [];
    for (let i = 0; i < rules; i++) {
      const ruleId = `rule-${i}`;
      ruleIds.push(ruleId);
      for (let j = 0; j < 3; j++) {
        refs.push({ ruleId, ruleName: `Escalate incident rule ${i + 1}`, state: 'ENABLED', componentKind: 'action', componentType: 'jira.issue.edit', fieldId: `customfield_${10114 + j}`, form: 'NAME', asWritten: 'Severity', path: `components[${j}].value.operations[0].field.value`, projectIds: ['10036'] });
      }
    }
    return { ruleCount: rules, ruleIds, refs };
  };

  for (const failure of [
    { name: 'a plain storage error, once', err: () => new Error('KVS write failed'), times: 1 },
    { name: 'the storage limit, every time', err: () => Object.assign(new Error('Too many requests'), { code: 'TOO_MANY_REQUESTS', responseDetails: { status: 429 } }), times: Infinity },
  ]) {
    it(`the staging index delete fails (${failure.name}): the last part answers ok, the file is stored once, and the next import starts clean`, async () => {
      const inner = memoryKvs();
      let failures = 0;
      let storedWrites = 0;
      const kvs: KvsLike = {
        ...inner,
        async set(key, value) {
          if (key === 'ct:auto:import') storedWrites += 1;
          await inner.set(key, value);
        },
        async delete(key) {
          if (key === IMPORT_STAGING_KEY && failures < failure.times) {
            failures += 1;
            throw failure.err();
          }
          await inner.delete(key);
        },
      };
      const store = new SnapshotStore(kvs);
      const methods = buildResolverMethods({ ...harness().deps, store, importStaging: kvs, now: () => NOW });
      const file = refsFor(700);
      const parts = planImportBatches(file);
      expect(parts.length).toBeGreaterThan(1);
      for (let i = 0; i < parts.length; i++) expectOk(await methods['automation.import']({ ...(parts[i] as (typeof parts)[number]).payload, part: { importId: 'cleanup', index: i, count: parts.length } }));
      expect(await store.getAutomation()).toEqual(mergeAutomationImport(null, file, NOW.toISOString()));
      expect(storedWrites).toBe(1);
      // the index the failed delete left still names every piece it lists (the pieces go only once the index is gone)
      const index = inner.map.get(IMPORT_STAGING_KEY);
      if (index !== undefined) {
        const s = JSON.parse(index) as { gen: number; pieces: number[] };
        s.pieces.forEach((n, part) => {
          for (let j = 0; j < n; j++) expect(inner.map.has(`${IMPORT_STAGING_KEY}:g${s.gen}:${part}:${j}`)).toBe(true);
        });
      }
    });
  }
});

describe('field schemes no listed project uses: field.options idleSchemes and fields.list idleSchemeUse', () => {
  /** The fixture with Customer impact moved out of every scheme a project uses, into scheme 2 (its projects deleted). */
  function onlyInIdleScheme(extra?: (s: Snapshot) => void): Snapshot {
    const snap = fixtureSnapshot();
    for (const s of snap.fieldSchemes) s.fieldIds = s.fieldIds.filter((f) => f !== FX_FIELD.customerImpact);
    snap.fieldSchemeItems = snap.fieldSchemeItems.filter((i) => i.fieldId !== FX_FIELD.customerImpact);
    snap.fieldSchemes.push({ id: '2', name: 'Service desk lab field scheme', description: null, isDefault: false, projectIds: [], fieldIds: [FX_FIELD.customerImpact], reportedFieldsCount: 31 });
    extra?.(snap);
    return snap;
  }

  it('a field only in a scheme no project uses: idleSchemes names it with use none; fields.list marks the field; the engine options leave it out', async () => {
    const h = harness();
    const snap = onlyInIdleScheme();
    await storeSnapshot(h.store, snap);
    const opts = expectOk(await h.methods['field.options']({ fieldId: FX_FIELD.customerImpact })) as FieldOptionsAnswer;
    expect(opts.fieldSchemes.some((s) => s.id === '2')).toBe(false);
    expect(opts.fieldSchemes.some((s) => s.holdsField)).toBe(false);
    expect(opts.idleSchemes).toEqual([{ id: '2', name: 'Service desk lab field scheme', isDefault: false, use: 'none' }]);
    const list = expectOk(await h.methods['fields.list']({}));
    expect(list.idleSchemeUse).toEqual({ [FX_FIELD.customerImpact]: 'none' });
    expect(list.fields.find((f) => f.field.id === FX_FIELD.customerImpact)?.projectReach).toBe(0);
    // a field also in a scheme a project uses is not marked; Severity has no idle scheme
    expect((expectOk(await h.methods['field.options']({ fieldId: FX_FIELD.severity })) as FieldOptionsAnswer).idleSchemes).toEqual([]);
  });

  it('a scheme only a project the app cannot see uses is "unseen" (as the engine reads the stage warning); one warned under two schemes is "maybeUnseen"', async () => {
    const { unseenProjectWarning } = await import('../src/crawl/field-schemes');
    const h = harness();
    const snap = onlyInIdleScheme((s) => {
      s.stages.fieldSchemes.warnings.push(unseenProjectWarning({ id: '2', name: 'Service desk lab field scheme' }, '10099', 'LAB'));
    });
    await storeSnapshot(h.store, snap);
    expect((expectOk(await h.methods['field.options']({ fieldId: FX_FIELD.customerImpact })) as FieldOptionsAnswer).idleSchemes.map((s) => s.use)).toEqual(['unseen']);
    expect(expectOk(await h.methods['fields.list']({})).idleSchemeUse).toEqual({ [FX_FIELD.customerImpact]: 'unseen' });

    const h2 = harness();
    const twice = onlyInIdleScheme((s) => {
      s.fieldSchemes.push({ id: '3', name: 'Old lab field scheme', description: null, isDefault: false, projectIds: [], fieldIds: [], reportedFieldsCount: 0 });
      s.stages.fieldSchemes.warnings.push(unseenProjectWarning({ id: '2', name: 'Service desk lab field scheme' }, '10099', 'LAB'));
      s.stages.fieldSchemes.warnings.push(unseenProjectWarning({ id: '3', name: 'Old lab field scheme' }, '10099', 'LAB'));
    });
    await storeSnapshot(h2.store, twice);
    expect((expectOk(await h2.methods['field.options']({ fieldId: FX_FIELD.customerImpact })) as FieldOptionsAnswer).idleSchemes.map((s) => s.use)).toEqual(['maybeUnseen']);
  });

  it('a field-configuration snapshot has no idle schemes', async () => {
    const h = harness();
    await storeSnapshot(h.store, fieldConfigurationsSnapshot());
    expect((expectOk(await h.methods['field.options']({ fieldId: FX_FIELD.severity })) as FieldOptionsAnswer).idleSchemes).toEqual([]);
    expect(expectOk(await h.methods['fields.list']({})).idleSchemeUse).toEqual({});
  });
});

describe('fields.list: a field a used scheme holds only for work types its projects do not use, and a scheme a project the app cannot see uses also holds', () => {
  /**
   * Customer impact out of the ITS scheme, held by the Quillbrook Apps scheme only for "General request" (which APPS
   * does not use), and by scheme 2, which no listed project uses.
   */
  function workTypesAndIdle(extra?: (s: Snapshot) => void): Snapshot {
    const snap = fixtureSnapshot();
    const ci = FX_FIELD.customerImpact;
    for (const s of snap.fieldSchemes) if (s.id === FX_SCHEME.its) s.fieldIds = s.fieldIds.filter((f) => f !== ci);
    snap.fieldSchemeItems = snap.fieldSchemeItems.filter((i) => i.fieldId !== ci);
    snap.fieldSchemeItems.push({ schemeId: FX_SCHEME.apps, fieldId: ci, isRequired: false, workTypeIds: ['10016'], workTypeRequired: [{ workTypeId: '10016', isRequired: false }], canRemove: true, canChangeRequired: true });
    snap.fieldSchemes.push({ id: '2', name: 'Service desk lab field scheme', description: null, isDefault: false, projectIds: [], fieldIds: [ci], reportedFieldsCount: 31 });
    extra?.(snap);
    return snap;
  }

  it('the field reaches no listed project; unseenSchemeUseOfUsedFields marks it "unseen" (or "maybeUnseen"), idleSchemeUse leaves it out', async () => {
    const { unseenProjectWarning } = await import('../src/crawl/field-schemes');
    const h = harness();
    await storeSnapshot(h.store, workTypesAndIdle((s) => s.stages.fieldSchemes.warnings.push(unseenProjectWarning({ id: '2', name: 'Service desk lab field scheme' }, '10099', 'LAB'))));
    const list = expectOk(await h.methods['fields.list']({}));
    const ci = list.fields.find((f) => f.field.id === FX_FIELD.customerImpact);
    expect(ci?.projectReach).toBe(0);
    expect(ci?.counts.fieldConfigs).toBeGreaterThan(0);
    expect(list.idleSchemeUse).toEqual({});
    expect(list.unseenSchemeUseOfUsedFields).toEqual({ [FX_FIELD.customerImpact]: 'unseen' });

    const h2 = harness();
    await storeSnapshot(h2.store, workTypesAndIdle((s) => {
      s.fieldSchemes.push({ id: '3', name: 'Old lab field scheme', description: null, isDefault: false, projectIds: [], fieldIds: [], reportedFieldsCount: 0 });
      s.stages.fieldSchemes.warnings.push(unseenProjectWarning({ id: '2', name: 'Service desk lab field scheme' }, '10099', 'LAB'));
      s.stages.fieldSchemes.warnings.push(unseenProjectWarning({ id: '3', name: 'Old lab field scheme' }, '10099', 'LAB'));
    }));
    expect(expectOk(await h2.methods['fields.list']({})).unseenSchemeUseOfUsedFields).toEqual({ [FX_FIELD.customerImpact]: 'maybeUnseen' });
  });

  it('a scheme no project uses at all adds nothing to unseenSchemeUseOfUsedFields (work types are then the whole reason)', async () => {
    const h = harness();
    await storeSnapshot(h.store, workTypesAndIdle());
    const list = expectOk(await h.methods['fields.list']({}));
    expect(list.idleSchemeUse).toEqual({});
    expect(list.unseenSchemeUseOfUsedFields).toEqual({});
    expect(idleSchemeUseMaps(workTypesAndIdle())).toEqual({ idleOnly: {}, alsoUsed: {} });
  });
});

describe("fields.list in pages, each answer under Forge's 5 MB invoke answer limit", () => {
  const NAMES = ['Customer tier', 'Escalation team', 'Vendor ticket reference', 'Root cause category', 'Change window', 'Billing region'];
  /** The fixture with `n` more custom fields (realistic names, as a large site has them). */
  function manyFields(n: number): Snapshot {
    const snap = fixtureSnapshot();
    const base = snap.fields.find((f) => f.id === FX_FIELD.affectedService) as Snapshot['fields'][number];
    for (let i = 0; i < n; i++) {
      const num = 20000 + i;
      const name = `${NAMES[i % NAMES.length] as string} ${Math.floor(i / NAMES.length) + 1}`;
      snap.fields.push({ ...base, id: `customfield_${num}`, name, clauseNames: [name, `cf[${num}]`] });
    }
    return snap;
  }
  const wireBytes = (a: unknown) => Buffer.byteLength(JSON.stringify(a), 'utf8');

  it('10,000 more custom fields: every answer is under 4.5 MB, and the pages joined are the whole list in order', async () => {
    const h = harness();
    const snap = manyFields(10_000);
    await storeSnapshot(h.store, snap);
    const pages: Answer<unknown>[] = [];
    const joined: FieldSummary[] = [];
    let offset: number | undefined = 0;
    while (offset !== undefined) {
      const a = await h.methods['fields.list']({ offset });
      pages.push(a);
      const v = expectOk(a);
      expect(v.total).toBe(snap.fields.length);
      expect(v.asOf).toBe(snap.asOf);
      joined.push(...v.fields);
      offset = v.nextOffset;
      expect(pages.length).toBeLessThan(10);
    }
    expect(pages.length).toBeGreaterThan(1);
    for (const a of pages) expect(wireBytes(a)).toBeLessThan(4_500_000);
    expect(joined).toEqual(fieldSummaries(snap));

    // the page joins them the same way
    const { wholeFieldsList } = await import('../ui/src/hooks');
    const whole = expectOk(await wholeFieldsList({ invoke: (m, p) => h.methods[m](p) as never }));
    expect(whole.fields).toEqual(fieldSummaries(snap));
    expect(whole.nextOffset).toBeUndefined();
  }, 120000);

  it('a page holds what fits its budget (at least one field), and each map only that page\'s fields', () => {
    const snap = fixtureSnapshot();
    const fields = fieldSummaries(snap);
    const maps = { idleOnly: { [fields[1]!.field.id]: 'none' as const }, alsoUsed: { [fields[3]!.field.id]: 'unseen' as const } };
    const one = fieldsListPage(snap.asOf, fields, maps, 0, 10);
    expect(one.fields).toHaveLength(1);
    expect(one.nextOffset).toBe(1);
    expect(one.idleSchemeUse).toEqual({});
    const second = fieldsListPage(snap.asOf, fields, maps, 1, 10);
    expect(second.idleSchemeUse).toEqual(maps.idleOnly);
    expect(second.unseenSchemeUseOfUsedFields).toEqual({});
    // a budget that fits two fields: the answer never goes over it
    const two = utf8Length(JSON.stringify(fieldsListPage(snap.asOf, fields.slice(0, 2), { idleOnly: {}, alsoUsed: {} }, 0))) + 100;
    const page = fieldsListPage(snap.asOf, fields, { idleOnly: {}, alsoUsed: {} }, 0, two);
    expect(page.fields).toHaveLength(2);
    expect(utf8Length(JSON.stringify(page))).toBeLessThanOrEqual(two);
    // the whole list in one page under the default budget, with no next offset
    const all = fieldsListPage(snap.asOf, fields, maps, 0);
    expect(all.fields).toEqual(fields);
    expect(all.nextOffset).toBeUndefined();
    expect(FIELDS_LIST_ANSWER_BUDGET).toBeLessThan(4_500_000);
    // past the end: an empty last page
    expect(fieldsListPage(snap.asOf, fields, maps, fields.length + 5)).toEqual({ asOf: snap.asOf, fields: [], idleSchemeUse: {}, unseenSchemeUseOfUsedFields: {}, unplacedAvailability: {}, outsideSchemeReach: {}, globalContextTeamManaged: {}, total: fields.length });
  });

  it('a malformed offset is BAD_PAYLOAD before the store is read', async () => {
    const h = harness();
    for (const offset of [-1, 1.5, '2', Number.NaN, null]) expectError(await h.methods['fields.list']({ offset }), 'BAD_PAYLOAD');
    // no snapshot: a good offset reads the store and finds none
    expectError(await h.methods['fields.list']({ offset: 0 }), 'NO_SNAPSHOT');
  });
});

describe('fields.list on a large field-schemes site answers well inside the 25 s resolver limit', () => {
  const NAMES = ['Customer tier', 'Escalation team', 'Vendor ticket reference', 'Root cause category', 'Change window', 'Billing region'];
  const TEAMS = ['Payments', 'Checkout', 'Mobile', 'Data platform', 'Identity'];
  /**
   * The fixture plus 2,000 custom fields and 500 company-managed projects on 10 field schemes that each hold every field:
   * a mid-size site whose admins add fields to every scheme. Each scheme's field list is as long as the site's.
   */
  function largeSchemesSite(): Snapshot {
    const snap = fixtureSnapshot();
    const base = snap.fields.find((f) => f.id === FX_FIELD.affectedService) as Snapshot['fields'][number];
    for (let i = 0; i < 2000; i++) {
      const num = 20000 + i;
      const name = `${NAMES[i % NAMES.length] as string} ${Math.floor(i / NAMES.length) + 1}`;
      snap.fields.push({ ...base, id: `customfield_${num}`, name, clauseNames: [name, `cf[${num}]`] });
    }
    const workTypeIds = snap.workTypes.map((w) => w.id);
    const projectIds: string[] = [];
    for (let i = 0; i < 500; i++) {
      const id = String(30000 + i);
      projectIds.push(id);
      snap.projects.push({ id, key: `PL${i}`, name: `${TEAMS[i % TEAMS.length] as string} ${Math.floor(i / TEAMS.length) + 1}`, typeKey: 'software', simplified: false });
      snap.projectWorkTypes.push({ projectId: id, workTypeIds });
    }
    const fieldIds = snap.fields.map((f) => f.id);
    for (let k = 0; k < 10; k++) {
      snap.fieldSchemes.push({
        id: String(500 + k), name: `${TEAMS[k % TEAMS.length] as string} field scheme ${k + 1}`, description: null, isDefault: false,
        projectIds: projectIds.filter((_, i) => i % 10 === k), fieldIds, reportedFieldsCount: fieldIds.length,
      });
    }
    return snap;
  }

  it('2,000 custom fields x 500 projects x 10 schemes holding every field: fields.list answers in under 3 s, with every field\'s reach and scheme count', async () => {
    const h = harness();
    const snap = largeSchemesSite();
    await storeSnapshot(h.store, snap);
    const t0 = performance.now();
    const list = expectOk(await h.methods['fields.list']({}));
    const ms = performance.now() - t0;
    expect(list.total).toBe(snap.fields.length);
    expect(list.nextOffset).toBeUndefined();
    const added = list.fields.find((f) => f.field.id === 'customfield_20007');
    // on the 500 new projects only (the fixture's schemes do not hold it), in all 10 new schemes, each with live projects
    expect(added?.projectReach).toBe(500);
    expect(added?.counts.fieldConfigs).toBe(10);
    // Forge's resolver function stops at 25 s on a slower CPU than a developer machine: the budget leaves room for that
    expect(ms).toBeLessThan(3000);
  }, 120_000);
});

describe('field.options carries the field\'s own row of the field list, so the Field page reads no fields.list page', () => {
  it('summary equals the fields.list row; a field the snapshot lacks is FIELD_NOT_FOUND', async () => {
    const h = harness();
    const snap = fixtureSnapshot();
    await storeSnapshot(h.store, snap);
    const list = expectOk(await h.methods['fields.list']({}));
    for (const row of list.fields) {
      const opts = expectOk(await h.methods['field.options']({ fieldId: row.field.id })) as FieldOptionsAnswer;
      expect(opts.summary, row.field.id).toEqual(row);
    }
    expectError(await h.methods['field.options']({ fieldId: 'customfield_19999' }), 'FIELD_NOT_FOUND');
  });

  it('the fixture transport answers the same summary', async () => {
    const t = createFixtureTransport();
    const a = await t.invoke('field.options', { fieldId: FX_FIELD.severity });
    const list = await t.invoke('fields.list', {});
    expect((expectOk(a) as FieldOptionsAnswer).summary).toEqual(expectOk(list).fields.find((f) => f.field.id === FX_FIELD.severity));
  });
});

describe("Jira's hourly app quota: a 429 that a retry in a moment cannot get past names when to try again", () => {
  const quota429 = (headers: Record<string, string>): JiraFetch => async () => ({ status: 429, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => '' });

  it('jiraLongWaitOf: a quota reason waits until now plus Retry-After (rounded up to the minute), or the next full UTC hour without one; a burst 429 is not a long wait', () => {
    const at = new Date('2026-12-20T14:29:13.000Z');
    const res = (status: number, headers: Record<string, string>) => ({ status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null } });
    expect(jiraLongWaitOf(res(429, { 'ratelimit-reason': 'jira-quota-global-based', 'retry-after': '1847' }), at)).toEqual({ until: new Date('2026-12-20T15:00:00.000Z'), quota: true });
    expect(jiraLongWaitOf(res(429, { 'ratelimit-reason': 'jira-quota-tenant-based' }), at)).toEqual({ until: new Date('2026-12-20T15:00:00.000Z'), quota: true });
    expect(jiraLongWaitOf(res(429, { 'retry-after': '600' }), at)).toEqual({ until: new Date('2026-12-20T14:40:00.000Z'), quota: false });
    expect(jiraLongWaitOf(res(429, { 'ratelimit-reason': 'jira-burst-based', 'retry-after': '5' }), at)).toBeNull();
    expect(jiraLongWaitOf(res(429, {}), at)).toBeNull();
    expect(jiraLongWaitOf(res(503, { 'retry-after': '600' }), at)).toBeNull();
    expect(longWaitTime({ until: new Date('2026-12-20T15:00:00.000Z'), quota: true }, at)).toBe('15:00 UTC');
    expect(longWaitTime({ until: new Date('2026-12-21T00:00:00.000Z'), quota: true }, new Date('2026-12-20T23:40:00.000Z'))).toBe('00:00 UTC on 2026-12-21');
  });

  it('the admin gate says the hourly limit is used up and when to try again, not "in a moment"; a burst 429 keeps the old message', async () => {
    const at = new Date('2026-12-20T14:29:13.000Z');
    const check = jiraAdminCheck(quota429({ 'ratelimit-reason': 'jira-quota-global-based', 'retry-after': '1847' }), () => at);
    await expect(check('712020:admin')).rejects.toMatchObject({
      code: ADMIN_CHECK_FAILED,
      message: 'Config Truth could not check that you are a Jira admin: Jira’s hourly limit on this app’s calls is used up. Try again after 15:00 UTC.',
    });
    // through the definitions: every method answers it
    const h = harness({ fetch: quota429({ 'ratelimit-reason': 'jira-quota-global-based', 'retry-after': '1847' }), now: at });
    const defs = buildResolverDefinitions(h.deps);
    const a = (await defs({ call: { functionKey: 'crawl.status', payload: {} as never }, context: {} as never }, { installContext: 'ari:cloud:jira::site/aaaa', principal: { accountId: '712020:admin' } })) as Answer<unknown>;
    expect(a).toEqual({ ok: false, error: { code: ADMIN_CHECK_FAILED, message: 'Config Truth could not check that you are a Jira admin: Jira’s hourly limit on this app’s calls is used up. Try again after 15:00 UTC.', retryAt: '2026-12-20T15:00:00.000Z' } });
    await expect(jiraAdminCheck(quota429({ 'ratelimit-reason': 'jira-burst-based', 'retry-after': '2' }), () => at)('a')).rejects.toMatchObject({
      message: 'Config Truth could not check that you are a Jira admin: Jira answered 429 to the permission check. Try again in a moment.',
    });
  });

  it('field.valueCount: a quota 429 is a note with the time and no Try again', async () => {
    const at = new Date('2026-12-20T14:29:13.000Z');
    const h = harness({ fetch: quota429({ 'ratelimit-reason': 'jira-quota-global-based', 'retry-after': '1847' }), now: at });
    const v = expectOk(await h.methods['field.valueCount']({ fieldId: 'customfield_10031' }));
    expect(v.count).toBeNull();
    expect(v.note).toBe('Jira’s hourly limit on this app’s calls is used up, so no count is shown. Try again after 15:00 UTC.');
    expect(valueCountNoteAsksRetry(v.note)).toBe(false);
    // a burst 429 still asks to try again in a moment
    const b = harness({ fetch: quota429({ 'ratelimit-reason': 'jira-burst-based', 'retry-after': '2' }), now: at });
    expect(valueCountNoteAsksRetry(expectOk(await b.methods['field.valueCount']({ fieldId: 'customfield_10031' })).note)).toBe(true);
  });
});

describe('locked fields on a field-configuration site: Restrict to projects is refused, as delete and rename are', () => {
  it('field.impact refuses narrowContext of Rank and Story points estimate with LOCKED_CONTEXT_REFUSAL; the fixture transport answers the same; an unlocked field is judged', async () => {
    const h = harness();
    const snap = quillbrookSnapshot();
    await storeSnapshot(h.store, snap);
    const fx = createFixtureTransport();
    fx.backend.snapshot = quillbrookSnapshot();
    fx.backend.latest = { runId: snap.runId, asOf: snap.asOf };
    expect(LOCKED_CONTEXT_REFUSAL).toBe('Jira locks this field: its contexts cannot be changed.');
    for (const fieldId of [F.rank, F.storyPoints]) {
      expect(snap.fields.find((f) => f.id === fieldId)?.isLocked).toBe(true);
      for (const keepProjectIds of [[], [P.APPS]]) {
        const change = { kind: 'narrowContext', keepProjectIds };
        const err = expectError(await h.methods['field.impact']({ fieldId, change }), 'BAD_REQUEST');
        expect(err.message).toBe(LOCKED_CONTEXT_REFUSAL);
        const fa = await fx.invoke('field.impact', { fieldId, change: change as never });
        expect(fa.ok ? null : fa.error).toEqual(err);
      }
      expect(() => checkChangeAgainst(snap, { kind: 'narrowContext', keepProjectIds: [] }, fieldId)).toThrow(LOCKED_CONTEXT_REFUSAL);
    }
    // an unlocked field with a global context (Severity) is still judged
    expect(expectOk(await h.methods['field.impact']({ fieldId: F.severity, change: { kind: 'narrowContext', keepProjectIds: [P.APPS] } })).change).toEqual({ kind: 'narrowContext', keepProjectIds: [P.APPS] });
    // without the field id the lock is not known, so nothing is refused for it
    expect(() => checkChangeAgainst(snap, { kind: 'narrowContext', keepProjectIds: [] })).not.toThrow();
    // on a field-schemes site the change is not one Jira has at all: that refusal comes first, also for a locked field
    const schemes = harness();
    await storeSnapshot(schemes.store, fixtureSnapshot());
    expect(expectError(await schemes.methods['field.impact']({ fieldId: FX_FIELD.rank, change: { kind: 'narrowContext', keepProjectIds: [] } }), 'NOT_ON_THIS_SITE').message).toBe(FIELD_SCHEMES_REFUSAL);
  });
});

describe('Jira\'s hourly app quota is recognised by one test, shared by the crawl and the resolver', () => {
  it('resolver-deps re-exports src/jira/fetch.ts\'s jiraLongWaitOf and longWaitTime (the same functions), and the admin check names the time from them', async () => {
    const fetchMod = await import('../src/jira/fetch');
    const deps = await import('../src/resolver-deps');
    expect(deps.jiraLongWaitOf).toBe(fetchMod.jiraLongWaitOf);
    expect(deps.longWaitTime).toBe(fetchMod.longWaitTime);
    expect(deps.JIRA_QUOTA_REASON_PREFIX).toBe(fetchMod.JIRA_QUOTA_REASON_PREFIX);
    expect(deps.LONG_RETRY_AFTER_S).toBe(fetchMod.LONG_RETRY_AFTER_S);
    const at = new Date('2026-12-20T14:29:13.000Z');
    const res = { status: 429, headers: { get: (h: string) => ({ 'ratelimit-reason': 'jira-quota-tenant-based', 'retry-after': '1847' } as Record<string, string>)[h.toLowerCase()] ?? null } };
    const wait = fetchMod.jiraLongWaitOf(res, at);
    expect(wait).not.toBeNull();
    // the crawl's stage error and the admin check say the same cause and the same time
    const err = new fetchMod.JiraLongWaitError('/rest/api/3/field/search', '', wait!, at);
    expect(err.message).toContain('Jira’s hourly limit on this app’s calls is used up');
    expect(err.message).toContain('15:00 UTC');
    await expect(jiraAdminCheck(async () => res as never, () => at)('712020:admin')).rejects.toMatchObject({
      message: 'Config Truth could not check that you are a Jira admin: Jira’s hourly limit on this app’s calls is used up. Try again after 15:00 UTC.',
    });
  });
});

describe('project keys that are reserved JQL words: the issue-search JQL quotes each key Jira does not read bare', () => {
  // A read-only probe on the test site (22 Dec 2026, strict jql/parse): a bare reserved word in a project list is
  // refused ("'GO' is a reserved JQL word ..."; IS gives "Expecting either a value, list or function but got 'IS'"),
  // and the quoted form parses. This fake check applies that rule to every `project in (...)` list it is given.
  const RESERVED = new Set(['GO', 'IS', 'SET', 'VIEW', 'USER', 'MAX', 'START']);
  function reservedWordErrors(jql: string): string[] {
    const out: string[] = [];
    for (const m of jql.matchAll(/project in \(([^()]*)\)/g)) {
      for (const k of (m[1] ?? '').split(',').map((s) => s.trim())) {
        if (!RESERVED.has(k)) continue;
        out.push(k === 'IS'
          ? `Error in the JQL Query: Expecting either a value, list or function but got 'IS'. You must surround 'IS' in quotation marks to use it as a value. (line 1, character 19)`
          : `Error in the JQL Query: '${k}' is a reserved JQL word. You must surround it in quotation marks to use it in a query. (line 1, character 19)`);
      }
    }
    return out;
  }
  /** The fixture with PAPI's key changed to GO and PDASH's to IS: both use the Default field scheme. */
  function reservedKeySnapshot(): Snapshot {
    const snap = fixtureSnapshot();
    const keys: Record<string, string> = { PAPI: 'GO', PDASH: 'IS' };
    return { ...snap, projects: snap.projects.map((p) => (keys[p.key] ? { ...p, key: keys[p.key] as string } : p)) };
  }
  const T = FX_FIELD.targetReleaseDate;
  const QUOTED = 'project in ("GO", "IS") AND cf[10118] is EMPTY';

  it('Make required: the data row\'s evidence, its Open link and the live count all use the quoted keys, and the count parses clean', async () => {
    const f = countingJira({ status: 200, body: { count: 3 } }, reservedWordErrors);
    const h = harness({ fetch: f.fetch });
    await storeSnapshot(h.store, reservedKeySnapshot());
    const rep = unpackImpactReport(expectOk(await h.methods['field.impact']({ fieldId: T, change: { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.default, required: true } })));
    const row = rep.groups.filter((g) => g.area === 'data').flatMap((g) => g.items).find((it) => it.evidence !== null && / is EMPTY$/.test(it.evidence));
    expect(row?.evidence).toBe(QUOTED);
    expect(row?.link).toBe(`/issues/?jql=${encodeURIComponent(QUOTED)}`);
    expect(reservedWordErrors(row?.evidence ?? '')).toEqual([]);
    const v = expectOk(await h.methods['field.valueCount']({ fieldId: T, requiredIn: { schemeId: FX_SCHEME.default } }));
    expect(v).toEqual({ count: 3, approximate: true, jql: QUOTED, note: VALUE_COUNT_APPROXIMATE_NOTE });
    expect(JSON.parse(f.calls[0]?.init?.body ?? '{}')).toEqual({ queries: [QUOTED] });
    expect(JSON.parse(f.calls[1]?.init?.body ?? '{}')).toEqual({ jql: QUOTED });
    // emptyValuesJql gives the same text the page's row shows (the page shows the count only on the row whose evidence it is)
    expect(emptyValuesJql(reservedKeySnapshot(), T, { schemeId: FX_SCHEME.default })).toBe(row?.evidence);
  });

  it('Remove from field scheme: the "may hold values" row\'s link quotes the keys; a filter\'s own JQL is left as written', async () => {
    const h = harness();
    await storeSnapshot(h.store, reservedKeySnapshot());
    const rep = unpackImpactReport(expectOk(await h.methods['field.impact']({ fieldId: T, change: { kind: 'removeFromFieldScheme', schemeId: FX_SCHEME.default } })));
    const issueRows = rep.groups.flatMap((g) => g.items).filter((it) => it.objectKind === 'issues');
    expect(issueRows.length).toBeGreaterThan(0);
    for (const it of issueRows) {
      const jql = decodeURIComponent((it.link ?? '').replace(/^\/issues\/\?jql=/, ''));
      expect(jql, it.what).toContain('project in ("GO", "IS")');
      expect(reservedWordErrors(jql), it.what).toEqual([]);
    }
    // a filter row's evidence is the filter's JQL exactly as saved, never rewritten
    const sev = unpackImpactReport(expectOk(await h.methods['field.impact']({ fieldId: FX_FIELD.severity, change: { kind: 'delete' } })));
    const filterRow = sev.groups.flatMap((g) => g.items).find((it) => it.objectKind === 'filter' && it.objectId === '10052');
    expect(filterRow?.evidence).toMatch(/^project in \(APPS, ITS\) AND Severity = "S1 Critical"/);
  });

  it('the fixture preview gives the same quoted JQL and link', async () => {
    const tr = createFixtureTransport();
    const a = await tr.invoke('field.impact', { fieldId: FX_FIELD.severity, change: { kind: 'setRequiredInFieldScheme', schemeId: FX_SCHEME.its, required: true } });
    if (!a.ok) throw new Error('expected ok');
    const row = unpackImpactReport(a.value as ImpactAnswer).groups.flatMap((g) => g.items).find((it) => it.objectKind === 'issues');
    expect(row?.evidence).toBe('project in (ITS) AND cf[10114] is EMPTY');
    expect(row?.link).toBe(`/issues/?jql=${encodeURIComponent('project in (ITS) AND cf[10114] is EMPTY')}`);
  });

  it('quoteJqlProjectKeys quotes only the keys Jira does not read bare, escapes quotes and backslashes, and gives quoted JQL back unchanged', () => {
    expect(quoteJqlProjectKeys('project in (GO, PDASH) AND cf[10118] is EMPTY')).toBe('project in ("GO", PDASH) AND cf[10118] is EMPTY');
    expect(quoteJqlProjectKeys('((project in (IS) AND issuetype in (10012)) OR (project in (APPS, SET) AND issuetype in (10049))) AND cf[1] is EMPTY'))
      .toBe('((project in ("IS") AND issuetype in (10012)) OR (project in (APPS, "SET") AND issuetype in (10049))) AND cf[1] is EMPTY');
    const once = quoteJqlProjectKeys('project in (VIEW, USER) AND cf[2] is not EMPTY');
    expect(once).toBe('project in ("VIEW", "USER") AND cf[2] is not EMPTY');
    expect(quoteJqlProjectKeys(once)).toBe(once);
    expect(jqlProjectKey('A"B\\C')).toBe('"A\\"B\\\\C"');
    // no project list: unchanged
    expect(quoteJqlProjectKeys('cf[10114] is not EMPTY')).toBe('cf[10114] is not EMPTY');
  });

  it('jqlProjectKey: an ordinary key stays bare; a reserved word (any case), EMPTY, NULL, DURING, a stop word, a lower-case or digit-led key is quoted', () => {
    for (const k of ['APPS', 'PDASH', 'ITS', 'OPS', 'DEV', 'HR', 'A1', 'AB_C', 'EVER', 'NOW', 'THAN']) expect(jqlProjectKey(k), k).toBe(k);
    // refused bare on the test site (22 Dec 2026, strict jql/parse), or read as the keyword (EMPTY, NULL)
    for (const k of ['GO', 'IS', 'DO', 'IF', 'ON', 'TO', 'SET', 'MAX', 'USER', 'VIEW', 'START', 'WAS', 'CHANGED', 'DURING', 'ORDER', 'BY', 'AND', 'OR', 'NOT', 'IN', 'EMPTY', 'NULL', 'TRUE', 'CF', 'NOTIN', 'LIKE']) expect(jqlProjectKey(k), k).toBe(`"${k}"`);
    // stop words Atlassian lists, and keys Jira would not read as written
    for (const k of ['IT', 'NO', 'THE', 'ALL', 'go', 'Apps', '1A', 'A-B', 'A B']) expect(jqlProjectKey(k), k).toBe(`"${k}"`);
  });

  it('the issue-search link of a scheme with 520 four-letter keys stays under Jira\'s 8,190-character limit (only keys that need quotes are quoted)', () => {
    const keys = Array.from({ length: 520 }, (_, i) => `P${String(i).padStart(3, '0')}`.replace(/\d/g, (d) => String.fromCharCode(65 + Number(d))));
    expect(new Set(keys).size).toBe(520);
    const jql = quoteJqlProjectKeys(`project in (${keys.join(', ')}) AND cf[10118] is EMPTY`);
    expect(jql).toBe(`project in (${keys.join(', ')}) AND cf[10118] is EMPTY`);
    const link = `/issues/?jql=${encodeURIComponent(jql)}`;
    // the probe measured 5,259 characters for this link bare (200) and 8,379 with every key quoted (414)
    expect(link.length).toBeLessThan(8190);
  });

  it('a JQL check error that is not about the field (a reserved word) says Jira rejected the JQL, never that the field cannot be counted', async () => {
    const reserved = reservedWordErrors('project in (GO) AND cf[1] is EMPTY');
    expect(unsupportedJqlNote(reserved)).toBe(`Jira rejected the JQL, so no count is shown: ${reserved[0]}`);
    expect(unsupportedJqlNote(["The value 'NOPE' does not exist for the field 'project'."])).toBe("Jira rejected the JQL, so no count is shown: The value 'NOPE' does not exist for the field 'project'.");
    // an operator error, or one naming the field, still says the field cannot be counted
    expect(unsupportedJqlNote(["The operator 'is' is not supported by the 'cf[10019]' field."])).toMatch(/^Jira cannot count this field's values with JQL: /);
    expect(unsupportedJqlNote(["Field 'cf[10003]' is not searchable."])).toMatch(/^Jira cannot count this field's values with JQL: /);
    // through field.valueCount: a check refusing the JQL for another reason gives that note
    const h = harness({ fetch: countingJira({ status: 200, body: { count: 0 } }, reserved).fetch });
    const v = expectOk(await h.methods['field.valueCount']({ fieldId: 'customfield_10117' }));
    expect(v.count).toBeNull();
    expect(v.note).toBe(`Jira rejected the JQL, so no count is shown: ${reserved[0]}`);
  });
});

describe('a refused admin check for a long wait names the time in a field the page can read (retryAt)', () => {
  const at = new Date('2026-12-20T14:29:13.000Z');
  const quota429 = (headers: Record<string, string>): JiraFetch => async () => ({ status: 429, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null }, text: async () => '' });
  const callStatus = async (fetch: JiraFetch) => {
    const h = harness({ fetch, now: at });
    const defs = buildResolverDefinitions(h.deps);
    return (await defs({ call: { functionKey: 'crawl.status', payload: {} as never }, context: {} as never }, { installContext: 'ari:cloud:jira::site/aaaa', principal: { accountId: '712020:admin' } })) as Answer<unknown>;
  };

  it('the hourly quota: ADMIN_CHECK_FAILED with retryAt at the time Jira named', async () => {
    const a = await callStatus(quota429({ 'ratelimit-reason': 'jira-quota-tenant-based' }));
    expect(a.ok).toBe(false);
    if (a.ok) return;
    expect(a.error.code).toBe(ADMIN_CHECK_FAILED);
    expect(a.error.retryAt).toBe('2026-12-20T15:00:00.000Z');
  });

  it('a Retry-After over a minute: retryAt too; a burst 429 or an outage: no retryAt', async () => {
    const long = await callStatus(quota429({ 'retry-after': '600' }));
    expect(!long.ok && long.error.retryAt).toBe('2026-12-20T14:40:00.000Z');
    const burst = await callStatus(quota429({ 'ratelimit-reason': 'jira-burst-based', 'retry-after': '2' }));
    expect(!burst.ok && 'retryAt' in burst.error).toBe(false);
    const outage = await callStatus(async () => ({ status: 503, headers: { get: () => null }, text: async () => '' }));
    expect(!outage.ok && outage.error.code).toBe(ADMIN_CHECK_FAILED);
    expect(!outage.ok && 'retryAt' in outage.error).toBe(false);
  });
});

describe('crawl.start on a stalled waiting run whose resume push the queue refuses', () => {
  async function staleWaitingRun(store: SnapshotStore): Promise<string> {
    const st = pendingStatus('r-wait', '2026-12-22T08:30:00.000Z');
    const old = new Date(NOW.getTime() - STALE_RUN_MS - 60_000).toISOString();
    st.lastEventAt = old;
    st.stages.contexts.status = 'running';
    await store.setCurrent(st);
    await store.setCrawlWait(nextCrawlWait(null, 'r-wait', 'contexts', '3', { until: new Date(NOW.getTime() + 20 * 60_000), quota: true }));
    await store.setExpectedEvent({ runId: 'r-wait', stage: 'contexts', cursor: waitCursor(2, '3') });
    return old;
  }

  it('answers the refusal and leaves the run stale (live false, its old lastEventAt), so Continue crawl can be pressed again', async () => {
    const h = harness();
    let refuse = true;
    const pushed: unknown[] = [];
    const deps: ResolverDeps = {
      ...h.deps,
      enqueueCrawlEvent: async (event) => {
        if (refuse) throw new Error('Too many requests: the queue refused the push');
        pushed.push(event);
      },
    };
    const methods = buildResolverMethods(deps);
    const old = await staleWaitingRun(h.store);
    expect(expectOk(await methods['crawl.status']({})).live).toBe(false);
    const a = await methods['crawl.start']({});
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.error.message).toContain('the queue refused the push');
    const after = expectOk(await methods['crawl.status']({}));
    expect(after.live).toBe(false);
    expect(after.current?.state).toBe('running');
    expect(after.current?.lastEventAt).toBe(old);
    expect(h.enqueued).toEqual([]);
    // the next press tries the resume again (not CRAWL_RUNNING), and goes on with the same run once the queue takes it
    refuse = false;
    expect(expectOk(await methods['crawl.start']({})).runId).toBe('r-wait');
    expect(pushed).toEqual([{ runId: 'r-wait', stage: 'contexts', cursor: waitCursor(2, '3') }]);
    expect(h.enqueued).toEqual([]);
  });

  it('a status another event moved on since the resume wrote it is left as it is', async () => {
    const h = harness();
    const later = new Date(NOW.getTime() + 1000).toISOString();
    const deps: ResolverDeps = {
      ...h.deps,
      enqueueCrawlEvent: async () => {
        // a copy of the wait event arrives meanwhile and refreshes the run
        const cur = await h.store.getCurrent();
        if (cur) await h.store.setCurrent({ ...cur, lastEventAt: later });
        throw new Error('Too many requests: the queue refused the push');
      },
    };
    await staleWaitingRun(h.store);
    expect((await buildResolverMethods(deps)['crawl.start']({})).ok).toBe(false);
    expect((await h.store.getCurrent())?.lastEventAt).toBe(later);
  });
});

describe('field.options says when the site runs field schemes that the crawl could not read', () => {
  it('schemesUnread is true only on a field-schemes site whose Field schemes stage did not finish, so the Field page needs no coverage call', async () => {
    const answerFor = async (snap: Snapshot) => {
      const h = harness();
      await storeSnapshot(h.store, snap);
      return expectOk(await h.methods['field.options']({ fieldId: FX_FIELD.severity })) as FieldOptionsAnswer;
    };
    const unread = unknownModelSnapshot();
    unread.stages.fieldConfigs = { ...unread.stages.fieldConfigs, status: 'skipped', error: null, warnings: [NOT_USED_WARNING] };
    const a = await answerFor(unread);
    expect(a.fieldModel).toBe('unknown');
    expect(a.schemesUnread).toBe(true);
    // the model is unknown and the Field configurations stage did not say the site runs field schemes: not said
    const other = unknownModelSnapshot();
    other.stages.fieldConfigs = { ...other.stages.fieldConfigs, status: 'failed', error: 'Jira answered 503 on /rest/api/3/fieldconfiguration', warnings: [] };
    const b = await answerFor(other);
    expect(b.fieldModel).toBe('unknown');
    expect(b.schemesUnread).toBe(false);
    expect((await answerFor(fixtureSnapshot())).schemesUnread).toBe(false);
    expect((await answerFor(fieldConfigurationsSnapshot())).schemesUnread).toBe(false);
  });
});

describe('crawl.start on a waiting run that went silent: continued only while recent, and never when the page asks for a new run', () => {
  /** A run waiting at fieldSchemes since 09:10 (projects, fields, contexts, screens done), with its wait records. */
  async function waitingRun(store: SnapshotStore, lastEventAt: string): Promise<void> {
    const st = pendingStatus('r-old', '2026-12-22T08:30:00.000Z');
    st.lastEventAt = lastEventAt;
    for (const s of ['projects', 'fields', 'contexts', 'screens'] as const) st.stages[s].status = 'done';
    st.stages.fieldSchemes.status = 'running';
    await store.setCurrent(st);
    await store.setCrawlWait(nextCrawlWait(null, 'r-old', 'fieldSchemes', '3', { until: new Date('2026-12-22T10:00:00.000Z'), quota: true }));
    await store.setExpectedEvent({ runId: 'r-old', stage: 'fieldSchemes', cursor: waitCursor(2, '3') });
  }
  function withPushes(h: ReturnType<typeof harness>) {
    const pushed: unknown[] = [];
    const deps: ResolverDeps = { ...h.deps, enqueueCrawlEvent: async (event) => void pushed.push(event) };
    return { pushed, methods: buildResolverMethods(deps) };
  }

  it('a waiting run silent for a month gets a new run id: nothing of the old run is pushed, and crawl.status says it cannot be continued', async () => {
    const monthLater = new Date('2027-01-22T09:10:00.000Z');
    const h = harness({ now: monthLater });
    await waitingRun(h.store, '2026-12-22T09:10:00.000Z');
    const { pushed, methods } = withPushes(h);
    const st = expectOk(await methods['crawl.status']({}));
    expect(st.live).toBe(false);
    expect(st.resumable).toBe(false);
    const { runId } = expectOk(await methods['crawl.start']({}));
    expect(runId).not.toBe('r-old');
    expect(pushed).toEqual([]);
    expect(h.enqueued).toEqual([runId]);
    const now = await h.store.getCurrent();
    expect(now?.runId).toBe(runId);
    expect(Object.values(now?.stages ?? {}).every((s) => s.status === 'pending')).toBe(true);
  });

  it('the bound is RESUME_WAITING_RUN_MS of silence: just inside it the run goes on, at it a new run starts', async () => {
    const last = '2026-12-22T09:10:00.000Z';
    const inside = harness({ now: new Date(Date.parse(last) + RESUME_WAITING_RUN_MS - 60_000) });
    await waitingRun(inside.store, last);
    const a = withPushes(inside);
    expect(expectOk(await a.methods['crawl.status']({})).resumable).toBe(true);
    expect(expectOk(await a.methods['crawl.start']({})).runId).toBe('r-old');
    expect(a.pushed).toEqual([{ runId: 'r-old', stage: 'fieldSchemes', cursor: waitCursor(2, '3') }]);
    const at = harness({ now: new Date(Date.parse(last) + RESUME_WAITING_RUN_MS) });
    await waitingRun(at.store, last);
    const b = withPushes(at);
    expect(expectOk(await b.methods['crawl.status']({})).resumable).toBe(false);
    expect(expectOk(await b.methods['crawl.start']({})).runId).not.toBe('r-old');
    expect(b.pushed).toEqual([]);
  });

  it('{ fresh: true } (Start a new crawl) starts a new run even when the waiting run could be continued', async () => {
    const h = harness({ now: new Date('2026-12-22T10:30:00.000Z') });
    await waitingRun(h.store, '2026-12-22T09:10:00.000Z');
    const { pushed, methods } = withPushes(h);
    expect(expectOk(await methods['crawl.status']({})).resumable).toBe(true);
    const { runId } = expectOk(await methods['crawl.start']({ fresh: true }));
    expect(runId).not.toBe('r-old');
    expect(pushed).toEqual([]);
    expect(h.enqueued).toEqual([runId]);
    // the new run is live: a second press is refused, and crawl.status says nothing about continuing
    expectError(await methods['crawl.start']({}), 'CRAWL_RUNNING');
    expect('resumable' in expectOk(await methods['crawl.status']({}))).toBe(false);
  });

  it('{ fresh: true } on a live run is still refused with CRAWL_RUNNING', async () => {
    const h = harness();
    await h.store.setCurrent({ ...pendingStatus('r1', NOW.toISOString()), lastEventAt: NOW.toISOString() });
    expectError(await h.methods['crawl.start']({ fresh: true }), 'CRAWL_RUNNING');
    expect(h.enqueued).toEqual([]);
  });

  it('a payload other than {} or { fresh: boolean } is BAD_PAYLOAD, and nothing is started', async () => {
    const h = harness();
    for (const bad of [{ fresh: 'yes' }, { fresh: true, runId: 'r1' }, ['fresh'], 'fresh', 3]) {
      expectError(await h.methods['crawl.start'](bad), 'BAD_PAYLOAD');
    }
    expect(h.enqueued).toEqual([]);
    expect(await h.store.getCurrent()).toBeNull();
    expect(crawlStartPayloadOf(undefined)).toEqual({ fresh: false });
    expect(crawlStartPayloadOf({})).toEqual({ fresh: false });
    expect(crawlStartPayloadOf({ fresh: false })).toEqual({ fresh: false });
    expect(crawlStartPayloadOf({ fresh: true })).toEqual({ fresh: true });
  });

  it('waitingRunResumable: only a stalled running run whose own wait records are kept', async () => {
    const now = new Date('2026-12-22T10:30:00.000Z');
    const h = harness({ now });
    await waitingRun(h.store, '2026-12-22T09:10:00.000Z');
    expect(await waitingRunResumable(h.store, await h.store.getCurrent(), now)).toBe(true);
    // live (a recent event): not stalled
    expect(await waitingRunResumable(h.store, { ...(await h.store.getCurrent())!, lastEventAt: now.toISOString() }, now)).toBe(false);
    // the wait record names another run
    await h.store.setCrawlWait(nextCrawlWait(null, 'r-other', 'fieldSchemes', '3', { until: new Date('2026-12-22T10:00:00.000Z'), quota: true }));
    expect(await waitingRunResumable(h.store, await h.store.getCurrent(), now)).toBe(false);
    // a stalled run that was not waiting: crawl.status says false, and Start crawl replaces it
    const h2 = harness({ now });
    await h2.store.setCurrent({ ...pendingStatus('r2', '2026-12-22T08:30:00.000Z'), lastEventAt: '2026-12-22T09:10:00.000Z' });
    const m2 = withPushes(h2);
    expect(expectOk(await m2.methods['crawl.status']({})).resumable).toBe(false);
    expect(expectOk(await m2.methods['crawl.start']({})).runId).not.toBe('r2');
  });
});

describe('a live run waiting on this site\'s hourly share: Start a new crawl replaces it, nothing else does', () => {
  // A share wait counts toward no limit of the run's waits, so a large site's crawl waits hour after hour and its delayed
  // wait events keep it live the whole time. Start a new crawl ({ fresh: true }) is the way out.
  const STARTED = '2026-12-22T09:00:00.000Z';
  const NOW_IN_WAIT = new Date('2026-12-22T19:10:00.000Z');
  const UNTIL = new Date('2026-12-22T20:01:00.000Z');

  /** A run 10 hours in, waiting at fieldConfigs checkpoint '12' for the next hour on this site's share. */
  async function shareWaitingRun(store: SnapshotStore, o: { share?: boolean; until?: Date; lastEventAt?: string } = {}): Promise<void> {
    const until = o.until ?? UNTIL;
    const st = pendingStatus('r-long', STARTED);
    st.lastEventAt = o.lastEventAt ?? '2026-12-22T19:05:00.000Z';
    for (const s of ['projects', 'fields', 'contexts', 'screens', 'fieldSchemes'] as const) st.stages[s].status = 'done';
    st.stages.fieldConfigs.status = 'running';
    const line = o.share === false
      ? waitingWarning('fieldConfigs', { until, quota: true }, until, NOW_IN_WAIT)
      : shareWaitingWarning('fieldConfigs', HOURLY_SHARE_POINTS, until, NOW_IN_WAIT, true);
    st.stages.fieldConfigs.warnings = [line];
    await store.setCurrent(st);
    await store.setCrawlWait(o.share === false
      ? nextCrawlWait(null, 'r-long', 'fieldConfigs', '12', { until: new Date(until.getTime() - 60_000), quota: true })
      : nextShareWait(null, 'r-long', 'fieldConfigs', '12', until));
    await store.setExpectedEvent({ runId: 'r-long', stage: 'fieldConfigs', cursor: waitCursor(3, '12') });
  }

  it('crawl.status says the live run is replaceable; crawl.start {} is still CRAWL_RUNNING; { fresh: true } starts a new run and clears the old wait records', async () => {
    const h = harness({ now: NOW_IN_WAIT });
    await shareWaitingRun(h.store);
    const st = expectOk(await h.methods['crawl.status']({}));
    expect(st.live).toBe(true);
    expect(st.replaceable).toBe(true);
    const refused = expectError(await h.methods['crawl.start']({}), 'CRAWL_RUNNING');
    expect(refused.message).toContain('can be replaced with Start a new crawl');
    expect(h.enqueued).toEqual([]);
    const { runId } = expectOk(await h.methods['crawl.start']({ fresh: true }));
    expect(runId).not.toBe('r-long');
    expect(h.enqueued).toEqual([runId]);
    expect((await h.store.getCurrent())?.runId).toBe(runId);
    expect(await h.store.getCrawlWait()).toBeNull();
    expect(await h.store.getExpectedEvent()).toBeNull();
    // the new run is live and not waiting: a second Start a new crawl is refused
    expect(expectOk(await h.methods['crawl.status']({})).replaceable).toBeUndefined();
    expectError(await h.methods['crawl.start']({ fresh: true }), 'CRAWL_RUNNING');
  });

  it('the old run\'s queued wait event does nothing once the new run is current', async () => {
    const early = harness({ now: NOW_IN_WAIT });
    await shareWaitingRun(early.store);
    const { runId } = expectOk(await early.methods['crawl.start']({ fresh: true }));
    const pushed: unknown[] = [];
    const out = await runCrawlEvent({ runId: 'r-long', stage: 'fieldConfigs', cursor: waitCursor(3, '12') }, {
      store: early.store, fetch: fakeFetch().fetch, runners: [], enqueue: async (e) => void pushed.push(e), now: () => new Date(UNTIL.getTime() + 5_000),
    });
    expect(out).toEqual({ ran: [], handedOver: false });
    expect(pushed).toEqual([]);
    expect((await early.store.getCurrent())?.runId).toBe(runId);
    expect(early.enqueued).toEqual([runId]);
  });

  it('not replaceable: a wait Jira asked for (bounded by MAX_WAITS), the last SHARE_REPLACE_MARGIN_MS of a share wait, or wait records of another run', async () => {
    const jira = harness({ now: NOW_IN_WAIT });
    await shareWaitingRun(jira.store, { share: false });
    expect(expectOk(await jira.methods['crawl.status']({})).replaceable).toBeUndefined();
    expectError(await jira.methods['crawl.start']({ fresh: true }), 'CRAWL_RUNNING');

    const lateNow = new Date(UNTIL.getTime() - SHARE_REPLACE_MARGIN_MS);
    const late = harness({ now: lateNow });
    await shareWaitingRun(late.store, { lastEventAt: new Date(lateNow.getTime() - 60_000).toISOString() });
    expect(expectOk(await late.methods['crawl.status']({})).replaceable).toBe(false);
    expectError(await late.methods['crawl.start']({ fresh: true }), 'CRAWL_RUNNING');
    expect(late.enqueued).toEqual([]);

    const other = harness({ now: NOW_IN_WAIT });
    await shareWaitingRun(other.store);
    await other.store.setExpectedEvent({ runId: 'r-other', stage: 'fieldConfigs', cursor: waitCursor(3, '12') });
    expect(await shareWaitReplaceable(other.store, await other.store.getCurrent(), NOW_IN_WAIT)).toBe(false);
    expectError(await other.methods['crawl.start']({ fresh: true }), 'CRAWL_RUNNING');
  });

  it('crawl.status sends replaceableUntil, the wait\'s end less SHARE_REPLACE_MARGIN_MS; after it Start a new crawl is refused with its own message', async () => {
    // the last wait event before the wait ends is due at its end, so the wait's end closes the window
    const lastHopAt = new Date('2026-12-22T19:52:00.000Z');
    const h = harness({ now: lastHopAt });
    await shareWaitingRun(h.store, { lastEventAt: '2026-12-22T19:50:00.000Z' });
    const st = expectOk(await h.methods['crawl.status']({}));
    expect(st.replaceable).toBe(true);
    expect(st.replaceableUntil).toBe(new Date(UNTIL.getTime() - SHARE_REPLACE_MARGIN_MS).toISOString());
    expect(st.nextCheckAt).toBeUndefined();
    expect(st.replaceCheckAt).toBeUndefined();
    // earlier in the wait the next wait event comes first: the window closes SHARE_HOP_GUARD_MS before it
    const mid = harness({ now: NOW_IN_WAIT });
    await shareWaitingRun(mid.store);
    const midSt = expectOk(await mid.methods['crawl.status']({}));
    expect(midSt.replaceable).toBe(true);
    expect(midSt.replaceableUntil).toBe('2026-12-22T19:19:30.000Z');
    expect(midSt.nextCheckAt).toBe('2026-12-22T19:20:00.000Z');
    expect(midSt.replaceCheckAt).toBe('2026-12-22T19:20:20.000Z');
    // one second past it: not replaceable, no time sent, and Start a new crawl says the run goes on by itself
    const lateNow = new Date(UNTIL.getTime() - SHARE_REPLACE_MARGIN_MS + 1000);
    const late = harness({ now: lateNow });
    await shareWaitingRun(late.store, { lastEventAt: new Date(lateNow.getTime() - 60_000).toISOString() });
    const lateSt = expectOk(await late.methods['crawl.status']({}));
    expect(lateSt.replaceable).toBe(false);
    expect(lateSt.replaceableUntil).toBeUndefined();
    const refused = expectError(await late.methods['crawl.start']({ fresh: true }), 'CRAWL_RUNNING');
    expect(refused.message).toBe(SHARE_WAIT_ENDING_REFUSAL);
    expect(refused.message).not.toContain('can be replaced with Start a new crawl');
    expect(late.enqueued).toEqual([]);
    // Start crawl (no fresh) on the same run keeps the general message
    expect(expectError(await late.methods['crawl.start']({}), 'CRAWL_RUNNING').message).toContain('until 2 minutes before it goes on');
  });

  it('a share wait between two stages (the next stage still pending) is replaceable too', async () => {
    // the real consumer: the projects stage (one call, 40 projects: 41 points) spends a share of 30, so the run waits
    // before the fields stage starts, with no checkpoint (cursor null)
    const t0 = Date.parse('2026-12-22T09:10:00.000Z');
    const clock = { t: t0 };
    const h = harness({ now: new Date(t0) });
    const st = pendingStatus('r-big', new Date(t0).toISOString());
    st.lastEventAt = new Date(t0).toISOString();
    await h.store.setCurrent(st);
    const projects = Array.from({ length: 40 }, (_, i) => ({ id: String(10000 + i), key: `TEAM${i}`, name: `Team ${i + 1}`, projectTypeKey: 'software', simplified: false }));
    const jira: JiraFetch = async (path) => {
      clock.t += 200;
      const url = new URL(`https://example.com${path}`);
      const body = url.pathname === '/rest/api/3/project/search' ? { startAt: 0, maxResults: 100, total: projects.length, isLast: true, values: projects } : {};
      return { status: url.pathname === '/rest/api/3/project/search' ? 200 : 404, headers: { get: () => null }, text: async () => JSON.stringify(body) };
    };
    await runCrawlEvent({ runId: 'r-big' }, {
      store: h.store, fetch: jira, runners: [projectsStage, fieldsStage], enqueue: async () => undefined, now: () => new Date(clock.t), hourlySharePoints: 30,
    });
    const cur = await h.store.getCurrent();
    expect(cur?.stages.projects.status).toBe('done');
    expect(cur?.stages.fields.status).toBe('pending');
    expect(cur?.stages.fields.warnings.some((w) => w.startsWith('fields: waiting: ') && w.includes('starts this stage after'))).toBe(true);
    const wait = await h.store.getCrawlWait();
    expect(wait).toMatchObject({ runId: 'r-big', stage: 'fields', cursor: null, share: true });
    const now = new Date(clock.t + 60_000);
    expect(await shareWaitReplaceable(h.store, cur, now)).toBe(true);
    const deps: ResolverDeps = { ...h.deps, now: () => now };
    const methods = buildResolverMethods(deps);
    const status = expectOk(await methods['crawl.status']({}));
    expect(status.live).toBe(true);
    expect(status.replaceable).toBe(true);
    // the earlier of the wait's end less the margin and the half minute before the run's next wait event
    const hop = nextShareHopDueMs(cur!, Date.parse(wait!.until))!;
    expect(status.replaceableUntil).toBe(new Date(Math.min(Date.parse(wait!.until) - SHARE_REPLACE_MARGIN_MS, hop - SHARE_HOP_GUARD_MS)).toISOString());
    const { runId } = expectOk(await methods['crawl.start']({ fresh: true }));
    expect(runId).not.toBe('r-big');
    expect(h.enqueued).toEqual([runId]);
    expect(await h.store.getCrawlWait()).toBeNull();
  });

  it('a pending stage with a share line is not replaceable when the wait record names another stage', async () => {
    const h = harness({ now: NOW_IN_WAIT });
    await shareWaitingRun(h.store);
    const st = (await h.store.getCurrent())!;
    // the line moves to a stage that has not started; the wait record still names fieldConfigs
    st.stages.fieldConfigs.status = 'done';
    st.stages.fieldConfigs.warnings = [];
    st.stages.workflows.warnings = [shareWaitingWarning('workflows', HOURLY_SHARE_POINTS, UNTIL, NOW_IN_WAIT, false)];
    await h.store.setCurrent(st);
    expect(await shareWaitReplaceable(h.store, st, NOW_IN_WAIT)).toBe(false);
    expect(expectOk(await h.methods['crawl.status']({})).replaceable).toBe(false);
    expectError(await h.methods['crawl.start']({ fresh: true }), 'CRAWL_RUNNING');
  });
});

describe('Start a new crawl and the wait events of the run it replaces', () => {
  // A run waiting on this site's share stays live through a chain of delayed wait events, one at most every 900 s. Each
  // one reads the run's status and wait records, then writes the status back and pushes the next. A replace that falls
  // between those reads and writes would be undone: the old run written back over the new one, and the new run's
  // queued event turned away. crawl.start keeps clear of the next event, and checks after queuing that its run is
  // still the current one.
  const STARTED = '2026-12-22T09:00:00.000Z';
  const LAST = '2026-12-22T19:05:00.000Z';
  const UNTIL = new Date('2026-12-22T20:01:00.000Z');
  /** the next wait event: LAST plus the 900 s it was pushed with */
  const HOP_DUE = Date.parse(LAST) + 900_000;
  const EVENT = { runId: 'r-long', stage: 'fieldConfigs' as const, cursor: waitCursor(3, '12') };

  async function shareWaitingRun(store: SnapshotStore, lastEventAt = LAST): Promise<void> {
    const st = pendingStatus('r-long', STARTED);
    st.lastEventAt = lastEventAt;
    for (const s of ['projects', 'fields', 'contexts', 'screens', 'fieldSchemes'] as const) st.stages[s].status = 'done';
    st.stages.fieldConfigs.status = 'running';
    st.stages.fieldConfigs.warnings = [shareWaitingWarning('fieldConfigs', HOURLY_SHARE_POINTS, UNTIL, new Date(lastEventAt), true)];
    await store.setCurrent(st);
    await store.setCrawlWait(nextShareWait(null, 'r-long', 'fieldConfigs', '12', UNTIL));
    await store.setExpectedEvent(EVENT);
  }

  it('nextShareHopDueMs is when the consumer pushed the next wait event for: its lastEventAt plus the delay it pushed with', async () => {
    const at = new Date(HOP_DUE);
    const h = harness({ now: at });
    await shareWaitingRun(h.store);
    expect(nextShareHopDueMs((await h.store.getCurrent())!, UNTIL.getTime())).toBe(HOP_DUE);
    // the real consumer handles that event and pushes the next one: the formula gives the time it pushed it for
    const pushed: { event: unknown; delay: number | undefined }[] = [];
    await runCrawlEvent(EVENT, { store: h.store, fetch: fakeFetch().fetch, runners: [], enqueue: async (event, o) => void pushed.push({ event, delay: o?.delayInSeconds }), now: () => at });
    const after = (await h.store.getCurrent())!;
    expect(after.lastEventAt).toBe(at.toISOString());
    expect(pushed).toHaveLength(1);
    expect(nextShareHopDueMs(after, UNTIL.getTime())).toBe(at.getTime() + pushed[0]!.delay! * 1000);
    // near the end of the wait the delay is the time left
    expect(nextShareHopDueMs({ ...after, lastEventAt: '2026-12-22T19:58:00.000Z' }, UNTIL.getTime())).toBe(UNTIL.getTime());
    expect(nextShareHopDueMs({ ...after, lastEventAt: null }, UNTIL.getTime())).toBeNull();
  });

  it('refused within SHARE_HOP_GUARD_MS of the next wait event, and while that event is due but not yet handled; nothing is cleared or queued', async () => {
    for (const at of [HOP_DUE - SHARE_HOP_GUARD_MS, HOP_DUE, HOP_DUE + SHARE_HOP_LATE_MS - 1000]) {
      const h = harness({ now: new Date(at) });
      await shareWaitingRun(h.store);
      const st = expectOk(await h.methods['crawl.status']({}));
      expect(st.live).toBe(true);
      const refused = expectError(await h.methods['crawl.start']({ fresh: true }), 'CRAWL_RUNNING');
      expect(refused.message).toBe(SHARE_WAIT_HOP_REFUSAL);
      expect(h.enqueued).toEqual([]);
      expect((await h.store.getCurrent())?.runId).toBe('r-long');
      expect(await h.store.getCrawlWait()).not.toBeNull();
      expect(await h.store.getExpectedEvent()).toEqual(EVENT);
    }
    // a second before the guard: replaced
    const ok = harness({ now: new Date(HOP_DUE - SHARE_HOP_GUARD_MS - 1000) });
    await shareWaitingRun(ok.store);
    const { runId } = expectOk(await ok.methods['crawl.start']({ fresh: true }));
    expect((await ok.store.getCurrent())?.runId).toBe(runId);
    // once the event has been handled (lastEventAt moved on), the next one is 900 s later and the replace is open again
    const moved = harness({ now: new Date(HOP_DUE + 60_000) });
    await shareWaitingRun(moved.store, new Date(HOP_DUE).toISOString());
    expect(expectOk(await moved.methods['crawl.start']({ fresh: true })).runId).not.toBe('r-long');
  });

  it('crawl.status offers Start a new crawl exactly when crawl.start replaces the run, from before the next wait event until the run is stalled', async () => {
    // every 15 s from a minute before the event is due until the run counts as stalled (last event plus STALE_RUN_MS),
    // with the event never handled (a lost event): the page's offer and crawl.start's answer agree at every moment
    const stale = Date.parse(LAST) + STALE_RUN_MS;
    for (let at = HOP_DUE - 60_000; at < stale; at += 15_000) {
      const h = harness({ now: new Date(at) });
      await shareWaitingRun(h.store);
      const st = expectOk(await h.methods['crawl.status']({}));
      expect(st.live).toBe(true);
      const started = await h.methods['crawl.start']({ fresh: true });
      expect(started.ok, new Date(at).toISOString()).toBe(st.replaceable === true);
      if (st.replaceable === true) {
        // the page stops offering it at replaceableUntil, before the event's guard
        expect(Date.parse(st.replaceableUntil!)).toBe(HOP_DUE - SHARE_HOP_GUARD_MS);
        expect(at).toBeLessThan(HOP_DUE - SHARE_HOP_GUARD_MS);
        continue;
      }
      expect(st.replaceableUntil).toBeUndefined();
      expect(st.nextCheckAt).toBe(new Date(HOP_DUE).toISOString());
      if (at < HOP_DUE + SHARE_HOP_LATE_MS) {
        expect(st.replaceHeld).toBe('due');
        expect(st.replaceCheckAt).toBe(new Date(at < HOP_DUE + SHARE_HOP_READ_MARGIN_MS ? HOP_DUE + SHARE_HOP_READ_MARGIN_MS : HOP_DUE + SHARE_HOP_LATE_MS).toISOString());
        expect(st.staleAt).toBeUndefined();
        expect(expectError(started, 'CRAWL_RUNNING').message).toBe(SHARE_WAIT_HOP_REFUSAL);
      } else {
        // late: no "in a minute"; it says when a new crawl can be started if the run stays silent
        expect(st.replaceHeld).toBe('late');
        expect(st.staleAt).toBe(new Date(stale).toISOString());
        expect(st.replaceCheckAt).toBe(new Date(stale + 1000).toISOString());
        const message = expectError(started, 'CRAWL_RUNNING').message;
        expect(message).toBe(shareWaitLateRefusal(st.nextCheckAt!, st.staleAt!, new Date(at)));
        expect(message).toBe("The waiting crawl's check due at 19:20 UTC has not been recorded yet, so the crawl cannot be replaced now. If the check comes, Start a new crawl can replace it. If the crawl stays silent, a new crawl can be started from 19:25 UTC, 20 minutes after its last check.");
        expect(message).not.toContain('in a minute');
      }
      expect(h.enqueued).toEqual([]);
      expect(await h.store.getCrawlWait()).not.toBeNull();
    }
    // at the stalled time the run is no longer live, and Start a new crawl starts a new run
    const h = harness({ now: new Date(stale) });
    await shareWaitingRun(h.store);
    expect(expectOk(await h.methods['crawl.status']({})).live).toBe(false);
    expect(expectOk(await h.methods['crawl.start']({ fresh: true })).runId).not.toBe('r-long');
  });

  it('shareReplaceState: the stalled time in the late refusal is rounded up to the minute, and carries the date when it is another UTC day', () => {
    const st = pendingStatus('r-long', STARTED);
    st.lastEventAt = '2026-12-22T23:50:30.000Z';
    const until = Date.parse('2026-12-23T01:00:00.000Z');
    // before the event: replaceable until half a minute before it
    expect(shareReplaceState(st, until, new Date('2026-12-22T23:59:00.000Z'))).toEqual({
      replaceable: true, replaceableUntil: '2026-12-23T00:05:00.000Z', nextCheckAt: '2026-12-23T00:05:30.000Z', replaceCheckAt: '2026-12-23T00:05:50.000Z',
    });
    // the event not handled 90 s after it was due: late
    const late = shareReplaceState(st, until, new Date('2026-12-23T00:07:00.000Z'));
    expect(late).toEqual({ replaceable: false, replaceHeld: 'late', nextCheckAt: '2026-12-23T00:05:30.000Z', staleAt: '2026-12-23T00:10:30.000Z', replaceCheckAt: '2026-12-23T00:10:31.000Z' });
    expect(shareWaitLateRefusal(late.nextCheckAt!, late.staleAt!, new Date('2026-12-22T23:59:00.000Z'))).toContain('due at 00:05 UTC on 2026-12-23');
    expect(shareWaitLateRefusal(late.nextCheckAt!, late.staleAt!, new Date('2026-12-23T00:07:00.000Z'))).toContain('started from 00:11 UTC, 20 minutes');
  });

  it('shareReplaceState: a wait event 90 to 140 s before the wait ends leaves no window after it, so nothing is promised again', () => {
    const st = pendingStatus('r-long', STARTED);
    // recorded at 10:43:00 until 11:00:00: the event due at 10:58:00 is 120 s before the end, and the window after it
    // (until 10:58:00) is gone before the page would read again (10:58:20)
    st.lastEventAt = '2026-12-22T10:43:00.000Z';
    const until = Date.parse('2026-12-22T11:00:00.000Z');
    expect(shareWindowEndsAtHop(Date.parse('2026-12-22T10:58:00.000Z'), until)).toBe(true);
    expect(shareReplaceState(st, until, new Date('2026-12-22T10:57:00.000Z'))).toEqual({ replaceable: true, replaceableUntil: '2026-12-22T10:57:30.000Z' });
    // from the event's guard on: neither replaceable nor held ('due' would promise an offer that never comes)
    expect(shareReplaceState(st, until, new Date('2026-12-22T10:57:45.000Z'))).toEqual({ replaceable: false });
    expect(shareReplaceState(st, until, new Date('2026-12-22T10:58:10.000Z'))).toEqual({ replaceable: false });
    // the edges: 140 s before the end the window after the event would end at the page's read (none left); 141 s leaves one
    const hop = Date.parse('2026-12-22T10:58:00.000Z');
    expect(shareWindowEndsAtHop(hop, hop + 140_000)).toBe(true);
    expect(shareWindowEndsAtHop(hop, hop + 141_000)).toBe(false);
    st.lastEventAt = '2026-12-22T10:42:59.000Z';
    expect(shareReplaceState(st, Date.parse('2026-12-22T11:00:20.000Z'), new Date('2026-12-22T10:57:40.000Z'))).toEqual({
      replaceable: false, replaceHeld: 'due', nextCheckAt: '2026-12-22T10:57:59.000Z', replaceCheckAt: '2026-12-22T10:58:19.000Z',
    });
  });

  it('crawl.status and crawl.start agree when the last wait event leaves no window: replaceable until its guard, then refused as ending, never "in a minute"', async () => {
    // UNTIL is 20:01:00; an event recorded at 19:44:10 pushes the next for 19:59:10, 110 s before the end
    const last = '2026-12-22T19:44:10.000Z';
    const hop = Date.parse(last) + 900_000;
    for (let at = hop - 60_000; at < UNTIL.getTime(); at += 5_000) {
      const h = harness({ now: new Date(at) });
      await shareWaitingRun(h.store, last);
      const st = expectOk(await h.methods['crawl.status']({}));
      expect(st.live).toBe(true);
      expect(st.replaceHeld, new Date(at).toISOString()).toBeUndefined();
      expect(st.replaceCheckAt).toBeUndefined();
      expect(st.nextCheckAt).toBeUndefined();
      const started = await h.methods['crawl.start']({ fresh: true });
      expect(started.ok, new Date(at).toISOString()).toBe(st.replaceable === true);
      if (st.replaceable === true) {
        expect(st.replaceableUntil).toBe(new Date(hop - SHARE_HOP_GUARD_MS).toISOString());
        continue;
      }
      const message = expectError(started, 'CRAWL_RUNNING').message;
      expect(message).toBe(SHARE_WAIT_ENDING_REFUSAL);
      expect(message).not.toContain('in a minute');
      expect(h.enqueued).toEqual([]);
    }
  });

  it('the old run written back while the new one was queued: CRAWL_RUNNING with its own message, and the old run keeps its wait record', async () => {
    const at = new Date('2026-12-22T19:10:00.000Z');
    const h = harness({ now: at });
    await shareWaitingRun(h.store);
    const old = (await h.store.getCurrent())!;
    const wait = await h.store.getCrawlWait();
    // a wait event of the old run that read its records before the replace writes its status and next event after it
    const deps: ResolverDeps = {
      ...h.deps,
      enqueueCrawl: async (id) => {
        h.enqueued.push(id);
        await h.store.setCurrent({ ...old, lastEventAt: at.toISOString() });
        await h.store.setExpectedEvent({ ...EVENT, cursor: waitCursor(4, '12') });
      },
    };
    const refused = expectError(await buildResolverMethods(deps)['crawl.start']({ fresh: true }), 'CRAWL_RUNNING');
    expect(refused.message).toBe(REPLACED_RUN_KEPT_REFUSAL);
    expect(h.enqueued).toHaveLength(1);
    expect((await h.store.getCurrent())?.runId).toBe('r-long');
    // the wait record the replace cleared is back, so the old run's next wait event goes on waiting
    expect(await h.store.getCrawlWait()).toEqual(wait);
    expect(await h.store.getExpectedEvent()).toEqual({ ...EVENT, cursor: waitCursor(4, '12') });
    // the new run's queued event finds another run current and does nothing
    const out = await runCrawlEvent({ runId: h.enqueued[0]! }, { store: h.store, fetch: fakeFetch().fetch, runners: [], enqueue: async () => undefined, now: () => at });
    expect(out).toEqual({ ran: [], handedOver: false });
  });

  it('another start wrote its run while this one was queued: CRAWL_RUNNING, not the run id', async () => {
    const h = harness();
    const deps: ResolverDeps = {
      ...h.deps,
      enqueueCrawl: async (id) => {
        h.enqueued.push(id);
        await h.store.setCurrent(pendingStatus('20261220T031500Z-zzzz', NOW.toISOString()));
      },
    };
    const refused = expectError(await buildResolverMethods(deps)['crawl.start']({}), 'CRAWL_RUNNING');
    expect(refused.message).toBe(OTHER_RUN_STARTED_REFUSAL);
    expect((await h.store.getCurrent())?.runId).toBe('20261220T031500Z-zzzz');
  });

  it('a real wait event interleaved with the replace: the answer always agrees with the run that is current afterwards', async () => {
    const at = new Date('2026-12-22T19:10:00.000Z');
    const h = harness({ now: at });
    await shareWaitingRun(h.store);
    // the wait event (a copy delivered early, as no delayed event is) stops after it read the wait record, until the
    // replace has queued its run
    let reached!: () => void;
    const atWait = new Promise<void>((r) => (reached = r));
    let release!: () => void;
    const go = new Promise<void>((r) => (release = r));
    let paused = false;
    const hopStore = new Proxy(h.store, {
      get(target, key, receiver) {
        if (key === 'getCrawlWait' && !paused) {
          return async () => {
            paused = true;
            const w = await target.getCrawlWait();
            reached();
            await go;
            return w;
          };
        }
        const v = Reflect.get(target, key, receiver);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const hop = runCrawlEvent(EVENT, { store: hopStore, fetch: fakeFetch().fetch, runners: [], enqueue: async () => undefined, now: () => at });
    await atWait;
    const deps: ResolverDeps = {
      ...h.deps,
      enqueueCrawl: async (id) => {
        h.enqueued.push(id);
        release();
        await hop;
      },
    };
    const answer = await buildResolverMethods(deps)['crawl.start']({ fresh: true });
    await hop;
    const current = await h.store.getCurrent();
    const newRun = h.enqueued[0]!;
    if (answer.ok) {
      // the wait event saw the replace and wrote nothing over it
      expect(answer.value.runId).toBe(newRun);
      expect(current?.runId).toBe(newRun);
    } else {
      expect(answer.error.message).toBe(REPLACED_RUN_KEPT_REFUSAL);
      expect(current?.runId).toBe('r-long');
      expect((await h.store.getCrawlWait())?.runId).toBe('r-long');
      expect((await h.store.getExpectedEvent())?.runId).toBe('r-long');
      expect(await runCrawlEvent({ runId: newRun }, { store: h.store, fetch: fakeFetch().fetch, runners: [], enqueue: async () => undefined, now: () => at })).toEqual({ ran: [], handedOver: false });
    }
  });
});

describe('crawl.status on a stalled waiting run whose wait record cannot be read', () => {
  it('answers resumable false with resumableUnread true, not as if the record were gone; a read that works answers without it', async () => {
    const now = new Date('2026-12-22T10:30:00.000Z');
    const h = harness({ now });
    const st = pendingStatus('r-old', '2026-12-22T08:30:00.000Z');
    st.lastEventAt = '2026-12-22T09:10:00.000Z';
    st.stages.fieldSchemes.status = 'running';
    st.stages.fieldSchemes.warnings = [shareWaitingWarning('fieldSchemes', HOURLY_SHARE_POINTS, new Date('2026-12-22T10:01:00.000Z'), new Date('2026-12-22T09:10:00.000Z'), true)];
    await h.store.setCurrent(st);
    await h.store.setCrawlWait(nextShareWait(null, 'r-old', 'fieldSchemes', '3', new Date('2026-12-22T10:01:00.000Z')));
    await h.store.setExpectedEvent({ runId: 'r-old', stage: 'fieldSchemes', cursor: waitCursor(2, '3') });
    let fail = true;
    const store = new Proxy(h.store, {
      get(target, key, receiver) {
        if (key === 'getCrawlWait' && fail) return async () => Promise.reject(new Error('Too many requests'));
        const v = Reflect.get(target, key, receiver);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const methods = buildResolverMethods({ ...h.deps, store, enqueueCrawlEvent: async () => undefined });
    const unread = expectOk(await methods['crawl.status']({}));
    expect(unread.live).toBe(false);
    expect(unread.resumable).toBe(false);
    expect(unread.resumableUnread).toBe(true);
    fail = false;
    const read = expectOk(await methods['crawl.status']({}));
    expect(read.resumable).toBe(true);
    expect('resumableUnread' in read).toBe(false);
    // records really gone: false, and still not unread
    await h.store.clearCrawlWait();
    const gone = expectOk(await methods['crawl.status']({}));
    expect(gone.resumable).toBe(false);
    expect('resumableUnread' in gone).toBe(false);
  });

  it('a stalled run that shows no waiting line answers plain resumable false when the read fails: nothing to continue, so no resumableUnread', async () => {
    const now = new Date('2026-12-22T10:30:00.000Z');
    const h = harness({ now });
    // its consumer stopped mid-stage without reporting: no stage says it waits
    const st = pendingStatus('r-dead', '2026-12-22T09:00:00.000Z');
    st.lastEventAt = '2026-12-22T10:00:00.000Z';
    st.stages.projects.status = 'done';
    st.stages.fields.status = 'running';
    await h.store.setCurrent(st);
    const store = new Proxy(h.store, {
      get(target, key, receiver) {
        if (key === 'getCrawlWait' || key === 'getExpectedEvent') return async () => Promise.reject(new Error('Too many requests'));
        const v = Reflect.get(target, key, receiver);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
    const answer = expectOk(await buildResolverMethods({ ...h.deps, store, enqueueCrawlEvent: async () => undefined })['crawl.status']({}));
    expect(answer.live).toBe(false);
    expect(answer.resumable).toBe(false);
    expect('resumableUnread' in answer).toBe(false);
    // the same run with a waiting line on its running stage: unread, as above
    st.stages.fields.warnings = [waitingWarning('fields', { until: new Date('2026-12-22T11:00:00.000Z'), quota: true }, new Date('2026-12-22T11:00:00.000Z'), new Date('2026-12-22T10:00:00.000Z'), true)];
    await h.store.setCurrent(st);
    const waiting = expectOk(await buildResolverMethods({ ...h.deps, store, enqueueCrawlEvent: async () => undefined })['crawl.status']({}));
    expect(waiting.resumableUnread).toBe(true);
    expect(showsWaitingLine(st)).toBe(true);
    expect(showsWaitingLine(pendingStatus('r-new', '2026-12-22T09:00:00.000Z'))).toBe(false);
  });
});
