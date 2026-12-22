// The narrowContext headline names at most HEADLINE_KEY_MAX kept project keys, then "and N more projects", the same
// shortening the Field page applies to its "Keeping" and "Evaluating" lines, so a site with many projects never gets a
// headline that is a wall of keys.
import { describe, expect, it } from 'vitest';
import { HEADLINE_KEY_MAX, changePhrase } from '../../src/impact/text';
import { P, quillbrookSnapshot } from '../fixtures/snapshot';
import type { Snapshot } from '../../src/model/types';

function withProjects(n: number): Snapshot {
  const snap = quillbrookSnapshot();
  const base = snap.projects[0];
  if (base === undefined) throw new Error('fixture has no project');
  const extra = Array.from({ length: n }, (_, i) => ({ ...base, id: String(90000 + i), key: `PRJ${i + 1}`, name: `Project ${i + 1}` }));
  return { ...snap, projects: [...snap.projects, ...extra] };
}

describe('changePhrase: narrowContext', () => {
  it('names every kept key when there are at most HEADLINE_KEY_MAX', () => {
    const snap = withProjects(HEADLINE_KEY_MAX);
    const ids = snap.projects.filter((p) => p.key.startsWith('PRJ')).map((p) => p.id);
    expect(ids).toHaveLength(HEADLINE_KEY_MAX);
    expect(changePhrase({ kind: 'narrowContext', keepProjectIds: ids }, 'Severity', snap))
      .toBe('Narrowing the context of "Severity" to PRJ1, PRJ2, PRJ3, PRJ4, PRJ5, PRJ6, PRJ7, PRJ8');
  });

  it('keeping 55 projects: the first 8 keys, then "and 47 more projects"', () => {
    const snap = withProjects(55);
    const ids = snap.projects.filter((p) => p.key.startsWith('PRJ')).map((p) => p.id);
    expect(changePhrase({ kind: 'narrowContext', keepProjectIds: ids }, 'Severity', snap))
      .toBe('Narrowing the context of "Severity" to PRJ1, PRJ2, PRJ3, PRJ4, PRJ5, PRJ6, PRJ7, PRJ8 and 47 more projects');
  });

  it('one more than the limit says "and 1 more project"', () => {
    const snap = withProjects(HEADLINE_KEY_MAX + 1);
    const ids = snap.projects.filter((p) => p.key.startsWith('PRJ')).map((p) => p.id);
    expect(changePhrase({ kind: 'narrowContext', keepProjectIds: ids }, 'Severity', snap)).toMatch(/PRJ8 and 1 more project$/);
  });

  it('no kept project is said as deleting the contexts (Jira applies a context with no project to every project); one kept project reads as before', () => {
    const snap = quillbrookSnapshot();
    expect(changePhrase({ kind: 'narrowContext', keepProjectIds: [] }, 'Severity', snap)).toBe('Removing "Severity" from every project (deleting its contexts)');
    expect(changePhrase({ kind: 'narrowContext', keepProjectIds: [P.ITS] }, 'Severity', snap)).toBe('Narrowing the context of "Severity" to ITS');
  });
});
