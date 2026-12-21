// A field with many project-scoped contexts: the mapping calls send the context ids in batches. Jira refuses more than
// 100 contextId parameters on projectmapping (400) and answers 414 to a URL of about 600 ids (a read-only probe on the
// test site, 21 Dec 2026); the fake below answers the same way, so an unbatched call would lose the field's mappings
// (over 100) or fail the whole stage (about 600).
import { describe, expect, it } from 'vitest';
import { CONTEXT_IDS_PER_CALL, contextsStage } from '../../src/crawl/contexts';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { FieldRec } from '../../src/model/types';
import { FIELDS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';

const FIELD: FieldRec = { ...FIELDS[0]!, id: 'customfield_10500', name: 'Customer team' };
const URL_LIMIT = 9_000;

function response(status: number, body: unknown): JiraResponse {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return { status, headers: { get: () => null }, text: async () => text };
}

/** One project-scoped, work-type-scoped context per project: context 20000+i maps to project 30000+i, work type 10001. */
function siteWith(contextCount: number): { fetch: JiraFetch; calls: string[] } {
  const calls: string[] = [];
  const contexts = Array.from({ length: contextCount }, (_, i) => ({ id: String(20000 + i), name: `Team context ${i + 1}`, isGlobalContext: false, isAnyIssueType: false }));
  const fetch: JiraFetch = async (path) => {
    calls.push(path);
    if (path.length > URL_LIMIT) return response(414, '<html><body>Request-URI Too Long</body></html>');
    const u = new URL(path, 'https://fake.invalid');
    const startAt = Number(u.searchParams.get('startAt') ?? 0);
    const max = Math.min(Number(u.searchParams.get('maxResults') ?? 50), 50);
    const page = (items: readonly unknown[]) => {
      const values = items.slice(startAt, startAt + max);
      return response(200, { startAt, maxResults: max, total: items.length, isLast: startAt + values.length >= items.length, values });
    };
    const ids = u.searchParams.getAll('contextId');
    if (u.pathname === `/rest/api/3/field/${FIELD.id}/context`) return page(contexts);
    if (u.pathname.endsWith('/context/projectmapping')) {
      if (ids.length > 100) return response(400, { errorMessages: ["The number of contextId parameters can't be more than 100."] });
      return page(ids.map((id) => ({ contextId: id, projectId: String(Number(id) + 10000) })));
    }
    if (u.pathname.endsWith('/context/issuetypemapping')) return page(ids.map((id) => ({ contextId: id, issueTypeId: '10001' })));
    return response(404, { errorMessages: [`no fixture for ${path}`] });
  };
  return { fetch, calls };
}

describe('contexts stage: mapping calls in batches of context ids', () => {
  for (const count of [120, 600]) {
    it(`maps all ${count} project-scoped contexts of one field, at most ${CONTEXT_IDS_PER_CALL} ids per call, with no warning`, async () => {
      const jira = siteWith(count);
      const f = fakeCtx(jira.fetch);
      await seed(f, 'fields', [FIELD]);
      expect(await contextsStage.run(f.ctx)).toEqual({ done: true, count });
      const stored = await f.ctx.read('contexts');
      expect(stored).toHaveLength(count);
      expect(stored.every((c) => c.projectIds.length === 1 && c.projectIds[0] === String(Number(c.id) + 10000))).toBe(true);
      expect(stored.every((c) => c.issueTypeIds.length === 1 && c.issueTypeIds[0] === '10001')).toBe(true);
      expect(f.warnings).toEqual([]);
      const mappingCalls = jira.calls.filter((c) => c.includes('mapping'));
      for (const c of mappingCalls) expect(new URL(c, 'https://fake.invalid').searchParams.getAll('contextId').length).toBeLessThanOrEqual(CONTEXT_IDS_PER_CALL);
      const batches = Math.ceil(count / CONTEXT_IDS_PER_CALL);
      expect(jira.calls.filter((c) => c.includes('/projectmapping?') && c.includes('startAt=0'))).toHaveLength(batches);
      expect(jira.calls.filter((c) => c.includes('/issuetypemapping?') && c.includes('startAt=0'))).toHaveLength(batches);
    });
  }

  it('warns for the field when one batch is refused, and keeps the mappings the other batches read', async () => {
    const base = siteWith(120);
    const fetch: JiraFetch = async (path, init) => (path.includes('/projectmapping?') && path.includes('contextId=20100')
      ? response(400, { errorMessages: ['refused'] })
      : base.fetch(path, init));
    const f = fakeCtx(fetch);
    await seed(f, 'fields', [FIELD]);
    await contextsStage.run(f.ctx);
    const stored = await f.ctx.read('contexts');
    expect(stored.filter((c) => c.projectIds.length > 0)).toHaveLength(100);
    expect(f.warnings).toEqual([`contexts: 400 on the project mapping of ${FIELD.id}; its contexts could not be read`]);
  });
});
