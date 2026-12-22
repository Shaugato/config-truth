// Helpers the resolver uses, kept free of any @forge import so the page's fixture transport (ui/src/transport-fixture.ts)
// can run the same code outside Forge:
//   - the seams' helpers (site base URL, run ids); src/index.ts wires the Forge adapters (src/forge/*) into the resolver;
//   - change validation: `parseChange` checks the shape of a ChangeSpec, `checkChangeAgainst` checks it against the
//     snapshot (the field model of the site, the field scheme, work types, screen or field configuration it names, and
//     for a rename the field's current name);
//   - the error answer (`ERROR_MESSAGES`, `toAnswerError`) and the payload checks (`fieldIdOf`, `parseAutomationImport`,
//     `mergeAutomationImport`), so the fixture transport refuses and answers exactly as the resolver does;
//   - `importAutomationPart`: automation.import, with a file sent in parts staged and stored once at its last part;
//   - `readLiveFieldDescription`: the field's description, read from Jira for field.options and never stored;
//   - `workTypesByScheme`, `workTypeRequiredByScheme`, `liveProjectCount`, `liveProjectKeys`, `idleSchemes` and `summary`,
//     the additions to the field.options answer (see FieldOptionsAnswer, built by fieldOptionsAnswerOf);
//   - `jiraQuotaResetOf` and the notes built from it: Jira's hourly app quota, which a retry in a moment cannot get past;
//   - `idleSchemeUseMaps` (`idleSchemeUseByField`, `unseenSchemeUseOfUsedFields`), the fields.list answer's idle-scheme maps;
//   - `fieldsListOffsetOf` / `fieldsListPage`: the fields.list answer, one page at a time under Forge's 5 MB invoke answer limit;
//   - `packImpactReport` / `unpackImpactReport`: the field.impact answer kept under Forge's 5 MB invoke answer limit;
//   - `parseValueCountPayload` and `emptyValuesJql`: field.valueCount's optional `requiredIn` scope, which counts the
//     issues without a value for "Make required in field scheme" with the engine's own JQL.
import type { AnswerErrorBody, AnswerOf, FieldOptions, FieldSummary, IdleSchemeUse, ImportPart, OutsideSchemeReach, UnplacedState } from './api';
import { unseenProjectsByScheme } from './crawl/field-schemes';
import { fieldOptions, fieldSummaries, impactOf } from './impact/engine';
import { buildIndex, defaultSchemeItem, intersectWorkTypes, requiredForWorkType, type SnapshotIndex } from './impact/index';
import { fullTextClause, isFreeTextField } from './impact/full-text';
import { outsideAvailability } from './impact/outside-schemes';
import { notCovered } from './impact/text';
import { FIELD_SCHEMES_REFUSAL, fieldModelOf } from './impact/field-model';
import { schemesUnreadOnSchemesSite } from './impact/schemes-site';
import type { ChangeSpec, Effect, ImpactGroup, ImpactItem, ImpactReport } from './impact/types';
import type { JiraFetch, JiraLongWait, JiraResponse } from './jira/fetch';
import { jiraLongWaitOf, longWaitCause, longWaitTime } from './jira/fetch';
import type { AutomationImport, AutomationRef, FieldSchemeItem, FieldSchemeRec, Snapshot, StageMeta } from './model/types';
import { STAGES } from './model/types';
import type { KvsLike } from './store/kvs';
import type { SnapshotStore } from './store/snapshot-store';

/**
 * An error with a code and a plain message for the page. The resolver's wrapper answers `{ ok: false, error: { code,
 * message } }` with exactly these; the page shows the message as a notice.
 */
export class AnswerError extends Error {
  readonly code: string;
  /** ISO time Jira named for a long wait (AnswerErrorBody.retryAt); undefined for any other refusal */
  readonly retryAt: string | undefined;
  constructor(code: string, message: string, retryAt?: string) {
    super(message);
    this.name = 'AnswerError';
    this.code = code;
    this.retryAt = retryAt;
  }
}

/** The change spec is malformed, or names a field scheme or work type the snapshot does not hold. */
export const BAD_REQUEST = 'BAD_REQUEST';
/** The change does not apply to the field model this site uses. */
export const NOT_ON_THIS_SITE = 'NOT_ON_THIS_SITE';

/**
 * The snapshot.coverage answer: the stage metas in crawl order, the automation import summary, and the engine's own
 * Not covered lines with no change named (src/impact/text.ts notCovered), which every impact report lists before the
 * lines that apply only to its change. The resolver and the fixture transport both answer with it, so the Overview
 * shows exactly the reports' list.
 */
export function coverageOf(snap: Snapshot): AnswerOf<'snapshot.coverage'> {
  return {
    runId: snap.runId,
    asOf: snap.asOf,
    stages: STAGES.map((s) => snap.stages[s]),
    automation: snap.automation ? { importedAt: snap.automation.importedAt, ruleCount: snap.automation.ruleCount } : null,
    notCovered: notCovered(snap),
  };
}

/** The plain answer to a field-scheme change on a field-configuration site. */
export const FIELD_CONFIGURATIONS_REFUSAL =
  'This site uses field configurations, not field schemes: there is no field scheme to change. Hiding is done in a field configuration.';

/** The plain answer to a model-dependent change when the snapshot does not say which field model the site uses. */
export const UNKNOWN_MODEL_REFUSAL =
  'The snapshot does not say whether this site uses field schemes or field configurations (the field schemes stage did not finish), so this change cannot be judged. Run a new crawl.';

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Plain-words messages for the codes the page shows. */
export const ERROR_MESSAGES: Record<string, string> = {
  NO_SNAPSHOT: 'No crawl has completed yet. Start a crawl on the Overview page and come back when it is done.',
  CRAWL_RUNNING: 'A crawl is already running. Wait for it to finish (or for 20 minutes of silence) before starting another. A crawl that is waiting for the next hour on this site’s share of Jira’s hourly limit can be replaced with Start a new crawl until 2 minutes before it goes on.',
  FIELD_NOT_FOUND: 'That field is not in the latest snapshot. It may have been deleted, or the snapshot may predate it.',
  BAD_PAYLOAD: 'The page sent a request the resolver did not understand.',
  BAD_REQUEST: 'The change the page asked about is not valid.',
  NOT_ON_THIS_SITE: 'That change does not apply to the way this site manages fields.',
  INVALID_FIELD_ID: 'That is not a custom field id (customfield_NNNNN).',
  SNAPSHOT_CHANGED: 'A crawl replaced the snapshot while it was being read. Try again in a moment.',
  FORBIDDEN: 'Only Jira admins can use Config Truth.',
  ADMIN_CHECK_FAILED: 'Config Truth could not check that you are a Jira admin. Try again in a moment.',
  STORAGE_BUSY: "Forge refused the app's storage call: the app used up its storage calls for this minute. Wait a minute and try again.",
  IMPORT_PARTS_MISSING: 'The earlier parts of this import are no longer held (another import started, or the import was cleared), so this file was not imported. Import the file again.',
  INTERNAL: 'Something went wrong inside the app.',
};

/**
 * True for Forge KVS's rate-limit refusal (a ForgeKvsAPIError from @forge/kvs with HTTP status 429, or a code naming the
 * limit). Forge allows a fixed number of storage reads and writes per minute per installation; past it the call is refused.
 */
export function isStorageRateLimit(err: unknown): boolean {
  if (!isRecord(err)) return false;
  const code = err['code'];
  if (code === 'TOO_MANY_REQUESTS' || code === 'RATE_LIMIT_EXCEEDED') return true;
  const details = err['responseDetails'];
  return isRecord(details) && details['status'] === 429;
}

/** The caller is not a Jira admin, or the call carries no caller. */
export const FORBIDDEN = 'FORBIDDEN';
/** Jira did not answer the permission check (rate limit, outage), so the caller's admin right is not known. */
export const ADMIN_CHECK_FAILED = 'ADMIN_CHECK_FAILED';

// ---------- Jira's long waits: the hourly app quota ----------

// Recognised in src/jira/fetch.ts, where the crawl's jiraJson uses the same test (a long wait is thrown at once there as
// JiraLongWaitError, never retried); the resolver's admin check and value count name the time from the same answer.
export { JIRA_QUOTA_REASON_PREFIX, LONG_RETRY_AFTER_S, jiraLongWaitOf, longWaitTime } from './jira/fetch';
export type { JiraLongWait } from './jira/fetch';

/**
 * Whether the account holds Jira's global ADMINISTER permission ("Administer Jira", the permission that shows a
 * jira:adminPage). True or false from Jira's answer; throws AnswerError(ADMIN_CHECK_FAILED) when Jira does not answer it.
 */
export type AdminCheck = (accountId: string) => Promise<boolean>;

/**
 * The admin check through the Jira seam (an app call): POST /rest/api/3/permissions/check with the account id and
 * globalPermissions ['ADMINISTER'] (classic scope read:jira-work; checking another user needs the caller, here the app
 * user, to be a Jira admin). Read on the dev site on 20 Dec 2026: 200 with globalPermissions ['ADMINISTER'] for an
 * admin and [] for an account without it; 404 "The specified user does not exist." for an unknown or malformed id; and
 * with no accountId Jira answers for the caller itself (the app user, an admin), so a request without an account id is
 * never sent: the resolver refuses it before asking. 200 decides; 404 is false; any other answer throws.
 */
export function jiraAdminCheck(jiraFetch: JiraFetch, now: () => Date = () => new Date()): AdminCheck {
  return async (accountId) => {
    if (accountId.trim() === '') return false;
    const res = await jiraFetch('/rest/api/3/permissions/check', {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({ accountId, globalPermissions: ['ADMINISTER'] }),
    });
    if (res.status === 404) return false;
    // the hourly app quota (or another long wait): "in a moment" would be wrong, so the message names the time
    const at = now();
    const wait = jiraLongWaitOf(res, at);
    if (wait !== null) {
      throw new AnswerError(ADMIN_CHECK_FAILED, `Config Truth could not check that you are a Jira admin: ${longWaitCause(wait)}. Try again after ${longWaitTime(wait, at)}.`, wait.until.toISOString());
    }
    if (res.status !== 200) {
      throw new AnswerError(ADMIN_CHECK_FAILED, `Config Truth could not check that you are a Jira admin: Jira answered ${res.status} to the permission check. Try again in a moment.`);
    }
    let body: unknown;
    try {
      body = JSON.parse(await res.text());
    } catch {
      throw new AnswerError(ADMIN_CHECK_FAILED, 'Config Truth could not check that you are a Jira admin: the permission check answered without a permission list. Try again in a moment.');
    }
    const granted = isRecord(body) ? body['globalPermissions'] : undefined;
    if (!Array.isArray(granted)) {
      throw new AnswerError(ADMIN_CHECK_FAILED, 'Config Truth could not check that you are a Jira admin: the permission check answered without a permission list. Try again in a moment.');
    }
    return granted.includes('ADMINISTER');
  };
}

const UPPER_SNAKE = /^[A-Z][A-Z0-9_]*$/;

/** Turns anything thrown into the Answer error: the code from an UPPER_SNAKE message, else INTERNAL; no stack. */
export function toAnswerError(err: unknown): AnswerErrorBody {
  if (err instanceof AnswerError) {
    const message = err.message.split('\n')[0]?.trim().slice(0, 500) || (ERROR_MESSAGES[err.code] ?? err.code);
    return err.retryAt === undefined ? { code: err.code, message } : { code: err.code, message, retryAt: err.retryAt };
  }
  if (isStorageRateLimit(err)) return { code: 'STORAGE_BUSY', message: ERROR_MESSAGES['STORAGE_BUSY'] ?? 'STORAGE_BUSY' };
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const firstLine = raw.split('\n')[0]?.trim() ?? '';
  if (UPPER_SNAKE.test(firstLine)) return { code: firstLine, message: ERROR_MESSAGES[firstLine] ?? firstLine };
  const message = firstLine.length > 0 ? firstLine.slice(0, 300) : (ERROR_MESSAGES['INTERNAL'] ?? 'Internal error');
  return { code: 'INTERNAL', message };
}

/** The fieldId of a { fieldId } payload; Error('BAD_PAYLOAD') when the payload is not an object with a string fieldId. */
export function fieldIdOf(payload: unknown): string {
  if (!isRecord(payload) || typeof payload['fieldId'] !== 'string') throw new Error('BAD_PAYLOAD');
  return payload['fieldId'];
}

function parseAutomationRefs(v: unknown): AutomationRef[] {
  if (!Array.isArray(v)) throw new Error('BAD_PAYLOAD');
  return v.map((r): AutomationRef => {
    if (!isRecord(r) || typeof r['ruleId'] !== 'string' || typeof r['fieldId'] !== 'string') throw new Error('BAD_PAYLOAD');
    return {
      ruleId: r['ruleId'],
      ruleName: typeof r['ruleName'] === 'string' ? r['ruleName'] : r['ruleId'],
      state: typeof r['state'] === 'string' ? r['state'] : 'unknown',
      componentKind: typeof r['componentKind'] === 'string' ? r['componentKind'] : 'unknown',
      componentType: typeof r['componentType'] === 'string' ? r['componentType'] : 'unknown',
      fieldId: r['fieldId'],
      form: r['form'] === 'ID' ? 'ID' : 'NAME',
      asWritten: typeof r['asWritten'] === 'string' ? r['asWritten'] : r['fieldId'],
      path: typeof r['path'] === 'string' ? r['path'] : '',
      projectIds: isStringArray(r['projectIds']) ? r['projectIds'] : [],
    };
  });
}

/** One automation.import payload, checked: Error('BAD_PAYLOAD') on any malformed part; optional ref fields get plain defaults. */
export function parseAutomationImport(payload: unknown): { ruleCount: number; ruleIds: string[]; refs: AutomationRef[]; part?: ImportPart } {
  if (!isRecord(payload)) throw new Error('BAD_PAYLOAD');
  const ruleCount = payload['ruleCount'];
  if (typeof ruleCount !== 'number' || !Number.isInteger(ruleCount) || ruleCount < 0) throw new Error('BAD_PAYLOAD');
  const ruleIds = payload['ruleIds'];
  if (!isStringArray(ruleIds)) throw new Error('BAD_PAYLOAD');
  const refs = parseAutomationRefs(payload['refs']);
  const part = payload['part'];
  if (part === undefined) return { ruleCount, ruleIds, refs };
  if (!isRecord(part)) throw new Error('BAD_PAYLOAD');
  const { importId, index, count } = part;
  const isCount = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;
  if (typeof importId !== 'string' || importId === '' || importId.length > 100 || !isCount(index) || !isCount(count) || count < 1 || index >= count) throw new Error('BAD_PAYLOAD');
  return { ruleCount, ruleIds, refs, part: { importId, index, count } };
}

