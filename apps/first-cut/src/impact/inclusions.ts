// Items for JQL that takes another saved filter's query through a saved-filter clause (`filter = 10052`, aliases
// request, savedFilter, searchRequest). The crawl writes such rows `filter = 10052 -> Severity` (filter-inclusions.ts);
// the change evaluators see only the rows a JQL text writes itself (jqlSources), and this pass adds one row per
// including filter, quick filter or sub-filter, and per board built on an including filter.
//
// Evidence: docs/jira-behaviour-evidence.md section P2 (read-only, the test site, 20 Dec 2026). Jira runs the included filter's
// query inside the including one (`filter = 10053` returned 10053's issues in 10053's order); an own ORDER BY replaces
// the included one; strict validation gave no error for `filter = 10000` although filter 10000's own JQL fails on an
// unknown project value. An unknown field inside an included filter was not tested, nor what an including JQL returns
// after a change to the field, so a change that breaks or may change the included filter is MAY_CHANGE here; one that
// leaves it as it is (NONE, COSMETIC) keeps that effect. The sentences are in verdicts.ts.
import type { FieldRec, JqlFieldRef } from '../model/types';
import { viaFilters } from '../crawl/filter-inclusions';
import type { SnapshotIndex } from './index';
import { EFFECT_RANK, boardSubject, filterWords, jqlSourceSubject, jqlSources, q, verdict, type JqlSource } from './dependents';
import type { ChangeSpec, Effect, ImpactItem } from './types';
import { onDeadProjects } from './dead-projects';
import { INCLUSION_ERROR_NOT_TESTED, INCLUSION_RESULT_NOT_TESTED, INCLUSION_SUMMARY, INCLUSION_TAKES_BY_ID_ONLY, inclusionTakes } from './verdicts';

/** Who an inclusion sentence opens on, by source kind; a board built on an including filter says 'The board's filter'. */
const INCLUSION_WHO: Record<JqlFieldRef['sourceKind'] | 'board', string> = {
  filter: "The filter's JQL",
  board_quick_filter: "The quick filter's JQL",
  board_sub_filter: "The sub-filter's JQL",
  board: "The board's filter",
};

/** The sentence for a JQL text that reaches the field only through filter `head` (and on to `inner`) [P2]. */
export function inclusionConsequence(who: string, head: string, inner: string | null, innerEffect: Effect, byIdOnly = false): string {
  const takes = inclusionTakes(who, head, inner);
  if (byIdOnly) return `${takes}; ${INCLUSION_TAKES_BY_ID_ONLY}`;
  if (innerEffect === 'NONE' || innerEffect === 'COSMETIC') return `${takes}; the change leaves that filter's results as its own item says`;
  return `${takes}, and that filter is affected (see its own item); ${INCLUSION_ERROR_NOT_TESTED}; ${INCLUSION_RESULT_NOT_TESTED}`;
}

/** The summary of inclusionConsequence, by the same cases. */
export function inclusionSummary(innerEffect: Effect, byIdOnly = false): string {
  if (byIdOnly) return INCLUSION_SUMMARY.byIdOnly;
  return innerEffect === 'NONE' || innerEffect === 'COSMETIC' ? INCLUSION_SUMMARY.unaffected : INCLUSION_SUMMARY.affected;
}

/** An inclusion keeps NONE and COSMETIC; anything worse is MAY_CHANGE (the including JQL was not tested). */
function inclusionEffect(inner: Effect): Effect {
  return inner === 'NONE' || inner === 'COSMETIC' ? inner : 'MAY_CHANGE';
}

/** The worst row the change gives a filter, or undefined when it gives none. */
function worstFilterRow(items: readonly ImpactItem[], filterId: string): ImpactItem | undefined {
  return items
    .filter((i) => i.objectKind === 'filter' && i.objectId === filterId)
    .sort((a, b) => EFFECT_RANK[b.effect] - EFFECT_RANK[a.effect])[0];
}

interface Hop {
  ref: JqlFieldRef;
  head: string;
  inner: string;
  row: ImpactItem;
  /** a rename, and every row the text takes names the field by cf[N]: NONE F-02 whatever else the inner filter says */
  byIdOnly: boolean;
}

