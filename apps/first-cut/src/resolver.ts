// The resolver: the ten methods of src/api.ts over the store and the Jira seam. Every method answers `Answer<T>`;
// a thrown error becomes `{ ok: false, error: { code, message } }` and never a stack trace. An AnswerError carries its
// own code and plain message (BAD_REQUEST for a malformed change, NOT_ON_THIS_SITE for a change that does not fit the
// site's field model); otherwise the code is the error's message when that message is an UPPER_SNAKE token
// (FIELD_NOT_FOUND, NO_SNAPSHOT, CRAWL_RUNNING, ...), else INTERNAL. The error answer and the payload checks live in
// src/resolver-deps.ts, which the fixture transport (ui/src/transport-fixture.ts) uses too.
//
// Every method Forge dispatches first passes an admin gate (makeAdminGate): the caller's accountId must hold Jira's
// global ADMINISTER permission, else the answer is FORBIDDEN (ADMIN_CHECK_FAILED when Jira does not answer the check).
//
// No @forge platform import here: `buildResolverDefinitions(deps)` takes the seams, and src/index.ts passes the Forge
// adapters. @forge/resolver itself is a plain dispatcher (no platform calls), so it runs in tests as it does in Forge.
import Resolver from '@forge/resolver';
import type { Answer, AnswerOf, FieldSummary, MethodName, PayloadOf } from './api';
import { METHOD_NAMES } from './api';
import { fieldOptions, fieldSummaries, impactOf } from './impact/engine';
import type { JiraFetch } from './jira/fetch';
import type { CrawlStatus, Snapshot } from './model/types';
import { emptySnapshot, numericFieldId } from './model/types';
import type { SnapshotStore } from './store/snapshot-store';
import {
  ADMIN_CHECK_FAILED, ERROR_MESSAGES, FORBIDDEN, JQL_CHECK_PATH, checkChangeAgainst, coverageOf, emptyValuesJql, fieldIdOf, jiraAdminCheck, jqlCheckErrorsOf, makeRunId, mergeAutomationImportPart,
  parseAutomationImport, parseChange, parseValueCountPayload, toAnswerError, uncountableAnswer, valueCountStatusNote, withWorkTypesByScheme,
} from './resolver-deps';
import type { AdminCheck, FieldOptionsAnswer } from './resolver-deps';

export {
  ADMIN_CHECK_FAILED,
  AnswerError,
  BAD_REQUEST,
  ERROR_MESSAGES,
  FORBIDDEN,
  jiraAdminCheck,
  FIELD_CONFIGURATIONS_REFUSAL,
  FIELD_NAME_MAX,
  LOCKED_FIELD_REFUSAL,
  NAME_TOO_LONG_REFUSAL,
  NOTHING_NEWLY_REQUIRED,
  NOT_ON_THIS_SITE,
  SAME_NAME_REFUSAL,
  UNKNOWN_MODEL_REFUSAL,
  checkChangeAgainst,
  coverageOf,
  emptyValuesJql,
  makeBaseUrlProvider,
  mergeAutomationImport,
  mergeAutomationImportPart,
  nameLengthRefusal,
  parseChange,
  parseValueCountPayload,
  renameRefusal,
  schemeChangeRefusal,
  schemeLacksFieldForRemoveRefusal,
  schemeLacksFieldRefusal,
  schemeRemoveNotAllowedRefusal,
  schemeRequiredNotAllowedRefusal,
  screenLacksFieldRefusal,
  siteBaseUrl,
  toAnswerError,
  VALUE_COUNT_RETRY,
  valueCountNoteAsksRetry,
  valueCountStatusNote,
  workTypeRequiredByScheme,
  workTypesByScheme,
} from './resolver-deps';
export type { AdminCheck, FieldOptionsAnswer, RequiredInScope, ValueCountPayload } from './resolver-deps';

export interface ResolverDeps {
  store: SnapshotStore;
  fetch: JiraFetch;
  /** puts the run on the crawl queue; the consumer (src/crawl/consumer.ts) runs the stages */
  enqueueCrawl: (runId: string) => Promise<void>;
  appInfo: () => { appVersion: string | null; environment: string | null };
  now: () => Date;
  baseUrl: () => Promise<string | null>;
  /** random source for run ids; tests pass a fixed one */
  random?: () => number;
  /**
   * Whether an account is a Jira admin, for the gate buildResolverDefinitions puts in front of every method. Left out,
   * the gate asks Jira through `fetch` (jiraAdminCheck). buildResolverMethods (the local runner) has no caller and no gate.
   */
  isJiraAdmin?: AdminCheck;
}

