// The full-text clauses of a JQL where clause (`text ~ "..."`, `textFields ~ "..."`): the first that searches, and a
// negated one that empties the whole query. Apart from full-text.ts so that dead-projects.ts, which full-text.ts uses,
// can read them too.
import { whereExpr, type JqlExpr } from './jql-scope';

const FULL_TEXT_CLAUSES = new Set(['text', 'textfields']);

type Clause = Extract<JqlExpr, { kind: 'clause' }>;

/** The full-text clause name as written (`text`, `textFields`) when the clause is `text ~ ...` or `textFields ~ ...`. */
function fullTextName(c: Clause): string | null {
  const [head, op] = c.tokens;
  const name = head?.kind === 'word' ? head.lower : head?.kind === 'string' ? head.value.toLowerCase() : null;
  if (name === null || !FULL_TEXT_CLAUSES.has(name)) return null;
  return op?.kind === 'op' && op.raw === '~' ? head!.raw : null;
}

/**
 * Whether a clause is a single text clause on Summary (`summary ~ x`, `summary !~ x`), whatever the NOTs over it.
 * Read-only probes on the test site, 22 Dec 2026: such clauses, one or more, left the other operands of the top-level
 * OR alone beside a negated full-text clause in one AND (`(NOT text ~ "zzqqx" AND NOT summary ~ "zzqqx") OR project =
 * PAPI`, `... AND summary !~ ...`, `... AND summary ~ "incident"`, `... AND summary ~ "a" AND summary ~ "the"` all
 * returned PAPI's 2).
 */
function summaryTextClause(c: Clause): boolean {
  const [head, op] = c.tokens;
  const name = head?.kind === 'word' ? head.lower : head?.kind === 'string' ? head.value.toLowerCase() : null;
  return name === 'summary' && op?.kind === 'op' && (op.raw === '~' || op.raw === '!~');
}

interface FullTextScan {
  /** the first clause that searches (under an even number of NOTs), as written */
  search: string | null;
  /** the first negated clause that empties the query (emptiesQuery), as written */
  negated: string | null;
}

/** One operand of an AND once the NOTs are pushed down: a clause, or a group that pushes down to an OR. */
interface AndOperand {
  e: JqlExpr;
  /** whether an odd number of NOTs stands over it, counting those over every group that holds it */
  odd: boolean;
}

/**
 * The operands of a group that pushes down to an AND (`odd`: an odd number of NOTs over it), with every NOT pushed down:
 * a NOT over an OR (`NOT (summary ~ y OR text ~ y)`) and an AND inside the AND add their operands to it, as Jira pushes
 * the NOT down to the clauses; a group that pushes down to an OR (`NOT (text ~ y AND summary ~ a)`, `(x OR y)`) stays
 * one operand.
 */
function andOperands(e: Exclude<JqlExpr, { kind: 'clause' | 'not' }>, odd: boolean): AndOperand[] {
  const out: AndOperand[] = [];
  const visit = (x: JqlExpr, o: boolean): void => {
    if (x.kind === 'not') visit(x.part, !o);
    else if (x.kind !== 'clause' && (x.kind === 'and') !== o) x.parts.forEach((p) => visit(p, o));
    else out.push({ e: x, odd: o });
  };
  e.parts.forEach((p) => visit(p, odd));
  return out;
}

/**
 * Whether a clause operand of an AND that is itself an operand of an OR leaves a negated full-text clause beside it
 * alone (read-only probes on the test site, 22 Dec 2026, docs/jira-behaviour-evidence.md P6): a Summary text clause
 * (summaryTextClause), and another negated full-text clause (`(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR project =
 * PAPI` returned PAPI's 2, with `textFields`, with the same word twice and with `NOT (text ~ "zzqqx" OR text ~ "yyqqx")`
 * too). A positive full-text clause joins (`(NOT text ~ "zzqqx" AND text ~ "zzqqx") OR project = PAPI` returned none),
 * as does every other clause.
 */
function leavesAlone(o: AndOperand): boolean {
  if (o.e.kind !== 'clause') return false;
  return summaryTextClause(o.e) || (o.odd && fullTextName(o.e) !== null);
}

