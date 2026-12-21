// The per-stage warning cap (src/crawl/shared.ts MAX_WARNINGS) must not drop the fieldSchemes warnings the impact engine
// reads back as data. The stage writes one "no project X is visible to the app" warning per live project the app cannot
// see (archived projects, or projects whose permission scheme leaves the app out) before its closing check, so on a site
// with dozens of such projects the closing check's lines came last and were the ones dropped: the outside-scheme line
// (where Jira lists JSM's Status pages outside the project's field scheme) and the "in no field scheme" lines. The
// engine then read Status pages as unavailable in the service project where Jira lists it.
import { describe, expect, it } from 'vitest';
import type { ConsumerDeps, CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { OUTSIDE_SCHEME_PREFIX, fieldSchemesStage, outsideSchemeWarnings } from '../../src/crawl/field-schemes';
import { fieldsStage } from '../../src/crawl/fields';
import { projectsStage } from '../../src/crawl/projects';
import { MAX_WARNINGS, addWarning, keptPastCap } from '../../src/crawl/shared';
import type { StageRunner } from '../../src/crawl/stage';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { CrawlStatus, FieldRec } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore } from '../../src/store/snapshot-store';
import { outsideAvailability, unplacedAvailability } from '../../src/impact/outside-schemes';
import { buildIndex } from '../../src/impact/index';

function answer(status: number, body: unknown): JiraResponse {
  return { status, headers: { get: () => null }, text: async () => JSON.stringify(body) };
}
const page = (values: unknown[]) => answer(200, { startAt: 0, maxResults: 100, total: values.length, isLast: true, values });

const HELP = { id: '10039', key: 'HELP', name: 'Help desk', projectTypeKey: 'service_desk', simplified: false };
const WEB = { id: '10036', key: 'WEB', name: 'Website', projectTypeKey: 'software', simplified: false };
const cf = (n: number, name: string) => ({ id: `customfield_${n}`, key: `customfield_${n}`, name, custom: true, schema: { type: 'string', custom: 'x:text' }, clauseNames: [`cf[${n}]`, name] });
const STATUS_PAGES = cf(10043, 'Status pages');
const INCIDENT_MANAGER = cf(10044, 'Incident manager');
const SEVERITY = cf(10114, 'Severity');
const LEGACY_CODE = cf(10200, 'Legacy code');
const FIELDS = [STATUS_PAGES, INCIDENT_MANAGER, SEVERITY, LEGACY_CODE];
/** what field/search?projectIds=10039 lists: Jira makes both JSM fields available in the service project */
const LISTED_IN_HELP = new Set(['customfield_10043', 'customfield_10044']);

