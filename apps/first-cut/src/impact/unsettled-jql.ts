// The JQL rows of a field that no field scheme a live project uses holds and whose availability the crawl could not
// settle (jql-scope.ts fieldsMaybeUnknownToJql: SnapshotIndex.availabilityUnplaced 'unsettled'). Whether JQL knows such a
// field now is not known: if Jira makes it available in some company-managed project outside the field schemes, as it
// does for some product fields (docs/field-schemes.md 2.5), JQL knows it and the ordinary row holds (a delete or rename
// makes validation fail at once, E4 and E1); if no project has it, JQL already does not know it [E3, E2d] and the change
// does not alter validation (the idle rows). The row says both cases, MAY_CHANGE, so the headline never counts a break
// the evidence does not show. A field the crawl found Jira lists in a company-managed project ('listed') keeps the
// ordinary rows: JQL knows it.
import { lowerFirst } from './dependents';
import { fit, named } from './summary';
import type { ImpactItem } from './types';

/** How every such row opens: why whether JQL knows the field is not known. */
export const UNSETTLED_JQL_LEAD = 'No field scheme a project uses holds the field, and the crawl could not tell whether Jira makes it available in a company-managed project anyway (as it does for some product fields), so whether JQL knows the field now is not known';

/** What the row says holds when no project has the field, after "if no project has it, ". */
export const UNSETTLED_IF_UNUSED = {
  /** delete: whether the row is a board's */
  delete: (board: boolean): string =>
    `JQL already does not know it and its validation already reports that error, so the delete does not change validation, and what ${board ? 'the board shows' : 'it returns'} may change once the field is in the trash (not tested for a field in no field scheme)`,
  /** rename: who keeps the old name ('the JQL', "the board's filter", 'it') */
  rename: (who: string): string =>
    `JQL already does not know it and its validation already reports that error, so the rename changes nothing there now, but ${who} still ${who === 'they' ? 'say' : 'says'} the old name (saved JQL is never rewritten), so if the field is added back to a field scheme a live project uses, that name no longer names it`,
} as const;

/** The rows' summaries: said as possible, never as settled. */
export const UNSETTLED_SUMMARY = {
  delete: (field: string, board: boolean): string => {
    const lead = board ? "Its filter's JQL" : 'JQL';
    return fit(...named(field, (f) => `${lead} may stop validating once ${f} is in the trash (availability not known)`),
      `${lead} may stop validating once the field is deleted (availability not known)`);
  },
  rename: (board: boolean): string => `${board ? "Its filter's JQL" : 'JQL'} may stop validating the old name at once (availability not known)`,
  renameAutomation: 'Its JQL may stop validating the old name at once (availability not known)',
} as const;

/**
 * The ordinary row (`item`, whose consequence says what happens when JQL knows the field), said as holding if Jira makes
 * the field available somewhere, with what holds if no project has it (`ifUnused`, UNSETTLED_IF_UNUSED). BREAKS becomes
 * MAY_CHANGE; NONE and COSMETIC rows hold either way and are returned as they are.
 */
export function unsettledJqlRow(item: ImpactItem, ifUnused: string, summary: string): ImpactItem {
  if (item.effect === 'NONE' || item.effect === 'COSMETIC') return item;
  return {
    ...item,
    effect: 'MAY_CHANGE',
    consequence: `${UNSETTLED_JQL_LEAD}; if it does, ${lowerFirst(item.consequence)}; if no project has it, ${ifUnused}`,
    summary,
  };
}

/** The same for one part of an automation rule's row (the rename's JQL component part). */
export function unsettledPartText(text: string, ifUnused: string): string {
  return `${UNSETTLED_JQL_LEAD}; if it does, ${lowerFirst(text)}; if no project has it, ${ifUnused}`;
}
