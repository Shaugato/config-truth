// A site on Jira's field schemes always has its default scheme (Jira refuses to delete it; the test site lists scheme 1 with
// isDefault true). So GET /rest/api/3/config/fieldschemes answering 200 with no scheme does not mean a field-schemes
// site: the fieldSchemes stage shows as skipped with a `not used on this site` warning, and fieldConfigs reads the
// site's field configurations instead of writing them empty. The probe fieldConfigs makes when it has no stage outcome
// counts as field schemes only when it lists a scheme.
import { describe, expect, it } from 'vitest';
import { runCrawlEvent, wasSkipped } from '../../src/crawl/consumer';
import { FIELD_SCHEMES_PROBE_PATH, NOT_USED_WARNING, fieldConfigsStage } from '../../src/crawl/field-configs';
import { FIELD_SCHEMES_UNUSED_PREFIX, NO_FIELD_SCHEME_WARNING, fieldSchemesStage } from '../../src/crawl/field-schemes';
import { fieldModelOf } from '../../src/impact/field-model';
import type { CrawlStatus } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import {
  DEFAULT_CONFIG_FIELDS_RAW, DEV_CONFIG_FIELDS_RAW, FIELD_CONFIGS_RAW, FIELD_CONFIG_SCHEMES_RAW, FIELD_CONFIG_SCHEME_MAPPING_RAW,
  FIELD_CONFIG_SCHEME_PROJECTS_RAW,
} from '../fixtures/jira/field-configs';
import { FS_FIELDS, FS_PROJECTS } from '../fixtures/jira/field-schemes';
import { PROJECTS } from '../fixtures/jira/site';
import { RUN_ID, fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const LIST = '/rest/api/3/config/fieldschemes';

const LEGACY: Route[] = [
  { path: '/rest/api/3/fieldconfiguration', paged: { items: FIELD_CONFIGS_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/fieldconfiguration/10000/fields', paged: { items: DEFAULT_CONFIG_FIELDS_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/fieldconfiguration/10100/fields', paged: { items: DEV_CONFIG_FIELDS_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/fieldconfigurationscheme', paged: { items: FIELD_CONFIG_SCHEMES_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/fieldconfigurationscheme/mapping', paged: { items: FIELD_CONFIG_SCHEME_MAPPING_RAW, style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/fieldconfigurationscheme/project?projectId=10000&projectId=10001&projectId=10002', paged: { items: FIELD_CONFIG_SCHEME_PROJECTS_RAW, style: 'offset', pageSize: 50 } },
];

describe('a field-scheme list that answers 200 with no scheme', () => {
  it('fieldSchemes writes nothing, warns that field schemes are not used, and the consumer shows it skipped', async () => {
    const jira = fakeJira([{ path: LIST, paged: { items: [], style: 'offset', pageSize: 100 } }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', FS_PROJECTS);
    await seed(f, 'fields', FS_FIELDS);
    expect(await fieldSchemesStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(f.warnings).toEqual([NO_FIELD_SCHEME_WARNING]);
    expect(NO_FIELD_SCHEME_WARNING.startsWith(FIELD_SCHEMES_UNUSED_PREFIX)).toBe(true);
    // no 'project X has no field scheme' gap, and no work-type reads
    expect(f.warnings.some((w) => w.includes('has no field scheme'))).toBe(false);
    expect(jira.calls.every((c) => c.startsWith(LIST))).toBe(true);
    for (const key of ['fieldSchemes', 'fieldSchemeItems', 'workTypes', 'projectWorkTypes'] as const) expect(await f.ctx.read(key)).toEqual([]);

    const run: CrawlStatus = { runId: RUN_ID, startedAt: '2026-12-20T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(RUN_ID, '').stages, lastEventAt: null };
    run.stages.projects.status = 'done';
    run.stages.fields.status = 'done';
    await f.store.setCurrent(run);
    await runCrawlEvent({ runId: RUN_ID, stage: 'fieldSchemes' }, { store: f.store, fetch: jira.fetch, runners: [fieldSchemesStage], enqueue: async () => undefined, now: () => new Date() });
    const after = await f.store.getCurrent();
    expect(after?.stages.fieldSchemes).toMatchObject({ status: 'skipped', count: 0, warnings: [NO_FIELD_SCHEME_WARNING] });
    expect(wasSkipped('fieldSchemes', after!.stages.fieldSchemes)).toBe(true);
    expect(fieldModelOf(after!)).toBe('fieldConfigurations');

    // fieldConfigs, handed that outcome, reads the field configurations without probing the field-scheme list again
    const legacy = fakeJira([{ path: FIELD_SCHEMES_PROBE_PATH, body: { values: [] } }, ...LEGACY]);
    const g = fakeCtx(legacy.fetch, { stages: after!.stages });
    await seed(g, 'projects', PROJECTS);
    expect(await fieldConfigsStage.run(g.ctx)).toEqual({ done: true, count: 2 });
    expect(g.warnings).not.toContain(NOT_USED_WARNING);
    expect(legacy.calls).toContain('/rest/api/3/fieldconfiguration?startAt=0&maxResults=50');
    expect(legacy.calls.some((c) => c.startsWith(LIST))).toBe(false);
    expect((await g.ctx.read('fieldConfigs')).length).toBe(2);
  });

  it('fieldConfigs with no stage outcome: a probe that answers 200 with no scheme reads the field configurations', async () => {
    for (const body of [{ maxResults: 1, startAt: 0, total: 0, isLast: true, values: [] }, {}]) {
      const jira = fakeJira([{ path: FIELD_SCHEMES_PROBE_PATH, body }, ...LEGACY]);
      const f = fakeCtx(jira.fetch);
      await seed(f, 'projects', PROJECTS);
      expect(await fieldConfigsStage.run(f.ctx)).toEqual({ done: true, count: 2 });
      expect(f.warnings).not.toContain(NOT_USED_WARNING);
      expect(f.logs).toContain(`fieldConfigs: ${FIELD_SCHEMES_PROBE_PATH} lists no field scheme; reading the legacy field configurations`);
      expect(jira.calls[0]).toBe(FIELD_SCHEMES_PROBE_PATH);
    }
    // a probe that lists the default scheme still means field schemes
    const fs = fakeJira([{ path: FIELD_SCHEMES_PROBE_PATH, body: { total: 5, values: [{ id: 1, name: 'Default Field Scheme', isDefault: true }] } }, ...LEGACY]);
    const h = fakeCtx(fs.fetch);
    await seed(h, 'projects', PROJECTS);
    expect(await fieldConfigsStage.run(h.ctx)).toEqual({ done: true, count: 0 });
    expect(h.warnings).toEqual([NOT_USED_WARNING]);
    expect(fs.calls).toEqual([FIELD_SCHEMES_PROBE_PATH]);
  });
});
