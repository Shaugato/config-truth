// JQL that names a field with a bracketed key: `Severity[Dropdown]` (one of the clause names Jira lists for a select
// field), `Severity [Dropdown]`, `"Severity"[Dropdown]` and `Severity[Foo]`. Jira resolves `<name>[<any key>]` to the
// field `<name>` and ignores the key, and its validation errors name only `<name>` (read-only on the test site,
// 21 Dec 2026); a whole quoted string keeps its brackets. The impact engine reads these as the crawl does.
import { describe, expect, it } from 'vitest';
import { findJqlFieldRefs } from '../../src/crawl/jql-refs';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { byNameClauseUse, jqlCoverIds, jqlProjectScope, whereNamesField, writtenName } from '../../src/impact/jql-scope';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QFILTER, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);

/** The decoy filter (private, on no board) with its JQL replaced and its references read again by the crawl's reader. */
function withDecoy(jql: string): Snapshot {
  const s = fs();
  s.filters = s.filters.map((f) => (f.id === QFILTER.decoy ? { ...f, jql, sharedProjectIds: [] } : f));
  s.jqlFieldRefs = s.jqlFieldRefs.filter((r) => !(r.sourceKind === 'filter' && r.sourceId === QFILTER.decoy));
  for (const r of findJqlFieldRefs(jql, s.fields, s.systemFields)) {
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: QFILTER.decoy, subId: null, fieldId: r.fieldId, form: r.form, asWritten: r.asWritten, place: r.place });
  }
  return s;
}

const decoyRow = (s: Snapshot, change: ChangeSpec): ImpactItem => all(impactOf(s, QF.severity, change)).find((i) => i.objectId === QFILTER.decoy)!;

describe("writtenName: Jira's error names the field without an unquoted bracketed key", () => {
  it('a key after a word or after a closing quote is left out; a whole quoted string keeps its brackets', () => {
    expect(writtenName('Severity[Dropdown]')).toBe('Severity');
    expect(writtenName('Severity [Dropdown]')).toBe('Severity');
    expect(writtenName('"Severity"[Dropdown]')).toBe('Severity');
    expect(writtenName('Severity[Foo]')).toBe('Severity');
    expect(writtenName('"Customer impact" [ "Dropdown" ]')).toBe('Customer impact');
    expect(writtenName('"Severity[Dropdown]"')).toBe('Severity[Dropdown]');
    expect(writtenName('Severity')).toBe('Severity');
  });
});

