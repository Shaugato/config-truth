// A small JQL scanner for the automation export: finds the field names and cf[N] ids that sit in field position.
// Deliberately independent of the crawl's jql-refs.ts; it needs only "which fields does this text name".

export interface JqlHit {
  fieldId: string;
  form: 'NAME' | 'ID';
  asWritten: string;
}

/** lowercased name or clause name -> field id */
export type NameLookup = ReadonlyMap<string, string>;

const OPERATOR_WORDS = new Set(['in', 'is', 'was', 'changed', 'not']);
const SYMBOL_OPERATORS = new Set(['=', '!=', '~', '!~', '>', '>=', '<', '<=']);

/** Splits JQL into quoted strings, words (incl. cf[N]), symbol operators, parens and commas. */
export function tokenizeJql(jql: string): string[] {
  const tokens: string[] = [];
  const re = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|cf\[\s*\d+\s*\]|!=|!~|>=|<=|[=~<>(),]|[^\s=~<>(),"']+/g;
  for (const m of jql.matchAll(re)) tokens.push(m[0]);
  return tokens;
}

function unquote(token: string): string {
  const first = token[0];
  if ((first === '"' || first === "'") && token.endsWith(first) && token.length >= 2) return token.slice(1, -1).replace(/\\(.)/g, '$1');
  return token;
}

function isOperatorStart(token: string | undefined): boolean {
  if (token === undefined) return false;
  return SYMBOL_OPERATORS.has(token) || OPERATOR_WORDS.has(token.toLowerCase());
}

function resolve(token: string, names: NameLookup, ids: ReadonlySet<string> | null): JqlHit | null {
  const cf = /^cf\[\s*(\d+)\s*\]$/i.exec(token);
  if (cf) {
    const fieldId = `customfield_${cf[1]}`;
    return ids !== null && !ids.has(fieldId) ? null : { fieldId, form: 'ID', asWritten: token };
  }
  const bare = unquote(token);
  const id = names.get(bare.toLowerCase());
  return id === undefined ? null : { fieldId: id, form: 'NAME', asWritten: token };
}

/**
 * Field references in field position: before an operator in the where clause, or as an ORDER BY key.
 * With `ids`, a cf[N] whose field the site does not have is ignored; without, every cf[N] is reported.
 */
export function scanJql(jql: string, names: NameLookup, ids: ReadonlySet<string> | null = null): JqlHit[] {
  const tokens = tokenizeJql(jql);
  const hits: JqlHit[] = [];
  const seen = new Set<string>();
  const push = (hit: JqlHit | null): void => {
    if (!hit) return;
    const key = `${hit.fieldId}|${hit.asWritten}`;
    if (seen.has(key)) return;
    seen.add(key);
    hits.push(hit);
  };
  let orderBy = tokens.findIndex((t, i) => t.toLowerCase() === 'order' && tokens[i + 1]?.toLowerCase() === 'by');
  if (orderBy === -1) orderBy = tokens.length;
  for (let i = 0; i < orderBy; i += 1) {
    const token = tokens[i];
    if (token === undefined || SYMBOL_OPERATORS.has(token) || token === '(' || token === ')' || token === ',') continue;
    if (OPERATOR_WORDS.has(token.toLowerCase()) && !/^".*"$/.test(token)) continue;
    const prev = tokens[i - 1];
    // a value sits after an operator (or inside an IN list); a field sits before one. A leading NOT negates a clause.
    const negation = prev?.toLowerCase() === 'not' && !['is', 'was'].includes(tokens[i - 2]?.toLowerCase() ?? '');
    if (prev !== undefined && !negation && (isOperatorStart(prev) || prev === '(' || prev === ',')) continue;
    if (isOperatorStart(tokens[i + 1])) push(resolve(token, names, ids));
  }
  for (let i = orderBy + 2; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === undefined || token === ',') continue;
    const low = token.toLowerCase();
    if (low === 'asc' || low === 'desc') continue;
    push(resolve(token, names, ids));
  }
  return hits;
}