/**
 * Where a multi-part import stands between its calls. Stored with the import (the store keeps every property of the
 * import but its refs) and dropped by the last part, by a one-call import and by Clear import. Only counts are kept:
 * the parts of one file hold disjoint rules (ui/src/import-batches.ts), so the stored rules that came from this file's
 * earlier parts number exactly `newIds`.
 */
export interface ImportInProgress {
  importId: string;
  /** the part expected next */
  next: number;
  count: number;
  /** when the first part was imported: the import time of the whole file */
  startedAt: string;
  /** the stored import time before the first part, the time of the oldest earlier rule */
  priorImportedAt: string | null;
  /** distinct rule ids the earlier parts of this file stored */
  newIds: number;
  /** rules without an id the store held before this file (they can never be replaced) */
  oldUnnamed: number;
}

/** The import as the store holds it: the contract's AutomationImport, plus the state of a multi-part import under way. */
export type StoredAutomationImport = AutomationImport & { inProgress?: ImportInProgress };

type ImportFile = { ruleCount: number; ruleIds: string[]; refs: AutomationRef[]; part?: ImportPart };

const unnamedOf = (x: { ruleCount: number; ruleIds: string[] }): number => Math.max(0, x.ruleCount - new Set(x.ruleIds).size);
const ruleIdsOf = (x: { ruleIds: string[]; refs: AutomationRef[] }): Set<string> => new Set([...x.ruleIds, ...x.refs.map((r) => r.ruleId)]);

/**
 * The references with each place kept once: the first of those with the same rule, field and JSON path (the key the
 * export parser records each place under, so a parsed file never holds two). A stored import whose write was cut off
 * part-way (a refused storage call, a killed call) can hold some references twice; the next import, which the page
 * asks for after such a failure, then stores each once again.
 */
