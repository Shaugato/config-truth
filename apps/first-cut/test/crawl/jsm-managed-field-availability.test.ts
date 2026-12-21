// A custom field that no field scheme a project uses holds is not "available in no company-managed project" on that
// alone: Jira makes some product fields available outside field schemes. On the test site (read-only reads, 22 Dec
// 2026; docs/field-schemes.md 2.5) JSM's Status pages (customfield_10043) and Incident manager (customfield_10044) are
// held, ADD only, by the default scheme 1 and by no scheme of the service project ITS, yet
// GET /rest/api/3/field/search?type=custom&id=...&projectIds=10039 lists both for ITS. On a JSM-only site the default
// scheme has no project, so only that read stops the crawl from telling the admin those fields are available nowhere.
import { describe, expect, it } from 'vitest';
import { AVAILABILITY_PATH, MAX_AVAILABILITY_CALLS, fieldSchemesStage } from '../../src/crawl/field-schemes';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import type { FieldRec, ProjectRec } from '../../src/model/types';
import { fakeCtx, seed } from './fake-ctx';

const LIST = '/rest/api/3/config/fieldschemes';

function ok(body: unknown): JiraResponse {
  return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify(body) };
}
function status(code: number): JiraResponse {
  return { status: code, headers: { get: () => null }, text: async () => JSON.stringify({ errorMessages: ['Only one project can be queried at a time.'] }) };
}
const page = (values: unknown[]) => ok({ startAt: 0, maxResults: 100, total: values.length, isLast: true, values });

function field(id: string, name: string): FieldRec {
  return {
    id, name, typeKey: null, schemaType: null, schemaItems: null, searcherKey: null, isLocked: false, lastUsedType: null, lastUsedAt: null,
    screensCount: null, contextsCount: null, description: null, clauseNames: [`cf[${id.replace('customfield_', '')}]`, name],
  };
}

