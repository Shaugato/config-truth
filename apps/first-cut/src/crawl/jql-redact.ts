// Pure: takes the people out of a saved JQL text before it is stored (the app stores no personal data). Jira Cloud
// saves a user in JQL as an account id (strict jql/parse on the test site keeps `assignee = <accountId>` verbatim, 21 Dec 2026),
// and a query can still be written with an email address or a display name. Replaced with USER_PLACEHOLDER:
// - every literal value of a user clause: the system user fields (assignee, reporter, creator, watcher, voter,
//   worklogAuthor, agentSessions[agent], agentSessions[owner], Request participants, Approvers; the clauses Jira's
//   GET /rest/api/3/jql/autocompletedata types as users on the test site, 21 Dec 2026) and the custom fields whose schema is a user or a list of users, by clause name (or display name, see jqlUserFieldsOf) or by
//   cf[N] / customfield_N, in every spelling Jira accepts for a bracketed key (`agentSessions [agent]`,
//   `agentSessions["agent"]`, `agentSessions[ agent ]`; `assignee[x]` is read as assignee); values after IN, =, !=, WAS, CHANGED FROM / TO, never the dates after DURING, BEFORE, AFTER, ON
// - the value after BY in any history clause (`status changed BY <user>`)
// - the arguments of the functions that take a user (approver, pendingBy, pendingApprovalBy, updatedBy's first,
//   componentsLeadByUser, projectsLeadByUser, spacesLeadByUser) and the value a customer detail is matched on
//   (customerDetail's second argument: a Jira Service Management customer's own detail)
// - anywhere outside field position, a value shaped like an account id (24 hex digits, or `557058:` / `712020:` / `qm:`
//   and a UUID) or an email address; inside a longer quoted text only the matching part is replaced. Not the values of
//   a project clause (`project`, or another clause name of the system project field such as `spaceJira`) or a
//   saved-filter clause (filter, request, savedFilter, searchRequest): those name a project or a
//   filter, which is stored with its name as written, so a filter named `ops@company.example` is still found.
// Field position (clause starts, the ORDER BY list) is never touched, nor are keywords (EMPTY, NULL), function names,
// group names (membersOf), project values and saved-filter clause values, so jql-refs.ts, jqlProjectSet and
// filter-inclusions.ts read the stored text as they read Jira's. The rest of the text, spacing included, is kept as
// written. Applying it twice gives the same text.
import type { FieldRec, SystemFieldRec } from '../model/types';
import { FILTER_CLAUSES, isJqlOwnClause, jqlClauseNames, jqlFieldPositions, tokeniseJql } from './jql-refs';
import type { JqlToken } from './jql-refs';

/** What a user value becomes in the stored JQL: a quoted literal, so the clause keeps its shape (`assignee = "(user)"`). */
export const USER_PLACEHOLDER = '"(user)"';
const PLACEHOLDER_TEXT = '(user)';

/** The custom fields whose JQL values are users: lower-cased clause names and field ids. */
export interface JqlUserFields {
  names: ReadonlySet<string>;
  ids: ReadonlySet<string>;
  /**
   * lower-cased clause names GET /rest/api/3/field gives the system field `project` (`spaceJira` on the test site, beside
   * `project`): their values name a project, as `project`'s do. Absent: `project` only.
   */
  projectClauses?: ReadonlySet<string>;
}

export const NO_USER_FIELDS: JqlUserFields = { names: new Set(), ids: new Set() };

/** Clause names (lower case) of the system and Jira Service Management fields whose values are users. */
const SYSTEM_USER_CLAUSES: ReadonlySet<string> = new Set([
  'assignee', 'reporter', 'creator', 'watcher', 'watchers', 'voter', 'voters', 'worklogauthor',
  'agentsessions[agent]', 'agentsessions[owner]', 'request participants', 'request-participants', 'approvers',
]);

/** Functions whose arguments name users: 'all' of them, or only the one at the given index (0 = the first). */
const USER_ARG_FUNCTIONS: ReadonlyMap<string, 'all' | number> = new Map<string, 'all' | number>([
  ['approver', 'all'],
  ['pendingby', 'all'],
  ['pendingapprovalby', 'all'],
  ['updatedby', 0],
  ['componentsleadbyuser', 'all'],
  ['projectsleadbyuser', 'all'],
  ['spacesleadbyuser', 'all'],
  ['customerdetail', 1],
]);

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
/** Atlassian account ids: 24 hex digits (older accounts), `<6 digits>:<uuid>`, `qm:<uuid>:<uuid>` (portal-only customers) */
const ACCOUNT_ID = `(?:[0-9a-f]{24}|\\d{6}:${UUID}|[a-z]{2}:${UUID}(?::${UUID})?)`;
const EMAIL = "[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)+";
const PERSONAL_RE = new RegExp(`(?<![0-9A-Za-z])(?:${ACCOUNT_ID}(?![0-9A-Za-z])|${EMAIL})`, 'gi');
const PERSONAL_TEST = new RegExp(PERSONAL_RE.source, 'i');

