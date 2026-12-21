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
// under Not covered. Matched here, not imported, so the UI bundle does not take in the crawl code;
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
}

const NONE: OutsideAvailability = { byField: new Map(), found: false, complete: true };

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
  let complete = !/; and \d+ more$/.test(list);
  for (const e of list.matchAll(ENTRY_RE)) {
    const fieldId = e[1] ?? e[2];
    if (fieldId === undefined) continue;
    if (e[4] !== undefined) complete = false;
    const ids = byField.get(fieldId) ?? new Set<string>();
    for (const key of (e[3] ?? '').split(', ')) {
      const id = idByKey.get(key);
      if (id === undefined) complete = false;
      else ids.add(id);
    }
    byField.set(fieldId, ids);
  }
  if (byField.size !== total) complete = false;
  return { byField, found: true, complete };
}
