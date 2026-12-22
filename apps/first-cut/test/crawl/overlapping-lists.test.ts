// Offset-paged listings read in one go (pageOffsetOverlapping): an item deleted from a page already read moves every
// later item up one place, so without a check the item that moves onto the page already read is never recorded. The
// projects list, each field scheme's /projects and /fields, and the field configuration lists overlap each page with
// the one before and step back when the page holds no item already read. The check asks for any item already read, not
// the first one, because Jira hands some pages back in their own order (GET /config/fieldschemes/{id}/projects: a
// read-only probe on the test site, 22 Dec 2026).
import { describe, expect, it } from 'vitest';
import { fieldConfigsStage } from '../../src/crawl/field-configs';
import { fieldSchemesStage } from '../../src/crawl/field-schemes';
import { projectsStage } from '../../src/crawl/projects';
import { MAX_OVERLAP_RESTARTS, pageOffsetOverlapping } from '../../src/crawl/shared';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { FieldRec, ProjectRec } from '../../src/model/types';
import { fakeCtx, seed } from './fake-ctx';

const answer = (status: number, body: unknown): JiraResponse => ({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) });

const paging = (path: string) => {
  const url = new URL(path, 'https://example.com');
  return { url, startAt: Number(url.searchParams.get('startAt') ?? 0), max: Number(url.searchParams.get('maxResults') ?? 50) };
};

function field(id: string, name: string): FieldRec {
  return {
    id, name, typeKey: null, schemaType: 'string', schemaItems: null, searcherKey: null, isLocked: false,
    lastUsedType: null, lastUsedAt: null, screensCount: 1, contextsCount: 1, description: null, clauseNames: [`cf[${id.slice('customfield_'.length)}]`],
  } as FieldRec;
}

function project(i: number): ProjectRec {
  return { id: String(10000 + i), key: `P${String(i).padStart(3, '0')}`, name: `Harbour team ${i}`, typeKey: 'software', simplified: false };
}

describe('projects: a project trashed between two pages of project/search', () => {
  /** 150 projects P000..P149 in key order; `beforePage` may change the list before a page is served */
  function projectSite(beforePage: (startAt: number, list: ProjectRec[]) => void) {
    const list = Array.from({ length: 150 }, (_, i) => project(i));
    const starts: number[] = [];
    const fetch: JiraFetch = async (path) => {
      const { url, startAt, max } = paging(path);
      if (url.pathname !== '/rest/api/3/project/search') return answer(404, {});
      starts.push(startAt);
      beforePage(startAt, list);
      const values = list.slice(startAt, startAt + max).map((p) => ({ id: p.id, key: p.key, name: p.name, projectTypeKey: p.typeKey, simplified: p.simplified }));
      return answer(200, { startAt, maxResults: max, total: list.length, isLast: startAt + max >= list.length, values });
    };
    return { fetch, starts };
  }

  it('P005 trashed after the first page: P100, which moved onto the page already read, is still recorded', async () => {
    const site = projectSite((startAt, list) => {
      const at = list.findIndex((p) => p.key === 'P005');
      if (startAt > 0 && at >= 0) list.splice(at, 1);
    });
    const f = fakeCtx(site.fetch);
    expect(await projectsStage.run(f.ctx)).toEqual({ done: true, count: 150 });
    const keys = (await f.ctx.read('projects')).map((p) => p.key);
    expect(keys).toContain('P100');
    // P005 was read before it was trashed; every project is recorded once
    expect(new Set(keys).size).toBe(150);
    // the page from 99 held P100 (not read yet), so the stage stepped back to 98, where P099 (read) sits
    expect(site.starts).toEqual([0, 99, 98]);
    expect(f.logs.some((l) => l.startsWith('projects: items already listed were removed while the list was read') && l.endsWith('read on from position 98'))).toBe(true);
    expect(f.warnings).toEqual([]);
  });

  it('control: with no change the second page starts at the last project of the first and nothing is recorded twice', async () => {
    const site = projectSite(() => undefined);
    const f = fakeCtx(site.fetch);
    expect(await projectsStage.run(f.ctx)).toEqual({ done: true, count: 150 });
    expect(site.starts).toEqual([0, 99]);
    expect(f.logs.filter((l) => l.includes('removed'))).toEqual([]);
  });
});