/** How many times a snapshot read is tried when a finishing crawl replaces the snapshot under it. */
export const SNAPSHOT_READ_ATTEMPTS = 3;

/** A run whose last event is older than this is treated as dead and may be restarted. */
export const STALE_RUN_MS = 20 * 60 * 1000;

type Handler<M extends MethodName> = (payload: PayloadOf<M>) => Promise<AnswerOf<M>>;
type Handlers = { [M in MethodName]: Handler<M> };

export function pendingStatus(runId: string, startedAt: string): CrawlStatus {
  return { runId, startedAt, finishedAt: null, state: 'running', stages: emptySnapshot(runId, startedAt).stages, lastEventAt: null };
}

/** True when the status says running and its last sign of life is less than STALE_RUN_MS old. */
export function isLiveRun(status: CrawlStatus | null, now: Date): boolean {
  if (!status || status.state !== 'running') return false;
  const last = Date.parse(status.lastEventAt ?? status.startedAt);
  if (!Number.isFinite(last)) return false;
  return now.getTime() - last < STALE_RUN_MS;
}

/** The ten methods as plain async functions of their payload (they throw; `wrap` turns throws into Answers). */
export function buildHandlers(deps: ResolverDeps): Handlers {
  const { store, fetch: jiraFetch } = deps;

  /**
   * The latest snapshot, read whole. A crawl that finishes names its run in ct:snap:latest and then deletes the previous
   * run's keys (src/crawl/consumer.ts finish), so a read that started on the previous run can find some of its arrays
   * gone, and the store answers a missing array as empty. A run's keys are deleted only after ct:snap:latest stops
   * naming it, so when ct:snap:latest still names the run once every array has been read, nothing of it was deleted
   * during the read; otherwise the read is repeated on the new run. A partial snapshot is never answered as whole.
   */
  async function snapshotOrThrow(): Promise<Snapshot> {
    for (let attempt = 0; attempt < SNAPSHOT_READ_ATTEMPTS; attempt++) {
      const snap = await store.readSnapshot();
      if (!snap) throw new Error('NO_SNAPSHOT');
      const latest = await store.getLatest();
      if (latest?.runId === snap.runId) return snap;
    }
    throw new Error('SNAPSHOT_CHANGED');
  }

  return {
    'crawl.status': async () => {
      const [current, latest] = await Promise.all([store.getCurrent(), store.getLatest()]);
      return { current, live: isLiveRun(current, deps.now()), latestRunId: latest?.runId ?? null, latestAsOf: latest?.asOf ?? null };
    },

    'crawl.start': async () => {
      const now = deps.now();
      const current = await store.getCurrent();
      if (isLiveRun(current, now)) throw new Error('CRAWL_RUNNING');
      const runId = makeRunId(now, deps.random ?? Math.random);
      const status = pendingStatus(runId, now.toISOString());
      await store.setCurrent(status);
      try {
        await deps.enqueueCrawl(runId);
      } catch (e) {
        // the push was refused (rate limit, payload, invocation limit): the run never starts, so it must not sit `running`
        status.state = 'failed';
        status.finishedAt = deps.now().toISOString();
        status.stages.projects.status = 'failed';
        status.stages.projects.error = `the crawl could not be queued: ${e instanceof Error ? e.message : String(e)}`.slice(0, 500);
        await store.setCurrent(status);
        throw e;
      }
      return { runId };
    },

    'snapshot.coverage': async () => coverageOf(await snapshotOrThrow()),

    'fields.list': async () => {
      const snap = await snapshotOrThrow();
      const fields: FieldSummary[] = fieldSummaries(snap);
      return { asOf: snap.asOf, fields };
    },

    'field.impact': async (payload) => {
      const fieldId = fieldIdOf(payload);
      // the shape is checked before the store is read; the fit to the snapshot (field model, scheme, screen, name) after
      const change = parseChange((payload as Record<string, unknown>)['change']);
      const snap = await snapshotOrThrow();
      checkChangeAgainst(snap, change, fieldId);
      return impactOf(snap, fieldId, change);
    },

    'field.options': async (payload) => {
      const fieldId = fieldIdOf(payload);
      const snap = await snapshotOrThrow();
      const answer: FieldOptionsAnswer = withWorkTypesByScheme(snap, fieldOptions(snap, fieldId), fieldId);
      return answer;
    },

    'field.valueCount': async (payload) => {
      // { fieldId }: the issues with a value. { fieldId, requiredIn: { schemeId, workTypeIds? } }: the issues without a
      // value that making the field required there leaves, counted with the engine's own JQL (never JQL from the page)
      const { fieldId, requiredIn } = parseValueCountPayload(payload);
      const numeric = numericFieldId(fieldId);
      if (!numeric) throw new Error('INVALID_FIELD_ID');
      const jql = requiredIn ? emptyValuesJql(await snapshotOrThrow(), fieldId, requiredIn) : `cf[${numeric}] is not EMPTY`;
      // Jira's search counts 0 (200) for JQL whose operator the field does not support (Rank, SLA fields,
      // Organizations): the strict parse comes first, and a count is shown only for JQL that parses clean
      const check = await jiraFetch(JQL_CHECK_PATH, {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ queries: [jql] }),
      });
      if (check.status < 200 || check.status >= 300) {
        // a 429 or 5xx note ends with "Try again in a moment.", and the page offers Try again next to it
        return { count: null, approximate: true, jql, note: valueCountStatusNote('check', check.status) };
      }
      let checkBody: unknown = null;
      try {
        checkBody = JSON.parse(await check.text());
      } catch {
        checkBody = null;
      }
      const errors = jqlCheckErrorsOf(checkBody);
      if (errors === null) return { count: null, approximate: true, jql, note: 'Jira answered the JQL check without a result, so no count is shown.' };
      if (errors.length > 0) return uncountableAnswer(jql, errors);
      const res = await jiraFetch('/rest/api/3/search/approximate-count', {
        method: 'POST',
        headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify({ jql }),
      });
      if (res.status < 200 || res.status >= 300) {
        return { count: null, approximate: true, jql, note: valueCountStatusNote('count', res.status) };
      }
      const text = await res.text();
      let count: number | null = null;
      try {
        const body = JSON.parse(text) as { count?: unknown };
        count = typeof body.count === 'number' && Number.isFinite(body.count) ? body.count : null;
      } catch {
        count = null;
      }
      return {
        count,
        approximate: true,
        jql,
        note: count === null ? 'Jira answered without a count.' : 'Approximate count from the Jira search index, not an exact scan.',
      };
    },

    'automation.import': async (payload) => {
      // a split export is imported file by file: each file adds its rules, replacing a rule already imported; the parts
      // of one file sent in several calls are one import (mergeAutomationImportPart)
      const next = parseAutomationImport(payload);
      const merged = mergeAutomationImportPart(await store.getAutomation(), next, deps.now().toISOString());
      await store.setAutomation(merged.stored);
      return { importedAt: merged.importedAt, refCount: next.refs.length };
    },

    'automation.clear': async () => {
      await store.setAutomation(null);
      return { cleared: true };
    },

    'site.info': async () => {
      const info = deps.appInfo();
      const baseUrl = await deps.baseUrl();
      return { baseUrl, appVersion: info.appVersion, environment: info.environment };
    },
  };
}

