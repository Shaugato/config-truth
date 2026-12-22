import { describe, expect, it, vi } from 'vitest';
import { wasSkipped } from '../../src/crawl/consumer';
import { DEFAULT_SCHEME_ID, DEFAULT_SCHEME_NAME, FIELD_SCHEMES_PROBE_PATH, NOT_USED_WARNING, fieldConfigsStage } from '../../src/crawl/field-configs';
import { emptySnapshot } from '../../src/model/types';
import type { StageMeta } from '../../src/model/types';
import {
  DEFAULT_CONFIG_FIELDS_RAW,
  DEV_CONFIG_FIELDS_RAW,
  FIELD_CONFIGS_RAW,
  FIELD_CONFIG_SCHEMES_RAW,
  FIELD_CONFIG_SCHEME_MAPPING_RAW,
  FIELD_CONFIG_SCHEME_PROJECTS_RAW,
} from '../fixtures/jira/field-configs';
import { PROJECTS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const routes: Route[] = [
  { path: '/rest/api/3/fieldconfiguration', paged: { items: FIELD_CONFIGS_RAW, style: 'offset', pageSize: 1 } },
  { path: '/rest/api/3/fieldconfiguration/10000/fields', paged: { items: DEFAULT_CONFIG_FIELDS_RAW, style: 'offset', pageSize: 2 } },
  { path: '/rest/api/3/fieldconfiguration/10100/fields', paged: { items: DEV_CONFIG_FIELDS_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/fieldconfigurationscheme', paged: { items: FIELD_CONFIG_SCHEMES_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/fieldconfigurationscheme/mapping', paged: { items: FIELD_CONFIG_SCHEME_MAPPING_RAW, style: 'offset', pageSize: 2 } },
  { path: '/rest/api/3/fieldconfigurationscheme/project?projectId=10000&projectId=10001&projectId=10002', paged: { items: FIELD_CONFIG_SCHEME_PROJECTS_RAW, style: 'offset', pageSize: 50 } },
];

describe('fieldConfigs stage', () => {
  it('writes configurations, the hidden/required custom field items and the schemes with their projects', async () => {
    const jira = fakeJira(routes);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    expect(await fieldConfigsStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    expect(await f.ctx.read('fieldConfigs')).toEqual([
      { id: '10000', name: 'Default Field Configuration', isDefault: true },
      { id: '10100', name: 'DEV Field Configuration', isDefault: false },
    ]);
    expect(await f.ctx.read('fieldConfigItems')).toEqual([
      { configId: '10100', fieldId: 'customfield_10001', isHidden: false, isRequired: true, renderer: 'frother-control-renderer' },
      { configId: '10100', fieldId: 'customfield_10003', isHidden: true, isRequired: false, renderer: null },
    ]);
    expect(await f.ctx.read('fieldConfigSchemes')).toEqual([
      { id: '10000', name: 'DEV Field Configuration Scheme', projectIds: ['10000'], configIds: ['10000', '10100'] },
      { id: '10001', name: 'Unassigned Field Configuration Scheme', projectIds: [], configIds: ['10100'] },
      { id: DEFAULT_SCHEME_ID, name: DEFAULT_SCHEME_NAME, projectIds: ['10001', '10002'], configIds: ['10000'] },
    ]);
    expect(jira.calls.filter((c) => c.startsWith('/rest/api/3/fieldconfiguration?'))).toHaveLength(2);
    // five items served two a page, each page after the first overlapping the one before by one (pageOffsetOverlapping)
    expect(jira.calls.filter((c) => c.includes('/10000/fields'))).toHaveLength(4);
    expect(jira.calls.filter((c) => c.includes('scheme/mapping'))).toHaveLength(2);
    expect(f.warnings).toEqual([]);
  });

  it('first probes the field-schemes list with the experimental header; a 404 there means today\'s legacy reads', async () => {
    const jira = fakeJira([{ path: FIELD_SCHEMES_PROBE_PATH, status: 404 }, ...routes]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    expect(await fieldConfigsStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    expect(jira.calls[0]).toBe('/rest/api/3/config/fieldschemes?maxResults=1');
    expect(jira.headers[0]?.['X-ExperimentalApi']).toBe('opt-in');
    expect(await f.ctx.read('fieldConfigSchemes')).toHaveLength(3);
    expect(f.warnings).toEqual([]);
  });

  it.each([401, 403])('a %i on the probe also runs the legacy reads (they decide the outcome)', async (status) => {
    const jira = fakeJira([{ path: FIELD_SCHEMES_PROBE_PATH, status }, ...routes]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    expect(await fieldConfigsStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    expect(await f.ctx.read('fieldConfigItems')).toHaveLength(2);
  });

  it('on a field-schemes site (probe 200) writes empty arrays, says the stage is not used, reads nothing else, and shows as skipped', async () => {
    const jira = fakeJira([{ path: FIELD_SCHEMES_PROBE_PATH, body: { maxResults: 1, startAt: 0, total: 5, isLast: false, values: [{ id: 1, name: 'Default Field Scheme', isDefault: true }] } }, ...routes]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fieldConfigs', [{ id: 'stale', name: 'from an earlier write', isDefault: false }]);
    expect(await fieldConfigsStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    for (const key of ['fieldConfigs', 'fieldConfigItems', 'fieldConfigSchemes'] as const) expect(await f.ctx.read(key)).toEqual([]);
    expect(jira.calls).toEqual(['/rest/api/3/config/fieldschemes?maxResults=1']);
    expect(f.warnings).toEqual([NOT_USED_WARNING]);
    expect(NOT_USED_WARNING).toBe(
      "fieldConfigs: not used on this site; it runs Jira's field schemes (read by fieldSchemes), which replace field configurations, so the app does not read field configurations here",
    );
    const meta = { ...emptySnapshot('r', '').stages.fieldConfigs, warnings: f.warnings };
    expect(wasSkipped('fieldConfigs', meta)).toBe(true);
    expect(wasSkipped('fieldConfigs', { ...meta, count: 2 })).toBe(false);
  });

  it('the "not used" warning claims nothing the stage did not read: no word on which projects have a field configuration scheme, or on what the legacy reads answer', () => {
    // the stage makes no legacy call on a field-schemes site, so the warning may only say why it reads none
    expect(NOT_USED_WARNING).not.toMatch(/stale|no project|answer/);
    expect(NOT_USED_WARNING).toMatch(/^fieldConfigs: not used on this site; /);
  });

  it.each([400, 405, 410])('a %i on the probe is logged and the legacy configurations are read', async (status) => {
    const jira = fakeJira([{ path: FIELD_SCHEMES_PROBE_PATH, status }, ...routes]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    expect(await fieldConfigsStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    expect(await f.ctx.read('fieldConfigSchemes')).toHaveLength(3);
    expect(f.logs).toContain(`fieldConfigs: ${status} on ${FIELD_SCHEMES_PROBE_PATH}; reading the legacy field configurations`);
    expect(f.warnings).toEqual([]);
  });

  it('a 5xx on the probe, after its retries, fails the stage: it says nothing about the model, so no legacy read is made', async () => {
    vi.useFakeTimers();
    try {
      const jira = fakeJira([{ path: FIELD_SCHEMES_PROBE_PATH, status: 503 }, ...routes]);
      const f = fakeCtx(jira.fetch);
      await seed(f, 'projects', PROJECTS);
      const run = fieldConfigsStage.run(f.ctx).then(
        () => null,
        (e: unknown) => e,
      );
      await vi.runAllTimersAsync();
      expect(await run).toMatchObject({ status: 503 });
      expect(jira.calls.filter((c) => c === FIELD_SCHEMES_PROBE_PATH)).toHaveLength(5);
      expect(jira.calls.filter((c) => c !== FIELD_SCHEMES_PROBE_PATH)).toEqual([]);
      expect(f.logs).not.toContain(`fieldConfigs: 503 on ${FIELD_SCHEMES_PROBE_PATH}; reading the legacy field configurations`);
    } finally {
      vi.useRealTimers();
    }
  });

  it('follows the fieldSchemes stage\'s outcome where the consumer hands it over, and probes only when it does not tell', async () => {
    const stagesWith = (meta: Partial<StageMeta>) => {
      const stages = emptySnapshot('r', '').stages;
      stages.fieldSchemes = { ...stages.fieldSchemes, ...meta };
      return stages;
    };
    // done: field schemes, so nothing legacy is read, not even the probe (whatever it would answer)
    const fsSite = fakeJira([{ path: FIELD_SCHEMES_PROBE_PATH, status: 400 }, ...routes]);
    const a = fakeCtx(fsSite.fetch, { stages: stagesWith({ status: 'done', count: 3 }) });
    await seed(a, 'projects', PROJECTS);
    expect(await fieldConfigsStage.run(a.ctx)).toEqual({ done: true, count: 0 });
    expect(a.warnings).toEqual([NOT_USED_WARNING]);
    expect(fsSite.calls).toEqual([]);
    expect(await a.ctx.read('fieldConfigs')).toEqual([]);

    // skipped on a 404: field configurations, read without a probe (even though the probe would now say 200)
    const legacy = fakeJira([{ path: FIELD_SCHEMES_PROBE_PATH, body: { values: [] } }, ...routes]);
    const b = fakeCtx(legacy.fetch, { stages: stagesWith({ status: 'skipped', warnings: ['fieldSchemes: 404 on first call /rest/api/3/config/fieldschemes; this site still uses field configurations (read by fieldConfigs)'] }) });
    await seed(b, 'projects', PROJECTS);
    expect(await fieldConfigsStage.run(b.ctx)).toEqual({ done: true, count: 2 });
    expect(legacy.calls.some((c) => c.startsWith('/rest/api/3/config/fieldschemes'))).toBe(false);

    // failed or refused: the probe decides (here 200 listing the default scheme, so field schemes)
    for (const meta of [{ status: 'failed' as const, error: 'JiraHttpError: Jira answered 500' }, { status: 'skipped' as const, warnings: ['fieldSchemes: 403 on first call /rest/api/3/config/fieldschemes; x'] }]) {
      const probed = fakeJira([{ path: FIELD_SCHEMES_PROBE_PATH, body: { values: [{ id: 1, name: 'Default Field Scheme', isDefault: true }] } }, ...routes]);
      const c = fakeCtx(probed.fetch, { stages: stagesWith(meta) });
      await seed(c, 'projects', PROJECTS);
      expect(await fieldConfigsStage.run(c.ctx)).toEqual({ done: true, count: 0 });
      expect(probed.calls).toEqual([FIELD_SCHEMES_PROBE_PATH]);
    }
  });

  it('warns when one configuration answers 404 and keeps going', async () => {
    const jira = fakeJira(routes.filter((r) => !String(r.path).includes('/10100/fields')));
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    expect(await fieldConfigsStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    expect(await f.ctx.read('fieldConfigItems')).toEqual([]);
    expect(f.warnings).toEqual(['fieldConfigs: 404 on /rest/api/3/fieldconfiguration/10100/fields; the fields of configuration 10100 could not be read']);
  });

  it('checkpoints per configuration and resumes without duplicate items', async () => {
    const jira = fakeJira(routes);
    const first = fakeCtx(jira.fetch, { outOfTimeAfter: 1 });
    await seed(first, 'projects', PROJECTS);
    expect(await fieldConfigsStage.run(first.ctx)).toEqual({ done: false, cursor: '1:list:10000', count: 2 });
    expect(await first.ctx.read('fieldConfigSchemes')).toEqual([]);
    const listing = (c: string) => /^\/rest\/api\/3\/fieldconfiguration\?/.test(c);
    const listedFirst = jira.calls.filter(listing).length;
    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '1:list:10000' });
    expect(await fieldConfigsStage.run(second.ctx)).toEqual({ done: true, count: 2 });
    // the probe runs on the fresh call only
    expect(jira.calls.filter((c) => c.startsWith('/rest/api/3/config/fieldschemes'))).toHaveLength(1);
    expect(await second.ctx.read('fieldConfigItems')).toHaveLength(2);
    expect(await second.ctx.read('fieldConfigSchemes')).toHaveLength(3);
    expect(jira.calls.filter((c) => c.includes('/10000/fields'))).toHaveLength(4);
    // the resume goes on from the list stored at the first invocation: the configurations are listed once
    expect(listedFirst).toBe(2); // two pages of one
    expect(jira.calls.filter(listing)).toHaveLength(listedFirst);
  });

  it('skips the stage on a 403 first call', async () => {
    const jira = fakeJira([{ path: '/rest/api/3/fieldconfiguration', status: 403 }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    expect(await fieldConfigsStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(f.warnings[0]).toMatch(/^fieldConfigs: 403 on/);
    expect(await f.ctx.read('fieldConfigSchemes')).toEqual([]);
  });
});
