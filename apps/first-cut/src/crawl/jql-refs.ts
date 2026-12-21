// Pure: finds the custom fields a JQL text refers to, by clause name (form NAME) or by cf[NNNNN]/customfield_NNNNN,
// quoted or not (form ID), in field position only (clause starts and the ORDER BY list). Calls nothing, writes nothing.
//
// Tokeniser: quoted strings (single or double; backslash escapes \n \r \t \uXXXX and \<any> for the character itself),
// cf[NNNNN], operators, parentheses, commas, words. One pass over the text: the cf[] regex is sticky, so no slicing.
// Words read Jira's escapes too (`Customer\ impact`, `Customer\u0020impact`): a word's `value` is the unescaped text,
// and every name or value match uses it; `raw` is kept as written.
// Field position: the first token of a clause (query start, after a grouping `(`, after AND/OR/NOT and their symbol
// forms) and every entry of the ORDER BY list. Parentheses that open after an operator (IN lists) or after a function
// name hold values, never fields, so `summary ~ "Severity"` and `labels in ("Severity")` are not references.
// Also here: findJqlFilterInclusions (saved-filter clauses `filter = X` and their aliases, which are never field
// references; filter-inclusions.ts follows them), jqlHasOrderBy, and jqlProjectSet (the projects a JQL is guaranteed to
// stay within, for a board's project set).

export interface JqlNamedField {
  id: string;
  name: string;
  clauseNames: readonly string[];
  /** a custom field's JQL searcher (field/search searcherKey); null or absent: none known (see displayNameClauses) */
  searcherKey?: string | null;
}

export interface JqlRefFound {
  fieldId: string;
  form: 'NAME' | 'ID';
  asWritten: string;
  place: 'where' | 'orderBy';
  /** set when Jira itself has to resolve the written name (it belongs to several custom fields) */
  note?: string;
}

/**
 * `start`/`end`: the token's offsets in the JQL text (end exclusive). `base`, on a word or a quoted string: the name
 * before a bracketed key Jira reads as `name[key]` (`Severity[Dropdown]`, `Severity [ "Dropdown" ]`,
 * `"Customer impact"[x]`, `agentSessions["agent"]`); `value` is then `<name>[<key>]`, the key unquoted.
 */
type Token = { start: number; end: number } & (
  | { kind: 'string'; raw: string; value: string; base?: string }
  /** numericId: the digits with leading zeros removed (Jira reads `cf[010114]` as cf[10114]); zeroPadded: they had some */
  | { kind: 'cf'; raw: string; numericId: string; zeroPadded: boolean }
  /** value: the word with Jira's escapes applied (`Customer\ impact` -> `Customer impact`); lower: value lower-cased */
  | { kind: 'word'; raw: string; value: string; lower: string; base?: string }
  | { kind: 'op'; raw: string }
  | { kind: 'lparen' | 'rparen' | 'comma'; raw: string }
);

const KEYWORDS = new Set([
  'and', 'or', 'not', 'in', 'is', 'was', 'changed', 'empty', 'null', 'order', 'by', 'asc', 'desc',
  'from', 'to', 'on', 'during', 'before', 'after', 'cf',
]);
const CONNECTIVES = new Set(['and', 'or', '&&', '||', '&', '|']);
const NEGATIONS = new Set(['not', '!']);

const CF_RE = /cf\s*\[\s*(\d+)\s*\]/iy;
/**
 * A quoted `"cf[10114]"` (or `'CF[10114]'`), which Jira reads as the field in WHERE and in ORDER BY. Strict jql/parse on
 * the test site accepts only this exact text: `"cf[ 10114 ]"`, `"cf [10114]"` and `" cf[10114] "` answer "Field ... does not
 * exist" (unquoted, `cf [ 10114 ]` is accepted, which CF_RE covers).
 */
const CF_QUOTED_RE = /^cf\[(\d+)\]$/i;
const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t' };

/** The escape at jql[j] (a backslash): the character it stands for and how many characters it spans. */
function readEscape(jql: string, j: number): { value: string; length: number } {
  const c = jql[j + 1] ?? '';
  if (c === 'u' && /^[0-9a-fA-F]{4}$/.test(jql.slice(j + 2, j + 6))) return { value: String.fromCharCode(parseInt(jql.slice(j + 2, j + 6), 16)), length: 6 };
  return { value: ESCAPES[c] ?? c, length: 2 };
}
/**
 * True when jql[j] (a backslash) starts an escape Jira accepts outside quotes. Strict jql/parse on the test site (21 Dec 2026)
 * lists them: \' \" \t \n \r \\ '\ ' and \uXXXX, and resolves `Customer\ impact`, `Customer\u0020impact` and
 * `ORDER BY Target\ release\ date` to the fields (search/jql returns the same issues as the quoted name). Any other
 * escape (`Severity\= x`) is refused by Jira as illegal, so the backslash is then kept as written.
 */
