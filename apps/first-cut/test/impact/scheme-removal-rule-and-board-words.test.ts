// removeFromFieldScheme wording:
// - a board's NONE summary names the board's JQL in every form, the shorter one included ("board JQL matches ..."): the
//   board shows what its JQL returns, so the board itself never "matches any stored values";
// - a built-in post function or condition of a type the trash test did not try ("Copy value from other field") never
//   cites the trash result as if seen for that type: it says what the tried type did, as delete does;
// - a board whose filter leaves out its location (a project of R) names only the projects it shows, and README says so.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import { REMOVE_FS_BOARD_VERDICT } from '../../src/impact/verdicts';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { QBOARD, QF, QFILTER, QP, QS, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

describe('removeFromFieldScheme: a board summary names its JQL', () => {
  it('Target release date out of each scheme: board 43 says "JQL" in every report', () => {
    for (const schemeId of [QS.defaultScheme, QS.its, QS.apps]) {
      const b = all(impactOf(fs(), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId })).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.platform);
      if (b === undefined) continue;
      expect(b.summary, schemeId).toContain('JQL');
      expect(b.summary, schemeId).not.toContain('the board matches');
    }
  });

  it('the shorter board forms keep "JQL" and fit', () => {
    const keys = 'PAPI, PDASH';
    expect(REMOVE_FS_BOARD_VERDICT.summary('value', keys, true)).toBe('Not affected: board JQL matches any stored values (sorting in PAPI, PDASH not tested)');
    expect(REMOVE_FS_BOARD_VERDICT.summary('other', 'APPS, PAPI, PDASH', true)).toBe('Not affected: board JQL matches the same issues (sorting in APPS, PAPI, PDASH not tested)');
    for (const s of [REMOVE_FS_BOARD_VERDICT.summary('value', keys, true), REMOVE_FS_BOARD_VERDICT.summary('other', 'APPS, PAPI, PDASH', true)]) expect(summaryFits(s)).toBe(true);
  });
});

describe('removeFromFieldScheme: a built-in rule type the trash test did not try', () => {
  const withRule = (ruleKind: 'postFunction' | 'condition', ruleType: string, path: string) => {
    const s = fs();
    s.workflowRuleRefs = [...s.workflowRuleRefs, { workflowId: WORKFLOW, workflowName: 'Quillbrook incident workflow', transitionId: '71', transitionName: 'Archive', toStatusName: 'Archived', ruleKind, ruleType, ruleSubType: null, fieldId: QF.severity, path, hasScreen: false, transitionScreenId: null, ignoreContext: null }];
    return all(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its })).find((i) => i.area === 'workflows' && i.consequence.includes('"Archive"'))!;
  };

  it('a "Copy value from other field" post function: the sentence says what an Update field post function did', () => {
    const row = withRule('postFunction', 'system:copy-value-from-other-field', 'parameters.sourceFieldKey');
    expect(row.consequence).toContain('what the "Copy value from other field" post function on transition "Archive" does there was not tested (with a built-in Update field post function on a field in the trash, Jira refused the transition with a 422)');
    expect(row.consequence).not.toContain('(with the field in the trash, Jira refused the transition)');
  });

  it('a built-in condition of another type: the sentence says what the field-value condition did', () => {
    const row = withRule('condition', 'system:restrict-issue-transition', 'parameters.fieldKey');
    expect(row.consequence).toContain('(a built-in field-value condition on a field in the trash hid its transition)');
    expect(row.consequence).not.toContain('Jira stopped offering the transition');
  });

  it('the tried types keep their own words', () => {
    expect(withRule('postFunction', 'system:update-field', 'parameters.field').consequence).toContain('(with the field in the trash, Jira refused the transition)');
    expect(withRule('condition', 'system:check-field-value', 'parameters.fieldId').consequence).toContain('(with the field in the trash, Jira stopped offering the transition)');
  });
});

describe('removeFromFieldScheme: a board whose filter leaves out its location', () => {
  it('PAPI on scheme 36 and the PAPI board (located in PAPI) on "project = APPS": BREAKS, names APPS only, the "what" does not name PAPI', () => {
    const s = fs();
    s.fieldSchemes = s.fieldSchemes!.map((x) => (x.id === QS.apps ? { ...x, projectIds: [...x.projectIds, QP.PAPI] } : x.id === QS.defaultScheme ? { ...x, projectIds: x.projectIds.filter((p) => p !== QP.PAPI) } : x));
    s.filters = s.filters.map((f) => (f.id === QFILTER.papiBoard ? { ...f, jql: 'project = APPS ORDER BY Rank ASC' } : f));
    // Jira lists the projects the filter names as the board's projects
    s.boards = s.boards.map((b) => (b.id === QBOARD.papi ? { ...b, name: 'Cross-team board', projectIds: [QP.APPS] } : b));
    const row = all(impactOf(s, QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.apps })).find((i) => i.objectKind === 'board' && i.objectId === QBOARD.papi && i.what.includes('estimates'))!;
    expect(row).toMatchObject({ effect: 'BREAKS', projectKeys: ['APPS'] });
    expect(row.what).not.toContain('PAPI');
  });

  it('README no longer says that row names the location', () => {
    const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
    expect(readme).not.toContain('the row still names the location');
    expect(readme).toContain('a location its filter leaves out is not named');
  });
});
