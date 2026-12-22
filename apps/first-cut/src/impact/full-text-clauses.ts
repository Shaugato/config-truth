// The full-text clauses of a JQL where clause (`text ~ "..."`, `textFields ~ "..."`): the first that searches, and
// whether one is negated. Apart from full-text.ts so that dead-projects.ts, which full-text.ts uses, can read them too.
import { tokeniseJql, type JqlToken } from '../crawl/jql-refs';

const FULL_TEXT_CLAUSES = new Set(['text', 'textfields']);
const JOINERS = new Set(['and', 'or', 'not']);

const isNot = (t: JqlToken | undefined): boolean => t !== undefined && ((t.kind === 'word' && t.lower === 'not') || (t.kind === 'op' && t.raw === '!'));

/** What a where clause holds of full-text clauses: the first one that searches, and the first one under a NOT. */
interface FullTextScan {
  /** the first clause that searches (not negated), as written (`text`, `textFields`) */
  search: string | null;
  /** the first negated clause, as written */
  negated: string | null;
}

/**
 * The full-text clauses of a where clause (`text ~ "card"`, `(textFields ~ x OR ...)`), up to its ORDER BY; a value
 * that only reads "text" (`summary ~ text`) is none. A clause is negated when it sits under an odd number of NOTs (or
 * `!`), counting those before it and before every group that holds it, whatever else the group holds (`NOT text ~ x`,
 * `NOT (text ~ x)`, `NOT (text ~ x OR summary ~ y)`, `NOT (summary ~ y OR text ~ x)`, `NOT (text ~ x AND priority =
 * High)`); under an even number (`NOT NOT text ~ x`) it searches.
 */
function scanFullText(jql: string | null | undefined): FullTextScan {
  const none: FullTextScan = { search: null, negated: null };
  if (jql === null || jql === undefined || jql === '') return none;
  let tokens: JqlToken[];
  try {
    tokens = tokeniseJql(jql);
  } catch {
    return none;
  }
  let search: string | null = null;
  // whether each open group is negated (an odd number of NOTs over it, its enclosing groups' included), and the run of
  // NOT (or `!`) just read, which applies to the next clause or group
  const groups: boolean[] = [];
  let nots = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const t = tokens[i];
    if (t === undefined) continue;
    const next = tokens[i + 1];
    if (t.kind === 'word' && t.lower === 'order' && next?.kind === 'word' && next.lower === 'by') break;
    const negated = (groups[groups.length - 1] ?? false) !== (nots % 2 === 1);
    if (isNot(t)) {
      nots += 1;
      continue;
    }
    if (t.kind === 'lparen') groups.push(negated);
    else if (t.kind === 'rparen') groups.pop();
    nots = 0;
    const name = t.kind === 'word' ? t.lower : t.kind === 'string' ? t.value.toLowerCase() : null;
    if (name === null || !FULL_TEXT_CLAUSES.has(name)) continue;
    const prev = tokens[i - 1];
    const opens = prev === undefined || prev.kind === 'lparen' || (prev.kind === 'word' && JOINERS.has(prev.lower)) || (prev.kind === 'op' && (prev.raw === '!' || prev.raw === '&&' || prev.raw === '||' || prev.raw === '&' || prev.raw === '|'));
    if (!opens || next?.kind !== 'op' || next.raw !== '~') continue;
    if (negated) return { search, negated: t.raw };
    search ??= t.raw;
  }
  return { search, negated: null };
}

/**
 * The full-text clause name as the JQL writes it (`text`, `textFields`) when its where clause searches with one; null
 * otherwise, for a value that only reads "text" (`summary ~ text`) or an ORDER BY, and whenever the where clause holds a
 * negated full-text clause anywhere (negatedFullText). Read-only probes on the test site, 22 Dec 2026 (search/jql and
 * approximate-count): `project = APPS AND NOT text ~ "\"Accounts\""` returned none of APPS's 12 issues, though only 2
 * match the search itself (and `NOT "Affected service" ~ ...` returned 10); a NOT over a group holding that clause
 * returned none too, with an OR or an AND beside it; `NOT NOT text ~ ...` returned the 2. And a negated full-text clause
 * empties the whole query, not only its own part: `project = APPS AND text ~ "\"Accounts\""` returned 2 but 0 with
 * `AND NOT text ~ "zzqqx"` added (a term that matches nothing), `project = APPS AND Severity is not EMPTY` 12 but 0 with
 * it, `(project = APPS AND NOT text ~ "zzqqx") OR project = PAPI` 0 where `project = PAPI` alone gave 2, and
 * `textFields` the same; `NOT summary ~ "zzqqx"` beside the search kept the 2. So such a text returns no issue today,
 * and a delete cannot drop any from it. `text !~` is refused by Jira's validation ("The operator '!~' is not supported
 * by the 'text' field."), so no saved text has it.
 */
export function fullTextClause(jql: string | null | undefined): string | null {
  const scan = scanFullText(jql);
  return scan.negated === null ? scan.search : null;
}

/**
 * The negated full-text clause (`NOT text ~ x`, `NOT (summary ~ y OR textFields ~ x)`) a where clause holds, as written
 * (`text`, `textFields`), or null: Jira's search returns no issue at all for such a text (fullTextClause), so every
 * change's row for it says nothing changes there (dead-projects.ts onNegatedFullText).
 */
export function negatedFullText(jql: string | null | undefined): string | null {
  return scanFullText(jql).negated;
}