function isWordEscape(jql: string, j: number): boolean {
  const c = jql[j + 1] ?? '';
  if (c === 'u') return /^[0-9a-fA-F]{4}$/.test(jql.slice(j + 2, j + 6));
  return c !== '' && `'"tnr\\ `.includes(c);
}
const OPS = ['!=', '!~', '<=', '>=', '~', '=', '<', '>', '&&', '||', '&', '|', '!'];
const WORD_BREAK = /[\s()=!~<>,"'&|]/;
const KEY_BREAK = /[\s()=!~<>,"'&|[\]]/;

/** The word characters from jql[j] on, up to a `stop` character, with Jira's escapes applied: their text and end. */
function readWordChars(jql: string, j: number, stop: RegExp = WORD_BREAK): { value: string; end: number } {
  let value = '';
  while (j < jql.length) {
    if (jql[j] === '\\' && isWordEscape(jql, j)) {
      const esc = readEscape(jql, j);
      value += esc.value;
      j += esc.length;
      continue;
    }
    if (stop.test(jql[j] ?? '')) break;
    value += jql[j];
    j += 1;
  }
  return { value, end: j };
}

/** The quoted string whose opening quote is jql[i]: its text (escapes applied), its end, and whether it was closed. */
function readQuoted(jql: string, i: number): { value: string; end: number; closed: boolean } {
  const q = jql[i];
  let j = i + 1;
  let value = '';
  while (j < jql.length && jql[j] !== q) {
    if (jql[j] === '\\' && j + 1 < jql.length) {
      const esc = readEscape(jql, j);
      value += esc.value;
      j += esc.length;
    } else {
      value += jql[j];
      j += 1;
    }
  }
  return { value, end: Math.min(j + 1, jql.length), closed: j < jql.length };
}

/**
 * A bracketed key from jql[j] on: optional whitespace, `[`, a bare or quoted key with optional whitespace around it,
 * `]`; null when the text there is not one. The key comes back as Jira reads it: strict jql/parse on the test site (21 Dec 2026)
 * gives the field name 'Severity[Dropdown]' for `Severity [Dropdown]`, `Severity[ Dropdown ]`, `Severity["Dropdown"]`
 * and `Severity\t[\nDropdown\n]`, and 'Severity[ Dropdown]' for `Severity[" Dropdown"]` (inside quotes the spaces
 * stay). `Severity[]` is refused ("Expecting a property id").
 */
function readBracketKey(jql: string, j: number): { key: string; end: number } | null {
  let k = j;
  while (k < jql.length && /\s/.test(jql[k] ?? '')) k += 1;
  if (jql[k] !== '[') return null;
  k += 1;
  while (k < jql.length && /\s/.test(jql[k] ?? '')) k += 1;
  let key: string;
  if (jql[k] === '"' || jql[k] === "'") {
    const s = readQuoted(jql, k);
    if (!s.closed) return null;
    key = s.value;
    k = s.end;
  } else {
    const w = readWordChars(jql, k, KEY_BREAK);
    if (w.end === k) return null;
    key = w.value;
    k = w.end;
  }
  while (k < jql.length && /\s/.test(jql[k] ?? '')) k += 1;
  if (jql[k] !== ']') return null;
  return { key, end: k + 1 };
}

/**
 * The bracketed key (and any path after it, `[Foo].bar`) that follows a name ending at jql[j]: the text it adds to the
 * name's value and where it ends; null when none follows. Jira reads `name [key]`, `name[ key ]` and `name["key"]` as
 * `name[key]`, so these are one token with the name.
 */
function readKeyAfterName(jql: string, j: number): { suffix: string; end: number } | null {
  const k = readBracketKey(jql, j);
  if (k === null) return null;
  const path = readWordChars(jql, k.end);
  return { suffix: `[${k.key}]${path.value}`, end: path.end };
}

export function tokeniseJql(jql: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;
  while (i < jql.length) {
    const ch = jql[i] ?? '';
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      const s = readQuoted(jql, i);
      const key = s.closed ? readKeyAfterName(jql, s.end) : null;
      if (key) {
        tokens.push({ kind: 'string', raw: jql.slice(i, key.end), value: s.value + key.suffix, base: s.value, start: i, end: key.end });
        i = key.end;
      } else {
        tokens.push({ kind: 'string', raw: jql.slice(i, s.end), value: s.value, start: i, end: s.end });
        i = s.end;
      }
      continue;
    }
    CF_RE.lastIndex = i;
    const cf = CF_RE.exec(jql);
    if (cf) {
      const digits = cf[1] ?? '';
      const numericId = digits.replace(/^0+(?=\d)/, '');
      // `cf[10114] [Dropdown]`: strict jql/parse reads it as cf[10114][Dropdown], the same 3 issues as cf[10114]
      const end = readKeyAfterName(jql, i + cf[0].length)?.end ?? i + cf[0].length;
      tokens.push({ kind: 'cf', raw: jql.slice(i, end), numericId, zeroPadded: numericId !== digits, start: i, end });
      i = end;
      continue;
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', raw: ch, start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', raw: ch, start: i, end: i + 1 });
      i += 1;
      continue;
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', raw: ch, start: i, end: i + 1 });
      i += 1;
      continue;
    }
    const op = OPS.find((o) => jql.startsWith(o, i));
    if (op) {
      tokens.push({ kind: 'op', raw: op, start: i, end: i + op.length });
      i += op.length;
      continue;
    }
    const w = readWordChars(jql, i);
    let j = w.end;
    let value = w.value;
    let base: string | undefined;
    if (j === i) {
      // an unexpected character: keep moving
      j = i + 1;
      value = jql.slice(i, j);
    } else {
      const open = value.indexOf('[');
      if (open === -1) {
        // `Severity [Dropdown]`, `agentSessions [ agent ]`
        const key = KEYWORDS.has(value.toLowerCase()) ? null : readKeyAfterName(jql, j);
        if (key) {
          base = value;
          value += key.suffix;
          j = key.end;
        }
      } else if (open > 0 && open === value.length - 1 && jql[j - 1] === '[') {
        // `agentSessions["agent"]`, `Severity[ Dropdown ]`: the word stopped inside the brackets
        const name = value.slice(0, -1);
        const key = KEYWORDS.has(name.toLowerCase()) ? null : readKeyAfterName(jql, j - 1);
        if (key) {
          base = name;
          value = name + key.suffix;
          j = key.end;
        }
      } else if (open > 0 && value.indexOf(']', open) > open + 1) {
        // `Severity[Dropdown]`, `Severity[Foo].bar`: written as one word
        base = value.slice(0, open);
      }
    }
    const raw = jql.slice(i, j);
    tokens.push(base === undefined ? { kind: 'word', raw, value, lower: value.toLowerCase(), start: i, end: j } : { kind: 'word', raw, value, lower: value.toLowerCase(), base, start: i, end: j });
    i = j;
  }
  return tokens;
}

