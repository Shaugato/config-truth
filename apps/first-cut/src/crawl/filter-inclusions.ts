// Pure: follows Jira's saved-filter clause (`filter = 10052`, aliases request, savedFilter, searchRequest), which runs
// the named filter's query inside the including one. Read-only check on the test site, 20 Dec 2026: `filter = 10052` and
// `filter = "Open S1 incidents" AND assignee is EMPTY` pass strict jql/parse and search/jql returns filter 10052's
// issues; names match in any letter case and a quoted id ("10052") is read as the id; `filter = 10053`, with no ORDER BY
// of its own, came back in 10053's order (Severity ASC, then created DESC), while `filter = 10053 ORDER BY created DESC`
// came back by created only. So an including JQL depends on every field the included filter's where clause names, and on
// the fields of its ORDER BY only while it has no ORDER BY of its own. Also seen: `filter = 10000` (whose own JQL fails
// strict parse on a deleted project) passes strict parse itself, so a validation error inside the included filter is
// not reported on the including JQL.
//
// An inherited row is a JqlFieldRef of the including source whose asWritten says the path it came through:
// `filter = 10052 -> Severity` (one hop), `filter = 10060 -> filter = 10052 -> Severity` (two hops). The filter id
// is always the resolved id, whatever the clause wrote; form and place are the innermost row's. `viaFilters` reads
// that back for the impact engine.
import type { FilterRec, JqlFieldRef } from '../model/types';
import { findJqlFilterInclusions, jqlHasOrderBy } from './jql-refs';
import type { JqlFilterInclusion } from './jql-refs';

const VIA_RE = /^filter = (\d+) -> /;

/** `filter = 10052 -> Severity`: the row an including JQL inherits from filter 10052's row written `Severity`. */
export function viaFilterAsWritten(filterId: string, inner: string): string {
  return `filter = ${filterId} -> ${inner}`;
}

/**
 * The filters an inherited row came through, outermost first, and the text as written in the innermost filter's JQL;
 * null for a row the source's own JQL wrote (a written field token never starts with `filter = <digits> -> `).
 */
export function viaFilters(asWritten: string): { filterIds: string[]; asWritten: string } | null {
  const filterIds: string[] = [];
  let rest = asWritten;
  for (let m = VIA_RE.exec(rest); m; m = VIA_RE.exec(rest)) {
    filterIds.push(m[1] ?? '');
    rest = rest.slice(m[0].length);
  }
  return filterIds.length > 0 ? { filterIds, asWritten: rest } : null;
}

/** True for a row inherited through a saved-filter clause. */
export function isInheritedRef(ref: JqlFieldRef): boolean {
  return VIA_RE.test(ref.asWritten);
}

export interface InclusionTargets {
  /** the stored filters the clause names, by id or by name (case-insensitive), in first-seen order */
  ids: string[];
  /** written values no stored filter has as id or name */
  unresolved: string[];
  /** written names that several stored filters share (every one of them is followed) */
  ambiguous: { value: string; ids: string[] }[];
}

export function filterLookup(filters: readonly FilterRec[]): (inc: JqlFilterInclusion) => InclusionTargets {
  const byId = new Map(filters.map((f) => [f.id, f]));
  const byName = new Map<string, string[]>();
  for (const f of filters) {
    const key = f.name.trim().toLowerCase();
    if (key === '') continue;
    byName.set(key, [...(byName.get(key) ?? []), f.id]);
  }
  return (inc) => {
    const ids: string[] = [];
    const unresolved: string[] = [];
    const ambiguous: { value: string; ids: string[] }[] = [];
    for (const raw of inc.values) {
      const v = raw.trim();
      const found: string[] = [];
      if (byId.has(v)) found.push(v);
      const named = byName.get(v.toLowerCase()) ?? [];
      for (const id of named) if (!found.includes(id)) found.push(id);
      if (named.length > 1) ambiguous.push({ value: v, ids: named });
      if (found.length === 0) unresolved.push(v);
      for (const id of found) if (!ids.includes(id)) ids.push(id);
    }
    return { ids, unresolved, ambiguous };
  };
}

export interface InclusionNotes {
  /** a clause names a filter the crawl did not store: the fields it names are not known */
  warn: (text: string) => void;
  log: (text: string) => void;
}

const q = (s: string) => `"${s}"`;

/**
 * The warning for a saved-filter clause naming a filter the crawl did not read. It is a gap in what was read: the
 * including JQL depends on fields nobody knows. Worded `<stage>: no filter "X" is visible to the app; ...` so the
 * engine's gapWarnings (src/impact/text.ts, `^<stage>: no [^;]* is visible to the app`) lists it under every report's
 * Not covered. A `;` in the written value would end that match early, so it is shown as `,`.
 */
