// Which projects a JQL text can return issues from, read from its project clauses: one rule for filters, quick filters,
// sub-filters and the boards built on them. Pure; reads the snapshot's projects and the system field "project".
import { outsideAvailability } from './outside-schemes';
import { FILTER_CLAUSES, displayNameClauses, tokeniseJql } from '../crawl/jql-refs';
import { unseenProjectSchemeIds } from '../crawl/field-schemes';
import type { FieldRec } from '../model/types';
import { hasLiveProject, listOnlyFieldIdsOf, type SnapshotIndex } from './index';

/** The JQL names of a snapshot's custom fields, read once (jqlNamesOf), and the reverse lookups the clause matchers use. */
interface JqlNameIndex {
  /** field id -> the lower-cased names it answers to */
  byId: Map<string, readonly string[]>;
  /** lower-cased name -> the ids of the custom fields that answer to it */
  byName: Map<string, string[]>;
  /** the lower-cased clause names of the system fields */
  system: Set<string>;
}

const jqlNameCache = new WeakMap<object, JqlNameIndex>();

/** src/crawl/field-schemes.ts readScheme: a scheme that answered 404 during the crawl is left out, with this warning. */
const SCHEME_LEFT_OUT_RE = /^fieldSchemes: \d+ on .*; scheme .* was not found, so it is left out/;

/**
 * On a field-schemes snapshot whose schemes were all read (the fieldSchemes stage finished, left no scheme out and kept
 * all its warnings), the custom fields that no field scheme a live project uses holds (hasLiveProject, which counts a
 * project the app cannot see). Jira does not know such a field in JQL, by name or by cf[N]: strict validation answers
 * "Field 'Design' does not exist ..." [E3, E2d]. A team-managed project's own field, which no field scheme holds but JQL
 * knows, is left out (listOnlyFieldIds), as is a field the crawl found Jira lists as available in a company-managed
 * project anyway, or could not tell (the fieldSchemes stage's warnings; outside-schemes.ts unplacedAvailability). Null
 * when that cannot be told.
 */
export function fieldsUnknownToJql(ix: SnapshotIndex): Set<string> | null {
  return unusedFields(ix)?.unknown ?? null;
}

/**
 * The fields fieldsUnknownToJql would give but that the crawl could not settle (SnapshotIndex.availabilityUnplaced
 * 'unsettled': its availability reads hit their cap or were refused, or a warning that only counts them left them
 * unnamed): no field scheme a live project uses holds them, and whether Jira makes them available in a company-managed
 * project anyway, as it does for some product fields, is not known. So whether JQL knows them now is not known either:
 * their JQL rows say both cases and claim no break (unsettled-jql.ts). Null when fieldsUnknownToJql is.
 */
export function fieldsMaybeUnknownToJql(ix: SnapshotIndex): Set<string> | null {
  return unusedFields(ix)?.maybe ?? null;
}

const unusedCache = new WeakMap<SnapshotIndex, { unknown: Set<string>; maybe: Set<string> } | null>();

function unusedFields(ix: SnapshotIndex): { unknown: Set<string>; maybe: Set<string> } | null {
  if (unusedCache.has(ix)) return unusedCache.get(ix) ?? null;
  const out = readUnusedFields(ix);
  unusedCache.set(ix, out);
  return out;
}

function readUnusedFields(ix: SnapshotIndex): { unknown: Set<string>; maybe: Set<string> } | null {
  if (ix.fieldModel !== 'fieldSchemes') return null;
  const warnings = ix.snapshot.stages.fieldSchemes?.warnings ?? [];
  if (warnings.some((w) => SCHEME_LEFT_OUT_RE.test(w)) || unseenProjectSchemeIds(warnings).maybeMore) return null;
  const held = new Set((ix.snapshot.fieldSchemes ?? []).filter((s) => hasLiveProject(ix, s)).flatMap((s) => s.fieldIds));
  const listOnly = listOnlyFieldIds(ix);
  // a product field Jira lists as available in a project outside its field scheme (outside-schemes.ts) is in use there
  const listed = outsideAvailability(ix.snapshot).byField;
  const unused = ix.snapshot.fields.map((f) => f.id).filter((id) => !held.has(id) && !listOnly.has(id) && (listed.get(id)?.size ?? 0) === 0);
  // and one that Jira lists as available in some company-managed project is in use; one the crawl could not settle is
  // not known to be unused (SnapshotIndex.availabilityUnplaced)
  return {
    unknown: new Set(unused.filter((id) => ix.availabilityUnplaced(id) === null)),
    maybe: new Set(unused.filter((id) => ix.availabilityUnplaced(id) === 'unsettled')),
  };
}

/**
 * Whether the idle rows of a field fieldsUnknownToJql gives must say they hold only for the projects the app can see:
 * a live project the app cannot see uses a field scheme (the fieldSchemes stage's warning, unseenProjectSchemeIds), and
 * the crawl could not ask it whether Jira makes a custom field available there outside its field scheme, as Jira does
 * for some product fields (src/crawl/field-schemes.ts checkConsistency then says "available in no company-managed
 * project the app can see"). The schemes such a project uses already count as used; only that outside-scheme
 * availability is not known.
 */
export function idleUnseenDoubt(ix: SnapshotIndex): boolean {
  if (ix.fieldModel !== 'fieldSchemes') return false;
  return unseenProjectSchemeIds(ix.snapshot.stages.fieldSchemes?.warnings ?? []).schemeIds.size > 0;
}

/** The custom fields recorded from GET /rest/api/3/field's list alone, such as a team-managed project's own fields (index.ts listOnlyFieldIdsOf). */
function listOnlyFieldIds(ix: SnapshotIndex): Set<string> {
  return listOnlyFieldIdsOf(ix.snapshot);
}

/** Whether the field is one listOnlyFieldIds gives: recorded from GET /field's list alone, such as a team-managed project's own field. */
export function isListOnlyField(ix: SnapshotIndex, fieldId: string): boolean {
  return listOnlyFieldIds(ix).has(fieldId);
}

function nameIndex(ix: SnapshotIndex): JqlNameIndex {
  const cached = jqlNameCache.get(ix.snapshot);
  if (cached !== undefined) return cached;
  const byId = new Map<string, readonly string[]>();
  const byName = new Map<string, string[]>();
  const display = displayNameClauses(ix.snapshot.fields, ix.snapshot.systemFields);
  const unknown = fieldsUnknownToJql(ix);
  for (const f of ix.snapshot.fields) {
    const names = f.clauseNames.map((c) => c.trim().toLowerCase());
    // a display name stands in for clause names GET /field did not give the app; a field Jira does not know in JQL at
    // all (in no field scheme a live project uses) answers to no name
    const extra = unknown?.has(f.id) === true ? undefined : display.get(f.id);
    const all = extra === undefined || names.includes(extra) ? names : [...names, extra];
    byId.set(f.id, all);
    for (const n of new Set(all)) {
      const ids = byName.get(n);
      if (ids === undefined) byName.set(n, [f.id]);
      else ids.push(f.id);
    }
  }
  const system = new Set(ix.snapshot.systemFields.flatMap((s) => s.clauseNames.map((c) => c.trim().toLowerCase())));
  const index: JqlNameIndex = { byId, byName, system };
  jqlNameCache.set(ix.snapshot, index);
  return index;
}

/**
 * The lower-cased names a custom field answers to in JQL, read as the crawl reads them (src/crawl/jql-refs.ts
 * indexNames): its clause names from GET /rest/api/3/field, plus its display name when the crawl matches the field by
 * display name (displayNameClauses: GET /field gave the app no clause names for a field that has a JQL searcher). On a
 * field-schemes snapshot a field that no field scheme a live project uses holds gets no display name: GET /field leaves
 * it out because no project has it, not because the app cannot browse one, and JQL does not know it [E3]
 * (fieldsUnknownToJql).
 */
export function jqlNamesOf(ix: SnapshotIndex, field: FieldRec): readonly string[] {
  return nameIndex(ix).byId.get(field.id) ?? field.clauseNames.map((c) => c.trim().toLowerCase());
}

/** Whether a custom field answers to this lower-cased name in JQL (jqlNamesOf). */
export function answersTo(ix: SnapshotIndex, field: FieldRec, key: string): boolean {
  return jqlNamesOf(ix, field).includes(key);
}

/** The custom fields of the snapshot that answer to this lower-cased name in JQL (jqlNamesOf), in snapshot order. */
export function fieldsAnswering(ix: SnapshotIndex, key: string): FieldRec[] {
  const ids = nameIndex(ix).byName.get(key) ?? [];
  return ids.map((id) => ix.fieldsById.get(id)).filter((f): f is FieldRec => f !== undefined);
}

