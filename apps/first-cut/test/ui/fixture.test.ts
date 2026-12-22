// The fixture snapshot is internally consistent (every reference resolves), and the fixture transport behaves like the
// resolver: Answer shapes, a crawl that advances per poll, CRAWL_RUNNING, the import round trip.
import { describe, expect, it } from 'vitest';
import { FIELD_SCHEMES_REFUSAL, fieldModelOf } from '../../src/impact/field-model';
import { STAGES } from '../../src/model/types';
import type { FieldOptionsAnswer } from '../../src/resolver-deps';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import type { ValueCountPayload } from '../../src/resolver-deps';
import { pageImpactOf } from '../../src/resolver-deps';
import {
  FIELD_CONFIGS_UNUSED_WARNING, FIXTURE_BASE_URL, FIXTURE_EMPTY_COUNTS, FIXTURE_ISSUES, FIXTURE_RUN_ID, FIXTURE_VALUE_COUNTS, FX_FIELD, FX_PROJECT, FX_SCHEME, fixtureEmptyCount, fixtureJqlCheckErrors,
  fixtureSnapshot, fixtureStages,
} from '../../ui/src/fixture-snapshot';
import { traceLines } from '../../ui/src/format';
import { FIXTURE_STARTED_AT, createFixtureTransport } from '../../ui/src/transport-fixture';