/** True when the text holds something shaped like an account id or an email address. */
export function hasAccountIdOrEmail(text: string): boolean {
  return PERSONAL_TEST.test(text);
}

/** The text with every account-id or email shaped part replaced by `(user)`. */
export function replaceAccountIdsAndEmails(text: string): string {
  return text.replace(PERSONAL_RE, PLACEHOLDER_TEXT);
}

/**
 * The custom fields of the snapshot whose values are users (schema user, or an array of users): their ids and clause
 * names. A user field with no clause names (GET /rest/api/3/field leaves out a field used in no project the app can
 * browse, so its clause names are never read) is also matched by its display name, unless another custom field or a
 * system field (`systemFields`) answers to that name, or it is `project`, a saved-filter clause or one of JQL's own
 * clauses GET /field does not list (jql-refs.ts JQL_OWN_CLAUSES: Jira reads `text`, `parentProject`, ... as its own
 * clause, whose values must stay as written).
 */
export function jqlUserFieldsOf(
  fields: readonly Pick<FieldRec, 'id' | 'name' | 'schemaType' | 'schemaItems' | 'clauseNames'>[],
  systemFields: readonly (Pick<SystemFieldRec, 'name' | 'clauseNames'> & { id?: string })[] = [],
): JqlUserFields {
  const names = new Set<string>();
  const ids = new Set<string>();
  const unnamed: string[] = [];
  const otherNames = new Set<string>(['project', ...FILTER_CLAUSES]);
  for (const f of fields) {
    const isUser = f.schemaType === 'user' || (f.schemaType === 'array' && f.schemaItems === 'user');
    if (!isUser) {
      for (const n of [f.name, ...f.clauseNames]) if (n !== '') otherNames.add(n.toLowerCase());
      continue;
    }
    ids.add(f.id);
    for (const n of f.clauseNames) if (n !== '') names.add(n.toLowerCase());
    if (f.clauseNames.length === 0 && f.name.trim() !== '') unnamed.push(f.name.trim().toLowerCase());
  }
  for (const f of systemFields) for (const n of [f.name, ...f.clauseNames]) if (n !== '') otherNames.add(n.toLowerCase());
  for (const n of unnamed) if (!otherNames.has(n) && !isJqlOwnClause(n)) names.add(n);
  const projectClauses = new Set<string>(['project']);
  for (const f of systemFields) if (f.id === 'project') for (const n of f.clauseNames) if (n.trim() !== '') projectClauses.add(n.trim().toLowerCase());
  return { names, ids, projectClauses };
}

const CF_QUOTED_RE = /^cf\s*\[\s*(\d+)\s*\]$/i;

/** Whether the field-position token names a user field. */
function isUserClause(tok: JqlToken, users: JqlUserFields): boolean {
  if (tok.kind === 'cf') return users.ids.has(`customfield_${tok.numericId}`);
  if (tok.kind !== 'string' && tok.kind !== 'word') return false;
  // `agentSessions [agent]`, `agentSessions["agent"]` and `assignee[foo]` too: the tokeniser reads the bracketed key as
  // Jira does, and Jira resolves `<name>[<key>]` to the clause `<name>` (jqlClauseNames)
  if (jqlClauseNames(tok).some((n) => SYSTEM_USER_CLAUSES.has(n) || users.names.has(n))) return true;
  for (const text of tok.base === undefined ? [tok.value] : [tok.value, tok.base]) {
    const cf = CF_QUOTED_RE.exec(text);
    if (cf) return users.ids.has(`customfield_${(cf[1] ?? '').replace(/^0+(?=\d)/, '')}`);
  }
  return /^customfield_\d+$/i.test(tok.value) && users.ids.has(tok.value.toLowerCase());
}

/**
 * Whether the field-position token is a clause whose values name a project or a saved filter, kept as written (the
 * stored ProjectRec and FilterRec names are as written too, so jqlProjectSet and filter-inclusions.ts still find them).
 */