describe('delete, rename and last-scheme removal quote the bare field name for a bracketed clause', () => {
  const cases: [string, string][] = [
    ['Severity[Dropdown] = "S1 Critical"', 'Severity'],
    ['Severity [Dropdown] = "S1 Critical"', 'Severity'],
    ['"Severity"[Dropdown] = "S1 Critical"', 'Severity'],
    ['Severity[Foo] = "S1 Critical"', 'Severity'],
    ['"Severity[Dropdown]" = "S1 Critical"', 'Severity[Dropdown]'],
  ];
  for (const [jql, named] of cases) {
    it(`${jql}: the where-clause error names '${named}'`, () => {
      const error = `"Field '${named}' does not exist or you do not have permission to view it."`;
      expect(decoyRow(withDecoy(jql), { kind: 'delete' }).consequence).toContain(error);
      expect(decoyRow(withDecoy(jql), { kind: 'rename', newName: 'Impact level' }).consequence).toContain(error);
    });
  }

  it('ORDER BY Severity[Dropdown]: the sort error names \'Severity\'', () => {
    const row = decoyRow(withDecoy('project = APPS ORDER BY Severity[Dropdown] ASC'), { kind: 'delete' });
    expect(row.consequence).toContain(`"Not able to sort using field 'Severity'."`);
    expect(row.consequence).not.toContain('Severity[Dropdown]\'');
    const quoted = decoyRow(withDecoy('project = APPS ORDER BY "Severity[Dropdown]" ASC'), { kind: 'delete' });
    expect(quoted.consequence).toContain(`"Not able to sort using field 'Severity[Dropdown]'."`);
  });

  it('removal from the last live field scheme holding the field quotes the bare name too', () => {
    const s = withDecoy('Severity[Dropdown] = "S1 Critical"');
    // Severity in scheme 36 only: removing it from 36 leaves no live scheme holding it
    s.fieldSchemes = s.fieldSchemes.map((f) => (f.id === QS.its ? { ...f, fieldIds: f.fieldIds.filter((id) => id !== QF.severity) } : f));
    s.fieldSchemeItems = s.fieldSchemeItems.filter((i) => !(i.schemeId === QS.its && i.fieldId === QF.severity));
    const row = decoyRow(s, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(row.consequence).toContain(`"Field 'Severity' does not exist or you do not have permission to view it."`);
    expect(row.consequence).not.toContain("'Severity[Dropdown]'");
  });
});

describe('a bracket key that is not a clause name (`Severity[Foo]`) is read as the field, as the crawl reads it', () => {
  const ix = buildIndex(fs());
  const severity = ix.fieldsById.get(QF.severity)!;

  it('an OR group: delete says the filter loses the issues matched through that clause, never that it returns none', () => {
    expect(byNameClauseUse(ix, 'project = APPS AND (Severity[Foo] = "S1 Critical" OR priority = Highest)', severity).use).toBe('some');
    const bracket = decoyRow(withDecoy('project = APPS AND (Severity[Foo] = "S1 Critical" OR priority = Highest)'), { kind: 'delete' });
    const bare = decoyRow(withDecoy('project = APPS AND (Severity = "S1 Critical" OR priority = Highest)'), { kind: 'delete' });
    expect(bracket.summary).toBe(bare.summary);
    expect(bracket.summary).not.toMatch(/returns no issues/i);
    expect(bracket.consequence).not.toContain('get none');
  });

  it('`Severity[Foo] is not EMPTY` reaches APPS and ITS only, as `Severity is not EMPTY` does', () => {
    expect(jqlCoverIds(ix, 'Severity[Foo] is not EMPTY', severity)).toEqual(jqlCoverIds(ix, 'Severity is not EMPTY', severity));
    expect(decoyRow(withDecoy('Severity[Foo] is not EMPTY'), { kind: 'delete' }).projectKeys).toEqual(['APPS', 'ITS']);
    expect(decoyRow(withDecoy('Severity[Foo] is not EMPTY'), { kind: 'removeFromFieldScheme', schemeId: QS.apps }).projectKeys).toEqual(['APPS', 'ITS']);
  });

  it('a bracketed project or saved-filter clause is read as the bare clause', () => {
    expect(jqlProjectScope(ix, 'project[x] = APPS AND Severity = "S1 Critical"')).toEqual({ kind: 'set', ids: [QP.APPS] });
    expect(jqlProjectScope(ix, 'project[x] != APPS AND Severity = "S1 Critical"')).toEqual({ kind: 'any', excluded: [QP.APPS] });
    expect(jqlProjectScope(ix, 'NOT project[x] = APPS AND Severity = "S1 Critical"')).toEqual({ kind: 'any', excluded: [QP.APPS] });
    expect(jqlProjectScope(ix, `filter[x] = ${QFILTER.openS1}`)).toEqual(jqlProjectScope(ix, `filter = ${QFILTER.openS1}`));
  });

  it('unquoted Project[AtlassianProject] is the system project clause even though custom field "Project" lists that name', () => {
    // a read-only probe on the test site, 22 Dec 2026: unquoted `Project[AtlassianProject] = PAPI` counted PAPI's 2
    // issues and `is not EMPTY` every issue; quoted it counted 0
    const s = fs();
    s.fields.push({ ...s.fields[0]!, id: 'customfield_10042', name: 'Project', clauseNames: ['cf[10042]', 'Project[AtlassianProject]'] });
    const six = buildIndex(s);
    expect(jqlProjectScope(six, 'Project[AtlassianProject] = APPS')).toEqual({ kind: 'set', ids: [QP.APPS] });
    expect(jqlProjectScope(six, 'Project[AtlassianProject] != APPS')).toEqual({ kind: 'any', excluded: [QP.APPS] });
    const project = s.fields.find((f) => f.id === 'customfield_10042')!;
    expect(whereNamesField(six, 'Project[AtlassianProject] = PAPI', project)).toBe(false);
    expect(whereNamesField(six, '"Project[AtlassianProject]" = PAPI', project)).toBe(true);
  });

  it('quoted "Project[AtlassianProject]" is custom field "Project", not the system clause', () => {
    const s = fs();
    s.fields.push({ ...s.fields[0]!, id: 'customfield_10042', name: 'Project', clauseNames: ['cf[10042]', 'Project[AtlassianProject]'] });
    expect(jqlProjectScope(buildIndex(s), '"Project[AtlassianProject]" = APPS')).toEqual({ kind: 'any' });
  });
});