/**
 * The names a field-position token can stand for, as Jira resolves them, lower-cased: the whole name, then for a
 * bracketed `name[key]` the name alone. Jira resolves `<name>[<any key>]` to the field `<name>` and ignores the key
 * (the test site, 21 Dec 2026: `Severity[Foo] = "S1 Critical"` and `Severity[Foo].bar = ...` count 3 issues like `Severity =`,
 * `Severity[Foo] = "No such option"` answers "The option ... for field 'Severity' does not exist", `assignee[foo] is
 * EMPTY` counts 23 like `assignee is EMPTY`, `filter[foo] = 10052` counts 3 like `filter = 10052`).
 */
export function jqlClauseNames(tok: Token): string[] {
  if (tok.kind !== 'word' && tok.kind !== 'string') return [];
  const whole = written(tok.value);
  return tok.base === undefined ? [whole] : [whole, written(tok.base)];
}

interface NameIndex {
  /** lower-cased name -> custom field ids that answer to it */
  custom: Map<string, string[]>;
  /** the custom fields indexed under their display name because Jira gave the app no clause names (displayNameClauses) */
  byDisplayName: Set<string>;
  /** lower-cased JQL clause names of system fields (`project`, `status`, ...): Jira always reads these as the system field */
  systemClauses: Set<string>;
  /** lower-cased display names of system fields that are not also clause names (`Fix versions`, ...) */
  systemNames: Set<string>;
  /** lower-cased clause names each custom field itself lists (empty when Jira gave none) */
  ownClauses: Map<string, Set<string>>;
}

/** An indexed name from Jira (GET /field clause names, system field names): trimmed and lower-cased. */
const norm = (n: string) => n.trim().toLowerCase();
/**
 * A name as the JQL text writes it, lower-cased but not trimmed: Jira does not trim a written field name. Strict
 * jql/parse on the test site (21 Dec 2026) answers "Field 'Severity ' does not exist" for `"Severity " = x` and
 * `Severity\u0020 = x`, and the same for ' Severity', 'customfield_10114 ', 'cf[10114] ', 'filter ' and 'project '.
 */
const written = (n: string) => n.toLowerCase();

