// hide x a JQL text that covers none of the projects using the configuration, when the change leaves the field hidden
// in every project that has it. Such a text returns no issue from those projects, so it is never told its clauses "may
// match no issues from the projects that use" the configuration; what is open is whether Jira still accepts JQL on a
// field hidden everywhere (not tested), so the row stays MAY_CHANGE and says that.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { BOARD, CONFIG, F, FILTER, P, quillbrookSnapshot } from '../fixtures/snapshot';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

/** Default Field Configuration (APPS, PAPI, PDASH) already hides Severity; ITS uses "ITS incident fields". */
function hiddenElsewhere(): Snapshot {
  const s = quillbrookSnapshot();
  s.fieldConfigItems = [...s.fieldConfigItems, { configId: CONFIG.defaultConfig, fieldId: F.severity, isHidden: true, isRequired: false, renderer: null }];
  s.fieldConfigSchemes = s.fieldConfigSchemes.map((x) => (x.id === '10501' ? { ...x, projectIds: [P.APPS, P.PAPI, P.PDASH] } : x));
  return s;
}

describe('hide, field hidden everywhere after the change, JQL outside the hiding projects', () => {
  const r = impactOf(hiddenElsewhere(), F.severity, { kind: 'hide', configId: CONFIG.itsIncident });

  it('"High severity bugs" (project = APPS): MAY_CHANGE, says only validation is open', () => {
    const f = all(r).find((i) => i.objectKind === 'filter' && i.objectId === FILTER.highSeverityBugs)!;
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29' });
    expect(f.consequence).toBe('Its JQL covers only APPS, not ITS, the project using "ITS incident fields", so the change touches none of the issues it returns; but the change leaves the field hidden in every project that has it, and whether Jira still accepts JQL on a field hidden everywhere was not tested');
    expect(f.consequence).not.toContain('may match no issues');
    expect(f.summary).toBe('The JQL may stop validating (not tested)');
    expect(summaryFits(f.summary)).toBe(true);
  });

  it('the board on it says the same for what the board shows', () => {
    const b = all(r).find((i) => i.objectKind === 'board' && i.objectId === BOARD.appsBugs)!;
    expect(b.effect).toBe('MAY_CHANGE');
    expect(b.consequence).toContain('so the change touches none of the issues the board shows; but the change leaves the field hidden in every project that has it');
    expect(b.summary).toBe("The board's JQL may stop validating (not tested)");
    expect(b.summary).not.toContain('no issues from those projects');
  });
});
