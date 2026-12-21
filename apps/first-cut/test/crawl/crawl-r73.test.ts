// Regressions (crawl).
// 1. GET /config/fieldschemes/{id}/projects lists a live project (deleted:false) that project/search did
//    not return to the app (no Browse permission for the app there, archived, or created during the crawl). The row was
//    dropped with a log line only, so a scheme used only by such projects read as "used by no project": the
//    consistency check counted its fields as available in no company-managed project, and the engine said "no live
//    project uses the scheme". Now each such project is a warning that names the scheme (a gap under Not covered), the
//    scheme counts as in use in the consistency check (also across checkpoints), and unseenProjectSchemeIds lets the
//    engine tell which schemes have such a project.
// 2. the account-id/email fallback of jql-redact.ts rewrote saved-filter clause values, so
//    `filter = "ops@quillbrook.example"` was stored as `filter = "(user)"`: the inclusion was lost and the filters stage
//    warned 'no filter "(user)" is visible to the app'. Saved-filter and project clause values are now kept as written.
import { describe, expect, it } from 'vitest';
import { fieldSchemesStage, parseSchemesCursor, schemesCursor, unseenProjectSchemeIds, unseenProjectWarning } from '../../src/crawl/field-schemes';
import { filtersStage, parseFilter } from '../../src/crawl/filters';
import { redactJqlUsers } from '../../src/crawl/jql-redact';
import { jqlProjectSet } from '../../src/crawl/jql-refs';
import { gapWarnings } from '../../src/impact/text';
import type { StageMeta } from '../../src/model/types';
import { scrubStoredRecords } from '../../src/store/snapshot-store';
import {
  FIELD_SCHEMES_RAW, FS_FIELDS, FS_PROJECTS, ISSUE_TYPES_RAW, ISSUE_TYPE_SCHEME_MAPPING_RAW, ISSUE_TYPE_SCHEME_PROJECTS_RAW, NONE_AVAILABLE_RAW, SCHEME_FIELDS_RAW,
  SCHEME_PROJECTS_RAW,
} from '../fixtures/jira/field-schemes';
import { FIELDS, SYSTEM_FIELDS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const LIST = '/rest/api/3/config/fieldschemes';

/** The field-schemes site of test/fixtures/jira/field-schemes.ts; `projectIds`: the projects project/search returned. */
function schemeSite(projectIds: readonly string[], projects: Record<string, unknown[]> = {}): Route[] {
  const companyManaged = FS_PROJECTS.filter((p) => !p.simplified && projectIds.includes(p.id)).map((p) => `projectId=${p.id}`).join('&');
  const out: Route[] = [
    { path: LIST, paged: { items: FIELD_SCHEMES_RAW, style: 'offset', pageSize: 100 } },
    { path: '/rest/api/3/issuetype', body: ISSUE_TYPES_RAW },
    { path: `/rest/api/3/issuetypescheme/project?${companyManaged}`, paged: { items: ISSUE_TYPE_SCHEME_PROJECTS_RAW, style: 'offset', pageSize: 50 } },
    { path: '/rest/api/3/issuetypescheme/mapping?issueTypeSchemeId=10000', paged: { items: ISSUE_TYPE_SCHEME_MAPPING_RAW.filter((m) => m.issueTypeSchemeId === '10000'), style: 'offset', pageSize: 50 } },
    { path: '/rest/api/3/issuetypescheme/mapping?issueTypeSchemeId=10243&issueTypeSchemeId=10244&issueTypeSchemeId=10000', paged: { items: ISSUE_TYPE_SCHEME_MAPPING_RAW, style: 'offset', pageSize: 50 } },
    { path: /^\/rest\/api\/3\/field\/search\?type=custom&id=/, body: NONE_AVAILABLE_RAW },
  ];
  for (const s of FIELD_SCHEMES_RAW) {
    const id = String(s.id);
    out.push({ path: `${LIST}/${id}/projects`, paged: { items: projects[id] ?? SCHEME_PROJECTS_RAW[id] ?? [], style: 'offset', pageSize: 100 } });
    out.push({ path: `${LIST}/${id}/fields`, paged: { items: SCHEME_FIELDS_RAW[id] ?? [], style: 'offset', pageSize: 100 } });
  }
  return out;
}

/** APPS (10036, scheme 36) and ITS (10039, scheme 35) are live on their schemes but project/search did not return them. */
const VISIBLE = FS_PROJECTS.filter((p) => p.id !== '10036' && p.id !== '10039').map((p) => p.id);
const APPS_UNSEEN = 'fieldSchemes: no project APPS (10036) is visible to the app, but it uses field scheme 36 (Quillbrook Apps field scheme), so the app does not read that project\'s screen scheme, workflow scheme or issues, and a report names it only where a filter, board, automation rule or workflow lists it (the app may lack Browse permission there, or the project is archived or was created during the crawl)';
const ITS_UNSEEN = 'fieldSchemes: no project ITS (10039) is visible to the app, but it uses field scheme 35 (Jira Service Management Field Configuration Scheme for Space ITS), so the app does not read that project\'s screen scheme, workflow scheme or issues, and a report names it only where a filter, board, automation rule or workflow lists it (the app may lack Browse permission there, or the project is archived or was created during the crawl)';
/**
 * Design (customfield_10040) is in no scheme at all: the one field available in no project the app asked. A live
 * project the app cannot see uses a field scheme, and Jira can make a product field available there outside its scheme,
 * so the claim covers only the projects the app can see.
 */
const DESIGN_ONLY = 'fieldSchemes: 1 custom field is in no field scheme and is available in no company-managed project the app can see: Design (customfield_10040)';

function meta(warnings: string[]): StageMeta {
  return { stage: 'fieldSchemes', status: 'done', cursor: null, count: 0, startedAt: null, finishedAt: null, error: null, warnings } as unknown as StageMeta;
}

describe('a live project on a field scheme that the app cannot see', () => {
  it('warns once per such project, names its scheme, and counts the scheme as in use (no false "available in no company-managed project")', async () => {
    const jira = fakeJira(schemeSite(VISIBLE));
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', FS_PROJECTS.filter((p) => VISIBLE.includes(p.id)));
    await seed(f, 'fields', FS_FIELDS);
    expect(await fieldSchemesStage.run(f.ctx)).toEqual({ done: true, count: 5 });
    const schemes = await f.ctx.read('fieldSchemes');
    // projectIds keep their contract (projects the projects stage recorded); the warnings carry the rest
    expect(schemes.find((s) => s.id === '36')?.projectIds).toEqual([]);
    expect(schemes.find((s) => s.id === '35')?.projectIds).toEqual([]);
    expect(f.warnings).toEqual([ITS_UNSEEN, APPS_UNSEEN, DESIGN_ONLY]);
    expect(f.warnings.join('\n')).not.toMatch(/Severity \(customfield_10114\)/);
  });

  it('the warning is a gap under Not covered, and unseenProjectSchemeIds reads the schemes back', () => {
    const warnings = [ITS_UNSEEN, APPS_UNSEEN, DESIGN_ONLY];
    expect(gapWarnings(meta(warnings))).toEqual([ITS_UNSEEN, APPS_UNSEEN]);
    expect(unseenProjectSchemeIds(warnings)).toEqual({ schemeIds: new Set(['35', '36']), maybeMore: false });
    // a scheme name holding a semicolon or brackets does not break either reading
    const odd = unseenProjectWarning({ id: '77', name: 'Ops; (legacy) scheme' }, '10500', null);
    expect(odd.startsWith('fieldSchemes: no project 10500 is visible to the app, but it uses field scheme 77 (Ops; (legacy) scheme)')).toBe(true);
    expect(gapWarnings(meta([odd]))).toEqual([odd]);
    expect(unseenProjectSchemeIds([odd]).schemeIds).toEqual(new Set(['77']));
    // past the warning cap a scheme's warning may have been dropped: the engine is told
    expect(unseenProjectSchemeIds([APPS_UNSEEN, '… and 3 more warnings not kept']).maybeMore).toBe(true);
  });

  it('a project created during the crawl (deleted:false, not recorded) is warned, a deleted:true row is only logged', async () => {
    const jira = fakeJira(schemeSite(FS_PROJECTS.map((p) => p.id), {
      '1': [...(SCHEME_PROJECTS_RAW['1'] ?? []), { id: '10099', key: 'NEW', name: 'Created mid-crawl', deleted: false }],
    }));
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', FS_PROJECTS);
    await seed(f, 'fields', FS_FIELDS);
    await fieldSchemesStage.run(f.ctx);
    expect(f.warnings).toEqual([
      'fieldSchemes: no project NEW (10099) is visible to the app, but it uses field scheme 1 (Default Field Scheme), so the app does not read that project\'s screen scheme, workflow scheme or issues, and a report names it only where a filter, board, automation rule or workflow lists it (the app may lack Browse permission there, or the project is archived or was created during the crawl)',
      DESIGN_ONLY,
    ]);
    expect(f.warnings.join('\n')).not.toMatch(/10002|10000\)/);
    expect(f.logs.some((l) => l.includes('lists project 10002 as deleted'))).toBe(true);
  });

  it('keeps counting such a scheme as in use across checkpoints (the cursor carries :unseen=<ids>)', async () => {
    const jira = fakeJira(schemeSite(VISIBLE));
    let f = fakeCtx(jira.fetch, { outOfTimeAfter: 1 });
    await seed(f, 'projects', FS_PROJECTS.filter((p) => VISIBLE.includes(p.id)));
    await seed(f, 'fields', FS_FIELDS);
    const warnings: string[] = [];
    const cursors: string[] = [];
    for (let guard = 0; guard < 10; guard++) {
      const r = await fieldSchemesStage.run(f.ctx);
      warnings.push(...f.warnings);
      if (r.done) break;
      cursors.push(r.cursor);
      f = fakeCtx(jira.fetch, { store: f.store, kvs: f.kvs, cursor: r.cursor, outOfTimeAfter: 1 });
    }
    // schemes 1, 2, 3, 35, 36: scheme 35 (ITS) is read by the fourth invocation, 36 (APPS) by the last
    expect(cursors).toEqual(['1', '2', '3', '4:unseen=35']);
    expect(warnings).toEqual([ITS_UNSEEN, APPS_UNSEEN, DESIGN_ONLY]);
  });

  it('parses and writes the cursor flags, old cursors included', () => {
    expect(parseSchemesCursor('3')).toEqual({ index: 3, goneEarlier: false, goneCount: 0, unseenEarlier: [] });
    // a cursor written before the count reads as one scheme left out
    expect(parseSchemesCursor('3:gone')).toEqual({ index: 3, goneEarlier: true, goneCount: 1, unseenEarlier: [] });
    expect(parseSchemesCursor('3:gone=2:unseen=35,36')).toEqual({ index: 3, goneEarlier: true, goneCount: 2, unseenEarlier: ['35', '36'] });
    expect(schemesCursor(3, 0, ['35'])).toBe('3:unseen=35');
    expect(schemesCursor(3, 2, ['35', '36'])).toBe('3:gone=2:unseen=35,36');
    expect(parseSchemesCursor(schemesCursor(2, 0, ['a:b', 'c,d']))).toEqual({ index: 2, goneEarlier: false, goneCount: 0, unseenEarlier: ['a:b', 'c,d'] });
  });
});

