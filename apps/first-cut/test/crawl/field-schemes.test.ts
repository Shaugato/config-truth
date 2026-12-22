import { describe, expect, it } from 'vitest';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { fieldSchemesStage, parseSchemeItem } from '../../src/crawl/field-schemes';
import { fieldModelOf } from '../../src/impact/field-model';
import type { CrawlStatus, FieldSchemeItem, FieldSchemeRec } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import {
  FIELD_SCHEMES_RAW, FS_FIELDS, FS_PROJECTS, ISSUE_TYPES_RAW, ISSUE_TYPE_SCHEME_MAPPING_RAW, ISSUE_TYPE_SCHEME_PROJECTS_RAW, NONE_AVAILABLE_RAW, SCHEME_FIELDS_RAW,
  SCHEME_PROJECTS_RAW,
} from '../fixtures/jira/field-schemes';
import { RUN_ID, fakeCtx, seed } from './fake-ctx';
import type { FakeCtx } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const LIST = '/rest/api/3/config/fieldschemes';
const ITS_PROJECT = '/rest/api/3/issuetypescheme/project?projectId=10036&projectId=10037&projectId=10038&projectId=10039';
const ITS_MAPPING = '/rest/api/3/issuetypescheme/mapping?issueTypeSchemeId=10243&issueTypeSchemeId=10244&issueTypeSchemeId=10000';

function routes(over: { projects?: Record<string, unknown[]>; fields?: Record<string, unknown[]>; drop?: string[] } = {}): Route[] {
  const out: Route[] = [
    { path: LIST, paged: { items: FIELD_SCHEMES_RAW, style: 'offset', pageSize: 100 } },
    { path: '/rest/api/3/issuetype', body: ISSUE_TYPES_RAW },
    { path: ITS_PROJECT, paged: { items: ISSUE_TYPE_SCHEME_PROJECTS_RAW, style: 'offset', pageSize: 50 } },
    { path: ITS_MAPPING, paged: { items: ISSUE_TYPE_SCHEME_MAPPING_RAW, style: 'offset', pageSize: 5 } },
    { path: /^\/rest\/api\/3\/field\/search\?type=custom&id=/, body: NONE_AVAILABLE_RAW },
  ];
  for (const s of FIELD_SCHEMES_RAW) {
    const id = String(s.id);
    // scheme 1's fields come two per page, so its paging loop really runs
    out.push({ path: `${LIST}/${id}/projects`, paged: { items: over.projects?.[id] ?? SCHEME_PROJECTS_RAW[id] ?? [], style: 'offset', pageSize: 100 } });
    out.push({ path: `${LIST}/${id}/fields`, paged: { items: over.fields?.[id] ?? SCHEME_FIELDS_RAW[id] ?? [], style: 'offset', pageSize: id === '1' ? 2 : 100 } });
  }
  return out.filter((r) => !over.drop?.includes(String(r.path)));
}

async function seeded(f: FakeCtx): Promise<void> {
  await seed(f, 'projects', FS_PROJECTS);
  await seed(f, 'fields', FS_FIELDS);
}

const SIX = ['customfield_10114', 'customfield_10115', 'customfield_10116', 'customfield_10117', 'customfield_10118', 'customfield_10119'];

const EXPECTED_SCHEMES: FieldSchemeRec[] = [
  { id: '1', name: 'Default Field Scheme', description: null, isDefault: true, projectIds: ['10037', '10038'], fieldIds: ['customfield_10118', 'customfield_10011', 'customfield_10067'], reportedFieldsCount: 83 },
  { id: '2', name: 'Jira Service Management Field Configuration Scheme for Space CTSIT', description: null, isDefault: false, projectIds: [], fieldIds: ['customfield_10119'], reportedFieldsCount: 51 },
  { id: '3', name: 'Jira Service Management Field Configuration Scheme for Space CTSLAB', description: null, isDefault: false, projectIds: [], fieldIds: ['customfield_10117'], reportedFieldsCount: 50 },
  { id: '35', name: 'Jira Service Management Field Configuration Scheme for Space ITS', description: null, isDefault: false, projectIds: ['10039'], fieldIds: SIX, reportedFieldsCount: 43 },
  { id: '36', name: 'Quillbrook Apps field scheme', description: null, isDefault: false, projectIds: ['10036'], fieldIds: ['customfield_10114', 'customfield_10115', 'customfield_10116', 'customfield_10118', 'customfield_10119', 'customfield_10117'], reportedFieldsCount: 88 },
];