function uniqueRefs(refs: readonly AutomationRef[]): AutomationRef[] {
  const seen = new Set<string>();
  return refs.filter((r) => {
    const key = `${r.ruleId}|${r.fieldId}|${r.path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The file's rules over the stored ones, with the plain one-file time rule; never carries an in-progress state. */
function mergeOneFile(prev: AutomationImport | null, next: ImportFile, now: string): AutomationImport {
  const nextIds = ruleIdsOf(next);
  if (!prev) return { importedAt: now, ruleCount: new Set(next.ruleIds).size + unnamedOf(next), ruleIds: [...new Set(next.ruleIds)], refs: uniqueRefs(next.refs) };
  const keptIds = [...new Set(prev.ruleIds)].filter((id) => !nextIds.has(id));
  const keptRefs = uniqueRefs(prev.refs.filter((r) => !nextIds.has(r.ruleId)));
  const ruleIds = [...new Set([...keptIds, ...next.ruleIds])];
  const keepsOld = keptIds.length > 0 || keptRefs.length > 0 || unnamedOf(prev) > 0;
  return {
    importedAt: keepsOld ? prev.importedAt : now,
    ruleCount: ruleIds.length + unnamedOf(prev) + unnamedOf(next),
    ruleIds,
    refs: uniqueRefs([...keptRefs, ...next.refs]),
  };
}

/**
 * Adds one imported file, or one part of a file the page sent in several calls, to the stored import, so a split
 * export can be imported file by file. A rule in the new file replaces every reference the stored import holds for the
 * same rule id; the others are kept. ruleCount is the number of distinct rule ids, plus any rules a file counted
 * without an id. The stored importedAt is the oldest time any kept rule was imported, so "rules changed since are not
 * covered" stays true for every rule in the import: `now` when the new file replaces every stored rule (or nothing is
 * stored), else the stored time.
 *
 * The parts of one file (`part`, same importId, sent in order) are one import: the first part's time is the file's
 * time, and the rules earlier parts stored count as new. So once the last part has replaced every rule stored before
 * the file, the import time is the first part's time, as it is for the same file sent in one call. Until then, and
 * when a part arrives out of order or for another import, the stored time stays (the safe side: it claims less
 * coverage, never more). `importedAt` in the answer is the file's time: `now`, or the first part's time for a later part.
 */
export function mergeAutomationImportPart(prev: StoredAutomationImport | null, next: ImportFile, now: string): { stored: StoredAutomationImport; importedAt: string } {
  const plain = mergeOneFile(prev, next, now);
  const part = next.part;
  if (!part || part.count <= 1) return { stored: plain, importedAt: now };
  const was = prev?.inProgress;
  let s: ImportInProgress;
  if (part.index === 0) {
    s = { importId: part.importId, next: 0, count: part.count, startedAt: now, priorImportedAt: prev?.importedAt ?? null, newIds: 0, oldUnnamed: prev ? unnamedOf(prev) : 0 };
  } else if (was && was.importId === part.importId && was.next === part.index && was.count === part.count) {
    s = was;
  } else {
    // not the part this import expects: merged as a file of its own, which keeps the stored time
    return { stored: plain, importedAt: now };
  }
  const nextIds = ruleIdsOf(next);
  const keptIds = prev ? [...ruleIdsOf(prev)].filter((id) => !nextIds.has(id)).length : 0;
  // the kept rules that were stored before this file: every kept rule but those this file's earlier parts stored
  const keepsOld = keptIds - s.newIds > 0 || s.oldUnnamed > 0;
  const importedAt = keepsOld ? (s.priorImportedAt ?? s.startedAt) : s.startedAt;
  const last = part.index === part.count - 1;
  const stored: StoredAutomationImport = { ...plain, importedAt, ...(last ? {} : { inProgress: { ...s, next: part.index + 1, newIds: s.newIds + nextIds.size } }) };
  return { stored, importedAt: s.startedAt };
}

/** mergeAutomationImportPart's stored import alone (the one-file merge when the payload names no part). */
export function mergeAutomationImport(prev: StoredAutomationImport | null, next: ImportFile, now: string): StoredAutomationImport {
  return mergeAutomationImportPart(prev, next, now).stored;
}

const KEYS: Record<ChangeSpec['kind'], { required: readonly string[]; optional: readonly string[] }> = {
  delete: { required: [], optional: [] },
  rename: { required: ['newName'], optional: [] },
  removeFromScreen: { required: ['screenId'], optional: [] },
  hide: { required: ['configId'], optional: [] },
  narrowContext: { required: ['keepProjectIds'], optional: [] },
  removeFromFieldScheme: { required: ['schemeId'], optional: ['workTypeIds'] },
  setRequiredInFieldScheme: { required: ['schemeId', 'required'], optional: ['workTypeIds'] },
};

const bad = (message: string): AnswerError => new AnswerError(BAD_REQUEST, message);

function nonEmptyString(v: unknown, what: string): string {
  if (typeof v !== 'string' || v.trim() === '') throw bad(`${what} must be a non-empty string.`);
  return v;
}

function workTypeIdsOf(v: unknown, kind: string): string[] | undefined {
  if (v === undefined) return undefined;
  if (!Array.isArray(v) || v.length === 0 || !v.every((x) => typeof x === 'string' && x.trim() !== '')) {
    throw bad(`${kind}: workTypeIds must be a list of one or more work type ids (strings). Leave it out to mean every work type.`);
  }
  return [...new Set(v as string[])];
}

/** Checks the shape of a change spec (no snapshot needed). Throws AnswerError(BAD_REQUEST) with a plain message. */
export function parseChange(v: unknown): ChangeSpec {
  if (!isRecord(v)) throw bad('The change must be an object with a kind.');
  const kind = v['kind'];
  if (typeof kind !== 'string' || !Object.prototype.hasOwnProperty.call(KEYS, kind)) {
    throw bad(`Unknown change kind ${JSON.stringify(kind ?? null)}. Known kinds: ${Object.keys(KEYS).join(', ')}.`);
  }
  const k = kind as ChangeSpec['kind'];
  const allowed = new Set(['kind', ...KEYS[k].required, ...KEYS[k].optional]);
  const extra = Object.keys(v).filter((key) => !allowed.has(key));
  if (extra.length > 0) throw bad(`${k} does not take ${extra.map((e) => JSON.stringify(e)).join(', ')}.`);
  for (const key of KEYS[k].required) if (v[key] === undefined) throw bad(`${k} needs ${key}.`);
  switch (k) {
    case 'delete':
      return { kind: 'delete' };
    case 'rename':
      return { kind: 'rename', newName: nonEmptyString(v['newName'], 'rename: newName').trim() };
    case 'removeFromScreen':
      return { kind: 'removeFromScreen', screenId: nonEmptyString(v['screenId'], 'removeFromScreen: screenId') };
    case 'hide':
      return { kind: 'hide', configId: nonEmptyString(v['configId'], 'hide: configId') };
    case 'narrowContext': {
      const ids = v['keepProjectIds'];
      if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) throw bad('narrowContext: keepProjectIds must be a list of project ids (strings); an empty list keeps no project.');
      // a project named twice is kept once (the engine's rows and headline would name it twice)
      return { kind: 'narrowContext', keepProjectIds: [...new Set(ids as string[])] };
    }
    case 'removeFromFieldScheme': {
      const schemeId = nonEmptyString(v['schemeId'], 'removeFromFieldScheme: schemeId');
      const workTypeIds = workTypeIdsOf(v['workTypeIds'], k);
      return workTypeIds ? { kind: k, schemeId, workTypeIds } : { kind: k, schemeId };
    }
    case 'setRequiredInFieldScheme': {
      const schemeId = nonEmptyString(v['schemeId'], 'setRequiredInFieldScheme: schemeId');
      const required = v['required'];
      if (typeof required !== 'boolean') throw bad('setRequiredInFieldScheme: required must be true or false.');
      const workTypeIds = workTypeIdsOf(v['workTypeIds'], k);
      return workTypeIds ? { kind: k, schemeId, required, workTypeIds } : { kind: k, schemeId, required };
    }
  }
}

const FIELD_CONFIG_KINDS: ReadonlySet<ChangeSpec['kind']> = new Set(['hide', 'narrowContext']);
const FIELD_SCHEME_KINDS: ReadonlySet<ChangeSpec['kind']> = new Set(['removeFromFieldScheme', 'setRequiredInFieldScheme']);

/** The answer to a delete or rename of a field Jira locks (FieldRec.isLocked); the page's disabled chips say the same. */
export const LOCKED_FIELD_REFUSAL = 'Jira locks this field: it cannot be deleted or renamed.';

/**
 * The answer to a narrowContext (Restrict to projects) of a field Jira locks. Restricting a field to projects edits its
 * contexts, and Jira lets an admin change no part of a locked field's configuration: "you just can't change their
 * configuration" (support.atlassian.com/jira-cloud-administration/docs/what-are-locked-custom-fields). The page's
 * disabled chip says the same.
 */
export const LOCKED_CONTEXT_REFUSAL = 'Jira locks this field: its contexts cannot be changed.';

/** The answer to a rename whose new name is the field's current name. */
export const SAME_NAME_REFUSAL = "That is already the field's name.";

/**
 * Jira's limit on a custom field's name (OpenAPI UpdateCustomFieldDetails.name: "The maximum length is 255
 * characters."). Counted as JavaScript counts a string's length (UTF-16 units), as the rename box's maxLength does.
 */
export const FIELD_NAME_MAX = 255;

/** The answer to a rename whose new name is longer than Jira allows. */
export const NAME_TOO_LONG_REFUSAL = `Jira limits a field name to ${FIELD_NAME_MAX} characters, so it cannot rename the field to this name.`;

/** Why a new name cannot be a field name at all (too long), or null. */
export function nameLengthRefusal(newName: string): string | null {
  return newName.trim().length > FIELD_NAME_MAX ? NAME_TOO_LONG_REFUSAL : null;
}

/** The answer to a rename that changes only the letter case of the name. */
export function caseOnlyRenameRefusal(current: string, newName: string): string {
  return `"${newName}" differs from "${current}" only in letter case. Jira matches field names in JQL without regard to case, so saved JQL keeps working; this app does not judge a rename that only changes case.`;
}

/**
 * Why a rename to `newName` is not evaluated for a field now called `current`, or null when it is: a name over Jira's
 * 255-character limit, the same name after trimming, or the same name in another letter case (Jira's strict JQL parse
 * and the search count treat Severity, severity and SEVERITY alike, read on the dev site on 20 Dec 2026).
 */
export function renameRefusal(current: string, newName: string): string | null {
  const tooLong = nameLengthRefusal(newName);
  if (tooLong) return tooLong;
  const next = newName.trim();
  if (next === current.trim()) return SAME_NAME_REFUSAL;
  if (next.toLowerCase() === current.trim().toLowerCase()) return caseOnlyRenameRefusal(current.trim(), next);
  return null;
}

/**
 * Checks a parsed change against the snapshot: the change must fit the site's field model (fieldModelOf); a field-scheme
 * change must name a field scheme in the snapshot and work types that the scheme's projects use; removeFromScreen must
 * name a screen in the snapshot, hide a field configuration in it; and, when `fieldId` is given and the snapshot holds
 * that field, the field must not be locked for a delete or rename (LOCKED_FIELD_REFUSAL) or, on a field-configuration
 * site, for a narrowContext (LOCKED_CONTEXT_REFUSAL), a rename must change the
 * name by more than letter case, and removeFromScreen must name a screen that holds the field when the snapshot knows
 * the field's screens (screenLacksFieldRefusal, as schemeLacksFieldForRemoveRefusal for a field scheme). A field-scheme change on a field the snapshot holds must also be one Jira takes and
 * that changes something (schemeChangeRefusal): the scheme holds the field, Jira allows the operation on it
 * (FieldSchemeItem.canRemove / canChangeRequired), the field is on a work type the change names, and a requirement
 * change does not ask for the requirement the field already has. On a field-configuration site, hide must not name a
 * configuration that already hides the field (configHidesFieldRefusal) or, when the snapshot holds every context of the
 * field, one that no project the field reaches uses (configLacksFieldRefusal); narrowContext must keep only projects in
 * the snapshot that the field reaches today, and must drop at least one of them unless a context also lists a project
 * the snapshot lacks (narrowContextRefusal). Throws
 * AnswerError(NOT_ON_THIS_SITE) or AnswerError(BAD_REQUEST). delete, rename and removeFromScreen fit every model.
 * `opts.allowSameRequirement` lets a setRequiredInFieldScheme that changes no requirement through (emptyValuesJql
 * answers it with its own NOTHING_NEWLY_REQUIRED).
 */
export function checkChangeAgainst(
  snapshot: Pick<Snapshot, 'stages' | 'fieldSchemes' | 'workTypes' | 'projectWorkTypes'> &
    Partial<Pick<Snapshot, 'screens' | 'screenFieldUses' | 'fieldConfigs' | 'fieldConfigItems' | 'fieldConfigSchemes' | 'fields' | 'fieldSchemeItems' | 'projects' | 'contexts'>>,
  change: ChangeSpec,
  fieldId?: string,
  opts: { allowSameRequirement?: boolean } = {},
): void {
  const field = fieldId === undefined ? undefined : snapshot.fields?.find((f) => f.id === fieldId);
  // Jira refuses to delete or rename a locked field, so there is no impact to report
  if (field?.isLocked === true && (change.kind === 'delete' || change.kind === 'rename')) throw bad(LOCKED_FIELD_REFUSAL);
  if (change.kind === 'rename') {
    // the length limit holds whether or not the snapshot has the field
    const refusal = field ? renameRefusal(field.name, change.newName) : nameLengthRefusal(change.newName);
    if (refusal) throw bad(refusal);
  }
  if (change.kind === 'removeFromScreen' && snapshot.screens && !snapshot.screens.some((s) => s.id === change.screenId)) {
    throw bad(`Screen ${change.screenId} is not in the snapshot. Pick one of the screens listed for the field, or run a new crawl.`);
  }
  // a screen that does not hold the field: the engine would answer one NONE row and a headline of "breaks nothing"
  if (
    change.kind === 'removeFromScreen' &&
    field !== undefined &&
    screenUsesKnown(snapshot, field.id) &&
    !(snapshot.screenFieldUses ?? []).some((u) => u.fieldId === field.id && u.screenId === change.screenId)
  ) {
    const screenName = snapshot.screens?.find((s) => s.id === change.screenId)?.name || change.screenId;
    throw bad(screenLacksFieldRefusal(field.name, screenName));
  }
  const modelBound = FIELD_CONFIG_KINDS.has(change.kind) || FIELD_SCHEME_KINDS.has(change.kind);
  if (!modelBound) return;
  const model = fieldModelOf(snapshot);
  if (model === 'unknown') throw new AnswerError(NOT_ON_THIS_SITE, UNKNOWN_MODEL_REFUSAL);
  if (model === 'fieldSchemes' && FIELD_CONFIG_KINDS.has(change.kind)) throw new AnswerError(NOT_ON_THIS_SITE, FIELD_SCHEMES_REFUSAL);
  if (model === 'fieldConfigurations' && FIELD_SCHEME_KINDS.has(change.kind)) throw new AnswerError(NOT_ON_THIS_SITE, FIELD_CONFIGURATIONS_REFUSAL);
  if (change.kind === 'hide' && snapshot.fieldConfigs && !snapshot.fieldConfigs.some((c) => c.id === change.configId)) {
    throw bad(`Field configuration ${change.configId} is not in the snapshot. Pick one of the field configurations listed for the field, or run a new crawl.`);
  }
  // a configuration that already hides the field: the engine would answer one NONE row and a headline of "breaks nothing"
  if (change.kind === 'hide' && field !== undefined && (snapshot.fieldConfigItems ?? []).some((i) => i.configId === change.configId && i.fieldId === field.id && i.isHidden)) {
    const configName = snapshot.fieldConfigs?.find((c) => c.id === change.configId)?.name || change.configId;
    throw bad(configHidesFieldRefusal(configName));
  }
  // a configuration none of whose projects the field reaches: the engine would answer one COSMETIC row naming projects
  // where the field is not available at all
  if (change.kind === 'hide' && field !== undefined && (unreachedConfigIds(snapshot, field.id) ?? []).includes(change.configId)) {
    const configName = snapshot.fieldConfigs?.find((c) => c.id === change.configId)?.name || change.configId;
    throw bad(configLacksFieldRefusal(configName, field.name));
  }
  if (change.kind === 'narrowContext') {
    // restricting to projects edits the field's contexts, which Jira does not let an admin change on a locked field
    if (field?.isLocked === true) throw bad(LOCKED_CONTEXT_REFUSAL);
    const refusal = narrowContextRefusal(snapshot, change.keepProjectIds, field);
    if (refusal !== null) throw bad(refusal);
    return;
  }
  if (change.kind !== 'removeFromFieldScheme' && change.kind !== 'setRequiredInFieldScheme') return;

  const scheme = snapshot.fieldSchemes.find((s) => s.id === change.schemeId);
  if (!scheme) throw bad(`Field scheme ${change.schemeId} is not in the snapshot. Pick one of the field schemes listed for the field, or run a new crawl.`);
  const names = new Map(snapshot.workTypes.map((w) => [w.id, w.name]));
  if (change.workTypeIds) {
    const unknown = change.workTypeIds.filter((id) => !names.has(id));
    if (unknown.length > 0) throw bad(`Work type ${unknown.join(', ')} is not in the snapshot.`);
    const used = schemeWorkTypeIds(snapshot, scheme.projectIds);
    const unused = used === null ? [] : change.workTypeIds.filter((id) => !used.has(id));
    if (unused.length > 0) {
      const label = unused.map((id) => `${names.get(id) ?? id} (${id})`).join(', ');
      throw bad(`${label}: no project using field scheme "${scheme.name}" has ${unused.length === 1 ? 'this work type' : 'these work types'}.`);
    }
  }
  // what Jira allows on the field in this scheme is known only for a field the snapshot holds, from a crawl that read the items
  if (field === undefined || snapshot.fieldSchemeItems === undefined) return;
  const refusal = schemeChangeRefusal(scheme, snapshot.fieldSchemeItems, field.id, change, names);
  if (refusal !== null && !(opts.allowSameRequirement && refusal.sameRequirement)) throw bad(refusal.text);
}

/** The answer to a hide in a field configuration that already hides the field. */
export function configHidesFieldRefusal(configName: string): string {
  return `Field configuration "${configName}" already hides the field, so nothing changes.`;
}

/**
 * True when the snapshot holds every context of the field: the contexts stage finished and did not warn for this field
 * (the engine's own test, contextsReadFor in src/impact/index.ts). Otherwise the projects it reaches are not known.
 */
function contextsKnown(snapshot: Pick<Snapshot, 'stages'>, fieldId: string): boolean {
  return contextsReadIn(snapshot.stages.contexts, fieldId);
}

/**
 * The contexts stage's own test for one field: true when the stage finished and none of its warnings (the folded line
 * past the warning cap included) names the field's context list. The Fields page reads the same test from the coverage
 * answer, the Field page from field.options contextsKnown, so both say the same about a field whose contexts were not read.
 */
export function contextsReadIn(meta: Pick<StageMeta, 'status' | 'warnings'> | undefined, fieldId: string): boolean {
  return meta?.status === 'done' && !meta.warnings.some((w) => w.startsWith('contexts: ') && w.includes(` of ${fieldId};`));
}

/**
 * The projects the field's contexts list, and whether a context is global (src/impact/index.ts contextProjectIds counts
 * a global context as reaching every company-managed project, and narrowContextRefusal does the same): every id a
 * context lists, also ids the snapshot's project list lacks (an archived project, or one the app cannot browse). Null
 * when the snapshot has no context list.
 */
function contextReach(snapshot: Partial<Pick<Snapshot, 'contexts'>>, fieldId: string): { global: boolean; ids: Set<string> } | null {
  if (snapshot.contexts === undefined) return null;
  const contexts = snapshot.contexts.filter((c) => c.fieldId === fieldId);
  return { global: contexts.some((c) => c.isGlobalContext), ids: new Set(contexts.flatMap((c) => c.projectIds)) };
}

/**
 * The project ids the field's contexts list that are not in the snapshot's project list (archived, deleted, or not
 * browsable by the app: nothing in the crawl tells these apart), in the order the contexts list them. [] when a context
 * is global, or when the snapshot has no context or project list.
 */
export function unlistedContextProjectIds(snapshot: Partial<Pick<Snapshot, 'contexts' | 'projects'>>, fieldId: string): string[] {
  const reach = contextReach(snapshot, fieldId);
  const projects = snapshot.projects;
  if (reach === null || reach.global || projects === undefined) return [];
  const listed = new Set(projects.map((p) => p.id));
  return [...reach.ids].filter((id) => !listed.has(id));
}

/**
 * The field configurations (each with a project, as field.options lists them) none of whose projects the field's
 * contexts reach: hiding the field there changes nothing. Null when that is not known: the snapshot does not hold every
 * context of the field (contextsKnown), or has no context, configuration or configuration scheme list. [] when a
 * context is global.
 */
export function unreachedConfigIds(
  snapshot: Pick<Snapshot, 'stages'> & Partial<Pick<Snapshot, 'contexts' | 'fieldConfigs' | 'fieldConfigSchemes'>>,
  fieldId: string,
): string[] | null {
  const reach = contextReach(snapshot, fieldId);
  if (reach === null || snapshot.fieldConfigs === undefined || snapshot.fieldConfigSchemes === undefined || !contextsKnown(snapshot, fieldId)) return null;
  if (reach.global) return [];
  const schemes = snapshot.fieldConfigSchemes;
  return snapshot.fieldConfigs
    .map((c) => ({ id: c.id, projectIds: new Set(schemes.filter((s) => s.configIds.includes(c.id)).flatMap((s) => s.projectIds)) }))
    .filter((c) => c.projectIds.size > 0 && ![...c.projectIds].some((id) => reach.ids.has(id)))
    .map((c) => c.id);
}

/** The answer to a hide in a field configuration that no project with the field uses. */
export function configLacksFieldRefusal(configName: string, fieldName: string): string {
  return `No project that uses field configuration "${configName}" has "${fieldName}" (its contexts do not reach them), so hiding it there changes nothing.`;
}

/**
 * Why a narrowContext keeping `keep` is not a narrowing the engine can judge, or null when it is. Every kept id must be
 * a project in the snapshot. When the snapshot knows the field's contexts: every kept project must be one the field
 * reaches today (every company-managed project, and any project a context lists, when a context is global; else the
 * contexts' projects), and, with no global context,
 * the change must drop at least one of them (keeping all of them changes nothing). A global context made into one for
 * every project is a change (a project created later no longer gets the field), so it is judged.
 */
export function narrowContextRefusal(
  snapshot: Pick<Snapshot, 'stages'> & Partial<Pick<Snapshot, 'projects' | 'contexts'>>,
  keep: readonly string[],
  field: { id: string; name: string } | undefined,
): string | null {
  const projects = snapshot.projects;
  const keyOf = (id: string) => projects?.find((p) => p.id === id)?.key ?? id;
  if (projects !== undefined) {
    const unknown = keep.filter((id) => !projects.some((p) => p.id === id));
    if (unknown.length > 0) {
      return `${unknown.length === 1 ? 'Project' : 'Projects'} ${andList(unknown)} ${unknown.length === 1 ? 'is' : 'are'} not in the snapshot. Pick from the projects listed for the field, or run a new crawl.`;
    }
  }
  if (field === undefined || snapshot.contexts === undefined || projects === undefined || !contextsKnown(snapshot, field.id)) return null;
  const contexts = snapshot.contexts.filter((c) => c.fieldId === field.id);
  const global = contexts.some((c) => c.isGlobalContext);
  const listed = projects.map((p) => p.id).filter((id) => contexts.some((c) => c.projectIds.includes(id)));
  // a global context reaches the company-managed projects only (a team-managed project keeps its own fields), plus
  // any project a context lists, as the engine counts it (src/impact/index.ts contextProjectIds)
  const reach = global ? projects.filter((p) => !p.simplified || listed.includes(p.id)).map((p) => p.id) : listed;
  // contexts that list only projects the snapshot lacks: keeping none is a change (it removes the field from those)
  if (!global && reach.length === 0 && !(keep.length === 0 && unlistedContextProjectIds(snapshot, field.id).length > 0)) {
    return `No context of "${field.name}" reaches a project in the snapshot, so there is nothing to restrict.`;
  }
  const outside = keep.filter((id) => !reach.includes(id));
  if (outside.length > 0) {
    const keys = andList(outside.map(keyOf));
    return `"${field.name}" does not reach ${outside.length === 1 ? 'project' : 'projects'} ${keys} today, so keeping ${outside.length === 1 ? 'it' : 'them'} is not a narrowing. Pick from the projects listed for the field.`;
  }
  // a context that also lists a project the snapshot lacks: keeping every listed project still removes the field there
  if (!global && reach.every((id) => keep.includes(id)) && unlistedContextProjectIds(snapshot, field.id).length === 0) {
    return `"${field.name}" is available only in ${andList(reach.map(keyOf))} today, so keeping ${reach.length === 1 ? 'that project' : 'every one of them'} changes nothing.`;
  }
  return null;
}

/** The answer to a removeFromScreen on a screen the field is not on. */
export function screenLacksFieldRefusal(fieldName: string, screenName: string): string {
  return `"${fieldName}" is not on screen "${screenName}", so there is nothing to remove.`;
}

/**
 * True when the snapshot says for certain which screens hold the field: the screens stage finished, its per-field
 * screen list is in the snapshot, and no warning says the field's own screen list could not be read (src/crawl/
 * screens.ts screensOfField names the path /field/{id}/screens in that warning). Otherwise a missing row proves nothing.
 */
function screenUsesKnown(snapshot: Pick<Snapshot, 'stages'> & Partial<Pick<Snapshot, 'screenFieldUses'>>, fieldId: string): boolean {
  const meta = snapshot.stages.screens;
  if (snapshot.screenFieldUses === undefined || meta.status !== 'done') return false;
  const path = `/field/${encodeURIComponent(fieldId)}/screens`;
  return !meta.warnings.some((w) => w.includes(path));
}

/** The answer to a removeFromFieldScheme on a scheme that does not hold the field. */
export function schemeLacksFieldForRemoveRefusal(schemeName: string): string {
  return `Field scheme "${schemeName}" does not hold the field, so there is nothing to remove.`;
}

/** The answer to a removeFromFieldScheme Jira does not allow (FieldSchemeItem.canRemove false); the page's scheme selector says the same. */
export function schemeRemoveNotAllowedRefusal(schemeName: string): string {
  return `Jira does not allow removing this field from field scheme "${schemeName}".`;
}

/** The answer to a setRequiredInFieldScheme Jira does not allow (FieldSchemeItem.canChangeRequired false). */
export function schemeRequiredNotAllowedRefusal(schemeName: string): string {
  return `Jira does not allow changing whether this field is required in field scheme "${schemeName}".`;
}

/**
 * Why a field-scheme change is one Jira refuses or one that changes nothing, read from the same FieldSchemeItem the
 * engine reads (src/impact/change-scheme.ts scopeOf, stop): the scheme does not hold the field; Jira does not allow the
 * operation; the field is in the scheme only for other work types than the change names; or (setRequiredInFieldScheme)
 * the field already has the asked requirement on every work type the change reaches (sameRequirement), or on some of
 * the work types it names (those are named in the refusal; not sameRequirement, so field.valueCount refuses it too). Null when the
 * engine has something to judge. The engine answers each of these with one NONE row, which its headline would call a
 * change that "breaks nothing"; the resolver refuses them instead, as it refuses a delete of a locked field.
 */
export function schemeChangeRefusal(
  scheme: { id: string; name: string; fieldIds: readonly string[] },
  items: readonly FieldSchemeItem[],
  fieldId: string,
  change: Extract<ChangeSpec, { kind: 'removeFromFieldScheme' | 'setRequiredInFieldScheme' }>,
  workTypeNames: ReadonlyMap<string, string>,
): { text: string; sameRequirement: boolean } | null {
  const remove = change.kind === 'removeFromFieldScheme';
  if (!scheme.fieldIds.includes(fieldId)) {
    const text = remove
      ? schemeLacksFieldForRemoveRefusal(scheme.name)
      : change.required
        ? schemeLacksFieldRefusal(scheme.name)
        : `Field scheme "${scheme.name}" does not hold the field, so there is nothing to make optional.`;
    return { text, sameRequirement: false };
  }
  const item = items.find((i) => i.schemeId === scheme.id && i.fieldId === fieldId) ?? defaultSchemeItem(scheme.id, fieldId);
  if (remove && !item.canRemove) return { text: schemeRemoveNotAllowedRefusal(scheme.name), sameRequirement: false };
  if (!remove && !item.canChangeRequired) return { text: schemeRequiredNotAllowedRefusal(scheme.name), sameRequirement: false };
  const wordsOf = (ids: readonly string[]) => andList(ids.map((id) => workTypeNames.get(id) ?? id));
  const asked: string[] | 'all' = change.workTypeIds === undefined || change.workTypeIds.length === 0 ? 'all' : [...new Set(change.workTypeIds)];
  const affected = intersectWorkTypes(asked, item.workTypeIds.length > 0 ? item.workTypeIds : 'all');
  if (affected !== 'all' && affected.length === 0) {
    return { text: `In field scheme "${scheme.name}" the field is only on ${wordsOf(item.workTypeIds)}, so nothing changes for ${wordsOf(asked === 'all' ? [] : asked)}.`, sameRequirement: false };
  }
  // some named work types are ones the field is on here and some are not: the engine would judge only the overlap while
  // its headline names every work type sent, so the report would name a work type the field never had in this scheme
  const outside = asked === 'all' || item.workTypeIds.length === 0 ? [] : asked.filter((w) => !item.workTypeIds.includes(w));
  if (outside.length > 0) {
    return { text: `In field scheme "${scheme.name}" the field is only on ${wordsOf(item.workTypeIds)}, so the change cannot name ${wordsOf(outside)}.`, sameRequirement: false };
  }
  if (remove) return null;
  const required = change.required;
  const already =
    affected === 'all'
      ? required
        ? item.isRequired === true && item.workTypeRequired.every((w) => w.isRequired)
        : item.isRequired !== true && item.workTypeRequired.every((w) => !w.isRequired)
      : affected.every((w) => requiredForWorkType(item, w) === required);
  // some named work types already have the asked requirement and others do not: the engine's headline and FS-01 row name
  // every work type sent, so the report would say a work type changes that does not. The page names only the work types
  // the change flips; a direct call that names the others too is refused, naming them, as `outside` is above
  if (!already && asked !== 'all' && affected !== 'all') {
    const same = affected.filter((w) => requiredForWorkType(item, w) === required);
    if (same.length > 0) {
      return {
        text: `In field scheme "${scheme.name}" the field is already ${required ? 'required' : 'optional'} for ${wordsOf(same)}, so the change cannot name ${same.length === 1 ? 'it' : 'them'}.`,
        sameRequirement: false,
      };
    }
  }
  if (!already) return null;
  const forTypes = asked === 'all' ? '' : ` for ${wordsOf(affected === 'all' ? asked : affected)}`;
  return { text: `The field is already ${required ? 'required' : 'optional'} in field scheme "${scheme.name}"${forTypes}, so nothing changes.`, sameRequirement: true };
}

function andList(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/** The work types the given projects use (from projectWorkTypes); null when the snapshot has a row for none of them. */
function schemeWorkTypeIds(snapshot: Pick<Snapshot, 'projectWorkTypes'>, projectIds: readonly string[]): Set<string> | null {
  const rows = snapshot.projectWorkTypes.filter((r) => projectIds.includes(r.projectId));
  if (rows.length === 0) return null;
  return new Set(rows.flatMap((r) => r.workTypeIds));
}

/**
 * The field.options answer as the resolver sends it: FieldOptions (src/api.ts, fixed) plus `workTypesByScheme`, the
 * work types each field scheme's live projects use, in the snapshot's work type order. The page limits its
 * work-type selector to these. A scheme is missing from the record when the snapshot does not know its projects' work
 * types; the page then offers every work type and says so.
 */
export type FieldOptionsAnswer = FieldOptions & {
  workTypesByScheme: Record<string, string[]>;
  /** per scheme, the field's per-work-type requirement flags (workTypeRequiredByScheme); a scheme without any is absent */
  workTypeRequiredByScheme: Record<string, { workTypeId: string; isRequired: boolean }[]>;
  /**
   * how many live projects the snapshot holds (null when the snapshot given has no project list), so the page can say
   * "all projects" for a field scheme every project uses instead of listing every key
   */
  liveProjectCount: number | null;
  /**
   * the live projects' keys, sorted (null when the snapshot given has no project list), so the page can say
   * "all projects" in a report row whose keys include every one of them instead of listing every key
   */
  liveProjectKeys: string[] | null;
  /**
   * whether a context of the field is global: true when a context the snapshot holds is global; false only when the
   * snapshot holds every context of the field (contextsKnown) and none is global; null when that is not known (a context
   * list that could not be read, no context list, or no field id given). With false, keeping every project the field
   * reaches changes nothing, so the page does not offer it as a change (the resolver refuses it: narrowContextRefusal).
   */
  hasGlobalContext: boolean | null;
  /**
   * whether the snapshot holds every context of the field (the contexts stage finished and did not warn for this field:
   * the test narrowContextRefusal and the engine's contextsReadFor use); null when no field id was given. When false,
   * the projects the field reaches (FieldOptions.projects on a field-configuration site) may be missing some, so the
   * page neither says the field reaches no project nor that keeping every listed project changes nothing.
   */
  contextsKnown: boolean | null;
  /**
   * the project ids the field's contexts list that the snapshot's project list lacks (unlistedContextProjectIds):
   * archived, deleted, or not browsable by the app. The selector cannot list them, so restricting to every listed
   * project still removes the field from these: the page sends that change instead of saying it changes nothing.
   */
  unlistedContextProjectIds: string[];
  /**
   * the field configurations none of whose projects the field reaches (unreachedConfigIds): Hide does not open on or
   * offer them, and the resolver refuses them. Null when not known (the snapshot does not hold every context of the field).
   */
  unreachedConfigIds: string[] | null;
  /**
   * the field's description as Jira holds it now (readLiveFieldDescription): the text, or null when it has none.
   * Absent when it was not read (the read failed or timed out): the page then shows no description. Read live because
   * the app stores no description; never stored.
   */
  liveDescription?: string | null;
  /**
   * the field schemes that hold the field but that no project in the snapshot's project list uses (idleFieldSchemes),
   * which `fieldSchemes` leaves out: so the page never says the field is in no field scheme when such a scheme holds it.
   * Empty when no field id was given, or on a site that does not use field schemes.
   */
  idleSchemes: IdleFieldScheme[];
  /**
   * the field's own row of the field list (src/impact/engine.ts fieldSummaries over the same snapshot): its lock state,
   * type, reach and dependent counts. The Field page reads it here instead of asking for the whole field list, which on
   * a large site takes several fields.list calls, each reading every array of the list again.
   */
  summary?: FieldSummary;
  /**
   * whether the snapshot is of a field-schemes site whose field schemes were not read (src/impact/schemes-site.ts
   * schemesUnreadOnSchemesSite): fieldModel is then 'unknown', and the contexts say nothing of where the field is
   * available. Sent with the rest of the answer so the Field page words its reach and notice from this one call, with
   * no snapshot.coverage call of its own (each call on Forge is one more admin check against Jira's hourly limit).
   */
  schemesUnread: boolean;
  /**
   * field-schemes sites: set when no field scheme a project uses holds the field and its availability outside the field
   * schemes is open (UnplacedState): where it is available is then not known, and summary.projectReach counts only the
   * projects a field scheme gives it or that are on no recorded field scheme (pageFieldSummaries). Absent otherwise.
   */
  availabilityUnplaced?: UnplacedState;
  /**
   * field-schemes sites: the keys of the projects in `projects` where Jira lists the field although the project's field
   * scheme does not hold it (src/impact/outside-schemes.ts; some product fields). Empty otherwise.
   */
  outsideSchemeProjectKeys?: string[];
  /**
   * field-configuration and unknown snapshots: set when the field has a global context and its reach leaves out a
   * team-managed project the snapshot records (pageFieldSummaries): how many team-managed projects the reach holds
   * (those a context lists). summary.projectReach then counts the reach, and the page says "All company-managed
   * projects (global context)". Absent otherwise.
   */
  globalContextTeamManaged?: number;
};

export function workTypesByScheme(snapshot: Pick<Snapshot, 'fieldSchemes' | 'workTypes' | 'projectWorkTypes'>): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  const order = new Map(snapshot.workTypes.map((w, i) => [w.id, i]));
  for (const scheme of snapshot.fieldSchemes) {
    const used = schemeWorkTypeIds(snapshot, scheme.projectIds);
    if (used === null) continue;
    out[scheme.id] = [...used].sort((a, b) => (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER) || a.localeCompare(b));
  }
  return out;
}

/**
 * The per-work-type requirement flags (FieldSchemeItem.workTypeRequired) of the field in each field scheme whose item
 * has any, keyed by scheme id. A scheme missing here has none: its scheme-wide isRequired decides every work type.
 * The page reads these to tell which way "Make required/optional" goes and to word how a scheme holds the field.
 */
export function workTypeRequiredByScheme(snapshot: Partial<Pick<Snapshot, 'fieldSchemeItems'>>, fieldId: string): Record<string, { workTypeId: string; isRequired: boolean }[]> {
  const out: Record<string, { workTypeId: string; isRequired: boolean }[]> = {};
  for (const item of snapshot.fieldSchemeItems ?? []) {
    if (item.fieldId !== fieldId || item.workTypeRequired.length === 0) continue;
    out[item.schemeId] = item.workTypeRequired.map((w) => ({ workTypeId: w.workTypeId, isRequired: w.isRequired }));
  }
  return out;
}

/**
 * Adds workTypesByScheme, liveProjectCount, liveProjectKeys, schemesUnread and (given the field id) workTypeRequiredByScheme,
 * hasGlobalContext, contextsKnown, unlistedContextProjectIds, unreachedConfigIds and idleSchemes to the engine's FieldOptions.
 */
export function withWorkTypesByScheme(
  snapshot: Pick<Snapshot, 'stages' | 'fieldSchemes' | 'workTypes' | 'projectWorkTypes'> &
    Partial<Pick<Snapshot, 'fieldSchemeItems' | 'projects' | 'contexts' | 'fieldConfigs' | 'fieldConfigSchemes'>>,
  options: FieldOptions,
  fieldId?: string,
): FieldOptionsAnswer {
  return {
    ...options,
    workTypesByScheme: workTypesByScheme(snapshot),
    workTypeRequiredByScheme: fieldId === undefined ? {} : workTypeRequiredByScheme(snapshot, fieldId),
    liveProjectCount: snapshot.projects ? snapshot.projects.length : null,
    liveProjectKeys: snapshot.projects ? snapshot.projects.map((p) => p.key).sort() : null,
    hasGlobalContext: hasGlobalContextOf(snapshot, fieldId),
    contextsKnown: fieldId === undefined ? null : snapshot.contexts !== undefined && contextsKnown(snapshot, fieldId),
    unlistedContextProjectIds: fieldId === undefined || options.fieldModel === 'fieldSchemes' ? [] : unlistedContextProjectIds(snapshot, fieldId),
    unreachedConfigIds: fieldId === undefined || options.fieldModel === 'fieldSchemes' ? null : unreachedConfigIds(snapshot, fieldId),
    idleSchemes: fieldId === undefined || options.fieldModel !== 'fieldSchemes' ? [] : idleFieldSchemes(snapshot, fieldId),
    schemesUnread: schemesUnreadOnSchemesSite(snapshot),
  };
}

/**
 * The field.options answer for one field, as the resolver and the fixture transport send it: FieldOptions with the
 * additions of FieldOptionsAnswer and the field's own FieldSummary (pageFieldSummaries, as fields.list sends it). Throws Error('FIELD_NOT_FOUND') when the snapshot
 * lacks the field. fieldSummaries runs over every field (a JQL name can be shared by several fields, so a field's
 * counts depend on the others); what pageFieldSummaries adds is worked out for the asked field only.
 */
export function fieldOptionsAnswerOf(snapshot: Snapshot, fieldId: string): FieldOptionsAnswer {
  const options = fieldOptions(snapshot, fieldId);
  const answer = withWorkTypesByScheme(snapshot, options, fieldId);
  const ix = buildIndex(snapshot);
  // the additions for this field only: the other rows are not sent, and their order does not matter here
  const list = pageFieldSummaries(snapshot, ix, fullTextClause, fieldId);
  const summary = list.fields.find((f) => f.field.id === fieldId);
  const outside = new Set(outsideSchemeProjectIds(snapshot, fieldId, ix));
  const outsideKeys = options.projects.filter((p) => outside.has(p.id)).map((p) => p.key);
  const unplaced = list.unplaced[fieldId];
  const teamManaged = list.globalContextTeamManaged[fieldId];
  return {
    ...answer,
    outsideSchemeProjectKeys: outsideKeys,
    ...(unplaced !== undefined ? { availabilityUnplaced: unplaced } : {}),
    ...(teamManaged !== undefined ? { globalContextTeamManaged: teamManaged } : {}),
    ...(summary !== undefined ? { summary } : {}),
  };
}

/** FieldOptionsAnswer.hasGlobalContext: a global context the snapshot holds is true; false only when every context is held. */
function hasGlobalContextOf(snapshot: Pick<Snapshot, 'stages'> & Partial<Pick<Snapshot, 'contexts'>>, fieldId: string | undefined): boolean | null {
  if (fieldId === undefined || snapshot.contexts === undefined) return null;
  if (snapshot.contexts.some((c) => c.fieldId === fieldId && c.isGlobalContext)) return true;
  return contextsKnown(snapshot, fieldId) ? false : null;
}

// ---------- field.valueCount for "Make required in field scheme" ----------

/**
 * The optional part of a field.valueCount payload (src/api.ts declares only { fieldId }): count the issues that would
 * need a value if the field became required in field scheme `schemeId` (for `workTypeIds` only, when given). The JQL is
 * never taken from the page: it is the engine's own data row for that change (`emptyValuesJql`).
 */
export interface RequiredInScope {
  schemeId: string;
  workTypeIds?: string[];
}
export type ValueCountPayload = { fieldId: string; requiredIn?: RequiredInScope };

/** A field.valueCount payload, checked: BAD_PAYLOAD without a string fieldId, BAD_REQUEST for a malformed requiredIn. */
export function parseValueCountPayload(payload: unknown): { fieldId: string; requiredIn: RequiredInScope | null } {
  const fieldId = fieldIdOf(payload);
  const raw = (payload as Record<string, unknown>)['requiredIn'];
  if (raw === undefined) return { fieldId, requiredIn: null };
  if (!isRecord(raw)) throw bad('requiredIn must be an object with a schemeId.');
  const extra = Object.keys(raw).filter((k) => k !== 'schemeId' && k !== 'workTypeIds');
  if (extra.length > 0) throw bad(`requiredIn does not take ${extra.map((e) => JSON.stringify(e)).join(', ')}.`);
  const schemeId = nonEmptyString(raw['schemeId'], 'requiredIn: schemeId');
  const workTypeIds = workTypeIdsOf(raw['workTypeIds'], 'requiredIn');
  return { fieldId, requiredIn: workTypeIds ? { schemeId, workTypeIds } : { schemeId } };
}

/** The answer when the field scheme the scope names does not hold the field. */
export function schemeLacksFieldRefusal(schemeName: string): string {
  return `Field scheme "${schemeName}" does not hold the field, so there is nothing to make required.`;
}

/** The answer when making the field required in the scope makes no work type required now. */
export const NOTHING_NEWLY_REQUIRED = 'Making the field required there changes no work type that is optional today, so no issue needs a value.';

// ---------- project keys in the engine's issue-search JQL ----------

/**
 * Words Jira does not take as a bare JQL value, lower case. The site's own list (`jqlReservedWords` of
 * GET /rest/api/3/jql/autocompletedata, 178 words, read 22 Dec 2026), the English stop words Atlassian's advanced-search
 * page also lists (a, an, are, at, be, but, it, no, such, that, the, their, there, these, they, this, will, all), and
 * `during`, which that list leaves out but the parser refuses as a bare value. A quoted value that is not one means the
 * same as the bare value, so the extra words only cost two quote marks.
 */
const JQL_RESERVED_VALUES: ReadonlySet<string> = new Set([
  'a', 'abort', 'access', 'add', 'after', 'alias', 'all', 'alter', 'an', 'and', 'any', 'are', 'as', 'asc', 'at', 'audit', 'avg',
  'be', 'before', 'begin', 'between', 'boolean', 'break', 'but', 'by', 'byte',
  'catch', 'cf', 'changed', 'char', 'character', 'check', 'checkpoint', 'collate', 'collation', 'column', 'commit', 'connect', 'continue', 'count', 'create', 'current',
  'date', 'decimal', 'declare', 'decrement', 'default', 'defaults', 'define', 'delete', 'delimiter', 'desc', 'difference', 'distinct', 'divide', 'do', 'double', 'drop', 'during',
  'else', 'empty', 'encoding', 'end', 'equals', 'escape', 'exclusive', 'exec', 'execute', 'exists', 'explain',
  'false', 'fetch', 'field', 'file', 'first', 'float', 'for', 'from', 'function',
  'go', 'goto', 'grant', 'greater', 'group',
  'having',
  'identified', 'if', 'immediate', 'in', 'increment', 'index', 'initial', 'inner', 'inout', 'input', 'insert', 'int', 'integer', 'intersect', 'intersection', 'into', 'is', 'isempty', 'isnull', 'it',
  'join',
  'last', 'left', 'less', 'like', 'limit', 'lock', 'long',
  'max', 'min', 'minus', 'mode', 'modify', 'modulo', 'more', 'multiply',
  'next', 'no', 'noaudit', 'not', 'notin', 'nowait', 'null', 'number',
  'object', 'of', 'on', 'option', 'or', 'order', 'outer', 'output',
  'power', 'previous', 'prior', 'privileges', 'public',
  'raise', 'raw', 'remainder', 'rename', 'resource', 'return', 'returns', 'revoke', 'right', 'row', 'rowid', 'rownum', 'rows',
  'select', 'session', 'set', 'share', 'size', 'sqrt', 'start', 'strict', 'string', 'subtract', 'such', 'sum', 'synonym',
  'table', 'that', 'the', 'their', 'then', 'there', 'these', 'they', 'this', 'to', 'trans', 'transaction', 'trigger', 'true',
  'uid', 'union', 'unique', 'update', 'user',
  'validate', 'values', 'view',
  'was', 'when', 'whenever', 'where', 'while', 'will', 'with',
]);

/** A key Jira reads as itself when written bare: an upper-case letter, then upper-case letters, digits or underscores. */
const BARE_PROJECT_KEY = /^[A-Z][A-Z0-9_]*$/;

/**
 * A project key as a JQL value: bare (`APPS`) when Jira reads it as written, else quoted (`"GO"`) with `"` and `\`
 * escaped. Jira refuses a bare value that is a reserved JQL word, and many valid project keys are one (GO, DO, IF, IS,
 * ON, TO, SET, MAX, USER, VIEW, START, ...), and it reads bare EMPTY and NULL as the keywords: read-only probes on the
 * test site (22 Dec 2026, strict jql/parse) answered `project in (APPS, GO)` with "'GO' is a reserved JQL word. You must
 * surround it in quotation marks", `project in (APPS, IS)` and `project in (APPS, DURING)` with "Expecting either a
 * value, list or function but got ...", and parsed `project in (APPS, EMPTY)` as the EMPTY keyword, while every quoted
 * form parsed as the key. Only those keys are quoted, so an ordinary key costs no extra characters in the issue-search
 * link (each quoted key adds 6 characters to it once encoded, and Jira refuses a link over about 8,190 characters).
 */
export function jqlProjectKey(key: string): string {
  if (BARE_PROJECT_KEY.test(key) && !JQL_RESERVED_VALUES.has(key.toLowerCase())) return key;
  return `"${key.replace(/["\\]/g, (c) => `\\${c}`)}"`;
}

/**
 * The JQL with every bare key of each `project in (...)` list that needs quotes quoted (jqlProjectKey); a key already
 * quoted is kept, so the result for JQL already quoted is the same JQL. Used only on JQL the engine writes itself (the
 * issue-search rows), never on a filter's own JQL, which is evidence as written.
 */
export function quoteJqlProjectKeys(jql: string): string {
  return jql.replace(/\bproject in \(([^()]*)\)/g, (_all, list: string) => {
    const keys = list.split(',').map((k) => k.trim()).filter((k) => k !== '');
    return `project in (${keys.map((k) => (k.startsWith('"') ? k : jqlProjectKey(k))).join(', ')})`;
  });
}

const ISSUE_SEARCH_LINK = /^\/issues\/\?jql=([^&#]*)$/;

/**
 * The report as the page gets it: the engine's issue-search rows (objectKind 'issues': the "without a value" row of
 * Make required, the "may hold values" rows) with each project key in their JQL that needs quotes quoted
 * (quoteJqlProjectKeys), in the evidence and in the `/issues/?jql=` link, so a key that is a reserved JQL word does not
 * make the search fail. The link is kept even when it is too long for Jira to open: the page disables its Open button
 * then (openableUrl in ui/src/format.ts) and shows the search under Details. Rows of
 * any other kind (a filter's JQL as written, its `?filter=` link) are left exactly as they are.
 */
export function withQuotedProjectKeys(report: ImpactReport): ImpactReport {
  let changed = false;
  const groups = report.groups.map((g) => {
    const items = g.items.map((it) => {
      if (it.objectKind !== 'issues') return it;
      const evidence = it.evidence === null ? null : quoteJqlProjectKeys(it.evidence);
      let link = it.link;
      const m = link === null ? null : ISSUE_SEARCH_LINK.exec(link);
      if (m) {
        try {
          link = `/issues/?jql=${encodeURIComponent(quoteJqlProjectKeys(decodeURIComponent(m[1] ?? '')))}`;
        } catch {
          // a link that does not decode is left as it is
        }
      }
      if (evidence === it.evidence && link === it.link) return it;
      changed = true;
      return { ...it, evidence, link };
    });
    return { ...g, items };
  });
  return changed ? { ...report, groups } : report;
}

/** The engine's report for the page (field.impact, the fixture, and the live count's JQL): impactOf, then withQuotedProjectKeys. */
export function pageImpactOf(snapshot: Snapshot, fieldId: string, change: ChangeSpec): ImpactReport {
  return withQuotedProjectKeys(impactOf(snapshot, fieldId, change));
}

/**
 * The JQL of the issues without a value that "Make required in field scheme" (required: true, the scope's work types)
 * would leave: the evidence of the engine's data row for exactly that change, so the count matches the row the page
 * shows. The change is checked as field.impact checks it (field model, scheme, work types). Throws AnswerError
 * (BAD_REQUEST, NOT_ON_THIS_SITE), Error('FIELD_NOT_FOUND'), AnswerError(BAD_REQUEST, schemeLacksFieldRefusal) when
 * the scheme does not hold the field, or AnswerError(BAD_REQUEST, NOTHING_NEWLY_REQUIRED) when the report has no such row.
 */
export function emptyValuesJql(snapshot: Snapshot, fieldId: string, scope: RequiredInScope): string {
  const change: ChangeSpec = scope.workTypeIds
    ? { kind: 'setRequiredInFieldScheme', schemeId: scope.schemeId, required: true, workTypeIds: scope.workTypeIds }
    : { kind: 'setRequiredInFieldScheme', schemeId: scope.schemeId, required: true };
  checkChangeAgainst(snapshot, change, fieldId, { allowSameRequirement: true });
  // checkChangeAgainst has found the scheme; a scheme without the field has no work type to make required
  const scheme = snapshot.fieldSchemes.find((s) => s.id === scope.schemeId);
  if (scheme && !scheme.fieldIds.includes(fieldId) && snapshot.fields.some((f) => f.id === fieldId)) throw bad(schemeLacksFieldRefusal(scheme.name));
  const report = pageImpactOf(snapshot, fieldId, change);
  const row = report.groups.filter((g) => g.area === 'data').flatMap((g) => g.items).find((it) => it.effect === 'MAY_CHANGE' && it.evidence !== null && / is EMPTY$/.test(it.evidence));
  if (!row || row.evidence === null) throw bad(NOTHING_NEWLY_REQUIRED);
  return row.evidence;
}

/**
 * The strict JQL check field.valueCount runs before it counts (POST, body `{ queries: [jql] }`, scope read:jira-work).
 * Jira's search answers 200 with count 0 for JQL whose operator the field does not support, instead of a 400: on the test site
 * (21 Dec 2026) `cf[10019] is not EMPTY` (Rank) and `cf[10070] is not EMPTY` (an SLA field) both count 0 although
 * issues hold values, while the strict parse answers "The operator 'is not' is not supported by the 'cf[10019]'
 * field." and "The operator 'is not' can not be used on SLAs.". So a count is shown only for JQL that parses clean.
 */
export const JQL_CHECK_PATH = '/rest/api/3/jql/parse?validation=strict';

/**
 * The errors of the one query in a jql/parse answer (`{ queries: [{ query, errors?, structure? }] }`): [] when it
 * parsed clean, null when the answer is not that shape (then the JQL was not checked).
 */
export function jqlCheckErrorsOf(body: unknown): string[] | null {
  if (!isRecord(body) || !Array.isArray(body['queries'])) return null;
  const q: unknown = body['queries'][0];
  if (!isRecord(q)) return null;
  const errors = q['errors'];
  if (errors === undefined) return [];
  if (!Array.isArray(errors)) return null;
  return errors.filter((e): e is string => typeof e === 'string' && e.trim() !== '');
}

/**
 * The note of a count Jira cannot give: the JQL check's error, the one about the operator when there are several
 * (Approvals answers an "Unknown Approval function" error first). Only an error about an operator or about a field
 * (`cf[N]`) says the field cannot be counted; any other (a reserved word, a project Jira does not know) is an error in
 * the rest of the JQL, so the note says only that Jira rejected the JQL, never blaming the field.
 */
export function unsupportedJqlNote(errors: readonly string[]): string {
  const reason = errors.find((e) => /operator/i.test(e)) ?? errors[0];
  if (reason === undefined) return 'Jira rejected the JQL, so no count is shown.';
  return /operator/i.test(reason) || /\bcf\[\d+\]/i.test(reason)
    ? `Jira cannot count this field's values with JQL: ${reason}`
    : `Jira rejected the JQL, so no count is shown: ${reason}`;
}

/**
 * The note of a field.valueCount count. Jira's search counts only the issues its caller may browse: in the deployed app
 * the caller is the app user (api.asApp), so issues in projects whose Browse Projects permission the app does not hold,
 * or under an issue security level it is not in, are left out without any sign in the answer. The note says so, and the
 * page shows the count with this scope next to it (VALUE_COUNT_SCOPE), so a low number, 0 included, is never read as
 * "no such issue".
 */
export const VALUE_COUNT_APPROXIMATE_NOTE =
  'Approximate count from the Jira search index of the issues the app can browse; issues in projects or under security levels the app cannot browse are not counted.';

/** The short scope the page shows next to a count (Field page: Issues with a value, Issues without a value right now). */
export const VALUE_COUNT_SCOPE = 'approximate; only issues the app can browse';

/** The last sentence of a field.valueCount note that a second ask may answer: the page shows Try again next to it. */
export const VALUE_COUNT_RETRY = 'Try again in a moment.';

/**
 * The note of a field.valueCount answer with no count because Jira answered `status` (not 2xx) to one of its two calls:
 * the strict JQL check (`check`) or the count (`count`). A rate limit (429) or a server error (5xx) can pass, so those
 * notes end with VALUE_COUNT_RETRY; a refusal (400, 401, 403, 404) gives the same answer when asked again, so they do not.
 * Nor does a 429 with a long wait (`longWait`, from jiraLongWaitOf: the hourly app quota): its note names the time instead.
 */
export function valueCountStatusNote(step: 'check' | 'count', status: number, longWait: { wait: JiraLongWait; now: Date } | null = null): string {
  // the hourly app quota (or another long wait): no Try again, since a second ask before that time gets the same 429
  if (status === 429 && longWait !== null) return `${longWaitCause(longWait.wait)}, so no count is shown. Try again after ${longWaitTime(longWait.wait, longWait.now)}.`;
  if (status === 429) return `Jira rate-limited the ${step === 'check' ? 'JQL check' : 'count'} (429). ${VALUE_COUNT_RETRY}`;
  if (step === 'count' && status === 400) return 'Jira rejected the JQL (400); the field may not be searchable.';
  const base = step === 'check' ? `Jira answered ${status} to the JQL check, so no count is shown.` : `Jira answered ${status} to the count request.`;
  return status >= 500 ? `${base} ${VALUE_COUNT_RETRY}` : base;
}

/** True when a field.valueCount note says a second ask may give a count (valueCountStatusNote). */
export function valueCountNoteAsksRetry(note: string | null | undefined): boolean {
  return typeof note === 'string' && note.endsWith(VALUE_COUNT_RETRY);
}

/** The field.valueCount answer when the JQL check finds errors: no count, and why. */
export function uncountableAnswer(jql: string, errors: readonly string[]): AnswerOf<'field.valueCount'> {
  return { count: null, approximate: true, jql, note: unsupportedJqlNote(errors) };
}

/**
 * The site's base URL (e.g. https://acme.atlassian.net): the store's cached value (ct:site:baseUrl) when there is one,
 * else GET /rest/api/3/serverInfo through the fetch seam, cached for next time. Null on any error; null is not cached.
 */
export async function siteBaseUrl(store: SnapshotStore, jiraFetch: JiraFetch): Promise<string | null> {
  try {
    const cached = await store.getSiteBaseUrl();
    if (cached) return cached;
    const res = await jiraFetch('/rest/api/3/serverInfo', { method: 'GET', headers: { Accept: 'application/json' } });
    if (res.status < 200 || res.status >= 300) return null;
    const info = JSON.parse(await res.text()) as { baseUrl?: unknown };
    const baseUrl = typeof info.baseUrl === 'string' ? info.baseUrl.replace(/\/+$/, '') : '';
    if (!baseUrl) return null;
    await store.setSiteBaseUrl(baseUrl);
    return baseUrl;
  } catch {
    return null;
  }
}

/** `siteBaseUrl` as a no-argument provider (the `baseUrl` dep), memoised for the life of the invocation. */
export function makeBaseUrlProvider(store: SnapshotStore, jiraFetch: JiraFetch): () => Promise<string | null> {
  let memo: string | null = null;
  return async () => {
    if (memo) return memo;
    memo = await siteBaseUrl(store, jiraFetch);
    return memo;
  };
}

// ---------- the field's description, read live ----------

/** How long field.options waits for the field's description before it answers without one. */
export const DESCRIPTION_READ_MS = 4000;

const CUSTOM_FIELD_ID = /^customfield_\d+$/;

/**
 * The field's description as Jira holds it now, read when the Field page opens the field: GET
 * /rest/api/3/field/search?type=custom&id=<fieldId> (scope read:jira-work, a call the crawl already makes as the app).
 * The app stores no description (an admin's free text can name a person), so it is read live for the page, answered
 * with field.options, and never written to storage or a log. Answers the text, null when Jira holds none (it sends ""),
 * and undefined when it was not read: an id that is not a custom field's (Jira then ignores the id filter and lists
 * every field, so no call is made), a non-2xx answer, a body without that field, a failed call, or no answer within
 * `timeoutMs`. The answer for the field is picked by its id, never by position.
 */
export async function readLiveFieldDescription(jiraFetch: JiraFetch, fieldId: string, timeoutMs: number = DESCRIPTION_READ_MS): Promise<string | null | undefined> {
  if (!CUSTOM_FIELD_ID.test(fieldId)) return undefined;
  const read = async (): Promise<string | null | undefined> => {
    try {
      const res = await jiraFetch(`/rest/api/3/field/search?type=custom&id=${encodeURIComponent(fieldId)}`, { method: 'GET', headers: { Accept: 'application/json' } });
      if (res.status < 200 || res.status >= 300) return undefined;
      const body: unknown = JSON.parse(await res.text());
      const values = isRecord(body) ? body['values'] : undefined;
      if (!Array.isArray(values)) return undefined;
      const field = values.find((v): v is Record<string, unknown> => isRecord(v) && v['id'] === fieldId);
      if (!field) return undefined;
      const description = field['description'];
      if (description === undefined || description === null) return null;
      if (typeof description !== 'string') return undefined;
      return description.trim() === '' ? null : description;
    } catch {
      return undefined;
    }
  };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), timeoutMs);
  });
  try {
    return await Promise.race([read(), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

// ---------- automation.import sent in parts: staged, then stored once ----------

/**
 * The staging index of a multi-part automation import: which import's parts are staged and where. Kept under the
 * import's own prefix (ct:auto:import:), so Clear import's prefix listing removes whatever a stopped import left.
 */
export const IMPORT_STAGING_KEY = 'ct:auto:import:staging';
/** One staged piece of part `part` of staging generation `gen`. */
export function importStagingPieceKey(gen: number, part: number, piece: number): string {
  return `${IMPORT_STAGING_KEY}:g${gen}:${part}:${piece}`;
}
/**
 * UTF-16 code units of a part's JSON per staged value. A code unit is at most 3 UTF-8 bytes once stored (a JSON
 * escape of the text adds at most one byte to a 1-byte character), so a value stays under 150 KB, well inside Forge's
 * 240 KiB value limit.
 */
export const IMPORT_STAGING_PIECE_UNITS = 50_000;
/** How many staged values are read or deleted at once. */
const STAGING_BATCH = 16;

/** The earlier parts of a multi-part import are not staged (another import started, or Clear import removed them). */
export const IMPORT_PARTS_MISSING = 'IMPORT_PARTS_MISSING';

interface ImportStaging {
  gen: number;
  importId: string;
  count: number;
  /** the part expected next (the last part is never recorded: it stores the import and removes the staging) */
  next: number;
  /** when part 0 arrived: the import time of the whole file */
  startedAt: string;
  /** pieces[i]: how many values part i is staged in */
  pieces: number[];
}

function stagingOf(v: unknown): ImportStaging | null {
  if (!isRecord(v)) return null;
  const { gen, importId, count, next, startedAt, pieces } = v;
  const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0;
  if (!isCount(gen) || typeof importId !== 'string' || !isCount(count) || !isCount(next) || typeof startedAt !== 'string') return null;
  if (!Array.isArray(pieces) || !pieces.every((p) => p === null || isCount(p))) return null;
  return { gen, importId, count, next, startedAt, pieces: pieces as number[] };
}

async function inBatches<T>(items: readonly T[], run: (item: T) => Promise<unknown>): Promise<void> {
  for (let i = 0; i < items.length; i += STAGING_BATCH) await Promise.all(items.slice(i, i + STAGING_BATCH).map(run));
}

/** A part's JSON cut into pieces of at most IMPORT_STAGING_PIECE_UNITS code units, never inside a surrogate pair. */
export function splitForStaging(text: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; ) {
    let end = Math.min(text.length, i + IMPORT_STAGING_PIECE_UNITS);
    const c = text.charCodeAt(end - 1);
    if (end < text.length && c >= 0xd800 && c <= 0xdbff) end -= 1;
    out.push(text.slice(i, end));
    i = end;
  }
  return out.length > 0 ? out : [''];
}

function stagedKeys(s: ImportStaging): string[] {
  const keys: string[] = [];
  s.pieces.forEach((n, part) => {
    for (let j = 0; j < (n ?? 0); j++) keys.push(importStagingPieceKey(s.gen, part, j));
  });
  return keys;
}

async function stagePart(kvs: KvsLike, gen: number, part: number, file: ImportFile): Promise<number> {
  const pieces = splitForStaging(JSON.stringify({ ruleCount: file.ruleCount, ruleIds: file.ruleIds, refs: file.refs }));
  await inBatches(pieces.map((piece, j) => [j, piece] as const), ([j, piece]) => kvs.set(importStagingPieceKey(gen, part, j), { piece }));
  return pieces.length;
}

async function readStagedPart(kvs: KvsLike, s: ImportStaging, part: number): Promise<ImportFile> {
  const n = s.pieces[part];
  if (typeof n !== 'number' || n < 1) throw new Error(IMPORT_PARTS_MISSING);
  const pieces: string[] = new Array<string>(n);
  await inBatches(Array.from({ length: n }, (_, j) => j), async (j) => {
    const v = await kvs.get<{ piece?: unknown }>(importStagingPieceKey(s.gen, part, j));
    if (typeof v?.piece !== 'string') throw new Error(IMPORT_PARTS_MISSING);
    pieces[j] = v.piece;
  });
  const { ruleCount, ruleIds, refs } = parseAutomationImport(JSON.parse(pieces.join('')));
  return { ruleCount, ruleIds, refs };
}

/** Removes a staged import: the index first (so it never names pieces that are gone), then its pieces. */
export async function clearImportStaging(kvs: KvsLike): Promise<void> {
  const s = stagingOf(await kvs.get(IMPORT_STAGING_KEY));
  if (!s) return;
  await kvs.delete(IMPORT_STAGING_KEY);
  await inBatches(stagedKeys(s), (key) => kvs.delete(key));
}

/** What importAutomationPart works on: the stored import, the staging storage and the clock. */
export interface AutomationImportDeps {
  getAutomation: () => Promise<StoredAutomationImport | null>;
  setAutomation: (value: AutomationImport | null) => Promise<void>;
  /** where the parts of a multi-part import wait for the last one; without it every part is merged into the stored import as it arrives */
  staging?: KvsLike;
  /** ISO time */
  now: () => string;
}

/**
 * One automation.import call. A file sent in one call is merged into the stored import at once
 * (mergeAutomationImportPart). A file sent in parts (Forge takes at most 500 KB per call) is staged part by part and
 * stored once, when its last part arrives: then the staged parts and the last part are one file, merged into the
 * stored import exactly as the same file sent in one call (with the first part's time), and the staging is removed.
 * So each part costs storage in proportion to its own size, not to everything imported so far, and the stored import
 * changes only when the whole file is in: a file whose import stops part way leaves the stored import as it was.
 * A part that is not the one the staged import expects (another import's part 0 came in between, or Clear import
 * ran) is refused with IMPORT_PARTS_MISSING; the part just sent again (a retry after a refused storage call) is taken.
 * Without `staging` (the local runner), every part is merged as it arrives (mergeAutomationImportPart).
 */
export async function importAutomationPart(deps: AutomationImportDeps, payload: unknown): Promise<AnswerOf<'automation.import'>> {
  const next = parseAutomationImport(payload);
  const part = next.part;
  const kvs = deps.staging;
  if (!part || part.count <= 1 || !kvs) {
    const merged = mergeAutomationImportPart(await deps.getAutomation(), next, deps.now());
    await deps.setAutomation(merged.stored);
    return { importedAt: merged.importedAt, refCount: next.refs.length };
  }
  const file: ImportFile = { ruleCount: next.ruleCount, ruleIds: next.ruleIds, refs: next.refs };
  const was = stagingOf(await kvs.get(IMPORT_STAGING_KEY));
  if (part.index === 0) {
    // a new import of a file: whatever an earlier, stopped import staged goes first
    if (was) {
      await kvs.delete(IMPORT_STAGING_KEY);
      await inBatches(stagedKeys(was), (key) => kvs.delete(key));
    }
    const gen = (was?.gen ?? 0) + 1;
    const startedAt = deps.now();
    const pieces = await stagePart(kvs, gen, 0, file);
    const s: ImportStaging = { gen, importId: part.importId, count: part.count, next: 1, startedAt, pieces: [pieces] };
    await kvs.set(IMPORT_STAGING_KEY, s);
    return { importedAt: startedAt, refCount: next.refs.length };
  }
  const expected = was !== null && was.importId === part.importId && was.count === part.count && (part.index === was.next || part.index === was.next - 1);
  if (!expected || !was) throw new Error(IMPORT_PARTS_MISSING);
  if (part.index < part.count - 1) {
    const pieces = await stagePart(kvs, was.gen, part.index, file);
    const staged = [...was.pieces];
    staged[part.index] = pieces;
    await kvs.set(IMPORT_STAGING_KEY, { ...was, next: Math.max(was.next, part.index + 1), pieces: staged });
    return { importedAt: was.startedAt, refCount: next.refs.length };
  }
  // the last part: the staged parts and this one are the file
  const files: ImportFile[] = [];
  for (let i = 0; i < part.index; i++) files.push(await readStagedPart(kvs, was, i));
  files.push(file);
  const whole: ImportFile = {
    ruleCount: files.reduce((n, f) => n + f.ruleCount, 0),
    ruleIds: files.flatMap((f) => f.ruleIds),
    refs: files.flatMap((f) => f.refs),
  };
  const stored = mergeAutomationImport(await deps.getAutomation(), whole, was.startedAt);
  await deps.setAutomation(stored);
  // the import is stored; a failure while removing the staging is not the import's (the next part 0 or Clear import
  // removes it). The pieces go only once the index is gone, so the index never names pieces that are gone.
  try {
    await kvs.delete(IMPORT_STAGING_KEY);
    await inBatches(stagedKeys(was), (key) => kvs.delete(key));
  } catch {
    // left for the next part 0, or Clear import's prefix listing
  }
  return { importedAt: was.startedAt, refCount: next.refs.length };
}

/** `20261220T031500Z-k3f9`: the ISO time without punctuation, then 4 random base-36 characters. */
export function makeRunId(now: Date, random: () => number = Math.random): string {
  const iso = now.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '');
  const alphabet = '0123456789abcdefghijklmnopqrstuvwxyz';
  let tail = '';
  for (let i = 0; i < 4; i++) tail += alphabet.charAt(Math.min(alphabet.length - 1, Math.floor(random() * alphabet.length)));
  return `${iso}-${tail}`;
}

// ---------- field schemes that hold a field but that no listed project uses ----------

/** A field scheme that holds the field and that no project in the snapshot's project list uses. */
export interface IdleFieldScheme {
  id: string;
  name: string;
  isDefault: boolean;
  use: IdleSchemeUse;
}

const IDLE_USE_RANK: Record<IdleSchemeUse, number> = { unseen: 2, maybeUnseen: 1, none: 0 };

/**
 * IdleSchemeUse of a scheme id, read from the fieldSchemes stage's warnings the way the engine's
 * SnapshotIndex.unseenSchemeUse reads them ('certain' is 'unseen', 'maybe' is 'maybeUnseen').
 */
function idleSchemeUseOf(snapshot: Pick<Snapshot, 'stages'>): (schemeId: string) => IdleSchemeUse {
  const unseen = unseenProjectsByScheme(snapshot.stages.fieldSchemes?.warnings ?? []);
  const schemesPerProject = new Map<string, number>();
  for (const ids of unseen.bySchemeId.values()) for (const p of ids) schemesPerProject.set(p, (schemesPerProject.get(p) ?? 0) + 1);
  return (schemeId) => {
    const ids = [...(unseen.bySchemeId.get(schemeId) ?? [])];
    if (ids.some((p) => schemesPerProject.get(p) === 1)) return 'unseen';
    return ids.length > 0 || unseen.maybeMore ? 'maybeUnseen' : 'none';
  };
}

/**
 * The field schemes that hold the field but that no project in the snapshot's project list uses (FieldOptions.fieldSchemes
 * leaves them out), the most used first: a scheme only a project the app cannot see uses, or none. Empty on a snapshot
 * that is not from a field-schemes site, or that has no project list.
 */
export function idleFieldSchemes(snapshot: Pick<Snapshot, 'stages' | 'fieldSchemes'> & Partial<Pick<Snapshot, 'projects'>>, fieldId: string): IdleFieldScheme[] {
  if (fieldModelOf(snapshot) !== 'fieldSchemes' || !snapshot.projects) return [];
  const live = new Set(snapshot.projects.map((p) => p.id));
  const use = idleSchemeUseOf(snapshot);
  return snapshot.fieldSchemes
    .filter((s) => s.fieldIds.includes(fieldId) && !s.projectIds.some((p) => live.has(p)))
    .map((s) => ({ id: s.id, name: s.name, isDefault: s.isDefault, use: use(s.id) }))
    .sort((a, b) => IDLE_USE_RANK[b.use] - IDLE_USE_RANK[a.use] || a.name.localeCompare(b.name));
}

/**
 * The fields.list answer's idleSchemeUse: every field that only schemes with no listed project hold, with the strongest
 * use among them. Empty on a snapshot that is not from a field-schemes site, or that has no project list.
 */
export function idleSchemeUseByField(snapshot: Pick<Snapshot, 'stages' | 'fieldSchemes'> & Partial<Pick<Snapshot, 'projects'>>): Record<string, IdleSchemeUse> {
  return idleSchemeUseMaps(snapshot).idleOnly;
}

/**
 * The fields.list answer's unseenSchemeUseOfUsedFields: every field that a scheme a listed project uses holds and that a
 * scheme with no listed project also holds, when a project the app cannot see uses or may use such a scheme (the
 * strongest use). Empty on a snapshot that is not from a field-schemes site, or that has no project list.
 */
export function unseenSchemeUseOfUsedFields(snapshot: Pick<Snapshot, 'stages' | 'fieldSchemes'> & Partial<Pick<Snapshot, 'projects'>>): Record<string, Exclude<IdleSchemeUse, 'none'>> {
  return idleSchemeUseMaps(snapshot).alsoUsed;
}

/** Both idle-scheme maps of the fields.list answer, from one pass over the field schemes. */
export function idleSchemeUseMaps(snapshot: Pick<Snapshot, 'stages' | 'fieldSchemes'> & Partial<Pick<Snapshot, 'projects'>>): {
  idleOnly: Record<string, IdleSchemeUse>;
  alsoUsed: Record<string, Exclude<IdleSchemeUse, 'none'>>;
} {
  if (fieldModelOf(snapshot) !== 'fieldSchemes' || !snapshot.projects) return { idleOnly: {}, alsoUsed: {} };
  const live = new Set(snapshot.projects.map((p) => p.id));
  const use = idleSchemeUseOf(snapshot);
  const heldByUsed = new Set<string>();
  const idle = new Map<string, IdleSchemeUse>();
  for (const s of snapshot.fieldSchemes) {
    if (s.projectIds.some((p) => live.has(p))) {
      for (const f of s.fieldIds) heldByUsed.add(f);
      continue;
    }
    const u = use(s.id);
    for (const f of s.fieldIds) {
      const was = idle.get(f);
      if (was === undefined || IDLE_USE_RANK[u] > IDLE_USE_RANK[was]) idle.set(f, u);
    }
  }
  const idleOnly: Record<string, IdleSchemeUse> = {};
  const alsoUsed: Record<string, Exclude<IdleSchemeUse, 'none'>> = {};
  for (const [f, u] of idle) {
    if (!heldByUsed.has(f)) idleOnly[f] = u;
    else if (u !== 'none') alsoUsed[f] = u;
  }
  return { idleOnly, alsoUsed };
}

// ---------- the field list's reach and counts, as the pages show them ----------

/** The fields.list answer's field rows, with the maps the Reach cell reads besides the idle-scheme maps. */
export interface PageFieldSummaries {
  fields: FieldSummary[];
  /** field id -> UnplacedState, for the fields whose availability outside the field schemes is open */
  unplaced: Record<string, UnplacedState>;
  /** field id -> OutsideSchemeReach, for the fields Jira lists in some project outside its field scheme */
  outsideReach: Record<string, OutsideSchemeReach>;
  /**
   * field id -> how many team-managed projects its reach holds, for the fields with a global context whose reach leaves
   * out a team-managed project (field-configuration and unknown snapshots; the answers' globalContextTeamManaged)
   */
  globalContextTeamManaged: Record<string, number>;
}

/** src/impact/full-text.ts fullTextClause (a test passes one that counts its calls). */
type ClauseOf = (jql: string | null | undefined) => string | null;

/**
 * The filters and boards whose own JQL searches with `text ~` or `textFields ~` (src/impact/full-text.ts fullTextClause),
 * found once per snapshot. fullTextDeleteItems makes a row for each of them in the delete report of every free-text
 * field: a filter, a board built on such a filter or whose sub-filter searches so, and a board one of whose quick
 * filters does (its row names the quick filter; the count, as for a reference by name, counts its board). A search on
 * projects where the field is not available keeps its row too (it may match values hidden there from an earlier field
 * scheme), as does one for a field in no field scheme, so the set is the same for every free-text field.
 */
function fullTextSearches(snapshot: Pick<Snapshot, 'filters' | 'boards'>, clauseOf: ClauseOf): { filters: Set<string>; boards: Set<string> } {
  const filters = new Set((snapshot.filters ?? []).filter((f) => clauseOf(f.jql) !== null).map((f) => f.id));
  const boards = new Set<string>();
  for (const b of snapshot.boards ?? []) {
    const viaFilter = b.filterId !== null && filters.has(b.filterId);
    if (viaFilter || clauseOf(b.subFilterJql) !== null || b.quickFilters.some((qf) => clauseOf(qf.jql) !== null)) boards.add(b.id);
  }
  return { filters, boards };
}

/**
 * The JQL references and board fields of a snapshot by field, read once: what fieldSummaries counts for a field
 * (countedFiltersAndBoards) is then a lookup, not a pass over every reference and board per field.
 */
interface FieldRefLookup {
  /** field id -> the filters whose JQL names it */
  filtersOf: Map<string, Set<string>>;
  /** field id -> the boards whose quick filter or sub-filter names it, or that estimate or rank by it */
  boardsOf: Map<string, Set<string>>;
  /** filter id -> the boards built on it */
  boardsOnFilter: Map<string, string[]>;
}

function fieldRefLookup(snapshot: Pick<Snapshot, 'jqlFieldRefs' | 'boards'>): FieldRefLookup {
  const out: FieldRefLookup = { filtersOf: new Map(), boardsOf: new Map(), boardsOnFilter: new Map() };
  const put = <K, V>(m: Map<K, Set<V>>, k: K, v: V): void => {
    const set = m.get(k);
    if (set === undefined) m.set(k, new Set([v]));
    else set.add(v);
  };
  for (const ref of snapshot.jqlFieldRefs) {
    if (ref.sourceKind === 'filter') put(out.filtersOf, ref.fieldId, ref.sourceId);
    else put(out.boardsOf, ref.fieldId, ref.sourceId);
  }
  for (const board of snapshot.boards) {
    if (board.estimationFieldId !== null && board.estimationFieldId !== undefined) put(out.boardsOf, board.estimationFieldId, board.id);
    if (board.rankFieldId !== null && board.rankFieldId !== undefined) put(out.boardsOf, board.rankFieldId, board.id);
    if (board.filterId !== null) {
      const list = out.boardsOnFilter.get(board.filterId);
      if (list === undefined) out.boardsOnFilter.set(board.filterId, [board.id]);
      else list.push(board.id);
    }
  }
  return out;
}

/**
 * The filters and boards fieldSummaries counts for a field: the filters whose JQL names it, and the boards that estimate
 * or rank by it, are built on such a filter, or whose quick filter or sub-filter names it.
 */
function countedFiltersAndBoards(refs: FieldRefLookup, fieldId: string): { filters: ReadonlySet<string>; boards: Set<string> } {
  const filters = refs.filtersOf.get(fieldId) ?? new Set<string>();
  const boards = new Set(refs.boardsOf.get(fieldId) ?? []);
  for (const f of filters) for (const b of refs.boardsOnFilter.get(f) ?? []) boards.add(b);
  return { filters, boards };
}

/** The size of the union of a large set and some small ones, without copying the large one. */
function unionSize(large: ReadonlySet<string>, ...small: ReadonlySet<string>[]): number {
  const extra = new Set<string>();
  for (const s of small) for (const v of s) if (!large.has(v)) extra.add(v);
  return large.size + extra.size;
}

/**
 * src/impact/engine.ts fieldSummaries, with what the field pages need on top of it:
 * - a field in no field scheme a project uses whose availability outside the field schemes is open ('listed' or
 *   'unsettled', UnplacedState): the reach keeps only the projects a field scheme gives it and those on no recorded
 *   field scheme (as for every field), never the company-managed projects where it only may be available, and
 *   `unplaced` says why the rest is not known, so the Reach cell reads neither "All projects (field schemes)" nor
 *   "No projects (in no field scheme)" for it;
 * - a field Jira lists in a project outside that project's field scheme: `outsideReach` splits the reach, so the Reach
 *   cell does not credit the field schemes with those projects;
 * - a field with a global context on a snapshot that is not of a field-schemes site and records a team-managed project:
 *   a global context reaches every company-managed project and only the team-managed projects a context lists
 *   (src/impact/index.ts contextProjectIds, as the delete data row, the context row and field.options count it), so the
 *   reach is that count instead of fieldSummaries' -1 when it leaves a project out, and `globalContextTeamManaged`
 *   says how many team-managed projects it holds, so the Reach cell reads "All company-managed projects (global
 *   context)" and never "All projects" (when the snapshot records no company-managed project the reach equals that
 *   count, and the cell says the global context reaches none: ui/src/format.ts companyManagedReachLabel);
 * - a free-text custom field (src/impact/full-text.ts): the filters and boards its delete report lists for their
 *   `text ~` or `textFields ~` search (fullTextSearches) are counted with its filters and boards (a board counts once,
 *   as for a reference by name). The searches are found once per snapshot, not once per field, and the references and
 *   boards are read once into lookups (fieldRefLookup), so each field's count is a few lookups.
 * `onlyFieldId`: work out the additions for that field only (field.options asks for one field); the rows of the other
 * fields are fieldSummaries' own and the order is not changed.
 * Sorted as fieldSummaries sorts (dependents descending, then name).
 */
export function pageFieldSummaries(snapshot: Snapshot, ix: SnapshotIndex = buildIndex(snapshot), clauseOf: ClauseOf = fullTextClause, onlyFieldId?: string): PageFieldSummaries {
  const base = fieldSummaries(snapshot);
  const unplaced: Record<string, UnplacedState> = {};
  const outsideReach: Record<string, OutsideSchemeReach> = {};
  const globalContextTeamManaged: Record<string, number> = {};
  const outside = ix.fieldModel === 'fieldSchemes' ? outsideAvailability(snapshot).byField : new Map<string, Set<string>>();
  // the team-managed projects the snapshot records, where the field schemes do not decide (contexts do)
  const teamManaged = ix.schemesSite ? new Set<string>() : new Set(snapshot.projects.filter((p) => p.simplified).map((p) => p.id));
  const refs = fieldRefLookup(snapshot);
  const fullText = fullTextSearches(snapshot, clauseOf);
  const anyFullText = fullText.filters.size > 0 || fullText.boards.size > 0;
  const projectCount = snapshot.projects.length;
  const heldIn = schemeHoldsIn(ix);
  const onNoScheme = (projectId: string): boolean => ix.schemesListing(projectId).length === 0;
  let resort = false;
  const fields = base.map((summary): FieldSummary => {
    const id = summary.field.id;
    if (onlyFieldId !== undefined && id !== onlyFieldId) return summary;
    let next = summary;
    const state = ix.availabilityUnplaced(id);
    if (state !== null) {
      unplaced[id] = state;
      // a field whose outside-scheme entry names only some of its projects (", and N more": SnapshotIndex.outsideUncounted)
      // keeps its open state, and the projects the entry names are known: they count, and the cell says how the reach splits
      const listed = outside.get(id);
      const sure = ix.fieldProjectIds(id).filter((p) => onNoScheme(p) || heldIn(id, p) || (listed?.has(p) ?? false));
      next = { ...next, projectReach: sure.length > 0 && sure.length === projectCount ? -1 : sure.length };
      if (listed !== undefined && listed.size > 0) {
        const schemes = sure.filter((p) => heldIn(id, p)).length;
        const out = sure.filter((p) => listed.has(p) && !heldIn(id, p)).length;
        if (out > 0) outsideReach[id] = { schemes, outside: out, other: sure.length - schemes - out };
      }
    } else if ((outside.get(id)?.size ?? 0) > 0) {
      const listed = outside.get(id) as Set<string>;
      const ids = ix.fieldProjectIds(id);
      const schemes = ids.filter((p) => heldIn(id, p)).length;
      const out = ids.filter((p) => listed.has(p) && !heldIn(id, p)).length;
      if (out > 0) outsideReach[id] = { schemes, outside: out, other: ids.length - schemes - out };
    }
    if (teamManaged.size > 0 && ix.contextsOf(id).some((c) => c.isGlobalContext)) {
      const reach = ix.fieldProjectIds(id);
      if (reach.length < projectCount) {
        globalContextTeamManaged[id] = reach.filter((p) => teamManaged.has(p)).length;
        if (next.projectReach !== reach.length) next = { ...next, projectReach: reach.length };
      }
    }
    if (anyFullText && isFreeTextField(summary.field)) {
      const counted = countedFiltersAndBoards(refs, id);
      const filters = unionSize(fullText.filters, counted.filters);
      const boards = unionSize(fullText.boards, counted.boards);
      if (filters !== next.counts.filters || boards !== next.counts.boards) {
        const dependents = next.dependents - next.counts.filters - next.counts.boards + filters + boards;
        next = { ...next, counts: { ...next.counts, filters, boards }, dependents };
        resort = true;
      }
    }
    return next;
  });
  if (resort && onlyFieldId === undefined) fields.sort((a, b) => b.dependents - a.dependents || a.field.name.localeCompare(b.field.name));
  return { fields, unplaced, outsideReach, globalContextTeamManaged };
}

/** The ids of the projects where Jira lists the field outside that project's field scheme and the reach counts it. */
export function outsideSchemeProjectIds(snapshot: Snapshot, fieldId: string, ix: SnapshotIndex = buildIndex(snapshot)): string[] {
  if (ix.fieldModel !== 'fieldSchemes') return [];
  const listed = outsideAvailability(snapshot).byField.get(fieldId);
  if (listed === undefined || listed.size === 0) return [];
  const heldIn = schemeHoldsIn(ix);
  return ix.fieldProjectIds(fieldId).filter((p) => listed.has(p) && !heldIn(fieldId, p));
}

/**
 * Whether a field scheme listing the project holds the field, by a Set of each scheme's field ids built once: a scheme
 * can hold every field of a large site, and the list asks this for many fields in every company-managed project.
 */
function schemeHoldsIn(ix: SnapshotIndex): (fieldId: string, projectId: string) => boolean {
  const sets = new Map<string, Set<string>>();
  const setOf = (scheme: FieldSchemeRec): Set<string> => {
    let set = sets.get(scheme.id);
    if (!set) {
      set = new Set(scheme.fieldIds);
      sets.set(scheme.id, set);
    }
    return set;
  };
  return (fieldId, projectId) => ix.schemesListing(projectId).some((s) => setOf(s).has(fieldId));
}

// ---------- the fields.list answer, one page at a time under Forge's invoke answer limit ----------

/**
 * Bytes of JSON one fields.list answer is kept under. Forge refuses a front-end invoke answer over 5 MB
 * (developer.atlassian.com/platform/forge/limits-invocation); a FieldSummary is about 600 bytes, so one page holds
 * several thousand fields and most sites need one page.
 */
export const FIELDS_LIST_ANSWER_BUDGET = 4_000_000;

/** The offset of a fields.list payload: 0 when absent; Error('BAD_PAYLOAD') when it is not a whole number from 0. */
/**
 * The crawl.start payload: `{}` or `{ fresh: boolean }`, nothing else (the page sends `{ fresh: true }` from Start a new
 * crawl). Error('BAD_PAYLOAD') for any other shape. No payload reads as `{}`.
 */
export function crawlStartPayloadOf(payload: unknown): { fresh: boolean } {
  if (payload === undefined || payload === null) return { fresh: false };
  if (!isRecord(payload)) throw new Error('BAD_PAYLOAD');
  if (Object.keys(payload).some((k) => k !== 'fresh')) throw new Error('BAD_PAYLOAD');
  const fresh = payload['fresh'];
  if (fresh !== undefined && typeof fresh !== 'boolean') throw new Error('BAD_PAYLOAD');
  return { fresh: fresh === true };
}

export function fieldsListOffsetOf(payload: unknown): number {
  if (payload === undefined || payload === null) return 0;
  if (!isRecord(payload)) throw new Error('BAD_PAYLOAD');
  const offset = payload['offset'];
  if (offset === undefined) return 0;
  if (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0) throw new Error('BAD_PAYLOAD');
  return offset;
}

/**
 * One page of the fields.list answer: the fields from `offset` that fit in `budget` bytes of JSON (at least one, so the
 * list always moves on), each idle-scheme map cut to those fields, the total, and `nextOffset` when fields are left.
 * An offset past the end answers an empty last page.
 */
export function fieldsListPage(
  asOf: string,
  fields: readonly FieldSummary[],
  maps: {
    idleOnly: Record<string, IdleSchemeUse>;
    alsoUsed: Record<string, Exclude<IdleSchemeUse, 'none'>>;
    unplaced?: Record<string, UnplacedState>;
    outsideReach?: Record<string, OutsideSchemeReach>;
    globalContextTeamManaged?: Record<string, number>;
  },
  offset: number,
  budget: number = FIELDS_LIST_ANSWER_BUDGET,
): AnswerOf<'fields.list'> {
  const total = fields.length;
  // the answer's frame at its largest: the numbers at their longest, the maps empty
  let size = jsonBytes({ asOf, fields: [], idleSchemeUse: {}, unseenSchemeUseOfUsedFields: {}, unplacedAvailability: {}, outsideSchemeReach: {}, globalContextTeamManaged: {}, total: Number.MAX_SAFE_INTEGER, nextOffset: Number.MAX_SAFE_INTEGER });
  const page: FieldSummary[] = [];
  const idleSchemeUse: Record<string, IdleSchemeUse> = {};
  const usedToo: Record<string, Exclude<IdleSchemeUse, 'none'>> = {};
  const unplaced: Record<string, UnplacedState> = {};
  const outsideReach: Record<string, OutsideSchemeReach> = {};
  const teamManaged: Record<string, number> = {};
  const entry = (id: string, value: unknown): number => (value !== undefined ? jsonBytes(id) + jsonBytes(value) + 2 : 0);
  let i = Math.min(offset, total);
  for (; i < total; i++) {
    const f = fields[i] as FieldSummary;
    const id = f.field.id;
    const idle = maps.idleOnly[id];
    const also = maps.alsoUsed[id];
    const open = maps.unplaced?.[id];
    const split = maps.outsideReach?.[id];
    const tm = maps.globalContextTeamManaged?.[id];
    // the summary and a comma, and each map entry ("id":value and a comma)
    const cost = jsonBytes(f) + 1 + entry(id, idle) + entry(id, also) + entry(id, open) + entry(id, split) + entry(id, tm);
    if (page.length > 0 && size + cost > budget) break;
    size += cost;
    page.push(f);
    if (idle !== undefined) idleSchemeUse[id] = idle;
    if (also !== undefined) usedToo[id] = also;
    if (open !== undefined) unplaced[id] = open;
    if (split !== undefined) outsideReach[id] = split;
    if (tm !== undefined) teamManaged[id] = tm;
  }
  return {
    asOf,
    fields: page,
    idleSchemeUse,
    unseenSchemeUseOfUsedFields: usedToo,
    unplacedAvailability: unplaced,
    outsideSchemeReach: outsideReach,
    globalContextTeamManaged: teamManaged,
    total,
    ...(i < total ? { nextOffset: i } : {}),
  };
}

/** The fields.list answer from `offset`, as the resolver and the fixture transport send it (pageFieldSummaries). */
export function fieldsListAnswerOf(snapshot: Snapshot, offset: number, budget: number = FIELDS_LIST_ANSWER_BUDGET): AnswerOf<'fields.list'> {
  const list = pageFieldSummaries(snapshot);
  return fieldsListPage(snapshot.asOf, list.fields, { ...idleSchemeUseMaps(snapshot), unplaced: list.unplaced, outsideReach: list.outsideReach, globalContextTeamManaged: list.globalContextTeamManaged }, offset, budget);
}

// ---------- the field.impact answer, kept under Forge's invoke answer limit ----------

/**
 * Forge refuses a front-end invoke answer over 5 MB (developer.atlassian.com/platform/forge/limits-invocation). The
 * field.impact answer is kept under this many bytes of JSON, which leaves room for the bridge's own wrapping.
 */
export const IMPACT_ANSWER_BUDGET = 4_500_000;

/** An ImpactItem as field.impact sends it: `projectKeysRef` names its project keys in the answer's projectKeyLists. */
export type WireImpactItem = ImpactItem & { projectKeysRef?: number };

/** What field.impact left out of a report too large to send: the rows, by effect. The totals and headline still count them. */
export interface ImpactAnswerTrim {
  leftOut: Record<Effect, number>;
  /** the budget the answer was cut to, in bytes of JSON */
  budget: number;
}

/**
 * The field.impact answer as the resolver sends it: an ImpactReport, plus (only for a report over the budget) the
 * project key lists its items share, and what was left out when that was not enough. unpackImpactReport turns it back
 * into a plain ImpactReport with `trimmed`.
 */
export type ImpactAnswer = Omit<ImpactReport, 'groups'> & {
  groups: (Omit<ImpactGroup, 'items'> & { items: WireImpactItem[] })[];
  projectKeyLists?: string[][];
  trimmed?: ImpactAnswerTrim;
};

/** An ImpactReport as the page uses it: `trimmed` says which rows field.impact left out to stay under Forge's limit. */
export type UnpackedImpactReport = ImpactReport & { trimmed?: ImpactAnswerTrim };

/** Bytes of a string once UTF-8 encoded (JSON.stringify escapes a lone surrogate, so a pair is the only 4-byte case). */
export function utf8Length(s: string): number {
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < s.length) {
      n += 4;
      i += 1;
    } else n += 3;
  }
  return n;
}

const jsonBytes = (v: unknown): number => utf8Length(JSON.stringify(v));

/** A project key list is shared (sent once in projectKeyLists) only when its JSON is longer than this. */
const SHARED_LIST_MIN_CHARS = 40;

/** The order rows are left out in when a report is still too large: the least serious first. */
const LEAVE_OUT_ORDER: readonly Effect[] = ['NONE', 'COSMETIC', 'MAY_CHANGE', 'BREAKS'];

/**
 * The field.impact answer for a report, at most `budget` bytes of JSON. A report within the budget is sent as it is.
 * A larger one first sends each project key list longer than SHARED_LIST_MIN_CHARS once, in projectKeyLists, with
 * each item naming its list by index: a filter or rule with no project clause on a field every project has lists every project, and on a
 * site with many projects that list, repeated per row, is most of the answer. If that is still too large, rows are left
 * out, least serious first (Unaffected, then Cosmetic, May change, Breaks; never the issues row), from the end of the
 * report, and `trimmed` counts them; totals and headline keep counting every row.
 */
export function packImpactReport(report: ImpactReport, budget: number = IMPACT_ANSWER_BUDGET): ImpactAnswer {
  if (jsonBytes(report) <= budget) return report;
  const lists: string[][] = [];
  const listIndex = new Map<string, number>();
  const groups = report.groups.map((g) => ({
    ...g,
    items: g.items.map((it): WireImpactItem => {
      const key = JSON.stringify(it.projectKeys);
      // a short list costs no more inline than its reference
      if (key.length <= SHARED_LIST_MIN_CHARS) return it;
      let ref = listIndex.get(key);
      if (ref === undefined) {
        ref = lists.length;
        lists.push(it.projectKeys);
        listIndex.set(key, ref);
      }
      return { ...it, projectKeys: [], projectKeysRef: ref };
    }),
  }));
  const packed: ImpactAnswer = { ...report, groups, projectKeyLists: lists };
  let size = jsonBytes(packed);
  if (size <= budget) return packed;
  // still too large: leave rows out, least serious first, from the end of the report
  const leftOut: Record<Effect, number> = { BREAKS: 0, MAY_CHANGE: 0, COSMETIC: 0, NONE: 0 };
  const dropped = groups.map(() => new Set<number>());
  // the `trimmed` record itself, at its largest
  size += jsonBytes({ trimmed: { leftOut: { BREAKS: 1e9, MAY_CHANGE: 1e9, COSMETIC: 1e9, NONE: 1e9 }, budget } });
  for (const effect of LEAVE_OUT_ORDER) {
    for (let gi = groups.length - 1; gi >= 0 && size > budget; gi--) {
      const items = (groups[gi] as (typeof groups)[number]).items;
      for (let ii = items.length - 1; ii >= 0 && size > budget; ii--) {
        const it = items[ii] as WireImpactItem;
        if (it.effect !== effect || it.objectKind === 'issues') continue;
        (dropped[gi] as Set<number>).add(ii);
        leftOut[effect] += 1;
        size -= jsonBytes(it) + 1;
      }
    }
    if (size <= budget) break;
  }
  return {
    ...packed,
    groups: groups.map((g, gi) => ({ ...g, items: g.items.filter((_, ii) => !(dropped[gi] as Set<number>).has(ii)) })),
    trimmed: { leftOut, budget },
  };
}

/** The field.impact answer back as a plain ImpactReport (each item with its own project keys), with `trimmed` when rows were left out. */
export function unpackImpactReport(answer: ImpactAnswer): UnpackedImpactReport {
  const { projectKeyLists, groups, ...rest } = answer;
  const lists = Array.isArray(projectKeyLists) ? projectKeyLists : [];
  return {
    ...rest,
    groups: groups.map((g) => ({
      ...g,
      items: g.items.map((it): ImpactItem => {
        const { projectKeysRef, ...item } = it;
        if (typeof projectKeysRef !== 'number') return item;
        return { ...item, projectKeys: [...(lists[projectKeysRef] ?? [])] };
      }),
    })),
  };
}
