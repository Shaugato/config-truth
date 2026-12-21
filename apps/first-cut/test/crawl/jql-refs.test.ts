import { describe, expect, it } from 'vitest';
import { findJqlFieldRefs, tokeniseJql } from '../../src/crawl/jql-refs';
import type { JqlNamedField } from '../../src/crawl/jql-refs';
import { FIELDS, SYSTEM_FIELDS } from '../fixtures/jira/site';

const refs = (jql: string, fields: readonly JqlNamedField[] = FIELDS, system: readonly JqlNamedField[] = SYSTEM_FIELDS) => findJqlFieldRefs(jql, fields, system);

describe('tokeniseJql', () => {
  it('splits strings with escapes, cf[] ids, operators, words and parentheses', () => {
    const t = tokeniseJql(`"Story \\"Points\\"" != 'x' AND cf[ 10001 ] in (a,b) OR !x`);
    expect(t.map((x) => x.kind)).toEqual(['string', 'op', 'string', 'word', 'cf', 'word', 'lparen', 'word', 'comma', 'word', 'rparen', 'word', 'op', 'word']);
    expect(t[0]).toMatchObject({ kind: 'string', value: 'Story "Points"' });
    expect(t[4]).toMatchObject({ kind: 'cf', numericId: '10001', raw: 'cf[ 10001 ]' });
  });

  it('decodes \\n \\r \\t and \\uXXXX escapes inside quoted strings, and keeps any other escaped character', () => {
    expect(tokeniseJql('"Dev\\u0020Team" = x')[0]).toMatchObject({ kind: 'string', value: 'Dev Team', raw: '"Dev\\u0020Team"' });
    expect(tokeniseJql("'a\\tb\\nc\\rd' ~ 1")[0]).toMatchObject({ kind: 'string', value: 'a\tb\nc\rd' });
    expect(tokeniseJql('"q\\"x\\\\y\\u00e9"')[0]).toMatchObject({ kind: 'string', value: 'q"x\\yé' });
    // \\u with fewer than four hex digits is an ordinary escaped `u`
    expect(tokeniseJql('"\\u12x"')[0]).toMatchObject({ kind: 'string', value: 'u12x' });
    expect(findJqlFieldRefs('"Dev\\u0020Team" = Platform', [{ id: 'customfield_10077', name: 'Dev Team', clauseNames: ['cf[10077]', 'Dev Team'] }], [])).toEqual([
      { fieldId: 'customfield_10077', form: 'NAME', asWritten: '"Dev\\u0020Team"', place: 'where' },
    ]);
  });

  it('finds cf[] only where a token starts, in one pass over a long query', () => {
    // xcf[1] is a word, not a cf token; `cf [ 7 ]` with spaces is one
    expect(tokeniseJql('xcf[1] = 1 AND cf [ 7 ] = 2').map((t) => t.kind)).toEqual(['word', 'op', 'word', 'word', 'cf', 'op', 'word']);
    const clauses = Array.from({ length: 5000 }, (_, i) => `cf[${10000 + (i % 50)}] = "v${i}"`);
    const long = clauses.join(' AND ');
    expect(long.length).toBeGreaterThan(100_000);
    const tokens = tokeniseJql(long);
    expect(tokens).toHaveLength(5000 * 3 + 4999);
    expect(tokens.filter((t) => t.kind === 'cf')).toHaveLength(5000);
    expect(findJqlFieldRefs(long, [], [])).toHaveLength(50);
  });
});

