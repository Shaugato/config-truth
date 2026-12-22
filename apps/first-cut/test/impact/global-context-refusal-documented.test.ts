// narrowContext on a field-configuration site x a global context. Jira's REST API reference documents that from April
// 2026 it refuses to delete a global context or to add projects to one (CHANGE-3019), with no field-model qualifier;
// both were refused on a field-schemes site (docs/jira-behaviour-evidence.md E6) and neither was tested on a
// field-configuration site. A change that must delete or limit a global context keeps its rows (what happens if it is
// made), and its context row, headline and Not covered say Jira may refuse it. A change that leaves the global context
// alone (it drops only projects that have their own context) says nothing of the kind.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { F, P, quillbrookSnapshot } from '../fixtures/snapshot';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const ctx = (r: ImpactReport, id: string): ImpactItem => all(r).find((i) => i.area === 'contexts' && i.objectId === id)!;
const GLOBAL = '10950';
const ITS_OWN = '10951';

const DELETE_CLAUSE = "Jira's REST API documents that from April 2026 it refuses to delete a global context (CHANGE-3019), and Jira refused this on a field-schemes site; on a field-configuration site it was not tested, so Jira may refuse this change (the other rows say what happens if it is made)";
const LIMIT_CLAUSE = "Jira's REST API documents that from April 2026 it refuses to delete a global context or limit it to projects (CHANGE-3019), and Jira refused this on a field-schemes site; on a field-configuration site it was not tested, so Jira may refuse this change (the other rows say what happens if it is made)";

describe('narrowContext Severity (a global context and an ITS context) on a field-configuration snapshot', () => {
  it('keeping no project: the global context row, the headline and Not covered say Jira documents it refuses to delete it', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [] });
    const global = ctx(r, GLOBAL);
    expect(global.effect).toBe('COSMETIC');
    expect(global.consequence).toBe(`Today the context covers every company-managed project except ITS, which has its own context; the change deletes it, so after the change the field is available in no project; ${DELETE_CLAUSE}`);
    expect(global.summary).toBe('Jira may refuse: it documents that a global context cannot be deleted');
    expect(summaryFits(global.summary)).toBe(true);
    // the ITS context is not global: deleting it is a change Jira allows
    expect(ctx(r, ITS_OWN).consequence).not.toContain('CHANGE-3019');
    expect(ctx(r, ITS_OWN).summary).toBe('The field is then available in no project');
    expect(r.headline.startsWith('Removing "Severity" from every project (deleting its contexts) breaks ')).toBe(true);
    expect(r.headline.endsWith('. Jira documents that it refuses to delete a global context (CHANGE-3019), so it may refuse this change.')).toBe(true);
    expect(r.notCovered).toContain('Whether Jira lets a global context be deleted on a field-configuration site: not tested; its REST API documents that it refuses this from April 2026 (CHANGE-3019)');
    // the rows still say what happens if the change is made
    expect(all(r).some((i) => i.effect === 'BREAKS' && i.rule === 'F-11')).toBe(true);
  });

  it('keeping APPS (the global context covers the dropped PAPI): it must be deleted or limited, which Jira documents it refuses', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.APPS] });
    const global = ctx(r, GLOBAL);
    expect(global.consequence).toBe(`Today the context covers every company-managed project except ITS, which has its own context; after the change the field is available only in APPS; ${LIMIT_CLAUSE}`);
    expect(global.summary).toBe('Jira may refuse: it documents that a global context cannot be deleted or limited');
    expect(summaryFits(global.summary)).toBe(true);
    expect(r.headline.endsWith('. Jira documents that it refuses to delete a global context or limit it to projects (CHANGE-3019), so it may refuse this change.')).toBe(true);
    expect(r.notCovered).toContain('Whether Jira lets a global context be deleted or limited to projects on a field-configuration site: not tested; its REST API documents that it refuses this from April 2026 (CHANGE-3019)');
  });

  it('keeping APPS, PAPI, PDASH (only ITS, with its own context, is dropped): the global context is left alone, so nothing is said', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.APPS, P.PAPI, P.PDASH] });
    expect(all(r).some((i) => i.consequence.includes('CHANGE-3019'))).toBe(false);
    expect(r.headline).not.toContain('CHANGE-3019');
    expect(r.notCovered.some((l) => l.includes('CHANGE-3019'))).toBe(false);
  });
});

describe('narrowContext Customer impact (one project context, no global context)', () => {
  it('keeping no project: deleting a project context is not refused, so nothing is said', () => {
    const r = impactOf(quillbrookSnapshot(), F.customerImpact, { kind: 'narrowContext', keepProjectIds: [] });
    expect(all(r).some((i) => i.consequence.includes('CHANGE-3019'))).toBe(false);
    expect(r.headline).not.toContain('CHANGE-3019');
    expect(r.notCovered.some((l) => l.includes('CHANGE-3019'))).toBe(false);
  });
});

describe('narrowContext Story points estimate (only a global context)', () => {
  it('keeping APPS: the refusal is said once in the headline and once in Not covered', () => {
    const r = impactOf(quillbrookSnapshot(), F.storyPoints, { kind: 'narrowContext', keepProjectIds: [P.APPS] });
    expect(r.headline.split('CHANGE-3019').length - 1).toBe(1);
    expect(r.notCovered.filter((l) => l.includes('CHANGE-3019'))).toHaveLength(1);
  });
});
