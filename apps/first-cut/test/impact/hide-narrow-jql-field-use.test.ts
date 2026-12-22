// Hide and narrowContext x JQL (field-configuration sites): what a row may claim depends on how the JQL uses the field
// (a value clause, an IS EMPTY clause, or only ORDER BY), whether the field stays shown somewhere after the change, and
// a sentence about a JQL text that covers most of a large site stays short.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { BOARD, CONFIG, F, FILTER, P, quillbrookSnapshot } from '../fixtures/snapshot';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const row = (r: ImpactReport, id: string): ImpactItem => all(r).find((i) => i.objectKind === 'filter' && i.objectId === id)!;

/** The fixture plus one filter, its references as the crawl records them. */
function withFilter(id: string, name: string, jql: string, places: ('where' | 'orderBy')[], shared: string[] = [P.APPS]): Snapshot {
  const s = quillbrookSnapshot();
  s.filters = [...s.filters, { id, name, jql, sharing: 'project', sharedProjectIds: shared, favouritedCount: 0, subscriptionCount: 0 }];
  for (const place of places) s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, fieldId: F.severity, form: 'NAME', asWritten: 'Severity', place });
  return s;
}

describe('hide: a field the change leaves hidden in every project keeps its JQL rows MAY_CHANGE', () => {
  /** Default Field Configuration (APPS, PAPI, PDASH) already hides Severity; ITS uses "ITS incident fields". */
  function hiddenElsewhere(): Snapshot {
    const s = quillbrookSnapshot();
    s.fieldConfigItems = [...s.fieldConfigItems, { configId: CONFIG.defaultConfig, fieldId: F.severity, isHidden: true, isRequired: false, renderer: null }];
    s.fieldConfigSchemes = s.fieldConfigSchemes.map((x) => (x.id === '10501' ? { ...x, projectIds: [P.APPS, P.PAPI, P.PDASH] } : x));
    return s;
  }

  it('"High severity bugs" (project = APPS) and its board stay MAY_CHANGE once Severity is hidden everywhere', () => {
    const r = impactOf(hiddenElsewhere(), F.severity, { kind: 'hide', configId: CONFIG.itsIncident });
    const filter = row(r, FILTER.highSeverityBugs);
    expect(filter).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29' });
    expect(filter.consequence).not.toContain('does not change');
    const board = all(r).find((i) => i.objectKind === 'board' && i.objectId === BOARD.appsBugs)!;
    expect(board.effect).toBe('MAY_CHANGE');
  });

  it('while another project still shows the field, the same filter is NONE', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'hide', configId: CONFIG.itsIncident });
    expect(row(r, FILTER.highSeverityBugs)).toMatchObject({ effect: 'NONE', rule: 'F-29' });
  });
});

