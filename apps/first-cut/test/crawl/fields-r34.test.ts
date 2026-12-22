// Jira's field/search is ordered by name, not id, so a field trashed, renamed or created between two
// invocations shifts the fields after it. The resume reads from a stored field before the cursor, the final invocation
// checks the result by id, and what still cannot be confirmed is a warning, not a silent record.
import { describe, expect, it } from 'vitest';
import { fieldsStage, searchByIdPath } from '../../src/crawl/fields';
import { fakeCtx } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const FIELD_SEARCH = '/rest/api/3/field/search?type=custom&expand=searcherKey,screensCount,contextsCount,isLocked,lastUsed';
const SYSTEM = [{ id: 'summary', key: 'summary', name: 'Summary', custom: false, clauseNames: ['summary'], schema: { type: 'string', system: 'summary' } }];

interface F {
  id: string;
  name: string;
  locked?: boolean;
}

const idOf = (n: number) => `customfield_${10200 + n}`;
/** F00 .. F23, in the name order field/search serves; F14 is locked by Jira */
const BASE: F[] = Array.from({ length: 24 }, (_, i) => ({ id: idOf(i), name: `F${String(i).padStart(2, '0')}`, locked: i === 14 }));

function searchRaw(f: F): Record<string, unknown> {
  return {
    id: f.id,
    name: f.name,
    schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield' },
    isLocked: f.locked === true,
    searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:textsearcher',
    screensCount: 1,
    contextsCount: 1,
    lastUsed: { type: 'NOT_TRACKED' },
  };
}

function listRaw(f: F): Record<string, unknown> {
  return { id: f.id, key: f.id, name: f.name, custom: true, clauseNames: [`cf[${f.id.slice(12)}]`, f.name], schema: { type: 'string', custom: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield' } };
}

/** The site as it is at one moment: field/search pages of 2, GET /field, and every by-id lookup the test expects. */
function site(search: readonly F[], list: readonly F[], lookups: Record<string, readonly F[]> = {}): Route[] {
  const routes: Route[] = [
    { path: FIELD_SEARCH, paged: { items: search.map(searchRaw), style: 'offset', pageSize: 2 } },
    { path: '/rest/api/3/field', body: [...SYSTEM, ...list.map(listRaw)] },
  ];
  for (const [ids, found] of Object.entries(lookups)) routes.push({ path: searchByIdPath(ids.split(',')), paged: { items: found.map(searchRaw), style: 'offset', pageSize: 50 } });
  return routes;
}

/**
 * Invocation 1: 13 pages of 2, each after the first starting at the last field of the page before (F00 .. F13), then a
 * checkpoint at startAt 14.
 */
async function firstInvocation() {
  const jira = fakeJira(site(BASE, BASE));
  const first = fakeCtx(jira.fetch, { outOfTimeAfter: 13 });
  expect(await fieldsStage.run(first.ctx)).toEqual({ done: false, cursor: '1:14', count: 14 });
  return first;
}

describe('fields stage resume', () => {
  it('a field trashed between invocations: the resume still reads the field that moved under the old startAt, with its lock state, and drops the trashed one', async () => {
    const first = await firstInvocation();
    // F00 is trashed: gone from field/search and GET /field; every later field moves down one place
    const now = BASE.slice(1);
    const jira = fakeJira(site(now, now, { [idOf(0)]: [] }));
    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '1:14' });
    expect(await fieldsStage.run(second.ctx)).toEqual({ done: true, count: 23 });
    const fields = await second.ctx.read('fields');
    expect(fields.map((f) => f.id).sort()).toEqual(now.map((f) => f.id).sort());
    // F14 moved under startAt 13 and is read by the search, so its lock state and counts are Jira's
    expect(fields.find((f) => f.id === idOf(14))).toMatchObject({ name: 'F14', isLocked: true, screensCount: 1, contextsCount: 1, clauseNames: ['cf[10214]', 'F14'] });
    expect(second.warnings).toEqual([]);
    expect(second.logs.some((l) => l.includes(`${idOf(0)} (F00)`) && l.includes('left out'))).toBe(true);
    // the first page is taken from 10 places before the cursor, where a stored field sits, and each next page from the
    // last field of the page before; then the by-id check of F00
    expect(jira.calls.map(decodeURIComponent)).toEqual([
      ...Array.from({ length: 18 }, (_, i) => 4 + i).map((s) => `${FIELD_SEARCH}&startAt=${s}&maxResults=50`),
      '/rest/api/3/field',
      `${decodeURIComponent(searchByIdPath([idOf(0)]))}&startAt=0&maxResults=50`,
    ]);
  });

  it('an unread field renamed in front of the cursor is not in the pages read, so it is read by id with its lock state', async () => {
    const first = await firstInvocation();
    // F14 (locked, not read yet) is renamed "A first" and sorts first; the anchor page at 4 is a stored field
    const renamed = { ...BASE[14]!, name: 'A first' };
    const now = [renamed, ...BASE.slice(0, 14), ...BASE.slice(15)];
    const jira = fakeJira(site(now, now, { [idOf(14)]: [renamed] }));
    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '1:14' });
    expect(await fieldsStage.run(second.ctx)).toEqual({ done: true, count: 24 });
    const fields = await second.ctx.read('fields');
    expect(fields.find((f) => f.id === idOf(14))).toMatchObject({ name: 'A first', isLocked: true, screensCount: 1, searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:textsearcher' });
    expect(second.warnings).toEqual([]);
    expect(second.logs.some((l) => l.includes(`${idOf(14)} (A first)`) && l.includes('read by id'))).toBe(true);
  });

  it('a field GET /field does not list (used in no project) read before the checkpoint is confirmed by id, not dropped', async () => {
    const first = await firstInvocation();
    // F02 is like the test site's Design: field/search lists it, GET /field does not
    const list = BASE.filter((f) => f.id !== idOf(2));
    const jira = fakeJira(site(BASE, list, { [idOf(2)]: [BASE[2]!] }));
    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '1:14' });
    expect(await fieldsStage.run(second.ctx)).toEqual({ done: true, count: 24 });
    expect((await second.ctx.read('fields')).find((f) => f.id === idOf(2))).toMatchObject({ name: 'F02', clauseNames: [] });
    expect(second.warnings).toEqual([]);
  });

  it('a field the pages missed that GET /field does not list either is counted from the search total: a warning says some may be missing', async () => {
    const first = await firstInvocation();
    // a new field sorting first, in no project (so not in GET /field): the anchor at 4 is stored, so the resume never sees it
    const added: F = { id: idOf(90), name: 'A new field' };
    const jira = fakeJira(site([added, ...BASE], BASE));
    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '1:14' });
    expect(await fieldsStage.run(second.ctx)).toEqual({ done: true, count: 24 });
    expect(second.warnings).toEqual(['fields: field/search counts 25 custom fields but the crawl read 24; fields changed while it ran, so 1 may be missing; run a new crawl']);
  });

  it('every invocation of a resumed run makes progress, even when the anchor page ends before the cursor', async () => {
    const first = await firstInvocation();
    // out of time after every page: the resume reads 4..14 before it may checkpoint again
    const jira = fakeJira(site(BASE, BASE));
    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '1:14', outOfTimeAfter: 1 });
    expect(await fieldsStage.run(second.ctx)).toEqual({ done: false, cursor: '2:15', count: 15 });
  });
});