export function unreadInclusionWarning(stage: 'filters' | 'boards', value: string, includer: string, asWritten: string): string {
  return `${stage}: no filter ${q(value.replace(/;/g, ','))} is visible to the app; ${includer} includes it (${asWritten}), so the fields that filter names are not in the reports for ${includer}`;
}

/**
 * The rows each filter inherits through its saved-filter clauses, transitively (a cycle is cut where it closes). Only
 * inherited rows are returned; `direct` is the filters' own rows (inherited rows in it are ignored and recomputed).
 */
export function inheritedFilterRefs(filters: readonly FilterRec[], direct: readonly JqlFieldRef[], notes: InclusionNotes): JqlFieldRef[] {
  const byId = new Map(filters.map((f) => [f.id, f]));
  const own = new Map<string, JqlFieldRef[]>();
  for (const r of direct) {
    if (r.sourceKind !== 'filter' || isInheritedRef(r)) continue;
    own.set(r.sourceId, [...(own.get(r.sourceId) ?? []), r]);
  }
  const lookup = filterLookup(filters);
  const memo = new Map<string, JqlFieldRef[]>();
  const noted = new Set<string>();

  /** every row filter `id` carries, its own and inherited, as rows of that filter */
  const effective = (id: string, path: readonly string[]): JqlFieldRef[] => {
    const cached = memo.get(id);
    if (cached) return cached;
    const f = byId.get(id);
    if (!f) return [];
    const rows: JqlFieldRef[] = [...(own.get(id) ?? [])];
    const seen = new Set(rows.map((r) => `${r.fieldId}|${r.place}|${r.asWritten}`));
    const sorts = jqlHasOrderBy(f.jql);
    let cut = false;
    for (const inc of findJqlFilterInclusions(f.jql)) {
      const t = lookup(inc);
      const once = `${id}|${inc.asWritten}`;
      if (!noted.has(once)) {
        noted.add(once);
        for (const v of t.unresolved) notes.warn(unreadInclusionWarning('filters', v, `filter ${f.id} (${f.name})`, inc.asWritten));
        for (const a of t.ambiguous) notes.log(`filters: filter ${f.id} (${f.name}) includes filter ${q(a.value)}, a name ${a.ids.length} filters share (${a.ids.join(', ')}); the fields of each are counted`);
      }
      for (const target of t.ids) {
        if (target === id || path.includes(target)) {
          cut = true;
          if (!noted.has(`${once}|cycle|${target}`)) {
            noted.add(`${once}|cycle|${target}`);
            notes.log(`filters: filter ${f.id} (${f.name}) includes filter ${target}, which includes it back; the loop is not followed`);
          }
          continue;
        }
        for (const r of effective(target, [...path, target])) {
          if (r.place === 'orderBy' && sorts) continue; // its own ORDER BY replaces the included one
          if (viaFilters(r.asWritten)?.filterIds.includes(id) === true) continue; // came back round a loop
          const row: JqlFieldRef = { ...r, sourceKind: 'filter', sourceId: id, subId: null, asWritten: viaFilterAsWritten(target, r.asWritten) };
          const k = `${row.fieldId}|${row.place}|${row.asWritten}`;
          if (seen.has(k)) continue;
          seen.add(k);
          rows.push(row);
        }
      }
    }
    // a result cut by a loop depends on where the walk entered it; only complete results are kept for reuse
    if (!cut) memo.set(id, rows);
    return rows;
  };

  return filters.flatMap((f) => effective(f.id, [f.id]).filter(isInheritedRef));
}

/**
 * The rows a board quick filter or sub-filter inherits through its saved-filter clauses: every where-clause row the
 * included filter carries (its own and inherited; `filterRefs` holds the filters stage's rows). A board orders by its
 * rank, so an included filter's ORDER BY is not inherited here. Unresolved names are reported through `notes`.
 */
export function inheritedBoardRefs(
  source: { sourceKind: 'board_quick_filter' | 'board_sub_filter'; boardId: string; subId: string | null; label: string; jql: string },
  lookup: (inc: JqlFilterInclusion) => InclusionTargets,
  filterRefs: ReadonlyMap<string, readonly JqlFieldRef[]>,
  notes: InclusionNotes,
): JqlFieldRef[] {
  const out: JqlFieldRef[] = [];
  const seen = new Set<string>();
  for (const inc of findJqlFilterInclusions(source.jql)) {
    const t = lookup(inc);
    for (const v of t.unresolved) notes.warn(unreadInclusionWarning('boards', v, source.label, inc.asWritten));
    for (const target of t.ids) {
      for (const r of filterRefs.get(target) ?? []) {
        if (r.place !== 'where') continue;
        const row: JqlFieldRef = { ...r, sourceKind: source.sourceKind, sourceId: source.boardId, subId: source.subId, asWritten: viaFilterAsWritten(target, r.asWritten) };
        const k = `${row.fieldId}|${row.asWritten}`;
        if (seen.has(k)) continue;
        seen.add(k);
        out.push(row);
      }
    }
  }
  return out;
}
