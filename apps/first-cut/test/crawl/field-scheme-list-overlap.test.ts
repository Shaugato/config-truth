// GET /rest/api/3/config/fieldschemes lists the schemes in a stable order (a read-only probe on the test site, 22 Dec
// 2026: pages of 2 gave 1,2 | 3,35 | 36; there id order and name order are the same, so which one Jira uses was not
// settled, and the overlap does not depend on it). A scheme deleted after the first page is read moves the first
// scheme of the next page onto the page already read. The list is paged with overlap (pageOffsetOverlapping), so that scheme is still
// read, and the project that uses it is not warned as having no field scheme.
import { describe, expect, it } from 'vitest';
import { fieldSchemesStage } from '../../src/crawl/field-schemes';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { FieldRec, ProjectRec } from '../../src/model/types';
import { fakeCtx, seed } from './fake-ctx';

const answer = (status: number, body: unknown): JiraResponse => ({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) });

const severity = {
  id: 'customfield_10114', name: 'Severity', typeKey: null, schemaType: 'option', schemaItems: null, searcherKey: null, isLocked: false,
  lastUsedType: null, lastUsedAt: null, screensCount: 1, contextsCount: 1, description: null, clauseNames: ['cf[10114]', 'Severity'],
} as FieldRec;

/**
 * 150 field schemes: 1 is the default, 2..150 are each used by one service project S<n>. `deleteAt` is the startAt of
 * the list call before which scheme `deleted` is deleted (its own reads then answer 404). `order` 'reverse' lists the
 * schemes in descending id order (a stable order other than id order); `addedAt` is the startAt of the list call before
 * which a new scheme 151, which no project uses, appears at the head of the list.
 */
function schemeSite(deleted: number | null, deleteAt = 1, opts: { order?: 'id' | 'reverse'; addedAt?: number } = {}) {
  const ordered = <T extends { id: number }>(xs: T[]) => (opts.order === 'reverse' ? [...xs].sort((a, b) => b.id - a.id) : xs);
  const all = ordered(Array.from({ length: 150 }, (_, i) => ({ id: i + 1, name: i === 0 ? 'Default Field Scheme' : `Service space ${i + 1} field scheme`, isDefault: i === 0 })));
  const added = { id: 151, name: 'Service space 151 field scheme', isDefault: false };
  let list = all;
  // the deleted scheme is one no project uses
  const projects: ProjectRec[] = all
    .filter((s) => !s.isDefault)
    .filter((s) => s.id !== deleted)
    .map((s) => ({ id: String(20000 + s.id), key: `S${s.id}`, name: `Service space ${s.id}`, typeKey: 'service_desk', simplified: false }));
  const listStarts: number[] = [];
  const fetch: JiraFetch = async (path, init) => {
    const url = new URL(path, 'https://example.com');
    const p = url.pathname;
    const startAt = Number(url.searchParams.get('startAt') ?? 0);
    const max = Number(url.searchParams.get('maxResults') ?? 50);
    if (p === '/rest/api/3/config/fieldschemes') {
      const headers = (init?.headers ?? {}) as Record<string, string>;
      if (headers['X-ExperimentalApi'] !== 'opt-in') return answer(404, {});
      listStarts.push(startAt);
      if (deleted !== null && startAt >= deleteAt) list = all.filter((s) => s.id !== deleted);
      if (opts.addedAt !== undefined && startAt >= opts.addedAt) list = [added, ...list];
      const values = list.slice(startAt, startAt + max);
      return answer(200, { startAt, maxResults: max, total: list.length, isLast: startAt + max >= list.length, values });
    }
    if (p === '/rest/api/3/issuetype') return answer(200, []);
    if (p.startsWith('/rest/api/3/issuetypescheme/')) return answer(200, { startAt: 0, maxResults: 50, total: 0, isLast: true, values: [] });
    const m = /^\/rest\/api\/3\/config\/fieldschemes\/(\d+)\/(projects|fields)$/.exec(p);
    if (m) {
      const id = Number(m[1]);
      if (id === deleted) return answer(404, {});
      if (m[2] === 'projects') {
        const values = id === 1 ? [] : [{ id: String(20000 + id), key: `S${id}`, deleted: false }];
        return answer(200, { startAt: 0, maxResults: max, total: values.length, isLast: true, values });
      }
      return answer(200, { startAt: 0, maxResults: max, total: 1, isLast: true, values: [{ fieldId: severity.id, parameters: { isRequired: false }, allowedOperations: ['REMOVE', 'CHANGE_REQUIRED'] }] });
    }
    if (p === '/rest/api/3/field/search') return answer(200, { startAt: 0, maxResults: 50, total: 0, isLast: true, values: [] });
    return answer(404, {});
  };
  return { fetch, projects, listStarts };
}