describe('fields stage, a custom field only GET /field lists', () => {
  const team: F = { id: 'customfield_10099', name: 'Team', locked: true };

  it('is looked up by id and recorded with Jira\'s lock state', async () => {
    const jira = fakeJira(site(BASE.slice(0, 3), [...BASE.slice(0, 3), team], { customfield_10099: [team] }));
    const f = fakeCtx(jira.fetch);
    expect(await fieldsStage.run(f.ctx)).toEqual({ done: true, count: 4 });
    expect((await f.ctx.read('fields'))[3]).toMatchObject({ id: 'customfield_10099', isLocked: true, screensCount: 1, clauseNames: ['cf[10099]', 'Team'] });
    expect(f.warnings).toEqual([]);
  });

  it('when the lookup does not return it either, it is recorded from the list with a warning that names it and says its lock state is unknown', async () => {
    const jira = fakeJira(site(BASE.slice(0, 3), [...BASE.slice(0, 3), team], { customfield_10099: [] }));
    const f = fakeCtx(jira.fetch);
    expect(await fieldsStage.run(f.ctx)).toEqual({ done: true, count: 4 });
    expect((await f.ctx.read('fields'))[3]).toMatchObject({ id: 'customfield_10099', isLocked: false, screensCount: null, contextsCount: null, searcherKey: null });
    expect(f.warnings).toEqual([
      'fields: 1 custom field is listed by GET /rest/api/3/field but not returned by field/search: Team (customfield_10099); recorded without its lock state, screen and context counts, so whether Jira locks it is unknown',
    ]);
  });

  it('a 404 on the lookup is a warning too, and a field read before the checkpoint is kept when its lookup fails', async () => {
    const first = await firstInvocation();
    const list = BASE.filter((f) => f.id !== idOf(2));
    // no route for the lookup: the fake answers 404
    const jira = fakeJira(site(BASE, [...list, team]));
    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '1:14' });
    expect(await fieldsStage.run(second.ctx)).toEqual({ done: true, count: 25 });
    expect((await second.ctx.read('fields')).some((f) => f.id === idOf(2))).toBe(true);
    expect(second.warnings[0]).toMatch(/^fields: 404 on \/rest\/api\/3\/field\/search\?type=custom&id=customfield_10099&id=customfield_10202&.*; 2 custom fields could not be looked up by id$/);
    expect(second.warnings[1]).toMatch(/^fields: 1 custom field is listed by GET \/rest\/api\/3\/field but not returned by field\/search: Team \(customfield_10099\)/);
  });
});
