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

export interface CallCounter {
  calls: number;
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
 * GET (or POST) a JSON body. Retries 429 and 5xx with Retry-After (capped at 60 s) or exponential backoff. A call that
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
    if (okText !== null) return (okText.length === 0 ? null : JSON.parse(okText)) as T;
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