describe('fieldSchemes: a field or project taken out of a field scheme between two pages of its lists', () => {
  const FIELD_IDS = Array.from({ length: 150 }, (_, i) => `customfield_${10200 + i}`);
  const PROJECTS = Array.from({ length: 150 }, (_, i) => project(i));

  /** The default scheme 1, used by the 150 projects and holding the 150 fields; `change` runs before each page. */
  function schemeSite(change: (kind: 'fields' | 'projects', startAt: number, held: { fields: string[]; projects: ProjectRec[] }) => void) {
    const held = { fields: [...FIELD_IDS], projects: [...PROJECTS] };
    const fetch: JiraFetch = async (path) => {
      const { url, startAt, max } = paging(path);
      const p = url.pathname;
      const page = <T>(all: T[], map: (v: T) => unknown) => {
        const values = all.slice(startAt, startAt + max).map(map);
        return answer(200, { startAt, maxResults: max, total: all.length, isLast: startAt + max >= all.length, values });
      };
      if (p === '/rest/api/3/config/fieldschemes') return answer(200, { startAt: 0, maxResults: 100, total: 1, isLast: true, values: [{ id: 1, name: 'Default Field Scheme', isDefault: true }] });
      if (p === '/rest/api/3/issuetype') return answer(200, []);
      if (p.startsWith('/rest/api/3/issuetypescheme/')) return answer(200, { startAt: 0, maxResults: 50, total: 0, isLast: true, values: [] });
      if (p === '/rest/api/3/config/fieldschemes/1/projects') {
        change('projects', startAt, held);
        return page(held.projects, (pr) => ({ id: pr.id, key: pr.key, deleted: false }));
      }
      if (p === '/rest/api/3/config/fieldschemes/1/fields') {
        change('fields', startAt, held);
        return page(held.fields, (fieldId) => ({ fieldId, parameters: { isRequired: false }, allowedOperations: ['REMOVE', 'CHANGE_REQUIRED'] }));
      }
      if (p === '/rest/api/3/field/search') return answer(200, { startAt: 0, maxResults: 50, total: 0, isLast: true, values: [] });
      return answer(404, {});
    };
    return { fetch };
  }

  async function run(fetch: JiraFetch) {
    const f = fakeCtx(fetch);
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fields', FIELD_IDS.map((id, i) => field(id, `Release checklist ${i}`)));
    const result = await fieldSchemesStage.run(f.ctx);
    const scheme = (await f.ctx.read('fieldSchemes'))[0];
    return { f, result, scheme };
  }

  it('customfield_10205 removed after the first page of /fields: customfield_10300 is still held, and no field reads as available nowhere', async () => {
    const site = schemeSite((kind, startAt, held) => {
      if (kind === 'fields' && startAt > 0) held.fields = held.fields.filter((id) => id !== 'customfield_10205');
    });
    const { f, result, scheme } = await run(site.fetch);
    expect(result.done).toBe(true);
    expect(scheme?.fieldIds).toContain('customfield_10300');
    // customfield_10205 was read before it was removed; every field is held once
    expect(new Set(scheme?.fieldIds).size).toBe(150);
    expect(scheme?.fieldIds).toHaveLength(150);
    expect(f.warnings).toEqual([]);
    expect(f.logs.some((l) => l.startsWith('fieldSchemes: items already listed were removed while the list was read'))).toBe(true);
  });

  it('project P005 taken out of the scheme after the first page of /projects: P100 is still recorded as using it', async () => {
    const site = schemeSite((kind, startAt, held) => {
      if (kind === 'projects' && startAt > 0) held.projects = held.projects.filter((pr) => pr.key !== 'P005');
    });
    const { f, result, scheme } = await run(site.fetch);
    expect(result.done).toBe(true);
    expect(scheme?.projectIds).toContain(project(100).id);
    expect(scheme?.projectIds).toHaveLength(150);
    expect(f.warnings).toEqual([]);
  });

  it('control: with no change both lists are read whole, each project and field once', async () => {
    const { f, result, scheme } = await run(schemeSite(() => undefined).fetch);
    expect(result.done).toBe(true);
    expect(scheme?.fieldIds).toEqual(FIELD_IDS);
    expect(scheme?.projectIds).toEqual(PROJECTS.map((pr) => pr.id));
    expect(f.logs.filter((l) => l.includes('removed'))).toEqual([]);
  });
});

