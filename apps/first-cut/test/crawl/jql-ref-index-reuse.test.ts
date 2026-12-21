// The field-name index JQL references are matched against (jql-refs.ts jqlRefIndex) is built once per stage invocation,
// not once per JQL text. Building it walks every custom field, so rebuilding it for every saved filter and every quick
// filter made the CPU time of the filters and boards stages grow as (JQL texts) x (custom fields), and that work runs
// after the stage's time-budget check. These tests count how many times the stages visit an entry of the fields list:
// the count must not depend on how many filters or quick filters there are.
import { describe, expect, it } from 'vitest';
import { boardsStage } from '../../src/crawl/boards';
import { filtersStage, parseFilter } from '../../src/crawl/filters';
import { findJqlFieldRefs, findJqlFieldRefsWith, jqlRefIndex } from '../../src/crawl/jql-refs';
import type { JqlNamedField } from '../../src/crawl/jql-refs';
import type { ArrayKey, StageContext } from '../../src/crawl/stage';
import type { FieldRec, Snapshot } from '../../src/model/types';
import { FILTERS_RAW } from '../fixtures/jira/filters-boards';
import { FIELDS, SYSTEM_FIELDS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import type { FakeCtx } from './fake-ctx';
import { fakeJira } from './fake-jira';

const FILTER_PATH = '/rest/api/3/filter/search?expand=jql,sharePermissions,subscriptions,favouritedCount&overrideSharePermissions=true&orderBy=id';

/** The fixture fields plus `extra` invented ones ("Field 20000", ...), so that a per-text rebuild would be costly. */
function manyFields(extra: number): FieldRec[] {
  const base = FIELDS[0]!;
  const out = [...FIELDS];
  for (let i = 0; i < extra; i++) {
    const n = 20000 + i;
    out.push({ ...base, id: `customfield_${n}`, name: `Field ${n}`, clauseNames: [`cf[${n}]`, `Field ${n}`] });
  }
  return out;
}

/** The fields list behind a proxy that counts every read of one of its entries. */
function counted(fields: FieldRec[]): { list: FieldRec[]; visits: () => number } {
  let visits = 0;
  const list = new Proxy(fields, {
    get(target, prop, receiver) {
      if (typeof prop === 'string' && /^\d+$/.test(prop)) visits += 1;
      return Reflect.get(target, prop, receiver);
    },
  });
  return { list, visits: () => visits };
}

/** The stage context with `fields` read through the counting proxy (the store itself holds plain JSON). */
function withCountedFields(f: FakeCtx, list: FieldRec[]): StageContext {
  const read = <K extends ArrayKey>(key: K): Promise<Snapshot[K]> => (key === 'fields' ? Promise.resolve(list as Snapshot[K]) : f.ctx.read(key));
  return { ...f.ctx, read };
}

function filterRaw(i: number): unknown {
  const id = 30000 + i;
  return { id: String(id), name: `Release check ${i}`, jql: `project = APPS AND "Field ${20000 + (i % 50)}" = x AND Severity = Critical ORDER BY created`, sharePermissions: [], subscriptions: [], favouritedCount: 0 };
}

async function filtersRun(filterCount: number): Promise<{ visits: number; refs: number }> {
  const fields = manyFields(400);
  const jira = fakeJira([{ path: FILTER_PATH, paged: { items: Array.from({ length: filterCount }, (_, i) => filterRaw(i)), style: 'offset', pageSize: 100 } }]);
  const f = fakeCtx(jira.fetch);
  await seed(f, 'systemFields', SYSTEM_FIELDS);
  const c = counted(fields);
  expect(await filtersStage.run(withCountedFields(f, c.list))).toEqual({ done: true, count: filterCount });
  return { visits: c.visits(), refs: (await f.ctx.read('jqlFieldRefs')).length };
}

const BOARD_CONFIG = {
  id: 7,
  name: 'Apps board',
  type: 'kanban',
  location: { type: 'project', key: 'DEV', id: '10000' },
  filter: { id: '10010' },
  subQuery: { query: 'Severity is not EMPTY' },
  ranking: { rankCustomFieldId: 10019 },
};

async function boardsRun(quickFilterCount: number): Promise<{ visits: number; refs: number }> {
  const fields = manyFields(400);
  const quick = Array.from({ length: quickFilterCount }, (_, i) => ({ id: 500 + i, boardId: 7, name: `Quick ${i}`, jql: `"Field ${20000 + (i % 50)}" is EMPTY AND Severity = Critical` }));
  const jira = fakeJira([
    { path: '/rest/agile/1.0/board?includePrivate=true', paged: { items: [{ id: 7, name: 'Apps board', type: 'kanban', location: { projectKey: 'DEV', projectId: 10000 } }], style: 'offsetNoTotal', pageSize: 50 } },
    { path: '/rest/agile/1.0/board/7/configuration', body: BOARD_CONFIG },
    { path: '/rest/agile/1.0/board/7/quickfilter', paged: { items: quick, style: 'offsetNoTotal', pageSize: 50 } },
    { path: '/rest/agile/1.0/board/7/project', paged: { items: [{ id: '10000', key: 'DEV' }], style: 'offsetNoTotal', pageSize: 50 } },
  ]);
  const f = fakeCtx(jira.fetch);
  await seed(f, 'systemFields', SYSTEM_FIELDS);
  await seed(f, 'filters', FILTERS_RAW.map((r) => parseFilter(r)!));
  await seed(f, 'jqlFieldRefs', []);
  const c = counted(fields);
  expect(await boardsStage.run(withCountedFields(f, c.list))).toEqual({ done: true, count: 1 });
  return { visits: c.visits(), refs: (await f.ctx.read('jqlFieldRefs')).length };
}

describe('the JQL field-name index is built once per stage invocation', () => {
  it('filters stage: reading 120 filters visits the fields list as often as reading 3', async () => {
    const few = await filtersRun(3);
    const many = await filtersRun(120);
    // two rows per filter: "Field N" and Severity
    expect(few.refs).toBe(6);
    expect(many.refs).toBe(240);
    expect(many.visits).toBe(few.visits);
  });

  it('boards stage: a board with 120 quick filters visits the fields list as often as one with 3', async () => {
    const few = await boardsRun(3);
    const many = await boardsRun(120);
    // two rows per quick filter, one for the sub-filter (Severity)
    expect(few.refs).toBe(7);
    expect(many.refs).toBe(241);
    expect(many.visits).toBe(few.visits);
  });

  it('findJqlFieldRefsWith on one reused index gives the rows findJqlFieldRefs gives for each text', () => {
    const unlisted: JqlNamedField = { id: 'customfield_10200', name: 'Release train', clauseNames: [], searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:multiselectsearcher' };
    const fields: JqlNamedField[] = [...manyFields(20), unlisted];
    const index = jqlRefIndex(fields, SYSTEM_FIELDS);
    const texts = [
      'Severity = Critical AND cf[10001] is not EMPTY ORDER BY "Field 20003" DESC',
      '"Release train" = Q1 ORDER BY Release\\ train ASC',
      'project = DEV AND filter = 10010 AND "Field 20019"[Number] > 3',
      'customfield_20002 is EMPTY OR "Story Points" > 5',
      'summary ~ severity',
      '',
    ];
    // twice over, so a call cannot leave state in the index that changes a later call
    for (const jql of [...texts, ...texts]) expect(findJqlFieldRefsWith(jql, index)).toEqual(findJqlFieldRefs(jql, fields, SYSTEM_FIELDS));
    expect(findJqlFieldRefsWith(texts[1]!, index).map((r) => r.fieldId)).toEqual(['customfield_10200', 'customfield_10200']);
  });
});
