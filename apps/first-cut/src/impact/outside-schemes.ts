// Product fields Jira makes available in a company-managed project whose one field scheme does not hold them (JSM's
// Status pages and Incident manager in a service project: docs/field-schemes.md 2.5; a read-only probe on the test site,
// 22 Dec 2026, found field/search listing both for the service project while its field scheme held neither). The
// fieldSchemes stage asks Jira per project and names what it found in one warning (src/crawl/field-schemes.ts
// outsideSchemeWarnings):
//   fieldSchemes: Jira lists 2 custom fields as available in a project whose field scheme does not hold them (...):
//   Incident manager (customfield_10044) in ITS; Status pages (customfield_10043) in ITS, HELP, and 3 more
// The engine reads that warning back so the reach, the delete data row and its JQL, and every row that asks where the
// field is available, include those projects
// (SnapshotIndex.fieldProjectIds, availabilityIn). The warning names at most a few fields, and a few projects per field;
// what it only counts ("; and N more", ", and N more") cannot be placed, so `complete` is false and text.ts says so
// under Not covered. Such a field may be available in any company-managed project whose field scheme leaves it out and
// that the warning does not name, so the index takes its availability there as not known (`cut`, `fieldsCut`). Matched here, not imported, so the UI bundle does not take in the crawl code;
// test/impact/outside-scheme-availability.test.ts runs this on the crawl's own warning.
import type { Snapshot, StageMeta } from '../model/types';

/** The found warning: the list after the colon (OUTSIDE_SCHEME_PREFIX in src/crawl/field-schemes.ts). */
export const OUTSIDE_SCHEME_FOUND_RE = /^fieldSchemes: Jira lists (\d+) custom fields? as available in a project whose field scheme does not hold (?:it|them) \([^)]*\): (.+)$/;

/** One entry of the list: '<name> (<id>) in <keys>' (or '<id> in <keys>' for a field with no name). */
const ENTRY_RE = /(?:\((customfield_\d+)\)|(?:^|; )(customfield_\d+)) in ([A-Z][A-Z0-9_]*(?:, [A-Z][A-Z0-9_]*)*)(, and \d+ more)?(?=; |$)/g;

export interface OutsideAvailability {
  /** field id -> the ids of the projects (recorded by the projects stage) where Jira lists it outside its field scheme */
  byField: Map<string, Set<string>>;
  /** whether the crawl found such fields at all (a done fieldSchemes stage with the warning) */
  found: boolean;
  /** whether every field and project the crawl found is in byField (nothing only counted, every key placed) */
  complete: boolean;
  /** the fields whose project list the warning cut (', and N more'): Jira lists them in projects it does not name */
  cut: Set<string>;
  /**
   * whether the warning names fewer fields than it found ('; and N more'): a field it does not name may be one of them
   * (only a field some field scheme holds as one it will not remove: the crawl asks about no other)
   */
  fieldsCut: boolean;
}

const NONE: OutsideAvailability = { byField: new Map(), found: false, complete: true, cut: new Set(), fieldsCut: false };

/** The found warning of a done fieldSchemes stage, or null. */
export function outsideSchemeWarning(meta: StageMeta | undefined): RegExpExecArray | null {
  if (meta?.status !== 'done') return null;
  for (const w of meta.warnings) {
    const m = OUTSIDE_SCHEME_FOUND_RE.exec(w);
    if (m) return m;
  }
  return null;
}

/** What the fieldSchemes stage's warning says about product fields available outside a project's field scheme. */
export function outsideAvailability(snapshot: Pick<Snapshot, 'stages' | 'projects'>): OutsideAvailability {
  const m = outsideSchemeWarning(snapshot.stages?.fieldSchemes);
  if (m === null) return NONE;
  const total = Number(m[1] ?? '0');
  const list = m[2] ?? '';
  const idByKey = new Map(snapshot.projects.map((p) => [p.key, p.id]));
  const byField = new Map<string, Set<string>>();
  const cut = new Set<string>();
  let fieldsCut = /; and \d+ more$/.test(list);
  let complete = !fieldsCut;
  for (const e of list.matchAll(ENTRY_RE)) {
    const fieldId = e[1] ?? e[2];
    if (fieldId === undefined) continue;
    if (e[4] !== undefined) {
      complete = false;
      cut.add(fieldId);
    }
    const ids = byField.get(fieldId) ?? new Set<string>();
    for (const key of (e[3] ?? '').split(', ')) {
      const id = idByKey.get(key);
      if (id === undefined) complete = false;
      else ids.add(id);
    }
    byField.set(fieldId, ids);
  }
  if (byField.size !== total) {
    complete = false;
    fieldsCut = true;
  }
  return { byField, found: true, complete, cut, fieldsCut };
}

