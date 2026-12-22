// The fieldConfigs stage on a site whose fieldSchemes stage did not tell the model: a fieldSchemes stage that stopped
// after Jira listed a field scheme (SCHEMES_SEEN_LINE) means the site runs field schemes, so the legacy field
// configurations, which answer 200 with data Jira does not apply there (docs/field-schemes.md 1.2), are never read;
// and a 5xx or 429 on the probe says nothing about the model, so the stage fails rather than read them.
import { describe, expect, it, vi } from 'vitest';
import { FIELD_SCHEMES_PROBE_PATH, NOT_USED_WARNING, fieldConfigsStage } from '../../src/crawl/field-configs';
import { SCHEMES_SEEN_LINE } from '../../src/crawl/field-schemes';
import { JiraHttpError } from '../../src/jira/fetch';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import { schemesUnreadOnSchemesSite } from '../../src/impact/schemes-site';
import { STAGES, emptySnapshot } from '../../src/model/types';
import type { Stage, StageMeta } from '../../src/model/types';
import { fakeCtx, seed } from './fake-ctx';

const answer = (status: number, body: unknown): JiraResponse => ({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) });

const PROJECTS = [{ id: '10036', key: 'APPS', name: 'Apps', typeKey: 'software', simplified: false }];

/** The stages as the consumer hands them over: fieldSchemes as given, fieldConfigs running. */
function stagesWith(fieldSchemes: Partial<StageMeta>): Record<Stage, StageMeta> {
  const s = emptySnapshot('r', '2026-12-22T00:00:00.000Z').stages;
  for (const k of STAGES) s[k] = { ...s[k], status: 'done' };
  s.fieldSchemes = { ...s.fieldSchemes, ...fieldSchemes };
  s.fieldConfigs = { ...s.fieldConfigs, status: 'running' };
  return s;
}

/** A field-schemes site whose experimental API answers `probeStatus`, with legacy reads that answer 200 (stale). */
function site(probeStatus: number) {
  const calls: string[] = [];
  const fetch: JiraFetch = async (path) => {
    calls.push(path);
    const p = path.split('?')[0] ?? path;
    if (p === '/rest/api/3/config/fieldschemes') return answer(probeStatus, {});
    if (p === '/rest/api/3/fieldconfiguration') {
      return answer(200, { startAt: 0, maxResults: 50, total: 1, isLast: true, values: [{ id: 10000, name: 'Default Field Configuration', isDefault: true }] });
    }
    if (p === '/rest/api/3/fieldconfiguration/10000/fields') {
      return answer(200, { startAt: 0, maxResults: 200, total: 1, isLast: true, values: [{ id: 'customfield_10114', isHidden: false, isRequired: true }] });
    }
    if (p.startsWith('/rest/api/3/fieldconfigurationscheme')) return answer(200, { startAt: 0, maxResults: 50, total: 0, isLast: true, values: [] });
    return answer(404, {});
  };
  return { fetch, calls };
}

const legacyCalls = (calls: readonly string[]) => calls.filter((c) => c.startsWith('/rest/api/3/fieldconfiguration'));

describe('fieldConfigs after a fieldSchemes stage that listed field schemes and then stopped', () => {
  it('skips as "not used on this site" without a probe, even when the experimental API answers 503', async () => {
    const jira = site(503);
    const stages = stagesWith({ status: 'failed', error: 'JiraHttpError: Jira answered 503 for /rest/api/3/config/fieldschemes/36/fields', warnings: [SCHEMES_SEEN_LINE] });
    const f = fakeCtx(jira.fetch, { stages });
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fieldConfigItems', [{ configId: '10000', fieldId: 'customfield_10114', isHidden: false, isRequired: true, renderer: null }]);
    expect(await fieldConfigsStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(jira.calls).toEqual([]);
    expect(f.warnings).toEqual([NOT_USED_WARNING]);
    for (const key of ['fieldConfigs', 'fieldConfigItems', 'fieldConfigSchemes'] as const) expect(await f.ctx.read(key)).toEqual([]);

    // the snapshot still reads as a field-schemes site whose schemes were not read, through both markers
    const snap = emptySnapshot('r', '');
    snap.stages = { ...stages, fieldConfigs: { ...stages.fieldConfigs, status: 'skipped', warnings: f.warnings } };
    expect(schemesUnreadOnSchemesSite(snap)).toBe(true);
    snap.stages.fieldSchemes = { ...snap.stages.fieldSchemes, warnings: [] };
    expect(schemesUnreadOnSchemesSite(snap)).toBe(true);
  });

  it('the SEEN line counts on a fieldSchemes stage in any state but done', async () => {
    const jira = site(500);
    const f = fakeCtx(jira.fetch, { stages: stagesWith({ status: 'skipped', warnings: [SCHEMES_SEEN_LINE] }) });
    await seed(f, 'projects', PROJECTS);
    expect(await fieldConfigsStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(legacyCalls(jira.calls)).toEqual([]);
  });
});

describe('fieldConfigs probe: a 5xx or 429 after its retries does not tell the model', () => {
  it.each([500, 503, 429])('a %i on the probe fails the stage and reads no legacy field configuration', async (status) => {
    vi.useFakeTimers();
    try {
      const jira = site(status);
      // the fieldSchemes stage failed before Jira listed any scheme: the probe decides
      const f = fakeCtx(jira.fetch, { stages: stagesWith({ status: 'failed', error: `JiraHttpError: Jira answered ${status}`, warnings: [] }) });
      await seed(f, 'projects', PROJECTS);
      const run = fieldConfigsStage.run(f.ctx).then(
        () => null,
        (e: unknown) => e,
      );
      await vi.runAllTimersAsync();
      const err = await run;
      expect(err).toBeInstanceOf(JiraHttpError);
      expect((err as JiraHttpError).status).toBe(status);
      expect(jira.calls.every((c) => c === FIELD_SCHEMES_PROBE_PATH)).toBe(true);
      expect(legacyCalls(jira.calls)).toEqual([]);
      expect(await f.ctx.read('fieldConfigItems')).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a 4xx on the probe still reads the legacy configurations (an odd answer from an experimental endpoint)', async () => {
    for (const status of [400, 401, 403, 404, 405, 410]) {
      const jira = site(status);
      const f = fakeCtx(jira.fetch, { stages: stagesWith({ status: 'failed', error: 'x', warnings: [] }) });
      await seed(f, 'projects', PROJECTS);
      expect(await fieldConfigsStage.run(f.ctx)).toEqual({ done: true, count: 1 });
      expect(legacyCalls(jira.calls).length).toBeGreaterThan(0);
    }
  });
});
