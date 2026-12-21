// Product fields Jira lists as available in a project whose field scheme does not hold them: the engine reads the
// fieldSchemes stage's warning back (src/impact/outside-schemes.ts), so the Fields page reach, the delete data row and
// its JQL include that project. The test site's answers, from a read-only probe on 22 Dec 2026: the service project's
// field scheme holds neither Status pages (customfield_10043) nor Incident manager (customfield_10044), the software
// projects' schemes hold both as fields they will not remove, and field/search lists both for the service project.
import { describe, expect, it } from 'vitest';
import { fieldSummaries, impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { outsideAvailability } from '../../src/impact/outside-schemes';
import { fieldsUnknownToJql } from '../../src/impact/jql-scope';
import { outsideSchemeWarnings } from '../../src/crawl/field-schemes';
import type { FieldRec, Snapshot } from '../../src/model/types';
import { QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const STATUS_PAGES = 'customfield_10043';
const INCIDENT_MANAGER = 'customfield_10044';

function field(id: string, name: string): FieldRec {
  return {
    id, name, typeKey: 'com.atlassian.servicedesk:sd-status-pages', schemaType: 'array', schemaItems: null, searcherKey: null,
    isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: 1, description: null, clauseNames: [`cf[${id.slice(12)}]`, name],
  };
}

/** The fixture with the two JSM fields held (ADD only) by schemes 1 and 36, not by ITS's 35, and the crawl's warning. */
function withProductFields(found: Map<string, string[]> = new Map([[STATUS_PAGES, ['ITS']], [INCIDENT_MANAGER, ['ITS']]]), names = ['Status pages', 'Incident manager']): Snapshot {
  const s = fs();
  const fields = [field(STATUS_PAGES, names[0]!), field(INCIDENT_MANAGER, names[1]!)];
  s.fields.push(...fields);
  for (const sc of s.fieldSchemes) {
    if (sc.id !== QS.defaultScheme && sc.id !== QS.apps) continue;
    sc.fieldIds.push(STATUS_PAGES, INCIDENT_MANAGER);
    for (const id of [STATUS_PAGES, INCIDENT_MANAGER]) {
      s.fieldSchemeItems.push({ schemeId: sc.id, fieldId: id, isRequired: null, workTypeIds: [], workTypeRequired: [], canRemove: false, canChangeRequired: true });
    }
  }
  s.stages.fieldSchemes.warnings.push(...outsideSchemeWarnings(found, [], s.fields));
  return s;
}

describe('product fields Jira lists outside the project\'s field scheme', () => {
  it('reads the crawl\'s own warning: field -> project ids, complete when nothing is only counted', () => {
    const got = outsideAvailability(withProductFields());
    expect(got.found).toBe(true);
    expect(got.complete).toBe(true);
    expect([...got.byField.entries()].map(([f, ids]) => [f, [...ids]])).toEqual([[STATUS_PAGES, [QP.ITS]], [INCIDENT_MANAGER, [QP.ITS]]]);
  });

  it('the Fields page reach counts the service project: every project, not 3', () => {
    const reach = Object.fromEntries(fieldSummaries(withProductFields()).map((x) => [x.field.id, x.projectReach]));
    expect(reach[STATUS_PAGES]).toBe(-1);
    expect(reach[INCIDENT_MANAGER]).toBe(-1);
    // without the warning, the schemes alone give 3 (APPS, PAPI, PDASH)
    const s = withProductFields();
    s.stages.fieldSchemes.warnings = [];
    expect(Object.fromEntries(fieldSummaries(s).map((x) => [x.field.id, x.projectReach]))[STATUS_PAGES]).toBe(3);
  });

  it('availability in the service project is every work type; elsewhere it follows the schemes as before', () => {
    const ix = buildIndex(withProductFields());
    expect(ix.availabilityIn(INCIDENT_MANAGER, QP.ITS)).toBe('all');
    expect(ix.availabilityIn(INCIDENT_MANAGER, QP.APPS)).toBe('all');
    expect(ix.availabilityIn('customfield_10114', QP.PAPI)).toEqual([]);
    expect(ix.requirementIn(INCIDENT_MANAGER, QP.ITS)).toBeNull();
    expect(fieldsUnknownToJql(ix)?.has(INCIDENT_MANAGER)).toBe(false);
  });

  it('delete: the stored-values row names ITS, and its search covers ITS', () => {
    const r = impactOf(withProductFields(), INCIDENT_MANAGER, { kind: 'delete' });
    const data = items(r, 'data')[0]!;
    expect(data.projectKeys).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    expect(data.consequence).not.toContain('a project whose field scheme no longer holds it may still store values');
  });

  it('a name with brackets and a semicolon is still placed by its id', () => {
    const got = outsideAvailability(withProductFields(undefined, ['Status pages (beta; JSM)', 'Incident manager']));
    expect(got.complete).toBe(true);
    expect([...(got.byField.get(STATUS_PAGES) ?? [])]).toEqual([QP.ITS]);
  });

  it('projects only counted (", and N more") are left out and the answer says it is not complete', () => {
    const s = withProductFields(new Map([[INCIDENT_MANAGER, ['ITS', 'OPS1', 'OPS2', 'OPS3', 'OPS4', 'OPS5', 'OPS6']]]));
    const got = outsideAvailability(s);
    expect(got.complete).toBe(false);
    expect([...(got.byField.get(INCIDENT_MANAGER) ?? [])]).toEqual([QP.ITS]);
  });

  it('a field-configuration snapshot is not touched', () => {
    const s = withProductFields();
    s.stages.fieldSchemes.status = 'failed';
    expect(outsideAvailability(s).found).toBe(false);
  });
});
