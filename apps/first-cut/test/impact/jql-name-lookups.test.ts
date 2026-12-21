// The JQL clause matchers look a clause head up in one name index per snapshot (jql-scope.ts nameIndex), not by scanning
// every custom field for every clause: on a site with thousands of custom fields and filters, delete and rename must
// stay well inside a Forge resolver's time limit. The lookups give the same answers a scan gives.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { answersTo, fieldsAnswering, otherFieldsNamed } from '../../src/impact/jql-scope';
import { QF, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

describe('name lookups', () => {
  it('fieldsAnswering gives the fields a scan with answersTo gives, for every name of every field', () => {
    const s = fs();
    s.fields = [...s.fields, { ...s.fields.find((f) => f.id === QF.severity)!, id: 'customfield_10999', name: 'Severity (old)', clauseNames: ['cf[10999]', 'Severity'] }];
    const ix = buildIndex(s);
    const names = new Set(s.fields.flatMap((f) => f.clauseNames.map((c) => c.trim().toLowerCase())));
    for (const n of [...names, 'no such name']) {
      expect(fieldsAnswering(ix, n).map((f) => f.id)).toEqual(s.fields.filter((f) => answersTo(ix, f, n)).map((f) => f.id));
    }
    expect(otherFieldsNamed(ix, s.fields.find((f) => f.id === QF.severity)!, { form: 'NAME', asWritten: 'Severity' }).map((f) => f.id)).toEqual(['customfield_10999']);
  });

  it('delete and rename on 2,000 extra custom fields and 1,500 filters with many other clauses finish in under 3 seconds', () => {
    const s = fs();
    const base = s.fields[0]!;
    for (let i = 0; i < 2000; i++) s.fields.push({ ...base, id: `customfield_${40000 + i}`, name: `Extra ${i}`, clauseNames: [`cf[${40000 + i}]`, `Extra ${i}`] });
    s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === QS.apps ? { ...x, fieldIds: [...x.fieldIds, ...s.fields.slice(-2000).map((f) => f.id)] } : x));
    for (let i = 0; i < 1500; i++) {
      const id = String(30000 + i);
      s.filters.push({ id, name: `Team filter ${i}`, jql: 'project = APPS AND Severity = "S1 Critical" AND status = Open AND priority = High AND labels = x AND assignee is EMPTY ORDER BY Severity', sharing: 'project', sharedProjectIds: [QP.APPS], favouritedCount: 0, subscriptionCount: 0 });
      s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
      s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'orderBy' });
    }
    const t0 = performance.now();
    const del = impactOf(s, QF.severity, { kind: 'delete' });
    const ren = impactOf(s, QF.severity, { kind: 'rename', newName: 'Impact level' });
    const ms = performance.now() - t0;
    expect(del.groups.find((g) => g.area === 'jql')?.items.length).toBeGreaterThanOrEqual(1500);
    expect(ren.groups.find((g) => g.area === 'jql')?.items.length).toBeGreaterThanOrEqual(1500);
    // measured on the development PC: about 6.7 s with a scan of every custom field per clause head, about 0.3 s with
    // the lookups; the bound sits between them with room for a slower machine
    expect(ms).toBeLessThan(3000);
  }, 60000);
});
