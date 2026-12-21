// The Forge adapter for the Jira seam: app-level calls through @forge/api. Nothing else in src/ imports @forge/api.
import api, { assumeTrustedRoute, getAppContext } from '@forge/api';
import type { JiraFetch } from '../jira/fetch';

export function forgeJiraFetch(): JiraFetch {
  return async (path, init) => {
    const res = await api.asApp().requestJira(assumeTrustedRoute(path), {
      method: init?.method ?? 'GET',
      headers: init?.headers,
      body: init?.body,
    });
    return { status: res.status, headers: { get: (n) => res.headers.get(n) }, text: () => res.text() };
  };
}

export function forgeAppInfo(): { appVersion: string | null; environment: string | null } {
  try {
    const c = getAppContext();
    return { appVersion: c.appVersion ?? null, environment: c.environmentType ?? null };
  } catch {
    return { appVersion: null, environment: null };
  }
}