/** A name that is a cf[N] or customfield_N spelling (matched by id, never indexed as a name). */
const isIdShaped = (key: string) => /^cf\s*\[/.test(key) || /^customfield_\d+$/.test(key);

/**
 * The custom fields JQL is expected to name by their display name although the snapshot holds no clause names for
 * them: field id -> the display name, trimmed and lower-cased. GET /rest/api/3/field (where clause names come from)
 * lists a field only when it is used in a project the caller can browse (Jira's OpenAPI text for that call), so a field
 * used only in projects where the app lacks Browse Projects comes with no clause names, while a user who can browse
 * those projects can still write `"Release train" = Q1` in a saved filter the app reads. Such a field still has a JQL
 * searcher in field/search. A field that GET /field lists with no clause names has none (read-only probe on the test
 * site, 21 Dec 2026: Responders, Status pages and Work item created forms are listed with clauseNames [] and searcherKey
 * null, and strict jql/parse answers "Field 'Responders' does not exist ..."), so a field with no searcher is left out.
 * So is a field whose display name a system field (its clause or display name), `project`, a saved-filter clause or
 * another custom field's clause name answers to, or that is one of JQL's own clauses GET /field does not list
 * (JQL_OWN_CLAUSES: `text`, `watcher`, `voter`, ...): Jira reads that name as the other one (the same exclusions as
 * jql-redact.ts jqlUserFieldsOf, which also matches a user field by display name). The display name is the name Jira
 * gives a searchable custom field as a clause name; its `<name>[<type>]` alias is matched through the bracketed-key
 * rule (jqlClauseNames), and cf[N] / customfield_N are matched by id as for every field.
 */
export function displayNameClauses(fields: readonly JqlNamedField[], systemFields: readonly JqlNamedField[]): Map<string, string> {
  const taken = new Set<string>(['project', ...FILTER_CLAUSES]);
  for (const f of systemFields) for (const n of [f.name, ...f.clauseNames]) taken.add(norm(n));
  for (const f of fields) for (const n of f.clauseNames) taken.add(norm(n));
  const out = new Map<string, string>();
  for (const f of fields) {
    if (f.clauseNames.length > 0 || typeof f.searcherKey !== 'string' || f.searcherKey.trim() === '') continue;
    const key = norm(f.name);
    if (key === '' || isIdShaped(key) || taken.has(key) || isJqlOwnClause(key)) continue;
    out.set(f.id, key);
  }
  return out;
}

/**
 * JQL's own clause names that GET /rest/api/3/field gives as no field's name or clause name, lower-cased. Jira reads
 * such a name as its own clause (text search, watcher, voter, issue links, worklogs, entity properties, ...), so a
 * custom field whose display name is one of them is never matched by that name (displayNameClauses, and
 * jql-redact.ts jqlUserFieldsOf). Read-only probe on the test site, 21 Dec 2026: GET /rest/api/3/jql/autocompletedata
 * lists 211 clauses, 98 of them not in GET /field; these are those 98 less the four saved-filter clauses
 * (FILTER_CLAUSES), the `agentSessions[...]` and `development[...]` keyed forms (their base names are listed custom
 * fields' clause names), one custom field GET /field leaves out, and the eight entity property clauses
 * (`issue.property`, `watcher.property`, ...), which isJqlOwnClause matches as any name ending in `.property`. Strict
 * jql/parse accepts each as a clause. The issue link clauses (`issueBlocks`, `workItemIsCausedBy`, ...) are those of
 * Jira's default link types.
 */
export const JQL_OWN_CLAUSES: ReadonlySet<string> = new Set(
  [
    'text', 'textFields', 'watcher', 'voter', 'worklogAuthor', 'worklogComment', 'worklogDate',
    'issueLinkType', 'workItemLinkType', 'linkedIssue', 'linkedWorkItem',
    'issueBlocks', 'issueIsBlockedBy', 'issueCauses', 'issueIsCausedBy', 'issueClones', 'issueIsClonedBy',
    'issueDuplicates', 'issueIsDuplicatedBy', 'issueRelatesTo',
    'workItemBlocks', 'workItemIsBlockedBy', 'workItemCauses', 'workItemIsCausedBy', 'workItemClones',
    'workItemIsClonedBy', 'workItemDuplicates', 'workItemIsDuplicatedBy', 'workItemRelatesTo',
    'parentProject', 'parentEpic', 'projectType', 'spaceType', 'hierarchyLevel', 'issueFormsVersion',
    'atlasGoalKeys', 'atlasGoalStatuses', 'atlasProjectKey', 'atlasProjectStatus',
    'buildName', 'buildState', 'deploymentEnvironmentName', 'deploymentEnvironmentType', 'deploymentName', 'deploymentState',
    'flagDisabledRollout', 'flagEnabled', 'flagEnabledRollout', 'flagKey', 'flagName',
    'codingLoopId', 'codingLoopState',
    'journeyId', 'journeyParentOfTypeId', 'journeyTypeId', 'journeyTypeVersion', 'journeyWorkItemId',
    'change-control-type', 'change-gating-type', 'channel-identifier', 'channel-name',
    'request-channel-type', 'request-last-activity-time', 'sd-kb-shared',
    'jsd-linked-incident-ids', 'jsm-new-issue', 'jsm-primary-incident-issue-id', 'jsm-system-incident-id',
    'a4j-incident-creation-deduplication-alias',
  ].map((n) => n.toLowerCase()),
);

/** Whether a lower-cased, trimmed name is one of JQL's own clauses that GET /field does not list (JQL_OWN_CLAUSES). */
export function isJqlOwnClause(key: string): boolean {
  return JQL_OWN_CLAUSES.has(key) || key.endsWith('.property');
}

/** The note on a reference matched by display name (displayNameClauses). */
export const BY_DISPLAY_NAME_NOTE =
  'GET /rest/api/3/field gave the app no JQL names for this field (it lists only fields used in a project the app can browse), so it was matched by its display name';

/**
 * A custom field is indexed under its JQL clause names (from GET /rest/api/3/field), which are exactly the names Jira's
 * JQL accepts for it; the display name from field/search can differ (customfield_10042 is "Project" there, but its
 * clause names are cf[10042] and Project[AtlassianProject], and only the whole quoted `"Project[AtlassianProject]"`
 * reaches it: with the bracket outside the quotes, `Project[AtlassianProject]` or `"Project"[AtlassianProject]`, Jira
 * reads it as the system clause `project`, refsOf). A field with no clause names is indexed under its display
 * name when displayNameClauses gives it one (a field GET /field leaves out for the app), and otherwise not at all: Jira
 * gives no clause names to a listed field JQL cannot search (on the test site Responders, Status pages), so a name
 * that only such a field has names nothing Jira can resolve. A field GET /field leaves out because no project uses it
 * (on the test site Design, in no field scheme; strict jql/parse answers "Field 'Design' does not exist ...") is
 * indexed by display name too: JQL that writes that name means no other field, as its cf[N] form, already a
 * reference, means no other field, and both forms match the same (no issue for `is EMPTY` [P3]), so the field's own
 * reports list both. The engine does not count that display name as a name the field answers to when it asks which
 * field a name will mean after a rename (src/impact/jql-scope.ts jqlNamesOf, fieldsUnknownToJql): Jira does not know
 * the field in JQL.
 */
function indexNames(fields: readonly JqlNamedField[], systemFields: readonly JqlNamedField[]): NameIndex {
  const custom = new Map<string, string[]>();
  const ownClauses = new Map<string, Set<string>>();
  const add = (key: string, id: string) => {
    const ids = custom.get(key) ?? [];
    if (!ids.includes(id)) ids.push(id);
    custom.set(key, ids);
  };
  for (const f of fields) {
    ownClauses.set(f.id, new Set(f.clauseNames.map(norm)));
    for (const n of f.clauseNames) {
      const key = norm(n);
      if (key === '' || isIdShaped(key)) continue;
      add(key, f.id);
    }
  }
  const byDisplayName = new Set<string>();
  for (const [id, key] of displayNameClauses(fields, systemFields)) {
    add(key, id);
    byDisplayName.add(id);
  }
  const systemClauses = new Set<string>();
  const systemNames = new Set<string>();
  for (const f of systemFields) for (const n of f.clauseNames) systemClauses.add(norm(n));
  for (const f of systemFields) {
    const key = norm(f.name);
    if (key !== '' && !systemClauses.has(key)) systemNames.add(key);
  }
  return { custom, byDisplayName, systemClauses, systemNames, ownClauses };
}

/**
 * The references a field-position token makes; empty when it names nothing custom. A written name that is a system
 * field's clause name is never a custom-field reference (Jira resolves the clash to the system field). One that is only
 * a system field's display name counts for a custom field only when it is one of that field's own clause names.
 */
function refsOf(tok: Token, place: 'where' | 'orderBy', idx: NameIndex): JqlRefFound[] {
  if (tok.kind === 'cf') {
    // Jira refuses to sort by a zero-padded cf[] (strict jql/parse on the test site: "Not able to sort using field
    // 'cf[010114]'."), so in ORDER BY it names no field; in a where clause it is the field (same 3 issues as cf[10114]).
    if (tok.zeroPadded && place === 'orderBy') return [];
    return [{ fieldId: `customfield_${tok.numericId}`, form: 'ID', asWritten: tok.raw, place }];
  }
  if (tok.kind !== 'string' && tok.kind !== 'word') return [];
  // a `name[key]` whose bracket is outside any quotes (`Project[AtlassianProject]`, `"Project"[AtlassianProject]`) and
  // whose name is a system clause (or the saved-filter clause) is that clause, even when a custom field lists the whole
  // bracketed name: custom field "Project" lists `Project[AtlassianProject]`, yet `Project[AtlassianProject] = PAPI`
  // counts PAPI's issues as `project = PAPI`, and `"Project"[AtlassianProject] = APPS` counts APPS's 12 issues and
  // `... is not EMPTY` every issue; only the whole quoted `"Project[AtlassianProject]"` (base undefined) reaches the
  // custom field (read-only probes on the test site, 22 Dec 2026; src/impact/jql-scope.ts headNames)
  if (tok.base !== undefined) {
    const base = written(tok.base);
    if (idx.systemClauses.has(base) || FILTER_CLAUSES.has(base)) return [];
  }
  const whole = refsOfName(tok.value, tok.kind === 'string' && tok.base === undefined, true, tok.raw, place, idx);
  if (whole.length > 0 || tok.base === undefined) return whole;
  // `Severity[Foo]`, `"Customer impact" [ "Dropdown" ]`: Jira resolves the name and ignores the key (jqlClauseNames).
  // Not `customfield_10114[Foo]`: the test site counts 0 issues for `customfield_10114[Foo] = "S1 Critical"`, 3 without [Foo].
  // A quoted `"cf[10114]"[x]` counts 3.
  return refsOfName(tok.base, tok.kind === 'string', false, tok.raw, place, idx);
}

/** The references a written name makes (see refsOf); `quoted`: it was a quoted string; `idForm`: customfield_N counts. */
function refsOfName(text: string, quoted: boolean, idForm: boolean, asWritten: string, place: 'where' | 'orderBy', idx: NameIndex): JqlRefFound[] {
  const quotedCf = quoted ? CF_QUOTED_RE.exec(text) : null;
  if (quotedCf) return [{ fieldId: `customfield_${quotedCf[1]}`, form: 'ID', asWritten, place }];
  const m = idForm ? /^customfield_(\d+)$/i.exec(text) : null;
  if (m) return [{ fieldId: `customfield_${m[1]}`, form: 'ID', asWritten, place }];
  const key = written(text);
  if (idx.systemClauses.has(key) || FILTER_CLAUSES.has(key)) return [];
  let ids = idx.custom.get(key);
  if (!ids) return [];
  if (idx.systemNames.has(key)) ids = ids.filter((id) => idx.ownClauses.get(id)?.has(key) === true);
  if (ids.length === 0) return [];
  const shared = ids.length > 1 ? `the name belongs to ${ids.length} custom fields; Jira resolves which one the query means` : null;
  return ids.map((fieldId) => {
    const notes = [shared, idx.byDisplayName.has(fieldId) ? BY_DISPLAY_NAME_NOTE : null].filter((n): n is string => n !== null);
    return notes.length > 0 ? { fieldId, form: 'NAME', asWritten, place, note: notes.join('; ') } : { fieldId, form: 'NAME', asWritten, place };
  });
}


/**
 * Jira's saved-filter clause and its aliases, lower-cased: `filter = 10052` (or `request`, `savedFilter`, `searchRequest`)
 * runs saved filter 10052's query inside this one. Strict jql/parse on the test site accepts all four, quoted or not, with
 * `=`, `!=`, `in` and `not in`, the value an id or a name in any letter case (20 Dec 2026). Never a custom field.
 */
export const FILTER_CLAUSES: ReadonlySet<string> = new Set(['filter', 'request', 'savedfilter', 'searchrequest']);

const isOr = (t: Token | undefined) => (t?.kind === 'word' && t.lower === 'or') || (t?.kind === 'op' && (t.raw === '||' || t.raw === '|'));
const isAnd = (t: Token | undefined) => (t?.kind === 'word' && t.lower === 'and') || (t?.kind === 'op' && (t.raw === '&&' || t.raw === '&'));

/**
 * Calls `onField` for every token in field position: the first token of a clause (query start, after a grouping `(`,
 * after AND/OR/NOT and their symbol forms) and every entry of the ORDER BY list.
 */
function walkFieldPositions(tokens: readonly Token[], onField: (tok: Token, i: number, place: 'where' | 'orderBy') => void): void {
  // paren stack: 'group' parens may start a clause inside; 'value' parens (IN lists, function arguments) never do
  const stack: ('group' | 'value')[] = [];
  let expectField = true;
  let place: 'where' | 'orderBy' = 'where';

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    const next = tokens[i + 1];

    if (place === 'orderBy') {
      if (tok.kind === 'word' && (tok.lower === 'asc' || tok.lower === 'desc')) continue;
      if (tok.kind === 'comma') continue;
      if (tok.kind === 'word' && KEYWORDS.has(tok.lower)) continue;
      onField(tok, i, 'orderBy');
      continue;
    }

    if (tok.kind === 'word' && tok.lower === 'order' && next?.kind === 'word' && next.lower === 'by' && stack.length === 0) {
      place = 'orderBy';
      i += 1;
      continue;
    }
    if (tok.kind === 'lparen') {
      stack.push(expectField ? 'group' : 'value');
      continue;
    }
    if (tok.kind === 'rparen') {
      stack.pop();
      expectField = false;
      continue;
    }
    if (stack[stack.length - 1] === 'value') continue;
    if (tok.kind === 'op' && CONNECTIVES.has(tok.raw)) {
      expectField = true;
      continue;
    }
    if (tok.kind === 'op' && NEGATIONS.has(tok.raw)) continue; // `!` keeps whatever position we are in
    if (tok.kind === 'word' && CONNECTIVES.has(tok.lower)) {
      expectField = true;
      continue;
    }
    if (tok.kind === 'word' && NEGATIONS.has(tok.lower)) continue; // NOT as clause prefix keeps field position
    if (!expectField) continue;
    if (tok.kind === 'word' && KEYWORDS.has(tok.lower)) continue;
    if (tok.kind === 'op' || tok.kind === 'comma') continue;
    onField(tok, i, 'where');
    expectField = false;
  }
}

