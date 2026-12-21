// A JQL text whose project clause names only projects the app knows nothing of. A value shaped like a project key may
// be a former key of a project the app can see (Jira Server and Data Center keep accepting a project's old key in JQL;
// not tested on Cloud), so neither the row's lead nor its NONE summary says no project the app can see matches it; a
// numeric id keeps "matches no project the app can see".
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QS, quillbrookFieldSchemesSnapshot } from './fixtures-fs';

const OLD = '20201';
const row = (r: ImpactReport): ImpactItem => r.groups.flatMap((g) => g.items).find((i) => i.objectKind === 'filter' && i.objectId === OLD)!;

function withFilter(jql: string): Snapshot {
  const s = quillbrookFieldSchemesSnapshot();
  s.filters = [...s.filters, { id: OLD, name: 'Old project incidents', jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 }];
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: OLD, subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
  return s;
}

const removeApps = { kind: 'removeFromFieldScheme', schemeId: QS.apps } as const;

describe('dead project clause: a key-shaped value is never said to match no project the app can see', () => {
  it('NONE summary for OLDKEY says the app does not know the key', () => {
    const r = row(impactOf(withFilter('project = OLDKEY AND Severity = "S1 Critical"'), QF.severity, removeApps));
    expect(r.effect).toBe('NONE');
    expect(r.summary).toBe('Not affected: its JQL names only OLDKEY, a key the app does not know');
    expect(summaryFits(r.summary)).toBe(true);
    expect(r.consequence).toMatch(/^The project clause of the filter names only OLDKEY, which is the key of no project the app can see: /);
    expect(r.consequence).toContain('or it is a former key of a project the app can see');
  });

  it('two key-shaped values: plural wording', () => {
    const r = row(impactOf(withFilter('project in (OLDKEY, GONE) AND Severity = "S1 Critical"'), QF.severity, removeApps));
    expect(r.summary).toBe('Not affected: its JQL names only OLDKEY and GONE, keys the app does not know');
    expect(r.consequence).toContain('names only OLDKEY and GONE, which are the keys of no project the app can see');
  });

  it('a numeric id keeps "matches no project the app can see"', () => {
    const r = row(impactOf(withFilter('project = 10777 AND Severity = "S1 Critical"'), QF.severity, removeApps));
    expect(r.effect).toBe('NONE');
    expect(r.summary).toBe('Not affected: its JQL names only 10777, which no project the app can see matches');
    expect(r.consequence).toMatch(/^The project clause of the filter names only 10777, which matches no project the app can see: /);
    expect(r.consequence).not.toContain('former key');
  });
});
