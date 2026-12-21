// A clause name with a bracketed key, in every spelling Jira accepts. Strict jql/parse on the test site (21 Dec 2026) reads
// `name [key]`, `name[ key ]`, `name["key"]`, `name['key']` and `"name"[key]` all as name[key] (the key unquoted; inside
// quotes its spaces stay). Jira resolves `<name>[<any key>]` to the clause `<name>`: `Severity[Foo] = "S1 Critical"`
// counts the same 3 issues as `Severity = "S1 Critical"`, `assignee[foo] is EMPTY` the same 23 as `assignee is EMPTY`,
// `filter[foo] = 10052` the same 3 as `filter = 10052`; `customfield_10114[Foo] = "S1 Critical"` counts 0.
// `summary ~ "x" [y]` is refused ("Expecting either 'OR' or 'AND' but got '['"), so a value never takes a key.
import { describe, expect, it } from 'vitest';
import { redactJqlUsers } from '../../src/crawl/jql-redact';
import { findJqlFieldRefs, findJqlFilterInclusions, jqlFieldPositions, tokeniseJql } from '../../src/crawl/jql-refs';

const severity = { id: 'customfield_10114', name: 'Severity', clauseNames: ['cf[10114]', 'Severity', 'Severity[Dropdown]'] };
const impact = { id: 'customfield_10115', name: 'Customer impact', clauseNames: ['cf[10115]', 'Customer impact', 'Customer impact[Dropdown]'] };
const manager = { id: 'customfield_10044', name: 'Incident manager', clauseNames: ['cf[10044]', 'Incident manager', 'Incident manager[User Picker (single user)]'] };
const system = [
  { id: 'project', name: 'Project', clauseNames: ['project'] },
  { id: 'assignee', name: 'Assignee', clauseNames: ['assignee'] },
  { id: 'summary', name: 'Summary', clauseNames: ['summary'] },
];
const refs = (jql: string) => findJqlFieldRefs(jql, [severity, impact, manager], system);
const users = { names: new Set(['incident manager', 'incident manager[user picker (single user)]', 'cf[10044]']), ids: new Set(['customfield_10044']) };

describe('tokeniseJql: a bracketed key after a name is part of the name', () => {
  it('reads every spelling Jira accepts as one token name[key], with the text kept as written', () => {
    const cases: [string, string, string][] = [
      ['Severity [Dropdown] = x', 'Severity [Dropdown]', 'Severity[Dropdown]'],
      ['Severity[ Dropdown ] = x', 'Severity[ Dropdown ]', 'Severity[Dropdown]'],
      ['Severity["Dropdown"] = x', 'Severity["Dropdown"]', 'Severity[Dropdown]'],
      ["Severity [ 'Dropdown' ] = x", "Severity [ 'Dropdown' ]", 'Severity[Dropdown]'],
      ['Severity\t[\nDropdown\n] = x', 'Severity\t[\nDropdown\n]', 'Severity[Dropdown]'],
      ['Severity["Drop\\u0064own"] = x', 'Severity["Drop\\u0064own"]', 'Severity[Dropdown]'],
      ['Severity[" Dropdown"] = x', 'Severity[" Dropdown"]', 'Severity[ Dropdown]'],
      ['agentSessions["agent"] = x', 'agentSessions["agent"]', 'agentSessions[agent]'],
    ];
    for (const [jql, raw, value] of cases) {
      const t = tokeniseJql(jql);
      expect(t.map((x) => x.kind), jql).toEqual(['word', 'op', 'word']);
      expect(t[0], jql).toMatchObject({ kind: 'word', raw, value, lower: value.toLowerCase(), base: value.slice(0, value.indexOf('[')) });
    }
    expect(tokeniseJql('"Customer impact" [ "Dropdown" ] is EMPTY')[0]).toMatchObject({ kind: 'string', raw: '"Customer impact" [ "Dropdown" ]', value: 'Customer impact[Dropdown]', base: 'Customer impact' });
    expect(tokeniseJql('cf[10114] [Dropdown] = x')[0]).toMatchObject({ kind: 'cf', raw: 'cf[10114] [Dropdown]', numericId: '10114' });
  });

  it('leaves text that is not a bracketed key alone', () => {
    // no key, an unclosed bracket, a keyword before the bracket
    expect(tokeniseJql('Severity[] = x').map((t) => t.raw)).toEqual(['Severity[]', '=', 'x']);
    expect(tokeniseJql('Severity [Dropdown = x').map((t) => t.raw)).toEqual(['Severity', '[Dropdown', '=', 'x']);
    expect(tokeniseJql('a = b AND [x] = y').map((t) => t.raw)).toEqual(['a', '=', 'b', 'AND', '[x]', '=', 'y']);
    // a quoted name with brackets inside is one clause name, not a name and a key
    expect(tokeniseJql('"Severity[Dropdown]" = x')[0]).toEqual({ kind: 'string', raw: '"Severity[Dropdown]"', value: 'Severity[Dropdown]', start: 0, end: 20 });
    // a plain word has no base
    expect(tokeniseJql('Severity = x')[0]).not.toHaveProperty('base');
  });
});