/** The tokens in field position (see walkFieldPositions): token index -> where / orderBy. */
export function jqlFieldPositions(tokens: readonly Token[]): Map<number, 'where' | 'orderBy'> {
  const at = new Map<number, 'where' | 'orderBy'>();
  walkFieldPositions(tokens, (_tok, i, place) => at.set(i, place));
  return at;
}

export type JqlToken = Token;

/**
 * One row per field and place (where / orderBy). A by-name reference wins over a cf[N] one for the same field and place,
 * whichever comes first: the impact engine decides from the stored rows, and by name is the form a rename or a delete
 * hurts most (README "Verdict table": the worst reference decides). Strict jql/parse on the test site accepts
 * `cf[10114] is not EMPTY AND Severity = "S1 Critical"` and reports both clauses. Otherwise the first spelling is kept.
 */
export function findJqlFieldRefs(jql: string, fields: readonly JqlNamedField[], systemFields: readonly JqlNamedField[]): JqlRefFound[] {
  return findJqlFieldRefsWith(jql, jqlRefIndex(fields, systemFields));
}

/**
 * The field-name index findJqlFieldRefsWith reads, built from the fields once (see indexNames). Building it costs time in
 * proportion to the number of fields (a set per custom field, plus a displayNameClauses pass), so a caller that reads
 * many JQL texts against the same fields (every saved filter, every quick filter of every board) builds it once and
 * passes it to each call; the cost of one call is then that of tokenising its own JQL. The index is read-only.
 */
