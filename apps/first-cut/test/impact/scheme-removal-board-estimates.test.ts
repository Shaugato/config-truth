// removeFromFieldScheme x a board that estimates (or ranks) with the field, when every project whose issues it shows
// loses the field or never had it (BREAKS F-13). The row says what happens on the board, from what E2 observed (issue
// reads, edit and create drop the field; the values stay stored and JQL still matches them), and says that what a
// board's estimation statistic does with the hidden values was not tested, as its MAY_CHANGE neighbours do.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import { QBOARD, QF, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const ESTIMATES = '"Story Points" leaves PAPI, so no project whose issues the board shows has the field afterwards: estimates can no longer be entered or seen on its issues (issue views, edit and create drop the field there), and its estimation statistic, sprint commitment and velocity figures are expected to stop; the values stay stored and JQL still matches them, but what a board\'s estimates do with such hidden values was not tested';

describe('removeFromFieldScheme: a board whose only project loses its estimation field', () => {
  it('Story Points out of the Default scheme: board 40 (PAPI only) says what happens and what was not tested', () => {
    const r = impactOf(fs(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.papi)!;
    expect(board).toMatchObject({ effect: 'BREAKS', rule: 'F-13', projectKeys: ['PAPI'] });
    expect(board.consequence).toBe(ESTIMATES);
    expect(board.summary).toBe("Estimates can no longer be entered or seen on the board's issues: PAPI loses the field");
    expect(summaryFits(board.summary)).toBe(true);
    expect(board.summary).not.toContain(';');
    // the old sentence restated the cause, and the old summary stated "estimates stop" as fact
    expect(board.consequence).not.toMatch(/estimates with a field PAPI no longer has/);
    expect(board.summary).not.toMatch(/estimates stop/);
  });

  it('a board that ranks with the field: the ranking sentence says what was not tested', () => {
    const s = fs();
    s.boards = s.boards.map((b) => (b.id === QBOARD.papi ? { ...b, estimationFieldId: null, rankFieldId: QF.storyPoints } : b));
    const r = impactOf(s, QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.papi)!;
    expect(board).toMatchObject({ effect: 'BREAKS', rule: 'F-13' });
    expect(board.consequence).toContain("so the board's ranking is expected to stop");
    expect(board.consequence).toContain("what a board's ranking does with such hidden values was not tested");
    expect(board.summary).toBe("The board's ranking is expected to stop: PAPI loses the field");
  });
});