/** A crawl of projects, fields and fieldSchemes through the real consumer, with `hidden` live projects the app cannot see. */
async function crawl(hidden: number) {
  const clock = { t: Date.parse('2026-12-22T09:30:00.000Z') };
  const fetch: JiraFetch = async (path) => {
    clock.t += 50;
    if (path.startsWith('/rest/api/3/project/search')) return page([WEB, HELP]);
    if (path.startsWith('/rest/api/3/field/search') && path.includes('projectIds=')) {
      const q = new URLSearchParams(path.slice(path.indexOf('?') + 1));
      const ids = q.getAll('id');
      return page(q.get('projectIds') === HELP.id ? FIELDS.filter((f) => ids.includes(f.id) && LISTED_IN_HELP.has(f.id)) : []);
    }
    if (path.startsWith('/rest/api/3/field/search')) return page(FIELDS);
    if (path === '/rest/api/3/field') return answer(200, FIELDS);
    if (path.startsWith('/rest/api/3/config/fieldschemes?')) {
      return page([{ id: 1, name: 'Default Field Scheme', isDefault: true }, { id: 35, name: 'Help desk field scheme', isDefault: false }]);
    }
    if (path === '/rest/api/3/issuetype') return answer(200, [{ id: '10001', name: 'Task', subtask: false }]);
    if (path.startsWith('/rest/api/3/issuetypescheme/project')) return page([]);
    if (path.startsWith('/rest/api/3/issuetypescheme/mapping')) return page([{ issueTypeSchemeId: '10000', issueTypeId: '10001' }]);
    if (path.startsWith('/rest/api/3/config/fieldschemes/1/projects')) {
      const rows = [{ id: WEB.id, key: WEB.key, deleted: false }];
      for (let i = 0; i < hidden; i++) rows.push({ id: String(20000 + i), key: `ARC${i}`, deleted: false });
      return page(rows);
    }
    if (path.startsWith('/rest/api/3/config/fieldschemes/1/fields')) {
      return page([
        // Status pages: held ADD only (a field the scheme will not remove), so the stage asks where else Jira lists it
        { fieldId: 'customfield_10043', parameters: { isRequired: false }, allowedOperations: ['ADD'] },
        { fieldId: 'customfield_10114', parameters: { isRequired: false }, allowedOperations: ['REMOVE', 'CHANGE_REQUIRED'] },
      ]);
    }
    if (path.startsWith('/rest/api/3/config/fieldschemes/35/projects')) return page([{ id: HELP.id, key: HELP.key, deleted: false }]);
    if (path.startsWith('/rest/api/3/config/fieldschemes/35/fields')) {
      return page([{ fieldId: 'customfield_10114', parameters: { isRequired: false }, allowedOperations: ['REMOVE', 'CHANGE_REQUIRED'] }]);
    }
    return answer(404, {});
  };
  const store = new SnapshotStore(memoryKvs());
  const runId = `cap-${hidden}`;
  const st: CrawlStatus = { runId, startedAt: new Date(clock.t).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
  await store.setCurrent(st);
  const queue: { e: CrawlEvent; due: number; seq: number }[] = [];
  let seq = 0;
  const runners: readonly StageRunner[] = [projectsStage, fieldsStage, fieldSchemesStage];
  const deps: ConsumerDeps = {
    store, fetch, runners, now: () => new Date(clock.t),
    enqueue: async (e, o) => void queue.push({ e: { ...e }, due: clock.t + (o?.delayInSeconds ?? 0) * 1000, seq: seq++ }),
  };
  queue.push({ e: { runId }, due: clock.t, seq: seq++ });
  for (let n = 0; queue.length > 0 && n < 50; n++) {
    queue.sort((a, b) => a.due - b.due || a.seq - b.seq);
    const it = queue.shift();
    if (!it) break;
    clock.t = Math.max(clock.t, it.due);
    await runCrawlEvent(it.e, deps);
  }
  const cur = await store.getCurrent();
  const snap = await store.readSnapshot();
  if (cur === null || snap === null) throw new Error('the crawl stored no snapshot');
  return { cur, snap };
}

describe('the warning cap keeps the fieldSchemes lines the engine reads as data', () => {
  it('60 live projects the app cannot see: the outside-scheme and in-no-scheme lines are kept, the counting line stays last', async () => {
    const { cur, snap } = await crawl(60);
    const meta = cur.stages.fieldSchemes;
    expect(meta.status).toBe('done');
    const w = meta.warnings;
    // the per-project lines still meet the cap, and the last line counts what was dropped
    expect(w[w.length - 1]).toMatch(/^… and \d+ more warnings not kept$/);
    // (the stop line that held one of the 50 places while the stage ran is removed when it finishes)
    expect(w.filter((x) => !keptPastCap(x) && !/^… and /.test(x))).toHaveLength(MAX_WARNINGS - 1);
    expect(w.some((x) => x.startsWith(OUTSIDE_SCHEME_PREFIX))).toBe(true);

    // Status pages: Jira lists it in HELP although HELP's field scheme does not hold it
    const oa = outsideAvailability(snap);
    expect(oa.found).toBe(true);
    expect([...(oa.byField.get('customfield_10043') ?? [])]).toEqual([HELP.id]);
    expect(buildIndex(snap).fieldProjectIds('customfield_10043')).toContain(HELP.id);

    // Incident manager: in no field scheme a project uses, yet listed in a company-managed project; Legacy code: nowhere
    const up = unplacedAvailability(snap);
    expect([...up.listed]).toEqual(['customfield_10044']);
    expect([...up.nowhere]).toEqual(['customfield_10200']);
    expect(w).toContain('fieldSchemes: 1 custom field is in no field scheme and is available in no company-managed project the app can see: Legacy code (customfield_10200)');
  });

  it('5 hidden projects (under the cap): the same lines, and no counting line', async () => {
    const { cur, snap } = await crawl(5);
    expect(cur.stages.fieldSchemes.warnings.some((x) => /^… and /.test(x))).toBe(false);
    expect([...(outsideAvailability(snap).byField.get('customfield_10043') ?? [])]).toEqual([HELP.id]);
    expect([...unplacedAvailability(snap).listed]).toEqual(['customfield_10044']);
  });

  it('every data line the stage writes matches keptPastCap; per-project lines do not', () => {
    const fields = [STATUS_PAGES, INCIDENT_MANAGER].map((f) => ({ id: f.id, name: f.name }) as FieldRec);
    const lines = outsideSchemeWarnings(new Map([['customfield_10043', ['HELP']]]), ['OPS', 'HR'], fields);
    expect(lines).toHaveLength(2);
    for (const l of lines) expect(keptPastCap(l)).toBe(true);
    for (const l of [
      'fieldSchemes: 2 custom fields are in no field scheme that a project uses, yet Jira lists them as available in a company-managed project (Jira makes some product fields available outside field schemes): Status pages (customfield_10043), Incident manager (customfield_10044)',
      'fieldSchemes: 1 custom field is only in field schemes no project uses: Legacy code (customfield_10200)',
      'fieldSchemes: 3 custom fields are in no field scheme that a project uses (1 only in schemes no project uses) and are available in no company-managed project: a (customfield_1), b (customfield_2), c (customfield_3)',
    ]) expect(keptPastCap(l)).toBe(true);
    expect(keptPastCap('fieldSchemes: project OPS has no field scheme; field availability there is unknown')).toBe(false);
    expect(keptPastCap('fieldSchemes: no project ARC1 (20001) is visible to the app, but it uses field scheme 1 (Default Field Scheme), so ...')).toBe(false);
    // another stage's line never matches, whatever it says
    expect(keptPastCap('fields: 2 custom fields are in no field scheme')).toBe(false);
  });

  it('addWarning: a data line past the cap is kept before the counting line and does not use up the cap', () => {
    const warnings: string[] = [];
    for (let i = 0; i < MAX_WARNINGS + 5; i++) addWarning(warnings, `fieldSchemes: no project P${i} (${i}) is visible to the app`);
    expect(warnings[warnings.length - 1]).toBe('… and 5 more warnings not kept');
    const data = `${OUTSIDE_SCHEME_PREFIX}1 custom field as available in a project whose field scheme does not hold it (Jira makes some product fields available outside field schemes): Status pages (customfield_10043) in HELP`;
    addWarning(warnings, data);
    expect(warnings).toContain(data);
    expect(warnings[warnings.length - 1]).toBe('… and 5 more warnings not kept');
    // once only
    addWarning(warnings, data);
    expect(warnings.filter((w) => w === data)).toHaveLength(1);
    // a later ordinary warning is still counted, not kept
    addWarning(warnings, 'fieldSchemes: project OPS has no field scheme; field availability there is unknown');
    expect(warnings[warnings.length - 1]).toBe('… and 6 more warnings not kept');
    expect(warnings).toHaveLength(MAX_WARNINGS + 2);
  });

  it('addWarning: data lines written under the cap do not take room from ordinary warnings', () => {
    const warnings: string[] = [];
    addWarning(warnings, 'fieldSchemes: 1 custom field is in no field scheme: Legacy code (customfield_10200)');
    for (let i = 0; i < MAX_WARNINGS; i++) addWarning(warnings, `fieldSchemes: project P${i} has no field scheme; field availability there is unknown`);
    expect(warnings).toHaveLength(MAX_WARNINGS + 1);
    expect(warnings.some((w) => /^… and /.test(w))).toBe(false);
  });
});