const EXPECTED_ITEMS: FieldSchemeItem[] = [
  { schemeId: '1', fieldId: 'customfield_10011', isRequired: null, workTypeIds: ['10000'], workTypeRequired: [{ workTypeId: '10000', isRequired: false }], canRemove: false, canChangeRequired: false },
  { schemeId: '1', fieldId: 'customfield_10067', isRequired: null, workTypeIds: ['10000', '10014'], workTypeRequired: [{ workTypeId: '10000', isRequired: false }, { workTypeId: '10014', isRequired: false }], canRemove: true, canChangeRequired: true },
  { schemeId: '36', fieldId: 'customfield_10114', isRequired: true, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true },
  { schemeId: '36', fieldId: 'customfield_10117', isRequired: null, workTypeIds: ['10015', '10012'], workTypeRequired: [{ workTypeId: '10015', isRequired: true }, { workTypeId: '10012', isRequired: false }], canRemove: true, canChangeRequired: true },
];

const INFO = 'fieldSchemes: 1 custom field is in no field scheme and is available in no company-managed project: Design (customfield_10040)';

describe('fieldSchemes stage', () => {
  it('writes the schemes with their live projects and recorded custom fields, the non-default items and the work types', async () => {
    const jira = fakeJira(routes());
    const f = fakeCtx(jira.fetch);
    await seeded(f);
    expect(await fieldSchemesStage.run(f.ctx)).toEqual({ done: true, count: 5 });
    expect(await f.ctx.read('fieldSchemes')).toEqual(EXPECTED_SCHEMES);
    expect(await f.ctx.read('fieldSchemeItems')).toEqual(EXPECTED_ITEMS);
    expect(await f.ctx.read('workTypes')).toEqual([
      { id: '10012', name: 'Task', subtask: false },
      { id: '10015', name: 'Bug', subtask: false },
      { id: '10000', name: 'Epic', subtask: false },
      { id: '10014', name: 'Story', subtask: false },
      { id: '10049', name: 'Incident', subtask: false },
      { id: '10003', name: 'Subtask', subtask: true },
      { id: '10100', name: 'Note', subtask: false },
    ]);
    expect(await f.ctx.read('projectWorkTypes')).toEqual([
      { projectId: '10036', workTypeIds: ['10012', '10015', '10000'] },
      { projectId: '10037', workTypeIds: ['10012', '10014', '10000'] },
      // PDASH has no issue type scheme row: the default scheme 10000
      { projectId: '10038', workTypeIds: ['10012', '10014', '10000'] },
      { projectId: '10039', workTypeIds: ['10049', '10012'] },
      // team-managed: the issue types scoped to it
      { projectId: '10040', workTypeIds: ['10100'] },
    ]);
    expect(f.warnings).toEqual([INFO]);
    // deleted:true rows are dropped (logged); a live project the app cannot see is warned (test/crawl/crawl-r73.test.ts)
    expect(f.logs.some((l) => l.includes('lists project 10002 as deleted'))).toBe(true);
  });

  it('counts a field held only by schemes no project uses as available nowhere (E2d)', async () => {
    const without = (id: string) => SCHEME_FIELDS_RAW[id]!.filter((r) => (r as { fieldId?: unknown }).fieldId !== 'customfield_10119');
    // Root cause stays only in scheme 2, whose project is gone
    const jira = fakeJira(routes({ fields: { '35': without('35'), '36': without('36') } }));
    const f = fakeCtx(jira.fetch);
    await seeded(f);
    await fieldSchemesStage.run(f.ctx);
    expect(f.warnings).toEqual(['fieldSchemes: 2 custom fields are in no field scheme that a project uses (1 only in schemes no project uses) and are available in no company-managed project: Root cause (customfield_10119), Design (customfield_10040)']);
  });

  it('names the custom fields available nowhere, up to 3, and counts the rest', async () => {
    const jira = fakeJira(routes());
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', FS_PROJECTS);
    const extra = [['customfield_10041', 'Vulnerability'], ['customfield_10200', ''], ['customfield_10201', 'Legacy code']].map(([id, name]) => ({ ...FS_FIELDS[0]!, id: id!, name: name! }));
    await seed(f, 'fields', [...FS_FIELDS, ...extra]);
    await fieldSchemesStage.run(f.ctx);
    // the info line keeps its prefix, so gapWarnings still leaves it out of notCovered; a field with no name shows its id
    expect(f.warnings).toEqual([
      'fieldSchemes: 4 custom fields are in no field scheme and are available in no company-managed project: Design (customfield_10040), Vulnerability (customfield_10041), customfield_10200, and 1 more',
    ]);
  });

  it('pages every /config/fieldschemes call by 100 with the experimental header, and makes the planned calls only', async () => {
    const jira = fakeJira(routes());
    const f = fakeCtx(jira.fetch);
    await seeded(f);
    await fieldSchemesStage.run(f.ctx);
    expect(jira.calls).toEqual([
      `${LIST}?startAt=0&maxResults=100`,
      '/rest/api/3/issuetype',
      `${ITS_PROJECT}&startAt=0&maxResults=50`,
      `${ITS_MAPPING}&startAt=0&maxResults=50`,
      `${ITS_MAPPING}&startAt=5&maxResults=50`,
      `${LIST}/1/projects?startAt=0&maxResults=100`,
      // the fake serves two a page; each page after the first overlaps the one before by one (pageOffsetOverlapping)
      `${LIST}/1/fields?startAt=0&maxResults=100`,
      `${LIST}/1/fields?startAt=1&maxResults=100`,
      `${LIST}/1/fields?startAt=2&maxResults=100`,
      `${LIST}/1/fields?startAt=3&maxResults=100`,
      `${LIST}/1/fields?startAt=4&maxResults=100`,
      `${LIST}/2/projects?startAt=0&maxResults=100`,
      `${LIST}/2/fields?startAt=0&maxResults=100`,
      `${LIST}/3/projects?startAt=0&maxResults=100`,
      `${LIST}/3/fields?startAt=0&maxResults=100`,
      `${LIST}/35/projects?startAt=0&maxResults=100`,
      `${LIST}/35/fields?startAt=0&maxResults=100`,
      `${LIST}/36/projects?startAt=0&maxResults=100`,
      `${LIST}/36/fields?startAt=0&maxResults=100`,
      // customfield_10011 is held by scheme 1 as a field it will not remove (Jira- or product-managed) and left out by
      // the schemes of ITS and APPS: those two projects are asked whether Jira makes it available there anyway
      '/rest/api/3/field/search?type=custom&id=customfield_10011&projectIds=10039&startAt=0&maxResults=50',
      '/rest/api/3/field/search?type=custom&id=customfield_10011&projectIds=10036&startAt=0&maxResults=50',
      // Design is held by no scheme a project uses: asked about per company-managed project, the service project first
      '/rest/api/3/field/search?type=custom&id=customfield_10040&projectIds=10039&startAt=0&maxResults=50',
      '/rest/api/3/field/search?type=custom&id=customfield_10040&projectIds=10036&startAt=0&maxResults=50',
      '/rest/api/3/field/search?type=custom&id=customfield_10040&projectIds=10037&startAt=0&maxResults=50',
      '/rest/api/3/field/search?type=custom&id=customfield_10040&projectIds=10038&startAt=0&maxResults=50',
    ]);
    expect(f.ctx.counter.calls).toBe(jira.calls.length);
    jira.calls.forEach((c, i) => {
      if (c.startsWith(LIST)) expect(jira.headers[i]?.['X-ExperimentalApi'], c).toBe('opt-in');
    });
  });

  it('drops deleted and unknown projects, system fields and trashed fields', async () => {
    const jira = fakeJira(routes());
    const f = fakeCtx(jira.fetch);
    await seeded(f);
    await fieldSchemesStage.run(f.ctx);
    const schemes = await f.ctx.read('fieldSchemes');
    const all = schemes.flatMap((s) => s.projectIds);
    for (const gone of ['10002', '10000', '10003', '10004']) expect(all).not.toContain(gone);
    const fieldIds = schemes.flatMap((s) => s.fieldIds);
    expect(fieldIds).not.toContain('customfield_10047');
    expect(fieldIds).not.toContain('summary');
    expect(fieldIds).not.toContain('assignee');
    expect((await f.ctx.read('fieldSchemeItems')).map((it) => it.fieldId)).not.toContain('customfield_10047');
  });

  it('normalises number and string ids: scheme ids, project ids, restricted and per-work-type ids', async () => {
    const jira = fakeJira(routes({ projects: { '35': [{ id: 10039, key: 'ITS', deleted: false }] } }));
    const f = fakeCtx(jira.fetch);
    await seeded(f);
    await fieldSchemesStage.run(f.ctx);
    const schemes = await f.ctx.read('fieldSchemes');
    expect(schemes.map((s) => s.id)).toEqual(['1', '2', '3', '35', '36']);
    expect(schemes.find((s) => s.id === '35')?.projectIds).toEqual(['10039']);
    const effort = (await f.ctx.read('fieldSchemeItems')).find((it) => it.schemeId === '36' && it.fieldId === 'customfield_10117');
    expect(effort?.workTypeIds).toEqual(['10015', '10012']);
    expect(effort?.workTypeRequired).toEqual([{ workTypeId: '10015', isRequired: true }, { workTypeId: '10012', isRequired: false }]);
  });

  it('a restricted item (no parameters) gives isRequired null and its work types', () => {
    const raw = SCHEME_FIELDS_RAW['1']!.find((x) => (x as { fieldId: string }).fieldId === 'customfield_10011');
    expect(parseSchemeItem('1', raw)).toEqual(EXPECTED_ITEMS[0]);
  });

  it('keeps an item only when the field is held in a non-default way', () => {
    const base = { fieldId: 'customfield_10114', allowedOperations: ['ADD', 'REMOVE', 'CHANGE_REQUIRED', 'CHANGE_DESCRIPTION'], parameters: { isRequired: false } };
    expect(parseSchemeItem('36', base)).toBeNull();
    expect(parseSchemeItem('36', { ...base, parameters: { isRequired: true } })?.isRequired).toBe(true);
    expect(parseSchemeItem('36', { ...base, allowedOperations: ['ADD', 'CHANGE_REQUIRED'] })).toMatchObject({ canRemove: false, canChangeRequired: true });
    expect(parseSchemeItem('36', { ...base, allowedOperations: ['ADD', 'REMOVE'] })).toMatchObject({ canRemove: true, canChangeRequired: false });
    // a per-work-type override on an unrestricted field
    expect(parseSchemeItem('36', { ...base, workTypeParameters: [{ workTypeId: 10015, isRequired: true }] })).toMatchObject({
      isRequired: false,
      workTypeIds: [],
      workTypeRequired: [{ workTypeId: '10015', isRequired: true }],
    });
    // parameters without isRequired: Jira did not say, so it is not "optional"
    expect(parseSchemeItem('36', { ...base, parameters: { rendererType: 'x' } })?.isRequired).toBeNull();
  });

  it('checkpoints after scheme 2 of 5 and resumes without reading the list, the work types or schemes 1-2 again', async () => {
    const jira = fakeJira(routes());
    const first = fakeCtx(jira.fetch, { outOfTimeAfter: 2 });
    await seeded(first);
    expect(await fieldSchemesStage.run(first.ctx)).toEqual({ done: false, cursor: '2', count: 5 });
    const partial = await first.ctx.read('fieldSchemes');
    expect(partial.map((s) => s.id)).toEqual(['1', '2', '3', '35', '36']);
    expect(partial.slice(0, 2)).toEqual(EXPECTED_SCHEMES.slice(0, 2));
    expect(partial.slice(2).every((s) => s.projectIds.length === 0 && s.fieldIds.length === 0)).toBe(true);
    expect(await first.ctx.read('fieldSchemeItems')).toEqual(EXPECTED_ITEMS.slice(0, 2));
    expect(first.warnings).toEqual([]);
    const callsBefore = jira.calls.length;

    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '2' });
    expect(await fieldSchemesStage.run(second.ctx)).toEqual({ done: true, count: 5 });
    expect(await second.ctx.read('fieldSchemes')).toEqual(EXPECTED_SCHEMES);
    expect(await second.ctx.read('fieldSchemeItems')).toEqual(EXPECTED_ITEMS);
    expect((await second.ctx.read('projectWorkTypes')).map((p) => p.projectId)).toEqual(['10036', '10037', '10038', '10039', '10040']);
    expect(second.warnings).toEqual([INFO]);
    const resumed = jira.calls.slice(callsBefore);
    // schemes 3, 35 and 36, then the product field 10011 outside the schemes of ITS and APPS, then the availability of
    // Design in the four company-managed projects
    expect(resumed.slice(0, 6).every((c) => /\/config\/fieldschemes\/(3|35|36)\/(projects|fields)\?/.test(c))).toBe(true);
    expect(resumed.slice(6, 8).every((c) => c.startsWith('/rest/api/3/field/search?type=custom&id=customfield_10011&projectIds='))).toBe(true);
    expect(resumed.slice(8).every((c) => c.startsWith('/rest/api/3/field/search?type=custom&id=customfield_10040&projectIds='))).toBe(true);
    expect(resumed).toHaveLength(12);
  });

  it('a resume that re-reads a scheme replaces its items instead of doubling them', async () => {
    const jira = fakeJira(routes());
    const f = fakeCtx(jira.fetch, { cursor: '3' });
    await seeded(f);
    await seed(f, 'fieldSchemes', EXPECTED_SCHEMES.map((s) => (s.id === '36' ? { ...s, fieldIds: ['stale'] } : s)));
    await seed(f, 'fieldSchemeItems', [...EXPECTED_ITEMS, { ...EXPECTED_ITEMS[2]!, fieldId: 'customfield_99999' }]);
    expect(await fieldSchemesStage.run(f.ctx)).toEqual({ done: true, count: 5 });
    expect(await f.ctx.read('fieldSchemes')).toEqual(EXPECTED_SCHEMES);
    expect(await f.ctx.read('fieldSchemeItems')).toEqual(EXPECTED_ITEMS);
  });

  it('a 404 on one scheme\'s projects or fields leaves that scheme out (deleted during the crawl), never recorded empty', async () => {
    const jira = fakeJira(routes({ drop: [`${LIST}/3/fields`, `${LIST}/2/projects`] }));
    const f = fakeCtx(jira.fetch);
    await seeded(f);
    // the last scheme is read and two were left out: the stage checkpoints before its closing check (which calls Jira),
    // so the cursor, not the stored list, says a scheme was left out
    expect(await fieldSchemesStage.run(f.ctx)).toEqual({ done: false, cursor: '3:gone=2', count: 3 });
    const closing = fakeCtx(jira.fetch, { store: f.store, kvs: f.kvs, cursor: '3:gone=2' });
    expect(await fieldSchemesStage.run(closing.ctx)).toEqual({ done: true, count: 3 });
    expect(closing.warnings.filter((w) => /custom fields? (?:is|are) /.test(w))).toEqual([]);
    const schemes = await f.ctx.read('fieldSchemes');
    expect(schemes.map((s) => s.id)).toEqual(['1', '35', '36']);
    expect(schemes).toEqual(EXPECTED_SCHEMES.filter((s) => s.id !== '2' && s.id !== '3'));
    expect((await f.ctx.read('fieldSchemeItems')).every((it) => it.schemeId !== '2' && it.schemeId !== '3')).toBe(true);
    expect(f.warnings).toEqual([
      'fieldSchemes: 404 on /rest/api/3/config/fieldschemes/2/projects; scheme 2 (Jira Service Management Field Configuration Scheme for Space CTSIT) was not found, so it is left out (it was probably deleted during the crawl)',
      'fieldSchemes: 404 on /rest/api/3/config/fieldschemes/3/fields; scheme 3 (Jira Service Management Field Configuration Scheme for Space CTSLAB) was not found, so it is left out (it was probably deleted during the crawl)',
    ]);
    // the fields of scheme 2 are not asked for once its projects answered 404; the no-scheme count is not claimed
    expect(jira.calls.some((c) => c.startsWith(`${LIST}/2/fields`))).toBe(false);
  });

  it.each([400, 403])('a %i on one scheme\'s fields fails the stage instead of recording the scheme as holding nothing', async (status) => {
    const all = routes();
    const at = all.findIndex((r) => r.path === `${LIST}/35/fields`);
    all.splice(at, 1, { path: `${LIST}/35/fields`, status });
    const jira = fakeJira(all);
    const f = fakeCtx(jira.fetch);
    await seeded(f);
    await expect(fieldSchemesStage.run(f.ctx)).rejects.toMatchObject({ status });
    expect(f.warnings.some((w) => /has no field scheme/.test(w))).toBe(false);

    // through the consumer: failed, so the field model is unknown and the resolver refuses field-scheme changes
    const run: CrawlStatus = { runId: RUN_ID, startedAt: '2026-12-20T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(RUN_ID, '').stages, lastEventAt: null };
    run.stages.projects.status = 'done';
    run.stages.fields.status = 'done';
    await f.store.setCurrent(run);
    await runCrawlEvent({ runId: RUN_ID, stage: 'fieldSchemes' }, { store: f.store, fetch: jira.fetch, runners: [fieldSchemesStage], enqueue: async () => undefined, now: () => new Date() });
    const after = await f.store.getCurrent();
    expect(after?.stages.fieldSchemes.status).toBe('failed');
    expect(after?.stages.fieldSchemes.error).toMatch(new RegExp(`${status}`));
    expect(fieldModelOf(after!)).toBe('unknown');
  });

  it('a 400 on one scheme\'s projects fails the stage too', async () => {
    const all = routes();
    const at = all.findIndex((r) => r.path === `${LIST}/36/projects`);
    all.splice(at, 1, { path: `${LIST}/36/projects`, status: 400 });
    const f = fakeCtx(fakeJira(all).fetch);
    await seeded(f);
    await expect(fieldSchemesStage.run(f.ctx)).rejects.toMatchObject({ status: 400 });
  });

  it('a checkpoint after a scheme left out on a 404 points the cursor at the next scheme of the stored list', async () => {
    const jira = fakeJira(routes({ drop: [`${LIST}/2/projects`] }));
    const first = fakeCtx(jira.fetch, { outOfTimeAfter: 2 });
    await seeded(first);
    // schemes 1 and 2 read (2 gone); the stored list is 1, 3, 35, 36 and the next one, 3, is at index 1
    // (`:gone=1` carries the 404 across the checkpoint; see the next test)
    expect(await fieldSchemesStage.run(first.ctx)).toEqual({ done: false, cursor: '1:gone=1', count: 4 });
    expect((await first.ctx.read('fieldSchemes')).map((s) => s.id)).toEqual(['1', '3', '35', '36']);
    const callsBefore = jira.calls.length;
    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '1:gone=1' });
    expect(await fieldSchemesStage.run(second.ctx)).toEqual({ done: true, count: 4 });
    expect(await second.ctx.read('fieldSchemes')).toEqual(EXPECTED_SCHEMES.filter((s) => s.id !== '2'));
    expect(await second.ctx.read('fieldSchemeItems')).toEqual(EXPECTED_ITEMS);
    const resumed = jira.calls.slice(callsBefore);
    // schemes 3, 35 and 36, and the product field 10011 outside the schemes of ITS and APPS (that read does not hang
    // on the schemes left out); a scheme was left out on a 404, so no count is claimed and Design's availability is
    // not read
    expect(resumed.slice(0, 6).every((c) => /\/config\/fieldschemes\/(3|35|36)\/(projects|fields)\?/.test(c))).toBe(true);
    expect(resumed.slice(6).every((c) => c.startsWith('/rest/api/3/field/search?type=custom&id=customfield_10011&projectIds='))).toBe(true);
    expect(resumed).toHaveLength(8);
  });

  it('withholds the "in no field scheme" count after a scheme was left out on a 404, wherever the checkpoints fall', async () => {
    // one invocation: scheme 2 is left out, so the count is not claimed
    const oneShotJira = fakeJira(routes({ drop: [`${LIST}/2/projects`] }));
    const oneShot = fakeCtx(oneShotJira.fetch);
    await seeded(oneShot);
    // it read the last scheme after leaving one out: it checkpoints, and the closing check runs from that cursor
    expect(await fieldSchemesStage.run(oneShot.ctx)).toEqual({ done: false, cursor: '4:gone=1', count: 4 });
    const oneShotClose = fakeCtx(oneShotJira.fetch, { store: oneShot.store, kvs: oneShot.kvs, cursor: '4:gone=1' });
    expect(await fieldSchemesStage.run(oneShotClose.ctx)).toEqual({ done: true, count: 4 });
    expect([...oneShot.warnings, ...oneShotClose.warnings].filter((w) => /custom field/.test(w))).toEqual([]);

    // the same site, one checkpoint after every scheme: the 404 falls in the first invocation, the count in the last
    let cursor: string | null = null;
    const jira = fakeJira(routes({ drop: [`${LIST}/2/projects`] }));
    let f = fakeCtx(jira.fetch, { outOfTimeAfter: 1 });
    await seeded(f);
    const warnings: string[] = [];
    const cursors: string[] = [];
    for (let guard = 0; guard < 10; guard++) {
      const r = await fieldSchemesStage.run(f.ctx);
      warnings.push(...f.warnings);
      if (r.done) break;
      cursor = r.cursor;
      cursors.push(cursor);
      f = fakeCtx(jira.fetch, { store: f.store, kvs: f.kvs, cursor, outOfTimeAfter: 1 });
    }
    expect(cursors).toEqual(['1', '1:gone=1', '2:gone=1', '3:gone=1']);
    expect(warnings.filter((w) => /custom field/.test(w))).toEqual([]);
    expect(await f.ctx.read('fieldSchemes')).toEqual(EXPECTED_SCHEMES.filter((s) => s.id !== '2'));

    // with no scheme left out, a split run still states the count, as one invocation does
    const clean = fakeJira(routes());
    let g = fakeCtx(clean.fetch, { outOfTimeAfter: 1 });
    await seeded(g);
    const cleanWarnings: string[] = [];
    for (let guard = 0; guard < 10; guard++) {
      const r = await fieldSchemesStage.run(g.ctx);
      cleanWarnings.push(...g.warnings);
      if (r.done) break;
      expect(r.cursor).not.toMatch(/gone/);
      g = fakeCtx(clean.fetch, { store: g.store, kvs: g.kvs, cursor: r.cursor, outOfTimeAfter: 1 });
    }
    expect(cleanWarnings).toEqual([INFO]);
  });

  it('warns about a company-managed project in no scheme or in two, never about a team-managed one', async () => {
    const jira = fakeJira(routes({ projects: { '36': [], '35': [{ id: '10039', key: 'ITS', deleted: false }, { id: '10037', key: 'PAPI', deleted: false }] } }));
    const f = fakeCtx(jira.fetch);
    await seeded(f);
    await fieldSchemesStage.run(f.ctx);
    expect(f.warnings).toEqual([
      'fieldSchemes: project APPS has no field scheme; field availability there is unknown',
      'fieldSchemes: project PAPI is listed on schemes 1, 35; the app cannot tell which one Jira uses',
      INFO,
    ]);
  });

  it('a 400/403/404 on the work type reads is a warning; the schemes are still read', async () => {
    const jira = fakeJira(routes({ drop: [ITS_MAPPING] }));
    const f = fakeCtx(jira.fetch);
    await seeded(f);
    expect(await fieldSchemesStage.run(f.ctx)).toEqual({ done: true, count: 5 });
    expect(await f.ctx.read('workTypes')).toEqual([]);
    expect(await f.ctx.read('projectWorkTypes')).toEqual([]);
    expect(await f.ctx.read('fieldSchemes')).toEqual(EXPECTED_SCHEMES);
    expect(f.warnings[0]).toBe(`fieldSchemes: 404 on ${ITS_MAPPING}; the work types of each project could not be read`);
  });

  it.each([
    [404, 'fieldSchemes: 404 on first call /rest/api/3/config/fieldschemes; this site still uses field configurations (read by fieldConfigs)', 'fieldConfigurations'],
    [403, "fieldSchemes: 403 on first call /rest/api/3/config/fieldschemes; the app may not read field schemes, so the site's field model is unknown", 'unknown'],
    [401, "fieldSchemes: 401 on first call /rest/api/3/config/fieldschemes; the app may not read field schemes, so the site's field model is unknown", 'unknown'],
  ] as const)('a %i on the first call writes nothing, and the consumer marks the stage skipped', async (status, warning, model) => {
    const jira = fakeJira([{ path: LIST, status }]);
    const f = fakeCtx(jira.fetch);
    await seeded(f);
    expect(await fieldSchemesStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(f.warnings).toEqual([warning]);
    for (const key of ['fieldSchemes', 'fieldSchemeItems', 'workTypes', 'projectWorkTypes'] as const) expect(await f.ctx.read(key)).toEqual([]);
    expect(jira.calls).toHaveLength(1);

    // through the consumer: skipped, not done, and the field model follows from the warning
    const run: CrawlStatus = { runId: RUN_ID, startedAt: '2026-12-20T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(RUN_ID, '').stages, lastEventAt: null };
    run.stages.projects.status = 'done';
    run.stages.fields.status = 'done';
    await f.store.setCurrent(run);
    await runCrawlEvent({ runId: RUN_ID, stage: 'fieldSchemes' }, { store: f.store, fetch: jira.fetch, runners: [fieldSchemesStage], enqueue: async () => undefined, now: () => new Date() });
    const after = await f.store.getCurrent();
    expect(after?.stages.fieldSchemes).toMatchObject({ status: 'skipped', count: 0, warnings: [warning] });
    expect(fieldModelOf(after!)).toBe(model);
  });

});
