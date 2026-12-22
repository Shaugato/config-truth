// The local live crawl runner (scripts/crawl-local.ts) and its Node fetch (src/jira/node-fetch.ts), with no network:
// the global fetch is stubbed with test/crawl/fake-jira.ts routes over the shared fixtures.
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { forgeLimitedKvs, main, parseArgs, plannedChanges, runLocalCrawl, wholeFieldList, LOCAL_BUDGET_MS } from '../scripts/crawl-local';
import type { FieldOptions, FieldSummary } from '../src/api';
import type { ResolverMethods } from '../src/resolver';
import { fieldsListPage } from '../src/resolver-deps';
import type { FieldRec } from '../src/model/types';
import type { JiraFetch, JiraInit } from '../src/jira/fetch';
import { basicAuthHeader, nodeJiraFetch, readOnlyGuard } from '../src/jira/node-fetch';
import { memoryKvs } from '../src/store/kvs';
import { fakeJira } from './crawl/fake-jira';
import type { Route } from './crawl/fake-jira';
import { SEVERITY_CONTEXTS_RAW, STORY_POINTS_CONTEXTS_RAW, STORY_POINTS_ISSUE_TYPE_MAPPING_RAW, STORY_POINTS_PROJECT_MAPPING_RAW } from './fixtures/jira/contexts-screens';
import { FIELD_LIST_RAW, FIELD_SEARCH_RAW, PROJECTS_RAW } from './fixtures/jira/site';

const ok = (status = 200) => ({ status, headers: { get: () => null }, text: async () => '{}' });

describe('readOnlyGuard', () => {
  function guarded() {
    const inner = vi.fn<JiraFetch>(async () => ok());
    return { inner, fetch: readOnlyGuard(inner) };
  }
  const as = (method: string, extra: Partial<JiraInit> = {}) => ({ method, ...extra }) as unknown as JiraInit;

  it('lets GET through, with and without an explicit method', async () => {
    const g = guarded();
    await g.fetch('/rest/api/3/project/search?startAt=0');
    await g.fetch('/rest/api/3/field', { method: 'GET' });
    expect(g.inner).toHaveBeenCalledTimes(2);
  });

  it('lets POST through only to search/jql, search/approximate-count and jql/parse', async () => {
    const g = guarded();
    await g.fetch('/rest/api/3/search/jql', { method: 'POST', body: '{}' });
    await g.fetch('/rest/api/3/search/approximate-count', { method: 'POST', body: '{}' });
    await g.fetch('/rest/api/3/search/jql?fields=summary', { method: 'POST', body: '{}' });
    // Field.valueCount runs the strict JQL check first (a read, scope read:jira-work)
    await g.fetch('/rest/api/3/jql/parse?validation=strict', { method: 'POST', body: '{"queries":["a"]}' });
    expect(g.inner).toHaveBeenCalledTimes(4);
  });

  it.each([
    ['PUT', '/rest/api/3/field/customfield_10114'],
    ['DELETE', '/rest/api/3/field/customfield_10114'],
    ['PATCH', '/rest/api/3/field/customfield_10114'],
    ['POST', '/rest/api/3/field'],
    ['POST', '/rest/api/3/fieldconfiguration'],
    ['POST', '/rest/api/3/search/jql/../../issue'],
    ['POST', '/rest/api/3/search'],
    ['POST', '/rest/api/3/jql/parse/../../issue'],
    ['POST', '/rest/api/3/jql/match'],
    ['put', '/rest/api/3/screens/1'],
  ])('refuses %s %s without calling the inner fetch', async (method, path) => {
    const g = guarded();
    await expect(g.fetch(path, as(method, { body: '{}' }))).rejects.toThrow(/read-only guard/);
    expect(g.inner).not.toHaveBeenCalled();
  });

  it('refuses a GET that carries a body', async () => {
    const g = guarded();
    await expect(g.fetch('/rest/api/3/field', { method: 'GET', body: '{"x":1}' })).rejects.toThrow(/read-only guard/);
    expect(g.inner).not.toHaveBeenCalled();
  });
});

