// A field in no field scheme a project uses that Jira lists outside field schemes in more projects than the crawl's
// warning names (it names 5 per field, then ", and N more"). The engine keeps the field's open availability state
// (SnapshotIndex.availabilityUnplaced), and the projects the warning names are still known: the Fields page reach counts
// them and splits as for any field Jira lists outside its scheme, and the words say Jira lists it in more projects than
// the crawl named, never "which one was not recorded".
import { describe, expect, it } from 'vitest';
import { outsideSchemeWarnings } from '../../src/crawl/field-schemes';
import { buildIndex } from '../../src/impact/index';
import type { FieldRec, Snapshot } from '../../src/model/types';
import { pageFieldSummaries } from '../../src/resolver-deps';
import { UNPLACED_MORE_NOTE, unplacedOutsideReachLabel, unplacedReachLabel } from '../../ui/src/format';
import { QP, QS, quillbrookFieldSchemesSnapshot as fs } from '../impact/fixtures-fs';

const STATUS_PAGES = 'customfield_10043';
const DESKS = [
  { id: '10101', key: 'HELP' }, { id: '10102', key: 'HR' }, { id: '10103', key: 'FAC' }, { id: '10104', key: 'LEGAL' },
];

function statusPages(): FieldRec {
  return {
    id: STATUS_PAGES, name: 'Status pages', typeKey: 'com.atlassian.servicedesk:sd-status-pages', schemaType: 'array', schemaItems: null, searcherKey: null,
    isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: 1, description: null, clauseNames: ['cf[10043]', 'Status pages'],
  };
}

/** Status pages in no field scheme; Jira lists it in ITS, four more service desks on ITS's scheme, and `last`. */
function snapshot(last: string[]): Snapshot {
  const s = fs();
  for (const d of DESKS) s.projects.push({ id: d.id, key: d.key, name: `${d.key} desk`, typeKey: 'service_desk', simplified: false });
  s.fieldSchemes.find((sc) => sc.id === QS.its)!.projectIds.push(...DESKS.map((d) => d.id));
  s.fields.push(statusPages());
  s.stages.fieldSchemes.warnings.push(
    ...outsideSchemeWarnings(new Map([[STATUS_PAGES, ['ITS', ...DESKS.map((d) => d.key), ...last]]]), [], s.fields),
    'fieldSchemes: 1 custom field is in no field scheme that a project uses, yet Jira lists it as available in a company-managed project (Jira makes some product fields available outside field schemes): Status pages (customfield_10043)',
  );
  return s;
}

describe('a field in no field scheme that Jira lists in more projects than the crawl named', () => {
  it('the reach counts the five named projects and splits them as outside their field schemes; the state stays open', () => {
    const s = snapshot(['PDASH']);
    const ix = buildIndex(s);
    expect(ix.availabilityUnplaced(STATUS_PAGES)).toBe('listed');
    const page = pageFieldSummaries(s, ix);
    const row = page.fields.find((f) => f.field.id === STATUS_PAGES)!;
    expect(row.projectReach).toBe(5);
    expect(page.unplaced[STATUS_PAGES]).toBe('listed');
    expect(page.outsideReach[STATUS_PAGES]).toEqual({ schemes: 0, outside: 5, other: 0 });
    // field.options asks for one field: the same row
    expect(pageFieldSummaries(s, ix, undefined, STATUS_PAGES).fields.find((f) => f.field.id === STATUS_PAGES)).toEqual(row);
  });

  it('the Reach cell names the known projects and says Jira lists it in more, not "which one was not recorded"', () => {
    const s = snapshot(['PDASH']);
    const page = pageFieldSummaries(s);
    const row = page.fields.find((f) => f.field.id === STATUS_PAGES)!;
    const label = unplacedOutsideReachLabel(row.projectReach, page.outsideReach[STATUS_PAGES]!);
    expect(label).toBe('At least 5 projects: 5 outside their field schemes; Jira lists it in more projects than the crawl named');
    expect(label).not.toContain('not recorded');
    expect(UNPLACED_MORE_NOTE).not.toContain('not recorded');
    expect(unplacedReachLabel('listed')).toContain('which one was not recorded');
  });

  it('when the warning names every project, the field is not open and the reach splits as before', () => {
    const s = snapshot([]);
    const ix = buildIndex(s);
    expect(ix.availabilityUnplaced(STATUS_PAGES)).toBeNull();
    const page = pageFieldSummaries(s, ix);
    expect(page.unplaced[STATUS_PAGES]).toBeUndefined();
    expect(page.outsideReach[STATUS_PAGES]).toEqual({ schemes: 0, outside: 5, other: 0 });
    expect(page.fields.find((f) => f.field.id === STATUS_PAGES)!.projectReach).toBe(5);
    expect(ix.fieldProjectIds(STATUS_PAGES)).toContain(QP.ITS);
  });
});
