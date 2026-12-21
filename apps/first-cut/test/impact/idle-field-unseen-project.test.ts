// Delete and rename of a field that no field scheme a live project uses holds, on a site where a live project the app
// cannot see uses a field scheme. The crawl asks only the projects it can see whether Jira makes such a field available
// outside their field scheme (Jira does so for some product fields, docs/field-schemes.md 2.5), and then says the
// field is "available in no company-managed project the app can see". The idle rows keep their effects but must not
// claim as settled that JQL does not know the field or that its values are hidden: they add the doubt, and their
// summaries say it as possible.
import { describe, expect, it } from 'vitest';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { impactOf } from '../../src/impact/engine';
import { unplacedAvailability } from '../../src/impact/outside-schemes';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { IDLE_UNSEEN_DOUBT } from '../../src/impact/verdicts';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QS, quillbrookFieldSchemesSnapshot } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const find = (r: ImpactReport, kind: ImpactItem['objectKind'], id: string): ImpactItem => all(r).find((i) => i.objectKind === kind && i.objectId === id)!;

const CLAIM_SEEN = 'fieldSchemes: 1 custom field is only in field schemes no project uses and is available in no company-managed project the app can see: Severity (customfield_10114)';

/** Severity only in a field scheme no live project uses; optionally a project the app cannot see uses the APPS scheme. */
function idleSeverity(unseen: boolean): Snapshot {
  const s = quillbrookFieldSchemesSnapshot();
  s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === QS.ctsit ? { ...x, fieldIds: [QF.severity] }
    : { ...x, fieldIds: x.fieldIds.filter((f) => f !== QF.severity) }));
  s.fieldSchemeItems = s.fieldSchemeItems.filter((i) => i.fieldId !== QF.severity);
  if (unseen) {
    s.stages.fieldSchemes.warnings = [
      unseenProjectWarning({ id: QS.apps, name: 'Quillbrook Apps field scheme' }, '10099', 'HIDDEN'),
      CLAIM_SEEN,
    ];
  }
  return s;
}

describe('the crawl\'s "available in no company-managed project the app can see" line', () => {
  it('is read as the claim for the projects the app can see: the field is placed nowhere among them', () => {
    const u = unplacedAvailability(idleSeverity(true));
    expect(u.nowhere.has(QF.severity)).toBe(true);
    expect(u.unsettled.has(QF.severity)).toBe(false);
    expect(u.unnamedMayBe).toBe(false);
  });
});

describe('delete of an idle field while a project the app cannot see uses a field scheme', () => {
  const r = impactOf(idleSeverity(true), QF.severity, { kind: 'delete' });

  it('the data row keeps BREAKS and says the values may already be hidden, with the doubt', () => {
    const data = all(r).find((i) => i.area === 'data')!;
    expect(data).toMatchObject({ effect: 'BREAKS', rule: 'F-11' });
    expect(data.consequence.endsWith(`; ${IDLE_UNSEEN_DOUBT}`)).toBe(true);
    expect(data.summary).toBe('Values may already be hidden, the trash deletes them for good after 60 days');
    expect(summaryFits(data.summary)).toBe(true);
  });

  it('a filter by name: MAY_CHANGE, its summary says JQL may already fail validation', () => {
    const f = find(r, 'filter', QFILTER.openS1);
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06' });
    expect(f.consequence).toContain(IDLE_UNSEEN_DOUBT);
    expect(f.summary).toBe('JQL may already fail validation, what it returns may change (not tested)');
    expect(summaryFits(f.summary)).toBe(true);
  });

  it('the board on that filter says the same', () => {
    const b = find(r, 'board', QBOARD.incident);
    expect(b.effect).toBe('MAY_CHANGE');
    expect(b.consequence).toContain(IDLE_UNSEEN_DOUBT);
    expect(b.summary).toBe('Its JQL may already fail validation, what the board shows may change (not tested)');
  });

  it('with no project the app cannot see, the rows keep their settled wording', () => {
    const plain = impactOf(idleSeverity(false), QF.severity, { kind: 'delete' });
    for (const i of all(plain)) expect(i.consequence).not.toContain(IDLE_UNSEEN_DOUBT);
    expect(find(plain, 'filter', QFILTER.openS1).summary).toBe('JQL already fails validation, what it returns may change (not tested)');
  });
});

describe('rename of an idle field while a project the app cannot see uses a field scheme', () => {
  const r = impactOf(idleSeverity(true), QF.severity, { kind: 'rename', newName: 'Impact level' });

  it('a filter by name: MAY_CHANGE with the doubt, never "Already unknown to JQL" as settled', () => {
    const f = find(r, 'filter', QFILTER.openS1);
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-01' });
    expect(f.consequence).toContain(IDLE_UNSEEN_DOUBT);
    expect(f.summary).toBe('May already be unknown to JQL, the old name stays broken if the field comes back');
    expect(summaryFits(f.summary)).toBe(true);
  });

  it('the board and the automation JQL condition carry the doubt too', () => {
    expect(find(r, 'board', QBOARD.incident).consequence).toContain(IDLE_UNSEEN_DOUBT);
    const rule = all(r).find((i) => i.area === 'automation')!;
    // the rule's smart value part (BREAKS) decides its summary; the JQL part's sentence carries the doubt
    expect(rule.consequence).toContain(IDLE_UNSEEN_DOUBT);
    expect(rule.consequence).toContain('names a field JQL already does not know');
  });
});