describe('fixture snapshot consistency', () => {
  const s = fixtureSnapshot();
  const fieldIds = new Set(s.fields.map((f) => f.id));
  const projectIds = new Set(s.projects.map((p) => p.id));
  const screenIds = new Set(s.screens.map((x) => x.id));
  const configIds = new Set(s.fieldConfigs.map((x) => x.id));
  const filterIds = new Set(s.filters.map((x) => x.id));
  const boardIds = new Set(s.boards.map((x) => x.id));

  it('is a field-schemes site: every stage done except fieldConfigs, skipped with the "not used on this site" warning', () => {
    for (const st of STAGES) expect(s.stages[st].status, st).toBe(st === 'fieldConfigs' ? 'skipped' : 'done');
    expect(s.stages.fieldConfigs.warnings).toEqual([FIELD_CONFIGS_UNUSED_WARNING]);
    expect(fieldModelOf(s)).toBe('fieldSchemes');
    expect(s.fieldConfigs).toEqual([]);
    expect(s.fieldConfigItems).toEqual([]);
    expect(s.fieldConfigSchemes).toEqual([]);
    expect(fieldIds.size).toBe(s.fields.length);
    expect(s.stages.fieldSchemes.count).toBe(s.fieldSchemes.length);
  });

  it('mirrors the seeded Quillbrook state: projects, field schemes, Severity required only in 36', () => {
    expect(s.projects.map((p) => `${p.key}:${p.id}`).sort()).toEqual(['APPS:10036', 'ITS:10039', 'PAPI:10037', 'PDASH:10038']);
    const scheme = (id: string) => s.fieldSchemes.find((x) => x.id === id);
    expect(scheme(FX_SCHEME.default)?.projectIds).toEqual([FX_PROJECT.PAPI, FX_PROJECT.PDASH]);
    expect(scheme(FX_SCHEME.its)?.projectIds).toEqual([FX_PROJECT.ITS]);
    expect(scheme(FX_SCHEME.apps)?.projectIds).toEqual([FX_PROJECT.APPS]);
    const seeded = ['customfield_10114', 'customfield_10115', 'customfield_10116', 'customfield_10117', 'customfield_10118', 'customfield_10119'];
    for (const f of seeded) {
      expect(scheme(FX_SCHEME.its)?.fieldIds).toContain(f);
      expect(scheme(FX_SCHEME.apps)?.fieldIds).toContain(f);
      expect(scheme(FX_SCHEME.default)?.fieldIds.includes(f)).toBe(f === FX_FIELD.targetReleaseDate);
    }
    const required = s.fieldSchemeItems.filter((i) => i.isRequired === true);
    expect(required).toEqual([expect.objectContaining({ schemeId: FX_SCHEME.apps, fieldId: FX_FIELD.severity })]);
    expect(s.boards.find((b) => b.id === '42')?.projectIds).toEqual([FX_PROJECT.ITS, FX_PROJECT.APPS]);
    expect(s.filters.find((f) => f.id === '10052')?.sharedProjectIds).toEqual([FX_PROJECT.ITS, FX_PROJECT.APPS]);
    expect(s.requestTypes.find((r) => r.id === '39')).toMatchObject({ serviceDeskId: '34', issueTypeId: '10049', groupIds: [] });
    expect(s.automation?.refs.every((r) => r.fieldId === FX_FIELD.severity && r.projectIds.join() === FX_PROJECT.APPS)).toBe(true);
  });

  it('field schemes, scheme items, work types, boards, filters and request types point at known records', () => {
    const schemeIds = new Set(s.fieldSchemes.map((x) => x.id));
    const workTypeIds = new Set(s.workTypes.map((w) => w.id));
    for (const sc of s.fieldSchemes) {
      for (const p of sc.projectIds) expect(projectIds.has(p), `${sc.id} -> ${p}`).toBe(true);
      for (const f of sc.fieldIds) expect(fieldIds.has(f), `${sc.id} -> ${f}`).toBe(true);
    }
    // every live project is on exactly one scheme
    for (const p of projectIds) expect(s.fieldSchemes.filter((sc) => sc.projectIds.includes(p)).length, p).toBe(1);
    for (const i of s.fieldSchemeItems) {
      expect(schemeIds.has(i.schemeId)).toBe(true);
      expect(s.fieldSchemes.find((sc) => sc.id === i.schemeId)?.fieldIds).toContain(i.fieldId);
      for (const w of [...i.workTypeIds, ...i.workTypeRequired.map((x) => x.workTypeId)]) expect(workTypeIds.has(w)).toBe(true);
    }
    for (const pw of s.projectWorkTypes) {
      expect(projectIds.has(pw.projectId)).toBe(true);
      for (const w of pw.workTypeIds) expect(workTypeIds.has(w)).toBe(true);
    }
    for (const b of s.boards) for (const p of b.projectIds) expect(projectIds.has(p)).toBe(true);
    for (const f of s.filters) for (const p of f.sharedProjectIds) expect(projectIds.has(p)).toBe(true);
    for (const rt of s.requestTypes) if (rt.issueTypeId) expect(workTypeIds.has(rt.issueTypeId)).toBe(true);
    for (const r of s.automation?.refs ?? []) {
      expect(fieldIds.has(r.fieldId)).toBe(true);
      for (const p of r.projectIds) expect(projectIds.has(p)).toBe(true);
    }
  });

  it('contexts, screen uses, config items, rule refs, jql refs and request types point at known fields', () => {
    for (const c of s.contexts) {
      expect(fieldIds.has(c.fieldId), c.id).toBe(true);
      for (const p of c.projectIds) expect(projectIds.has(p), `${c.id} -> ${p}`).toBe(true);
    }
    for (const u of s.screenFieldUses) {
      expect(fieldIds.has(u.fieldId)).toBe(true);
      expect(screenIds.has(u.screenId)).toBe(true);
    }
    for (const i of s.fieldConfigItems) {
      expect(fieldIds.has(i.fieldId)).toBe(true);
      expect(configIds.has(i.configId)).toBe(true);
    }
    for (const r of s.workflowRuleRefs) {
      expect(fieldIds.has(r.fieldId)).toBe(true);
      expect(s.workflows.some((w) => w.id === r.workflowId)).toBe(true);
    }
    for (const r of s.jqlFieldRefs) {
      expect(fieldIds.has(r.fieldId)).toBe(true);
      if (r.sourceKind === 'filter') expect(filterIds.has(r.sourceId)).toBe(true);
      else expect(boardIds.has(r.sourceId)).toBe(true);
    }
    for (const rt of s.requestTypes) {
      expect(projectIds.has(rt.projectId)).toBe(true);
      for (const f of [...rt.portalFieldIds, ...rt.requiredFieldIds, ...rt.hiddenFieldIds]) expect(fieldIds.has(f)).toBe(true);
    }
  });

  it('screen schemes chain to projects and config schemes name known configs', () => {
    const itssIds = new Set(s.issueTypeScreenSchemes.map((x) => x.id));
    for (const sc of s.screenSchemes) {
      for (const id of Object.values(sc.screens)) if (id) expect(screenIds.has(id)).toBe(true);
      for (const itss of sc.issueTypeScreenSchemeIds) expect(itssIds.has(itss)).toBe(true);
    }
    for (const itss of s.issueTypeScreenSchemes) for (const p of itss.projectIds) expect(projectIds.has(p)).toBe(true);
    for (const fs of s.fieldConfigSchemes) {
      for (const c of fs.configIds) expect(configIds.has(c)).toBe(true);
      for (const p of fs.projectIds) expect(projectIds.has(p)).toBe(true);
    }
    for (const b of s.boards) {
      if (b.filterId) expect(filterIds.has(b.filterId)).toBe(true);
      if (b.estimationFieldId) expect(fieldIds.has(b.estimationFieldId)).toBe(true);
      if (b.projectId) expect(projectIds.has(b.projectId)).toBe(true);
    }
  });

  it('every filter JQL that a jqlFieldRef says names a field really contains the text as written', () => {
    for (const r of s.jqlFieldRefs) {
      const jql = r.sourceKind === 'filter' ? s.filters.find((f) => f.id === r.sourceId)?.jql : s.boards.find((b) => b.id === r.sourceId)?.quickFilters.find((q) => q.id === r.subId)?.jql;
      expect(jql, `${r.sourceKind} ${r.sourceId}`).toBeDefined();
      expect(jql).toContain(r.asWritten);
    }
  });
});

