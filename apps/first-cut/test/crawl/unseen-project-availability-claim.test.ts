// fieldSchemes: "available in no company-managed project" is said only when every company-managed project was asked.
// The availability reads (field/search with projectIds) ask the projects the projects stage recorded, the ones the app
// can see. A live project the app cannot see that uses a field scheme was not asked, and Jira makes some product fields
// available outside field schemes (JSM's Status pages and Incident manager in a service project: docs/field-schemes.md
// 2.5), so the claim then covers only the projects the app can see.
import { describe, expect, it } from 'vitest';
import { fieldSchemesStage } from '../../src/crawl/field-schemes';
import type { FieldRec, ProjectRec } from '../../src/model/types';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import { fakeCtx, seed } from './fake-ctx';

function answer(status: number, body: unknown): JiraResponse {
  return { status, headers: { get: () => null }, text: async () => JSON.stringify(body) };
}
const page = (values: unknown[]) => answer(200, { startAt: 0, maxResults: 100, total: values.length, isLast: true, values });

const APPS: ProjectRec = { id: '10036', key: 'APPS', name: 'Harbour Apps', typeKey: 'software', simplified: false };
const field = (n: number, name: string): FieldRec => ({ id: `customfield_${n}`, name } as unknown as FieldRec);
const FIELDS: FieldRec[] = [field(10114, 'Severity'), field(10115, 'Customer impact'), field(10118, 'Target release date'), field(10119, 'Root cause')];
const item = (fieldId: string) => ({ fieldId, allowedOperations: ['ADD', 'REMOVE', 'CHANGE_REQUIRED'], parameters: { isRequired: false } });

/**
 * Scheme 1 (APPS) holds Severity and Customer impact; scheme 2 holds Target release date and is used by `scheme2Projects`;
 * Root cause is in no scheme. Every availability read answers that the fields asked about are not available there.
 */
function site(scheme2Projects: unknown[]): { fetch: JiraFetch; availability: string[] } {
  const availability: string[] = [];
  const fetch: JiraFetch = async (path) => {
    if (path.startsWith('/rest/api/3/field/search')) {
      availability.push(path);
      return page([]);
    }
    if (path.startsWith('/rest/api/3/config/fieldschemes?')) return page([{ id: 1, name: 'Default Field Scheme', isDefault: true }, { id: 2, name: 'Support field scheme', isDefault: false }]);
    if (path === '/rest/api/3/issuetype') return answer(200, [{ id: '10001', name: 'Task', subtask: false }]);
    if (path.startsWith('/rest/api/3/issuetypescheme/')) return page([]);
    if (path.startsWith('/rest/api/3/config/fieldschemes/1/projects')) return page([{ id: 10036, key: 'APPS', deleted: false }]);
    if (path.startsWith('/rest/api/3/config/fieldschemes/1/fields')) return page([item('customfield_10114'), item('customfield_10115')]);
    if (path.startsWith('/rest/api/3/config/fieldschemes/2/projects')) return page(scheme2Projects);
    if (path.startsWith('/rest/api/3/config/fieldschemes/2/fields')) return page([item('customfield_10118')]);
    return answer(404, {});
  };
  return { fetch, availability };
}

async function run(scheme2Projects: unknown[]) {
  const s = site(scheme2Projects);
  const f = fakeCtx(s.fetch);
  await seed(f, 'projects', [APPS]);
  await seed(f, 'fields', FIELDS);
  expect(await fieldSchemesStage.run(f.ctx)).toEqual({ done: true, count: 2 });
  return { warnings: f.warnings, availability: s.availability };
}

describe('fieldSchemes: the "available in no company-managed project" claim', () => {
  it('names only the projects the app can see when a project it cannot see uses a field scheme', async () => {
    const r = await run([{ id: 10040, key: 'SUP', deleted: false }]);
    expect(r.warnings.filter((w) => /custom fields? (?:is|are) in no/.test(w))).toEqual([
      'fieldSchemes: 1 custom field is in no field scheme and is available in no company-managed project the app can see: Root cause (customfield_10119)',
    ]);
    expect(r.warnings.some((w) => w.startsWith('fieldSchemes: no project SUP (10040) is visible to the app'))).toBe(true);
    // only APPS, the project the app can see, was asked
    expect(r.availability).toHaveLength(1);
    expect(r.availability[0]).toContain('projectIds=10036');
  });

  it('makes the whole claim when every company-managed project that uses a field scheme was asked', async () => {
    const r = await run([]);
    expect(r.warnings).toEqual([
      'fieldSchemes: 2 custom fields are in no field scheme that a project uses (1 only in schemes no project uses) and are available in no company-managed project: Target release date (customfield_10118), Root cause (customfield_10119)',
    ]);
  });

  it('a project listed as deleted is not one the app failed to ask', async () => {
    const r = await run([{ id: 10040, key: 'SUP', deleted: true }]);
    expect(r.warnings.some((w) => w.endsWith('available in no company-managed project: Target release date (customfield_10118), Root cause (customfield_10119)'))).toBe(true);
  });
});
