// The page's join of the fields.list pages (ui/src/hooks.ts wholeFieldsList): fields.list answers one page at a time
// so no answer passes Forge's 5 MB invoke answer limit, and the page asks for every page and joins them.
import { describe, expect, it } from 'vitest';
import type { Answer, AnswerOf, FieldSummary, MethodName, PayloadOf } from '../../src/api';
import { fieldSummaries } from '../../src/impact/engine';
import { fixtureSnapshot } from '../../ui/src/fixture-snapshot';
import { invokeWhole, wholeFieldsList } from '../../ui/src/hooks';

const FIELDS: FieldSummary[] = fieldSummaries(fixtureSnapshot());

/** A transport whose fields.list answers pages of `size` fields; `asOfAt` names the snapshot each call reads. */
function paged(size: number, asOfAt: (call: number) => string = () => 'A', next: (offset: number) => number | undefined = (o) => (o + size < FIELDS.length ? o + size : undefined)) {
  const calls: unknown[] = [];
  return {
    calls,
    async invoke<M extends MethodName>(method: M, payload: PayloadOf<M>): Promise<Answer<AnswerOf<M>>> {
      calls.push(payload);
      if (method !== 'fields.list') throw new Error(`unexpected ${method}`);
      const offset = (payload as { offset?: number }).offset ?? 0;
      const page = FIELDS.slice(offset, offset + size);
      const n = next(offset);
      const value: AnswerOf<'fields.list'> = {
        asOf: asOfAt(calls.length),
        fields: page,
        idleSchemeUse: page[0] ? { [page[0].field.id]: 'none' } : {},
        unseenSchemeUseOfUsedFields: {},
        total: FIELDS.length,
        ...(n !== undefined ? { nextOffset: n } : {}),
      };
      return { ok: true, value } as Answer<AnswerOf<M>>;
    },
  };
}

describe('wholeFieldsList: the fields.list pages joined', () => {
  it('joins every page in order, with the maps of every page', async () => {
    const t = paged(2);
    const a = await wholeFieldsList(t);
    if (!a.ok) throw new Error(a.error.code);
    expect(a.value.fields).toEqual(FIELDS);
    expect(a.value.total).toBe(FIELDS.length);
    expect(a.value.nextOffset).toBeUndefined();
    expect(Object.keys(a.value.idleSchemeUse ?? {})).toHaveLength(Math.ceil(FIELDS.length / 2));
    expect(t.calls).toEqual([{}, ...Array.from({ length: Math.ceil(FIELDS.length / 2) - 1 }, (_, i) => ({ offset: (i + 1) * 2 }))]);
  });

  it('a crawl that replaced the snapshot between pages starts the list again; when it keeps changing the answer is SNAPSHOT_CHANGED', async () => {
    // the second call reads a new snapshot: the list starts again and every later call reads that one
    const once = paged(2, (call) => (call === 1 ? 'A' : 'B'));
    const a = await wholeFieldsList(once);
    if (!a.ok) throw new Error(a.error.code);
    expect(a.value.asOf).toBe('B');
    expect(a.value.fields).toEqual(FIELDS);

    const always = paged(2, (call) => `run ${call}`);
    const b = await wholeFieldsList(always);
    expect(b.ok).toBe(false);
    if (!b.ok) expect(b.error.code).toBe('SNAPSHOT_CHANGED');
  });

  it('a next offset that does not move forward is BAD_ANSWER, never an endless list', async () => {
    const stuck = paged(2, () => 'A', () => 0);
    const a = await wholeFieldsList(stuck);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.error.code).toBe('BAD_ANSWER');
    expect(stuck.calls.length).toBe(1);
  });

  it('a failed page fails the list; every other method is one call', async () => {
    let n = 0;
    const failing = {
      async invoke<M extends MethodName>(method: M, payload: PayloadOf<M>): Promise<Answer<AnswerOf<M>>> {
        n += 1;
        if (n === 2) return { ok: false, error: { code: 'STORAGE_BUSY', message: 'Busy.' } };
        return paged(2).invoke(method, payload);
      },
    };
    const a = await wholeFieldsList(failing);
    expect(a.ok).toBe(false);
    if (!a.ok) expect(a.error.code).toBe('STORAGE_BUSY');

    const calls: string[] = [];
    const one = await invokeWhole({ invoke: async (m) => (calls.push(m), { ok: true, value: { current: null, live: false, latestRunId: null, latestAsOf: null } } as never) }, 'crawl.status', {});
    expect(one.ok).toBe(true);
    expect(calls).toEqual(['crawl.status']);
  });
});
