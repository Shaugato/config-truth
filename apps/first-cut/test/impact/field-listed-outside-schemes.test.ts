// A custom field that no field scheme a project uses holds, which the crawl nonetheless found Jira lists as available in
// a company-managed project (Jira makes some product fields, such as JSM's Status pages, available outside field
// schemes: docs/field-schemes.md 2.5), or for which the crawl could not tell. The fieldSchemes stage says so in its
// warnings (src/crawl/field-schemes.ts checkConsistency) without naming the project. Such a field is not idle: JQL may
// know it, its values may show, and users may see it. The reports give it unknown availability in every
// company-managed project its scheme leaves it out of, instead of the idle verdicts (already unknown to JQL, already
// hidden everywhere, never seen).
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { fieldsUnknownToJql } from '../../src/impact/jql-scope';
import { UNPLACED_WHERE } from '../../src/impact/change-delete';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QP, QSCREEN, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const STATUS_PAGES = 'customfield_10043';
const PAGES_FILTER = '10090';

// the crawl's own texts (test/crawl/jsm-managed-field-availability.test.ts asserts them on checkConsistency's output)
const LISTED = 'fieldSchemes: 1 custom field is in no field scheme that a project uses, yet Jira lists it as available in a company-managed project (Jira makes some product fields available outside field schemes): Status pages (customfield_10043)';
const UNSETTLED = 'fieldSchemes: 1 custom field is in no field scheme: Status pages (customfield_10043)';
const NOWHERE = 'fieldSchemes: 1 custom field is in no field scheme and is available in no company-managed project: Status pages (customfield_10043)';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

/** The fixture with Status pages: in no field scheme, on the incident screen, named by a filter on ITS; and one warning. */
function withStatusPages(warning: string): Snapshot {
  const s = fs();
  s.fields.push({
    id: STATUS_PAGES, name: 'Status pages', typeKey: 'com.atlassian.servicedesk:sd-statuspage-component', schemaType: 'array', schemaItems: 'string',
    searcherKey: null, isLocked: true, lastUsedType: 'NO_INFORMATION', lastUsedAt: null, screensCount: 1, contextsCount: 1, description: null,
    clauseNames: ['cf[10043]', 'Status pages'],
  });
  s.screenFieldUses.push({ fieldId: STATUS_PAGES, screenId: QSCREEN.incident });
  s.filters.push({ id: PAGES_FILTER, name: 'Incidents with status pages', jql: 'project = ITS AND "Status pages" is not EMPTY', sharing: 'project', sharedProjectIds: [QP.ITS], favouritedCount: 1, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: PAGES_FILTER, subId: null, fieldId: STATUS_PAGES, form: 'NAME', asWritten: '"Status pages"', place: 'where' });
  s.stages.fieldSchemes.warnings.push(warning);
  return s;
}