/** The effect and rule of an inclusion row. */
function inclusionVerdict(hop: Hop): { effect: Effect; rule: string } {
  return hop.byIdOnly ? { effect: 'NONE', rule: 'F-02' } : { effect: inclusionEffect(hop.row.effect), rule: hop.row.rule };
}

/**
 * One item per JQL text whose rows for the field are inherited through a saved-filter clause, and one per board built
 * on such a filter, derived from the row the change gives the innermost filter (the one whose JQL writes the field).
 * A text whose innermost filter gets no row from this change gets none. A text that also writes the field itself gets
 * this row too; onePerObject merges it with the text's own row.
 */
export function inclusionItems(ix: SnapshotIndex, field: FieldRec, items: readonly ImpactItem[], change: ChangeSpec): ImpactItem[] {
  const out: ImpactItem[] = [];
  const includers = new Map<string, Hop>();
  for (const source of jqlSources(ix.jqlRefsOf(field.id), true)) {
    const hops: Hop[] = [];
    for (const ref of source.refs) {
      const via = viaFilters(ref.asWritten);
      if (via === null) continue;
      const head = via.filterIds[0];
      const inner = via.filterIds[via.filterIds.length - 1];
      if (head === undefined || inner === undefined) continue;
      const row = worstFilterRow(items, inner);
      if (row) hops.push({ ref, head, inner, row, byIdOnly: false });
    }
    // a rename leaves a cf[N] row alone: only the rows the text takes by name decide (the inner filter's own row may
    // be worse for a row the text does not take, such as an ORDER BY it replaces with its own)
    const byIdOnly = change.kind === 'rename' && hops.every((h) => h.ref.form === 'ID');
    const deciding = change.kind === 'rename' && !byIdOnly ? hops.filter((h) => h.ref.form !== 'ID') : hops;
    const worst = [...deciding].sort((a, b) => EFFECT_RANK[b.row.effect] - EFFECT_RANK[a.row.effect])[0];
    if (!worst) continue;
    worst.byIdOnly = byIdOnly;
    const inherited: JqlSource = { ...source, refs: hops.map((h) => h.ref) };
    const subject = jqlSourceSubject(ix, inherited, field);
    if (!subject) continue;
    const innerWords = worst.inner === worst.head ? null : filterWords(ix, worst.inner);
    const innerJql = ix.filtersById.get(worst.inner)?.jql;
    const evidence = innerJql === undefined ? subject.evidence : `${subject.evidence ?? ''}; ${filterWords(ix, worst.inner)}: ${innerJql}`;
    const v = inclusionVerdict(worst);
    out.push(verdict('jql', v.effect, v.rule, { ...subject, evidence },
      inclusionConsequence(INCLUSION_WHO[source.sourceKind], filterWords(ix, worst.head), innerWords, worst.row.effect, byIdOnly),
      inclusionSummary(worst.row.effect, byIdOnly)));
    if (source.sourceKind === 'filter') includers.set(source.sourceId, worst);
  }
  for (const board of ix.snapshot.boards) {
    const hop = board.filterId === null ? undefined : includers.get(board.filterId);
    if (hop === undefined || board.filterId === null) continue;
    const filter = ix.filtersById.get(board.filterId);
    const innerWords = hop.inner === hop.head ? null : filterWords(ix, hop.inner);
    const v = inclusionVerdict(hop);
    out.push(verdict('boards', v.effect, v.rule,
      boardSubject(ix, board, `Board ${q(board.name)} is built on filter ${q(filter?.name ?? board.filterId)}, which reaches ${q(field.name)} through ${filterWords(ix, hop.head)}`, filter?.jql ?? null, field),
      inclusionConsequence(INCLUSION_WHO.board, filterWords(ix, hop.head), innerWords, hop.row.effect, hop.byIdOnly),
      inclusionSummary(hop.row.effect, hop.byIdOnly)));
  }
  // a text whose own project clause names only projects the app knows nothing of may already fail (onDeadProjects)
  return out.map((i) => onDeadProjects(ix, i));
}
