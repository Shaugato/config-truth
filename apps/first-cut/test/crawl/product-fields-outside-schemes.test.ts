// Jira makes some product fields available in a project whose field scheme does not hold them. Read-only reads on the
// test site, 22 Dec 2026: JSM's Status pages (customfield_10043) and Incident manager (customfield_10044) are held,
// ADD only (a field the scheme will not remove), by the default scheme 1 (the software and business projects) and by
// scheme 36 (APPS), not by scheme 35 (the service project ITS), yet
// GET /rest/api/3/field/search?type=custom&id=customfield_10043&id=customfield_10044&projectIds=10039 lists both. Asked
// the same way, ITS lists no other field those schemes hold ADD only, and APPS, PAPI and PDASH have nothing to ask
// (their schemes hold every such field). The fieldSchemes stage names those projects per field, so the snapshot no
// longer reads as "these fields are available only where a field scheme holds them".
import { describe, expect, it } from 'vitest';
import { AVAILABILITY_PATH, MAX_OUTSIDE_SCHEME_CALLS, OUTSIDE_SCHEME_PREFIX, fieldSchemesStage, outsideSchemeWarnings } from '../../src/crawl/field-schemes';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { FieldRec, ProjectRec } from '../../src/model/types';
import { fakeCtx, seed } from './fake-ctx';

const LIST = '/rest/api/3/config/fieldschemes';

function ok(body: unknown): JiraResponse {
  return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) };
}
function refused(code: number): JiraResponse {
  return { status: code, headers: { get: () => null }, text: async () => JSON.stringify({ errorMessages: ['refused'] }) };
}
const page = (values: unknown[]) => ok({ startAt: 0, maxResults: 100, total: values.length, isLast: true, values });

function field(id: string, name: string): FieldRec {
  return {
    id, name, typeKey: null, schemaType: null, schemaItems: null, searcherKey: null, isLocked: false, lastUsedType: null, lastUsedAt: null,
    screensCount: null, contextsCount: null, description: null, clauseNames: [`cf[${id.replace('customfield_', '')}]`, name],
  };
}

