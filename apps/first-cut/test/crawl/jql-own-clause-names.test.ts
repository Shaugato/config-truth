// A custom field GET /rest/api/3/field does not list for the app (no clause names, has a JQL searcher) is matched by its
// display name (jql-refs.ts displayNameClauses), except when that name is one of JQL's own clauses that GET /field
// gives as no field's name or clause name: `text`, `textFields`, `watcher`, `voter`, `parentProject`, the issue link
// clauses, the entity property clauses (`issue.property`, ...). Jira reads such a name as its own clause (read-only
// probe on the test site, 21 Dec 2026: GET /rest/api/3/jql/autocompletedata lists them, GET /field does not, strict
// jql/parse accepts each as a clause), so JQL that writes it is no reference to the custom field.
import { describe, expect, it } from 'vitest';
import { jqlUserFieldsOf, redactJqlUsers } from '../../src/crawl/jql-redact';
import { JQL_OWN_CLAUSES, displayNameClauses, findJqlFieldRefs, isJqlOwnClause } from '../../src/crawl/jql-refs';
import type { JqlNamedField } from '../../src/crawl/jql-refs';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { jqlNamesOf } from '../../src/impact/jql-scope';
import type { FieldRec, Snapshot } from '../../src/model/types';
import { QFILTER, quillbrookFieldSchemesSnapshot as fs } from '../impact/fixtures-fs';

const TEXT_SEARCHER = 'com.atlassian.jira.plugin.system.customfieldtypes:textsearcher';
const USER_SEARCHER = 'com.atlassian.jira.plugin.system.customfieldtypes:userpickergroupsearcher';
// system fields as GET /field lists them: none of them answers to text, watcher or voter
const SYSTEM: JqlNamedField[] = [
  { id: 'project', name: 'Project', clauseNames: ['project'] },
  { id: 'watches', name: 'Watchers', clauseNames: ['watchers'] },
  { id: 'votes', name: 'Votes', clauseNames: ['votes'] },
  { id: 'summary', name: 'Summary', clauseNames: ['summary'] },
];
const unlisted = (name: string, id = 'customfield_10300'): JqlNamedField => ({ id, name, clauseNames: [], searcherKey: TEXT_SEARCHER });

describe('display-name matching skips the names of JQL clauses GET /field does not list', () => {
  for (const [name, jql] of [
    ['Text', 'text ~ "outage" ORDER BY created DESC'],
    ['Watcher', 'watcher = currentUser()'],
    ['Voter', 'voter = currentUser()'],
    ['textFields', 'textFields ~ "outage"'],
    ['parentProject', 'parentProject = APPS'],
    ['workItemBlocks', 'workItemBlocks = APPS-1'],
    ['issue.property', 'issue.property[support].level = 2'],
  ] as const) {
    it(`a field named ${JSON.stringify(name)}: \`${jql}\` names no custom field`, () => {
      const field = unlisted(name);
      expect(findJqlFieldRefs(jql, [field], SYSTEM)).toEqual([]);
      expect(displayNameClauses([field], SYSTEM).size).toBe(0);
    });
  }

  it('a display name with other letters or spaces is still matched (" Text " trims to text and is skipped; "Text notes" is not)', () => {
    expect(displayNameClauses([unlisted(' Text ')], SYSTEM).size).toBe(0);
    expect(findJqlFieldRefs('"Text notes" ~ outage', [unlisted('Text notes')], SYSTEM).map((r) => r.fieldId)).toEqual(['customfield_10300']);
  });

  it('the list covers the clauses named, in lower case, and every `.property` clause', () => {
    for (const n of ['text', 'textfields', 'watcher', 'voter', 'issuelinktype', 'linkedissue', 'linkedworkitem', 'parentproject', 'projecttype', 'hierarchylevel', 'parentepic', 'worklogauthor', 'worklogcomment', 'worklogdate', 'issueblocks', 'workitemblocks']) {
      expect(JQL_OWN_CLAUSES.has(n)).toBe(true);
    }
    expect(isJqlOwnClause('workitem.property')).toBe(true);
    expect(isJqlOwnClause('release train')).toBe(false);
    // a name GET /field gives a field (as a clause name) is not in the list: it is handled by `taken`
    for (const n of ['watchers', 'votes', 'filter', 'project', 'development', 'agentsessions']) expect(JQL_OWN_CLAUSES.has(n)).toBe(false);
  });
});

describe('jqlUserFieldsOf: a user field GET /field does not list is not matched by such a name', () => {
  const userField = (id: string, name: string) => ({ id, name, schemaType: 'user', schemaItems: null, clauseNames: [] as string[] });

  it('`Text` and `parentProject` user fields add no names; the values of those clauses stay as written', () => {
    const users = jqlUserFieldsOf([userField('customfield_1', 'Text'), userField('customfield_2', 'parentProject'), userField('customfield_3', 'Duty manager')]);
    expect([...users.names]).toEqual(['duty manager']);
    expect(redactJqlUsers('text ~ "outage" AND parentProject = APPS AND "Duty manager" = "Priya Raman"', users)).toBe(
      'text ~ "outage" AND parentProject = APPS AND "Duty manager" = "(user)"',
    );
  });

  it('the watcher clause is still a user clause: its values are replaced', () => {
    const users = jqlUserFieldsOf([userField('customfield_1', 'Watcher')]);
    expect(users.names.has('watcher')).toBe(false);
    expect(redactJqlUsers('watcher = "bob.jones@example.com"', users)).toBe('watcher = "(user)"');
  });
});

describe('impact: a custom field named "Watcher" that GET /field does not list', () => {
  const WATCHER: FieldRec = {
    id: 'customfield_10300', name: 'Watcher', typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:userpicker', schemaType: 'user',
    schemaItems: null, searcherKey: USER_SEARCHER, isLocked: false, lastUsedType: 'NO_INFORMATION',
    lastUsedAt: null, screensCount: null, contextsCount: 1, description: null, clauseNames: [],
  };
  /** The fixture with the field added and the decoy filter's JQL replaced, its references read by the crawl's reader. */
  function snapshot(jql: string): Snapshot {
    const s = fs();
    s.fields = [...s.fields, WATCHER];
    s.filters = s.filters.map((f) => (f.id === QFILTER.decoy ? { ...f, name: 'My open items', jql, sharedProjectIds: [] } : f));
    s.jqlFieldRefs = s.jqlFieldRefs.filter((r) => !(r.sourceKind === 'filter' && r.sourceId === QFILTER.decoy));
    for (const r of findJqlFieldRefs(jql, s.fields, s.systemFields)) {
      s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: QFILTER.decoy, subId: null, fieldId: r.fieldId, form: r.form, asWritten: r.asWritten, place: r.place });
    }
    return s;
  }

  it('answers to no JQL name, and `watcher = currentUser()` is no reference to it', () => {
    const s = snapshot('watcher = currentUser() AND resolution is EMPTY');
    expect(jqlNamesOf(buildIndex(s), WATCHER)).toEqual([]);
    expect(s.jqlFieldRefs.filter((r) => r.fieldId === WATCHER.id)).toEqual([]);
  });

  it('its delete report does not list the saved filter "My open items"', () => {
    const s = snapshot('watcher = currentUser() AND resolution is EMPTY');
    const items = impactOf(s, WATCHER.id, { kind: 'delete' }).groups.flatMap((g) => g.items);
    expect(items.find((i) => i.objectId === QFILTER.decoy)).toBeUndefined();
  });
});
