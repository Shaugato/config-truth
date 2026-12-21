// A custom field GET /rest/api/3/field gives the app no clause names for (it lists only fields used in a project the app
// can browse) but that has a JQL searcher is matched by its display name in the crawl (src/crawl/jql-refs.ts
// displayNameClauses). The impact engine reads JQL names the same way: the rename clash check and the scope reading
// treat that display name as one of the field's JQL names.
import { describe, expect, it } from 'vitest';
import { findJqlFieldRefs } from '../../src/crawl/jql-refs';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { jqlNamesOf, otherFieldsNamed } from '../../src/impact/jql-scope';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { FieldRec, Snapshot } from '../../src/model/types';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { QF, QFILTER, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

const RELEASE_TRAIN: FieldRec = {
  id: 'customfield_10300', name: 'Release train', typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield', schemaType: 'string',
  schemaItems: null, searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:textsearcher', isLocked: false, lastUsedType: 'NO_INFORMATION',
  lastUsedAt: null, screensCount: null, contextsCount: 1, description: null, clauseNames: [],
};

/**
 * The fixture with the unlisted field added and the decoy filter's JQL replaced, its references read by the crawl's
 * reader. The field is held by field scheme 2, which a project the app cannot see uses (the fieldSchemes stage warns
 * about it): the case the display-name match is for. `inScheme` false leaves it in no field scheme.
 */
function withUnlisted(jql: string, extra: Partial<FieldRec> = {}, inScheme = true): Snapshot {
  const s = fs();
  s.fields = [...s.fields, { ...RELEASE_TRAIN, ...extra }];
  if (inScheme) {
    s.fieldSchemes = s.fieldSchemes.map((f) => (f.id === QS.ctsit ? { ...f, fieldIds: [...f.fieldIds, RELEASE_TRAIN.id] } : f));
    s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.ctsit, name: 'Release scheme' }, '10950', 'TRAIN')];
  }
  s.filters = s.filters.map((f) => (f.id === QFILTER.decoy ? { ...f, jql, sharedProjectIds: [] } : f));
  s.jqlFieldRefs = s.jqlFieldRefs.filter((r) => !(r.sourceKind === 'filter' && r.sourceId === QFILTER.decoy));
  for (const r of findJqlFieldRefs(jql, s.fields, s.systemFields)) {
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: QFILTER.decoy, subId: null, fieldId: r.fieldId, form: r.form, asWritten: r.asWritten, place: r.place });
  }
  return s;
}

describe('jqlNamesOf: a field the crawl matches by display name answers to it in the engine too', () => {
  it('the unlisted field with a searcher answers to its display name; one without a searcher answers to nothing', () => {
    const s = withUnlisted('"Release train" = Q1');
    const ix = buildIndex(s);
    expect(jqlNamesOf(ix, s.fields.find((f) => f.id === RELEASE_TRAIN.id)!)).toEqual(['release train']);
    const none = withUnlisted('"Release train" = Q1', { searcherKey: null });
    const ixNone = buildIndex(none);
    expect(jqlNamesOf(ixNone, none.fields.find((f) => f.id === RELEASE_TRAIN.id)!)).toEqual([]);
    // a listed field keeps exactly its clause names
    expect(jqlNamesOf(ix, s.fields.find((f) => f.id === QF.severity)!)).toEqual(['cf[10114]', 'severity', 'severity[dropdown]']);
  });

  it('otherFieldsNamed finds the unlisted field for a by-name reference that writes its display name', () => {
    const s = withUnlisted('"Release train" = Q1');
    const ix = buildIndex(s);
    const severity = s.fields.find((f) => f.id === QF.severity)!;
    expect(otherFieldsNamed(ix, severity, { form: 'NAME', asWritten: '"Release train"' }).map((f) => f.id)).toEqual([RELEASE_TRAIN.id]);
  });
});

