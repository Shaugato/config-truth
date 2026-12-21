// A custom field that no field scheme a project uses holds, which Jira may make available in a company-managed project
// anyway (SnapshotIndex.availabilityUnplaced: the crawl found Jira lists it somewhere, or could not tell). Which project
// has it is not known, so no list reads it as available in every company-managed project: the Fields page and the
// field's options name no project for it, JQL rows do not narrow on those projects, context rows name none, and only
// the delete data row names every company-managed project, saying why (UNPLACED_WHERE). A team-managed project's own
// field, recorded from GET /field's list alone, is never taken for one: field/search, the read the crawl's check makes,
// never lists it, so the reports keep saying it may be a team-managed project's own field.
import { describe, expect, it } from 'vitest';
import { NO_PROJECT_NAMED, UNPLACED_WHERE } from '../../src/impact/change-delete';
import { fieldOptions, fieldSummaries, impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { jqlCoverIds } from '../../src/impact/jql-scope';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { FieldRec, Snapshot } from '../../src/model/types';
import { quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const ORPHAN = 'customfield_10300';
const GOAL = 'customfield_10200';
const MOBL = '10045';

// the crawl's checkConsistency when its availability reads hit their cap: no claim, three fields named, the rest counted
const CAPPED = 'fieldSchemes: 4 custom fields are in no field scheme: Old team (customfield_10301), Old squad (customfield_10302), Old tier (customfield_10303), and 1 more';
const CAPPED_NAMED = 'fieldSchemes: 1 custom field is in no field scheme: Legacy region (customfield_10300)';
const LISTED = 'fieldSchemes: 1 custom field is in no field scheme that a project uses, yet Jira lists it as available in a company-managed project (Jira makes some product fields available outside field schemes): Legacy region (customfield_10300)';

/** An orphan select field, as on any site being cleaned up, named by an unscoped filter, and one fieldSchemes warning. */
function withOrphan(warning: string): Snapshot {
  const s = fs();
  s.fields.push({
    id: ORPHAN, name: 'Legacy region', typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:select', schemaType: 'option', schemaItems: null,
    searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:multiselectsearcher', isLocked: false, lastUsedType: 'NO_INFORMATION', lastUsedAt: null,
    screensCount: 0, contextsCount: 1, description: null, clauseNames: ['cf[10300]', 'Legacy region'],
  });
  s.contexts.push({ fieldId: ORPHAN, id: '10400', name: 'Default context', isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] });
  s.filters.push({ id: '10097', name: 'EMEA work', jql: '"Legacy region" = EMEA', sharing: 'private', sharedProjectIds: [], favouritedCount: 1, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10097', subId: null, fieldId: ORPHAN, form: 'NAME', asWritten: '"Legacy region"', place: 'where' });
  s.stages.fieldSchemes.warnings.push(warning);
  return s;
}

/** A team-managed project MOBL and its own field, recorded from GET /field's list alone, named by an unscoped filter. */
function withTeamField(warning: string): Snapshot {
  const s = fs();
  s.projects.push({ id: MOBL, key: 'MOBL', name: 'Mobile squad', typeKey: 'software', simplified: true });
  const goal = {
    id: GOAL, name: 'Sprint goal', typeKey: null, schemaType: null, schemaItems: null, searcherKey: null, isLocked: null, lastUsedType: null,
    lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: ['cf[10200]', 'Sprint goal'],
  } as unknown as FieldRec;
  s.fields.push(goal);
  s.filters.push({ id: '10095', name: 'Mobile goals', jql: '"Sprint goal" is not EMPTY ORDER BY created DESC', sharing: 'private', sharedProjectIds: [], favouritedCount: 1, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10095', subId: null, fieldId: GOAL, form: 'NAME', asWritten: '"Sprint goal"', place: 'where' });
  s.stages.fieldSchemes.warnings.push(warning);
  return s;
}

describe('an orphan field the capped availability check could not settle', () => {
  for (const [label, warning] of [['counted, not named', CAPPED], ['named', CAPPED_NAMED], ['listed', LISTED]] as const) {
    it(`${label}: no project is taken as where it is available; every company-managed project as where it may be`, () => {
      const s = withOrphan(warning);
      const ix = buildIndex(s);
      expect(ix.availabilityUnplaced(ORPHAN)).toBe(label === 'listed' ? 'listed' : 'unsettled');
      expect(ix.fieldProjectIds(ORPHAN)).toEqual([]);
      expect(ix.projectKeys(ix.fieldMaybeProjectIds(ORPHAN))).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    });

    it(`${label}: the Fields page gives it no reach (never "All projects") and the field's options name no project`, () => {
      const s = withOrphan(warning);
      expect(fieldSummaries(s).find((x) => x.field.id === ORPHAN)!.projectReach).toBe(0);
      expect(fieldOptions(s, ORPHAN).projects).toEqual([]);
    });

    it(`${label}: the filter row does not say the field is available in every project, and the context row names none`, () => {
      const s = withOrphan(warning);
      const ix = buildIndex(s);
      // the filter can match only issues with a value in the field, but where it is available is not known: no narrowing
      expect(ix.projectKeys(jqlCoverIds(ix, '"Legacy region" = EMEA', ix.fieldsById.get(ORPHAN)!) ?? [])).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
      const r = impactOf(s, ORPHAN, { kind: 'delete' });
      const f = all(r).find((i) => i.objectKind === 'filter' && i.objectId === '10097')!;
      expect(f.what).toContain('its JQL does not limit the projects, so it can return issues from every project');
      expect(f.what).not.toContain('where the field is available');
      expect(all(r).find((i) => i.objectKind === 'context')!.projectKeys).toEqual([]);
    });

    it(`${label}: the delete data row still names every company-managed project and says why`, () => {
      const r = impactOf(withOrphan(warning), ORPHAN, { kind: 'delete' });
      const data = all(r).find((i) => i.area === 'data')!;
      expect(data.projectKeys).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
      expect(data.consequence).toContain(UNPLACED_WHERE(label === 'listed' ? 'listed' : 'unsettled'));
      // the headline names no projects the evidence does not place it in
      if (label !== 'listed') expect(r.headline).not.toContain('across 4 projects');
    });
  }
});

describe("a team-managed project's own field, which the capped check also leaves unsettled", () => {
  const s = withTeamField('fieldSchemes: 1 custom field is in no field scheme: Sprint goal (customfield_10200)');

  it('is not taken for a field Jira may make available outside the field schemes', () => {
    const ix = buildIndex(s);
    expect(ix.availabilityUnplaced(GOAL)).toBeNull();
    expect(ix.fieldMaybeProjectIds(GOAL)).toEqual([]);
  });

  it('delete: the data row BREAKS and says it may be a team-managed project\'s own field; the filter keeps MOBL', () => {
    const r = impactOf(s, GOAL, { kind: 'delete' });
    const data = all(r).find((i) => i.area === 'data')!;
    expect(data.effect).toBe('BREAKS');
    expect(data.consequence).toContain(NO_PROJECT_NAMED(true));
    expect(data.projectKeys).toEqual([]);
    const f = all(r).find((i) => i.objectKind === 'filter' && i.objectId === '10095')!;
    expect(f.effect).toBe('BREAKS');
    expect(f.projectKeys).toContain('MOBL');
    expect(r.headline).toContain('across 5 projects');
  });
});
