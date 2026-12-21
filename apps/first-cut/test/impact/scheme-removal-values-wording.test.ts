// removeFromFieldScheme x the field's values: after the field leaves a project's field scheme, issue reads, edit and
// create leave it out, while JQL still matches the stored values [E2]. The data row says exactly that ("no longer show
// or edit there (JQL still matches them)"), never "not accessible", which would contradict the same report's JQL rows.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { QF, QS, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const data = (r: ImpactReport): ImpactItem => all(r).find((i) => i.area === 'data')!;

describe('the removeFromFieldScheme data row says the values no longer show or edit, and that JQL still matches them', () => {
  it('Severity out of scheme 35: the ITS row', () => {
    const d = data(impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its }));
    expect(d).toMatchObject({ effect: 'BREAKS', rule: 'F-11' });
    expect(d.consequence).toMatch(/^Values in ITS stay stored but no longer show or edit there \(JQL still matches them\) until the field is added back to ".+"; adding it back brings every value back$/);
    expect(d.summary).toBe('Values in ITS stay stored but no longer show or edit until the field is added back');
  });

  it('a work-type removal keeps the same words', () => {
    const d = data(impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug] }));
    expect(d.consequence).toContain('stay stored but no longer show or edit there (JQL still matches them) until the field is added back to "Quillbrook Apps field scheme"');
    expect(d.summary).toBe('Values on "Bug" issues in APPS no longer show or edit until the field is added back');
  });

  it('sweep: no removeFromFieldScheme report says "not accessible", and every summary fits', () => {
    for (const fieldId of Object.values(QF)) {
      for (const schemeId of [QS.defaultScheme, QS.its, QS.apps]) {
        let r: ImpactReport;
        try {
          r = impactOf(fs(), fieldId, { kind: 'removeFromFieldScheme', schemeId });
        } catch {
          continue;
        }
        for (const i of all(r)) {
          expect(`${i.consequence} ${i.summary}`).not.toContain('not accessible');
          expect(summaryFits(i.summary), i.summary).toBe(true);
        }
      }
    }
  });
});