const APPS: ProjectRec = { id: '10036', key: 'APPS', name: 'Harbour Apps', typeKey: 'software', simplified: false };
const PAPI: ProjectRec = { id: '10037', key: 'PAPI', name: 'Platform API', typeKey: 'software', simplified: false };
const PDASH: ProjectRec = { id: '10038', key: 'PDASH', name: 'Partner Dashboard', typeKey: 'business', simplified: false };
const ITS: ProjectRec = { id: '10039', key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', simplified: false };

const SEVERITY = field('customfield_10114', 'Severity');
const STATUS_PAGES = field('customfield_10043', 'Status pages');
const INCIDENT_MANAGER = field('customfield_10044', 'Incident manager');
const SPRINT = field('customfield_10020', 'Sprint');
const FIELDS = [SEVERITY, STATUS_PAGES, INCIDENT_MANAGER, SPRINT];

const addOnly = (fieldId: string) => ({ fieldId, allowedOperations: ['ADD'], parameters: { isRequired: false } });
const removable = (fieldId: string) => ({ fieldId, allowedOperations: ['ADD', 'REMOVE', 'CHANGE_REQUIRED'], parameters: { isRequired: false } });

/**
 * The test site's layout: scheme 1 (PAPI, PDASH) and 36 (APPS) hold the JSM fields and Sprint ADD only and Severity
 * (36 only) removable; 35 (ITS) holds Severity only. `availability(projectId, ids)` answers field/search.
 */
function testSite(availability: (projectId: string, ids: string[]) => JiraResponse) {
  const asked: string[] = [];
  const fetch: JiraFetch = async (path) => {
    const url = new URL(path, 'https://example.com');
    const p = url.pathname;
    if (p === LIST) return page([{ id: 1, name: 'Default Field Scheme', isDefault: true }, { id: 35, name: 'Service desk field scheme', isDefault: false }, { id: 36, name: 'Apps field scheme', isDefault: false }]);
    if (p === '/rest/api/3/issuetype') return ok([]);
    if (p.startsWith('/rest/api/3/issuetypescheme/')) return page([]);
    if (p === `${LIST}/1/projects`) return page([{ id: '10037', key: 'PAPI', deleted: false }, { id: '10038', key: 'PDASH', deleted: false }]);
    if (p === `${LIST}/1/fields`) return page([addOnly('customfield_10043'), addOnly('customfield_10044'), addOnly('customfield_10020')]);
    if (p === `${LIST}/35/projects`) return page([{ id: '10039', key: 'ITS', deleted: false }]);
    if (p === `${LIST}/35/fields`) return page([removable('customfield_10114')]);
    if (p === `${LIST}/36/projects`) return page([{ id: '10036', key: 'APPS', deleted: false }]);
    if (p === `${LIST}/36/fields`) return page([removable('customfield_10114'), addOnly('customfield_10043'), addOnly('customfield_10044'), addOnly('customfield_10020')]);
    if (p === AVAILABILITY_PATH && url.searchParams.get('type') === 'custom') {
      asked.push(path);
      return availability(url.searchParams.get('projectIds') ?? '', url.searchParams.getAll('id'));
    }
    return refused(404);
  };
  return { fetch, asked };
}

/** What the test site answers: in ITS, Jira lists Status pages and Incident manager, not Sprint. */
const SITE_ANSWER = (projectId: string, ids: string[]) =>
  page(projectId === '10039' ? [STATUS_PAGES, INCIDENT_MANAGER].filter((f) => ids.includes(f.id)).map((f) => ({ id: f.id, name: f.name })) : []);

describe('fieldSchemes: product fields Jira makes available outside a project\'s field scheme', () => {
  it('names Status pages and Incident manager in ITS, after one read for ITS only', async () => {
    const site = testSite(SITE_ANSWER);
    const f = fakeCtx(site.fetch);
    await seed(f, 'projects', [APPS, PAPI, PDASH, ITS]);
    await seed(f, 'fields', FIELDS);
    await fieldSchemesStage.run(f.ctx);
    expect(f.warnings).toEqual([
      'fieldSchemes: Jira lists 2 custom fields as available in a project whose field scheme does not hold them (Jira makes some product fields available outside field schemes): Status pages (customfield_10043) in ITS; Incident manager (customfield_10044) in ITS',
    ]);
    // ITS's scheme leaves out the three ADD-only fields; the other projects' schemes hold all of them
    expect(site.asked).toEqual([`${AVAILABILITY_PATH}?type=custom&id=customfield_10020&id=customfield_10043&id=customfield_10044&projectIds=10039&startAt=0&maxResults=50`]);
    // the snapshot itself is unchanged: ITS's scheme still holds only Severity
    expect((await f.ctx.read('fieldSchemes')).find((s) => s.id === '35')?.fieldIds).toEqual(['customfield_10114']);
  });

  it('a removable field is not asked about: it follows the field schemes', async () => {
    const site = testSite(() => page([]));
    const f = fakeCtx(site.fetch);
    await seed(f, 'projects', [APPS, PAPI, PDASH, ITS]);
    await seed(f, 'fields', FIELDS);
    await fieldSchemesStage.run(f.ctx);
    // Severity is in 36 and 35, not 1 (PAPI, PDASH): removable, so PAPI and PDASH are not asked
    expect(site.asked.every((c) => c.includes('projectIds=10039') && !c.includes('customfield_10114'))).toBe(true);
    expect(f.warnings).toEqual([]);
  });

  it(`asks at most ${MAX_OUTSIDE_SCHEME_CALLS} times, service projects first, and names the projects it did not ask`, async () => {
    const desks: ProjectRec[] = Array.from({ length: MAX_OUTSIDE_SCHEME_CALLS + 7 }, (_, i) => ({ id: String(20000 + i), key: `SD${i}`, name: `Desk ${i}`, typeKey: 'service_desk', simplified: false }));
    const site = testSite(() => page([]));
    const base = site.fetch;
    // every desk is on scheme 35, which leaves the ADD-only fields out
    const fetch: JiraFetch = async (path, init) => {
      if (new URL(path, 'https://example.com').pathname === `${LIST}/35/projects`) return page([...desks, ITS].map((p) => ({ id: p.id, key: p.key, deleted: false })));
      return base(path, init);
    };
    const f = fakeCtx(fetch);
    await seed(f, 'projects', [APPS, PAPI, PDASH, ...desks, ITS]);
    await seed(f, 'fields', FIELDS);
    await fieldSchemesStage.run(f.ctx);
    expect(site.asked).toHaveLength(MAX_OUTSIDE_SCHEME_CALLS);
    expect(f.warnings).toEqual(['fieldSchemes: 8 company-managed projects were not asked which product fields Jira makes available there outside the project\'s field scheme (SD100, SD101, SD102, SD103, SD104, and 3 more)']);
  });

  it('a refused read is logged and the projects left are named as not asked; no availability is claimed', async () => {
    const site = testSite(() => refused(400));
    const f = fakeCtx(site.fetch);
    await seed(f, 'projects', [APPS, PAPI, PDASH, ITS]);
    await seed(f, 'fields', FIELDS);
    await fieldSchemesStage.run(f.ctx);
    expect(f.logs.some((l) => l.startsWith(`fieldSchemes: 400 on ${AVAILABILITY_PATH}`))).toBe(true);
    expect(f.warnings).toEqual(['fieldSchemes: 1 company-managed project was not asked which product fields Jira makes available there outside the project\'s field scheme (ITS)']);
  });

  it('outsideSchemeWarnings: fields in field order, up to 3 named, up to 5 projects each', () => {
    const found = new Map<string, string[]>([
      ['customfield_10044', ['ITS', 'SD1', 'SD2', 'SD3', 'SD4', 'SD5', 'SD6']],
      ['customfield_10043', ['ITS']],
      ['customfield_10020', ['ITS']],
      ['customfield_10114', ['ITS']],
    ]);
    const [line] = outsideSchemeWarnings(found, [], FIELDS);
    expect(line?.startsWith(OUTSIDE_SCHEME_PREFIX)).toBe(true);
    expect(line).toBe('fieldSchemes: Jira lists 4 custom fields as available in a project whose field scheme does not hold them (Jira makes some product fields available outside field schemes): Severity (customfield_10114) in ITS; Status pages (customfield_10043) in ITS; Incident manager (customfield_10044) in ITS, SD1, SD2, SD3, SD4, and 2 more; and 1 more');
  });
});
