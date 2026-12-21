// The one seam between the crawl and Jira. In Forge it is api.asApp().requestJira; in tests it is a fake.
// Paths are site-relative (`/rest/api/3/...`) and already URL-encoded by the caller.

export interface JiraResponse {
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
}

export interface JiraInit {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
}

export type JiraFetch = (path: string, init?: JiraInit) => Promise<JiraResponse>;

export class JiraHttpError extends Error {
  constructor(
    readonly status: number,
    readonly path: string,
    readonly bodyText: string,
  ) {
    super(`Jira answered ${status} for ${path}`);
    this.name = 'JiraHttpError';
  }
}

// ---------- Jira's long waits: the hourly app quota ----------

/**
 * How Jira's REST rate limiting names its hourly app quota in the RateLimit-Reason header of a 429
 * (jira-quota-global-based, jira-quota-tenant-based; developer.atlassian.com/cloud/jira/platform/rate-limiting). Once
 * the quota is spent, Jira refuses the app's calls until the next full UTC hour, so a retry in a moment cannot help.
 */
export const JIRA_QUOTA_REASON_PREFIX = 'jira-quota';

/** A 429 whose Retry-After asks for more seconds than this is a long wait, not one a retry in a moment gets past. */
export const LONG_RETRY_AFTER_S = 60;

/** A long wait Jira asked for: until when, and whether it is the hourly app quota. */
export interface JiraLongWait {
  until: Date;
  quota: boolean;
  /**
   * Which hourly pool is spent (jiraQuotaPoolOf): 'global' (the one pool every installation of the app shares) or
   * 'tenant' (this site's own pool). Set on the wait of a JiraLongWaitError when the answer says; jiraLongWaitOf leaves
   * it out.
   */
  pool?: 'global' | 'tenant';
}

/**
 * The long wait a Jira answer asks for, or null: null for anything but a 429, and for a 429 that is neither the hourly
 * app quota (RateLimit-Reason starting with JIRA_QUOTA_REASON_PREFIX) nor a Retry-After over LONG_RETRY_AFTER_S (a burst
 * limit, which a retry in a moment gets past). `until` is now plus Retry-After, rounded up to the minute; a quota 429
 * without a usable Retry-After waits until the next full UTC hour, when Jira resets the quota.
 */
export function jiraLongWaitOf(res: Pick<JiraResponse, 'status' | 'headers'>, now: Date): JiraLongWait | null {
  if (res.status !== 429) return null;
  const reason = (res.headers.get('ratelimit-reason') ?? '').trim().toLowerCase();
  const quota = reason.startsWith(JIRA_QUOTA_REASON_PREFIX);
  const raw = (res.headers.get('retry-after') ?? '').trim();
  const seconds = /^\d+$/.test(raw) ? Number(raw) : NaN;
  const hasSeconds = Number.isSafeInteger(seconds) && seconds > 0;
  if (!quota && !(hasSeconds && seconds > LONG_RETRY_AFTER_S)) return null;
  const MINUTE = 60_000;
  const HOUR = 60 * MINUTE;
  const until = hasSeconds ? Math.ceil((now.getTime() + seconds * 1000) / MINUTE) * MINUTE : Math.floor(now.getTime() / HOUR) * HOUR + HOUR;
  return { until: new Date(until), quota };
}

/**
 * The hourly pool a quota 429 names in RateLimit-Reason: 'global' (jira-quota-global-based, shared by every
 * installation of the app), 'tenant' (jira-quota-tenant-based), or null when it names neither.
 */
export function jiraQuotaPoolOf(res: Pick<JiraResponse, 'headers'>): 'global' | 'tenant' | null {
  const reason = (res.headers.get('ratelimit-reason') ?? '').trim().toLowerCase();
  if (reason.startsWith(`${JIRA_QUOTA_REASON_PREFIX}-global`)) return 'global';
  if (reason.startsWith(`${JIRA_QUOTA_REASON_PREFIX}-tenant`)) return 'tenant';
  return null;
}

/** A long wait's time in words: HH:MM UTC (with the date when it is not today's, in UTC). */
export function longWaitTime(wait: JiraLongWait, now: Date): string {
  const iso = wait.until.toISOString();
  const hm = `${iso.slice(11, 16)} UTC`;
  return iso.slice(0, 10) === now.toISOString().slice(0, 10) ? hm : `${hm} on ${iso.slice(0, 10)}`;
}