export type JqlRefIndex = Readonly<NameIndex>;

/** Builds the index of findJqlFieldRefsWith from the custom fields and the system fields. */
export function jqlRefIndex(fields: readonly JqlNamedField[], systemFields: readonly JqlNamedField[]): JqlRefIndex {
  return indexNames(fields, systemFields);
}

/** findJqlFieldRefs with an index built once by jqlRefIndex: the same rows for the same fields. */
export function findJqlFieldRefsWith(jql: string, idx: JqlRefIndex): JqlRefFound[] {
  const found: JqlRefFound[] = [];
  const at = new Map<string, number>();
  walkFieldPositions(tokeniseJql(jql), (tok, _i, place) => {
    for (const r of refsOf(tok, place, idx)) {
      const k = `${r.fieldId}|${r.place}`;
      const i = at.get(k);
      if (i === undefined) {
        at.set(k, found.length);
        found.push(r);
      } else if (r.form === 'NAME' && found[i]?.form === 'ID') {
        found[i] = r;
      }
    }
  });
  return found;
}

/** A saved-filter clause in a JQL text: `filter = 10052`, `savedFilter in (10052, "Open S1 incidents")`. */
export interface JqlFilterInclusion {
  /** the clause exactly as written, from the clause name to its last value */
  asWritten: string;
  /** the filter ids or names it names, quotes removed */
  values: string[];
}

/** The literal value a token stands for (a word or a quoted string), or null (keywords such as EMPTY, operators). */
function literalOf(t: Token | undefined, after: Token | undefined): string | null {
  if (t?.kind === 'string') return t.value;
  if (t?.kind === 'word' && !KEYWORDS.has(t.lower) && after?.kind !== 'lparen') return t.value;
  return null;
}

/**
 * The saved-filter clauses of a JQL text (where clause only: Jira refuses `ORDER BY filter`, "Field 'filter' does not
 * support sorting."). Negated forms (`!=`, `not in`, `NOT filter = X`) are included: their result still follows the
 * named filter's query.
 */
