// The "Not covered" line of a stage that failed leads with the stage's error, not with the warnings it logged before it
// failed: src/crawl/consumer.ts keeps those warnings, sets the error and drops every record the stage stored, so the
// error (a quota stop, a 5xx, a timeout) is why nothing of the stage is in the reports. The warnings are quoted capped,
// as a partly read line quotes them, so hundreds of per-board warnings never make a multi-kilobyte line.
import { describe, expect, it } from 'vitest';
import { notCovered, PARTLY_READ_SHOWN } from '../../src/impact/text';
import { quillbrookSnapshot } from '../fixtures/snapshot';

const boardWarnings = (n: number): string[] =>
  Array.from({ length: n }, (_, i) => `boards: 403 on /rest/agile/1.0/board/${100 + i}/configuration; board ${100 + i} was skipped`);
const RATE_LIMITED = 'Jira answered 429 (rate limited) on /rest/agile/1.0/board?startAt=500 after 4 retries';

describe('notCovered: a stage that warned and then failed', () => {
  it('40 board warnings and a 429: the line names the error, quotes 3 warnings and counts the rest, in a few hundred characters', () => {
    const s = quillbrookSnapshot();
    s.stages.boards = { ...s.stages.boards, status: 'failed', warnings: boardWarnings(40), error: RATE_LIMITED };
    const line = notCovered(s).find((l) => l.startsWith('Boards were not read: '));
    expect(line).toBe(`Boards were not read: ${RATE_LIMITED}; before it failed, the stage warned: `
      + '403 on /rest/agile/1.0/board/100/configuration; board 100 was skipped; '
      + '403 on /rest/agile/1.0/board/101/configuration; board 101 was skipped; '
      + '403 on /rest/agile/1.0/board/102/configuration; board 102 was skipped; '
      + `and ${40 - PARTLY_READ_SHOWN} more (see the crawl status)`);
    expect(line!.length).toBeLessThan(400);
  });

  it('a failed stage with no warnings keeps the plain error line', () => {
    const s = quillbrookSnapshot();
    s.stages.filters = { ...s.stages.filters, status: 'failed', warnings: [], error: 'HTTP 503 from /rest/api/3/filter/search' };
    expect(notCovered(s)).toContain('Filters were not read: HTTP 503 from /rest/api/3/filter/search');
  });

  it('warnings dropped past the cap are counted with the rest', () => {
    const s = quillbrookSnapshot();
    s.stages.filters = { ...s.stages.filters, status: 'failed', warnings: [...boardWarnings(2).map((w) => w.replace('boards:', 'filters:')), '… and 75 more warnings not kept'], error: 'timed out' };
    const line = notCovered(s).find((l) => l.startsWith('Filters were not read: '))!;
    expect(line.startsWith('Filters were not read: timed out; before it failed, the stage warned: ')).toBe(true);
    expect(line.endsWith('; and 75 more (see the crawl status)')).toBe(true);
    expect(line).not.toContain('not kept');
  });

  it('a skipped stage still gives its reason first, capped the same way', () => {
    const s = quillbrookSnapshot();
    s.stages.boards = { ...s.stages.boards, status: 'skipped', warnings: [...boardWarnings(10), 'boards: not read because the filters stage failed'] };
    const line = notCovered(s).find((l) => l.startsWith('Boards were not read: '))!;
    expect(line.startsWith('Boards were not read: boards: not read because the filters stage failed; boards: 403 on')).toBe(true);
    expect(line.endsWith(`; and ${11 - PARTLY_READ_SHOWN} more (see the crawl status)`)).toBe(true);
  });
});
