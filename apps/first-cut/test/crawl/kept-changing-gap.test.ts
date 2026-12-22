// An offset listing that keeps changing while it is read: pageOffsetOverlapping reads it again from its start
// MAX_OVERLAP_RESTARTS times, then reads on without the overlap check and warns that an item of it may not have been
// read. The stage still ends done, so that warning is the only mark of the gap: it must be told apart from info lines
// (isKeptChangingWarning) and reach every report's Not covered list as a "partly read" line (src/impact/text.ts
// gapWarnings).
import { describe, expect, it } from 'vitest';
import { MAX_OVERLAP_RESTARTS, isKeptChangingWarning, keptChangingWarning, pageOffsetOverlapping } from '../../src/crawl/shared';
import { collect, type JiraFetch, type JiraResponse } from '../../src/jira/fetch';
import { impactOf } from '../../src/impact/engine';
import { gapWarnings } from '../../src/impact/text';
import { F, quillbrookSnapshot } from '../fixtures/snapshot';
import { fakeCtx } from './fake-ctx';

const answer = (status: number, body: unknown): JiraResponse => ({ status, headers: { get: () => null }, text: async () => JSON.stringify(body) });

/** Every call serves 150 items never served before, so no page ever overlaps the one before. */
function everChanging(): JiraFetch {
  let call = 0;
  return async (path) => {
    const url = new URL(path, 'https://example.com');
    const startAt = Number(url.searchParams.get('startAt') ?? 0);
    const max = Number(url.searchParams.get('maxResults') ?? 50);
    const gen = call++;
    const values = Array.from({ length: 150 }, (_, i) => ({ id: gen * 1000 + i })).slice(startAt, startAt + max);
    return answer(200, { startAt, maxResults: max, total: 150, isLast: startAt + max >= 150, values });
  };
}

async function giveUpWarnings(stage: string, path: string): Promise<string[]> {
  const f = fakeCtx(everChanging());
  await collect(pageOffsetOverlapping<{ id: number }>(f.ctx, stage, path, 50, (r) => String(r.id)));
  return f.warnings;
}

describe('the overlapping pager gives up on a list that keeps changing', () => {
  it('its warning is keptChangingWarning, and isKeptChangingWarning knows it for the stage it names', async () => {
    const warnings = await giveUpWarnings('boards', '/rest/agile/1.0/board?includePrivate=true');
    const expected = `boards: /rest/agile/1.0/board kept changing while it was read (read again from its start ${MAX_OVERLAP_RESTARTS} times), so an item in it may not have been read`;
    expect(warnings).toEqual([expected]);
    expect(keptChangingWarning('boards', '/rest/agile/1.0/board?includePrivate=true', MAX_OVERLAP_RESTARTS)).toBe(expected);
    expect(isKeptChangingWarning('boards', expected)).toBe(true);
    expect(isKeptChangingWarning('screens', expected)).toBe(false);
  });

  it('every stage that pages a list with overlap: the give-up warning is matched for that stage', async () => {
    const lists: [string, string][] = [
      ['projects', '/rest/api/3/project/search?expand=description'],
      ['boards', '/rest/servicedeskapi/servicedesk'],
      ['screens', '/rest/api/3/screenscheme?expand=issueTypeScreenSchemes'],
      ['workflows', '/rest/api/3/workflowscheme'],
      ['fieldConfigs', '/rest/api/3/fieldconfiguration/10000/fields'],
      ['fieldSchemes', '/rest/api/3/config/fieldschemes/35/projects'],
      ['fieldSchemes', '/rest/api/3/config/fieldschemes'],
    ];
    for (const [stage, path] of lists) {
      const [w] = await giveUpWarnings(stage, path);
      expect(w).toBeDefined();
      expect(isKeptChangingWarning(stage, w ?? '')).toBe(true);
    }
  });

  it('is not fooled by other warnings of the stage', () => {
    for (const w of [
      'boards: 404 on /rest/agile/1.0/board/42/configuration; the board was deleted during the crawl',
      'boards: items already listed were removed while the list was read (the page from position 49 held no item already listed); read on from position 0',
      'boards: the list kept changing while it was read (read again from its start 3 times), so an item in it may not have been read',
      'fieldSchemes: 12 custom fields are in no field scheme',
    ]) expect(isKeptChangingWarning(w.slice(0, w.indexOf(':')), w)).toBe(false);
  });

  it('a done stage that gave up on a list gets a "partly read" line under Not covered (the Severity delete report)', async () => {
    const warnings = await giveUpWarnings('boards', '/rest/agile/1.0/board?includePrivate=true');
    const s = quillbrookSnapshot();
    s.stages.boards = { ...s.stages.boards, status: 'done', warnings: [...warnings] };
    expect(gapWarnings(s.stages.boards)).toEqual(warnings);
    const lines = impactOf(s, F.severity, { kind: 'delete' }).notCovered;
    expect(lines.filter((l) => l.startsWith('Boards: partly read: /rest/agile/1.0/board kept changing while it was read'))).toHaveLength(1);
  });
});
