// Restrict to projects with no project kept: Jira applies a context left with no project to every project, so the only
// way to reach "no project has the field" is deleting the field's contexts. The headline and the context rows say so,
// never "narrowing the context to no project" or "available only in no project".
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { F, quillbrookSnapshot } from '../fixtures/snapshot';
import { items } from './helpers';

describe('narrowContext keeping no project', () => {
  for (const [name, fieldId] of [['Customer impact', F.customerImpact], ['Severity', F.severity]] as const) {
    it(`${name}: the headline says it removes the field from every project by deleting its contexts`, () => {
      const r = impactOf(quillbrookSnapshot(), fieldId, { kind: 'narrowContext', keepProjectIds: [] });
      expect(r.headline.startsWith(`Removing "${name}" from every project (deleting its contexts)`)).toBe(true);
      expect(r.headline).not.toContain('to no project');
      const rows = items(r, 'contexts');
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.consequence).toMatch(/^Today the context covers .+; the change deletes it, so after the change the field is available in no project($|; Jira's REST API documents)/);
        expect(row.consequence).not.toContain('only in no project');
        // a global context (Severity's) carries the documented refusal instead (global-context-refusal-documented.test.ts)
        if (!row.consequence.includes('(CHANGE-3019)')) expect(row.summary).toBe('The field is then available in no project');
      }
    });
  }

  it('keeping a project still says "available only in" that project', () => {
    const snap = quillbrookSnapshot();
    const its = snap.projects.find((p) => p.key === 'ITS');
    if (its === undefined) throw new Error('fixture has no ITS');
    const r = impactOf(snap, F.customerImpact, { kind: 'narrowContext', keepProjectIds: [its.id] });
    for (const row of items(r, 'contexts')) expect(row.consequence).toMatch(/; after the change the field is available only in ITS$/);
  });
});
