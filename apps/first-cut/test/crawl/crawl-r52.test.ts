// Regressions for the crawl:
// (1) an unquoted field name written with Jira's escapes (`Customer\ impact`, `Customer\u0020impact`,
//     `ORDER BY Target\ release\ date`) is a reference: Jira resolves it (strict jql/parse on the test site, 21 Dec 2026);
// (2) `cf[010114]` in a where clause is cf[10114] to Jira (same 3 issues), so the row is filed under customfield_10114;
//     Jira refuses to sort by it, so in ORDER BY it names no field;
// (3) past the 50-warning cap, a field whose screens could not be listed is never dropped: it goes into one folded line
//     the resolver reads, so Remove from screen is not refused as "not on screen" for a field whose screens were not read.
import { describe, expect, it } from 'vitest';
import { findJqlFieldRefs, findJqlFilterInclusions, jqlProjectSet } from '../../src/crawl/jql-refs';
import { scanRuleForFieldRefs } from '../../src/crawl/rule-scan';
import { screensStage } from '../../src/crawl/screens';
import { MAX_WARNINGS, addWarning } from '../../src/crawl/shared';
import type { JiraFetch, JiraResponse } from '../../src/jira/fetch';
import { emptySnapshot } from '../../src/model/types';
import type { FieldRec } from '../../src/model/types';
import { checkChangeAgainst } from '../../src/resolver-deps';
import { RUN_ID, fakeCtx } from './fake-ctx';

// clause names exactly as the test site's GET /rest/api/3/field gives them
const FIELDS = [
  { id: 'customfield_10114', name: 'Severity', clauseNames: ['cf[10114]', 'Severity', 'Severity[Dropdown]'] },
  { id: 'customfield_10115', name: 'Customer impact', clauseNames: ['Customer impact[Dropdown]', 'cf[10115]', 'Customer impact'] },
  { id: 'customfield_10117', name: 'Effort points', clauseNames: ['Effort points[Number]', 'cf[10117]', 'Effort points'] },
  { id: 'customfield_10118', name: 'Target release date', clauseNames: ['Target release date[Date]', 'cf[10118]', 'Target release date'] },
];
const SYSTEM = [
  { id: 'project', name: 'Project', clauseNames: ['project'] },
  { id: 'summary', name: 'Summary', clauseNames: ['summary'] },
];

describe('jql-refs: unquoted names with Jira escapes', () => {
  it('finds Customer\\ impact, Customer\\u0020impact and ORDER BY Target\\ release\\ date, keeping the text as written', () => {
    expect(findJqlFieldRefs('Customer\\ impact is not EMPTY', FIELDS, SYSTEM)).toEqual([
      { fieldId: 'customfield_10115', form: 'NAME', asWritten: 'Customer\\ impact', place: 'where' },
    ]);
    expect(findJqlFieldRefs('Customer\\u0020impact is not EMPTY', FIELDS, SYSTEM)).toEqual([
      { fieldId: 'customfield_10115', form: 'NAME', asWritten: 'Customer\\u0020impact', place: 'where' },
    ]);
    expect(findJqlFieldRefs('project = APPS ORDER BY Target\\ release\\ date DESC', FIELDS, SYSTEM)).toEqual([
      { fieldId: 'customfield_10118', form: 'NAME', asWritten: 'Target\\ release\\ date', place: 'orderBy' },
    ]);
    expect(findJqlFieldRefs('Effort\\u0020points > 3 AND Severity = S1\\ Critical', FIELDS, SYSTEM).map((r) => r.fieldId)).toEqual([
      'customfield_10117',
      'customfield_10114',
    ]);
  });

  it('an escaped value is not a field (Severity = S1\\ Critical names only Severity); an illegal escape is kept as written', () => {
    expect(findJqlFieldRefs('Severity = Customer\\ impact', FIELDS, SYSTEM).map((r) => r.fieldId)).toEqual(['customfield_10114']);
    // Jira refuses `\=` ("illegal JQL escape sequence"): the word ends at `=` as before, and names nothing
    expect(findJqlFieldRefs('Customer\\= x', FIELDS, SYSTEM)).toEqual([]);
  });

  it('reads escaped saved-filter values and project clauses (filter = Open\\ S1\\ incidents, pro\\u006aect = APPS)', () => {
    expect(findJqlFilterInclusions('filter = Open\\ S1\\ incidents AND assignee is EMPTY')).toEqual([
      { asWritten: 'filter = Open\\ S1\\ incidents', values: ['Open S1 incidents'] },
    ]);
    const resolve = (v: string) => (v === 'APPS' ? '10036' : v === 'IT Support' ? '10039' : null);
    expect(jqlProjectSet('pro\\u006aect = APPS', resolve)).toEqual(['10036']);
    expect(jqlProjectSet('project in (APPS, IT\\ Support)', resolve)).toEqual(['10036', '10039']);
  });
});

