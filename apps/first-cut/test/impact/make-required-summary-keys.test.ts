// The summary of a make-required data row says where the issues without a value are whenever it can: a shorter choice
// that keeps the project keys comes before any choice that keeps only the work-type names.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import { SET_REQUIRED_DATA_SUMMARY } from '../../src/impact/verdicts';
import { QF, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const TYPES = '"Epic" and "Story" issues';

describe('SET_REQUIRED_DATA_SUMMARY keeps the project keys before it drops them', () => {
  it('no screen asks: names the projects when the first choice is too long', () => {
    const s = SET_REQUIRED_DATA_SUMMARY('', 'PAPI', '', TYPES);
    expect(s).toContain('in PAPI');
    expect(summaryFits(s)).toBe(true);
  });

  it('editing may ask: names the projects when the first choice is too long', () => {
    const s = SET_REQUIRED_DATA_SUMMARY('PAPI, PDASH', '', '', '"Epic", "Story" and "Bug" issues');
    expect(s).toContain('in PAPI, PDASH');
    expect(summaryFits(s)).toBe(true);
  });

  it('only transition screens ask, or a transition screen may ask: names the projects', () => {
    for (const s of [SET_REQUIRED_DATA_SUMMARY('', '', 'PAPI, PDASH', '"Epic", "Story" and "Bug" issues'), SET_REQUIRED_DATA_SUMMARY('', '', '', '"Epic", "Story" and "Bug" issues', 'PAPI, PDASH')]) {
      expect(s).toContain('in PAPI, PDASH');
      expect(summaryFits(s)).toBe(true);
    }
  });
});

describe('setRequiredInFieldScheme x a field the scheme gives only some work types', () => {
  it('Story Points in the Default Field Scheme (Epic and Story only): the data row summary names PAPI', () => {
    const r = impactOf(fs(), QF.storyPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    const data = r.groups.flatMap((g) => g.items).find((i) => /without a value/.test(i.summary) && /no screen asks/.test(i.summary));
    expect(data, JSON.stringify(r.groups.flatMap((g) => g.items).map((i) => i.summary))).toBeDefined();
    expect(data!.summary).toContain('PAPI');
    expect(summaryFits(data!.summary)).toBe(true);
  });
});
