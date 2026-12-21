// Integration: the crawl's two new kinds of gap warning reach every report's "Not covered" list.
// (1) boards.ts: a board whose filter is not among the filters read, with no status code in the warning (the filter read
//     by id worked, or gave no filter): its fields are not in the reports, so the boards read is partial.
// (2) shared.ts addWarning: past the 50-warning cap, one line lists every further field whose contexts were not read;
//     the "partly read" line counts each field it lists, and quotes it without the field ids.
import { describe, expect, it } from 'vitest';
import { MAX_WARNINGS, addWarning } from '../../src/crawl/shared';
import { impactOf } from '../../src/impact/engine';
import { gapWarnings } from '../../src/impact/text';
import { QF, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const BOARD_READ = "boards: the filter 10099 (Late incidents) of board 42 (Board 42) is not among the filters read: its JQL was read for the board's projects only, so the fields it names are not in the reports";
const BOARD_EMPTY = 'boards: the filter 10099 of board 42 (Board 42) is not among the filters read and its read gave no filter: the fields its JQL names are not known';
const unread = (n: number) => `contexts: 404 on the context list of customfield_2${String(n).padStart(4, '0')}; its contexts could not be read`;

describe('new crawl gap warnings in "Not covered"', () => {
  it('a board whose filter is not among the filters read is a gap in the boards read, with or without a status code', () => {
    const s = fs();
    s.stages.boards.warnings.push(BOARD_READ, BOARD_EMPTY, 'boards: 1 board has no quick filters');
    expect(gapWarnings(s.stages.boards)).toEqual([BOARD_READ, BOARD_EMPTY]);
    const line = impactOf(s, QF.severity, { kind: 'delete' }).notCovered.find((l) => l.startsWith('Boards: partly read: '));
    expect(line).toBe(`Boards: partly read: ${BOARD_READ.slice('boards: '.length)}; ${BOARD_EMPTY.slice('boards: '.length)}`);
  });

  it('past the cap, the folded contexts line counts each field it lists in "and N more"', () => {
    const s = fs();
    const w = s.stages.contexts.warnings;
    for (let i = 0; i < MAX_WARNINGS + 20; i++) addWarning(w, unread(i));
    // 50 kept, then one line listing the 20 more fields
    expect(w).toHaveLength(MAX_WARNINGS + 1);
    expect(gapWarnings(s.stages.contexts)).toHaveLength(MAX_WARNINGS + 1);
    const line = impactOf(s, QF.severity, { kind: 'delete' }).notCovered.find((l) => l.startsWith('Field contexts: partly read: '));
    // 3 quoted, 47 more kept plus 20 folded
    expect(line).toMatch(/; and 67 more \(see the crawl status\)$/);
  });

  it('a folded line that is quoted says how many fields, without listing their ids', () => {
    const s = fs();
    const w = s.stages.contexts.warnings;
    for (let i = 0; i < MAX_WARNINGS; i++) addWarning(w, `contexts: note ${i}`); // info lines, not gaps
    addWarning(w, unread(1));
    addWarning(w, unread(2));
    const line = impactOf(s, QF.severity, { kind: 'delete' }).notCovered.find((l) => l.startsWith('Field contexts: partly read: '));
    expect(line).toBe('Field contexts: partly read: the contexts of 2 more fields could not be read (404)');
  });
});