describe('jql-refs: zero-padded cf[] ids', () => {
  it('cf[010114] in a where clause is customfield_10114, as written; in ORDER BY it names no field', () => {
    expect(findJqlFieldRefs('cf[010114] = "S1 Critical"', FIELDS, SYSTEM)).toEqual([
      { fieldId: 'customfield_10114', form: 'ID', asWritten: 'cf[010114]', place: 'where' },
    ]);
    // strict jql/parse: "Not able to sort using field 'cf[010114]'."
    expect(findJqlFieldRefs('project = APPS ORDER BY cf[010114]', FIELDS, SYSTEM)).toEqual([]);
    expect(findJqlFieldRefs('cf[010114] is not EMPTY ORDER BY cf[10114]', FIELDS, SYSTEM).map((r) => `${r.fieldId}|${r.place}`)).toEqual([
      'customfield_10114|where',
      'customfield_10114|orderBy',
    ]);
    // a cf[0] stays cf[0]
    expect(findJqlFieldRefs('cf[0] = x', FIELDS, SYSTEM).map((r) => r.fieldId)).toEqual(['customfield_0']);
  });

  it('a workflow rule text with cf[010114] is filed under customfield_10114', () => {
    const refs = scanRuleForFieldRefs({ configuration: { jql: 'cf[010114] = "S1 Critical"' } }, new Set(['customfield_10114']));
    expect(refs).toEqual([{ fieldId: 'customfield_10114', path: 'configuration.jql' }]);
  });
});

function res(status: number, body: unknown): JiraResponse {
  const text = JSON.stringify(body);
  return { status, headers: { get: () => null }, text: async () => text };
}

const field = (i: number): FieldRec => ({
  id: `customfield_${20000 + i}`, name: `Field ${i}`, typeKey: null, schemaType: 'string', schemaItems: null, searcherKey: null, isLocked: false,
  lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: [],
});

describe('addWarning never drops a field whose screens could not be listed', () => {
  it('folds the screens warnings past the cap into one line the resolver reads (55 fields answering 400)', async () => {
    const fields = Array.from({ length: MAX_WARNINGS + 5 }, (_, i) => field(i));
    const fetch: JiraFetch = async (path) => {
      if (/\/rest\/api\/3\/field\/customfield_\d+\/screens/.test(path)) return res(400, { errorMessages: ['unsupported'] });
      if (path.startsWith('/rest/api/3/screens')) return res(200, { values: [{ id: 10062, name: 'Quillbrook incident screen' }], isLast: true, total: 1 });
      if (path.startsWith('/rest/api/3/screenscheme')) return res(200, { values: [], isLast: true, total: 0 });
      if (path.startsWith('/rest/api/3/issuetypescreenscheme/project')) return res(200, { values: [], isLast: true, total: 0 });
      throw new Error(`unexpected ${path}`);
    };
    const f = fakeCtx(fetch);
    await f.store.writeArray(RUN_ID, 'fields', fields);
    await f.store.writeArray(RUN_ID, 'projects', []);
    const warnings: string[] = [];
    f.ctx.warn = (m) => addWarning(warnings, m); // as the consumer keeps them
    await screensStage.run(f.ctx);

    const later = fields.slice(MAX_WARNINGS).map((x) => ` /field/${x.id}/screens;`).join('');
    expect(warnings).toHaveLength(MAX_WARNINGS + 1);
    expect(warnings[MAX_WARNINGS]).toBe(`screens: the screens of 5 more fields could not be listed (400), so which screens hold them is unknown:${later}`);
    for (const x of fields) expect(warnings.some((w) => w.includes(`/field/${x.id}/screens`))).toBe(true);

    const snap = emptySnapshot(RUN_ID, '2026-12-21T00:00:00.000Z');
    snap.stages.screens = { ...snap.stages.screens, status: 'done', warnings };
    snap.fields = fields;
    snap.screens = await f.store.readArray(RUN_ID, 'screens');
    snap.screenFieldUses = await f.store.readArray(RUN_ID, 'screenFieldUses');
    // the last field's screens were not read: the resolver does not refuse as "not on screen"
    const last = fields[fields.length - 1]!;
    expect(() => checkChangeAgainst(snap, { kind: 'removeFromScreen', screenId: '10062' }, last.id)).not.toThrow();
    expect(() => checkChangeAgainst(snap, { kind: 'removeFromScreen', screenId: '10062' }, fields[0]!.id)).not.toThrow();
  });

  it('keeps contexts and screens folds apart, records a field once, and still counts other dropped warnings last', () => {
    const w: string[] = [];
    for (let i = 0; i < MAX_WARNINGS; i++) addWarning(w, `screens: note ${i}`);
    const screensOf = (status: number, id: string) => `screens: ${status} on /rest/api/3/field/${id}/screens; the screens of ${id} could not be listed (locked or unsupported field)`;
    addWarning(w, 'screens: something else that is dropped');
    addWarning(w, screensOf(404, 'customfield_1'));
    addWarning(w, `contexts: 400 on the context list of customfield_1; its contexts could not be read`);
    addWarning(w, screensOf(400, 'customfield_10')); // customfield_1 is a prefix of it: still added
    addWarning(w, screensOf(400, 'customfield_1')); // same field again: nothing to add
    expect(w).toHaveLength(MAX_WARNINGS + 3);
    expect(w[MAX_WARNINGS]).toBe('screens: the screens of 2 more fields could not be listed (400, 404), so which screens hold them is unknown: /field/customfield_1/screens; /field/customfield_10/screens;');
    expect(w[MAX_WARNINGS + 1]).toBe('contexts: the contexts of 1 more field could not be read (400), so where they apply is unknown: of customfield_1;');
    expect(w[MAX_WARNINGS + 2]).toBe('… and 1 more warning not kept');
  });
});