/** Wraps one handler so it answers `Answer<T>` and never throws. */
export function wrap<M extends MethodName>(handler: Handler<M>): (payload: unknown) => Promise<Answer<AnswerOf<M>>> {
  return async (payload) => {
    try {
      const value = await handler((payload ?? {}) as PayloadOf<M>);
      return { ok: true, value };
    } catch (err) {
      return { ok: false, error: toAnswerError(err) };
    }
  };
}

export type ResolverDefinitions = ReturnType<Resolver['getDefinitions']>;
export type ResolverMethods = { [M in MethodName]: (payload: unknown) => Promise<Answer<AnswerOf<M>>> };

/** The wrapped methods keyed by name: what the page can invoke. */
export function buildResolverMethods(deps: ResolverDeps): ResolverMethods {
  const h = buildHandlers(deps);
  return {
    'crawl.status': wrap(h['crawl.status']),
    'crawl.start': wrap(h['crawl.start']),
    'snapshot.coverage': wrap(h['snapshot.coverage']),
    'fields.list': wrap(h['fields.list']),
    'field.impact': wrap(h['field.impact']),
    'field.options': wrap(h['field.options']),
    'field.valueCount': wrap(h['field.valueCount']),
    'automation.import': wrap(h['automation.import']),
    'automation.clear': wrap(h['automation.clear']),
    'site.info': wrap(h['site.info']),
  };
}