describe('fieldConfigs: a field taken off a field configuration between two pages of its fields', () => {
  it('the required field that moved onto the page already read is still recorded as required', async () => {
    // 300 fields served 200 a page; customfield_20200 (position 200) is the only required one, and customfield_20005 is
    // taken off the configuration after the first page, so customfield_20200 moves to position 199
    let fields = Array.from({ length: 300 }, (_, i) => `customfield_${20000 + i}`);
    const starts: number[] = [];
    const fetch: JiraFetch = async (path) => {
      const { url, startAt, max } = paging(path);
      const p = url.pathname;
      if (p === '/rest/api/3/config/fieldschemes') return answer(404, {});
      if (p === '/rest/api/3/fieldconfiguration') return answer(200, { startAt: 0, maxResults: 50, total: 1, isLast: true, values: [{ id: 10000, name: 'Default Field Configuration', isDefault: true }] });
      if (p === '/rest/api/3/fieldconfiguration/10000/fields') {
        starts.push(startAt);
        if (startAt > 0) fields = fields.filter((id) => id !== 'customfield_20005');
        const values = fields.slice(startAt, startAt + max).map((id) => ({ id, isHidden: false, isRequired: id === 'customfield_20200' }));
        return answer(200, { startAt, maxResults: max, total: fields.length, isLast: startAt + max >= fields.length, values });
      }
      if (p.startsWith('/rest/api/3/fieldconfigurationscheme')) return answer(200, { startAt: 0, maxResults: 50, total: 0, isLast: true, values: [] });
      return answer(404, {});
    };
    const f = fakeCtx(fetch);
    await seed(f, 'projects', [project(0)]);
    expect((await fieldConfigsStage.run(f.ctx)).done).toBe(true);
    expect(await f.ctx.read('fieldConfigItems')).toEqual([{ configId: '10000', fieldId: 'customfield_20200', isHidden: false, isRequired: true, renderer: null }]);
    expect(starts).toEqual([0, 199, 198]);
  });
});

describe('pageOffsetOverlapping', () => {
  async function readAll(fetch: JiraFetch, pageSize = 100) {
    const f = fakeCtx(fetch);
    const out: string[] = [];
    for await (const page of pageOffsetOverlapping<{ id: string }>(f.ctx, 'projects', '/rest/api/3/project/search', pageSize, (v) => v.id)) out.push(...page.map((v) => v.id));
    return { f, out };
  }

  /** Pages that are slices of a stable order, each handed back in its own order (here reversed), as Jira does for some lists. */
  function shuffledPages(ids: string[], starts: number[], beforePage: (startAt: number) => void = () => undefined): JiraFetch {
    return async (path) => {
      const { startAt, max } = paging(path);
      starts.push(startAt);
      beforePage(startAt);
      const values = ids.slice(startAt, startAt + max).reverse().map((id) => ({ id }));
      return answer(200, { startAt, maxResults: max, total: ids.length, isLast: startAt + max >= ids.length, values });
    };
  }

  it('a page handed back in its own order still counts as overlapping: no step back and no extra call', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => String(10000 + i));
    const starts: number[] = [];
    const { f, out } = await readAll(shuffledPages(ids, starts));
    expect(starts).toEqual([0, 99, 198]);
    expect(new Set(out)).toEqual(new Set(ids));
    expect(out).toHaveLength(250);
    expect(f.logs).toEqual([]);
    expect(f.warnings).toEqual([]);
  });

  it('a page handed back in its own order: an item deleted from the page already read still loses nothing', async () => {
    const ids = Array.from({ length: 250 }, (_, i) => String(10000 + i));
    const starts: number[] = [];
    const { out } = await readAll(shuffledPages(ids, starts, (startAt) => {
      if (startAt > 0 && ids.includes('10005')) ids.splice(ids.indexOf('10005'), 1);
    }));
    expect(out).toContain('10100');
    expect(new Set(out).size).toBe(250);
    expect(starts).toEqual([0, 99, 98, 197]);
  });

  it(`a list that keeps changing while it is read: after ${MAX_OVERLAP_RESTARTS} reads from its start it reads on, with a warning`, async () => {
    // every call after the first serves 150 items never served before, so no page ever overlaps
    let call = 0;
    const starts: number[] = [];
    const fetch: JiraFetch = async (path) => {
      const { startAt, max } = paging(path);
      starts.push(startAt);
      const gen = call++;
      const values = Array.from({ length: 150 }, (_, i) => ({ id: `${gen}-${i}` })).slice(startAt, startAt + max);
      return answer(200, { startAt, maxResults: max, total: 150, isLast: startAt + max >= 150, values });
    };
    const { f } = await readAll(fetch);
    expect(f.warnings).toEqual([
      `projects: /rest/api/3/project/search kept changing while it was read (read again from its start ${MAX_OVERLAP_RESTARTS} times), so an item in it may not have been read`,
    ]);
    // each attempt from 99 steps back 1, 2, 4, ... until it reaches 0; then the page from 99 is taken as it is
    const attempt = [99, 98, 96, 92, 84, 68, 36, 0];
    expect(starts).toEqual([0, ...attempt, ...attempt, ...attempt, 99]);
  });
});
