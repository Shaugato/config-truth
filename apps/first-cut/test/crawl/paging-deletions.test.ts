// Offset-paged listings read by position: an item deleted from a page already read moves every later item up one
// place, so without a check the first item of the next page lands on the page already read and is never read. The
// filters and fields stages (pageFromCursor's anchor) and the board lists (pageOffsetOverlapping) start each page after
// the first at the last item of the page before and step back when that item was not read, within one invocation as
// well as on a resume.
import { describe, expect, it } from 'vitest';
import { boardsStage } from '../../src/crawl/boards';
import { fieldsStage } from '../../src/crawl/fields';
import { filtersStage } from '../../src/crawl/filters';
import { pageOffsetOverlapping } from '../../src/crawl/shared';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { FieldRec } from '../../src/model/types';
import { fakeCtx, seed } from './fake-ctx';

const answer = (status: number, body: unknown): JiraResponse => ({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) });

const SEVERITY: FieldRec = {
  id: 'customfield_10114', name: 'Severity', typeKey: null, schemaType: 'option', schemaItems: null, searcherKey: null, isLocked: false,
  lastUsedType: null, lastUsedAt: null, screensCount: 1, contextsCount: 1, description: null, clauseNames: ['cf[10114]', 'Severity'],
} as FieldRec;