const ITS: ProjectRec = { id: '10039', key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', simplified: false };
const FIELDS = [field('customfield_10114', 'Severity'), field('customfield_10043', 'Status pages'), field('customfield_10044', 'Incident manager'), field('customfield_10040', 'Design')];
const JSM_ONLY_ADD = (fieldId: string) => ({ fieldId, allowedOperations: ['ADD'], parameters: { isRequired: false, rendererType: 'jira-text-renderer' } });

/**
 * A JSM-only site: ITS on its generated scheme 35, which holds Severity only; the default scheme 1 has no project and
 * holds Status pages and Incident manager (ADD only). Design is in no scheme. `availability(projectId, ids)` answers
 * field/search for one project.
 */
function jsmSite(availability: (projectId: string, ids: string[]) => JiraResponse) {
  const asked: string[] = [];
  const fetch: JiraFetch = async (path) => {
    const url = new URL(path, 'https://example.com');
    const p = url.pathname;
    if (p === LIST) return page([{ id: 1, name: 'Default Field Scheme', isDefault: true }, { id: 35, name: 'Jira Service Management Field Configuration Scheme for Space ITS', isDefault: false }]);
    if (p === '/rest/api/3/issuetype') return ok([]);
    if (p.startsWith('/rest/api/3/issuetypescheme/')) return page([]);
    if (p === `${LIST}/1/projects`) return page([]);
    if (p === `${LIST}/1/fields`) return page([JSM_ONLY_ADD('customfield_10043'), JSM_ONLY_ADD('customfield_10044')]);
    if (p === `${LIST}/35/projects`) return page([{ id: '10039', key: 'ITS', deleted: false }]);
    if (p === `${LIST}/35/fields`) return page([{ fieldId: 'customfield_10114', allowedOperations: ['ADD', 'REMOVE', 'CHANGE_REQUIRED'], parameters: { isRequired: false } }]);
    if (p === AVAILABILITY_PATH && url.searchParams.get('type') === 'custom') {
      asked.push(path);
      return availability(url.searchParams.get('projectIds') ?? '', url.searchParams.getAll('id'));
    }
    return status(404);
  };
  return { fetch, asked };
}

/** What the test site answers for ITS: Status pages and Incident manager are available there; Design is not. */
const SDEV_ANSWER = (projectId: string, ids: string[]) =>
  page(projectId === '10039' ? FIELDS.filter((f) => ['customfield_10043', 'customfield_10044'].includes(f.id) && ids.includes(f.id)).map((f) => ({ id: f.id, name: f.name })) : []);

const availabilityLines = (warnings: string[]) => warnings.filter((w) => /custom fields? (is|are) /.test(w));

describe('fieldSchemes: custom fields no field scheme that a project uses holds', () => {
  it('does not call JSM fields that Jira lists for the service project "available in no company-managed project"', async () => {
    const site = jsmSite(SDEV_ANSWER);
    const f = fakeCtx(site.fetch);
    await seed(f, 'projects', [ITS]);
    await seed(f, 'fields', FIELDS);
    await fieldSchemesStage.run(f.ctx);
    expect(availabilityLines(f.warnings)).toEqual([
      'fieldSchemes: 2 custom fields are in no field scheme that a project uses, yet Jira lists them as available in a company-managed project (Jira makes some product fields available outside field schemes): Status pages (customfield_10043), Incident manager (customfield_10044)',
      'fieldSchemes: 1 custom field is in no field scheme and is available in no company-managed project: Design (customfield_10040)',
    ]);
    expect(f.warnings.some((w) => w.includes('Status pages') && w.includes('available in no company-managed project'))).toBe(false);
    // the fields scheme 1 holds as fields it will not remove, asked about in ITS, whose scheme leaves them out; then the
    // one candidate those reads did not settle
    expect(site.asked).toEqual([
      `${AVAILABILITY_PATH}?type=custom&id=customfield_10043&id=customfield_10044&projectIds=10039&startAt=0&maxResults=50`,
      `${AVAILABILITY_PATH}?type=custom&id=customfield_10040&projectIds=10039&startAt=0&maxResults=50`,
    ]);
  });

  it('when the read is refused, says only what the field schemes show (no claim about availability)', async () => {
    const site = jsmSite(() => status(400));
    const f = fakeCtx(site.fetch);
    await seed(f, 'projects', [ITS]);
    await seed(f, 'fields', FIELDS);
    await fieldSchemesStage.run(f.ctx);
    expect(availabilityLines(f.warnings)).toEqual([
      'fieldSchemes: 3 custom fields are in no field scheme that a project uses (2 only in schemes no project uses): Status pages (customfield_10043), Incident manager (customfield_10044), Design (customfield_10040)',
    ]);
    expect(f.logs.some((l) => l.startsWith(`fieldSchemes: 400 on ${AVAILABILITY_PATH}`))).toBe(true);
  });

  it(`asks at most ${MAX_AVAILABILITY_CALLS} times, service projects first, and claims nothing for what it did not settle`, async () => {
    const many: ProjectRec[] = Array.from({ length: MAX_AVAILABILITY_CALLS + 20 }, (_, i) => ({ id: String(20000 + i), key: `P${i}`, name: `Project ${i}`, typeKey: 'software', simplified: false }));
    const site = jsmSite(SDEV_ANSWER);
    const f = fakeCtx(site.fetch);
    await seed(f, 'projects', [...many, ITS]);
    await seed(f, 'fields', FIELDS);
    await fieldSchemesStage.run(f.ctx);
    // one read of the product fields outside ITS's scheme (the other projects are on no scheme), then Design, at most
    // MAX_AVAILABILITY_CALLS times
    expect(site.asked).toHaveLength(1 + MAX_AVAILABILITY_CALLS);
    expect(site.asked[0]).toContain('id=customfield_10043&id=customfield_10044&projectIds=10039');
    expect(site.asked[1]).toContain('id=customfield_10040&projectIds=10039');
    expect(availabilityLines(f.warnings)).toEqual([
      'fieldSchemes: 2 custom fields are in no field scheme that a project uses, yet Jira lists them as available in a company-managed project (Jira makes some product fields available outside field schemes): Status pages (customfield_10043), Incident manager (customfield_10044)',
      'fieldSchemes: 1 custom field is in no field scheme: Design (customfield_10040)',
    ]);
  });
});