export function findJqlFilterInclusions(jql: string): JqlFilterInclusion[] {
  const tokens = tokeniseJql(jql);
  const out: JqlFilterInclusion[] = [];
  walkFieldPositions(tokens, (tok, i, place) => {
    if (place !== 'where') return;
    // `filter[foo] = 10052` runs filter 10052 too (jqlClauseNames)
    if (!jqlClauseNames(tok).some((n) => FILTER_CLAUSES.has(n))) return;
    let j = i + 1;
    const op = tokens[j];
    const op2 = tokens[j + 1];
    if (op?.kind === 'op' && (op.raw === '=' || op.raw === '!=')) j += 1;
    else if (op?.kind === 'word' && op.lower === 'in') j += 1;
    else if (op?.kind === 'word' && op.lower === 'not' && op2?.kind === 'word' && op2.lower === 'in') j += 2;
    else return;
    const values: string[] = [];
    let last: Token | undefined;
    const first = tokens[j];
    if (first?.kind === 'lparen') {
      let k = j + 1;
      for (; k < tokens.length; k++) {
        const t = tokens[k];
        if (!t || t.kind === 'rparen') break;
        if (t.kind === 'comma') continue;
        const v = literalOf(t, tokens[k + 1]);
        if (v !== null) values.push(v);
      }
      last = tokens[k] ?? tokens[k - 1];
    } else {
      const v = literalOf(first, tokens[j + 1]);
      if (v === null) return;
      values.push(v);
      last = first;
    }
    if (!last || values.length === 0) return;
    out.push({ asWritten: jql.slice(tok.start, last.end), values });
  });
  return out;
}

/** True when the JQL has its own ORDER BY (outside any parentheses). */
export function jqlHasOrderBy(jql: string): boolean {
  const tokens = tokeniseJql(jql);
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const next = tokens[i + 1];
    if (t?.kind === 'lparen') depth += 1;
    else if (t?.kind === 'rparen') depth = Math.max(0, depth - 1);
    else if (depth === 0 && t?.kind === 'word' && t.lower === 'order' && next?.kind === 'word' && next.lower === 'by') return true;
  }
  return false;
}

/** The index of the parenthesis that closes the one at `open`, or -1. */
function closingParen(tokens: readonly Token[], open: number, end: number): number {
  let depth = 0;
  for (let k = open; k < end; k++) {
    const t = tokens[k];
    if (t?.kind === 'lparen') depth += 1;
    else if (t?.kind === 'rparen') {
      depth -= 1;
      if (depth === 0) return k;
    }
  }
  return -1;
}

/** Splits tokens[a, b) at the depth-0 tokens `at` accepts. */
function splitTop(tokens: readonly Token[], a: number, b: number, at: (t: Token | undefined) => boolean): [number, number][] {
  const parts: [number, number][] = [];
  let depth = 0;
  let from = a;
  for (let k = a; k < b; k++) {
    const t = tokens[k];
    if (t?.kind === 'lparen') depth += 1;
    else if (t?.kind === 'rparen') depth -= 1;
    else if (depth === 0 && at(t)) {
      parts.push([from, k]);
      from = k + 1;
    }
  }
  parts.push([from, b]);
  return parts;
}

/** The literal values of a positive `<clause> = X` or `<clause> in (X, Y)` over tokens[a, b), with its head token; else null. */
function positiveClause(tokens: readonly Token[], a: number, b: number): { head: Token; values: string[] } | null {
  const head = tokens[a];
  if (head === undefined || (head.kind !== 'string' && head.kind !== 'word')) return null;
  const op = tokens[a + 1];
  const values: string[] = [];
  if (op?.kind === 'op' && op.raw === '=' && b === a + 3) {
    const v = literalOf(tokens[a + 2], undefined);
    if (v === null) return null;
    values.push(v);
  } else if (op?.kind === 'word' && op.lower === 'in' && tokens[a + 2]?.kind === 'lparen' && closingParen(tokens, a + 2, b) === b - 1) {
    for (let k = a + 3; k < b - 1; k++) {
      const t = tokens[k];
      if (t?.kind === 'comma') continue;
      const v = literalOf(t, tokens[k + 1]);
      if (v === null) return null; // a function such as projectsWhereUserHasRole(): the set is not known
      values.push(v);
    }
  } else return null;
  return values.length > 0 ? { head, values } : null;
}

/**
 * How jqlProjectSet reads a clause head. `project`: the lower-cased names Jira reads as the system project clause,
 * `project` and the system project field's clause names from GET /rest/api/3/field (["project","spaceJira"] on the
 * test site: strict jql/parse accepts `spaceJira in (APPS, ITS)` and it counts the same issues as `project in (APPS,
 * ITS)`, read-only probe, 21 Dec 2026).
 */
export interface JqlClauseHeads {
  project: ReadonlySet<string>;
}

/** Only the literal `project` clause: what jqlProjectSet uses when given no heads. */
export const PLAIN_CLAUSE_HEADS: JqlClauseHeads = { project: new Set(['project']) };

/**
 * The clause heads of a site, read as the impact engine reads them (src/impact/jql-scope.ts jqlProjectScope and
 * headIs): `project` plus the system field `project`'s clause names.
 */
export function jqlClauseHeadsOf(systemFields: readonly JqlNamedField[]): JqlClauseHeads {
  const project = new Set<string>(['project']);
  for (const s of systemFields) if (s.id === 'project') for (const n of s.clauseNames) if (norm(n) !== '') project.add(norm(n));
  return { project };
}

/**
 * Whether a clause head resolves to one of `names` (lower-cased): by its whole name, or, for a bracketed `name[key]`, by
 * the name alone (jqlClauseNames: Jira ignores the key, so `project[x] = APPS` counts the issues of `project = APPS` and
 * `filter[x] = 10052` those of `filter = 10052`, read-only probe on the test site, 21 Dec 2026). That holds whenever the
 * bracket is outside the quotes, even when a custom field answers to the whole bracketed name: `Project[AtlassianProject]
 * = PAPI` counted PAPI's issues and `"Project"[AtlassianProject] = APPS` APPS's (read-only probes on the test site, 22 Dec
 * 2026), though custom field "Project" lists `Project[AtlassianProject]` among its clause names. Only the whole quoted
 * `"Project[AtlassianProject]"` (no bracket outside the quotes: jqlClauseNames gives the whole name alone) is the
 * custom field. The engine's headIs reads heads the same way.
 */
