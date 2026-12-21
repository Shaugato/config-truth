// removeFromFieldScheme NONE rows of a JQL text that also sorts by the field: the board summary keeps the keys through a
// shorter board lead before it drops them, and its last resort speaks of the issue order, never "their order" (which,
// after "stored values", reads as the order of the values).
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import { REMOVE_FS_BOARD_VERDICT, REMOVE_FS_JQL_VERDICT } from '../../src/impact/verdicts';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { QBOARD, QF, QFILTER, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const MANY = 'APPS, ITS, PAPI, PDASH, OPS, SALES, LEGAL, FIN';

describe('removeFromFieldScheme: the sort caveat of a board summary', () => {
  it('Target release date out of the Default Field Scheme: board 43 keeps "sorting in PAPI, PDASH", as filter 10056 does', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    const b = all(r).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.platform)!;
    const f = all(r).find((i) => i.objectKind === 'filter' && i.objectId === QFILTER.nextRelease)!;
    expect(b.summary).toBe('Not affected: the board matches any stored values (sorting in PAPI, PDASH not tested)');
    expect(f.summary).toBe('Not affected: still matches any stored values (sorting in PAPI, PDASH not tested)');
    expect(summaryFits(b.summary)).toBe(true);
  });

  it('the long board lead still comes first when the keys fit it', () => {
    expect(REMOVE_FS_BOARD_VERDICT.summary('value', 'ITS', true)).toBe("Not affected: the board's JQL still matches any stored values (sorting in ITS not tested)");
    expect(REMOVE_FS_BOARD_VERDICT.summary('other', 'PAPI, PDASH', true)).toBe("Not affected: the board's JQL matches the same issues (sorting in PAPI, PDASH not tested)");
  });

  it('keys too long for any lead: "(issue order not tested)", never "their order"', () => {
    for (const s of [
      REMOVE_FS_BOARD_VERDICT.summary('value', MANY, true), REMOVE_FS_BOARD_VERDICT.summary('other', MANY, true),
      REMOVE_FS_JQL_VERDICT.summary('value', MANY, true), REMOVE_FS_JQL_VERDICT.summary('other', MANY, true),
      REMOVE_FS_BOARD_VERDICT.summary('sortOnly', MANY), REMOVE_FS_JQL_VERDICT.summary('sortOnly', MANY),
    ]) {
      expect(s).toMatch(/\(issue order not tested\)$/);
      expect(s).not.toContain('their order');
      expect(summaryFits(s)).toBe(true);
    }
    expect(REMOVE_FS_BOARD_VERDICT.summary('value', MANY, true)).toBe("Not affected: the board's JQL still matches any stored values (issue order not tested)");
  });
});