/** What a long wait is, in words: the hourly app quota, or a wait Jira asked for. */
export function longWaitCause(wait: JiraLongWait): string {
  return wait.quota ? 'Jira’s hourly limit on this app’s calls is used up' : 'Jira asked the app to wait before calling again';
}

/**
 * A 429 with a long wait (jiraLongWaitOf), thrown at once with no retry: every call until `wait.until` gets the same
 * answer. A JiraHttpError with status 429, so a caller that names the statuses it takes as a miss or a skip never takes
 * it; a caller that takes any JiraHttpError must let this one through. `at` is when Jira answered.
 */
export class JiraLongWaitError extends JiraHttpError {
  readonly wait: JiraLongWait;
  readonly at: Date;
  constructor(path: string, bodyText: string, wait: JiraLongWait, at: Date) {
    super(429, path, bodyText);
    this.name = 'JiraLongWaitError';
    this.wait = wait;
    this.at = at;
    this.message = `${longWaitCause(wait)}: Jira answered 429 for ${path} and asks for no call before ${longWaitTime(wait, at)}`;
  }
}

export interface CallCounter {
  calls: number;
  /**
   * The points these calls cost from Jira's hourly app quota, as far as the app can tell (callPoints): counted only
   * when the counter has this field.
   */
  points?: number;
}

/**
 * Reads whose objects Jira counts as identity or permission objects, 2 points each (callPoints): users, groups, roles and
 * permissions. The crawl makes one such read, GET /rest/api/3/mypermissions (request types); the others are listed so a
 * read added later is counted the same way.
 */
const TWO_POINT_OBJECT_PATH = /^\/rest\/api\/[23]\/(?:mypermissions|permissions|permissionscheme|user|users|group|groups|groupuserpicker|role|project\/[^/?]+\/role)(?:[/?]|$)/;

/**
 * The points one read costs from Jira's hourly app quota, estimated from its answer. Jira's rule
 * (developer.atlassian.com/cloud/jira/platform/rate-limiting/, read 22 Dec 2026): each request costs 1 point, and a
 * read 1 more per object it returns (2 for users, groups, roles and permissions). The objects are counted as the
 * records of the answer: the elements of a top-level array, or of its `values` or `issues` list; the entries of a
 * `permissions` map of a permission read (GET /mypermissions); any other body counts as one object, and an empty one as none. With `path`, a
 * read of users, groups, roles or permissions (TWO_POINT_OBJECT_PATH) counts 2 per object; without it every object counts 1.
 */
export function callPoints(body: unknown, path?: string): number {
  const per = path !== undefined && TWO_POINT_OBJECT_PATH.test(path) ? 2 : 1;
  if (body === null || body === undefined) return 1;
  if (Array.isArray(body)) return 1 + per * body.length;
  if (typeof body === 'object') {
    const o = body as Record<string, unknown>;
    const perms = o['permissions'];
    const list = Array.isArray(o['values'])
      ? o['values']
      : Array.isArray(o['issues'])
        ? o['issues']
        : per === 2 && perms !== null && typeof perms === 'object' && !Array.isArray(perms)
          ? Object.keys(perms)
          : null;
    return 1 + per * (list === null ? 1 : list.length);
  }
  return 1 + per;
}

export interface JiraClientOptions {
  counter?: CallCounter;
  /** sleeps for ms; replaced in tests */
  sleep?: (ms: number) => Promise<void>;
  /** how many times a 429 or 5xx is retried (with Retry-After or backoff) */
  retries?: number;
  log?: (line: string) => void;
  /** the clock (ms) used to time each attempt; Date.now when absent */
  now?: () => number;
  /**
   * The ms left before the platform stops the invocation (Forge: 900 s from its start). A retry (of a call that got no
   * answer, or of a 429 or 5xx) is not made when its wait would leave less than RETRY_RESERVE_MS. Absent: no limit.
   */
  msLeft?: () => number;
}

/**
 * A call that got no answer after this long is not sent again: it ran into a request timeout (Forge's is 180 s for an
 * async event), not a dropped connection, and sending it again would most likely spend that time again.
 */
export const SLOW_REJECTION_MS = 30_000;

/**
 * The time a retried call must still have after its wait before the invocation is stopped: one whole request timeout
 * (Forge's is 180 s for an async event). A retry with less left could be cut off by the platform mid-call, which ends
 * every stage not yet done; not retrying fails only the stage that made the call.
 */
