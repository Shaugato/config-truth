// The fieldSchemes stage's warning for a live project the app cannot see is quoted under Not covered. Rows of the same
// report name that project where a filter, board, automation rule or workflow lists it, so the warning must not say
// the project is in no report; it says what the app does not read there.
import { describe, expect, it } from 'vitest';
import { unseenProjectSchemeIds, unseenProjectWarning } from '../../src/crawl/field-schemes';
import { gapWarnings } from '../../src/impact/text';
import type { StageMeta } from '../../src/model/types';

describe('the unseen-project warning', () => {
  const w = unseenProjectWarning({ id: '36', name: 'Quillbrook Apps field scheme' }, '10099', 'HIDDEN');

  it('says what the app does not read and where reports still name the project, not that it is in no report', () => {
    expect(w).toBe(
      "fieldSchemes: no project HIDDEN (10099) is visible to the app, but it uses field scheme 36 (Quillbrook Apps field scheme), so the app does not read that project's screen scheme, workflow scheme or issues, and a report names it only where a filter, board, automation rule or workflow lists it (the app may lack Browse permission there, or the project is archived or was created during the crawl)",
    );
    expect(w).not.toContain('in no report');
    expect(w).not.toContain(';');
  });

  it('is still a gap under Not covered and still read back by scheme id', () => {
    const meta: StageMeta = { stage: 'fieldSchemes', status: 'done', startedAt: null, finishedAt: null, count: 1, calls: 0, warnings: [w], error: null };
    expect(gapWarnings(meta)).toEqual([w]);
    expect(unseenProjectSchemeIds([w])).toEqual({ schemeIds: new Set(['36']), maybeMore: false });
    expect(unseenProjectSchemeIds([unseenProjectWarning({ id: '1', name: 'Default Field Scheme' }, '10500', null)]).schemeIds).toEqual(new Set(['1']));
  });
});
