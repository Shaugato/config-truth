// A filter whose where clause rules a project out (`project not in (X)`, `project != X`, `NOT project = X`) returns no
// issue from X: its rows never name or count X, and a removal from X's field scheme says the JQL does not cover X.
import { describe, expect, it } from 'vitest';
import { findJqlFieldRefs } from '../../src/crawl/jql-refs';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { jqlCoverIds, jqlProjectScope } from '../../src/impact/jql-scope';
import { summaryFits } from '../../src/impact/summary';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

/** The decoy filter (private, on no board) with its JQL replaced, and its references read again. */
function withDecoy(jql: string): Snapshot {
  const s = fs();
  s.filters = s.filters.map((f) => (f.id === QFILTER.decoy ? { ...f, jql, sharedProjectIds: [] } : f));
  s.jqlFieldRefs = s.jqlFieldRefs.filter((r) => !(r.sourceKind === 'filter' && r.sourceId === QFILTER.decoy));
  for (const r of findJqlFieldRefs(jql, s.fields, s.systemFields)) {
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: QFILTER.decoy, subId: null, fieldId: r.fieldId, form: r.form, asWritten: r.asWritten, place: r.place });
  }
  return s;
}

const decoyRow = (s: Snapshot, change: ChangeSpec): ImpactItem => all(impactOf(s, QF.severity, change)).find((i) => i.objectId === QFILTER.decoy)!;

describe('jqlProjectScope: an AND-ed negated project clause rules its projects out', () => {
  const ix = buildIndex(fs());
  it('keeps the excluded ids on an open scope, and takes them out of a set', () => {
    expect(jqlProjectScope(ix, 'Severity = "S1 Critical" AND project not in (APPS)')).toEqual({ kind: 'any', excluded: [QP.APPS] });
    expect(jqlProjectScope(ix, 'Severity = "S1 Critical" AND project != APPS')).toEqual({ kind: 'any', excluded: [QP.APPS] });
    expect(jqlProjectScope(ix, 'NOT project = APPS AND Severity = "S1 Critical"')).toEqual({ kind: 'any', excluded: [QP.APPS] });
    expect(jqlProjectScope(ix, 'project not in (APPS, PAPI)')).toEqual({ kind: 'any', excluded: [QP.APPS, QP.PAPI] });
    expect(jqlProjectScope(ix, 'project in (APPS, ITS) AND project != APPS')).toEqual({ kind: 'set', ids: [QP.ITS] });
  });

  it('rules nothing out where the text can still return the project', () => {
    expect(jqlProjectScope(ix, 'project != APPS OR Severity = "S1 Critical"')).toEqual({ kind: 'any' });
    expect(jqlProjectScope(ix, 'project != APPS OR project = APPS')).toEqual({ kind: 'any' });
    expect(jqlProjectScope(ix, 'NOT (project = APPS AND Severity = "S1 Critical")')).toEqual({ kind: 'any' });
    expect(jqlProjectScope(ix, 'project not in projectsLeadByUser()')).toEqual({ kind: 'any' });
    expect(jqlProjectScope(ix, 'NOT filter = 10052')).toEqual({ kind: 'any' });
    // a value the snapshot cannot resolve rules out nothing, but the ones it resolves stay ruled out
    expect(jqlProjectScope(ix, 'project not in (NOPE, APPS)')).toEqual({ kind: 'any', excluded: [QP.APPS] });
  });

  it('jqlCoverIds leaves the ruled-out project out', () => {
    const severity = ix.fieldsById.get(QF.severity)!;
    expect(jqlCoverIds(ix, 'Severity = "S1 Critical" AND project not in (APPS)', severity)).toEqual([QP.ITS]);
    expect(jqlCoverIds(ix, 'summary ~ x AND project != APPS', severity)).not.toContain(QP.APPS);
  });
});

describe('removeFromFieldScheme 36 (APPS): a filter that rules APPS out', () => {
  const remove: ChangeSpec = { kind: 'removeFromFieldScheme', schemeId: QS.apps };
  for (const jql of ['Severity = "S1 Critical" AND project not in (APPS)', 'Severity = "S1 Critical" AND project != APPS', 'NOT project = APPS AND Severity = "S1 Critical"']) {
    it(`"${jql}" covers only ITS, not APPS, and names ITS only`, () => {
      const row = decoyRow(withDecoy(jql), remove);
      expect(row).toMatchObject({ effect: 'NONE', rule: 'F-29', projectKeys: ['ITS'] });
      expect(row.consequence).toBe('The JQL stays valid and covers only ITS, not APPS, so what it returns does not change');
      expect(row.summary).toBe('Not affected: the JQL covers none of the projects that lose the field');
    });
  }

  it('the control, `project = ITS`, gives the same sentence', () => {
    const row = decoyRow(withDecoy('project = ITS AND Severity = "S1 Critical"'), remove);
    expect(row.consequence).toBe('The JQL stays valid and covers only ITS, not APPS, so what it returns does not change');
    expect(row.projectKeys).toEqual(['ITS']);
  });

  it('when the clause rules out every project left, the sentence says it does not cover APPS', () => {
    const row = decoyRow(withDecoy('Severity = "S1 Critical" AND project not in (APPS, ITS)'), remove);
    expect(row.consequence).toBe('The JQL stays valid and does not cover APPS, so what it returns does not change');
    expect(row.projectKeys).toEqual([]);
    expect(summaryFits(row.summary)).toBe(true);
  });
});

describe('delete and rename: a filter that rules APPS out neither names nor counts APPS', () => {
  const s = withDecoy('Severity = "S1 Critical" AND project not in (APPS)');
  it('delete', () => {
    const row = decoyRow(s, { kind: 'delete' });
    expect(row.projectKeys).toEqual(['ITS']);
  });
  it('rename', () => {
    const row = decoyRow(s, { kind: 'rename', newName: 'Incident severity' });
    expect(row.projectKeys).toEqual(['ITS']);
  });
});

describe('a filter shared with the project its JQL rules out, with a board located there', () => {
  /** Filter 10052 (shared with ITS and APPS; board 42 is located in APPS) rewritten to rule APPS out. */
  function openS1NotApps(): Snapshot {
    const s = fs();
    const jql = 'project != APPS AND Severity = "S1 Critical" AND statusCategory != Done';
    s.filters = s.filters.map((f) => (f.id === QFILTER.openS1 ? { ...f, jql } : f));
    return s;
  }
  const row = (r: ImpactReport, kind: string, id: string): ImpactItem => all(r).find((i) => i.objectKind === kind && i.objectId === id)!;

  it('removeFromFieldScheme 36: the filter and board 42 say they do not cover APPS, and neither names APPS', () => {
    const r = impactOf(openS1NotApps(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    const filter = row(r, 'filter', QFILTER.openS1);
    expect(filter).toMatchObject({ effect: 'NONE', rule: 'F-29', projectKeys: ['ITS'] });
    expect(filter.consequence).toBe('The JQL stays valid and covers only ITS, not APPS, so what it returns does not change');
    const board = row(r, 'board', QBOARD.incident);
    expect(board.projectKeys).toEqual(['ITS']);
  });

  it('delete: the BREAKS rows count ITS only, not APPS', () => {
    const r = impactOf(openS1NotApps(), QF.severity, { kind: 'delete' });
    expect(row(r, 'filter', QFILTER.openS1)).toMatchObject({ effect: 'BREAKS', projectKeys: ['ITS'] });
    expect(row(r, 'board', QBOARD.incident).projectKeys).toEqual(['ITS']);
    expect(row(r, 'board', QBOARD.incident).projectKeys).not.toContain('APPS');
  });
});