describe('a field in no field scheme that Jira lists as available in a company-managed project', () => {
  const s = withStatusPages(LISTED);
  const ix = buildIndex(s);

  it('is not taken as unknown to JQL, and its availability is unknown in every company-managed project', () => {
    expect(fieldsUnknownToJql(ix)?.has(STATUS_PAGES)).toBe(false);
    expect(ix.availabilityUnplaced(STATUS_PAGES)).toBe('listed');
    for (const p of s.projects) expect(ix.availabilityIn(STATUS_PAGES, p.id)).toBe('unknown');
    // which company-managed project has it is not known: none is taken as where it is available, every one as where it
    // may be (only the delete data row names them, and says so)
    expect(ix.fieldProjectIds(STATUS_PAGES)).toEqual([]);
    expect([...ix.fieldMaybeProjectIds(STATUS_PAGES)].sort()).toEqual(s.projects.map((p) => p.id).sort());
    // a field the schemes hold is unchanged
    expect(ix.availabilityUnplaced('customfield_10114')).toBeNull();
  });

  it('delete: the data row says values stop showing and why every company-managed project is named, never that they are already hidden', () => {
    const r = impactOf(s, STATUS_PAGES, { kind: 'delete' });
    const data = all(r).find((i) => i.area === 'data')!;
    expect(data).toMatchObject({ effect: 'BREAKS', rule: 'F-11' });
    expect(data.consequence).toContain(UNPLACED_WHERE('listed'));
    expect(data.consequence).not.toContain('already hidden');
  });

  it('delete: a filter naming it by name BREAKS (validation newly fails), not the idle MAY_CHANGE', () => {
    const r = impactOf(s, STATUS_PAGES, { kind: 'delete' });
    const f = all(r).find((i) => i.objectKind === 'filter' && i.objectId === PAGES_FILTER)!;
    expect(f).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(f.consequence).not.toContain('already does not know it');
  });

  it('rename: the filter row is not the "already unknown to JQL" row', () => {
    const r = impactOf(s, STATUS_PAGES, { kind: 'rename', newName: 'Public status pages' });
    const f = all(r).find((i) => i.objectKind === 'filter' && i.objectId === PAGES_FILTER)!;
    expect(f.effect).toBe('BREAKS');
    expect(f.consequence).not.toContain('Already unknown to JQL');
    expect(f.summary).not.toContain('Already unknown to JQL');
  });

  it('removeFromScreen: ITS and APPS get a hedged row, never "users there never saw it"', () => {
    const r = impactOf(s, STATUS_PAGES, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    const its = all(r).find((i) => i.objectKind === 'project' && i.projectKeys.includes('ITS'))!;
    expect(its.effect).toBe('MAY_CHANGE');
    expect(its.consequence).toContain('no field scheme a project uses holds the field, and the crawl could not tell whether Jira makes it available in ITS anyway');
    expect(all(r).some((i) => i.consequence.includes('never saw it'))).toBe(false);
    for (const i of all(r)) expect(summaryFits(i.summary)).toBe(true);
  });
});

describe('a field in no field scheme whose availability the crawl could not settle', () => {
  it('the incomplete warning (no "available in no company-managed project" claim): availability unknown, values may stop showing', () => {
    const s = withStatusPages(UNSETTLED);
    const ix = buildIndex(s);
    expect(ix.availabilityUnplaced(STATUS_PAGES)).toBe('unsettled');
    expect(fieldsUnknownToJql(ix)?.has(STATUS_PAGES)).toBe(false);
    const data = all(impactOf(s, STATUS_PAGES, { kind: 'delete' })).find((i) => i.area === 'data')!;
    expect(data).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-11' });
    expect(data.consequence.startsWith('Where the field is available, values stop showing and editing at once')).toBe(true);
    expect(data.consequence).toContain(UNPLACED_WHERE('unsettled'));
    expect(data.summary).toBe('Values may stop showing at once, and can be restored from the trash for 60 days');
  });

  it('a list that only counts some fields: a field it does not name may be one of them', () => {
    const s = withStatusPages('fieldSchemes: 4 custom fields are in no field scheme that a project uses, yet Jira lists them as available in a company-managed project (Jira makes some product fields available outside field schemes): Incident manager (customfield_10044), Responders (customfield_10045), Approvers (customfield_10046), and 1 more');
    const ix = buildIndex(s);
    expect(ix.availabilityUnplaced(STATUS_PAGES)).toBe('unsettled');
    expect(ix.availabilityUnplaced('customfield_10044')).toBe('listed');
    // a field a used scheme holds is never taken for one of them
    expect(ix.availabilityUnplaced('customfield_10114')).toBeNull();
  });

  it('the complete warning that says it is available in no company-managed project keeps the idle verdicts', () => {
    const s = withStatusPages(NOWHERE);
    const ix = buildIndex(s);
    expect(ix.availabilityUnplaced(STATUS_PAGES)).toBeNull();
    expect(fieldsUnknownToJql(ix)?.has(STATUS_PAGES)).toBe(true);
    const data = all(impactOf(s, STATUS_PAGES, { kind: 'delete' })).find((i) => i.area === 'data')!;
    expect(data.consequence).toContain('already hidden in every project');
  });
});
