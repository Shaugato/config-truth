// hide x a board that estimates or ranks with the field: hiding the field in the configuration of a project the board
// shows issues from takes it off every screen and issue view there, so the board gets a row (MAY_CHANGE F-13: what its
// estimation statistic or ordering does with a hidden field was not tested), as narrowContext and
// removeFromFieldScheme give one.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fieldSummaries, impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { BOARD, CONFIG, F, FILTER, P, quillbrookSnapshot } from '../fixtures/snapshot';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const boardItems = (r: ImpactReport): ImpactItem[] => all(r).filter((i) => i.objectKind === 'board');

describe('hide Story points estimate in "ITS incident fields" (used by ITS)', () => {
  const s = quillbrookSnapshot();
  const board = s.boards.find((b) => b.id === BOARD.incidentTriage)!;

  it('the fixture board is located in ITS, shows ITS and APPS and estimates with the field', () => {
    expect(board).toMatchObject({ projectId: P.ITS, estimationFieldId: F.storyPoints });
    expect(fieldSummaries(s).find((x) => x.field.id === F.storyPoints)!.counts.boards).toBe(1);
  });

  it('gives the board a MAY_CHANGE F-13 row naming ITS only', () => {
    const r = impactOf(s, F.storyPoints, { kind: 'hide', configId: CONFIG.itsIncident });
    const rows = boardItems(r).filter((i) => i.objectId === BOARD.incidentTriage);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row).toMatchObject({ area: 'boards', effect: 'MAY_CHANGE', rule: 'F-13', projectKeys: ['ITS'] });
    expect(row.what).toContain('Board "Incident triage" estimates with "Story points estimate" (shows issues from ITS)');
    expect(row.consequence).toBe("The field is hidden in ITS, so its estimates can no longer be entered or seen on those issues (it leaves every screen and issue view there); what the board's estimation statistic does with a hidden field was not tested");
    expect(row.summary).toBe('Estimates for issues in ITS may stop showing on the board (not tested)');
    expect(summaryFits(row.summary)).toBe(true);
    expect(r.headline).not.toContain('breaks nothing the crawl can see.');
    expect(r.headline).toContain('1 thing may change');
  });

  it('a board that ranks with the field gets the ordering row', () => {
    const t = quillbrookSnapshot();
    t.boards = t.boards.map((b) => (b.id === BOARD.incidentTriage ? { ...b, estimationFieldId: null, rankFieldId: F.storyPoints } : b));
    const row = boardItems(impactOf(t, F.storyPoints, { kind: 'hide', configId: CONFIG.itsIncident })).find((i) => i.objectId === BOARD.incidentTriage)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-13', projectKeys: ['ITS'] });
    expect(row.what).toContain('ranks issues with "Story points estimate"');
    expect(row.summary).toBe('The board may stop ordering issues in ITS (not tested)');
    expect(summaryFits(row.summary)).toBe(true);
  });

  it('no row when the board shows no issue from a project using the configuration', () => {
    const t = quillbrookSnapshot();
    t.filters = t.filters.map((f) => (f.id === FILTER.triageBoard ? { ...f, jql: 'project = APPS ORDER BY Rank ASC' } : f));
    const rows = boardItems(impactOf(t, F.storyPoints, { kind: 'hide', configId: CONFIG.itsIncident })).filter((i) => i.objectId === BOARD.incidentTriage);
    expect(rows).toEqual([]);
  });

  it('README Verdict table has the hide x boards row', () => {
    const readme = readFileSync(new URL('../../README.md', import.meta.url), 'utf8');
    expect(readme).toContain('| hide | boards | board estimating or ranking with the field that shows issues from a project using the configuration');
  });
});
