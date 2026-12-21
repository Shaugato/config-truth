// What opening one field costs in Forge storage reads on a large field-schemes site. Forge allows an installation
// 4,000 KVS read units a minute (one unit per 10 KB read). The field list of a site with thousands of custom fields
// takes several fields.list calls, and each re-reads every array of the list, so the Field page must not ask for it:
// its own row of the list comes with field.options. The page is rendered in jsdom over the real resolver methods and a
// KVS that counts what each get() reads.
//
// jsdom is not a dependency of this app; the workspace's qa/integration package has it. It is loaded by path at run time,
// and the suite is skipped where that package is not installed.
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { beforeAll, describe, expect, it } from 'vitest';
import type { MethodName } from '../../src/api';
import { STAGE_OUTPUTS } from '../../src/model/types';
import type { Snapshot } from '../../src/model/types';
import { buildResolverMethods } from '../../src/resolver';
import type { ResolverDeps } from '../../src/resolver';
import { memoryKvs } from '../../src/store/kvs';
import type { KvsLike } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';
import type { ArrayKey } from '../../src/store/snapshot-store';
import { FX_FIELD, fixtureSnapshot } from '../../ui/src/fixture-snapshot';
import { wholeFieldsList } from '../../ui/src/hooks';
import type { Transport } from '../../ui/src/transport';

const JSDOM_PATH = fileURLToPath(new URL('../../../../qa/integration/node_modules/jsdom/lib/api.js', import.meta.url));
const HAS_JSDOM = existsSync(JSDOM_PATH);

/** Forge's KVS read quota per installation and minute, in read units (one unit per started 10 KB of a value read). */
const READ_UNITS_PER_MINUTE = 4000;

type ReactMod = typeof import('react');
type ClientMod = typeof import('react-dom/client');
let React: ReactMod;
let client: ClientMod;
let win: Window & typeof globalThis;

beforeAll(async () => {
  if (!HAS_JSDOM) return;
  const { JSDOM } = createRequire(import.meta.url)(JSDOM_PATH) as { JSDOM: new (html: string, o: { url: string }) => { window: Window & typeof globalThis } };
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
  win = dom.window;
  const globals: Record<string, unknown> = { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node, Event: win.Event, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  React = await import('react');
  client = await import('react-dom/client');
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * The fixture site plus `extra` custom fields and `schemes` field schemes, each holding two fields in five of the extra
 * ones (as on a site with many team schemes).
 */
function largeSite(extra: number, schemes: number): Snapshot {
  const snap = fixtureSnapshot();
  const base = snap.fields.find((f) => f.id === FX_FIELD.severity);
  if (!base) throw new Error('no Severity');
  const names = ['Customer impact', 'Affected service', 'Root cause category', 'Escalation owner team', 'Vendor ticket reference', 'Planned outage window'];
  const ids: string[] = [];
  for (let i = 0; i < extra; i++) {
    const num = 30000 + i;
    const name = `${names[i % names.length]} ${Math.floor(i / names.length) + 1}`;
    ids.push(`customfield_${num}`);
    snap.fields.push({ ...base, id: `customfield_${num}`, name, clauseNames: [name, `cf[${num}]`], isLocked: false });
  }
  for (let s = 0; s < schemes; s++) {
    const id = String(700 + s);
    const held = ids.filter((_, i) => (i + s) % 5 < 2);
    snap.fieldSchemes.push({ id, name: `Team ${s + 1} field scheme`, description: null, isDefault: false, projectIds: [], fieldIds: held, reportedFieldsCount: held.length });
    for (const f of held) snap.fieldSchemeItems.push({ schemeId: id, fieldId: f, isRequired: false, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true });
  }
  return snap;
}

async function meteredMethods(snap: Snapshot) {
  const inner = memoryKvs();
  const meter = { units: 0, bytes: 0 };
  const kvs: KvsLike = {
    ...inner,
    async get<T>(key: string) {
      const raw = inner.map.get(key);
      if (raw !== undefined) {
        const b = Buffer.byteLength(raw, 'utf8');
        meter.bytes += b;
        meter.units += Math.max(1, Math.ceil(b / 10240));
      }
      return inner.get<T>(key);
    },
  };
  const store = new SnapshotStore(kvs);
  for (const key of Object.values(STAGE_OUTPUTS).flat() as ArrayKey[]) await store.writeArray(snap.runId, key, snap[key] as never);
  await store.setRunStatus({ runId: snap.runId, startedAt: snap.asOf, finishedAt: snap.asOf, state: 'done', stages: snap.stages, lastEventAt: snap.asOf });
  await store.setLatest(snap.runId, snap.asOf);
  const deps: ResolverDeps = {
    store,
    // Jira: the live description read and the value count answer 404 (no Jira here); neither reads the store
    fetch: async () => ({ status: 404, headers: { get: () => null }, text: async () => '{}' }),
    enqueueCrawl: async () => {},
    appInfo: () => ({ appVersion: null, environment: null }),
    now: () => new Date('2026-12-21T00:00:00.000Z'),
    baseUrl: async () => null,
  };
  return { meter, methods: buildResolverMethods(deps) };
}

describe.skipIf(!HAS_JSDOM)('opening one field on a large field-schemes site stays inside Forge\u2019s KVS read quota', () => {
  it('7,000 custom fields and 30 field schemes: the field list takes several pages, and the Field page reads none of them', async () => {
    const snap = largeSite(7000, 30);
    const { meter, methods } = await meteredMethods(snap);
    const calls: MethodName[] = [];
    const transport: Transport = {
      kind: 'fixture',
      async start() {},
      async invoke(method, payload) {
        calls.push(method);
        return (methods[method] as (p: unknown) => Promise<never>)(payload);
      },
      async open() {},
    };

    // the whole list (as the Fields page reads it) takes more than one page here
    meter.units = 0;
    const whole = await wholeFieldsList(transport);
    expect(whole.ok).toBe(true);
    expect(calls.filter((c) => c === 'fields.list').length).toBeGreaterThan(1);
    const listUnits = meter.units;

    calls.length = 0;
    meter.units = 0;
    const { FieldPage } = await import('../../ui/src/pages/Field');
    const el = win.document.createElement('div');
    win.document.body.appendChild(el);
    const root = client.createRoot(el);
    await React.act(async () => root.render(React.createElement(FieldPage, { transport, fieldId: FX_FIELD.severity, fieldName: 'Severity', baseUrl: null, onBack: () => {} })));
    const end = Date.now() + 60000;
    while (!(el.querySelector('.headline')?.textContent ?? '').startsWith('Deleting')) {
      if (Date.now() > end) throw new Error(`no Delete report: ${el.textContent ?? ''}`);
      await React.act(async () => sleep(50));
    }
    const fieldUnits = meter.units;
    await React.act(async () => root.unmount());
    el.remove();

    expect(calls).not.toContain('fields.list');
    expect(calls.filter((c) => c === 'field.options')).toHaveLength(1);
    expect(calls.filter((c) => c === 'field.impact')).toHaveLength(1);
    // one field.options read and one whole read for the Delete report: within the minute's quota, where the whole list
    // on top of them (what the page read before) is not
    expect(fieldUnits).toBeLessThan(READ_UNITS_PER_MINUTE);
    expect(listUnits + fieldUnits).toBeGreaterThan(READ_UNITS_PER_MINUTE);
  }, 180000);
});
