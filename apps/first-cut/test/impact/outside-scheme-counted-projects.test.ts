// Product fields Jira lists as available in a project whose field scheme does not hold them, when the crawl's warning
// names only some of the projects (", and N more": it names at most 5 per field) or only some of the fields ("; and N
// more": at most 3). Jira may list such a field in any company-managed project whose field scheme leaves it out and that
// the warning does not name, so the reports take its availability there as not known: a removal from a screen there
// says whether users see it is unknown (never "users there never saw it"), JQL and data rows name those projects and
// say why, and Not covered says what the reports do. Built on the crawl's own warning (outsideSchemeWarnings).
import { describe, expect, it } from 'vitest';
import { OUTSIDE_SCHEME_PROJECTS_NAMED, outsideSchemeWarnings } from '../../src/crawl/field-schemes';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { outsideAvailability } from '../../src/impact/outside-schemes';
import { outsideSchemeLine } from '../../src/impact/text';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { FieldRec, Snapshot } from '../../src/model/types';
import { QF, QP, QS, QSCREEN, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const STATUS_PAGES = 'customfield_10043';
const INCIDENT_MANAGER = 'customfield_10044';
const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
/** Four more service projects on ITS's field scheme: the warning then names five projects and counts the sixth. */
const DESKS = [
  { id: '10101', key: 'HELP' }, { id: '10102', key: 'HR' }, { id: '10103', key: 'FAC' }, { id: '10104', key: 'LEGAL' }, { id: '10105', key: 'SEC' },
];

function field(id: string, name: string): FieldRec {
  return {
    id, name, typeKey: 'com.atlassian.servicedesk:sd-status-pages', schemaType: 'array', schemaItems: null, searcherKey: null,
    isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: 1, description: null, clauseNames: [`cf[${id.slice(12)}]`, name],
  };
}

function withDesks(): Snapshot {
  const s = fs();
  for (const d of DESKS) s.projects.push({ id: d.id, key: d.key, name: `${d.key} desk`, typeKey: 'service_desk', simplified: false });
  s.fieldSchemes.find((sc) => sc.id === QS.its)!.projectIds.push(...DESKS.slice(0, 4).map((d) => d.id));
  // SEC on the default scheme (with PAPI and PDASH)
  s.fieldSchemes.find((sc) => sc.id === QS.defaultScheme)!.projectIds.push(DESKS[4]!.id);
  return s;
}

/** Status pages in no field scheme; Jira lists it in ITS, HELP, HR, FAC, LEGAL and PDASH: the warning counts PDASH. */
function statusPagesCounted(): Snapshot {
  const s = withDesks();
  s.fields.push(field(STATUS_PAGES, 'Status pages'));
  s.screenFieldUses.push({ fieldId: STATUS_PAGES, screenId: QSCREEN.pdashDefault });
  s.filters.push({ id: '10098', name: 'Public status pages', jql: '"Status pages" is not EMPTY', sharing: 'private', sharedProjectIds: [], favouritedCount: 1, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10098', subId: null, fieldId: STATUS_PAGES, form: 'NAME', asWritten: '"Status pages"', place: 'where' });
  s.stages.fieldSchemes.warnings.push(
    ...outsideSchemeWarnings(new Map([[STATUS_PAGES, ['ITS', 'HELP', 'HR', 'FAC', 'LEGAL', 'PDASH']]]), [], s.fields),
    'fieldSchemes: 1 custom field is in no field scheme that a project uses, yet Jira lists it as available in a company-managed project (Jira makes some product fields available outside field schemes): Status pages (customfield_10043)',
  );
  return s;
}

/** Incident manager held (ADD only) by the default and Apps schemes, not ITS's: Jira lists it in ITS's five desks and SEC... */
function incidentManagerCounted(found: string[] = ['ITS', 'HELP', 'HR', 'FAC', 'LEGAL', 'SEC']): Snapshot {
  const s = withDesks();
  s.fields.push(field(INCIDENT_MANAGER, 'Incident manager'));
  // ...where SEC moved to a scheme of its own that leaves the field out
  s.fieldSchemes.find((sc) => sc.id === QS.defaultScheme)!.projectIds = s.fieldSchemes.find((sc) => sc.id === QS.defaultScheme)!.projectIds.filter((p) => p !== DESKS[4]!.id);
  s.fieldSchemes.push({ id: '40', name: 'Security desk field scheme', description: null, isDefault: false, projectIds: [DESKS[4]!.id], fieldIds: [], reportedFieldsCount: null });
  for (const sc of s.fieldSchemes) {
    if (sc.id !== QS.defaultScheme && sc.id !== QS.apps) continue;
    sc.fieldIds.push(INCIDENT_MANAGER);
    s.fieldSchemeItems.push({ schemeId: sc.id, fieldId: INCIDENT_MANAGER, isRequired: null, workTypeIds: [], workTypeRequired: [], canRemove: false, canChangeRequired: true });
  }
  s.stages.fieldSchemes.warnings.push(...outsideSchemeWarnings(new Map([[INCIDENT_MANAGER, found]]), [], s.fields));
  return s;
}

describe('the warning names five projects of a field and counts the rest', () => {
  it('outsideAvailability records the cut entry', () => {
    const s = statusPagesCounted();
    expect(OUTSIDE_SCHEME_PROJECTS_NAMED).toBe(5);
    expect(s.stages.fieldSchemes.warnings.some((w) => w.endsWith('Status pages (customfield_10043) in ITS, HELP, HR, FAC, LEGAL, and 1 more'))).toBe(true);
    const got = outsideAvailability(s);
    expect(got.complete).toBe(false);
    expect([...got.cut]).toEqual([STATUS_PAGES]);
    expect(got.fieldsCut).toBe(false);
  });

  it('a field in no field scheme: the counted project PDASH is unknown, not "never saw it", and the listed line still counts', () => {
    const s = statusPagesCounted();
    const ix = buildIndex(s);
    expect(ix.outsideUncounted(STATUS_PAGES)).toBe(true);
    expect(ix.availabilityUnplaced(STATUS_PAGES)).toBe('listed');
    expect(ix.availabilityIn(STATUS_PAGES, QP.PDASH)).toBe('unknown');
    expect(ix.availabilityIn(STATUS_PAGES, QP.ITS)).toBe('all');
    const r = impactOf(s, STATUS_PAGES, { kind: 'removeFromScreen', screenId: QSCREEN.pdashDefault });
    const pdash = all(r).find((i) => i.objectId === QP.PDASH)!;
    expect(pdash.effect).toBe('MAY_CHANGE');
    expect(pdash.consequence).not.toContain('never saw it');
    expect(pdash.consequence).toContain('Whether users in PDASH see the field is unknown');
  });

  it('a field in no field scheme: the delete JQL row reaches PDASH as well as the named projects', () => {
    const r = impactOf(statusPagesCounted(), STATUS_PAGES, { kind: 'delete' });
    const filter = all(r).find((i) => i.objectKind === 'filter' && i.objectId === '10098')!;
    expect(filter.projectKeys).toContain('PDASH');
    expect(filter.projectKeys).toContain('ITS');
  });

  it('a field some field scheme holds: the counted project (SEC) is unknown, and the rows say why', () => {
    const s = incidentManagerCounted();
    const ix = buildIndex(s);
    expect(ix.availabilityUnplaced(INCIDENT_MANAGER)).toBeNull();
    expect(ix.outsideUncounted(INCIDENT_MANAGER)).toBe(true);
    expect(ix.availabilityIn(INCIDENT_MANAGER, DESKS[4]!.id)).toBe('unknown');
    expect(ix.availabilityIn(INCIDENT_MANAGER, DESKS[0]!.id)).toBe('all');
    expect(ix.availabilityIn(INCIDENT_MANAGER, QP.APPS)).toBe('all');
    expect(ix.fieldMaybeProjectIds(INCIDENT_MANAGER)).toEqual([DESKS[4]!.id]);
    const data = all(impactOf(s, INCIDENT_MANAGER, { kind: 'delete' })).find((i) => i.area === 'data')!;
    expect(data.projectKeys).toContain('SEC');
    expect(data.consequence).toContain('Jira lists the field as available outside field schemes in more projects than the crawl named (see the crawl status), so the projects named include SEC, where it may be available; which of them have it is not known');
  });

  it('nothing changes when the warning names every project it found', () => {
    const s = incidentManagerCounted(['ITS', 'HELP']);
    const ix = buildIndex(s);
    expect(ix.outsideUncounted(INCIDENT_MANAGER)).toBe(false);
    expect(ix.availabilityIn(INCIDENT_MANAGER, DESKS[4]!.id)).toEqual([]);
    expect(ix.fieldMaybeProjectIds(INCIDENT_MANAGER)).toEqual([]);
    expect(outsideSchemeLine(s)).toBeNull();
  });

  it('Not covered says the reports take availability there as not known, not that they leave the projects out', () => {
    const line = outsideSchemeLine(statusPagesCounted())!;
    expect(line).toContain('take their availability as not known in each company-managed project whose field scheme leaves them out and that the crawl did not name');
    expect(line).not.toContain('leave out');
  });
});

describe('the warning names three fields and counts the rest', () => {
  /** Four product fields that the default and Apps schemes hold as ones they will not remove; Jira lists all four in ITS. */
  function fourFound(): Snapshot {
    const s = fs();
    const ids = ['customfield_20000', 'customfield_20001', 'customfield_20002', 'customfield_20003'];
    s.fields.push(...ids.map((id, k) => field(id, `Product field ${k}`)));
    for (const sc of s.fieldSchemes) {
      if (sc.id !== QS.defaultScheme && sc.id !== QS.apps) continue;
      for (const id of ids) {
        sc.fieldIds.push(id);
        s.fieldSchemeItems.push({ schemeId: sc.id, fieldId: id, isRequired: null, workTypeIds: [], workTypeRequired: [], canRemove: false, canChangeRequired: true });
      }
    }
    s.stages.fieldSchemes.warnings.push(...outsideSchemeWarnings(new Map(ids.map((id) => [id, ['ITS']])), [], s.fields));
    return s;
  }

  it('the field it does not name is unknown where its scheme leaves it out; a removable field is not touched', () => {
    const s = fourFound();
    expect(s.stages.fieldSchemes.warnings.some((w) => w.endsWith('; and 1 more'))).toBe(true);
    const ix = buildIndex(s);
    expect(outsideAvailability(s).fieldsCut).toBe(true);
    expect(ix.availabilityIn('customfield_20000', QP.ITS)).toBe('all');
    expect(ix.outsideUncounted('customfield_20003')).toBe(true);
    expect(ix.availabilityIn('customfield_20003', QP.ITS)).toBe('unknown');
    expect(ix.availabilityIn('customfield_20003', QP.APPS)).toBe('all');
    // Severity is removable: the crawl never asks about it, so the cut list says nothing about it
    expect(ix.outsideUncounted(QF.severity)).toBe(false);
    expect(ix.availabilityIn(QF.severity, QP.PAPI)).toEqual([]);
  });
});
