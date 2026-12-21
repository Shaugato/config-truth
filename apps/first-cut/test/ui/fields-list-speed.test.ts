// fields.list and field.options on a large field-schemes site where some saved searches use `text ~`. Each free-text
// field then counts the `text ~` searches its delete report lists (pageFieldSummaries), which once walked every JQL
// reference and every board again per free-text field, and field.options did that for every field to answer one: about
// 4.5 times fieldSummaries' own time at 9,000 fields. Forge stops a resolver call at 25 s, on a slower CPU than a
// developer machine. The searches and the references are now read once per call into lookups, and field.options works
// out the additions for the asked field only. Bounds are relative to fieldSummaries on the same machine, so they hold
// on a slow or busy one.
import { describe, expect, it } from 'vitest';
import { fieldSummaries } from '../../src/impact/engine';
import { FREE_TEXT_SEARCHER } from '../../src/impact/full-text';
import type { Snapshot } from '../../src/model/types';
import { fieldOptionsAnswerOf, fieldsListAnswerOf, pageFieldSummaries } from '../../src/resolver-deps';
import { QF, quillbrookFieldSchemesSnapshot } from '../impact/fixtures-fs';

const NAMES = ['Customer tier', 'Escalation team', 'Vendor ticket reference', 'Root cause category', 'Change window', 'Billing region'];
const TEAMS = ['Payments', 'Checkout', 'Mobile', 'Data platform', 'Identity'];

/**
 * The Quillbrook fixture plus `fields` free-text custom fields, `projects` projects over `schemes` field schemes (scheme
 * k holds the fields i with i % share === k % share), `filters` saved filters naming two fields each (every 50th also
 * searches with `text ~`), and `boards` boards on those filters.
 */
function largeSite(fields: number, projects: number, schemes: number, share: number, filters: number, boards: number): Snapshot {
  const snap = quillbrookFieldSchemesSnapshot();
  const base = snap.fields.find((f) => f.id === QF.affectedService) as Snapshot['fields'][number];
  const added: string[] = [];
  for (let i = 0; i < fields; i++) {
    const num = 20000 + i;
    const name = `${NAMES[i % NAMES.length] as string} ${Math.floor(i / NAMES.length) + 1}`;
    snap.fields.push({ ...base, searcherKey: FREE_TEXT_SEARCHER, id: `customfield_${num}`, name, description: null, clauseNames: [`cf[${num}]`, name] });
    added.push(`customfield_${num}`);
  }
  const workTypeIds = (snap.workTypes ?? []).map((w) => w.id);
  const projectIds: string[] = [];
  for (let i = 0; i < projects; i++) {
    const id = String(30000 + i);
    projectIds.push(id);
    snap.projects.push({ id, key: `PL${i}`, name: `${TEAMS[i % TEAMS.length] as string} ${Math.floor(i / TEAMS.length) + 1}`, typeKey: 'software', simplified: false });
    snap.projectWorkTypes?.push({ projectId: id, workTypeIds });
  }
  for (let k = 0; k < schemes; k++) {
    const fieldIds = added.filter((_, i) => i % share === k % share);
    snap.fieldSchemes?.push({
      id: String(500 + k), name: `${TEAMS[k % TEAMS.length] as string} field scheme ${k + 1}`, description: null, isDefault: false,
      projectIds: projectIds.filter((_, i) => i % schemes === k), fieldIds, reportedFieldsCount: fieldIds.length,
    });
  }
  const f0 = snap.filters[0] as Snapshot['filters'][number];
  const ref0 = snap.jqlFieldRefs[0] as Snapshot['jqlFieldRefs'][number];
  for (let i = 0; i < filters; i++) {
    const id = String(90000 + i);
    const a = 20000 + (i % fields);
    const b = 20000 + ((i + 1) % fields);
    const named = `cf[${a}] is not EMPTY AND cf[${b}] ~ "refund"`;
    snap.filters.push({ ...f0, id, name: `Team search ${i + 1}`, jql: i % 50 === 0 ? `text ~ "outage" AND ${named}` : named, sharedProjectIds: [] });
    for (const n of [a, b]) snap.jqlFieldRefs.push({ ...ref0, sourceKind: 'filter', sourceId: id, subId: null, fieldId: `customfield_${n}`, form: 'ID', asWritten: `cf[${n}]`, place: 'where' });
  }
  const b0 = snap.boards[0] as Snapshot['boards'][number];
  for (let i = 0; i < boards; i++) snap.boards.push({ ...b0, id: String(70000 + i), name: `Team board ${i + 1}`, filterId: String(90000 + (i % filters)), quickFilters: [] });
  return snap;
}

function time<T>(fn: () => T): { ms: number; value: T } {
  const t0 = performance.now();
  const value = fn();
  return { ms: performance.now() - t0, value };
}

describe('fields.list and field.options with `text ~` searches on a large site', () => {
  it('9,000 free-text fields x 1,000 projects x 30,000 filters (600 with text ~) x 3,000 boards: close to fieldSummaries\' own time', () => {
    const snap = largeSite(9000, 1000, 100, 5, 30000, 3000);
    const base = time(() => fieldSummaries(snap));
    const list = time(() => fieldsListAnswerOf(snap, 0));
    const one = time(() => fieldOptionsAnswerOf(snap, 'customfield_20007'));
    // the counts are the full-text ones: field 20007 is in schemes with live projects, so every unlimited `text ~`
    // search can match through it
    const row = pageFieldSummaries(snap).fields.find((f) => f.field.id === 'customfield_20007')!;
    const own = fieldSummaries(snap).find((f) => f.field.id === 'customfield_20007')!;
    expect(row.counts.filters - own.counts.filters).toBeGreaterThanOrEqual(590);
    expect(one.value.summary).toEqual(row);
    expect(list.value.total).toBe(9007);
    // was about 4.7x (fields.list) and 4.5x (field.options) fieldSummaries' time
    expect(list.ms).toBeLessThan(base.ms * 1.6 + 500);
    expect(one.ms).toBeLessThan(base.ms * 1.6 + 500);
    expect(list.ms).toBeLessThan(15_000);
  }, 300_000);
});