describe('fixture transport', () => {
  it('answers site.info, a crawl that advances one stage per poll, and refuses a second start', async () => {
    let t = Date.parse('2026-12-20T03:00:00.000Z');
    const tr = createFixtureTransport({ now: () => new Date((t += 1000)) });
    const site = await tr.invoke('site.info', {});
    // No made-up version or environment (the header read "FIXTURE vfixture FIXTURE DATA")
    expect(site).toEqual({ ok: true, value: { baseUrl: 'https://quillbrook.example.com', appVersion: null, environment: null } });

    const before = await tr.invoke('crawl.status', {});
    expect(before.ok && before.value.current?.state).toBe('done');
    const started = await tr.invoke('crawl.start', {});
    expect(started.ok).toBe(true);
    const again = await tr.invoke('crawl.start', {});
    expect(!again.ok && again.error.code).toBe('CRAWL_RUNNING');

    let polls = 0;
    for (;;) {
      const st = await tr.invoke('crawl.status', {});
      if (!st.ok) throw new Error(st.error.code);
      polls += 1;
      if (st.value.current?.state === 'done') {
        expect(st.value.latestRunId).toBe(st.value.current.runId);
        const template = fixtureStages();
        for (const s of STAGES) expect(st.value.current.stages[s].status).toBe(template[s].status);
        expect(st.value.current.stages.fieldConfigs.warnings).toEqual([FIELD_CONFIGS_UNUSED_WARNING]);
        break;
      }
      expect(polls).toBeLessThan(20);
    }
    expect(polls).toBe(STAGES.length);
    const cov = await tr.invoke('snapshot.coverage', {});
    expect(cov.ok && cov.value.stages.every((s) => s.status === (s.stage === 'fieldConfigs' ? 'skipped' : 'done'))).toBe(true);
  });

  it('field.valueCount answers the fixture count with the JQL, and INVALID_FIELD_ID for a system field', async () => {
    const tr = createFixtureTransport();
    const a = await tr.invoke('field.valueCount', { fieldId: FX_FIELD.severity });
    expect(a).toEqual({ ok: true, value: { count: 19, approximate: true, jql: 'cf[10114] is not EMPTY', note: expect.stringMatching(/Approximate/) } });
    // Rank shows no count, as the resolver answers it live: Jira's strict JQL check
    // refuses `cf[10019] is not EMPTY` and search counts it 0 (the test site, 21 Dec 2026). Story Points has its live count (0).
    const rank = await tr.invoke('field.valueCount', { fieldId: FX_FIELD.rank });
    expect(rank).toEqual({ ok: true, value: { count: null, approximate: true, jql: 'cf[10019] is not EMPTY', note: "Jira cannot count this field's values with JQL: The operator 'is not' is not supported by the 'cf[10019]' field." } });
    const sp = await tr.invoke('field.valueCount', { fieldId: FX_FIELD.storyPoints });
    expect(sp.ok && sp.value.count).toBe(0);
    // every fixture field has either its live count or the check's errors, never both
    for (const f of tr.backend.snapshot.fields) {
      const n = (f.id.match(/^customfield_(\d+)$/) ?? [])[1];
      const refused = fixtureJqlCheckErrors(`cf[${n}] is not EMPTY`).length > 0;
      expect(refused || typeof FIXTURE_VALUE_COUNTS[f.id] === 'number', f.name).toBe(true);
      expect(refused && FIXTURE_VALUE_COUNTS[f.id] !== undefined, f.name).toBe(false);
    }
    expect(fixtureJqlCheckErrors('project in (APPS) AND cf[10019] is EMPTY')).toEqual(["The operator 'is' is not supported by the 'cf[10019]' field."]);
    expect(fixtureJqlCheckErrors('project in (ITS) AND cf[10114] is EMPTY')).toEqual([]);
    const none = await tr.invoke('field.valueCount', { fieldId: 'customfield_99999' });
    expect(none.ok && none.value.count).toBeNull();
    const b = await tr.invoke('field.valueCount', { fieldId: 'summary' });
    expect(!b.ok && b.error.code).toBe('INVALID_FIELD_ID');
  });

  it('field.valueCount with requiredIn counts the engine\'s own "without a value" JQL, with the live counts', async () => {
    const tr = createFixtureTransport();
    const its: ValueCountPayload = { fieldId: FX_FIELD.severity, requiredIn: { schemeId: FX_SCHEME.its } };
    const a = await tr.invoke('field.valueCount', its);
    // ITS has 8 issues, 7 with a Severity: one without (the test site, 20 Dec 2026)
    expect(a).toEqual({ ok: true, value: { count: 1, approximate: true, jql: 'project in (ITS) AND cf[10114] is EMPTY', note: expect.stringMatching(/Approximate/) } });
    // every field and scheme the fixture can make required (no work type ticked) has its count
    const snap = fixtureSnapshot();
    for (const f of snap.fields) {
      for (const s of snap.fieldSchemes) {
        if (!s.fieldIds.includes(f.id)) continue;
        const r = pageImpactOf(snap, f.id, { kind: 'setRequiredInFieldScheme', schemeId: s.id, required: true });
        for (const it of r.groups.filter((g) => g.area === 'data').flatMap((g) => g.items)) {
          if (it.evidence === null) continue;
          expect(FIXTURE_EMPTY_COUNTS[it.evidence], `${f.name} in ${s.name}`).toBeTypeOf('number');
        }
      }
    }
    // a scheme already requiring it: nothing newly required, refused as the resolver refuses it
    const apps = await tr.invoke('field.valueCount', { fieldId: FX_FIELD.severity, requiredIn: { schemeId: FX_SCHEME.apps } } as ValueCountPayload);
    expect(!apps.ok && apps.error.code).toBe('BAD_REQUEST');
  });

  it('automation.import / clear round-trip into coverage', async () => {
    const tr = createFixtureTransport({ now: () => new Date('2026-12-20T03:00:00.000Z') });
    await tr.invoke('automation.clear', {});
    const imp = await tr.invoke('automation.import', { ruleCount: 2, ruleIds: ['1', '2'], refs: [] });
    expect(imp).toEqual({ ok: true, value: { importedAt: '2026-12-20T03:00:00.000Z', refCount: 0 } });
    const cov = await tr.invoke('snapshot.coverage', {});
    expect(cov.ok && cov.value.automation).toEqual({ importedAt: '2026-12-20T03:00:00.000Z', ruleCount: 2 });
    await tr.invoke('automation.clear', {});
    const cov2 = await tr.invoke('snapshot.coverage', {});
    expect(cov2.ok && cov2.value.automation).toBeNull();
  });

  it('automation.import adds to the fixture\'s seeded import as the resolver does (split exports), and validates the payload', async () => {
    const tr = createFixtureTransport({ now: () => new Date('2026-12-20T06:00:00.000Z') });
    const seeded = fixtureSnapshot().automation;
    expect(seeded?.ruleCount).toBe(1);
    const imp = await tr.invoke('automation.import', { ruleCount: 1, ruleIds: ['B'], refs: [] });
    expect(imp).toEqual({ ok: true, value: { importedAt: '2026-12-20T06:00:00.000Z', refCount: 0 } });
    const cov = await tr.invoke('snapshot.coverage', {});
    expect(cov.ok && cov.value.automation).toEqual({ importedAt: seeded?.importedAt, ruleCount: 2 });
    const bad = await tr.invoke('automation.import', { ruleCount: 1, ruleIds: ['x'], refs: 'nope' } as never);
    expect(bad).toEqual({ ok: false, error: { code: 'BAD_PAYLOAD', message: 'The page sent a request the resolver did not understand.' } });
  });

  it('the fixture run starts at the second its run id names, so the Activity trace has no gap before the first stage', async () => {
    const tr = createFixtureTransport();
    const st = await tr.invoke('crawl.status', {});
    if (!st.ok || !st.value.current) throw new Error('no status');
    const cur = st.value.current;
    expect(cur.startedAt).toBe(FIXTURE_STARTED_AT);
    expect(FIXTURE_RUN_ID.startsWith(cur.startedAt.replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, ''))).toBe(true);
    const lines = traceLines(cur, st.value.latestRunId);
    expect(lines[0]?.text).toBe(`run ${FIXTURE_RUN_ID} queued`);
    const first = Date.parse(lines[0]?.at ?? '');
    const next = Date.parse(lines[1]?.at ?? '');
    expect(next - first).toBeGreaterThanOrEqual(0);
    expect(next - first).toBeLessThan(60_000);
  });

  it('the fixture site address is an invented reserved host, never a real tenant, and no UI source names the test site host', () => {
    // the fixture ships in main.js to every site that installs the app, and in the public repo
    expect(new URL(FIXTURE_BASE_URL).hostname.endsWith('.example.com')).toBe(true);
    expect(FIXTURE_BASE_URL).not.toContain('atlassian.net');
    const dir = new URL('../../ui/src/', import.meta.url);
    const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile() && /\.(ts|tsx|css|html)$/.test(e.name));
    expect(files.length).toBeGreaterThan(5);
    for (const e of files) {
      const text = readFileSync(join(e.parentPath, e.name), 'utf8');
      expect({ file: e.name, host: /ct-dev-/i.test(text) }).toEqual({ file: e.name, host: false });
    }
  });

  it('fields.list and field.impact answer an Answer whether or not the engine is built', async () => {
    const tr = createFixtureTransport();
    const list = await tr.invoke('fields.list', {});
    if (list.ok) expect(list.value.fields.length).toBe(fixtureSnapshot().fields.length);
    else expect(list.error.code).toBe('INTERNAL');
    const impact = await tr.invoke('field.impact', { fieldId: FX_FIELD.severity, change: { kind: 'delete' } });
    if (impact.ok) {
      expect(impact.value.fieldName).toBe('Severity');
      expect(impact.value.totals.BREAKS).toBeGreaterThan(0);
    } else {
      expect(impact.error.code).toBe('INTERNAL');
    }
  });

  it('applies the resolver\'s change checks: hide and narrowContext are refused on this field-schemes site, a bad change is BAD_REQUEST', async () => {
    const tr = createFixtureTransport();
    const hide = await tr.invoke('field.impact', { fieldId: FX_FIELD.severity, change: { kind: 'hide', configId: '10000' } });
    expect(hide).toEqual({ ok: false, error: { code: 'NOT_ON_THIS_SITE', message: FIELD_SCHEMES_REFUSAL } });
    const narrow = await tr.invoke('field.impact', { fieldId: FX_FIELD.severity, change: { kind: 'narrowContext', keepProjectIds: [] } });
    expect(!narrow.ok && narrow.error.code).toBe('NOT_ON_THIS_SITE');
    const bad = await tr.invoke('field.impact', { fieldId: FX_FIELD.severity, change: { kind: 'removeFromFieldScheme', schemeId: '2' } });
    expect(!bad.ok && bad.error.code).toBe('BAD_REQUEST');
  });

  it('field.options carries workTypesByScheme for the scheme selector', async () => {
    const tr = createFixtureTransport();
    const a = await tr.invoke('field.options', { fieldId: FX_FIELD.severity });
    if (!a.ok) {
      // the engine's fieldOptions is still being built: the answer must still be an Answer
      expect(a.error.code).toBe('INTERNAL');
      return;
    }
    const o = a.value as FieldOptionsAnswer;
    expect(o.workTypesByScheme[FX_SCHEME.its]).toEqual(['10012', '10013', '10049', '10050', '10051']);
    expect(o.workTypesByScheme[FX_SCHEME.apps]).toEqual(['10000', '10012', '10013', '10014', '10015']);
  });
});

