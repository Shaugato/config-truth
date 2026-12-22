// Field-configuration sites: Jira puts a project in one context of a field, so a project that a project-specific
// context lists takes that context only, and the global context covers the other projects. Field availability
// (availabilityIn) and the context rows (contextReach) read it the same way: a project whose own context is limited to
// some issue types has the field on those issue types only.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { F, P, SCREEN, quillbrookSnapshot } from '../fixtures/snapshot';

describe('a project with its own context of the field', () => {
  // Severity: global context 10950 (any issue type) and context 10951 for ITS, limited to issue type 10010
  const ix = buildIndex(quillbrookSnapshot());

  it('takes only its own context: ITS has Severity on issue type 10010 only', () => {
    expect(ix.fieldWorkTypesIn(F.severity, P.ITS)).toEqual(['10010']);
    expect(ix.availabilityIn(F.severity, P.ITS)).toEqual(['10010']);
  });

  it('a project no project-specific context lists takes the global context', () => {
    expect(ix.fieldWorkTypesIn(F.severity, P.APPS)).toBe('all');
  });

  it('the context row and the availability agree in one report', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'removeFromScreen', screenId: SCREEN.itsCreate });
    const create = r.groups.flatMap((g) => g.items).find((i) => i.rule === 'F-26')!;
    // the issue type's name was not recorded: the sentence says its id, never quotes it as a name, and the summary keeps
    // the work-type limit
    expect(create.consequence).toContain('Jira refuses to create issues of issue type 10010 in ITS');
    expect(create.summary).toBe('Creates of some work types in ITS are refused without Severity, now off the create screen');
    const narrow = impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.ITS] });
    const global = narrow.groups.flatMap((g) => g.items).find((i) => i.area === 'contexts' && i.objectId === '10950')!;
    expect(global.consequence).toContain('every company-managed project except ITS, which has its own context');
  });
});