describe('nodeJiraFetch', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('calls base + path with Basic auth, Accept JSON and init method, body and headers', async () => {
    const spy = vi.fn(async (_url: string, _init: RequestInit) => new Response('{"count":4}', { status: 200, headers: { 'retry-after': '3' } }));
    vi.stubGlobal('fetch', spy);
    const f = nodeJiraFetch('https://example.atlassian.net/', 'admin@example.com', 'tok-123');
    const res = await f('/rest/api/3/search/approximate-count?x=1', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer nope' }, body: '{"jql":"a"}' });
    expect(spy).toHaveBeenCalledTimes(1);
    const [url, init] = spy.mock.calls[0]!;
    expect(url).toBe('https://example.atlassian.net/rest/api/3/search/approximate-count?x=1');
    expect(init.method).toBe('POST');
    expect(init.body).toBe('{"jql":"a"}');
    const headers = init.headers as Record<string, string>;
    expect(headers['Authorization']).toBe(`Basic ${Buffer.from('admin@example.com:tok-123').toString('base64')}`);
    expect(headers['Authorization']).toBe(basicAuthHeader('admin@example.com', 'tok-123'));
    expect(headers['Accept']).toBe('application/json');
    expect(headers['Content-Type']).toBe('application/json');
    expect(res.status).toBe(200);
    expect(res.headers.get('retry-after')).toBe('3');
    expect(await res.text()).toBe('{"count":4}');
  });

  it('defaults to GET without a body', async () => {
    const spy = vi.fn(async (_url: string, _init: RequestInit) => new Response('[]', { status: 200 }));
    vi.stubGlobal('fetch', spy);
    await nodeJiraFetch('https://example.atlassian.net', 'a@b.c', 't')('/rest/api/3/field');
    const init = spy.mock.calls[0]![1];
    expect(init.method).toBe('GET');
    expect('body' in init).toBe(false);
  });

  it('refuses a path that is not site-relative and a base that is not an origin', async () => {
    const spy = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', spy);
    const f = nodeJiraFetch('https://example.atlassian.net', 'a@b.c', 't');
    await expect(f('https://elsewhere.example/rest')).rejects.toThrow(/site-relative/);
    await expect(f('//elsewhere.example/rest')).rejects.toThrow(/site-relative/);
    expect(spy).not.toHaveBeenCalled();
    expect(() => nodeJiraFetch('https://example.atlassian.net/jira', 'a@b.c', 't')).toThrow(/origin/);
    expect(() => nodeJiraFetch('https://example.atlassian.net', '', 't')).toThrow(/non-empty/);
  });
});

describe('forgeLimitedKvs', () => {
  it('refuses a value over 240 KiB and a key Forge would refuse', async () => {
    const kvs = forgeLimitedKvs(memoryKvs());
    await kvs.set('ct:ok', { a: 1 });
    expect(await kvs.get('ct:ok')).toEqual({ a: 1 });
    await expect(kvs.set('ct:big', 'x'.repeat(250 * 1024))).rejects.toThrow(/over 245760/);
    await expect(kvs.set('ct/bad?key', 1)).rejects.toThrow(/key refused/);
  });
});

describe('parseArgs', () => {
  it('defaults to the generous local budget and reads the options', () => {
    expect(parseArgs([])).toMatchObject({ all: false, budgetMs: LOCAL_BUDGET_MS, reserveMs: 0 });
    expect(parseArgs(['--all', '--budget-ms', '1500', '--reserve-ms', '10'])).toMatchObject({ all: true, budgetMs: 1500, reserveMs: 10 });
    expect(() => parseArgs(['--budget-ms', 'soon'])).toThrow(/whole number/);
    expect(() => parseArgs(['--apply'])).toThrow(/unknown option/);
  });

  it('reads --automation as an absolute path and refuses it without a file', () => {
    expect(parseArgs([]).automation).toBeNull();
    const a = parseArgs(['--automation', 'apps/first-cut/scripts/out/automation-rule.json']).automation;
    expect(a).toMatch(/automation-rule\.json$/);
    expect(a && /^(?:[A-Za-z]:)?[\\/]/.test(a)).toBe(true);
    expect(() => parseArgs(['--automation'])).toThrow(/needs an export file/);
  });
});

