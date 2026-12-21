// A JiraFetch for plain Node (the local crawl runner, scripts/crawl-local.ts): the same seam the Forge adapter fills with
// api.asApp().requestJira, filled here with the global fetch and Basic auth (an Atlassian account's email and API token).
// Nothing here logs: the Authorization header and the token never leave this closure.
// Erasable TypeScript only (no parameter properties, enums or namespaces): Node runs this file with type stripping.
import type { JiraFetch, JiraInit, JiraResponse } from './fetch';
import { READ_ONLY_POST_PATHS } from './fetch';

export interface NodeJiraFetchOptions {
  /** aborts one call after this many ms (default 60 000); the abort surfaces as a thrown error, as a Forge timeout does */
  timeoutMs?: number;
  /** the fetch to call; defaults to the global fetch at call time (tests stub it) */
  fetchImpl?: typeof fetch;
}

/** `Basic base64(email:token)`. */
export function basicAuthHeader(email: string, token: string): string {
  return `Basic ${Buffer.from(`${email}:${token}`, 'utf8').toString('base64')}`;
}

/**
 * Calls `${baseUrl}${path}` with Basic auth and `Accept: application/json`, passing init's method, body and headers
 * (init's headers win over the default Accept; Authorization is always this closure's own). The path must be
 * site-relative (one leading `/`), so a path can never send the credentials to another host.
 */
export function nodeJiraFetch(baseUrl: string, email: string, token: string, opts: NodeJiraFetchOptions = {}): JiraFetch {
  const base = baseUrl.replace(/\/+$/, '');
  if (!/^https?:\/\/[^/]+$/.test(base)) throw new Error('nodeJiraFetch: baseUrl must be an origin such as https://<site>.atlassian.net');
  if (email.length === 0 || token.length === 0) throw new Error('nodeJiraFetch: email and token must be non-empty');
  const authorization = basicAuthHeader(email, token);
  const timeoutMs = opts.timeoutMs ?? 60_000;
  return async (path: string, init?: JiraInit): Promise<JiraResponse> => {
    if (!path.startsWith('/') || path.startsWith('//')) throw new Error(`nodeJiraFetch: refusing a path that is not site-relative: ${path.slice(0, 80)}`);
    const doFetch = opts.fetchImpl ?? globalThis.fetch;
    const headers: Record<string, string> = { Accept: 'application/json', ...(init?.headers ?? {}), Authorization: authorization };
    const res = await doFetch(`${base}${path}`, {
      method: init?.method ?? 'GET',
      headers,
      ...(init?.body !== undefined ? { body: init.body } : {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    return { status: res.status, headers: { get: (n: string) => res.headers.get(n) }, text: () => res.text() };
  };
}

/**
 * The only POSTs the read-only guard lets through, all reads as the crawl and the resolver use them: the two searches,
 * and the JQL parse field.valueCount runs first. Declared in fetch.ts, where jiraJson also uses it to decide which
 * POSTs may be sent again after a network error.
 */
export { READ_ONLY_POST_PATHS };

export class ReadOnlyViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReadOnlyViolation';
  }
}

/**
 * Wraps a JiraFetch so it can only read: GET anything, POST only to READ_ONLY_POST_PATHS (matched on the path without
 * its query string, exactly). Anything else throws ReadOnlyViolation before the inner fetch is called.
 */
export function readOnlyGuard(inner: JiraFetch): JiraFetch {
  return async (path: string, init?: JiraInit): Promise<JiraResponse> => {
    const method = String(init?.method ?? 'GET').toUpperCase();
    const pathOnly = path.split('?')[0] ?? path;
    if (method === 'GET') {
      if (init?.body !== undefined) throw new ReadOnlyViolation(`read-only guard: refusing a GET with a body to ${pathOnly}`);
      return inner(path, init);
    }
    if (method === 'POST' && READ_ONLY_POST_PATHS.includes(pathOnly)) return inner(path, init);
    throw new ReadOnlyViolation(`read-only guard: refusing ${method} ${pathOnly}`);
  };
}