/**
 * Reads one expression: `odd` is whether an odd number of NOTs stands over it; `joined` whether an AND already joins it
 * to an operand that empties the query with it; `rootward` whether only ANDs stand between it and the root of the
 * query (once the NOTs are pushed down), so that the whole query returns nothing when it matches nothing.
 */
function scan(e: JqlExpr, odd: boolean, joined: boolean, rootward: boolean, out: FullTextScan): void {
  if (e.kind === 'not') {
    scan(e.part, !odd, joined, rootward, out);
    return;
  }
  if (e.kind === 'clause') {
    const name = fullTextName(e);
    if (name === null) return;
    if (!odd) out.search ??= name;
    else if (joined || rootward) out.negated ??= name;
    return;
  }
  // a NOT turns the group's AND into an OR and its OR into an AND, as Jira pushes it down to the clauses
  if ((e.kind === 'and') === odd) {
    for (const part of e.parts) scan(part, odd, joined, false, out);
    return;
  }
  const operands = andOperands(e, odd);
  operands.forEach((o, i) => {
    const others = operands.filter((_, j) => j !== i);
    // inside an OR, a clause operand is left alone when every other operand is a Summary text clause or another negated
    // full-text clause (leavesAlone), however many Summary clauses there are (probed with one, two, and two beside a
    // second negated clause); a group operand (an OR inside the AND, `(summary ~ a OR summary ~ b)`, or one holding the
    // negated clause, `(NOT text ~ x OR project = ITS)`) joins, as probed: those queries returned no issue at all
    const alone = !rootward && o.e.kind === 'clause' && others.every(leavesAlone);
    scan(o.e, o.odd, joined || (others.length > 0 && !alone), rootward, out);
  });
}

/**
 * The full-text clauses of where clauses that run AND-ed (a board's filter and sub-filter, a quick filter on its board):
 * per text, the first that searches and the first negated one that empties the query.
 *
 * A clause is negated when an odd number of NOTs (or `!`) stands over it, counting those over every group that holds it
 * (`NOT text ~ x`, `NOT (text ~ x)`, `NOT (summary ~ y OR text ~ x)`); under an even number (`NOT NOT text ~ x`) it
 * searches. Read-only probes on the test site, 22 Dec 2026 (search/jql and approximate-count; docs/jira-behaviour-evidence.md
 * P6), found that such a clause matches no issue by itself, and that it empties the whole query when, once the NOTs are
 * pushed down to the clauses, an AND joins it to the rest of the query:
 * - when only ANDs stand between it and the root, whatever the other operands are: `NOT text ~ "zzqqx"` alone returned
 *   no issue, `project = APPS AND NOT text ~ "zzqqx"` none of APPS's 12, `Severity is not EMPTY AND NOT text ~ "zzqqx"`
 *   none where `Severity is not EMPTY` gave 19 (`cf[10114] is not EMPTY AND ...` the same), `project != PDASH AND
 *   Severity != "S1 Critical" AND NOT text ~ "zzqqx"` none where the rest gave 16, `NOT text ~ "zzqqx" AND NOT summary ~
 *   "zzqqx"` none;
 * - when the AND that joins it is an operand of an OR, with any operand other than a single Summary text clause or
 *   another negated full-text clause (leavesAlone): `(project = APPS AND NOT text ~ "zzqqx") OR project = PAPI` returned
 *   none where `project = PAPI` alone gave 2, and so did `!=`, `NOT ... =`, `not in`, `is not EMPTY`, `is EMPTY`, `was
 *   not`, `priority = Highest`, a positive `text ~` and `NOT <field> ~` on description, environment, comment and two
 *   custom text fields in the place of the project clause, and `NOT (text ~ "yyqqx" AND summary ~ "a")` (an OR once the
 *   NOT is pushed down); `(NOT text ~ "zzqqx" AND NOT summary ~ "zzqqx" AND priority != Highest) OR project = PAPI`
 *   returned none too;
 * - an operand of an AND joins it through an OR inside the AND: `project = APPS AND (NOT text ~ "zzqqx" OR Severity =
 *   "S1 Critical")` returned none where the Severity clause alone gave 2, and `NOT (text ~ "zzqqx" AND project = APPS)
 *   AND project = PAPI` none.
 * As an operand of the top-level OR it only matched no issue itself: `NOT text ~ "zzqqx" OR project = PAPI` returned
 * PAPI's 2 (with `!text`, `NOT (text ~ ...)`, `textFields` and ORDER BY too), `Severity = "S1 Critical" OR NOT text ~
 * "zzqqx"` the 3 S1 issues, `NOT (text ~ "zzqqx" AND project = APPS) OR project = PAPI` the 11 issues outside APPS, and
 * an AND whose other operands are only single Summary text clauses (one or more) and other negated full-text clauses
 * left the OR alone: `NOT (text ~ "zzqqx" OR summary ~ "zzqqx") OR project = PAPI`, `(NOT text ~ "zzqqx" AND summary !~
 * "zzqqx") OR project = PAPI`, `(NOT text ~ "zzqqx" AND summary ~ "incident") OR project = PAPI`, `(NOT text ~ "zzqqx"
 * AND summary ~ "a" AND summary ~ "the") OR project = PAPI`, `... AND NOT summary ~ "zzqqx" AND NOT summary ~ "yyqqx")`,
 * `... AND summary !~ "yyqqx" AND summary !~ "wwqqx")`, `NOT (text ~ "zzqqx" OR summary ~ "yyqqx" OR summary ~ "wwqqx")
 * OR project = PAPI`, `(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR project = PAPI`, `NOT (text ~ "zzqqx" OR text ~
 * "yyqqx") OR project = PAPI` and `(NOT text ~ "zzqqx" AND NOT (summary ~ "yyqqx" OR text ~ "yyqqx")) OR project = PAPI`
 * returned PAPI's 2, and `(NOT text ~ "zzqqx" AND NOT text ~ "yyqqx") OR Severity = "S1 Critical"` and `(NOT text ~
 * "zzqqx" AND summary ~ "incident" AND summary ~ "service") OR Severity = "S1 Critical"` the 3 S1 issues. A group beside
 * it joins it: `(NOT text ~ "zzqqx" AND (summary ~ "a" OR summary ~ "the")) OR project = PAPI` and a Summary clause
 * beside an OR inside the AND that holds it, `((NOT text ~ "zzqqx" OR project = ITS) AND summary ~ "a") OR project =
 * PAPI`, returned none. `(project = APPS AND
 * NOT description ~ "zzqqx") OR project = PAPI` returned PAPI's 2, so the emptying is not that of a negated clause on a
 * field no issue fills. No issue on that site has a description, so whether a site whose issues hold descriptions
 * behaves the same was not tested: dead-projects.ts onNegatedFullText says so on every row it touches. `text !~` is
 * refused by Jira's validation ("The operator '!~' is not supported by the 'text' field."), so no saved text has it.
 */