/**
 * 'any': the where clause does not limit the projects to a list (no AND-ed `project = X` / `project in (...)`, or every
 * such limit is OR-ed with an unlimited part); `excluded`, when present, the project ids an AND-ed negated project
 * clause rules out (`project not in (X)`, `project != X`, `NOT project = X`, values the snapshot resolves), so the
 * text returns no issue from them; 'set': it limits them to these project ids (an upper bound), and `unresolved`, when
 * present, the values as written its project clause also names that match no project the snapshot records
 * (`project in (OLDPROJ, APPS)`: Jira returns APPS's issues and validation reports only OLDPROJ; read-only probe on the
 * test site, 22 Dec 2026; only where no such value can be a live project the app cannot see: clauseScope), and
 * `included`, when present, such values that only a saved filter it runs through a `filter = N` clause names; 'unknown':
 * it limits them, but to values the snapshot cannot resolve (a function such as projectsLeadByUser(), a where clause
 * whose project limit names no recorded project, one naming a project the fieldSchemes stage warned the app cannot see,
 * or, on a site where a value no recorded project matches may be a live project the app cannot browse, any such value).
 * In that last case alone, `ids` holds the recorded projects its project clause names, whose issues Jira returns all the
 * same (`project in (OLDPROJ, APPS)` returned APPS's issues: clauseScope), and `unresolved` and `included` the values
 * as for 'set'; a row names those projects, but no change row treats them as the whole limit.
 */
export type JqlScope =
  | { kind: 'any'; excluded?: string[] }
  | { kind: 'set'; ids: string[]; unresolved?: string[]; included?: string[] }
  | { kind: 'unknown'; ids?: string[]; unresolved?: string[]; included?: string[] };