describe('hide and narrowContext x a filter that names the field only in ORDER BY, or with IS EMPTY', () => {
  const sortOnly = () => withFilter('20006', 'APPS by severity', 'project = APPS ORDER BY Severity', ['orderBy']);
  const isEmpty = () => withFilter('20004', 'APPS without severity', 'project = APPS AND Severity is EMPTY', ['where']);

  it('hide x sort-only: the issues are not expected to change, only their order', () => {
    const f = row(impactOf(sortOnly(), F.severity, { kind: 'hide', configId: CONFIG.defaultConfig }), '20006');
    expect(f.effect).toBe('MAY_CHANGE');
    expect(f.consequence).toBe('Its JQL names "Severity" only in ORDER BY, so the issues it returns are not expected to change; hidden fields are dropped from the search index (Atlassian KB), so issues from the projects that use "Default Field Configuration" may come back in another order (not tested)');
    expect(f.consequence).not.toContain('may match no issues');
    expect(f.summary).toBe('Returns the same issues, their order may change (not tested)');
  });

  it('hide x IS EMPTY: no direction is claimed', () => {
    const f = row(impactOf(isEmpty(), F.severity, { kind: 'hide', configId: CONFIG.defaultConfig }), '20004');
    expect(f.effect).toBe('MAY_CHANGE');
    expect(f.consequence).toBe('Hidden fields are dropped from the search index (Atlassian KB), so what its clauses on "Severity" match in the projects that use "Default Field Configuration" may change (not tested)');
    expect(f.summary).toBe('What it matches in the projects using this configuration may change (not tested)');
  });

  it('hide x a value clause keeps "may match no issues"', () => {
    const f = row(impactOf(quillbrookSnapshot(), F.severity, { kind: 'hide', configId: CONFIG.defaultConfig }), FILTER.highSeverityBugs);
    expect(f.consequence).toContain('so its clauses on "Severity" may match no issues from');
  });

  it('narrowContext keeping ITS x sort-only: the same issues, possibly in another order', () => {
    const f = row(impactOf(sortOnly(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.ITS] }), '20006');
    expect(f.effect).toBe('MAY_CHANGE');
    expect(f.consequence).toBe('Its JQL names the field only in ORDER BY, so the issues it returns are not expected to change; issues in APPS may come back in another order once the field no longer applies there (not tested)');
    expect(f.consequence).not.toContain('keep matching');
    expect(summaryFits(f.summary)).toBe(true);
  });

  it('narrowContext keeping ITS x IS EMPTY: what it matches may change, no "keep or stop matching"', () => {
    const f = row(impactOf(isEmpty(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.ITS] }), '20004');
    expect(f.consequence).toMatch(/^What its clauses on the field match in APPS may change: not tested/);
  });

  it('narrowContext keeping no project x sort-only: no "may stop matching"', () => {
    const f = row(impactOf(sortOnly(), F.severity, { kind: 'narrowContext', keepProjectIds: [] }), '20006');
    expect(f.consequence).toMatch(/^No project keeps the field; its JQL names it only in ORDER BY, so the issues it matches are not expected to change, only their order in APPS; whether Jira still accepts JQL/);
    expect(f.summary).toBe('The JQL may stop validating (not tested)');
  });

  it('a saved-filter clause that runs a filter with a clause on the field is not sort-only', () => {
    const s = withFilter('20007', 'Via high severity', `filter = ${FILTER.highSeverityBugs} ORDER BY Severity`, ['orderBy']);
    const f = row(impactOf(s, F.severity, { kind: 'hide', configId: CONFIG.defaultConfig }), '20007');
    expect(f.consequence).not.toContain('only in ORDER BY');
  });
});

describe('a JQL text that covers most of a large site gets a short sentence', () => {
  /** 300 more projects, all in Severity's global context; a filter that rules out only ITS. */
  function largeSite(): Snapshot {
    const s = withFilter('20010', 'Everything but ITS', 'project != ITS AND Severity = "Sev-1"', ['where'], []);
    for (let i = 0; i < 300; i++) s.projects.push({ id: String(30000 + i), key: `TEAM${i}`, name: `Team ${i}`, typeKey: 'software', simplified: false });
    return s;
  }

  it('hide in "ITS incident fields": NONE, and the sentence says what the JQL rules out instead of listing 303 projects', () => {
    const f = row(impactOf(largeSite(), F.severity, { kind: 'hide', configId: CONFIG.itsIncident }), '20010');
    expect(f.effect).toBe('NONE');
    expect(f.consequence).toBe('Its JQL returns no issue from ITS, the project using "ITS incident fields", so what it returns does not change');
  });

  it('narrowContext keeping ITS: the dropped projects are capped at 8 keys and "N more projects"', () => {
    const f = row(impactOf(largeSite(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.ITS] }), '20010');
    expect(f.effect).toBe('MAY_CHANGE');
    expect(f.consequence).toContain('and 294 more projects');
    expect(f.consequence.length).toBeLessThan(400);
    expect(summaryFits(f.summary)).toBe(true);
  });

  it('a short cover is still listed', () => {
    const s = withFilter('20011', 'APPS severity', 'project = APPS AND Severity = "Sev-1"', ['where']);
    const f = row(impactOf(s, F.severity, { kind: 'hide', configId: CONFIG.itsIncident }), '20011');
    expect(f.consequence).toBe('Its JQL covers only APPS, not ITS, the project using "ITS incident fields", so what it returns does not change');
  });
});
