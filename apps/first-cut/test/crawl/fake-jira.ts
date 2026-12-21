// A fake JiraFetch driven by a route table. Paged routes serve their items in pages no larger than `pageSize`, the
// way Jira caps maxResults on the server, so a stage's paging loop is really exercised with small fixtures.
// Every call's URL (as the stage built it) is recorded in `calls`, and its request headers at the same index in `headers`.
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';

export type PagingStyle = 'offset' | 'offsetNoTotal' | 'servicedesk';

export interface Route {
  /** path with query (paging params left out) matched after decoding, or a RegExp tested on the raw URL */
  path: string | RegExp;
  status?: number;
  body?: unknown;
  paged?: {
    items: readonly unknown[];
    style: PagingStyle;
    pageSize: number;
    /** extra top-level members of each page body, computed from the page's values (e.g. workflows/search `statuses`) */
    extra?: (values: readonly unknown[]) => Record<string, unknown>;
  };
}

const PAGING_KEYS = new Set(['startAt', 'maxResults', 'start', 'limit']);

/** Pathname plus the non-paging query parameters, decoded and in their original order. */
export function normaliseUrl(url: string): string {
  const u = new URL(url, 'https://fake.invalid');
  const kept: string[] = [];
  for (const [k, v] of u.searchParams) if (!PAGING_KEYS.has(k)) kept.push(`${k}=${v}`);
  return kept.length ? `${u.pathname}?${kept.join('&')}` : u.pathname;
}

function paging(url: string): { start: number; size: number } {
  const u = new URL(url, 'https://fake.invalid');
  const start = Number(u.searchParams.get('startAt') ?? u.searchParams.get('start') ?? 0);
  const size = Number(u.searchParams.get('maxResults') ?? u.searchParams.get('limit') ?? 50);
  return { start, size };
}

function response(status: number, body: unknown): JiraResponse {
  const text = body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body);
  return { status, headers: { get: () => null }, text: async () => text };
}

export function fakeJira(routes: readonly Route[]): { fetch: JiraFetch; calls: string[]; headers: Record<string, string>[] } {
  const calls: string[] = [];
  const headers: Record<string, string>[] = [];
  const fetch: JiraFetch = async (path, init) => {
    calls.push(path);
    headers.push({ ...(init?.headers ?? {}) });
    const norm = normaliseUrl(path);
    const route = routes.find((r) => (typeof r.path === 'string' ? normaliseUrl(r.path) === norm : r.path.test(path)));
    if (!route) return response(404, { errorMessages: [`no fixture for ${path}`] });
    if (route.status !== undefined && (route.status < 200 || route.status >= 300)) return response(route.status, route.body ?? { errorMessages: [`fixture answers ${route.status}`] });
    if (!route.paged) return response(route.status ?? 200, route.body);
    const { items, style, pageSize, extra } = route.paged;
    const { start, size } = paging(path);
    const take = Math.min(size, pageSize);
    const values = items.slice(start, start + take);
    const isLast = start + values.length >= items.length;
    const more = extra ? extra(values) : {};
    if (style === 'servicedesk') return response(200, { start, limit: take, size: values.length, isLastPage: isLast, values, ...more });
    if (style === 'offsetNoTotal') return response(200, { startAt: start, maxResults: take, isLast, values, ...more });
    return response(200, { startAt: start, maxResults: take, total: items.length, isLast, values, ...more });
  };
  return { fetch, calls, headers };
}