describe('findJqlFieldRefs: a clause name with a bracketed key', () => {
  it('finds the field in every spelling, quoting the clause as written', () => {
    const spellings = ['Severity["Dropdown"]', 'Severity[ Dropdown ]', 'Severity [Dropdown]', "Severity [ 'Dropdown' ]", 'Severity[Foo]', 'Severity [Foo].bar', 'Severity[" Dropdown"]'];
    for (const s of spellings) {
      expect(refs(`${s} = "S1 Critical"`), s).toEqual([{ fieldId: 'customfield_10114', form: 'NAME', asWritten: s, place: 'where' }]);
      expect(refs(`project = APPS ORDER BY ${s} ASC`), s).toEqual([{ fieldId: 'customfield_10114', form: 'NAME', asWritten: s, place: 'orderBy' }]);
    }
    expect(refs('"Customer impact" [ "Dropdown" ] is not EMPTY')).toEqual([{ fieldId: 'customfield_10115', form: 'NAME', asWritten: '"Customer impact" [ "Dropdown" ]', place: 'where' }]);
    expect(refs('"Customer impact"[x] is not EMPTY')).toEqual([{ fieldId: 'customfield_10115', form: 'NAME', asWritten: '"Customer impact"[x]', place: 'where' }]);
    expect(refs('cf[10114] [Dropdown] = "S1 Critical"')).toEqual([{ fieldId: 'customfield_10114', form: 'ID', asWritten: 'cf[10114] [Dropdown]', place: 'where' }]);
    expect(refs('"cf[10114]"[x] = "S1 Critical"')).toEqual([{ fieldId: 'customfield_10114', form: 'ID', asWritten: '"cf[10114]"[x]', place: 'where' }]);
  });

  it('gives no reference for a system clause, a saved-filter clause or customfield_N with a key, or a value', () => {
    expect(refs('project[foo] = APPS AND filter[foo] = 10052')).toEqual([]);
    expect(refs('customfield_10114[Foo] = "S1 Critical"')).toEqual([]);
    expect(refs('Unknown [Severity] = x')).toEqual([]);
    expect(refs('summary ~ "Severity [Dropdown]"')).toEqual([]);
  });

  it('follows a saved-filter clause written with a key', () => {
    expect(findJqlFilterInclusions('filter [foo] = 10052 AND Severity is EMPTY')).toEqual([{ asWritten: 'filter [foo] = 10052', values: ['10052'] }]);
  });
});

describe('redactJqlUsers: a user clause with a bracketed key', () => {
  it('replaces the values of agentSessions[agent] and [owner] in every spelling', () => {
    const cases: [string, string][] = [
      ['agentSessions["agent"] = "Priya Raman"', 'agentSessions["agent"] = "(user)"'],
      ['agentSessions [agent] = "Priya Raman"', 'agentSessions [agent] = "(user)"'],
      ['agentSessions[ agent ] = "Priya Raman"', 'agentSessions[ agent ] = "(user)"'],
      ["'agentSessions'['agent'] = \"Priya Raman\"", "'agentSessions'['agent'] = \"(user)\""],
      ['agentSessions [ \'owner\' ] in (Priya, "Bob Jones")', 'agentSessions [ \'owner\' ] in ("(user)", "(user)")'],
      ['Severity = "S1 Critical" AND agentSessions[ "owner" ] != Priya ORDER BY Severity', 'Severity = "S1 Critical" AND agentSessions[ "owner" ] != "(user)" ORDER BY Severity'],
    ];
    for (const [jql, want] of cases) expect(redactJqlUsers(jql), jql).toBe(want);
  });

  it('replaces the values of a user field written with any key, and keeps project and saved-filter values', () => {
    expect(redactJqlUsers('assignee[foo] = "Priya Raman"')).toBe('assignee[foo] = "(user)"');
    expect(redactJqlUsers('"Incident manager" [ "x" ] = Priya', users)).toBe('"Incident manager" [ "x" ] = "(user)"');
    expect(redactJqlUsers('cf[10044] [x] in (Priya, Bob)', users)).toBe('cf[10044] [x] in ("(user)", "(user)")');
    expect(redactJqlUsers('project [foo] = "ops@company.example" AND filter[x] = "ops@company.example"')).toBe('project [foo] = "ops@company.example" AND filter[x] = "ops@company.example"');
    // a key Jira refuses for agentSessions is not a user clause; the value is kept
    expect(redactJqlUsers('agentSessions[state] = "In progress"')).toBe('agentSessions[state] = "In progress"');
  });

  it('keeps the field positions, and is the same when applied twice', () => {
    const jql = 'agentSessions ["agent"] = "Priya Raman" AND Severity [ Dropdown ] = "S1 Critical" ORDER BY Severity [Dropdown]';
    const once = redactJqlUsers(jql);
    expect(once).toBe('agentSessions ["agent"] = "(user)" AND Severity [ Dropdown ] = "S1 Critical" ORDER BY Severity [Dropdown]');
    expect(redactJqlUsers(once)).toBe(once);
    const fields = (text: string) => {
      const toks = tokeniseJql(text);
      return [...jqlFieldPositions(toks).keys()].map((i) => toks[i]?.raw);
    };
    expect(fields(once)).toEqual(['agentSessions ["agent"]', 'Severity [ Dropdown ]', 'Severity [Dropdown]']);
  });
});
