import { describe, expect, it } from 'vitest';
import { emptySnapshot, numericFieldId } from '../src/model/types';
import { memoryKvs } from '../src/store/kvs';
import type { AutomationRef, CrawlStatus } from '../src/model/types';
import { fieldModelOf } from '../src/impact/field-model';
import type { KvsLike } from '../src/store/kvs';
import { CHUNK_BYTES, SnapshotStore, autoIdsKey, autoKey, chunkRecords, recordBytes, runIndexKey, runStatusKey, snapChunkKey } from '../src/store/snapshot-store';

describe('chunkRecords', () => {
  it('keeps every chunk under the byte limit and preserves order', () => {
    const records = Array.from({ length: 500 }, (_, i) => ({ id: `customfield_${10000 + i}`, name: 'x'.repeat(600) }));
    const chunks = chunkRecords(records);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) expect(JSON.stringify(c).length).toBeLessThanOrEqual(CHUNK_BYTES);
    expect(chunks.flat()).toEqual(records);
  });

  it('gives an oversized record its own chunk instead of dropping it', () => {
    const big = { id: 'a', name: 'y'.repeat(200) };
    const chunks = chunkRecords([{ id: 'b', name: '' }, big, { id: 'c', name: '' }], 100);
    expect(chunks.map((c) => c.map((r) => r.id))).toEqual([['b'], ['a'], ['c']]);
  });

  it('answers no chunks for no records', () => {
    expect(chunkRecords([])).toEqual([]);
  });

  it('measures UTF-8 bytes, so CJK-heavy records never overflow a chunk', () => {
    // 300 CJK characters: 300 UTF-16 code units but 900 UTF-8 bytes each; by code units 160 records would fit a chunk
    const name = '配置真相字段'.repeat(50);
    const records = Array.from({ length: 400 }, (_, i) => ({ id: `customfield_${10000 + i}`, name }));
    expect(recordBytes(records[0])).toBe(Buffer.byteLength(JSON.stringify(records[0]), 'utf8') + 1);
    expect(recordBytes(records[0])).toBeGreaterThan(JSON.stringify(records[0]).length + 1);
    const chunks = chunkRecords(records);
    expect(chunks.length).toBeGreaterThan(1);
    for (const c of chunks) {
      expect(Buffer.byteLength(JSON.stringify(c), 'utf8')).toBeLessThanOrEqual(CHUNK_BYTES);
    }
    expect(chunks.flat()).toEqual(records);
    // the code-unit measure would have packed more records than the byte limit allows
    const byCodeUnits = chunkRecords(records, CHUNK_BYTES * 3);
    expect(Buffer.byteLength(JSON.stringify(byCodeUnits[0]), 'utf8')).toBeGreaterThan(CHUNK_BYTES);
  });
});

