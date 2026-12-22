// Jira lets a project sit in only one context of a field: a project mapped to a project-specific context takes its
// options and default value from that context, and the global context covers only the projects without one. A context
// row names the projects it really covers, and its sentence says which projects have their own context.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { F, quillbrookSnapshot } from '../fixtures/snapshot';
import { QF, QP, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const contexts = (r: ImpactReport): ImpactItem[] => r.groups.find((g) => g.area === 'contexts')?.items ?? [];

describe('a global context next to a project context (field-schemes site)', () => {
  // as Category on the test site: a global context, and one mapped to PDASH only
  const snapshot = () => {
    const s = fs();
    s.contexts = [
      ...s.contexts,
      { fieldId: QF.severity, id: '20001', name: 'Severity for PDASH', isGlobalContext: false, isAnyIssueType: true, projectIds: [QP.PDASH], issueTypeIds: [] },
    ];
    // Severity available in every project, so the global context's reach is decided by the PDASH context alone
    s.fieldSchemes = s.fieldSchemes.map((x) => ({ ...x, fieldIds: [...new Set([...x.fieldIds, QF.severity])] }));
    return s;
  };

  it('delete: the global row leaves out PDASH and says it has its own context; the PDASH row names PDASH', () => {
    const rows = contexts(impactOf(snapshot(), QF.severity, { kind: 'delete' }));
    const global = rows.find((i) => i.objectId === '10237')!;
    expect(global.projectKeys).toEqual(['APPS', 'ITS', 'PAPI']);
    expect(global.what).toBe('Context "Default field context for Severity" holds the options and default-value setting of "Severity" for every project except PDASH, which has its own context, all issue types (field schemes decide where the field is available)');
    expect(global.what).not.toContain('for every project,');
    const own = rows.find((i) => i.objectId === '20001')!;
    expect(own.projectKeys).toEqual(['PDASH']);
  });

  it('rename gives the same reach', () => {
    const global = contexts(impactOf(snapshot(), QF.severity, { kind: 'rename', newName: 'Impact level' })).find((i) => i.objectId === '10237')!;
    expect(global.projectKeys).toEqual(['APPS', 'ITS', 'PAPI']);
    expect(global.what).toContain('for every project except PDASH, which has its own context');
  });

  it('a project context whose project is gone does not take a live project out of the global row', () => {
    const s = snapshot();
    s.contexts = s.contexts.map((c) => (c.id === '20001' ? { ...c, projectIds: ['99999'] } : c));
    const global = contexts(impactOf(s, QF.severity, { kind: 'delete' })).find((i) => i.objectId === '10237')!;
    expect(global.projectKeys).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    expect(global.what).toContain('for every project, all issue types');
  });
});

describe('a global context next to a project context (field-configuration site)', () => {
  it('delete: the global row covers APPS, PAPI and PDASH, not ITS, which has "Severity for ITS incidents"', () => {
    const rows = contexts(impactOf(quillbrookSnapshot(), F.severity, { kind: 'delete' }));
    expect(rows[0]?.projectKeys).toEqual(['APPS', 'PAPI']);
    expect(rows[0]?.what).toBe('Context "Default Configuration Scheme for Severity" applies "Severity" to every company-managed project except ITS, which has its own context, all issue types');
    expect(rows[1]?.projectKeys).toEqual(['ITS']);
  });

  it('narrowContext: the context sentence says what the global context covers today', () => {
    const rows = contexts(impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: ['10000'] }));
    expect(rows[0]?.consequence).toBe("Today the context covers every company-managed project except ITS, which has its own context; after the change the field is available only in ITS; Jira's REST API documents that from April 2026 it refuses to delete a global context or limit it to projects (CHANGE-3019), and Jira refused this on a field-schemes site; on a field-configuration site it was not tested, so Jira may refuse this change (the other rows say what happens if it is made)");
  });

  it('a global context with no project context beside it still covers every project', () => {
    const rows = contexts(impactOf(quillbrookSnapshot(), F.storyPoints, { kind: 'delete' }));
    expect(rows[0]?.what).toContain('to every company-managed project, all issue types');
    expect(rows[0]?.projectKeys).toEqual(['APPS', 'ITS', 'PAPI']);
  });
});