const FILTER_PATH = '/rest/api/3/filter/search?expand=jql,sharePermissions,subscriptions,favouritedCount&overrideSharePermissions=true&orderBy=id';

describe('saved-filter and project clause values are kept as written', () => {
  it('a filter named with an email address is still followed by the filters that include it', async () => {
    const sev = FIELDS.find((x) => x.name === 'Severity')!;
    const raw = [
      { id: '10100', name: 'ops@quillbrook.example', jql: 'Severity = Critical', sharePermissions: [], subscriptions: [], favouritedCount: 0 },
      { id: '10101', name: 'Open ops incidents', jql: 'filter = "ops@quillbrook.example" AND status != Done', sharePermissions: [], subscriptions: [], favouritedCount: 0 },
      { id: '10102', name: 'Same, by id', jql: 'filter = 10100 AND status != Done', sharePermissions: [], subscriptions: [], favouritedCount: 0 },
      { id: '10103', name: 'Either', jql: 'savedFilter in ("ops@quillbrook.example", 10102) OR request = ops@quillbrook.example', sharePermissions: [], subscriptions: [], favouritedCount: 0 },
    ];
    const f = fakeCtx(fakeJira([{ path: FILTER_PATH, paged: { items: raw, style: 'offset', pageSize: 100 } }]).fetch);
    await seed(f, 'fields', FIELDS);
    await seed(f, 'systemFields', SYSTEM_FIELDS);
    await filtersStage.run(f.ctx);
    const stored = await f.ctx.read('filters');
    expect(stored.find((x) => x.id === '10101')?.jql).toBe('filter = "ops@quillbrook.example" AND status != Done');
    expect(stored.find((x) => x.id === '10103')?.jql).toBe('savedFilter in ("ops@quillbrook.example", 10102) OR request = ops@quillbrook.example');
    const refs = await f.ctx.read('jqlFieldRefs');
    expect(refs.filter((r) => r.fieldId === sev.id).map((r) => `${r.sourceId} ${r.asWritten}`)).toEqual([
      '10100 Severity',
      '10101 filter = 10100 -> Severity',
      '10102 filter = 10100 -> Severity',
      '10103 filter = 10100 -> Severity',
      '10103 filter = 10102 -> filter = 10100 -> Severity',
    ]);
    expect(f.warnings).toEqual([]);
  });

  it('only the values of those clauses are kept: user clauses, user functions and free text are still redacted', () => {
    expect(redactJqlUsers('filter = "ops@quillbrook.example" AND assignee = "jane@quillbrook.example"'))
      .toBe('filter = "ops@quillbrook.example" AND assignee = "(user)"');
    expect(redactJqlUsers('project = "ops@quillbrook.example" AND summary ~ "ask jane@quillbrook.example" AND reporter in (5b10a2844c20165700ede21f)'))
      .toBe('project = "ops@quillbrook.example" AND summary ~ "ask (user)" AND reporter in ("(user)")');
    expect(redactJqlUsers('project in projectsLeadByUser("jane@quillbrook.example") OR filter != 5b10a2844c20165700ede21f'))
      .toBe('project in projectsLeadByUser("(user)") OR filter != 5b10a2844c20165700ede21f');
    // a later clause of another field is redacted again
    expect(redactJqlUsers('filter = 10052 AND labels = jane@quillbrook.example')).toBe('filter = 10052 AND labels = "(user)"');
    // applying it twice gives the same text
    const once = redactJqlUsers('searchRequest = "ops@quillbrook.example" OR watcher = jane@quillbrook.example');
    expect(redactJqlUsers(once)).toBe(once);
  });

  it('parseFilter and the store scrub keep the clause, and jqlProjectSet still resolves a project named with an email', () => {
    const rec = parseFilter({ id: '10101', name: 'Open ops incidents', jql: 'filter = "ops@quillbrook.example"' });
    expect(rec?.jql).toBe('filter = "ops@quillbrook.example"');
    const { records, changed } = scrubStoredRecords('filters', [rec]);
    expect(changed).toBe(false);
    expect(records).toEqual([rec]);
    const stored = redactJqlUsers('project = "ops@quillbrook.example"');
    expect(jqlProjectSet(stored, (v) => (v === 'ops@quillbrook.example' ? '10500' : null))).toEqual(['10500']);
  });
});
