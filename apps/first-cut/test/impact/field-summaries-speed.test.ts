// fieldSummaries (the Fields page's list, served by fields.list) on large field-schemes sites. Forge stops a resolver
// call at 25 s, on a slower CPU than a developer machine, and every fields.list call computes every field's summary.
// Whether a scheme holds a field is a Set lookup built once per scheme (schemeHolds in src/impact/index.ts), the live
// and unschemed project lists are built once per index, and whether a scheme has a live project is judged once per scheme.
import { describe, expect, it } from 'vitest';
import { fieldSummaries } from '../../src/impact/engine';
import type { Snapshot } from '../../src/model/types';
import { QF, quillbrookFieldSchemesSnapshot } from './fixtures-fs';

const NAMES = ['Customer tier', 'Escalation team', 'Vendor ticket reference', 'Root cause category', 'Change window', 'Billing region'];
const TEAMS = ['Payments', 'Checkout', 'Mobile', 'Data platform', 'Identity'];

/**
 * The Quillbrook fixture plus `fields` text custom fields and `projects` company-managed projects spread over `schemes`
 * field schemes, scheme k holding the fields whose index i has i % share === k % share (share 1: every field).
 */
function largeSite(fields: number, projects: number, schemes: number, share: number): Snapshot {
  const snap = quillbrookFieldSchemesSnapshot();
  const base = snap.fields.find((f) => f.id === QF.affectedService) as Snapshot['fields'][number];
  const added: string[] = [];
  for (let i = 0; i < fields; i++) {
    const num = 20000 + i;
    const name = `${NAMES[i % NAMES.length] as string} ${Math.floor(i / NAMES.length) + 1}`;
    snap.fields.push({ ...base, id: `customfield_${num}`, name, description: null, clauseNames: [`cf[${num}]`, name] });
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
  return snap;
}

function timed(snap: Snapshot): { ms: number; list: ReturnType<typeof fieldSummaries> } {
  const t0 = performance.now();
  const list = fieldSummaries(snap);
  return { ms: performance.now() - t0, list };
}

describe('fieldSummaries on large field-schemes sites stays well inside the 25 s resolver limit', () => {
  it('2,000 custom fields x 500 projects x 10 schemes holding every field: under 3 s, with every field\'s reach and scheme count', () => {
    const { ms, list } = timed(largeSite(2000, 500, 10, 1));
    const row = list.find((s) => s.field.id === 'customfield_20007');
    // on the 500 new projects only (the fixture's schemes do not hold it), in all 10 new schemes, each with live projects
    expect(row?.projectReach).toBe(500);
    expect(row?.counts.fieldConfigs).toBe(10);
    expect(ms).toBeLessThan(3000);
  }, 120_000);

  it('9,000 custom fields x 1,000 projects x 100 schemes each holding a fifth of the fields: under 6 s', () => {
    const { ms, list } = timed(largeSite(9000, 1000, 100, 5));
    // field 20007 (index 7, 7 % 5 = 2) is in the schemes k with k % 5 = 2: 20 schemes of 10 projects each
    const row = list.find((s) => s.field.id === 'customfield_20007');
    expect(row?.projectReach).toBe(200);
    expect(row?.counts.fieldConfigs).toBe(20);
    expect(list).toHaveLength(9007);
    expect(ms).toBeLessThan(6000);
  }, 180_000);
});