/**
 * src/crawl/field-schemes.ts checkConsistency, for custom fields that no field scheme a project uses holds: the fields
 * Jira lists as available in some company-managed project anyway (field/search asked per project; the warning names
 * no project), as '...: N custom field(s) is/are in no field scheme that a project uses, yet Jira lists it/them as
 * available in a company-managed project (...): Status pages (customfield_10043), ...'.
 */
const NO_SCHEME_LISTED_RE = /^fieldSchemes: \d+ custom fields? (?:is|are) in no field scheme that a project uses, yet Jira lists (?:it|them) as available in a company-managed project \([^)]*\): (.+)$/;

/**
 * The same step, for the rest of those fields: '...: N custom field(s) is/are <where>[ and is/are available in no
 * company-managed project[ the app can see]]: <list>'. The claim is there only when every company-managed project the
 * app can see was asked; without it (the reads hit their cap, or one was refused) whether Jira makes the fields
 * available somewhere was not settled. "the app can see" is added when a live project the app cannot see uses a field
 * scheme: that project was not asked, which the idle rows say (jql-scope.ts idleUnseenDoubt).
 */
const NO_SCHEME_RE = /^fieldSchemes: \d+ custom fields? (?:is|are) (?:in no field scheme|only in field schemes no project uses|in no field scheme that a project uses \(\d+ only in schemes no project uses\))( and (?:is|are) available in no company-managed project(?: the app can see)?)?(?:: (.+))?$/;

/** The field ids a namedFieldList names ('Design (customfield_10040), customfield_10200, and 1 more'), and whether it counts more. */
function namedIds(list: string): { ids: string[]; more: boolean } {
  const ids = [...list.matchAll(/(?:\((customfield_\d+)\)|(?:^|, )(customfield_\d+))(?=, |$)/g)].map((m) => m[1] ?? m[2] ?? '').filter((id) => id !== '');
  return { ids, more: /, and \d+ more$/.test(list) };
}

export interface UnplacedAvailability {
  /** the fields the crawl found Jira lists as available in some company-managed project, without naming the project */
  listed: Set<string>;
  /** the fields whose availability outside the field schemes the crawl could not settle */
  unsettled: Set<string>;
  /** the fields the crawl says are available in no company-managed project */
  nowhere: Set<string>;
  /**
   * whether a field in no field scheme a project uses that no list names may still be one of those the crawl found
   * listed or could not settle (a list that only counts some: 'and N more')
   */
  unnamedMayBe: boolean;
}

const NO_UNPLACED: UnplacedAvailability = { listed: new Set(), unsettled: new Set(), nowhere: new Set(), unnamedMayBe: false };

/**
 * What the fieldSchemes stage's warnings say about the custom fields that no field scheme a project uses holds: Jira
 * lists some as available in a company-managed project anyway (which one is not recorded), and for others the crawl
 * could not tell. Such a field is not idle: the reports give it 'unknown' availability in every company-managed project
 * and keep it known to JQL (SnapshotIndex.availabilityUnplaced). Only a done stage's warnings count; a snapshot with
 * neither warning gives nothing.
 */
export function unplacedAvailability(snapshot: Pick<Snapshot, 'stages'>): UnplacedAvailability {
  const meta = snapshot.stages?.fieldSchemes;
  if (meta?.status !== 'done') return NO_UNPLACED;
  const listed = new Set<string>();
  const unsettled = new Set<string>();
  const nowhere = new Set<string>();
  let unnamedMayBe = false;
  for (const w of meta.warnings) {
    const l = NO_SCHEME_LISTED_RE.exec(w);
    if (l) {
      const named = namedIds(l[1] ?? '');
      for (const id of named.ids) listed.add(id);
      if (named.more) unnamedMayBe = true;
      continue;
    }
    const n = NO_SCHEME_RE.exec(w);
    if (!n) continue;
    const claim = n[1] !== undefined;
    // a count with no list (an older or shortened warning): the fields are not named, so any may be one of them
    const named = n[2] === undefined ? { ids: [], more: true } : namedIds(n[2]);
    for (const id of named.ids) (claim ? nowhere : unsettled).add(id);
    if (!claim && named.more) unnamedMayBe = true;
  }
  return { listed, unsettled, nowhere, unnamedMayBe };
}