function isNamedObjectClause(tok: JqlToken, users: JqlUserFields): boolean {
  return jqlClauseNames(tok).some((n) => n === 'project' || users.projectClauses?.has(n) === true || FILTER_CLAUSES.has(n));
}

const KEYWORDS = new Set(['and', 'or', 'not', 'in', 'is', 'was', 'changed', 'empty', 'null', 'order', 'by', 'asc', 'desc', 'from', 'to', 'on', 'during', 'before', 'after', 'cf']);
const DATE_PREDICATES = new Set(['during', 'before', 'after', 'on']);
const CONNECTIVE_OPS = new Set(['&&', '||', '&', '|']);

type Frame = { kind: 'fn'; args: 'all' | number | 'none'; arg: number } | { kind: 'list' };

/**
 * The JQL with the people taken out (see the header). `users`: the custom user fields (jqlUserFieldsOf); without it
 * only the system user clauses, BY, the user functions and account-id or email shaped values are replaced.
 */
export function redactJqlUsers(jql: string, users: JqlUserFields = NO_USER_FIELDS): string {
  if (jql === '') return jql;
  const tokens = tokeniseJql(jql);
  const fieldAt = jqlFieldPositions(tokens);
  const edits: { start: number; end: number; text: string }[] = [];
  const stack: Frame[] = [];
  let userClause = false;
  let namedClause = false;
  let redact = false;
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    const prev = tokens[i - 1];
    const next = tokens[i + 1];
    const place = fieldAt.get(i);
    if (place !== undefined) {
      userClause = place === 'where' && isUserClause(tok, users);
      namedClause = place === 'where' && !userClause && isNamedObjectClause(tok, users);
      redact = false;
      continue;
    }
    const top = stack[stack.length - 1];
    if (tok.kind === 'lparen') {
      const fn = prev?.kind === 'word' && !KEYWORDS.has(prev.lower) && !fieldAt.has(i - 1) ? prev.lower : null;
      stack.push(fn !== null ? { kind: 'fn', args: USER_ARG_FUNCTIONS.get(fn) ?? 'none', arg: 0 } : { kind: 'list' });
      continue;
    }
    if (tok.kind === 'rparen') {
      stack.pop();
      continue;
    }
    if (tok.kind === 'comma') {
      if (top?.kind === 'fn') top.arg += 1;
      continue;
    }
    if (tok.kind === 'op') {
      if (CONNECTIVE_OPS.has(tok.raw)) {
        userClause = false;
        namedClause = false;
        redact = false;
      } else if (top?.kind !== 'fn') redact = userClause;
      continue;
    }
    if (tok.kind === 'word' && KEYWORDS.has(tok.lower)) {
      if (top?.kind === 'fn') continue;
      if (tok.lower === 'and' || tok.lower === 'or') {
        userClause = false;
        namedClause = false;
        redact = false;
      } else if (tok.lower === 'by') redact = prev?.kind !== 'word' || prev.lower !== 'order';
      else if (tok.lower === 'order' && next?.kind === 'word' && next.lower === 'by') {
        userClause = false;
        namedClause = false;
        redact = false;
      } else if (DATE_PREDICATES.has(tok.lower)) redact = false;
      else if (tok.lower !== 'empty' && tok.lower !== 'null') redact = userClause;
      continue;
    }
    if (tok.kind !== 'string' && tok.kind !== 'word') continue; // cf[N] outside field position names no person
    if (tok.kind === 'word' && next?.kind === 'lparen') continue; // a function name
    const userValue = top?.kind === 'fn' ? top.args === 'all' || top.args === top.arg : redact;
    if (userValue) {
      edits.push({ start: tok.start, end: tok.end, text: USER_PLACEHOLDER });
      continue;
    }
    // a project or saved-filter name, written as the value itself (not inside a function's arguments), stays as written
    if (namedClause && top?.kind !== 'fn') continue;
    const inRaw = hasAccountIdOrEmail(tok.raw);
    if (!inRaw && !hasAccountIdOrEmail(tok.value)) continue;
    // a quoted text keeps its other words; a bare word, or an id written with escapes, goes whole
    edits.push({ start: tok.start, end: tok.end, text: tok.kind === 'string' && inRaw ? replaceAccountIdsAndEmails(tok.raw) : USER_PLACEHOLDER });
  }
  if (edits.length === 0) return jql;
  let out = '';
  let at = 0;
  for (const e of edits) {
    out += jql.slice(at, e.start) + e.text;
    at = e.end;
  }
  return out + jql.slice(at);
}