describe('SnapshotStore', () => {
  it('round-trips an array through chunks and removes stale chunks on rewrite', async () => {
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    const fields = Array.from({ length: 300 }, (_, i) => ({
      id: `customfield_${10000 + i}`,
      name: `Field ${i} ${'z'.repeat(700)}`,
      typeKey: null,
      schemaType: null,
      schemaItems: null,
      searcherKey: null,
      isLocked: false,
      lastUsedType: null,
      lastUsedAt: null,
      screensCount: null,
      contextsCount: null,
      description: null,
      clauseNames: [],
    }));
    const first = await store.writeArray('run1', 'fields', fields);
    expect(first.chunks).toBeGreaterThan(1);
    expect(await store.readArray('run1', 'fields')).toEqual(fields);

    await store.writeArray('run1', 'fields', fields.slice(0, 2));
    expect(await store.readArray('run1', 'fields')).toEqual(fields.slice(0, 2));
    // the second write is generation 2; every key of generation 1 is gone
    expect(kvs.map.has(snapChunkKey('run1', 'fields', 2, 1))).toBe(false);
    expect(kvs.map.has(snapChunkKey('run1', 'fields', 2, 0))).toBe(true);
    expect([...kvs.map.keys()].filter((k) => k.startsWith('ct:snap:run1:fields:g1:'))).toEqual([]);
  });

  it('stores the fieldSchemes stage\'s four arrays and assembles them into the snapshot', async () => {
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    const fieldSchemes = [{ id: '36', name: 'Quillbrook Apps field scheme', description: null, isDefault: false, projectIds: ['10036'], fieldIds: ['customfield_10114'], reportedFieldsCount: 88 }];
    const fieldSchemeItems = [{ schemeId: '36', fieldId: 'customfield_10114', isRequired: true, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true }];
    const workTypes = [{ id: '10015', name: 'Bug', subtask: false }];
    const projectWorkTypes = [{ projectId: '10036', workTypeIds: ['10015'] }];
    await store.writeArray('r1', 'fieldSchemes', fieldSchemes);
    await store.writeArray('r1', 'fieldSchemeItems', fieldSchemeItems);
    await store.writeArray('r1', 'workTypes', workTypes);
    await store.writeArray('r1', 'projectWorkTypes', projectWorkTypes);
    await store.setLatest('r1', '2026-12-20T00:05:00.000Z');
    const snap = await store.readSnapshot();
    expect(snap?.fieldSchemes).toEqual(fieldSchemes);
    expect(snap?.fieldSchemeItems).toEqual(fieldSchemeItems);
    expect(snap?.workTypes).toEqual(workTypes);
    expect(snap?.projectWorkTypes).toEqual(projectWorkTypes);
    expect(await store.deleteRun('r1')).toBe(8);
    expect([...kvs.map.keys()].filter((k) => k.startsWith('ct:snap:r1:'))).toEqual([]);
  });

  it('reads an empty array for a key never written', async () => {
    const store = new SnapshotStore(memoryKvs());
    expect(await store.readArray('run1', 'boards')).toEqual([]);
  });

  it('assembles the latest snapshot from its arrays, status and automation import', async () => {
    const store = new SnapshotStore(memoryKvs());
    expect(await store.readSnapshot()).toBeNull();
    const status = {
      runId: 'r1',
      startedAt: '2026-12-20T00:00:00.000Z',
      finishedAt: '2026-12-20T00:05:00.000Z',
      state: 'done' as const,
      stages: emptySnapshot('r1', '').stages,
      lastEventAt: null,
    };
    status.stages.fields.status = 'done';
    await store.setCurrent(status);
    await store.writeArray('r1', 'projects', [{ id: '1', key: 'APPS', name: 'Apps', typeKey: 'software', simplified: false }]);
    await store.setLatest('r1', '2026-12-20T00:05:00.000Z');
    await store.setAutomation({ importedAt: '2026-12-20T01:00:00.000Z', ruleCount: 2, ruleIds: ['1', '2'], refs: [] });
    const snap = await store.readSnapshot();
    expect(snap?.runId).toBe('r1');
    expect(snap?.asOf).toBe('2026-12-20T00:05:00.000Z');
    expect(snap?.projects.map((p) => p.key)).toEqual(['APPS']);
    expect(snap?.stages.fields.status).toBe('done');
    expect(snap?.automation?.ruleCount).toBe(2);
    expect(snap?.fields).toEqual([]);
  });

  it('keeps the stage metas of the latest snapshot while another run is current, pending or failed', async () => {
    const store = new SnapshotStore(memoryKvs());
    const done: CrawlStatus = {
      runId: 'runA',
      startedAt: '2026-12-20T00:00:00.000Z',
      finishedAt: '2026-12-20T00:05:00.000Z',
      state: 'done',
      stages: emptySnapshot('runA', '').stages,
      lastEventAt: '2026-12-20T00:05:00.000Z',
    };
    done.stages.fieldSchemes.status = 'done';
    done.stages.fieldSchemes.count = 5;
    done.stages.requestTypes.status = 'skipped';
    await store.writeArray('runA', 'projects', [{ id: '10036', key: 'APPS', name: 'Apps', typeKey: 'software', simplified: false }]);
    await store.setCurrent(done);
    await store.setRunStatus(done);
    await store.setLatest('runA', done.finishedAt!);

    // crawl.start writes a pending status for run B
    const pending: CrawlStatus = { runId: 'runB', startedAt: '2026-12-20T01:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot('runB', '').stages, lastEventAt: null };
    await store.setCurrent(pending);
    const during = await store.readSnapshot();
    expect(during?.runId).toBe('runA');
    expect(during?.stages.fieldSchemes).toMatchObject({ status: 'done', count: 5 });
    expect(fieldModelOf(during!)).toBe('fieldSchemes');
    expect(during?.stages.requestTypes.status).toBe('skipped');

    // run B fails: ct:snap:latest still names A, and A still has its stages
    await store.setCurrent({ ...pending, state: 'failed', finishedAt: '2026-12-20T01:02:00.000Z' });
    const after = await store.readSnapshot();
    expect(fieldModelOf(after!)).toBe('fieldSchemes');
    expect(after?.asOf).toBe('2026-12-20T00:05:00.000Z');

    // a run stored before the status key existed still falls back to ct:crawl:current of the same run
    const legacy = new SnapshotStore(memoryKvs());
    await legacy.setCurrent(done);
    await legacy.setLatest('runA', done.finishedAt!);
    expect((await legacy.readSnapshot())?.stages.fieldSchemes.status).toBe('done');
    // and a partial run read by id (no status key yet) takes the current status of that run
    const partial = new SnapshotStore(memoryKvs());
    await partial.setCurrent({ ...pending, stages: { ...pending.stages, projects: { ...pending.stages.projects, status: 'done' } } });
    expect((await partial.readSnapshot('runB'))?.stages.projects.status).toBe('done');
  });

  it('deleteRun removes the status a run finished with', async () => {
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    const st: CrawlStatus = { runId: 'old', startedAt: 'x', finishedAt: 'y', state: 'done', stages: emptySnapshot('old', '').stages, lastEventAt: null };
    await store.writeArray('old', 'projects', [{ id: '1', key: 'A', name: 'A', typeKey: 'software', simplified: false }]);
    await store.setRunStatus(st);
    expect(kvs.map.has(runStatusKey('old'))).toBe(true);
    expect(await store.deleteRun('old')).toBe(3);
    expect(await store.getRunStatus('old')).toBeNull();
    expect([...kvs.map.keys()].filter((k) => k.startsWith('ct:snap:old:'))).toEqual([]);
  });

  it('deleteRunsExcept removes every run but the kept ones, and never ct:snap:latest', async () => {
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    const p = [{ id: '1', key: 'A', name: 'A', typeKey: 'software', simplified: false }];
    for (const run of ['20261220T000000Z-aaaa', '20261220T010000Z-bbbb', '20261220T020000Z-cccc']) await store.writeArray(run, 'projects', p);
    await store.setRunStatus({ runId: '20261220T010000Z-bbbb', startedAt: 'x', finishedAt: 'y', state: 'done', stages: emptySnapshot('b', '').stages, lastEventAt: null });
    await store.setLatest('20261220T020000Z-cccc', '2026-12-20T02:00:00Z');
    const removed = await store.deleteRunsExcept(['20261220T020000Z-cccc']);
    expect(removed.runIds.sort()).toEqual(['20261220T000000Z-aaaa', '20261220T010000Z-bbbb']);
    expect(removed.keys).toBe(2 + 3);
    expect([...kvs.map.keys()].filter((k) => k.startsWith('ct:snap:')).sort()).toEqual([
      'ct:snap:20261220T020000Z-cccc:projects:g1:0',
      'ct:snap:20261220T020000Z-cccc:projects:meta',
      'ct:snap:latest',
    ]);
    expect(await store.deleteRunsExcept(['20261220T020000Z-cccc'])).toEqual({ runIds: [], keys: 0 });
  });

  it('deletes every key of a run and nothing of another', async () => {
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    await store.writeArray('old', 'projects', [{ id: '1', key: 'A', name: 'A', typeKey: 'software', simplified: false }]);
    await store.writeArray('new', 'projects', [{ id: '2', key: 'B', name: 'B', typeKey: 'software', simplified: false }]);
    const removed = await store.deleteRun('old');
    expect(removed).toBe(2);
    expect(await store.readArray('old', 'projects')).toEqual([]);
    expect((await store.readArray('new', 'projects')).map((p) => p.key)).toEqual(['B']);
  });

  it('deletes a run from each array\'s meta even when the key listing lags, and sweeps what the listing still finds', async () => {
    const kvs = memoryKvs();
    const deleted: string[] = [];
    // a KVS whose prefix query is stale: it lists nothing until the second call
    let listCalls = 0;
    const lagging: KvsLike = {
      ...kvs,
      delete: async (k) => {
        deleted.push(k);
        await kvs.delete(k);
      },
      listKeys: async (prefix) => (listCalls++ === 0 ? [] : kvs.listKeys(prefix)),
    };
    const store = new SnapshotStore(lagging);
    const big = Array.from({ length: 400 }, (_, i) => ({ id: `${i}`, key: `K${i}`, name: 'n'.repeat(900), typeKey: 'software', simplified: false }));
    const { chunks } = await store.writeArray('old', 'projects', big);
    expect(chunks).toBeGreaterThan(1);
    await store.writeArray('old', 'boards', []);
    await kvs.set('ct:snap:old:fields:7', ['an orphan chunk no meta names']);
    await kvs.set('ct:snap:keep:projects:meta', { chunks: 0, count: 0 });

    expect(await store.deleteRun('old')).toBe(chunks + 1 + 1);
    // the run's chunks and metas, then its run index entry, last
    expect(deleted).toHaveLength(chunks + 3);
    expect(deleted.at(-1)).toBe(runIndexKey('old'));
    expect([...kvs.map.keys()].filter((k) => k.startsWith('ct:snap:old:'))).toEqual(['ct:snap:old:fields:7']);
    expect(kvs.map.has('ct:snap:keep:projects:meta')).toBe(true);
    // the listing has caught up: the sweep finds the orphan
    expect(await store.deleteRun('old')).toBe(1);
    expect([...kvs.map.keys()].filter((k) => k.startsWith('ct:snap:old:'))).toEqual([]);
  });

  it('reads the chunks of an array, and the arrays of a snapshot, concurrently', async () => {
    const kvs = memoryKvs();
    let inFlight = 0;
    let peak = 0;
    const slow: KvsLike = {
      ...kvs,
      get: async <T,>(k: string) => {
        inFlight += 1;
        peak = Math.max(peak, inFlight);
        await new Promise((r) => setTimeout(r, 2));
        inFlight -= 1;
        return kvs.get<T>(k);
      },
    };
    const store = new SnapshotStore(slow);
    const big = Array.from({ length: 400 }, (_, i) => ({ id: `${i}`, key: `K${i}`, name: 'n'.repeat(900), typeKey: 'software', simplified: false }));
    const { chunks } = await store.writeArray('r1', 'projects', big);
    peak = 0;
    expect(await store.readArray('r1', 'projects')).toEqual(big);
    expect(peak).toBe(chunks);
    await store.setLatest('r1', '2026-12-20T00:05:00.000Z');
    peak = 0;
    const snap = await store.readSnapshot();
    expect(snap?.projects).toHaveLength(400);
    expect(peak).toBeGreaterThan(chunks);
  });
});

describe('automation import storage', () => {
  const ref = (i: number): AutomationRef => ({
    ruleId: `${i}`,
    ruleName: `Rule ${i} ${'r'.repeat(400)}`,
    state: 'ENABLED',
    componentKind: 'condition',
    componentType: 'jira.jql.condition',
    fieldId: `customfield_${10000 + (i % 7)}`,
    form: 'NAME',
    asWritten: 'Severity',
    path: `components[${i}].value.jql`,
    projectIds: ['10000'],
  });

  it('chunks the refs under ct:auto:import:<n>, keeps the summary in ct:auto:import, and round-trips', async () => {
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    const refs = Array.from({ length: 1500 }, (_, i) => ref(i));
    const value = { importedAt: '2026-12-20T01:00:00.000Z', ruleCount: 1500, ruleIds: refs.map((r) => r.ruleId), refs };
    expect(Buffer.byteLength(JSON.stringify(value), 'utf8')).toBeGreaterThan(240 * 1024);
    await store.setAutomation(value);
    // refs chunks are ct:auto:import:g<g>:<n>; the rule ids are ct:auto:import:ids:g<g>:<n>, named by ct:auto:import's
    // `ids` (one meta names both, so they are swapped by one set)
    const chunkKeys = [...kvs.map.keys()].filter((k) => /^ct:auto:import:g\d+:\d/.test(k));
    expect(chunkKeys.length).toBeGreaterThan(1);
    expect(kvs.map.has('ct:auto:import:ids')).toBe(false);
    for (const k of ['ct:auto:import', ...chunkKeys]) expect(Buffer.byteLength(kvs.map.get(k)!, 'utf8')).toBeLessThanOrEqual(CHUNK_BYTES);
    expect(await kvs.get('ct:auto:import')).toMatchObject({ importedAt: value.importedAt, ruleCount: 1500, chunks: chunkKeys.length, refCount: 1500 });
    expect(await store.getAutomation()).toEqual(value);

    // a smaller import replaces it and removes the surplus chunks
    const small = { ...value, ruleCount: 2, ruleIds: ['0', '1'], refs: refs.slice(0, 2) };
    await store.setAutomation(small);
    expect([...kvs.map.keys()].filter((k) => k.startsWith('ct:auto:import:')).sort()).toEqual([autoKey(0, 2), autoIdsKey(0, 2)].sort());
    expect(await store.getAutomation()).toEqual(small);

    await store.setAutomation(null);
    expect([...kvs.map.keys()].filter((k) => k.startsWith('ct:auto:import'))).toEqual([]);
    expect(await store.getAutomation()).toBeNull();
  });

  it('still reads an import stored unchunked by an earlier version', async () => {
    const kvs = memoryKvs();
    const legacy = { importedAt: '2026-12-01T00:00:00.000Z', ruleCount: 1, ruleIds: ['1'], refs: [ref(1)] };
    await kvs.set('ct:auto:import', legacy);
    const store = new SnapshotStore(kvs);
    expect(await store.getAutomation()).toEqual(legacy);
    await store.setAutomation(null);
    expect(kvs.map.has('ct:auto:import')).toBe(false);
  });

  it('the rule ids of a ~7,000-rule export are stored in chunks, never as one value over 240 KiB', async () => {
    const LIMIT = 240 * 1024;
    const inner = memoryKvs();
    const kvs = {
      ...inner,
      map: inner.map,
      get: inner.get.bind(inner),
      delete: inner.delete.bind(inner),
      listKeys: inner.listKeys.bind(inner),
      async set(key: string, value: unknown) {
        if (Buffer.byteLength(JSON.stringify(value), 'utf8') > LIMIT) throw new Error(`value of ${key} is over 240 KiB`);
        await inner.set(key, value);
      },
    } as unknown as ReturnType<typeof memoryKvs>;
    const store = new SnapshotStore(kvs);
    const uuid = (i: number) => `${i.toString(16).padStart(8, '0')}-0000-4000-8000-${'0'.repeat(12)}`;
    const ruleIds = Array.from({ length: 7000 }, (_, i) => uuid(i));
    expect(Buffer.byteLength(JSON.stringify(ruleIds), 'utf8')).toBeGreaterThan(LIMIT);
    const value = { importedAt: '2026-12-21T00:00:00.000Z', ruleCount: 7000, ruleIds, refs: [ref(1)] };
    await store.setAutomation(value);
    for (const v of inner.map.values()) expect(Buffer.byteLength(v, 'utf8')).toBeLessThanOrEqual(CHUNK_BYTES);
    expect(await kvs.get('ct:auto:import')).not.toHaveProperty('ruleIds');
    expect(await kvs.get('ct:auto:import')).toMatchObject({ ids: { count: 7000 } });
    expect(await store.getAutomation()).toEqual(value);
    // a smaller import removes the surplus id chunks; clearing removes every key
    await store.setAutomation({ ...value, ruleCount: 1, ruleIds: ['1'] });
    expect([...inner.map.keys()].filter((k) => k.startsWith('ct:auto:import:ids:'))).toEqual([autoIdsKey(0, 2)]);
    expect((await store.getAutomation())?.ruleIds).toEqual(['1']);
    await store.setAutomation(null);
    expect([...inner.map.keys()].filter((k) => k.startsWith('ct:auto:'))).toEqual([]);
  });

  describe('the import is replaced atomically, ids and refs together', () => {
    const refusingKvs = () => {
      const inner = memoryKvs();
      let failAt = 0;
      let sets = 0;
      const kvs = {
        ...inner,
        map: inner.map,
        get: inner.get.bind(inner),
        delete: inner.delete.bind(inner),
        listKeys: inner.listKeys.bind(inner),
        async set(key: string, value: unknown) {
          sets++;
          if (failAt > 0 && sets === failAt) throw Object.assign(new Error('Too many requests'), { code: 'TOO_MANY_REQUESTS' });
          await inner.set(key, value);
        },
      } as unknown as ReturnType<typeof memoryKvs>;
      return {
        kvs,
        /** refuse the k-th set from now on (0: refuse none) */
        refuse(k: number) {
          failAt = k;
          sets = 0;
        },
        sets: () => sets,
      };
    };
    // A: 300 rules with 3,000 refs over several chunks; B: rules 1..350, with one ref too big for a chunk (stored in parts)
    const big = (i: number, tag: string): AutomationRef => ({ ...ref(i), ruleName: `Rule ${i} ${tag} ${'r'.repeat(400)}` });
    const importA = {
      importedAt: '2026-12-20T01:00:00.000Z',
      ruleCount: 300,
      ruleIds: Array.from({ length: 300 }, (_, i) => `${i + 1}`),
      refs: Array.from({ length: 3000 }, (_, i) => big(i % 300 + 1, 'a')),
    };
    const importB = {
      importedAt: '2026-12-21T01:00:00.000Z',
      ruleCount: 350,
      ruleIds: Array.from({ length: 350 }, (_, i) => `${i + 1}`),
      refs: [...Array.from({ length: 3500 }, (_, i) => big(i % 350 + 1, 'b')), { ...ref(7), ruleName: 'x'.repeat(300_000) }],
    };

    it('a set refused at any point while writing B leaves getAutomation answering A exactly; a retry stores B exactly', async () => {
      const r = refusingKvs();
      const store = new SnapshotStore(r.kvs);
      await store.setAutomation(importA);
      // count the sets a full write of B makes (on a copy), then refuse each one in turn
      const probe = refusingKvs();
      const probeStore = new SnapshotStore(probe.kvs);
      await probeStore.setAutomation(importA);
      probe.refuse(0);
      await probeStore.setAutomation(importB);
      const writes = probe.sets();
      expect(writes).toBeGreaterThan(5);
      for (let k = 1; k <= writes; k++) {
        r.refuse(k);
        await expect(store.setAutomation(importB)).rejects.toThrow('Too many requests');
        r.refuse(0);
        expect(await store.getAutomation()).toEqual(importA);
      }
      await store.setAutomation(importB);
      expect(await store.getAutomation()).toEqual(importB);
      // only B's keys are left (no chunk of A, no separate ids meta)
      const meta = (await r.kvs.get('ct:auto:import')) as { gen: number; ids: { gen: number } };
      const left = [...r.kvs.map.keys()].filter((k) => k.startsWith('ct:auto:import:'));
      expect(left.every((k) => k.startsWith(`ct:auto:import:g${meta.gen}:`) || k.startsWith(`ct:auto:import:ids:g${meta.ids.gen}:`))).toBe(true);
    });

    it('the 50 new rules of B are never listed without their refs when the 3rd chunk write is refused (a reproduced run)', async () => {
      const r = refusingKvs();
      const store = new SnapshotStore(r.kvs);
      await store.setAutomation(importA);
      r.refuse(3);
      await expect(store.setAutomation(importB)).rejects.toThrow();
      r.refuse(0);
      const after = (await store.getAutomation())!;
      expect(after.ruleIds).toHaveLength(300);
      expect(after.refs).toHaveLength(3000);
      expect(after.ruleCount).toBe(300);
    });

    it('an import stored by an earlier version (ids under a separate ct:auto:import:ids meta) is read, replaced atomically, and its keys removed', async () => {
      const r = refusingKvs();
      // the earlier layout: refs gen 1 named by ct:auto:import, ids gen 1 named by ct:auto:import:ids
      await r.kvs.set(autoIdsKey(0, 1), ['1', '2']);
      await r.kvs.set('ct:auto:import:ids', { chunks: 1, count: 2, gen: 1 });
      await r.kvs.set(autoKey(0, 1), [ref(1), ref(2)]);
      await r.kvs.set('ct:auto:import', { importedAt: '2026-12-19T00:00:00.000Z', ruleCount: 2, chunks: 1, refCount: 2, gen: 1 });
      const store = new SnapshotStore(r.kvs);
      const old = { importedAt: '2026-12-19T00:00:00.000Z', ruleCount: 2, ruleIds: ['1', '2'], refs: [ref(1), ref(2)] };
      expect(await store.getAutomation()).toEqual(old);
      r.refuse(2);
      await expect(store.setAutomation(importA)).rejects.toThrow();
      r.refuse(0);
      expect(await store.getAutomation()).toEqual(old);
      await store.setAutomation(importA);
      expect(await store.getAutomation()).toEqual(importA);
      expect(r.kvs.map.has('ct:auto:import:ids')).toBe(false);
      expect(r.kvs.map.has(autoIdsKey(0, 1))).toBe(false);
      expect(r.kvs.map.has(autoKey(0, 1))).toBe(false);
      await store.setAutomation(null);
      expect([...r.kvs.map.keys()].filter((k) => k.startsWith('ct:auto:'))).toEqual([]);
    });
  });

  it('an empty refs list stores no chunk and reads back empty', async () => {
    const store = new SnapshotStore(memoryKvs());
    await store.setAutomation({ importedAt: 'x', ruleCount: 0, ruleIds: [], refs: [] });
    expect(await store.getAutomation()).toEqual({ importedAt: 'x', ruleCount: 0, ruleIds: [], refs: [] });
  });
});

describe('numericFieldId', () => {
  it('extracts the number of a custom field id and refuses anything else', () => {
    expect(numericFieldId('customfield_10023')).toBe('10023');
    expect(numericFieldId('summary')).toBeNull();
    expect(numericFieldId('customfield_')).toBeNull();
  });
});