/** A small deterministic random source (mulberry32), so a failing seed can be run again. */
function rng(seedValue: number): () => number {
  let a = seedValue >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * filter/search over a list that changes while it is read: `beforePage(startAt, ids, served)` runs before each page is
 * served and may delete ids (`served` is every id a page has held so far).
 */
function filterSite(count: number, beforePage: (startAt: number, ids: number[], served: ReadonlySet<number>) => void) {
  const ids = Array.from({ length: count }, (_, i) => 10000 + i);
  const served = new Set<number>();
  const calls: number[] = [];
  const fetch: JiraFetch = async (path) => {
    const url = new URL(path, 'https://example.com');
    if (url.pathname !== '/rest/api/3/filter/search') return answer(404, {});
    const startAt = Number(url.searchParams.get('startAt'));
    const max = Math.min(100, Number(url.searchParams.get('maxResults')));
    calls.push(startAt);
    beforePage(startAt, ids, served);
    const page = ids.slice(startAt, startAt + max);
    for (const id of page) served.add(id);
    const values = page.map((id) => ({ id: String(id), name: `Open incidents ${id}`, jql: id === 10100 ? 'project = APPS AND Severity = "S1 Critical"' : 'project = APPS', sharePermissions: [] }));
    return answer(200, { startAt, maxResults: max, total: ids.length, isLast: startAt + max >= ids.length, values });
  };
  return { fetch, ids, calls };
}

async function runFilters(fetch: JiraFetch, o: { outOfTimeAfter?: number } = {}) {
  const f = fakeCtx(fetch, o);
  await seed(f, 'fields', [SEVERITY]);
  await seed(f, 'systemFields', []);
  const result = await filtersStage.run(f.ctx);
  return { f, result, stored: (await f.ctx.read('filters')).map((x) => x.id), refs: await f.ctx.read('jqlFieldRefs') };
}

describe('filters: a filter deleted from a page already read, in the same invocation', () => {
  it('filter 10005 deleted before the second page: filter 10100 (the one naming Severity) is still read, with its row', async () => {
    const site = filterSite(150, (startAt, ids) => {
      if (startAt > 0 && ids.includes(10005)) ids.splice(ids.indexOf(10005), 1);
    });
    const { f, result, stored, refs } = await runFilters(site.fetch);
    // a filter deleted after it was read stays (the stage does not look again)
    expect(result).toEqual({ done: true, count: 150 });
    expect(stored).toContain('10100');
    expect(new Set(stored).size).toBe(150);
    expect(refs.map((r) => `${r.sourceId} ${r.asWritten}`)).toEqual(['10100 Severity']);
    expect(f.warnings).toEqual([]);
    // the page at 99 held 10100 (not read yet), so the stage stepped back to 98, where 10099 (read) sits
    expect(site.calls).toEqual([0, 99, 98]);
    expect(f.logs.some((l) => l.startsWith('filters: items already read were removed while the stage read on') && l.endsWith('read on from position 98'))).toBe(true);
  });

  it('control: with no deletion the pages overlap by one filter and nothing is read twice into the store', async () => {
    const site = filterSite(150, () => undefined);
    const { result, stored, refs, f } = await runFilters(site.fetch);
    expect(result).toEqual({ done: true, count: 150 });
    expect(new Set(stored).size).toBe(150);
    expect(refs.map((r) => r.sourceId)).toEqual(['10100']);
    expect(site.calls).toEqual([0, 99]);
    expect(f.logs.filter((l) => l.includes('removed'))).toEqual([]);
  });

  it('more filters deleted than fit before the next page (the page there is empty): it steps back until a read filter sits at startAt', async () => {
    // 60 of the first 100 filters are deleted after the first page: position 99 is past the end of the list
    const site = filterSite(150, (startAt, ids) => {
      if (startAt > 0 && ids.includes(10000)) ids.splice(0, 60);
    });
    const { result, stored, refs } = await runFilters(site.fetch);
    expect(result.done).toBe(true);
    for (let id = 10100; id < 10150; id++) expect(stored).toContain(String(id));
    expect(refs.map((r) => r.sourceId)).toEqual(['10100']);
  });

  it('a random fuzz: deletions of read and unread filters before any page lose no filter that was never deleted', async () => {
    for (let s = 1; s <= 200; s++) {
      const random = rng(s);
      const deleted = new Set<number>();
      const site = filterSite(450, (_startAt, ids, served) => {
        const n = Math.floor(random() * 4);
        for (let k = 0; k < n && ids.length > 0; k++) {
          const readOnes = ids.filter((id) => served.has(id));
          const pool = random() < 0.8 && readOnes.length > 0 ? readOnes : ids;
          const id = pool[Math.floor(random() * pool.length)];
          if (id === undefined) continue;
          ids.splice(ids.indexOf(id), 1);
          deleted.add(id);
        }
      });
      // a few seeds checkpoint along the way: the resume and the pages within an invocation are both checked
      const outOfTimeAfter = s % 3 === 0 ? 2 : undefined;
      const { f, result } = await runFilters(site.fetch, outOfTimeAfter === undefined ? {} : { outOfTimeAfter });
      let cursor = result.done ? null : result.cursor;
      for (let guard = 0; cursor !== null && guard < 50; guard++) {
        const next = fakeCtx(site.fetch, { store: f.store, kvs: f.kvs, cursor, outOfTimeAfter: 2 });
        const r = await filtersStage.run(next.ctx);
        cursor = r.done ? null : r.cursor;
      }
      expect(cursor, `seed ${s}`).toBeNull();
      const stored = new Set((await f.ctx.read('filters')).map((x) => Number(x.id)));
      const lost = site.ids.filter((id) => !stored.has(id));
      expect(lost, `seed ${s}`).toEqual([]);
      if (!deleted.has(10100)) expect((await f.ctx.read('jqlFieldRefs')).map((r) => r.sourceId), `seed ${s}`).toContain('10100');
    }
  });
});

describe('fields: a field deleted from a page already read, in the same invocation', () => {
  it('the field that moved onto the page already read is read by the search, with its lock state', async () => {
    const all = Array.from({ length: 120 }, (_, i) => ({ id: `customfield_${10200 + i}`, name: `Field ${String(i).padStart(3, '0')}`, locked: i === 50 }));
    let list = all;
    const calls: number[] = [];
    const fetch: JiraFetch = async (path) => {
      const url = new URL(path, 'https://example.com');
      if (url.pathname === '/rest/api/3/field') return answer(200, list.map((x) => ({ id: x.id, key: x.id, name: x.name, custom: true, clauseNames: [`cf[${x.id.slice(12)}]`] })));
      if (url.pathname !== '/rest/api/3/field/search' || url.searchParams.has('id')) return answer(404, {});
      const startAt = Number(url.searchParams.get('startAt'));
      const max = Math.min(50, Number(url.searchParams.get('maxResults')));
      calls.push(startAt);
      // the third field is trashed after the first page was read
      if (startAt > 0) list = all.filter((x) => x.id !== 'customfield_10202');
      const values = list.slice(startAt, startAt + max).map((x) => ({ id: x.id, name: x.name, schema: { type: 'string' }, isLocked: x.locked, screensCount: 1, contextsCount: 1 }));
      return answer(200, { startAt, maxResults: max, total: list.length, isLast: startAt + max >= list.length, values });
    };
    const f = fakeCtx(fetch);
    // the trashed field was read by this invocation's pages before it was trashed, so it stays
    expect(await fieldsStage.run(f.ctx)).toEqual({ done: true, count: 120 });
    const fields = await f.ctx.read('fields');
    expect(fields.find((x) => x.id === 'customfield_10250')).toMatchObject({ isLocked: true, screensCount: 1 });
    expect(f.warnings).toEqual([]);
    expect(calls).toEqual([0, 49, 48, 97]);
  });
});

/** The software board list (and an empty service-desk list) over boards that change while the list is read. */
function boardSite(count: number, beforePage: (startAt: number, ids: number[]) => void, deskCount = 0, deskBeforePage?: (startAt: number, ids: number[]) => void) {
  const ids = Array.from({ length: count }, (_, i) => i + 1);
  const desk = Array.from({ length: deskCount }, (_, i) => 1000 + i);
  const listCalls: string[] = [];
  const page = (list: number[], url: URL, projectId: number) => {
    const startAt = Number(url.searchParams.get('startAt'));
    const max = Math.min(50, Number(url.searchParams.get('maxResults')));
    const values = list.slice(startAt, startAt + max).map((id) => ({ id, name: `Board ${id}`, type: 'kanban', location: { projectId, projectKey: projectId === 10036 ? 'APPS' : 'ITS' } }));
    return answer(200, { startAt, maxResults: max, total: list.length, isLast: startAt + max >= list.length, values });
  };
  const fetch: JiraFetch = async (path) => {
    const url = new URL(path, 'https://example.com');
    if (url.pathname === '/rest/agile/1.0/board') {
      const startAt = Number(url.searchParams.get('startAt'));
      const isDesk = url.searchParams.get('projectTypeLocation') === 'service_desk';
      listCalls.push(`${isDesk ? 'desk' : 'software'}@${startAt}`);
      if (isDesk) {
        deskBeforePage?.(startAt, desk);
        return page(desk, url, 10039);
      }
      beforePage(startAt, ids);
      return page(ids, url, 10036);
    }
    const m = /^\/rest\/agile\/1\.0\/board\/(\d+)\/(configuration|quickfilter|project)$/.exec(url.pathname);
    if (m) {
      if (m[2] === 'configuration') return answer(200, { id: Number(m[1]), name: `Board ${m[1]}`, type: 'kanban', filter: { id: '10052' }, location: { type: 'project', projectId: 10036, projectKey: 'APPS' } });
      return answer(200, { startAt: 0, maxResults: 50, total: 0, isLast: true, values: [] });
    }
    return answer(404, {});
  };
  return { fetch, listCalls };
}

async function runBoards(fetch: JiraFetch) {
  const f = fakeCtx(fetch);
  await seed(f, 'fields', [SEVERITY]);
  await seed(f, 'systemFields', []);
  await seed(f, 'projects', [
    { id: '10036', key: 'APPS', name: 'Quillbrook Apps', typeKey: 'software', simplified: false },
    { id: '10039', key: 'ITS', name: 'Quillbrook IT Support', typeKey: 'service_desk', simplified: false },
  ] as never);
  await seed(f, 'filters', [{ id: '10052', name: 'Open S1 incidents', jql: 'project = APPS', sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 }]);
  await seed(f, 'jqlFieldRefs', []);
  const result = await boardsStage.run(f.ctx);
  return { f, result, stored: (await f.ctx.read('boards')).map((b) => b.id) };
}

describe('boards: a board deleted from a list page already read, while the list is read', () => {
  it('board 5 deleted before the second page of the software list: board 51 is still read', async () => {
    const site = boardSite(80, (startAt, ids) => {
      if (startAt > 0 && ids.includes(5)) ids.splice(ids.indexOf(5), 1);
    });
    const { f, result, stored } = await runBoards(site.fetch);
    // board 5 was listed before it was deleted: its own reads still run (and answer as Jira answers)
    expect(result).toEqual({ done: true, count: 80 });
    expect(stored).toContain('51');
    expect(new Set(stored).size).toBe(80);
    expect(site.listCalls).toEqual(['software@0', 'software@49', 'software@48', 'desk@0']);
    expect(f.logs.some((l) => l.startsWith('boards: items already listed were removed while the list was read'))).toBe(true);
  });

  it('control: with no deletion each board is read once and the second page starts at the last board of the first', async () => {
    const site = boardSite(80, () => undefined);
    const { result, stored } = await runBoards(site.fetch);
    expect(result).toEqual({ done: true, count: 80 });
    expect(new Set(stored).size).toBe(80);
    expect(site.listCalls).toEqual(['software@0', 'software@49', 'desk@0']);
  });

  it('the service-desk board list gets the same check: board 1050 is still read when board 1002 is deleted mid-list', async () => {
    const site = boardSite(1, () => undefined, 70, (startAt, ids) => {
      if (startAt > 0 && ids.includes(1002)) ids.splice(ids.indexOf(1002), 1);
    });
    const { result, stored } = await runBoards(site.fetch);
    expect(result).toEqual({ done: true, count: 71 });
    expect(stored).toContain('1050');
    expect(new Set(stored).size).toBe(71);
  });
});

describe('pageOffsetOverlapping', () => {
  it('a listing served one item a page still moves on (a page of one item cannot overlap)', async () => {
    const items = [1, 2, 3, 4];
    const starts: number[] = [];
    const fetch: JiraFetch = async (path) => {
      const startAt = Number(new URL(path, 'https://example.com').searchParams.get('startAt'));
      starts.push(startAt);
      const values = items.slice(startAt, startAt + 1).map((id) => ({ id }));
      return answer(200, { startAt, maxResults: 1, total: items.length, isLast: startAt + 1 >= items.length, values });
    };
    const f = fakeCtx(fetch);
    const out: unknown[] = [];
    for await (const page of pageOffsetOverlapping<{ id: number }>(f.ctx, 'boards', '/rest/agile/1.0/board', 50, (v) => String(v.id))) out.push(...page);
    expect(out).toEqual([{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }]);
    expect(starts).toEqual([0, 1, 2, 3]);
  });
});