describe('fixture counts from the seeded issues', () => {
  it('fixtureEmptyCount gives every live count recorded on the site, and the issues give the live "with a value" counts', () => {
    for (const [jql, n] of Object.entries(FIXTURE_EMPTY_COUNTS)) expect(fixtureEmptyCount(jql), jql).toBe(n);
    for (const [fieldId, n] of Object.entries(FIXTURE_VALUE_COUNTS)) expect(FIXTURE_ISSUES.filter((i) => i.withValue.includes(fieldId)).length, fieldId).toBe(n);
    expect(FIXTURE_ISSUES).toHaveLength(23);
    // several scopes, as the engine writes them when the work types differ per project
    expect(fixtureEmptyCount('((project in (ITS) AND issuetype in (10049)) OR (project in (APPS) AND issuetype in (10012))) AND cf[10117] is EMPTY')).toBe(20);
    // JQL of another shape is not guessed
    expect(fixtureEmptyCount('project = ITS AND cf[10114] is EMPTY')).toBeNull();
    expect(fixtureEmptyCount('cf[10114] is EMPTY')).toBeNull();
  });

  it('ticking any work type under Make required gives a count, never "No count for this JQL in the fixture"', async () => {
    const tr = createFixtureTransport();
    const snap = fixtureSnapshot();
    for (const f of snap.fields) {
      for (const s of snap.fieldSchemes) {
        const opts = await tr.invoke('field.options', { fieldId: f.id });
        if (!opts.ok) throw new Error('no options');
        const scheme = opts.value.fieldSchemes.find((x) => x.id === s.id);
        if (!scheme?.holdsField || !scheme.canChangeRequired) continue;
        const types = (opts.value as FieldOptionsAnswer).workTypesByScheme[s.id] ?? [];
        for (const wt of types) {
          const a = await tr.invoke('field.valueCount', { fieldId: f.id, requiredIn: { schemeId: s.id, workTypeIds: [wt] } } as ValueCountPayload);
          if (!a.ok) {
            // a work type already required there: nothing newly required, refused as the resolver refuses it
            expect(a.error.code, `${f.name} ${s.id} ${wt}`).toBe('BAD_REQUEST');
            continue;
          }
          expect(a.value.count, `${f.name} in ${s.id} for ${wt}: ${a.value.jql}`).toBeTypeOf('number');
          expect(a.value.note).not.toContain('No count');
        }
      }
    }
    const task = await tr.invoke('field.valueCount', { fieldId: FX_FIELD.severity, requiredIn: { schemeId: FX_SCHEME.its, workTypeIds: ['10012'] } } as ValueCountPayload);
    expect(task).toEqual({ ok: true, value: { count: 0, approximate: true, jql: 'project in (ITS) AND issuetype in (10012) AND cf[10114] is EMPTY', note: expect.stringMatching(/Approximate/) } });
  });
});



