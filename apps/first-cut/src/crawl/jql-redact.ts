// Pure: takes the people out of a saved JQL text before it is stored (the app stores no personal data). Jira Cloud
// saves a user in JQL as an account id (strict jql/parse on the test site keeps `assignee = <accountId>` verbatim, 21 Dec 2026),
// and a query can still be written with an email address or a display name. Replaced with USER_PLACEHOLDER:
// - every literal value of a user clause: the system user fields (assignee, reporter, creator, watcher, voter, Request
//   participants, Approvers) and the custom fields whose schema is a user or a list of users, by clause name or by
//   cf[N] / customfield_N; values after IN, =, !=, WAS, CHANGED FROM / TO, never the dates after DURING, BEFORE, AFTER, ON
// - the value after BY in any history clause (`status changed BY <user>`)
// - the arguments of the functions that take a user (approver, pendingBy, updatedBy's first, componentsLeadByUser,
//   projectsLeadByUser)
// - anywhere outside field position, a value shaped like an account id (24 hex digits, or `557058:` / `712020:` / `qm:`
//   and a UUID) or an email address; inside a longer quoted text only the matching part is replaced. Not the values of
//   a project clause or a saved-filter clause (filter, request, savedFilter, searchRequest): those name a project or a
//   filter, which is stored with its name as written, so a filter named `ops@company.example` is still found.
// Field position (clause starts, the ORDER BY list) is never touched, nor are keywords (EMPTY, NULL), function names,
// group names (membersOf), project values and saved-filter clause values, so jql-refs.ts, jqlProjectSet and
// filter-inclusions.ts read the stored text as they read Jira's. The rest of the text, spacing included, is kept as
// written. Applying it twice gives the same text.
import type { FieldRec } from '../model/types';
import { FILTER_CLAUSES, jqlFieldPositions, tokeniseJql } from './jql-refs';
import type { JqlToken } from './jql-refs';

/** What a user value becomes in the stored JQL: a quoted literal, so the clause keeps its shape (`assignee = "(user)"`). */
export const USER_PLACEHOLDER = '"(user)"';
const PLACEHOLDER_TEXT = '(user)';

/** The custom fields whose JQL values are users: lower-cased clause names and field ids. */
export interface JqlUserFields {
  names: ReadonlySet<string>;
  ids: ReadonlySet<string>;
}

export const NO_USER_FIELDS: JqlUserFields = { names: new Set(), ids: new Set() };

/** Clause names (lower case) of the system and Jira Service Management fields whose values are users. */
const SYSTEM_USER_CLAUSES: ReadonlySet<string> = new Set([
  'assignee', 'reporter', 'creator', 'watcher', 'watchers', 'voter', 'voters',
  'request participants', 'request-participants', 'approvers',
]);

/** Functions whose arguments name users: 'all' of them, or only the 'first'. */
const USER_ARG_FUNCTIONS: ReadonlyMap<string, 'all' | 'first'> = new Map([
  ['approver', 'all'],
  ['pendingby', 'all'],
  ['updatedby', 'first'],
  ['componentsleadbyuser', 'all'],
  ['projectsleadbyuser', 'all'],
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

/** The custom fields of the snapshot whose values are users (schema user, or an array of users). */
export function jqlUserFieldsOf(fields: readonly Pick<FieldRec, 'id' | 'name' | 'schemaType' | 'schemaItems' | 'clauseNames'>[]): JqlUserFields {
  const names = new Set<string>();
  const ids = new Set<string>();
  for (const f of fields) {
    const isUser = f.schemaType === 'user' || (f.schemaType === 'array' && f.schemaItems === 'user');
    if (!isUser) continue;
    ids.add(f.id);
    for (const n of f.clauseNames) if (n !== '') names.add(n.toLowerCase());
  }
  return { names, ids };
}

const CF_QUOTED_RE = /^cf\s*\[\s*(\d+)\s*\]$/i;

/** Whether the field-position token names a user field. */
function isUserClause(tok: JqlToken, users: JqlUserFields): boolean {
  if (tok.kind === 'cf') return users.ids.has(`customfield_${tok.numericId}`);
  if (tok.kind !== 'string' && tok.kind !== 'word') return false;
  const lower = tok.value.toLowerCase();
  if (SYSTEM_USER_CLAUSES.has(lower) || users.names.has(lower)) return true;
  const cf = CF_QUOTED_RE.exec(tok.value);
  if (cf) return users.ids.has(`customfield_${(cf[1] ?? '').replace(/^0+(?=\d)/, '')}`);
  return /^customfield_\d+$/i.test(tok.value) && users.ids.has(lower);
}

/**
 * Whether the field-position token is a clause whose values name a project or a saved filter, kept as written (the
 * stored ProjectRec and FilterRec names are as written too, so jqlProjectSet and filter-inclusions.ts still find them).
 */
function isNamedObjectClause(tok: JqlToken): boolean {
  if (tok.kind !== 'string' && tok.kind !== 'word') return false;
  const lower = tok.value.toLowerCase();
  return lower === 'project' || FILTER_CLAUSES.has(lower);
}

const KEYWORDS = new Set(['and', 'or', 'not', 'in', 'is', 'was', 'changed', 'empty', 'null', 'order', 'by', 'asc', 'desc', 'from', 'to', 'on', 'during', 'before', 'after', 'cf']);
const DATE_PREDICATES = new Set(['during', 'before', 'after', 'on']);
const CONNECTIVE_OPS = new Set(['&&', '||', '&', '|']);

type Frame = { kind: 'fn'; args: 'all' | 'first' | 'none'; arg: number } | { kind: 'list' };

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
      namedClause = place === 'where' && !userClause && isNamedObjectClause(tok);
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
    const userValue = top?.kind === 'fn' ? top.args === 'all' || (top.args === 'first' && top.arg === 0) : redact;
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