describe('plannedChanges', () => {
  const field = { id: 'customfield_10114', name: 'Severity' } as FieldRec;
  const base: FieldOptions = {
    projects: [{ id: '10036', key: 'APPS', name: 'Apps' }],
    screens: [{ id: '10062', name: 'Quillbrook incident screen' }],
    fieldConfigs: [{ id: '10000', name: 'Default Field Configuration', isDefault: true, isHidden: false, isRequired: false }],
    fieldModel: 'fieldConfigurations',
    fieldSchemes: [],
    workTypes: [],
  };
  const scheme = (id: string, holdsField: boolean, isRequired: boolean | null) => ({
    id, name: `Scheme ${id}`, isDefault: false, projectKeys: ['APPS'], holdsField, isRequired, workTypeIds: [], canRemove: true, canChangeRequired: true,
  });
  const files = (o: FieldOptions) => plannedChanges(field, o).map((c) => c.file);

  it('asks hide and narrowContext only on a field-configuration snapshot', () => {
    expect(files(base)).toEqual(['delete.json', 'rename.json', 'removeFromScreen-10062.json', 'hide-10000.json', 'narrowContext-keep-APPS.json', 'narrowContext-keep-none.json']);
  });

  it('asks, per field scheme holding the field, removal and the flip of its required setting', () => {
    const o: FieldOptions = { ...base, fieldModel: 'fieldSchemes', fieldConfigs: [], fieldSchemes: [scheme('36', true, true), scheme('35', true, false), scheme('1', false, null), scheme('40', true, null)] };
    expect(files(o)).toEqual([
      'delete.json', 'rename.json', 'removeFromScreen-10062.json',
      'removeFromFieldScheme-36.json', 'setRequired-36-false.json',
      'removeFromFieldScheme-35.json', 'setRequired-35-true.json',
      'removeFromFieldScheme-40.json', 'setRequired-40-true.json',
    ]);
    const changes = plannedChanges(field, o).map((c) => c.change);
    expect(changes[4]).toEqual({ kind: 'setRequiredInFieldScheme', schemeId: '36', required: false });
    expect(changes[3]).toEqual({ kind: 'removeFromFieldScheme', schemeId: '36' });
  });

  it('does not ask the changes the resolver refuses as changing nothing (the page does not offer them either)', () => {
    const hidden = { id: '10001', name: 'Hides it', isDefault: false, isHidden: true, isRequired: false };
    const two = [...base.projects, { id: '10039', key: 'ITS', name: 'IT Service Desk' }];
    // a configuration that already hides the field is not asked to hide it
    expect(files({ ...base, fieldConfigs: [...base.fieldConfigs, hidden] })).toContain('hide-10000.json');
    expect(files({ ...base, fieldConfigs: [...base.fieldConfigs, hidden] })).not.toContain('hide-10001.json');
    const local = (o: FieldOptions & { hasGlobalContext: boolean | null }) => plannedChanges(field, o).map((c) => c.file);
    // no global context and one project reached: keeping it changes nothing; keeping none is still a change
    expect(local({ ...base, hasGlobalContext: false })).toEqual(['delete.json', 'rename.json', 'removeFromScreen-10062.json', 'hide-10000.json', 'narrowContext-keep-none.json']);
    // no project reached: nothing to restrict
    expect(local({ ...base, projects: [], hasGlobalContext: false }).some((f) => f.startsWith('narrowContext'))).toBe(false);
    // two projects, or a global context, or not known: each keep is asked
    expect(local({ ...base, projects: two, hasGlobalContext: false }).filter((f) => f.startsWith('narrowContext'))).toEqual(['narrowContext-keep-APPS.json', 'narrowContext-keep-ITS.json', 'narrowContext-keep-none.json']);
    expect(local({ ...base, hasGlobalContext: true }).filter((f) => f.startsWith('narrowContext'))).toEqual(['narrowContext-keep-APPS.json', 'narrowContext-keep-none.json']);
    expect(local({ ...base, hasGlobalContext: null }).filter((f) => f.startsWith('narrowContext'))).toEqual(['narrowContext-keep-APPS.json', 'narrowContext-keep-none.json']);
  });

  it('asks only the model-independent changes when the model is unknown', () => {
    expect(files({ ...base, fieldModel: 'unknown', fieldSchemes: [scheme('36', true, true)] })).toEqual(['delete.json', 'rename.json', 'removeFromScreen-10062.json']);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// main end to end over a fake site

const BASE = 'https://example.atlassian.net';
const ENV = { SITE_BASE_URL: BASE, SITE_EMAIL: 'admin@example.com', SITE_API_TOKEN: 'tok-123' };
const FIELD_SEARCH = '/rest/api/3/field/search?type=custom&expand=searcherKey,screensCount,contextsCount,isLocked,lastUsed';
const CUSTOMER_CONTEXTS_RAW = [{ id: 10300, name: 'Default Configuration Scheme for Customer', isGlobalContext: true, isAnyIssueType: true }];

const ROUTES: Route[] = [
  { path: '/rest/api/3/project/search', paged: { items: PROJECTS_RAW, style: 'offset', pageSize: 2 } },
  { path: FIELD_SEARCH, paged: { items: FIELD_SEARCH_RAW, style: 'offset', pageSize: 2 } },
  { path: '/rest/api/3/field', body: FIELD_LIST_RAW },
  { path: '/rest/api/3/field/customfield_10001/context', paged: { items: SEVERITY_CONTEXTS_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/field/customfield_10002/context', paged: { items: STORY_POINTS_CONTEXTS_RAW, style: 'offset', pageSize: 1 } },
  { path: '/rest/api/3/field/customfield_10002/context/projectmapping?contextId=10201', paged: { items: STORY_POINTS_PROJECT_MAPPING_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/field/customfield_10002/context/issuetypemapping?contextId=10200&contextId=10201', paged: { items: STORY_POINTS_ISSUE_TYPE_MAPPING_RAW, style: 'offset', pageSize: 2 } },
  { path: '/rest/api/3/field/customfield_10003/context', paged: { items: CUSTOMER_CONTEXTS_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/search/approximate-count', body: { count: 7 } },
  { path: '/rest/api/3/jql/parse?validation=strict', body: { queries: [{ query: 'cf[10001] is not EMPTY' }] } },
  { path: '/rest/api/3/serverInfo', body: { baseUrl: BASE } },
];

interface SeenCall {
  url: string;
  method: string;
  authorization: string | undefined;
}

function stubSite(): SeenCall[] {
  const jira = fakeJira(ROUTES);
  const seen: SeenCall[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const headers = (init.headers ?? {}) as Record<string, string>;
    seen.push({ url, method: String(init.method), authorization: headers['Authorization'] });
    if (!url.startsWith(BASE)) throw new Error(`unexpected host ${url}`);
    const r = await jira.fetch(url.slice(BASE.length));
    const text = await r.text();
    return new Response(text.length > 0 ? text : null, { status: r.status });
  });
  return seen;
}

/** A clock that moves 1 s on every reading, so a small --budget-ms runs out inside stages. */
function steppingClock(): () => Date {
  let t = Date.parse('2026-12-20T00:00:00.000Z');
  return () => {
    t += 1000;
    return new Date(t);
  };
}

const readJson = (p: string): unknown => JSON.parse(readFileSync(p, 'utf8'));

describe('main', () => {
  let out: string;
  beforeEach(() => {
    out = mkdtempSync(join(tmpdir(), 'crawl-local-'));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    rmSync(out, { recursive: true, force: true });
  });

  it('runs a multi-event run to done through the in-process queue with checkpoints, and writes every output', async () => {
    const seen = stubSite();
    const lines: string[] = [];
    const code = await main(['--budget-ms', '1500', '--out', out], { env: ENV, now: steppingClock(), print: (l) => lines.push(l) });
    expect(code).toBe(0);

    // the queue loop: several events, at least one stage checkpoint (contexts walks fields one by one), then done
    expect(lines.some((l) => /checkpoint at \d+/.test(l))).toBe(true);
    expect(lines.some((l) => /^event \d+: resume contexts at cursor \d+/.test(l))).toBe(true);
    const doneLine = lines.find((l) => / done after \d+ events/.test(l));
    expect(doneLine).toBeDefined();
    expect(Number(/after (\d+) events/.exec(doneLine!)![1])).toBeGreaterThan(1);
    // one line per stage as it finishes, in stage order
    const stageLines = lines.filter((l) => l.startsWith('stage '));
    expect(stageLines.map((l) => l.split(/\s+/)[1])).toEqual(['projects', 'fields', 'contexts', 'screens', 'fieldSchemes', 'fieldConfigs', 'workflows', 'filters', 'boards', 'requestTypes']);
    expect(stageLines[0]).toMatch(/^stage projects\s+done\s+records\s+3\s+calls\s+2\s/);

    // read-only and authenticated: GETs plus the approximate-count and strict JQL check POSTs, every one with the Basic header
    expect(seen.every((c) => c.authorization === basicAuthHeader(ENV.SITE_EMAIL, ENV.SITE_API_TOKEN))).toBe(true);
    const readPosts = [`${BASE}/rest/api/3/search/approximate-count`, `${BASE}/rest/api/3/jql/parse?validation=strict`];
    expect(seen.filter((c) => c.method !== 'GET').every((c) => c.method === 'POST' && readPosts.includes(c.url))).toBe(true);

    // outputs
    const coverage = readJson(join(out, 'coverage.json')) as { state: string; events: number; checkpoints: number; stages: { stage: string; status: string }[] };
    expect(coverage.state).toBe('done');
    expect(coverage.events).toBeGreaterThan(1);
    expect(coverage.checkpoints).toBeGreaterThanOrEqual(1);
    expect(coverage.stages.map((s) => s.stage)).toHaveLength(10);
    // the fake site answers 404 for /config/fieldschemes: a field-configuration site
    expect(coverage.stages.find((s) => s.stage === 'fieldSchemes')?.status).toBe('skipped');
    const snap = readJson(join(out, 'snapshot.json')) as { fields: { id: string }[]; contexts: unknown[]; projects: unknown[] };
    expect(snap.projects).toHaveLength(3);
    expect(snap.fields.map((f) => f.id)).toEqual(['customfield_10001', 'customfield_10002', 'customfield_10003']);
    expect(snap.contexts).toHaveLength(4);
    const fields = readJson(join(out, 'fields.json')) as { fields: { field: { id: string } }[] };
    expect(fields.fields).toHaveLength(3);

    // impact reports only for the seeded names present (Severity), unless --all
    const sev = join(out, 'impact', 'customfield_10001');
    for (const f of ['options.json', 'valueCount.json', 'delete.json', 'rename.json', 'narrowContext-keep-DEV.json', 'narrowContext-keep-SUP.json', 'narrowContext-keep-none.json']) {
      expect(existsSync(join(sev, f)), f).toBe(true);
    }
    // OPS is team-managed in the fake site: Severity's global context does not reach it, so no narrowing keeps it
    expect(existsSync(join(sev, 'narrowContext-keep-OPS.json'))).toBe(false);
    expect(existsSync(join(out, 'impact', 'customfield_10002'))).toBe(false);
    expect(readJson(join(sev, 'valueCount.json'))).toMatchObject({ count: 7, jql: 'cf[10001] is not EMPTY' });
    const del = readJson(join(sev, 'delete.json')) as { headline: string; change: unknown; totals: { BREAKS: number } };
    expect(del.change).toEqual({ kind: 'delete' });
    expect(del.headline).toMatch(/Severity/);
    expect(del.totals.BREAKS).toBeGreaterThanOrEqual(1);
    expect(readJson(join(sev, 'rename.json'))).toMatchObject({ change: { kind: 'rename', newName: 'Severity (renamed)' } });
    expect(readJson(join(sev, 'narrowContext-keep-SUP.json'))).toMatchObject({ change: { kind: 'narrowContext', keepProjectIds: ['10001'] } });

    const summary = readFileSync(join(out, 'summary.md'), 'utf8');
    expect(summary).toContain('## Severity (`customfield_10001`)');
    expect(summary).toContain('### delete');
    expect(summary).toMatch(/^- BREAKS \| F-11 \| data \| issues \| .+ \| .+ \| .+$/m);
    expect(summary).toContain('Seeded fields not found by name in the snapshot: Customer impact, Affected service, Effort points, Target release date, Root cause.');
  });

  it('runs in one event with the default budget and reports every custom field with --all', async () => {
    stubSite();
    const lines: string[] = [];
    const code = await main(['--all', '--out', out], { env: ENV, print: (l) => lines.push(l) });
    expect(code).toBe(0);
    expect(lines.some((l) => / done after 1 events \(0 hand-overs, 0 checkpoints\)/.test(l))).toBe(true);
    for (const id of ['customfield_10001', 'customfield_10002', 'customfield_10003']) expect(existsSync(join(out, 'impact', id, 'delete.json')), id).toBe(true);
    // Story Points reaches only DEV through its non-global context: one keep file per reached project
    expect(existsSync(join(out, 'impact', 'customfield_10002', 'narrowContext-keep-DEV.json'))).toBe(true);
  });

  it('--automation imports an export after the crawl, as the Automation page does, and the reports carry the rule', async () => {
    stubSite();
    // one rule as the automation REST API returns it ({ rule, connections }), triggered by a change of Severity in DEV
    const exportFile = join(out, 'rule.json');
    writeFileSync(exportFile, JSON.stringify({
      rule: {
        uuid: 'rule-1', name: 'Escalate Sev-1', state: 'ENABLED',
        trigger: { component: 'TRIGGER', type: 'jira.issue.field.changed', value: { fields: [{ fieldId: 'customfield_10001', type: 'ID' }] } },
        components: [], ruleScopeARIs: ['ari:cloud:jira:site-1:project/10000'],
      },
      connections: [],
    }));
    const lines: string[] = [];
    const code = await main(['--out', join(out, 'live'), '--automation', exportFile], { env: ENV, print: (l) => lines.push(l) });
    expect(code).toBe(0);
    expect(lines).toContain('automation: imported 1 rule(s), 1 field reference(s)');
    const del = readJson(join(out, 'live', 'impact', 'customfield_10001', 'delete.json')) as { groups: { area: string; items: { objectId: string; effect: string; rule: string }[] }[]; notCovered: string[] };
    const auto = del.groups.find((g) => g.area === 'automation')?.items ?? [];
    expect(auto.map((i) => `${i.objectId} ${i.effect} ${i.rule}`)).toEqual(['rule-1 BREAKS F-07']);
    expect(del.notCovered.some((l) => l.startsWith('Automation rules: from the export imported '))).toBe(true);
  });

  it('refuses to start without the three SITE_* variables and calls nothing', async () => {
    const spy = vi.fn();
    vi.stubGlobal('fetch', spy);
    const lines: string[] = [];
    expect(await main(['--out', out], { env: { SITE_BASE_URL: BASE }, print: (l) => lines.push(l) })).toBe(2);
    expect(spy).not.toHaveBeenCalled();
    expect(lines.join('\n')).toMatch(/SITE_API_TOKEN/);
    expect(await main(['--nope'], { env: ENV, print: () => undefined })).toBe(64);
  });
});

describe('wholeFieldList: the runner joins every fields.list page', () => {
  const summary = (id: string) => ({ field: { id, name: id }, projectReach: 0, counts: {} }) as unknown as FieldSummary;
  const all = ['customfield_1', 'customfield_2', 'customfield_3', 'customfield_4', 'customfield_5'].map(summary);
  const maps = { idleOnly: { customfield_2: 'unseen' as const }, alsoUsed: { customfield_5: 'maybeUnseen' as const } };
  // a budget that fits about two fields a page, so the list takes several pages
  const budget = Buffer.byteLength(JSON.stringify(all.slice(0, 2)), 'utf8') + 400;
  const pagedMethods = (asOfFor: (offset: number) => string = () => '2026-12-22T00:00:00.000Z') => {
    const asked: number[] = [];
    const method = async (payload: { offset?: number }) => {
      const offset = payload.offset ?? 0;
      asked.push(offset);
      return { ok: true as const, value: fieldsListPage(asOfFor(offset), all, maps, offset, budget) };
    };
    return { asked, methods: { 'fields.list': method } as unknown as Pick<ResolverMethods, 'fields.list'> };
  };

  it('asks for every page and answers the whole list in order, with both maps joined', async () => {
    const { asked, methods } = pagedMethods();
    const answer = await wholeFieldList(methods);
    expect(asked.length).toBeGreaterThan(1);
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.fields.map((f) => f.field.id)).toEqual(all.map((f) => f.field.id));
    expect(answer.value.total).toBe(5);
    expect(answer.value.nextOffset).toBeUndefined();
    expect(answer.value.idleSchemeUse).toEqual({ customfield_2: 'unseen' });
    expect(answer.value.unseenSchemeUseOfUsedFields).toEqual({ customfield_5: 'maybeUnseen' });
  });

  it('joins the unplaced-availability and outside-scheme reach maps across pages too', async () => {
    const withReach = {
      ...maps,
      unplaced: { customfield_1: 'unsettled' as const, customfield_4: 'listed' as const },
      outsideReach: { customfield_5: { schemes: 3, outside: 1, other: 0 } },
    };
    const asked: number[] = [];
    const method = async (payload: { offset?: number }) => {
      const offset = payload.offset ?? 0;
      asked.push(offset);
      return { ok: true as const, value: fieldsListPage('2026-12-22T00:00:00.000Z', all, withReach, offset, budget) };
    };
    const answer = await wholeFieldList({ 'fields.list': method } as unknown as Pick<ResolverMethods, 'fields.list'>);
    expect(asked.length).toBeGreaterThan(1);
    expect(answer.ok).toBe(true);
    if (!answer.ok) return;
    expect(answer.value.unplacedAvailability).toEqual({ customfield_1: 'unsettled', customfield_4: 'listed' });
    expect(answer.value.outsideSchemeReach).toEqual({ customfield_5: { schemes: 3, outside: 1, other: 0 } });
  });

  it('a page from another snapshot is SNAPSHOT_CHANGED, not a list mixed from two snapshots', async () => {
    const { methods } = pagedMethods((offset) => (offset === 0 ? '2026-12-22T00:00:00.000Z' : '2026-12-22T01:00:00.000Z'));
    const answer = await wholeFieldList(methods);
    expect(answer.ok).toBe(false);
    if (!answer.ok) expect(answer.error.code).toBe('SNAPSHOT_CHANGED');
  });
});

describe('runLocalCrawl when Jira\'s hourly app quota is spent', () => {
  it('waits out the delayed wait events and goes on to done, as the Forge queue would', async () => {
    let t = Date.parse('2026-12-22T09:50:00.000Z');
    const jira = fakeJira(ROUTES);
    let refused = 0;
    const fetch: JiraFetch = async (path, init) => {
      t += 100;
      if (path.startsWith('/rest/api/3/field/customfield_10001/context') && refused === 0) {
        refused += 1;
        return { status: 429, headers: { get: (n: string) => (n.toLowerCase() === 'ratelimit-reason' ? 'jira-quota-global-based' : null) }, text: async () => '{}' };
      }
      return jira.fetch(path, init);
    };
    const slept: number[] = [];
    const lines: string[] = [];
    const r = await runLocalCrawl({
      fetch, budgetMs: LOCAL_BUDGET_MS, reserveMs: 0, now: () => new Date(t), print: (l) => lines.push(l),
      sleep: async (ms) => {
        slept.push(ms);
        t += ms;
      },
    });
    expect(r.status.state).toBe('done');
    expect(refused).toBe(1);
    // the wait ran to 10:01 (the reset plus a minute) in delays of at most 900 s
    expect(slept.length).toBeGreaterThanOrEqual(1);
    expect(slept.every((ms) => ms <= 900_000)).toBe(true);
    expect(t).toBeGreaterThanOrEqual(Date.parse('2026-12-22T10:01:00.000Z'));
    expect(lines.some((l) => /delayed \d+ s \(the crawl is waiting for Jira\)/.test(l))).toBe(true);
    // the wait came at the stage's first field, before any checkpoint: the stage started over after it and keeps only
    // what it read after the wait, so it gets no "read across a wait" line (and its waiting line is gone)
    expect(r.status.stages.contexts.warnings.filter((w) => /^contexts: (read across|waiting: )/.test(w))).toEqual([]);
  });
});