function headIsOneOf(head: Token, names: ReadonlySet<string>): boolean {
  const [whole, base] = jqlClauseNames(head);
  if (whole === undefined) return false;
  return names.has(whole) || (base !== undefined && names.has(base));
}

/** The stored filters a saved-filter clause value names (by id, or by name in any letter case; a shared name names each). */
export type IncludedFilters = (value: string) => readonly { id: string; jql: string }[];

interface ProjectSetCtx {
  resolve: (value: string) => string | null;
  heads: JqlClauseHeads;
  included: IncludedFilters | null;
  /** the filters already being followed (a loop guard) */
  seen: ReadonlySet<string>;
}

/**
 * `project = X` / `project in (X, Y)` with literal values (any project clause name, `spaceJira = X`, `project[x] = X`:
 * ctx.heads): the ids `resolve` gives for them. A positive saved-filter clause (`filter = 10052`, `filter in (...)`,
 * `filter[x] = 10052`) runs the named filters' queries [P2], so it limits the projects as their where clauses do: the
 * union over the named filters, when every one of them limits them. A value naming no stored filter, or a filter
 * already being followed (a loop), limits nothing. Anything else: null.
 */
function clauseProjectIds(tokens: readonly Token[], a: number, b: number, ctx: ProjectSetCtx): Set<string> | null {
  const clause = positiveClause(tokens, a, b);
  if (clause === null) return null;
  const ids = new Set<string>();
  // the saved-filter clause first, as the engine's clauseScope reads it
  const isFilter = headIsOneOf(clause.head, FILTER_CLAUSES);
  if (!isFilter && headIsOneOf(clause.head, ctx.heads.project)) {
    for (const v of clause.values) {
      const id = ctx.resolve(v);
      if (id !== null) ids.add(id);
    }
    return ids;
  }
  if (!isFilter || ctx.included === null) return null;
  for (const v of clause.values) {
    const named = ctx.included(v);
    if (named.length === 0 || named.some((f) => ctx.seen.has(f.id))) return null;
    for (const f of named) {
      const inner = projectSetOf(f.jql, { ...ctx, seen: new Set([...ctx.seen, f.id]) });
      if (inner === null) return null;
      for (const id of inner) ids.add(id);
    }
  }
  return ids;
}

function guaranteedProjects(tokens: readonly Token[], a: number, b: number, ctx: ProjectSetCtx): Set<string> | null {
  while (a < b && tokens[a]?.kind === 'lparen' && closingParen(tokens, a, b) === b - 1) {
    a += 1;
    b -= 1;
  }
  if (a >= b) return null;
  const ors = splitTop(tokens, a, b, isOr);
  if (ors.length > 1) {
    const union = new Set<string>();
    for (const [x, y] of ors) {
      const s = guaranteedProjects(tokens, x, y, ctx);
      if (s === null) return null;
      for (const id of s) union.add(id);
    }
    return union;
  }
  const ands = splitTop(tokens, a, b, isAnd);
  if (ands.length > 1) {
    const sets: Set<string>[] = [];
    for (const [x, y] of ands) {
      const s = guaranteedProjects(tokens, x, y, ctx);
      if (s !== null) sets.push(s);
    }
    const [head, ...rest] = sets;
    if (!head) return null;
    return new Set([...head].filter((id) => rest.every((s) => s.has(id))));
  }
  return clauseProjectIds(tokens, a, b, ctx);
}

function projectSetOf(jql: string, ctx: ProjectSetCtx): Set<string> | null {
  const tokens = tokeniseJql(jql);
  let end = tokens.length;
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t?.kind === 'lparen') depth += 1;
    else if (t?.kind === 'rparen') depth -= 1;
    else if (depth === 0 && t?.kind === 'word' && t.lower === 'order' && tokens[i + 1]?.kind === 'word' && (tokens[i + 1] as { lower?: string }).lower === 'by') {
      end = i;
      break;
    }
  }
  return guaranteedProjects(tokens, 0, end, ctx);
}

/**
 * The projects a JQL text restricts its results to, or null when it guarantees no project set. A set exists when the
 * where clause, read with AND binding tighter than OR, can only match issues of named projects: a positive `project =`
 * or `project in (...)` clause with literal values that is AND-ed at the top (or every OR branch has one). `project
 * in (ABC, BCD) OR reporter = admin`, negations, `project in projectsWhereUserHasRole(...)` and no project clause at all
 * give null (Jira's own example for GET /rest/agile/1.0/board/{boardId}/project). Values are resolved by `resolve`
 * (id, key or name); one that resolves to nothing (a deleted project) adds nothing, so the set can be empty.
 * With `included`, an AND-ed positive saved-filter clause (`filter = 10052 AND assignee is EMPTY`) limits the projects
 * as the named filters' where clauses do, followed through further saved-filter clauses with a loop guard: the same
 * rule as the impact engine's jqlProjectScope (src/impact/jql-scope.ts), so the boards stage and the engine agree on
 * which boards are limited. Without it, a saved-filter clause limits nothing. `heads` says which clause heads are the
 * project clause (`spaceJira` too, where the system project field lists it) and which bracketed names are custom
 * fields' own (jqlClauseHeadsOf, as the engine's headIs reads them); without it only `project` and a bracketed
 * `project[x]` / `filter[x]` are read as those clauses.
 */
export function jqlProjectSet(
  jql: string,
  resolve: (value: string) => string | null,
  included?: IncludedFilters,
  heads: JqlClauseHeads = PLAIN_CLAUSE_HEADS,
): string[] | null {
  const set = projectSetOf(jql, { resolve, heads, included: included ?? null, seen: new Set() });
  return set === null ? null : [...set];
}
