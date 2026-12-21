// Delete and rename of a field that no field scheme a live project uses holds (here Severity, held only by a scheme
// with no project). Jira already does not know such a field in JQL, by name and by cf[N], and issue reads already hide
// its values (docs/jira-behaviour-evidence.md E3, E2d), so no row may say validation newly fails or values stop showing
// at once. Delete: JQL and board rows MAY_CHANGE (what search returns once the field is in the trash was not tested
// for such a field), the data row stays BREAKS for the loss after 60 days. Rename: MAY_CHANGE, the old name stays in the
// JQL if the field comes back.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QS, quillbrookFieldSchemesSnapshot } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const find = (r: ImpactReport, kind: ImpactItem['objectKind'], id: string): ImpactItem => all(r).find((i) => i.objectKind === kind && i.objectId === id)!;

/** Severity only in a field scheme no live project uses (scheme 2 lists no project). */
function idleSeverity(): Snapshot {
  const s = quillbrookFieldSchemesSnapshot();
  s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === QS.ctsit ? { ...x, fieldIds: [QF.severity] }
    : { ...x, fieldIds: x.fieldIds.filter((f) => f !== QF.severity) }));
  s.fieldSchemeItems = s.fieldSchemeItems.filter((i) => i.fieldId !== QF.severity);
  return s;
}

describe('delete of a field no live field scheme holds', () => {
  const r = impactOf(idleSeverity(), QF.severity, { kind: 'delete' });

  it('the data row stays BREAKS but never says values stop showing at once', () => {
    const data = all(r).find((i) => i.area === 'data')!;
    expect(data).toMatchObject({ effect: 'BREAKS', rule: 'F-11' });
    expect(data.consequence).toBe('No field scheme a live project uses holds the field, so its values are already hidden in every project (issue reads leave them out); the delete moves the field and its values to the custom-field trash for 60 days, where they can be restored with all data, then they are deleted for good');
    expect(data.summary).toBe('Values are already hidden, the trash deletes them for good after 60 days');
    expect(data.consequence).not.toContain('at once');
  });

  it('a filter by name: MAY_CHANGE, validation already fails', () => {
    const f = find(r, 'filter', QFILTER.openS1);
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06' });
    expect(f.consequence).toBe('No field scheme a live project uses holds the field, so JQL already does not know it: Jira\'s JQL validation reports "Field \'Severity\' does not exist or you do not have permission to view it.", and the delete does not change that; search still returned the values of a field in no field scheme in the minutes watched, and a clause by name on a field in the trash returned nothing, so what it returns may change once the field is in the trash (not tested for a field in no field scheme)');
    expect(f.summary).toBe('JQL already fails validation, what it returns may change (not tested)');
    expect(summaryFits(f.summary)).toBe(true);
  });

  it('a filter by cf[N]: the same, quoting the cf[N] error', () => {
    const f = find(r, 'filter', QFILTER.byImpact);
    expect(f.effect).toBe('MAY_CHANGE');
    expect(f.consequence).toContain("Jira's JQL validation reports \"Field 'cf[10114]' does not exist or you do not have permission to view it.\", and the delete does not change that");
  });

  it('the board on the by-name filter: MAY_CHANGE, nothing counted as broken from JQL', () => {
    const b = find(r, 'board', QBOARD.incident);
    expect(b.effect).toBe('MAY_CHANGE');
    expect(b.consequence).toContain('so what the board shows may change once the field is in the trash');
    expect(b.summary).toBe('Its JQL already fails validation, what the board shows may change (not tested)');
    expect(all(r).filter((i) => (i.area === 'jql' || i.area === 'boards') && i.effect === 'BREAKS' && i.rule === 'F-06')).toEqual([]);
  });
});

describe('rename of a field no live field scheme holds', () => {
  const r = impactOf(idleSeverity(), QF.severity, { kind: 'rename', newName: 'Impact level' });

  it('a filter by name: MAY_CHANGE, not "JQL stops validating at once"', () => {
    const f = find(r, 'filter', QFILTER.openS1);
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-01' });
    expect(f.consequence).toBe('No field scheme a live project uses holds the field, so JQL already does not know it: Jira\'s JQL validation reports "Field \'Severity\' does not exist or you do not have permission to view it."; the rename changes nothing there now, but the JQL still says the old name (saved JQL is never rewritten), so if the field is added back to a field scheme a live project uses, that name no longer names it');
    expect(f.summary).toBe('Already unknown to JQL, the old name stays broken if the field comes back');
    expect(f.summary).not.toContain('stops validating');
  });

  it('the board on it: the same, for its filter; no BREAKS in the report', () => {
    const b = find(r, 'board', QBOARD.incident);
    expect(b.effect).toBe('MAY_CHANGE');
    expect(b.consequence).toContain("but the board's filter still says the old name");
    expect(all(r).filter((i) => (i.area === 'jql' || i.area === 'boards') && i.effect === 'BREAKS')).toEqual([]);
  });

  it('an automation JQL condition by name does not say it stops validating', () => {
    const rule = all(r).find((i) => i.area === 'automation')!;
    expect(rule.consequence).toContain('names a field JQL already does not know (no field scheme a live project uses holds it)');
    expect(rule.consequence).not.toContain('stops validating');
  });

  it('a field a live scheme holds keeps the BREAKS rows', () => {
    const live = impactOf(quillbrookFieldSchemesSnapshot(), QF.severity, { kind: 'rename', newName: 'Impact level' });
    expect(find(live, 'filter', QFILTER.openS1).effect).toBe('BREAKS');
  });
});