describe('fixture stage call counts', () => {
  it('each stage\u2019s records are the fixture\u2019s own and its calls are what the crawl makes for those records (not the live run\u2019s 72 and 73)', () => {
    const s = fixtureSnapshot();
    const st = fixtureStages();
    const custom = s.fields.length;
    const pages = (n: number, size: number) => Math.max(1, Math.ceil(n / size));
    // the records each stage counts
    expect(st.projects.count).toBe(s.projects.length);
    expect(st.fields.count).toBe(custom);
    expect(st.contexts.count).toBe(s.contexts.length);
    expect(st.screens.count).toBe(s.screens.length);
    expect(st.fieldSchemes.count).toBe(s.fieldSchemes.length);
    expect(st.workflows.count).toBe(s.workflows.length);
    expect(st.filters.count).toBe(s.filters.length);
    expect(st.boards.count).toBe(s.boards.length);
    expect(st.requestTypes.count).toBe(s.requestTypes.length);
    // the calls the crawl makes for them (src/crawl/*)
    const fieldsWith = (pred: (c: (typeof s.contexts)[number]) => boolean) => new Set(s.contexts.filter(pred).map((c) => c.fieldId)).size;
    const expected = {
      projects: 1,
      fields: pages(custom, 50) + 1, // field/search pages + GET /field
      contexts: custom + fieldsWith((c) => !c.isGlobalContext) + fieldsWith((c) => !c.isAnyIssueType),
      screens: custom + pages(s.screens.length, 100) + 1 + pages(s.projects.length, 50),
      fieldSchemes: 4 + 2 * s.fieldSchemes.length, // list, issue types, issue type scheme projects, mapping; projects + fields per scheme
      fieldConfigs: 0, // decided from the fieldSchemes outcome: no probe, as on the live run
      workflows: 1 + 2 * s.workflows.length + 1, // search, projectUsages + workflowSchemes per workflow, workflowscheme list
      filters: pages(s.filters.length, 100),
      boards: 2 + 3 * s.boards.length,
      requestTypes: 1 + 1 + s.requestTypes.length,
    };
    for (const [stage, calls] of Object.entries(expected)) expect(st[stage as keyof typeof st].calls, stage).toBe(calls);
    expect(st.contexts.calls).toBe(9);
    expect(st.screens.calls).toBe(11);
    const lines = traceLines({ runId: FIXTURE_RUN_ID, startedAt: s.asOf, finishedAt: s.asOf, state: 'done', stages: st, lastEventAt: s.asOf }, FIXTURE_RUN_ID).map((l) => l.text);
    expect(lines.some((l) => l.startsWith('Field contexts: done, 9 records in 9 calls'))).toBe(true);
    expect(lines.some((l) => l.startsWith('Screens: done, 5 records in 11 calls'))).toBe(true);
  });
});