describe('rename to the display name of a field the crawl matched by display name', () => {
  const s = withUnlisted('"Release train" = Q1 ORDER BY created DESC');
  const items = all(impactOf(s, QF.severity, { kind: 'rename', newName: 'Release train' }));

  it('the filter that already says the name gets its own clash row', () => {
    const row = items.find((i) => i.objectId === QFILTER.decoy);
    expect(row?.effect).toBe('MAY_CHANGE');
    expect(row?.consequence).toContain('Release train');
    expect(row?.consequence).toContain(RELEASE_TRAIN.id);
  });

  it('the other-field row says the field answers to the name in JQL, not that its clause names leave it out', () => {
    const row = items.find((i) => i.objectId === RELEASE_TRAIN.id);
    expect(row?.effect).toBe('MAY_CHANGE');
    expect(row?.what).toContain('answers to "Release train" in JQL');
    expect(row?.consequence).not.toContain('do not include that name');
  });

  it('without a searcher the field is no JQL clash: only the display-name row, and no filter row', () => {
    const none = withUnlisted('"Release train" = Q1 ORDER BY created DESC', { searcherKey: null });
    const noneItems = all(impactOf(none, QF.severity, { kind: 'rename', newName: 'Release train' }));
    expect(noneItems.find((i) => i.objectId === QFILTER.decoy)).toBeUndefined();
    expect(noneItems.find((i) => i.objectId === RELEASE_TRAIN.id)?.consequence).toContain('do not include that name');
  });
});

// GET /rest/api/3/field also leaves out a custom field that no field scheme a live project uses holds, and Jira does
// not know such a field in JQL by name or by cf[N] [E3] (Design, customfield_10040, on the test site: strict
// jql/parse answers "Field 'Design' does not exist ..."). Its display name is no JQL name, so a rename to it is no clash.
describe('a custom field in no field scheme a live project uses answers to no name in JQL', () => {
  const DESIGN: Partial<FieldRec> = { id: 'customfield_10040', name: 'Design' };

  it('jqlNamesOf gives it no name, and otherFieldsNamed does not find it', () => {
    const s = withUnlisted('summary ~ "x"', DESIGN, false);
    const ix = buildIndex(s);
    expect(jqlNamesOf(ix, s.fields.find((f) => f.id === 'customfield_10040')!)).toEqual([]);
    const severity = s.fields.find((f) => f.id === QF.severity)!;
    expect(otherFieldsNamed(ix, severity, { form: 'NAME', asWritten: 'Design' })).toEqual([]);
  });

  it('a scheme only a deleted project used (no live project, no warning) does not keep it known either', () => {
    const s = withUnlisted('summary ~ "x"', DESIGN, false);
    s.fieldSchemes = s.fieldSchemes.map((f) => (f.id === QS.ctslab ? { ...f, fieldIds: [...f.fieldIds, 'customfield_10040'] } : f));
    expect(jqlNamesOf(buildIndex(s), s.fields.find((f) => f.id === 'customfield_10040')!)).toEqual([]);
  });

  it('renaming Severity to "Design" gives the row that says JQL is expected to mean the renamed field, and no "answers to" row', () => {
    const s = withUnlisted('summary ~ "x"', DESIGN, false);
    const report = impactOf(s, QF.severity, { kind: 'rename', newName: 'Design' });
    const row = all(report).find((i) => i.objectId === 'customfield_10040');
    expect(row?.what).toBe('A custom field named "Design" already exists (customfield_10040)');
    expect(row?.consequence).toBe('Its JQL clause names (none) do not include that name, so JQL that says "Design" is expected to mean the renamed field; what smart values that say it resolve to was not tested');
    expect(all(report).some((i) => i.what.includes('answers to "Design" in JQL'))).toBe(false);
  });

  it('when the fieldSchemes stage dropped warnings past its cap (a hidden project may use any scheme), the display name is kept', () => {
    const s = withUnlisted('summary ~ "x"', DESIGN, false);
    s.stages.fieldSchemes.warnings = ['… and 200 more warnings not kept'];
    expect(jqlNamesOf(buildIndex(s), s.fields.find((f) => f.id === 'customfield_10040')!)).toEqual(['design']);
  });
});
