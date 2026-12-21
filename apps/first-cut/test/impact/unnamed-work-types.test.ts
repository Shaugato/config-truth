// A work type whose name the snapshot does not record (a field-configuration site, where the crawl reads issue-type
// names only with the field schemes; or a type deleted since) is said by its id, "issue type 10010", never quoted as
// if the id were its name ('"10010" issues'). With the name recorded, the name is said.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { issuesOfTypes, workTypeWords } from '../../src/impact/dependents';
import { changePhrase } from '../../src/impact/text';
import type { ImpactReport } from '../../src/impact/types';
import { F, SCREEN, quillbrookSnapshot } from '../fixtures/snapshot';
import { QS, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const texts = (r: ImpactReport): string[] => [r.headline, ...r.groups.flatMap((g) => g.items.flatMap((i) => [i.what, i.summary, i.consequence]))];

describe('work types whose names were not recorded', () => {
  it('a field-configuration site: the F-26 and F-30 rows say "issue type 10010", never "10010" quoted', () => {
    // ITS's own context of Severity is limited to issue type 10010; the snapshot records no work type names
    for (const screenId of [SCREEN.itsCreate, SCREEN.itsViewEdit]) {
      const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'removeFromScreen', screenId });
      for (const t of texts(r)) expect(t).not.toContain('"10010"');
      expect(texts(r).some((t) => t.includes('issues of issue type 10010 in ITS'))).toBe(true);
    }
    const create = impactOf(quillbrookSnapshot(), F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsCreate })
      .groups.flatMap((g) => g.items).find((i) => i.rule === 'F-26')!;
    expect(create.what).toContain('by field configuration "ITS incident fields" for issue type 10010,');
    expect(create.consequence).toContain('Jira refuses to create issues of issue type 10010 in ITS');
  });

  it('with the name recorded, the name is said', () => {
    const s = quillbrookSnapshot();
    s.workTypes = [{ id: '10010', name: 'Incident', subtask: false }];
    const r = impactOf(s, F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsViewEdit });
    const resolve = r.groups.flatMap((g) => g.items).find((i) => i.rule === 'F-30')!;
    expect(resolve.consequence).toContain('from Jira\'s screens on "Incident" issues in ITS (which work type uses which workflow was not read)');
  });

  it('the phrases: names quoted, ids said as issue types, a mix keeps both', () => {
    const s = fs();
    const ix = buildIndex(s);
    expect(issuesOfTypes(ix, [WT.bug])).toBe('"Bug" issues');
    expect(issuesOfTypes(ix, ['20001'])).toBe('issues of issue type 20001');
    expect(issuesOfTypes(ix, [WT.bug, '20001'], 'or')).toBe('issues of "Bug" or issue type 20001');
    expect(issuesOfTypes(ix, 'all')).toBe('issues');
    expect(workTypeWords(ix, ['20001', '20002'])).toBe('issue type 20001 and issue type 20002');
    expect(changePhrase({ kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true, workTypeIds: ['20001'] }, 'Severity', s))
      .toBe('Making "Severity" required in field scheme "Quillbrook Apps field scheme" for issues of issue type 20001');
    expect(changePhrase({ kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true, workTypeIds: [WT.bug] }, 'Severity', s))
      .toBe('Making "Severity" required in field scheme "Quillbrook Apps field scheme" for "Bug" issues');
  });
});