/** The values as written, each once in any letter case. */
function distinctValues(values: readonly string[]): string[] {
  const seen = new Set<string>();
  return values.filter((v) => {
    const k = v.trim().toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * The value lists of a scope, `unresolved` and `included` only when there are any (so a scope with none reads
 * `{ kind: 'set', ids }`); a value named directly is not also listed as included.
 */
function valueLists(unresolved: readonly string[], included: readonly string[]): { unresolved?: string[]; included?: string[] } {
  const direct = distinctValues(unresolved);
  const lower = new Set(direct.map((v) => v.trim().toLowerCase()));
  const via = distinctValues(included).filter((v) => !lower.has(v.trim().toLowerCase()));
  return { ...(direct.length === 0 ? {} : { unresolved: direct }), ...(via.length === 0 ? {} : { included: via }) };
}

/** A 'set' scope (valueLists). */
function setScope(ids: readonly string[], unresolved: readonly string[] = [], included: readonly string[] = []): JqlScope {
  return { kind: 'set', ids: [...ids], ...valueLists(unresolved, included) };
}

/** An 'unknown' scope that keeps the recorded projects its project clause names (JqlScope). */
function openScope(ids: readonly string[], unresolved: readonly string[] = [], included: readonly string[] = []): JqlScope {
  return { kind: 'unknown', ids: [...new Set(ids)], ...valueLists(unresolved, included) };
}

/** Whether a scope is 'unknown' with the projects its project clause names kept (openScope). */
export const isOpen = (s: JqlScope): s is { kind: 'unknown'; ids: string[]; unresolved?: string[]; included?: string[] } => s.kind === 'unknown' && s.ids !== undefined;

/** The values a scope's project clauses name that no recorded project matches: named directly, and only through a saved filter. */
const unresolvedOf = (s: JqlScope): string[] => (s.kind === 'any' ? [] : s.unresolved ?? []);
const includedOf = (s: JqlScope): string[] => (s.kind === 'any' ? [] : s.included ?? []);

type Token = ReturnType<typeof tokeniseJql>[number];

type Expr =
  | { kind: 'clause'; tokens: Token[] }
  | { kind: 'and' | 'or'; parts: Expr[] }
  | { kind: 'not'; part: Expr };

const isWord = (t: Token | undefined, ...words: string[]): boolean => t?.kind === 'word' && words.includes(t.lower);
const isAnd = (t: Token | undefined): boolean => isWord(t, 'and') || (t?.kind === 'op' && (t.raw === '&&' || t.raw === '&'));
const isOr = (t: Token | undefined): boolean => isWord(t, 'or') || (t?.kind === 'op' && (t.raw === '||' || t.raw === '|'));
const isNot = (t: Token | undefined): boolean => isWord(t, 'not') || (t?.kind === 'op' && t.raw === '!');

/** The where clause's tokens: everything before a top-level ORDER BY. */
function whereTokens(tokens: readonly Token[]): Token[] {
  let depth = 0;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t?.kind === 'lparen') depth += 1;
    else if (t?.kind === 'rparen') depth = Math.max(0, depth - 1);
    else if (depth === 0 && isWord(t, 'order') && isWord(tokens[i + 1], 'by')) return tokens.slice(0, i);
  }
  return [...tokens];
}

/** A small recursive-descent parser: OR of ANDs of (NOT) groups or clauses. Never throws; a malformed text parses to something. */
function parse(tokens: readonly Token[]): Expr {
  let i = 0;
  const parseOr = (): Expr => {
    const parts = [parseAnd()];
    while (i < tokens.length && isOr(tokens[i])) {
      i += 1;
      parts.push(parseAnd());
    }
    return parts.length === 1 ? parts[0]! : { kind: 'or', parts };
  };
  const parseAnd = (): Expr => {
    const parts = [parseUnary()];
    while (i < tokens.length && isAnd(tokens[i])) {
      i += 1;
      parts.push(parseUnary());
    }
    return parts.length === 1 ? parts[0]! : { kind: 'and', parts };
  };
  const parseUnary = (): Expr => {
    const t = tokens[i];
    if (isNot(t)) {
      i += 1;
      return { kind: 'not', part: parseUnary() };
    }
    if (t?.kind === 'lparen') {
      i += 1;
      const inner = parseOr();
      if (tokens[i]?.kind === 'rparen') i += 1;
      return inner;
    }
    // a clause: its tokens up to the next connective (or closing bracket) outside its own value brackets
    const clause: Token[] = [];
    let depth = 0;
    while (i < tokens.length) {
      const c = tokens[i]!;
      if (depth === 0 && (isAnd(c) || isOr(c) || c.kind === 'rparen')) break;
      if (c.kind === 'lparen') depth += 1;
      else if (c.kind === 'rparen') depth -= 1;
      clause.push(c);
      i += 1;
    }
    if (clause.length === 0 && i < tokens.length) i += 1; // a stray token: keep moving
    return { kind: 'clause', tokens: clause };
  };
  const exprs: Expr[] = [];
  while (i < tokens.length) {
    exprs.push(parseOr());
    if (i < tokens.length) i += 1; // an unmatched ')'
  }
  return exprs.length === 1 ? exprs[0]! : { kind: 'and', parts: exprs };
}

/** A where clause as parse reads it: an OR of ANDs of (NOT) groups or clauses, each clause its tokens. */
export type JqlExpr = Expr;

/** The where clause of a JQL text (before its ORDER BY), parsed; null for a text with none. Never throws. */
export function whereExpr(jql: string | null | undefined): JqlExpr | null {
  if (jql === null || jql === undefined || jql.trim() === '') return null;
  let tokens: Token[];
  try {
    tokens = whereTokens(tokeniseJql(jql));
  } catch {
    return null;
  }
  return tokens.length === 0 ? null : parse(tokens);
}

const ANY: JqlScope = { kind: 'any' };

/** 'any', with the ids it rules out when there are any (absent otherwise, so a scope with none reads `{ kind: 'any' }`). */
function anyExcept(ids: Iterable<string>): JqlScope {
  const excluded = [...new Set(ids)];
  return excluded.length === 0 ? ANY : { kind: 'any', excluded };
}

/** The ids an 'any' scope rules out ([] for any other scope). */
function excludedOf(s: JqlScope): string[] {
  return s.kind === 'any' ? s.excluded ?? [] : [];
}

/**
 * The scope of an OR (or of several saved filters, which a `filter in (...)` clause ORs): 'any' when one side is, ruling
 * out only what every 'any' side rules out and no 'set' side names (and nothing when a side is unknown: it may name
 * those projects); else 'unknown' when one side is, keeping the projects every side names when every unknown side
 * keeps them (openScope); else the union of the sets.
 */
function orScopes(parts: readonly JqlScope[]): JqlScope {
  if (parts.some((p) => p.kind === 'any')) {
    if (parts.some((p) => p.kind === 'unknown')) return ANY;
    const anys = parts.filter((p) => p.kind === 'any');
    const named = new Set(parts.flatMap((p) => (p.kind === 'set' ? p.ids : [])));
    const common = anys.slice(1).reduce((acc, p) => acc.filter((id) => excludedOf(p).includes(id)), excludedOf(anys[0]!));
    return anyExcept(common.filter((id) => !named.has(id)));
  }
  const ids = [...new Set(parts.flatMap((p) => (p.kind === 'set' || isOpen(p) ? p.ids : [])))];
  const unresolved = parts.flatMap(unresolvedOf);
  const included = parts.flatMap(includedOf);
  if (parts.some((p) => p.kind === 'unknown')) return parts.every((p) => p.kind === 'set' || isOpen(p)) ? openScope(ids, unresolved, included) : { kind: 'unknown' };
  return setScope(ids, unresolved, included);
}

/**
 * The values an AND keeps of its parts' value lists (`parts`: the AND-ed parts that name projects): a value stays named
 * only when every one of them names it, directly or through a saved filter, and counts as named directly when one of
 * them names it so.
 */
function andValues(parts: readonly JqlScope[]): { unresolved: string[]; included: string[] } {
  const named = (s: JqlScope): string[] => [...unresolvedOf(s), ...includedOf(s)].map((v) => v.trim().toLowerCase());
  const first = parts[0];
  if (first === undefined) return { unresolved: [], included: [] };
  const kept = [...unresolvedOf(first), ...includedOf(first)].filter((v) => parts.every((p) => named(p).includes(v.trim().toLowerCase())));
  const direct = (v: string): boolean => parts.some((p) => unresolvedOf(p).some((u) => u.trim().toLowerCase() === v.trim().toLowerCase()));
  return { unresolved: kept.filter(direct), included: kept.filter((v) => !direct(v)) };
}

/**
 * The project ids a project clause's literal values name (`= X`, `in (X, Y)`, `!= X`, `not in (X, Y)`: ids, keys or
 * names the snapshot records), and the values as written that name no recorded project; null when a value is a
 * function or the clause has none.
 */
function projectValues(ix: SnapshotIndex, rest: readonly Token[]): { ids: string[]; unresolved: string[] } | null {
  const values: string[] = [];
  for (let k = 0; k < rest.length; k++) {
    const t = rest[k]!;
    if (t.kind === 'lparen' || t.kind === 'rparen' || t.kind === 'comma') continue;
    if (t.kind === 'word' && rest[k + 1]?.kind === 'lparen') return null; // a function
    if (t.kind === 'word' || t.kind === 'string') values.push(t.value);
    else return null;
  }
  if (values.length === 0) return null;
  const ids: string[] = [];
  const unresolved: string[] = [];
  for (const v of values) {
    const want = v.trim().toLowerCase();
    const project = ix.snapshot.projects.find((p) => p.id === v.trim() || p.key.toLowerCase() === want || p.name.toLowerCase() === want);
    if (project) ids.push(project.id);
    // `project in (EMPTY, APPS)`: EMPTY is the keyword (P4), which names no project and is no value to report
    else if (!EMPTY_WORDS.has(want)) unresolved.push(v.trim());
  }
  return { ids: [...new Set(ids)], unresolved };
}

/** The project ids a project clause's literal values name that the snapshot records (projectValues); null as there. */
function projectValueIds(ix: SnapshotIndex, rest: readonly Token[]): string[] | null {
  return projectValues(ix, rest)?.ids ?? null;
}

/** The filters a saved-filter clause value names: by id, or by name in any letter case (a shared name names each). */
function filtersNamed(ix: SnapshotIndex, value: string): SnapshotIndex['snapshot']['filters'] {
  const v = value.trim();
  return ix.snapshot.filters.filter((f) => f.id === v || f.name.trim().toLowerCase() === v.toLowerCase());
}

/**
 * A positive `filter = N` / `filter in (N, M)` clause runs the named filters' queries [P2], so it limits the projects as
 * their where clauses do: the union over the named filters. A filter the snapshot lacks, or one already followed (a
 * loop), is unknown.
 */
function savedFilterScope(ix: SnapshotIndex, rest: readonly Token[], projectClauses: ReadonlySet<string>, seen: ReadonlySet<string>): JqlScope {
  const values = rest.filter((t) => t.kind === 'word' || t.kind === 'string');
  if (values.length === 0 || rest.some((t, k) => t.kind === 'word' && rest[k + 1]?.kind === 'lparen')) return { kind: 'unknown' };
  const scopes: JqlScope[] = [];
  for (const t of values) {
    const named = filtersNamed(ix, t.value);
    if (named.length === 0 || named.some((f) => seen.has(f.id))) return { kind: 'unknown' };
    for (const f of named) scopes.push(asIncluded(scopeOfText(ix, f.jql, projectClauses, new Set([...seen, f.id]))));
  }
  return orScopes(scopes);
}

/**
 * A saved filter's scope as the text that runs it sees it: the values its project clause names that no recorded project
 * matches are named only through the saved filter (`included`), never by the text's own project clause; Jira's
 * validation of the text that runs it did not report such a value [P2].
 */
function asIncluded(s: JqlScope): JqlScope {
  if (s.kind === 'set') return setScope(s.ids, [], [...unresolvedOf(s), ...includedOf(s)]);
  if (isOpen(s)) return openScope(s.ids, [], [...unresolvedOf(s), ...includedOf(s)]);
  return s;
}

/**
 * The lower-cased names a clause head can stand for, as Jira resolves them (src/crawl/jql-refs.ts jqlClauseNames): the
 * whole name, then, for a bracketed `name[key]`, the name alone. Jira resolves `<name>[<any key>]` to `<name>` and
 * ignores the key (`assignee[foo]`, `filter[foo]`, `Severity[Foo]` all as the bare clause, read-only on the test site,
 * 21 Dec 2026). A `name[key]` with the bracket outside the quotes (unquoted `Project[AtlassianProject]` or quoted
 * `"Project"[AtlassianProject]`) whose name is a system clause is that clause even when the whole bracketed name is a
 * custom field's clause name: custom field "Project" (cf[10042]) lists `Project[AtlassianProject]` among its clause
 * names, yet read-only probes on the test site, 22 Dec 2026, saw `Project[AtlassianProject] = PAPI` count PAPI's 2
 * issues, `"Project"[AtlassianProject] = APPS` count APPS's 12 and both spellings `is not EMPTY` every issue, as the
 * system clause `project`; only the whole quoted `"Project[AtlassianProject]"` (no base: the bracket is inside the
 * quotes) reached the custom field (it counted 0). headIs and fieldMatch read it so.
 */
function headNames(head: Token | undefined): { whole: string; base: string | null } | null {
  if (head?.kind === 'word') return { whole: head.lower, base: head.base === undefined ? null : head.base.toLowerCase() };
  if (head?.kind === 'string') return { whole: head.value.trim().toLowerCase(), base: head.base === undefined ? null : head.base.trim().toLowerCase() };
  return null;
}

/**
 * Whether a clause head resolves to one of `names` (lower-cased system clause names: the project clause, the saved-filter
 * clause): by its whole name; for a `name[key]` with the bracket outside the quotes, by the name alone, whatever custom
 * field lists the whole bracketed name (headNames: `Project[AtlassianProject]` and `"Project"[AtlassianProject]` are
 * the system clause `project`). A whole quoted `"Project[AtlassianProject]"` has no base, so only its whole name counts
 * (it is custom field "Project").
 */
function headIs(ix: SnapshotIndex, head: Token | undefined, names: ReadonlySet<string>): boolean {
  const n = headNames(head);
  if (n === null) return false;
  if (names.has(n.whole)) return true;
  return n.base !== null && names.has(n.base);
}

/** Whether a head is a `name[key]`, bracket outside the quotes, whose name is a system clause: that clause, not a custom field (headNames). */
function systemBracketHead(ix: SnapshotIndex, head: Token | undefined): boolean {
  const n = headNames(head);
  return n !== null && n.base !== null && nameIndex(ix).system.has(n.base);
}

function clauseScope(ix: SnapshotIndex, tokens: readonly Token[], projectClauses: ReadonlySet<string>, seen: ReadonlySet<string>): JqlScope {
  const [head, op, ...rest] = tokens;
  const positive = (op?.kind === 'op' && op.raw === '=') || isWord(op, 'in');
  if (positive && headIs(ix, head, FILTER_CLAUSES)) return savedFilterScope(ix, rest, projectClauses, seen);
  if (!headIs(ix, head, projectClauses)) return ANY;
  if (!positive) {
    // `project != X` / `project not in (X, Y)`: no upper bound, but every issue it matches is outside the projects it
    // names (an issue always has a project), so those it resolves are ruled out; IS, WAS ...: nothing kept
    const negated = (op?.kind === 'op' && op.raw === '!=') || (isWord(op, 'not') && isWord(rest[0], 'in'));
    if (!negated) return ANY;
    return anyExcept(projectValueIds(ix, op?.kind === 'op' ? rest : rest.slice(1)) ?? []);
  }
  // a list with some values that name no recorded project (`project in (OLDPROJ, APPS)`): Jira returns the issues of
  // the projects it knows (a read-only probe on the test site, 22 Dec 2026: `project in (GONEZZ, APPS) AND Severity is
  // not EMPTY` returned APPS's 12 issues, strict validation reporting only "The value 'GONEZZ' does not exist for the
  // field 'project'."), so the clause limits the text to those, and the others are kept to be named (filterReachNote).
  // A clause none of whose values resolves (`project = OLDPROJ`) is a set of no project with the value kept, so an OR of
  // equalities (`project = APPS OR project = OLDPROJ`, the usual hand-written form of the list) reads as the list does:
  // a read-only probe on the test site, 22 Dec 2026, counted `project = APPS OR project = GONEZZ` 12 and
  // `project = GONEZZ OR project = PAPI` 2, strict validation reporting only GONEZZ (jqlProjectScope turns a whole where
  // clause that names no resolved project back into 'unknown': the dead-project path, deadProjectClause).
  // The limit is not known when a value names a project the fieldSchemes stage warned the app cannot see, or when an
  // unresolved value may be a live project the app cannot browse (unresolvedMayBeLive): Jira returns that project's
  // issues too, and a change that reaches it may change them. In the second case the projects that resolve are kept
  // all the same (openScope), as Jira returns their issues whatever the other value is (the same probe), so the row
  // names them and says what else the clause names (dependents.ts unresolvedProjectsNote)
  const values = projectValues(ix, rest);
  if (values === null || (values.ids.length === 0 && values.unresolved.length === 0)) return { kind: 'unknown' };
  if (values.unresolved.length > 0) {
    const unseen = unseenNames(ix);
    if (values.unresolved.some((v) => unseen.has(v.toLowerCase()))) return { kind: 'unknown' };
    if (unresolvedMayBeLive(ix)) return openScope(values.ids, values.unresolved);
  }
  return setScope(values.ids, values.unresolved);
}

/** src/crawl/shared.ts addWarning: the last warning of a stage that dropped some past its cap. */
const WARNINGS_CUT_RE = /^… and \d+ more warnings? not kept$/;

/**
 * Whether a project clause value that matches no recorded project may still be a live project the app cannot browse
 * (dependents.ts unrecordedProject 'unknown'): always on a field-configuration site, where nothing tells a deleted
 * project from one the app cannot see, and on a field-schemes site whose fieldSchemes stage did not finish or dropped
 * warnings. On a field-schemes snapshot whose stage finished and kept every warning, a live company-managed project the
 * app cannot see is named in a warning (unseenNames), so any other value names no live project.
 */
function unresolvedMayBeLive(ix: SnapshotIndex): boolean {
  if (ix.fieldModel !== 'fieldSchemes') return true;
  const stage = ix.snapshot.stages.fieldSchemes;
  const last = stage?.warnings[stage.warnings.length - 1];
  return stage?.status !== 'done' || (last !== undefined && WARNINGS_CUT_RE.test(last));
}

/** `NOT project = X` / `NOT project in (X, Y)`: the project ids it rules out ([] for any other NOT). */
function notScope(ix: SnapshotIndex, part: Expr, projectClauses: ReadonlySet<string>): JqlScope {
  if (part.kind !== 'clause') return ANY;
  const [head, op, ...rest] = part.tokens;
  if (!headIs(ix, head, projectClauses)) return ANY;
  if (!((op?.kind === 'op' && op.raw === '=') || isWord(op, 'in'))) return ANY;
  return anyExcept(projectValueIds(ix, rest) ?? []);
}

function scopeOfExpr(ix: SnapshotIndex, e: Expr, projectClauses: ReadonlySet<string>, seen: ReadonlySet<string>): JqlScope {
  if (e.kind === 'clause') return clauseScope(ix, e.tokens, projectClauses, seen);
  // a negated limit is no upper bound: NOT project = A can be any other project, but never A
  if (e.kind === 'not') return notScope(ix, e.part, projectClauses);
  const parts = e.parts.map((p) => scopeOfExpr(ix, p, projectClauses, seen));
  if (e.kind === 'and') {
    // an AND-ed negated project clause rules its projects out of whatever the other parts allow
    const excluded = new Set(parts.flatMap(excludedOf));
    const sets = parts.filter((p): p is { kind: 'set'; ids: string[]; unresolved?: string[]; included?: string[] } => p.kind === 'set');
    if (sets.length > 0) {
      const ids = sets.slice(1).reduce((acc, s) => acc.filter((id) => s.ids.includes(id)), sets[0]!.ids);
      // a value no recorded project matches stays named only when every AND-ed list names it
      const values = andValues(sets);
      return setScope(ids.filter((id) => !excluded.has(id)), values.unresolved, values.included);
    }
    const unknowns = parts.filter((p) => p.kind === 'unknown');
    if (unknowns.length === 0) return anyExcept(excluded);
    // the projects every AND-ed open part names, when every unknown part keeps them (openScope)
    if (!unknowns.every(isOpen)) return { kind: 'unknown' };
    const ids = unknowns.slice(1).reduce((acc, u) => acc.filter((id) => isOpen(u) && u.ids.includes(id)), isOpen(unknowns[0]!) ? unknowns[0].ids : []);
    const values = andValues(unknowns);
    return openScope(ids.filter((id) => !excluded.has(id)), values.unresolved, values.included);
  }
  return orScopes(parts);
}

function scopeOfText(ix: SnapshotIndex, jql: string, projectClauses: ReadonlySet<string>, seen: ReadonlySet<string>): JqlScope {
  const tokens = whereTokens(tokeniseJql(jql));
  if (tokens.length === 0) return ANY;
  return scopeOfExpr(ix, parse(tokens), projectClauses, seen);
}

/**
 * The project limit of a JQL text's where clause (README "The impact engine": a filter's reach). An AND-ed positive
 * saved-filter clause (`filter = 10097`) limits it as the named filter's own where clause does [P2].
 */
export function jqlProjectScope(ix: SnapshotIndex, jql: string): JqlScope {
  const system = ix.snapshot.systemFields.find((f) => f.id === 'project');
  const projectClauses = new Set(['project', ...(system?.clauseNames ?? [])].map((n) => n.trim().toLowerCase()));
  const scope = scopeOfText(ix, jql, projectClauses, new Set());
  // a where clause whose project limit names only values no recorded project answers to (`project = OLDPROJ`, or an OR
  // of such clauses, or a saved filter that names only such values) returns no issue if they were deleted, and the
  // issues of live projects the app cannot see if not: never "no project", so it stays unknown and the dead-project rows
  // say both cases (deadProjectClause); an open scope that keeps no project is a plain unknown
  if (scope.kind === 'set' && scope.ids.length === 0 && (unresolvedOf(scope).length > 0 || includedOf(scope).length > 0)) return { kind: 'unknown' };
  return isOpen(scope) && scope.ids.length === 0 ? { kind: 'unknown' } : scope;
}

/**
 * The values, as written, of the project clauses anywhere in a JQL text's where clause (`project = X`, `in`, `!=`,
 * `not in`) that match no project the snapshot records (projectValues: not EMPTY, not a function), each once. Jira's
 * strict validation reports such a value unless some project answers to it ("The value 'GONEZZ' does not exist for the
 * field 'project'.", read-only on the test site, 22 Dec 2026), so a text that names one does not "stay valid": it already
 * fails. Saved-filter clauses are not followed.
 */
export function unmatchedProjectValues(ix: SnapshotIndex, jql: string | null | undefined): string[] {
  const e = whereExpr(jql);
  if (e === null) return [];
  const system = ix.snapshot.systemFields.find((f) => f.id === 'project');
  const projectClauses = new Set(['project', ...(system?.clauseNames ?? [])].map((n) => n.trim().toLowerCase()));
  const out: string[] = [];
  const walk = (x: Expr): void => {
    if (x.kind === 'not') walk(x.part);
    else if (x.kind !== 'clause') x.parts.forEach(walk);
    else {
      const [head, op, ...rest] = x.tokens;
      if (!headIs(ix, head, projectClauses)) return;
      const values = (op?.kind === 'op' && (op.raw === '=' || op.raw === '!=')) || isWord(op, 'in') ? projectValues(ix, rest)
        : isWord(op, 'not') && isWord(rest[0], 'in') ? projectValues(ix, rest.slice(1)) : null;
      for (const v of values?.unresolved ?? []) if (!out.some((o) => o.toLowerCase() === v.toLowerCase())) out.push(v);
    }
  };
  walk(e);
  return out;
}

/**
 * An AND-ed positive project clause (`project = OLDPROJ`, `project in (A, B)`) whose every value matches no project the
 * snapshot records and no project the fieldSchemes stage warned the app cannot see: `clause` is the clause name as the
 * text writes it (Jira's error names it so), `values` the values as written.
 */
export interface DeadProjectClause {
  clause: string;
  values: string[];
}

/**
 * The projects the fieldSchemes stage warned the app cannot see (src/crawl/field-schemes.ts unseenProjectWarning):
 * their ids and keys, lower-cased. Such a project is not deleted (Jira lists it on a field scheme), so a clause naming
 * it is not one that already fails.
 */
const UNSEEN_WARNING_RE = /^fieldSchemes: no project (?:(\S+) \((\d+)\)|(\d+)) is visible to the app, but it uses field scheme /;

function unseenNames(ix: SnapshotIndex): Set<string> {
  const out = new Set<string>();
  for (const w of ix.snapshot.stages.fieldSchemes?.warnings ?? []) {
    const m = UNSEEN_WARNING_RE.exec(w);
    if (m === null) continue;
    for (const v of [m[1], m[2], m[3]]) if (v !== undefined) out.add(v.toLowerCase());
  }
  return out;
}

/** One clause: a positive project clause whose literal values all match no project known to the snapshot. */
function deadClause(ix: SnapshotIndex, tokens: readonly Token[], projectClauses: ReadonlySet<string>, unseen: ReadonlySet<string>): DeadProjectClause | null {
  const [head, op, ...rest] = tokens;
  if (!headIs(ix, head, projectClauses)) return null;
  if (!((op?.kind === 'op' && op.raw === '=') || isWord(op, 'in'))) return null;
  const values: string[] = [];
  for (let k = 0; k < rest.length; k++) {
    const t = rest[k]!;
    if (t.kind === 'lparen' || t.kind === 'rparen' || t.kind === 'comma') continue;
    if (t.kind === 'word' && rest[k + 1]?.kind === 'lparen') return null; // a function: its values are not known
    if (t.kind === 'word' && EMPTY_WORDS.has(t.lower)) return null;
    if (t.kind !== 'word' && t.kind !== 'string') return null;
    values.push(t.value);
  }
  if (values.length === 0) return null;
  for (const v of values) {
    const want = v.trim().toLowerCase();
    if (unseen.has(want)) return null;
    if (ix.snapshot.projects.some((p) => p.id === v.trim() || p.key.toLowerCase() === want || p.name.toLowerCase() === want)) return null;
  }
  // `project[x] = OLD` is the clause `project` (headIs): Jira's error is taken to name it without the key, as it names a
  // bracketed field (writtenName)
  const written = head?.kind === 'word' || head?.kind === 'string' ? (projectClauses.has(headNames(head)?.whole ?? '') ? head.value : head.base ?? head.value) : 'project';
  return { clause: written, values };
}

function deadOf(ix: SnapshotIndex, e: Expr, projectClauses: ReadonlySet<string>, unseen: ReadonlySet<string>): DeadProjectClause | null {
  if (e.kind === 'clause') return deadClause(ix, e.tokens, projectClauses, unseen);
  if (e.kind === 'not') return null;
  const parts = e.parts.map((p) => deadOf(ix, p, projectClauses, unseen));
  if (e.kind === 'and') return parts.find((p): p is DeadProjectClause => p !== null) ?? null;
  // an OR is dead only when every side is
  if (parts.some((p) => p === null)) return null;
  const known = parts as DeadProjectClause[];
  return { clause: known[0]!.clause, values: [...new Set(known.flatMap((p) => p.values))] };
}

/**
 * Whether the where clause has an AND-ed positive project clause (or an OR of such clauses) that names only projects
 * the app knows nothing of: none the projects stage recorded, none the fieldSchemes stage warned about (DeadProjectClause).
 * Read-only probe on the test site, 21 Dec 2026: strict validation of
 * `project = CTSSW AND Severity = "S1 Critical"` (CTSSW is in the trash) gave "The value 'CTSSW' does not exist for the
 * field 'project'.", the clause name as written (`Project = ...` gave 'Project'), one error per value; `project =
 * 10000` gave "A value with ID '10000' does not exist for the field 'project'."; search answered 200 with no issues.
 * Jira gives the same error for a project the caller cannot browse, so such a project may also be live. A saved-filter
 * clause (`filter = 10000`) is not followed: strict validation gave no error for it [P2]. Null otherwise.
 */
export function deadProjectClause(ix: SnapshotIndex, jql: string): DeadProjectClause | null {
  const tokens = whereTokens(tokeniseJql(jql));
  if (tokens.length === 0) return null;
  const system = ix.snapshot.systemFields.find((f) => f.id === 'project');
  const projectClauses = new Set(['project', ...(system?.clauseNames ?? [])].map((n) => n.trim().toLowerCase()));
  return deadOf(ix, parse(tokens), projectClauses, unseenNames(ix));
}

const EMPTY_WORDS = new Set(['empty', 'null']);

/**
 * How a clause's head token names the field: 'id' for cf[N], customfield_N or "cf[N]"; 'name' for one of its clause
 * names no other field shares; null when it does not name the field. A bracketed `name[key]` is read as the crawl reads
 * it (src/crawl/jql-refs.ts refsOf): the whole name first (`Severity[Dropdown]` is one of Severity's clause names), and
 * when no custom field answers to that, the name alone, since Jira resolves `<name>[<any key>]` to `<name>` and ignores
 * the key (`Severity[Foo] = "S1 Critical"` counted the same 3 issues as `Severity = ...` on the test site, 21 Dec 2026).
 * `customfield_N[key]` is not the field (it counted 0 there); a quoted `"cf[N]"[key]` is. An unquoted `name[key]` whose
 * name is a system clause names no custom field, not even one that lists the whole bracketed name (headNames).
 */
function fieldMatch(ix: SnapshotIndex, head: Token | undefined, field: FieldRec): 'name' | 'id' | null {
  const n = /^customfield_(\d+)$/.exec(field.id)?.[1];
  if (head?.kind === 'cf') return n !== undefined && head.numericId === n ? 'id' : null;
  const names = headNames(head);
  if (names === null) return null;
  // unquoted `Project[AtlassianProject]` is the system clause `project`, not custom field "Project" (headNames)
  if (systemBracketHead(ix, head)) return null;
  const byKey = (key: string, idForm: boolean): 'name' | 'id' | null | 'other' => {
    if (n !== undefined && ((idForm && key === `customfield_${n}`) || key === `cf[${n}]`)) return 'id';
    // one lookup per head (nameIndex), not a scan of every custom field: a site may have thousands
    const names = nameIndex(ix);
    const answering = names.byName.get(key) ?? [];
    if (!answersTo(ix, field, key)) return answering.length > 0 ? 'other' : null;
    // a system clause wins over a custom field's name; a name several custom fields share may mean another one
    if (names.system.has(key)) return 'other';
    return answering.some((id) => id !== field.id) ? 'other' : 'name';
  };
  const whole = byKey(names.whole, true);
  if (whole !== null || names.base === null) return whole === 'other' ? null : whole;
  const base = byKey(names.base, false);
  return base === 'other' ? null : base;
}

/**
 * Whether a clause head may name the field: namesField, or one of its JQL names that another field shares (Jira
 * resolves which field such a name means, and which one it picks was not read, so it may be this one).
 */
function mayNameField(ix: SnapshotIndex, head: Token | undefined, field: FieldRec): boolean {
  if (namesField(ix, head, field)) return true;
  // unquoted `Project[AtlassianProject]` is the system clause `project` (headNames), so it may name no custom field
  if (systemBracketHead(ix, head)) return false;
  const n = headNames(head);
  return n !== null && (answersTo(ix, field, n.whole) || (n.base !== null && answersTo(ix, field, n.base)));
}

function whereNames(ix: SnapshotIndex, e: Expr, field: FieldRec, seen: ReadonlySet<string>): boolean {
  if (e.kind === 'not') return whereNames(ix, e.part, field, seen);
  if (e.kind !== 'clause') return e.parts.some((p) => whereNames(ix, p, field, seen));
  const [head] = e.tokens;
  if (mayNameField(ix, head, field)) return true;
  if (!headIs(ix, head, FILTER_CLAUSES)) return false;
  // `filter = 10052` runs 10052's query [P2]: its where clause counts as this one's
  return e.tokens.slice(2).some((t) => (t.kind === 'word' || t.kind === 'string')
    && filtersNamed(ix, t.value).some((f) => !seen.has(f.id) && whereNamesField(ix, f.jql, field, new Set([...seen, f.id]))));
}

/**
 * Whether a JQL text's where clause (not its ORDER BY) has a clause that names, or may name, the field, here or in a
 * saved filter a `filter = N` clause runs. False for a text that names the field only to sort by it.
 */
export function whereNamesField(ix: SnapshotIndex, jql: string, field: FieldRec, seen: ReadonlySet<string> = new Set()): boolean {
  const tokens = whereTokens(tokeniseJql(jql));
  if (tokens.length === 0) return false;
  return whereNames(ix, parse(tokens), field, seen);
}

/**
 * Whether a JQL text's ORDER BY has a sort key that names, or may name, the field (mayNameField, as whereNamesField
 * reads a clause head): `... ORDER BY Severity ASC, created DESC`.
 */
export function orderByNamesField(ix: SnapshotIndex, jql: string, field: FieldRec): boolean {
  const tokens = tokeniseJql(jql);
  const where = whereTokens(tokens);
  if (where.length === tokens.length) return false;
  // after ORDER BY: sort keys split by commas, each led by the field it sorts by
  let atKey = true;
  for (const t of tokens.slice(where.length + 2)) {
    if (t.kind === 'comma') {
      atKey = true;
      continue;
    }
    if (atKey && mayNameField(ix, t, field)) return true;
    atKey = false;
  }
  return false;
}

/** Whether a clause's head token names the field: cf[N], customfield_N, "cf[N]", or one of its clause names no other field shares (fieldMatch). */
function namesField(ix: SnapshotIndex, head: Token | undefined, field: FieldRec): boolean {
  return fieldMatch(ix, head, field) !== null;
}

/**
 * Whether one clause on the field can match only issues that hold a value in it. Read-only probe on the test site, 20 Dec 2026,
 * in PAPI and PDASH, whose field scheme does not hold Severity: `is EMPTY`,
 * `= EMPTY` and `in (EMPTY, ...)` matched all 3 issues; `= v`, `!= v`, `not in (v)`, `is not EMPTY`, `~`, `!~`,
 * `NOT F = v` and `NOT F is EMPTY` matched none. WAS and CHANGED read history, so they are not counted as needing a value.
 */
function clauseNeedsValue(tokens: readonly Token[], negated: boolean): boolean {
  const [, op, ...rest] = tokens;
  const not = isWord(rest[0], 'not');
  const symbol = op?.kind === 'op' ? op.raw : null;
  // =, ~, <, >, <=, >=, IN, IS: the forms that match empty issues when EMPTY is among their values
  const positive = (symbol !== null && ['=', '~', '<', '>', '<=', '>='].includes(symbol)) || isWord(op, 'in') || (isWord(op, 'is') && !not);
  // !=, !~, NOT IN, IS NOT: Jira never matches an empty value with them
  const negative = symbol === '!=' || symbol === '!~' || (isWord(op, 'not') && isWord(rest[0], 'in')) || (isWord(op, 'is') && not);
  const hasEmpty = rest.some((t) => t.kind === 'word' && EMPTY_WORDS.has(t.lower));
  // NOT F = v was seen to behave as F != v, and NOT F is EMPTY as F is not EMPTY; a negated negative form is not counted
  if (negated) return positive;
  return negative || (positive && !hasEmpty);
}

/** Whether every issue a JQL expression matches holds a value in the field (an upper bound: false when unsure). */
function needsValue(ix: SnapshotIndex, e: Expr, field: FieldRec, seen: ReadonlySet<string>, negated = false): boolean {
  // a NOT over a group (or over another NOT) is not counted
  if (e.kind === 'not') return !negated && e.part.kind === 'clause' && needsValue(ix, e.part, field, seen, true);
  if (e.kind !== 'clause') return e.kind === 'and' ? e.parts.some((p) => needsValue(ix, p, field, seen)) : e.parts.every((p) => needsValue(ix, p, field, seen));
  const [head, op] = e.tokens;
  if (namesField(ix, head, field)) return clauseNeedsValue(e.tokens, negated);
  // `filter = 10052` runs 10052's query [P2]: it needs a value when every filter it names does
  if (negated || !headIs(ix, head, FILTER_CLAUSES) || !((op?.kind === 'op' && op.raw === '=') || isWord(op, 'in'))) return false;
  const values = e.tokens.slice(2).filter((t) => t.kind === 'word' || t.kind === 'string');
  if (values.length === 0) return false;
  return values.every((t) => {
    const v = t.value.trim();
    const named = ix.snapshot.filters.filter((f) => f.id === v || f.name.trim().toLowerCase() === v.toLowerCase());
    return named.length > 0 && named.every((f) => !seen.has(f.id) && requiresFieldValue(ix, f.jql, field, new Set([...seen, f.id])));
  });
}

/**
 * Whether a JQL text's where clause can match only issues that hold a value in the field: some AND-ed clause on it
 * uses a value operator (every part of an OR must). `F is EMPTY`, `F = EMPTY` or `F in (EMPTY, ...)` match issues in
 * projects whose field scheme does not hold F, so they do not count (seen on the test site, clauseNeedsValue).
 */
export function requiresFieldValue(ix: SnapshotIndex, jql: string, field: FieldRec, seen: ReadonlySet<string> = new Set()): boolean {
  const tokens = whereTokens(tokeniseJql(jql));
  if (tokens.length === 0) return false;
  return needsValue(ix, parse(tokens), field, seen);
}

/** A clause on the field that asks for an empty value: `F is EMPTY`, `F = EMPTY`, `F in (EMPTY, ...)` (not negated). */
function emptyClauseKind(tokens: readonly Token[]): 'onlyEmpty' | 'withEmpty' | null {
  const [, op, ...rest] = tokens;
  const not = isWord(rest[0], 'not');
  const asks = (op?.kind === 'op' && op.raw === '=') || isWord(op, 'in') || (isWord(op, 'is') && !not);
  if (!asks) return null;
  const values = rest.filter((t) => t.kind === 'word' || t.kind === 'string' || t.kind === 'cf');
  const empties = values.filter((t) => t.kind === 'word' && EMPTY_WORDS.has(t.lower));
  if (empties.length === 0) return null;
  return empties.length === values.length ? 'onlyEmpty' : 'withEmpty';
}

/**
 * A NOT over a single clause on the field whose own form only asks for a value (`NOT F is not EMPTY`, `NOT F != EMPTY`,
 * `NOT F not in (EMPTY)`): it matches exactly the issues `F is EMPTY` matches, so it counts as an 'onlyEmpty' clause.
 * A read-only probe on the test site, 21 Dec 2026 (approximate count): `cf[10114] is EMPTY`,
 * `NOT cf[10114] is not EMPTY` and `NOT cf[10114] != EMPTY` all 4 site-wide (`is not EMPTY` 19); on the trashed
 * cf[10053] all three 0. The mirror of "NOT F is EMPTY behaves as F is not EMPTY" (notEmptyClause). A NOT over a group
 * or over another NOT is not counted.
 */
function negatedNotEmpty(ix: SnapshotIndex, e: Extract<Expr, { kind: 'not' }>, field: FieldRec): boolean {
  return e.part.kind === 'clause' && namesField(ix, e.part.tokens[0], field) && notEmptyClause(e.part.tokens, false);
}

/** Whether every issue the expression matches must pass a clause on the field that asks only for an empty value. */
function allThroughEmpty(ix: SnapshotIndex, e: Expr, field: FieldRec): boolean {
  if (e.kind === 'not') return negatedNotEmpty(ix, e, field);
  if (e.kind !== 'clause') return e.kind === 'and' ? e.parts.some((p) => allThroughEmpty(ix, p, field)) : e.parts.every((p) => allThroughEmpty(ix, p, field));
  return namesField(ix, e.tokens[0], field) && emptyClauseKind(e.tokens) === 'onlyEmpty';
}

/**
 * Whether the expression has a clause on the field that asks for an empty value (alone or among others): outside any
 * NOT, or written as a NOT over a clause that only asks for a value (negatedNotEmpty).
 */
function anyThroughEmpty(ix: SnapshotIndex, e: Expr, field: FieldRec): boolean {
  if (e.kind === 'not') return negatedNotEmpty(ix, e, field);
  if (e.kind !== 'clause') return e.parts.some((p) => anyThroughEmpty(ix, p, field));
  return namesField(ix, e.tokens[0], field) && emptyClauseKind(e.tokens) !== null;
}

/**
 * How a JQL text's where clause relies on an empty value of the field [P3: on the test site, `cf[10053] is EMPTY` on a field
 * in the trash matched no issue]: 'all' when every issue it matches must pass a clause such as `F is EMPTY`, `F = EMPTY`
 * or `F in (EMPTY)` (AND-ed, or on every side of an OR), so such a text matches none once that clause matches none;
 * 'some' when such a clause (or `F in (EMPTY, v)`) is there but other issues can match without it; 'none' otherwise.
 * A NOT over a clause that asks for an empty value is not counted (`NOT F is EMPTY` asks for a value); a NOT over a
 * clause that only asks for a value is (`NOT F is not EMPTY` asks for an empty one); a NOT over a group is not.
 * Saved-filter clauses are not followed.
 */
export function emptyClauseUse(ix: SnapshotIndex, jql: string, field: FieldRec): 'all' | 'some' | 'none' {
  const tokens = whereTokens(tokeniseJql(jql));
  if (tokens.length === 0) return 'none';
  const e = parse(tokens);
  if (allThroughEmpty(ix, e, field)) return 'all';
  return anyThroughEmpty(ix, e, field) ? 'some' : 'none';
}

/**
 * The name a JQL field token writes, as Jira's strict validation names it in its error: unquoted and unescaped, the way
 * the tokeniser reads it (single or double quotes, \<char> and \uXXXX escapes). A read-only probe on the test site,
 * 21 Dec 2026: `'Nonexistent zq field' = 'x'`, `Nonexistent\ zq\ field = "x"` and
 * `"Nonexistent\ zq\ field" = "x"` all gave "Field 'Nonexistent zq field' does not exist ...", `Nonexistent\u0020zq`
 * gave 'Nonexistent zq'. A cf[N] (or anything that is not one word or one quoted string) is kept as written, trimmed.
 * A bracketed key after a word or after a closing quote (`Severity[Dropdown]`, `Severity [Dropdown]`,
 * `"Severity"[Dropdown]`, `Severity[Foo]`) is left out: for a field in the trash and for never-existing names strict
 * validation named only the name before the brackets ("Field 'Severity' does not exist ...", "Not able to sort using
 * field 'Severity'."), read-only on the test site, 21 Dec 2026. A whole quoted string keeps its brackets
 * (`"Severity[Dropdown]"` gave 'Severity[Dropdown]').
 */
export function writtenName(asWritten: string): string {
  const text = asWritten.trim();
  const tokens = tokeniseJql(text);
  const only = tokens.length === 1 ? tokens[0] : undefined;
  if (only !== undefined && only.start === 0 && only.end === text.length && (only.kind === 'string' || only.kind === 'word')) return only.base ?? only.value;
  return text;
}

/**
 * The names a by-name reference can stand for, lower-cased, in the order Jira resolves them: the whole name, then, for
 * a bracketed `name[key]`, the name alone (src/crawl/jql-refs.ts jqlClauseNames). Not trimmed beyond the token's own.
 */
function writtenKeys(asWritten: string): string[] {
  const text = asWritten.trim();
  const tokens = tokeniseJql(text);
  const only = tokens.length === 1 ? tokens[0] : undefined;
  if (only === undefined || only.start !== 0 || only.end !== text.length || (only.kind !== 'string' && only.kind !== 'word')) return [text.toLowerCase()];
  return only.base === undefined ? [only.value.trim().toLowerCase()] : [only.value.trim().toLowerCase(), only.base.trim().toLowerCase()];
}

/**
 * The other custom fields in the snapshot (trashed fields are not in it) that answer to the name a by-name reference
 * writes: one of their JQL clause names equals it, in any letter case (for `name[key]`, the whole name when some custom
 * field answers to it, else the name alone, as the crawl resolves it). The crawl indexes such a shared name under every
 * one of those fields and notes that Jira resolves which one the query means (src/crawl/jql-refs.ts refsOf). Empty for
 * a reference by id.
 */
export function otherFieldsNamed(ix: SnapshotIndex, field: FieldRec, ref: { form: string; asWritten: string }): FieldRec[] {
  if (ref.form !== 'NAME') return [];
  for (const key of writtenKeys(ref.asWritten)) {
    if (key === '') continue;
    const answering = fieldsAnswering(ix, key);
    if (answering.length > 0) return answering.filter((f) => f.id !== field.id);
  }
  return [];
}

/** Whether a by-name reference says this lower-cased name: its whole name or, for `name[key]`, the name alone. */
export function saysName(asWritten: string, key: string): boolean {
  return writtenKeys(asWritten).includes(key);
}

/** Whether a clause's head names the field by one of its names (not by cf[N] or customfield_N): namesField, by name. */
function namesFieldByName(ix: SnapshotIndex, head: Token | undefined, field: FieldRec): boolean {
  return fieldMatch(ix, head, field) === 'name';
}

/** A truth value of Jira's search: true, false, or unknown (a clause on a name Jira does not know). */
type Truth = 'T' | 'F' | 'U';

const kleeneAnd = (a: Truth, b: Truth): Truth => (a === 'F' || b === 'F' ? 'F' : a === 'U' || b === 'U' ? 'U' : 'T');
const kleeneOr = (a: Truth, b: Truth): Truth => (a === 'T' || b === 'T' ? 'T' : a === 'U' || b === 'U' ? 'U' : 'F');

/**
 * The truth values the expression can take for an issue once every clause on the field by name is unknown, every other
 * clause being free to be true or false. Read-only probes on the test site, 21 Dec 2026 (docs/jira-behaviour-evidence.md
 * P3c; approximate count in APPS, 12 issues,
 * none with priority Highest), for a trashed name (ct-seed-affected-services) and a never-existing one, search behaves
 * as three-valued logic with such a clause unknown: `F ~ "a*"` and `NOT F ~ "a*"` counted 0; `(F ... OR G)` returned
 * G's issues; `NOT (F = "x" OR priority = Highest)` counted 0 (`NOT priority = Highest` alone counted 12), for `~`,
 * `is EMPTY` and `is not EMPTY` clauses too; `NOT (F = "x" AND priority = Highest)` counted 12, the issues where the
 * group's other clause is false. Unknown AND false is false, unknown OR true is true, NOT unknown is unknown.
 */
function nameTruths(ix: SnapshotIndex, e: Expr, field: FieldRec, ownIdUnknown = false): Set<Truth> {
  if (e.kind === 'clause') {
    const unknown = namesFieldByName(ix, e.tokens[0], field) || (ownIdUnknown && namesField(ix, e.tokens[0], field));
    return new Set<Truth>(unknown ? ['U'] : ['T', 'F']);
  }
  if (e.kind === 'not') return new Set([...nameTruths(ix, e.part, field, ownIdUnknown)].map((v): Truth => (v === 'T' ? 'F' : v === 'F' ? 'T' : 'U')));
  const join = e.kind === 'and' ? kleeneAnd : kleeneOr;
  let acc: Set<Truth> | null = null;
  for (const part of e.parts) {
    const vs = nameTruths(ix, part, field, ownIdUnknown);
    if (acc === null) { acc = vs; continue; }
    const next = new Set<Truth>();
    for (const a of acc) for (const b of vs) next.add(join(a, b));
    acc = next;
  }
  return acc ?? new Set<Truth>(['T', 'F']);
}

/**
 * Whether no issue can match once the clauses on the field by name are unknown (nameTruths never true): the clause is
 * AND-ed, under a NOT over that one clause, on every side of an OR, or in an OR group under a NOT. An issue that still
 * matches matched before too (three-valued logic only loses matches), so otherwise the text loses only what it matched
 * through that clause.
 */
function allThroughName(ix: SnapshotIndex, e: Expr, field: FieldRec): boolean {
  return !nameTruths(ix, e, field).has('T');
}

/** Whether the expression has a clause on the field by name anywhere; `underGroupNot` when one sits under a NOT over a group. */
function nameClauses(ix: SnapshotIndex, e: Expr, field: FieldRec, inGroupNot: boolean, out: { any: boolean; underGroupNot: boolean }): void {
  if (e.kind === 'not') nameClauses(ix, e.part, field, inGroupNot || e.part.kind !== 'clause', out);
  else if (e.kind !== 'clause') for (const p of e.parts) nameClauses(ix, p, field, inGroupNot, out);
  else if (namesFieldByName(ix, e.tokens[0], field)) {
    out.any = true;
    if (inGroupNot) out.underGroupNot = true;
  }
}

/**
 * How a JQL text's where clause relies on a clause that names the field by name, once Jira no longer knows that name
 * (a delete; a rename once search stops matching the old name): 'all' when no issue can match (allThroughName), so the
 * text matches none; 'some' when it can still match issues through its other clauses, so it loses only what it
 * matched through that clause; 'none' when the parser finds no such clause (the caller keeps its own reading).
 * `underGroupNot`: a 'some' text whose clause on the name sits under a NOT over a group, where "the clauses OR-ed with
 * it still return their issues" does not describe what is kept (a NOT over an AND group keeps the issues its other
 * clauses rule out). Saved-filter clauses are not followed.
 */
export function byNameClauseUse(ix: SnapshotIndex, jql: string, field: FieldRec): { use: 'all' | 'some' | 'none'; underGroupNot: boolean } {
  const tokens = whereTokens(tokeniseJql(jql));
  if (tokens.length === 0) return { use: 'none', underGroupNot: false };
  const e = parse(tokens);
  const found = { any: false, underGroupNot: false };
  nameClauses(ix, e, field, false, found);
  if (!found.any) return { use: 'none', underGroupNot: false };
  return allThroughName(ix, e, field) ? { use: 'all', underGroupNot: false } : { use: 'some', underGroupNot: found.underGroupNot };
}

/** Whether the expression has a clause on the field by cf[N] or customfield_N (not by one of its names). */
function hasOwnIdClause(ix: SnapshotIndex, e: Expr, field: FieldRec): boolean {
  if (e.kind === 'not') return hasOwnIdClause(ix, e.part, field);
  if (e.kind !== 'clause') return e.parts.some((p) => hasOwnIdClause(ix, p, field));
  return namesField(ix, e.tokens[0], field) && !namesFieldByName(ix, e.tokens[0], field);
}

/**
 * For a delete, a text byNameClauseUse calls 'some' (it can match issues without its clause on the name): how the
 * issues it can still match rely on the field's own clauses by cf[N]. [E4] a `~` clause by cf[N] still returned the
 * stored values in the 30 s after the trash; [P3, P3b] on fields in the trash for a month every
 * cf[N] clause tried matched no issue, `is EMPTY` and `is not EMPTY` included, so such a clause is then taken as
 * unknown, as a clause on an unknown name is. 'all': once those clauses match nothing too, no issue can match (every
 * match needs the name clause or a cf[N] clause on the field: `Severity = x OR cf[10114] = y`), so the text may keep
 * some issues at first and later return none; 'some': a cf[N] clause on the field is there, but clauses on other
 * fields can still match; 'none': the where clause has no cf[N] clause on the field. Saved-filter clauses are not
 * followed.
 */
export function ownIdClauseUse(ix: SnapshotIndex, jql: string, field: FieldRec): 'all' | 'some' | 'none' {
  const tokens = whereTokens(tokeniseJql(jql));
  if (tokens.length === 0) return 'none';
  const e = parse(tokens);
  if (!hasOwnIdClause(ix, e, field)) return 'none';
  return nameTruths(ix, e, field, true).has('T') ? 'some' : 'all';
}

/**
 * Whether a clause on the field only asks for a value, naming none: `F is not EMPTY`, `F != EMPTY`, `F not in (EMPTY)`,
 * or, under a NOT, `F is EMPTY`, `F = EMPTY`, `F in (EMPTY)` (NOT F is EMPTY was seen to behave as F is not EMPTY).
 */
function notEmptyClause(tokens: readonly Token[], negated: boolean): boolean {
  if (negated) return emptyClauseKind(tokens) === 'onlyEmpty';
  const [, op, ...rest] = tokens;
  let values: readonly Token[];
  if (isWord(op, 'is') && isWord(rest[0], 'not')) values = rest.slice(1);
  else if (isWord(op, 'not') && isWord(rest[0], 'in')) values = rest.slice(1);
  else if (op?.kind === 'op' && op.raw === '!=') values = rest;
  else return false;
  const named = values.filter((t) => t.kind === 'word' || t.kind === 'string' || t.kind === 'cf');
  return named.length > 0 && named.every((t) => t.kind === 'word' && EMPTY_WORDS.has(t.lower));
}

/** The clauses on the field in an expression, each with whether an odd number of NOTs stands over it. */
function fieldClauses(ix: SnapshotIndex, e: Expr, field: FieldRec, negated: boolean, out: { tokens: Token[]; negated: boolean }[]): void {
  if (e.kind === 'not') fieldClauses(ix, e.part, field, !negated, out);
  else if (e.kind !== 'clause') for (const p of e.parts) fieldClauses(ix, p, field, negated, out);
  else if (namesField(ix, e.tokens[0], field)) out.push({ tokens: e.tokens, negated });
}

/**
 * Whether a JQL text's where clause names the field and every clause on it only asks for a value (`F is not EMPTY`,
 * `F != EMPTY`, `F not in (EMPTY)`, `NOT F is EMPTY`). Filter 10053's `cf[10114] is not EMPTY` is one: E4 tried only a
 * `~` clause by cf[N] on a field in the trash, and P3 an EMPTY clause, so the delete sentence for this case says it was
 * not tested. Saved-filter clauses are not followed.
 */
export function onlyNotEmptyClauses(ix: SnapshotIndex, jql: string, field: FieldRec): boolean {
  const tokens = whereTokens(tokeniseJql(jql));
  if (tokens.length === 0) return false;
  const clauses: { tokens: Token[]; negated: boolean }[] = [];
  fieldClauses(ix, parse(tokens), field, false, clauses);
  return clauses.length > 0 && clauses.every((c) => notEmptyClause(c.tokens, c.negated));
}

/**
 * The projects a JQL text can return issues from, for one field: its project clause when it has one; with none, the
 * projects where the field is available when the text (or one AND-ed to it: a board's sub-filter or quick filter) can
 * match only issues that hold a value in the field (requiresFieldValue) and it is available in some project, else every
 * project: an `is EMPTY` clause, an
 * OR with another clause, or a field named only in ORDER BY can return issues from anywhere. Null when the clause
 * limits the projects to values the snapshot cannot resolve. A list that names a project the app can see beside a value
 * that may be a live project it cannot browse (`project in (OLDPROJ, ITS)`, an open scope) covers the projects it
 * resolves: no other recorded project can answer to that value, so of the projects the app can see the text returns
 * issues only from those (the row's note names the value: dependents.ts unresolvedProjectsNote).
 */
export function jqlCoverIds(ix: SnapshotIndex, jql: string, field: FieldRec, andJql: readonly (string | null)[] = []): string[] | null {
  const scope = jqlProjectScope(ix, jql);
  if (scope.kind === 'set') return scope.ids;
  if (isOpen(scope)) return scope.ids;
  if (scope.kind === 'unknown') return null;
  const narrows = [jql, ...andJql].some((text) => text !== null && text.trim() !== '' && requiresFieldValue(ix, text, field));
  // a negated project clause (`project not in (X)`) rules X out: the text returns no issue from there
  const excluded = new Set(scope.excluded ?? []);
  // where the field is available names no project (no field scheme of a project the app can see holds it, or it is a
  // team-managed project's own field, which no field scheme holds): that bounds nothing, since search still returned the
  // values of a field in no field scheme [E3] and a team-managed project's field lives in a project no scheme lists
  // a field Jira may make available in a company-managed project outside the field schemes (availabilityUnplaced): where
  // it is available is not known, so nothing narrows either. A field the outside-scheme warning lists in projects it
  // does not name (outsideUncounted) narrows to where it is available and to where it may be (fieldMaybeProjectIds)
  const available = narrows && ix.availabilityUnplaced(field.id) === null ? [...ix.fieldProjectIds(field.id), ...ix.fieldMaybeProjectIds(field.id)] : [];
  return (available.length > 0 ? available : ix.snapshot.projects.map((p) => p.id)).filter((id) => !excluded.has(id));
}

/**
 * The values, as written, that the project clauses of AND-ed JQL texts name beside the projects they resolve, where such
 * a value may be a live project the app cannot browse (an open scope: unresolvedMayBeLive), and that every text with
 * a project limit names: the projects outside those the app can see that the texts may return issues from. Empty when
 * a text's limit is exact (a 'set' scope) or not known at all, or no text has one.
 */
export function maybeLiveProjectValues(ix: SnapshotIndex, texts: readonly (string | null | undefined)[]): string[] {
  const parts = maybeLiveProjectParts(ix, texts);
  return [...parts.direct, ...parts.included];
}

/**
 * maybeLiveProjectValues split by where each value is named: `direct`, by a project clause of the texts themselves;
 * `included`, only by a saved filter a text runs through a filter clause (`filter = 54001`). The words for each differ
 * (dependents.ts unresolvedProjectsNote, verdicts.ts maybeLiveWords).
 */
export interface MaybeLiveValues {
  direct: string[];
  included: string[];
}

/** Whether maybeLiveProjectParts found any value. */
export const anyMaybeLive = (parts: MaybeLiveValues): boolean => parts.direct.length + parts.included.length > 0;

export function maybeLiveProjectParts(ix: SnapshotIndex, texts: readonly (string | null | undefined)[]): MaybeLiveValues {
  const none: MaybeLiveValues = { direct: [], included: [] };
  const scopes = texts.filter((t): t is string => t !== null && t !== undefined && t.trim() !== '').map((t) => jqlProjectScope(ix, t));
  if (scopes.some((s) => s.kind === 'set' || (s.kind === 'unknown' && !isOpen(s)))) return none;
  const open = scopes.filter(isOpen);
  if (open.length === 0) return none;
  const values = andValues(open);
  return { direct: values.unresolved, included: values.included };
}

/** The intersection of several covers (each an upper bound; null = unknown, which bounds nothing). Null when all are unknown. */
export function intersectCovers(covers: readonly (string[] | null)[]): string[] | null {
  const known = covers.filter((c): c is string[] => c !== null);
  if (known.length === 0) return null;
  return known.slice(1).reduce((acc, c) => acc.filter((id) => c.includes(id)), known[0]!);
}