export function fullTextClausesIn(texts: readonly (string | null | undefined)[]): { search: string | null; negated: string | null; at: number }[] {
  const exprs = texts.map((t) => whereExpr(t));
  return exprs.map((e, i) => {
    const out: FullTextScan = { search: null, negated: null };
    if (e === null) return { ...out, at: i };
    // the texts run AND-ed at the root of the query the board or quick filter runs: any other text joins this one
    const joined = exprs.some((other, j) => j !== i && other !== null);
    scan(e, false, joined, true, out);
    return { ...out, at: i };
  });
}

/**
 * The full-text clause name as the JQL writes it (`text`, `textFields`) when its where clause searches with one (under
 * an even number of NOTs); null otherwise, for a value that only reads "text" (`summary ~ text`) or an ORDER BY. A
 * negated full-text clause beside it does not change this: whether the query then returns any issue is said by
 * negatedFullText and the rows it changes.
 */
export function fullTextClause(jql: string | null | undefined): string | null {
  return fullTextClausesIn([jql])[0]?.search ?? null;
}

/**
 * The negated full-text clause (`NOT text ~ x`, `NOT (summary ~ y OR textFields ~ x)`) that empties a where clause, as
 * written (`text`, `textFields`), or null: one that only ANDs join to the root of the query, or that an AND inside an OR
 * joins to an operand other than a Summary text clause or another negated full-text clause. Jira's search returned no issue at all for such a query on the
 * test site (fullTextClausesIn), so every change's row for it says so (dead-projects.ts onNegatedFullText). One that is
 * an operand of the top-level OR matched no issue itself and left the rest of the query alone: null.
 */
export function negatedFullText(jql: string | null | undefined): string | null {
  return fullTextClausesIn([jql])[0]?.negated ?? null;
}