/** Runs the stage to its end (a scheme left out on a 404 checkpoints once before the closing check). */
async function runToEnd(site: ReturnType<typeof schemeSite>) {
  const f = fakeCtx(site.fetch);
  await seed(f, 'projects', site.projects);
  await seed(f, 'fields', [severity]);
  const warnings: string[] = [];
  let r = await fieldSchemesStage.run(f.ctx);
  warnings.push(...f.warnings);
  for (let i = 0; !r.done && i < 5; i++) {
    const g = fakeCtx(site.fetch, { store: f.store, kvs: f.kvs, cursor: r.cursor });
    r = await fieldSchemesStage.run(g.ctx);
    warnings.push(...g.warnings);
  }
  expect(r.done).toBe(true);
  const schemes = await f.ctx.read('fieldSchemes');
  return { ids: new Set(schemes.map((s) => s.id)), recorded: schemes.length, warnings };
}

describe('fieldSchemes stage: the scheme list is paged with overlap', () => {
  it('an unchanged list: each page after the first starts one place back, and every scheme is read once', async () => {
    const site = schemeSite(null);
    const { ids, warnings } = await runToEnd(site);
    expect(site.listStarts).toEqual([0, 99]);
    expect(ids.size).toBe(150);
    expect(warnings.filter((w) => /has no field scheme|kept changing/.test(w))).toEqual([]);
  });

  it('scheme 50 deleted after the first page: scheme 101, which moved onto that page, is still read and S101 has its scheme', async () => {
    const site = schemeSite(50);
    const { ids, warnings } = await runToEnd(site);
    // the page from 99 held no scheme already read (scheme 101 moved to 99), so the pager stepped back to 98
    expect(site.listStarts).toEqual([0, 99, 98]);
    expect(ids.has('101')).toBe(true);
    expect(ids.has('50')).toBe(false);
    expect(ids.size).toBe(149);
    expect(warnings.filter((w) => w.includes('S101'))).toEqual([]);
    expect(warnings.filter((w) => /has no field scheme/.test(w))).toEqual([]);
  });

  it('the overlap needs only a stable order: listed in another order, with a scheme added ahead of the read position, every scheme is still read once', async () => {
    // on the test site id order and name order are the same, so which one Jira uses was not settled; the pager must not
    // depend on it. The added scheme pushes scheme 52 (read on the first page) back onto the second page: kept once.
    const site = schemeSite(null, 1, { order: 'reverse', addedAt: 1 });
    const { ids, recorded, warnings } = await runToEnd(site);
    expect(site.listStarts).toEqual([0, 99]);
    expect(recorded).toBe(ids.size);
    for (let id = 1; id <= 150; id++) expect(ids.has(String(id))).toBe(true);
    expect(warnings.filter((w) => /has no field scheme|kept changing/.test(w))).toEqual([]);

    // the same order with a scheme deleted after the first page: the scheme that moved up is still read
    const gone = schemeSite(100, 1, { order: 'reverse' });
    const after = await runToEnd(gone);
    expect(gone.listStarts).toEqual([0, 99, 98]);
    expect(after.ids.has('100')).toBe(false);
    expect(after.ids.size).toBe(149);
    expect(after.warnings.filter((w) => /has no field scheme/.test(w))).toEqual([]);
  });

  it('a 403 on the first page of a fresh run still skips the stage', async () => {
    const fetch: JiraFetch = async () => answer(403, {});
    const f = fakeCtx(fetch);
    await seed(f, 'projects', []);
    await seed(f, 'fields', [severity]);
    expect((await fieldSchemesStage.run(f.ctx)).done).toBe(true);
    expect(f.warnings).toEqual([expect.stringMatching(/^fieldSchemes: 403 on first call \/rest\/api\/3\/config\/fieldschemes; /)]);
  });
});