export const RETRY_RESERVE_MS = 180_000;

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * The only POSTs that only read, so a call that never got an answer may be sent again: the two searches, and the JQL
 * parse (OpenAPI "Parse JQL query", scope read:jira-work; it changes nothing). node-fetch.ts's read-only guard lets
 * exactly these through.
 */
export const READ_ONLY_POST_PATHS: readonly string[] = ['/rest/api/3/search/jql', '/rest/api/3/search/approximate-count', '/rest/api/3/jql/parse'];

/** True when sending the call twice cannot change anything: a GET, or a POST to READ_ONLY_POST_PATHS. */
export function isRepeatableCall(path: string, init: JiraInit = {}): boolean {
  const method = init.method ?? 'GET';
  if (method === 'GET') return true;
  return method === 'POST' && READ_ONLY_POST_PATHS.includes(path.split('?')[0] ?? path);
}

/** The backoff before retry n+1 when Jira sent no Retry-After: 1, 2, 4, 8 s, ... capped at 30 s. */
const backoffMs = (attempt: number) => Math.min(2 ** attempt * 1000, 30_000);

/**
 * GET (or POST) a JSON body. A 429 with a long wait (Jira's hourly app quota, or a Retry-After over LONG_RETRY_AFTER_S)
 * throws JiraLongWaitError at once. Retries any other 429 and 5xx with Retry-After (capped at 60 s) or exponential backoff. A call that
 * got no whole answer (the seam rejected, or the body read of a 2xx rejected after the headers came: a reset connection,
 * a socket hang up, a timeout) is retried the same way when sending it again cannot change anything (isRepeatableCall),
 * and the last rejection is rethrown. Such a call is not sent again when it got no answer for SLOW_REJECTION_MS or more
 * (a timeout). No retry of either kind is made when its wait would leave less than RETRY_RESERVE_MS before the
 * invocation is stopped (msLeft); then the rejection, or a JiraHttpError with the 429 or 5xx, is thrown. Throws
 * JiraHttpError for any other non-2xx, with its status even when its body cannot be read; callers decide whether that
 * ends the stage or is a warning.
 */
export async function jiraJson<T>(fetch: JiraFetch, path: string, init: JiraInit = {}, o: JiraClientOptions = {}): Promise<T> {
  const retries = o.retries ?? 4;
  const sleep = o.sleep ?? defaultSleep;
  const clock = o.now ?? Date.now;
  let attempt = 0;
  for (;;) {
    if (o.counter) o.counter.calls += 1;
    const headers = { Accept: 'application/json', ...(init.body ? { 'Content-Type': 'application/json' } : {}), ...(init.headers ?? {}) };
    let res: JiraResponse;
    // the body of a 2xx, read inside the retried section: undici and @forge/api read the body after the headers, so a
    // connection that drops mid-body rejects here, not in the call
    let okText: string | null = null;
    const attemptStart = clock();
    try {
      res = await fetch(path, { ...init, headers });
      if (res.status >= 200 && res.status < 300) okText = await res.text();
    } catch (e) {
      if (!isRepeatableCall(path, init) || attempt >= retries) throw e;
      if (clock() - attemptStart >= SLOW_REJECTION_MS) {
        o.log?.(`no retry on ${path}: it got no answer after ${Math.round((clock() - attemptStart) / 1000)} s (a timeout)`);
        throw e;
      }
      const waitMs = backoffMs(attempt);
      if (!roomToRetry(o, waitMs)) {
        o.log?.(`no retry on ${path} after a network error: too little time left before the invocation is stopped`);
        throw e;
      }
      o.log?.(`retry ${attempt + 1}/${retries} after a network error on ${path}: waiting ${waitMs} ms`);
      await sleep(waitMs);
      attempt += 1;
      continue;
    }
    if (okText !== null) {
      const body = (okText.length === 0 ? null : JSON.parse(okText)) as T;
      if (o.counter?.points !== undefined) o.counter.points += callPoints(body, path);
      return body;
    }
    // a refused call still costs its base point
    if (o.counter?.points !== undefined) o.counter.points += 1;
    // the hourly app quota (or a long Retry-After): every call until then gets the same answer, so none is retried
    const at = new Date(clock());
    const judged = jiraLongWaitOf(res, at);
    if (judged !== null) {
      const pool = jiraQuotaPoolOf(res);
      const longWait: JiraLongWait = pool === null ? judged : { ...judged, pool };
      o.log?.(`no retry on ${path} after 429: ${longWaitCause(longWait)}, no call before ${longWaitTime(longWait, at)}`);
      throw new JiraLongWaitError(path, await res.text().catch(() => ''), longWait, at);
    }
    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt < retries) {
      const ra = Number(res.headers.get('retry-after'));
      const waitMs = Number.isFinite(ra) && ra > 0 ? Math.min(ra, 60) * 1000 : backoffMs(attempt);
      if (roomToRetry(o, waitMs)) {
        o.log?.(`retry ${attempt + 1}/${retries} after ${res.status} on ${path}: waiting ${waitMs} ms`);
        await sleep(waitMs);
        attempt += 1;
        continue;
      }
      o.log?.(`no retry on ${path} after ${res.status}: too little time left before the invocation is stopped`);
    }
    // a body that cannot be read still leaves a JiraHttpError with its status, so a 4xx stays a warning or a skip
    throw new JiraHttpError(res.status, path, await res.text().catch(() => ''));
  }
}

