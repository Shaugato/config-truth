// A removal or required change on a field scheme whose rows name both projects known to use the scheme and projects
// listed on more than one field scheme (the crawl cannot tell which one Jira uses): the summary never states the outcome
// for a doubtful project without its condition. It keeps the certain projects and says the doubtful ones with the
// condition ('in ITS (APPS: if it uses this scheme)'), or names only the certain ones when that does not fit.
import { describe, expect, it } from 'vitest';
import { mixedUnsureSummary } from '../../src/impact/change-scheme';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, QS, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const transition = (r: ImpactReport, id: string): ImpactItem => all(r).find((i) => i.objectKind === 'transition' && i.objectId === `${WORKFLOW}/${id}`)!;

/** APPS listed on ITS's scheme too (it stays on scheme 36): ITS uses scheme 35 for certain, APPS may. */
function appsAlsoOnIts(): Snapshot {
  const s = fs();
  s.fieldSchemes = s.fieldSchemes!.map((x) => (x.id === QS.its ? { ...x, projectIds: [...x.projectIds, QP.APPS] } : x));
  return s;
}

describe('removeFromFieldScheme 35 with ITS certain and APPS doubtful', () => {
  const r = impactOf(appsAlsoOnIts(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });

  it('Start work: the outcome for ITS, APPS with its condition', () => {
    const start = transition(r, '21');
    expect(start.projectKeys).toEqual(['APPS', 'ITS']);
    expect(start.summary).toBe('Start work stops requiring Severity in ITS (APPS: if it uses this scheme)');
    expect(start.consequence).toContain('so this holds there only if it uses');
  });

  it('Reopen and the data row never state the outcome for APPS without the condition', () => {
    for (const row of [transition(r, '41'), all(r).find((i) => i.area === 'data')!]) {
      expect(summaryFits(row.summary)).toBe(true);
      // APPS is named only with its condition, or not at all
      const bare = row.summary.replace(' (APPS: if it uses this scheme)', '').replace(' and maybe APPS', '');
      expect(bare, row.summary).not.toMatch(/\bAPPS\b/);
    }
    expect(transition(r, '41').summary).toBe('Reopen may fail in ITS (APPS: if it uses this scheme) once the field leaves (not tested)');
  });
});

describe('mixedUnsureSummary', () => {
  it('names the doubtful key with its condition, then "and maybe", then only the certain keys, as fits 90 characters', () => {
    expect(mixedUnsureSummary('Start work stops requiring Severity in APPS, ITS', [['APPS', 'ITS']], ['APPS']))
      .toBe('Start work stops requiring Severity in ITS (APPS: if it uses this scheme)');
    const long = 'Transition "Confirm customer impact" stops requiring Severity in APPS, ITS';
    const out = mixedUnsureSummary(long, [['APPS', 'ITS']], ['APPS']);
    expect(summaryFits(out)).toBe(true);
    expect(out).toBe('Transition "Confirm customer impact" stops requiring Severity in ITS and maybe APPS');
  });

  it('a summary that does not name a doubtful project is left as it is', () => {
    expect(mixedUnsureSummary('The field is no longer available in the projects using this scheme', [['APPS', 'ITS']], ['APPS']))
      .toBe('The field is no longer available in the projects using this scheme');
  });

  it('a list shortened by keyList is read too', () => {
    const keys = ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A7', 'A8', 'A9', 'APPS'];
    const out = mixedUnsureSummary('Values in A1, A2, A3, A4, A5, A6, A7, A8 and 2 more projects are hidden', [keys], ['A1']);
    expect(out.replace(' (A1: if it uses this scheme)', '').replace(' and maybe A1', '')).not.toMatch(/\bA1\b/);
    expect(out).toContain('A9');
    expect(summaryFits(out)).toBe(true);
  });
});