/** How long a positive admin check is reused for the same caller on the same site; a refusal is never reused. */
export const ADMIN_CHECK_TTL_MS = 60 * 1000;

/** The part of the @forge/resolver request context the gate reads (filled from the invocation's principal and install). */
interface CallerContext {
  accountId?: unknown;
  installContext?: unknown;
}

/**
 * The gate in front of every method. Jira shows the jira:adminPage only to Jira admins, but that display rule does not
 * guard the resolver: anyone who can reach Forge's invoke endpoint for the extension can call it, and every method
 * answers from app reads made with the app user's admin rights (private filters and their JQL, the site's whole
 * configuration) or changes the store (automation.clear, automation.import, crawl.start). So each call's accountId (@forge/resolver's
 * req.context.accountId, from the invocation's principal) must hold Jira's global ADMINISTER permission. No accountId
 * is FORBIDDEN without asking Jira (asked without one, Jira answers for the app user). A positive answer is reused for
 * ADMIN_CHECK_TTL_MS per site and account, and calls made together share one check; a refusal or a failed check is not
 * kept, so the next call asks again. Answers null when the call may go on, else the error answer.
 */
export function makeAdminGate(check: AdminCheck, now: () => Date): (context: CallerContext | undefined) => Promise<Answer<never> | null> {
  const granted = new Map<string, { at: number; ok: Promise<boolean> }>();
  return async (context) => {
    const accountId = typeof context?.accountId === 'string' ? context.accountId.trim() : '';
    if (accountId === '') return { ok: false, error: { code: FORBIDDEN, message: ERROR_MESSAGES[FORBIDDEN] ?? FORBIDDEN } };
    const site = typeof context?.installContext === 'string' ? context.installContext : '';
    const key = `${site}|${accountId}`;
    const t = now().getTime();
    let entry = granted.get(key);
    if (!entry || t - entry.at >= ADMIN_CHECK_TTL_MS) {
      entry = { at: t, ok: check(accountId) };
      granted.set(key, entry);
    }
    const mine = entry;
    try {
      if (await mine.ok) return null;
      if (granted.get(key) === mine) granted.delete(key);
      return { ok: false, error: { code: FORBIDDEN, message: ERROR_MESSAGES[FORBIDDEN] ?? FORBIDDEN } };
    } catch (err) {
      if (granted.get(key) === mine) granted.delete(key);
      const e = toAnswerError(err);
      return { ok: false, error: e.code === ADMIN_CHECK_FAILED ? e : { code: ADMIN_CHECK_FAILED, message: ERROR_MESSAGES[ADMIN_CHECK_FAILED] ?? ADMIN_CHECK_FAILED } };
    }
  };
}

/**
 * What `index.handler` exports: `new Resolver()` with every method of src/api.ts defined, then `getDefinitions()`.
 * Every method first passes the admin gate (makeAdminGate); `deps.isJiraAdmin` replaces the check through the Jira
 * seam (jiraAdminCheck) in tests.
 */
export function buildResolverDefinitions(deps: ResolverDeps): ResolverDefinitions {
  const methods = buildResolverMethods(deps);
  const gate = makeAdminGate(deps.isJiraAdmin ?? jiraAdminCheck(deps.fetch), deps.now);
  const resolver = new Resolver();
  for (const name of METHOD_NAMES) {
    const method = methods[name] as (payload: unknown) => Promise<Answer<unknown>>;
    resolver.define(name, async (req: { payload: unknown; context?: CallerContext }) => (await gate(req.context)) ?? method(req.payload));
  }
  return resolver.getDefinitions();
}