/** True when a retry after waiting waitMs still leaves RETRY_RESERVE_MS before the invocation is stopped. */
function roomToRetry(o: JiraClientOptions, waitMs: number): boolean {
  return o.msLeft === undefined || o.msLeft() - waitMs >= RETRY_RESERVE_MS;
}

/** Builds a query string from defined values only; values are encoded, repeated keys allowed via arrays. */
export function query(params: Record<string, string | number | boolean | readonly string[] | undefined | null>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === null) continue;
    const vs = Array.isArray(v) ? v : [v];
    for (const one of vs) parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(one))}`);
  }
  return parts.length ? `?${parts.join('&')}` : '';
}

/** Offset paging as Jira platform REST does it: startAt/maxResults with `values` and `isLast` or `total`. */
export interface OffsetPage<T> {
  values?: T[];
  startAt?: number;
  maxResults?: number;
  total?: number;
  isLast?: boolean;
}

/**
 * One page of an offset-paged listing, and where the next page starts (null when this was the last page: Jira said
 * isLast, the total is reached, or, with neither, the page was short), and the total Jira reported (null when it sent
 * none). Stages that checkpoint mid-listing use this.
 */
export async function fetchOffsetPage<T>(
  fetch: JiraFetch,
  pathWithoutPaging: string,
  startAt: number,
  pageSize: number,
  o: JiraClientOptions = {},
  /** passed to every call, e.g. headers such as X-ExperimentalApi */
  init: JiraInit = {},
): Promise<{ values: T[]; next: number | null; total: number | null }> {
  const sep = pathWithoutPaging.includes('?') ? '&' : '?';
  const page = await jiraJson<OffsetPage<T> & Record<string, unknown>>(fetch, `${pathWithoutPaging}${sep}startAt=${startAt}&maxResults=${pageSize}`, init, o);
  const values = page.values ?? [];
  const got = values.length;
  const total = typeof page.total === 'number' ? page.total : null;
  if (got === 0 || page.isLast === true) return { values, next: null, total };
  const next = startAt + got;
  if (total !== null && next >= total) return { values, next: null, total };
  if (page.isLast === undefined && total === null && got < pageSize) return { values, next: null, total };
  return { values, next, total };
}

export async function* pageOffset<T>(fetch: JiraFetch, pathWithoutPaging: string, pageSize: number, o: JiraClientOptions = {}, init: JiraInit = {}): AsyncGenerator<T[], void, void> {
  let startAt = 0;
  for (;;) {
    const page = await fetchOffsetPage<T>(fetch, pathWithoutPaging, startAt, pageSize, o, init);
    yield page.values;
    if (page.next === null) return;
    startAt = page.next;
  }
}

/** Service desk paging: start/limit with `values` and `isLastPage`. */
export async function* pageServiceDesk<T>(fetch: JiraFetch, pathWithoutPaging: string, limit: number, o: JiraClientOptions = {}): AsyncGenerator<T[], void, void> {
  let start = 0;
  for (;;) {
    const sep = pathWithoutPaging.includes('?') ? '&' : '?';
    const page = await jiraJson<{ values?: T[]; isLastPage?: boolean; size?: number }>(fetch, `${pathWithoutPaging}${sep}start=${start}&limit=${limit}`, {}, o);
    const values = page.values ?? [];
    yield values;
    if (values.length === 0 || page.isLastPage === true) return;
    start += values.length;
  }
}

/** Collects every page into one array. */
export async function collect<T>(pages: AsyncGenerator<T[], void, void>): Promise<T[]> {
  const out: T[] = [];
  for await (const p of pages) out.push(...p);
  return out;
}