describe('findJqlFieldRefs', () => {
  it('finds a bare name, a quoted name and cf[] in where and ORDER BY', () => {
    const r = refs('project = DEV AND Severity = Critical AND "Story Points" > 3 ORDER BY cf[10002] DESC, created ASC');
    expect(r).toEqual([
      { fieldId: 'customfield_10001', form: 'NAME', asWritten: 'Severity', place: 'where' },
      { fieldId: 'customfield_10002', form: 'NAME', asWritten: '"Story Points"', place: 'where' },
      { fieldId: 'customfield_10002', form: 'ID', asWritten: 'cf[10002]', place: 'orderBy' },
    ]);
  });

  it('matches aliases from clauseNames case-insensitively', () => {
    expect(refs('"severity[select list (single choice)]" = High and STORY POINTS is empty')).toEqual([
      { fieldId: 'customfield_10001', form: 'NAME', asWritten: '"severity[select list (single choice)]"', place: 'where' },
    ]);
    // an unquoted multi-word name is not valid JQL, so only the quoted one above counts; a single-word alias does
    expect(refs('severity = High')).toEqual([{ fieldId: 'customfield_10001', form: 'NAME', asWritten: 'severity', place: 'where' }]);
  });

  it('treats customfield_NNNNN as an ID reference and keeps dangling cf[] ids', () => {
    expect(refs('customfield_10001 in (Critical, High) OR cf[99999] = 1')).toEqual([
      { fieldId: 'customfield_10001', form: 'ID', asWritten: 'customfield_10001', place: 'where' },
      { fieldId: 'customfield_99999', form: 'ID', asWritten: 'cf[99999]', place: 'where' },
    ]);
  });

  it('does not count a value that equals a field name', () => {
    expect(refs('summary ~ "Severity" AND text ~ "Story Points" AND labels in (Severity, Customer)')).toEqual([]);
    expect(refs('assignee in membersOf("Severity") AND status changed from Severity to Done')).toEqual([]);
  });

  it('never reads a system clause name as a custom field, even when the custom field lists it (Jira resolves the clash to the system field)', () => {
    const fields = [...FIELDS, { ...FIELDS[0]!, id: 'customfield_10044', name: 'Priority', clauseNames: ['cf[10044]', 'Priority'] }];
    expect(refs('Priority = High', fields)).toEqual([]);
    expect(refs('cf[10044] = High', fields)).toEqual([{ fieldId: 'customfield_10044', form: 'ID', asWritten: 'cf[10044]', place: 'where' }]);
  });

  it('does not take `project` for a custom field named "Project" (the Atlassian Project field)', () => {
    // field/search names it "Project"; GET /rest/api/3/field gives it only these clause names (the test site)
    const atlassianProject = { id: 'customfield_10042', name: 'Project', clauseNames: ['cf[10042]', 'Project[AtlassianProject]'] };
    const fields = [...FIELDS, atlassianProject];
    const system = [...SYSTEM_FIELDS, { id: 'project', name: 'Project', clauseNames: ['project', 'spaceJira'] }];
    expect(refs('project = APPS', fields, system)).toEqual([]);
    expect(refs('project in (APPS, ITS) AND Severity = "S1 Critical" ORDER BY Project', fields, system)).toEqual([
      { fieldId: 'customfield_10001', form: 'NAME', asWritten: 'Severity', place: 'where' },
    ]);
    expect(refs('cf[10042] = x', fields, system)).toEqual([{ fieldId: 'customfield_10042', form: 'ID', asWritten: 'cf[10042]', place: 'where' }]);
    expect(refs('"Project[AtlassianProject]" is not EMPTY', fields, system)).toEqual([
      { fieldId: 'customfield_10042', form: 'NAME', asWritten: '"Project[AtlassianProject]"', place: 'where' },
    ]);
    // unquoted, Jira reads it as the system clause `project` (read-only probe on the test site, 22 Dec 2026: it counted
    // PAPI's issues for `= PAPI` and every issue for `is not EMPTY`), so it names no custom field
    expect(refs('Project[AtlassianProject] is not EMPTY', fields, system)).toEqual([]);
    expect(refs('Project[AtlassianProject] = PAPI ORDER BY Project[AtlassianProject]', fields, system)).toEqual([]);
    // with no system fields recorded (a partial crawl) the display name still is not a clause name of the field
    expect(refs('project = APPS', fields, [])).toEqual([]);
  });

  it('reads a quoted name with the bracket outside the quotes, "Project"[AtlassianProject], as the system clause project', () => {
    // read-only probe on the test site, 22 Dec 2026: `"Project"[AtlassianProject] = APPS` counted APPS's 12 issues,
    // `... in (APPS, ITS)` 20 and `... is not EMPTY` every issue, and strict jql/parse gave it the same field structure as
    // unquoted `Project[AtlassianProject]`; only the whole quoted `"Project[AtlassianProject]"` is custom field "Project"
    const atlassianProject = { id: 'customfield_10042', name: 'Project', clauseNames: ['cf[10042]', 'Project[AtlassianProject]'] };
    const fields = [...FIELDS, atlassianProject];
    const system = [...SYSTEM_FIELDS, { id: 'project', name: 'Project', clauseNames: ['project', 'spaceJira'] }];
    expect(refs('"Project"[AtlassianProject] = APPS', fields, system)).toEqual([]);
    expect(refs("'Project' [AtlassianProject] in (APPS, ITS) ORDER BY \"Project\"[AtlassianProject]", fields, system)).toEqual([]);
    expect(refs('"Project"[AtlassianProject] = APPS AND Severity = "S1 Critical"', fields, system)).toEqual([
      { fieldId: 'customfield_10001', form: 'NAME', asWritten: 'Severity', place: 'where' },
    ]);
    // the saved-filter clause the same way: `"filter"[x] = 10052` is `filter = 10052`, never a field
    expect(refs('"filter"[x] = 10052', fields, system)).toEqual([]);
    // a quoted custom field name with a key outside the quotes is still that field (`"Customer impact"[x]`)
    expect(refs('"Severity"[Dropdown] = "S1 Critical"', fields, system)).toEqual([
      { fieldId: 'customfield_10001', form: 'NAME', asWritten: '"Severity"[Dropdown]', place: 'where' },
    ]);
    // the whole quoted name is still the custom field
    expect(refs('"Project[AtlassianProject]" = APPS', fields, system)).toEqual([
      { fieldId: 'customfield_10042', form: 'NAME', asWritten: '"Project[AtlassianProject]"', place: 'where' },
    ]);
  });

  it('indexes a custom field under its clause names only, never under its display name', () => {
    // clause names that do not include the display name: the display name is not a JQL name for the field
    const renamed = { id: 'customfield_10077', name: 'Dev Team', clauseNames: ['cf[10077]', 'Dev Team[Team]'] };
    expect(refs('"Dev Team" = Platform', [renamed], [])).toEqual([]);
    expect(refs('"Dev Team[Team]" = Platform', [renamed], [])).toEqual([{ fieldId: 'customfield_10077', form: 'NAME', asWritten: '"Dev Team[Team]"', place: 'where' }]);
    // no clause names: Jira gives none to fields JQL cannot search (the test site: strict jql/parse answers "Field 'Design' does
    // not exist ..."), so the display name refers to nothing
    const unlisted = { id: 'customfield_10040', name: 'Design', clauseNames: [] };
    expect(refs('Design is not EMPTY', [unlisted], SYSTEM_FIELDS)).toEqual([]);
    expect(refs('"Design" is EMPTY ORDER BY Design', [unlisted], SYSTEM_FIELDS)).toEqual([]);
    const status = { id: 'customfield_10041', name: 'Status', clauseNames: [] };
    expect(refs('Status = Open', [status], SYSTEM_FIELDS)).toEqual([]);
  });

  it('does not give a clause-less field that shares a live field\'s name the live field\'s references', () => {
    const severity = { id: 'customfield_10114', name: 'Severity', clauseNames: ['cf[10114]', 'Severity', 'Severity[Dropdown]'] };
    const orphan = { id: 'customfield_10900', name: 'Severity', clauseNames: [] };
    const r = refs('project in (APPS, ITS) AND Severity = "S1 Critical" ORDER BY Severity', [severity, orphan], [{ id: 'project', name: 'Project', clauseNames: ['project'] }]);
    expect(r).toEqual([
      { fieldId: 'customfield_10114', form: 'NAME', asWritten: 'Severity', place: 'where' },
      { fieldId: 'customfield_10114', form: 'NAME', asWritten: 'Severity', place: 'orderBy' },
    ]);
  });

  it('finds a field whose clause name is written with a spaced or quoted bracketed key (more in jql-bracket-keys.test.ts)', () => {
    const severity = { id: 'customfield_10114', name: 'Severity', clauseNames: ['cf[10114]', 'Severity', 'Severity[Dropdown]'] };
    for (const s of ['Severity["Dropdown"]', 'Severity[ Dropdown ]', 'Severity [Dropdown]']) {
      expect(refs(`${s} = "S1 Critical"`, [severity], [])).toEqual([{ fieldId: 'customfield_10114', form: 'NAME', asWritten: s, place: 'where' }]);
    }
  });

  it('reads a quoted "cf[N]" as the field, in WHERE and in ORDER BY (Jira accepts it)', () => {
    const severity = { id: 'customfield_10114', name: 'Severity', clauseNames: ['cf[10114]', 'Severity', 'Severity[Dropdown]'] };
    const system = [{ id: 'project', name: 'Project', clauseNames: ['project'] }];
    expect(refs('"cf[10114]" is EMPTY', [severity], system)).toEqual([{ fieldId: 'customfield_10114', form: 'ID', asWritten: '"cf[10114]"', place: 'where' }]);
    expect(refs('"cf[10114]" = "S1 Critical"', [severity], system)).toEqual([{ fieldId: 'customfield_10114', form: 'ID', asWritten: '"cf[10114]"', place: 'where' }]);
    expect(refs("project = APPS ORDER BY 'CF[10114]' ASC", [severity], system)).toEqual([{ fieldId: 'customfield_10114', form: 'ID', asWritten: "'CF[10114]'", place: 'orderBy' }]);
    // Jira rejects a quoted cf[] with spaces in it ("Field 'cf[ 10114 ]' does not exist"), so it refers to nothing
    expect(refs('"cf[ 10114 ]" is EMPTY ORDER BY "cf [10114]"', [severity], system)).toEqual([]);
    expect(refs('" cf[10114] " is EMPTY', [severity], system)).toEqual([]);
    expect(refs('Severity is EMPTY ORDER BY "cf[10114]"', [severity], system)).toEqual([
      { fieldId: 'customfield_10114', form: 'NAME', asWritten: 'Severity', place: 'where' },
      { fieldId: 'customfield_10114', form: 'ID', asWritten: '"cf[10114]"', place: 'orderBy' },
    ]);
    // a quoted cf[] in value position is a value, not a reference
    expect(refs('summary ~ "cf[10114]"', [severity], system)).toEqual([]);
    expect(refs('labels in ("cf[10114]")', [severity], system)).toEqual([]);
    // a field the crawl does not know is still recorded by id (as unquoted cf[] is)
    expect(refs('"cf[10999]" is EMPTY', [severity], system)).toEqual([{ fieldId: 'customfield_10999', form: 'ID', asWritten: '"cf[10999]"', place: 'where' }]);
  });

  it('a system display name that is not a clause name counts only when it is one of the custom field\'s own clause names', () => {
    const system = [{ id: 'fixVersions', name: 'Fix versions', clauseNames: ['fixVersion'] }];
    const own = { id: 'customfield_10090', name: 'Fix versions', clauseNames: ['cf[10090]', 'Fix versions'] };
    expect(refs('"Fix versions" = 1.0', [own], system)).toEqual([{ fieldId: 'customfield_10090', form: 'NAME', asWritten: '"Fix versions"', place: 'where' }]);
    expect(refs('fixVersion = 1.0', [own], system)).toEqual([]);
  });

  it('notes a name that belongs to several custom fields', () => {
    const fields = [...FIELDS, { ...FIELDS[0]!, id: 'customfield_10045', clauseNames: ['cf[10045]', 'Severity'] }];
    const r = refs('Severity = High', fields);
    expect(r.map((x) => x.fieldId)).toEqual(['customfield_10001', 'customfield_10045']);
    expect(r[0]?.note).toBe('the name belongs to 2 custom fields; Jira resolves which one the query means');
  });

  it('handles NOT prefixes, grouped clauses and ORDER BY without a where', () => {
    expect(refs('NOT (Severity = Low OR "Customer" ~ Acme) AND status not in (Done, "Story Points")')).toEqual([
      { fieldId: 'customfield_10001', form: 'NAME', asWritten: 'Severity', place: 'where' },
      { fieldId: 'customfield_10003', form: 'NAME', asWritten: '"Customer"', place: 'where' },
    ]);
    expect(refs('ORDER BY Severity')).toEqual([{ fieldId: 'customfield_10001', form: 'NAME', asWritten: 'Severity', place: 'orderBy' }]);
  });

  it('deduplicates per field and place, keeping the first spelling', () => {
    const r = refs('Severity = High OR severity = Low OR cf[10001] = Critical ORDER BY Severity, cf[10001]');
    expect(r).toEqual([
      { fieldId: 'customfield_10001', form: 'NAME', asWritten: 'Severity', place: 'where' },
      { fieldId: 'customfield_10001', form: 'NAME', asWritten: 'Severity', place: 'orderBy' },
    ]);
  });

  it('returns nothing for an empty or system-only query', () => {
    expect(refs('')).toEqual([]);
    expect(refs('status = Open AND priority = High ORDER BY created')).toEqual([]);
  });
});
