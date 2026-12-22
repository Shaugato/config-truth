// Jira lists a field's work types in a field scheme in no fixed order: on the test site Story Points is restricted to
// ["10000", "10014"] (Epic, Story) in one scheme and ["10014", "10000"] in another. Work-type names are sorted before
// they are said, so the same field reads the same in every scheme's report.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { issuesOfTypes, workTypeWords } from '../../src/impact/dependents';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { QF, QS, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const texts = (r: ImpactReport): string => all(r).map((i) => `${i.summary}\n${i.consequence}\n${i.what}`).join('\n');

describe('work-type names are said in one order whatever order Jira lists them in', () => {
  it('workTypeWords and issuesOfTypes sort by name, then unnamed ids', () => {
    const ix = buildIndex(fs());
    expect(workTypeWords(ix, [WT.story, WT.epic])).toBe('"Epic" and "Story"');
    expect(workTypeWords(ix, [WT.epic, WT.story])).toBe('"Epic" and "Story"');
    expect(issuesOfTypes(ix, [WT.task, WT.bug, WT.story], 'or')).toBe('"Bug", "Story" or "Task" issues');
    expect(workTypeWords(ix, ['99999', WT.story, '10500'])).toBe('"Story", issue type 10500 and issue type 99999');
  });

  it('Story Points (["Epic","Story"] in scheme 1, ["Story","Epic"] in scheme 36): the same words in both reports', () => {
    for (const kind of ['setRequired', 'remove'] as const) {
      const of = (schemeId: string): string => texts(impactOf(fs(), QF.storyPoints, kind === 'setRequired'
        ? { kind: 'setRequiredInFieldScheme', schemeId, required: true }
        : { kind: 'removeFromFieldScheme', schemeId }));
      for (const text of [of(QS.defaultScheme), of(QS.apps)]) {
        expect(text, kind).not.toContain('"Story" and "Epic"');
        expect(text, kind).toContain('"Epic" and "Story"');
      }
    }
  });
});

describe('the headline names the work types asked for in the same sorted order', () => {
  it('Severity out of 36 for Task and Bug, asked in either order: one headline', () => {
    const a = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.task, WT.bug] });
    const b = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug, WT.task] });
    expect(a.headline).toContain('for "Bug" and "Task" issues');
    expect(a.headline).toBe(b.headline);
  });
});
