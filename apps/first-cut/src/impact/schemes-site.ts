// A field-schemes site whose field schemes were not read: the fieldSchemes stage failed (or was not read, or has not
// run), so fieldModelOf answers 'unknown', yet the crawl knows the site runs Jira's field schemes. Two ways it knows:
// - the fieldConfigs stage found the site runs field schemes and skipped itself with `fieldConfigs: not used on this
//   site; ...` (src/crawl/field-configs.ts, SKIP_MODEL_MARKER);
// - the fieldSchemes stage itself listed at least one field scheme before it stopped (Jira's hourly limit, a long wait,
//   any later error) and kept the warning FIELD_SCHEMES_SEEN_WARNING_START on the stage it failed. This is the way a
//   first crawl stopped by the hourly limit in that stage ends: every later stage, fieldConfigs too, is then skipped as
//   "not read because Jira's hourly limit ...", so the fieldConfigs marker is never written.
// On such a snapshot the contexts do not tell where a field is available (every field has a global context there:
// docs/jira-behaviour-evidence.md E6), so the engine must not fall back to them: it says, for every company-managed
// project, that the crawl cannot tell (SnapshotIndex.availabilityIn 'unknown'). The markers are written here, not
// imported from the crawl code, so the UI bundle can read this file without taking in the crawl.
import type { Snapshot } from '../model/types';
import { fieldModelOf } from './field-model';

/** The start of the warning a fieldConfigs stage leaves on a field-schemes site (src/crawl/field-configs.ts). */
export const FIELD_CONFIGS_UNUSED_WARNING_START = 'fieldConfigs: not used on this site';

/**
 * The start of the warning a fieldSchemes stage that stopped after Jira listed at least one field scheme keeps on the
 * failed stage (src/crawl/field-schemes.ts SCHEMES_SEEN_LINE, which goes on ", but this stage has not read them all,
 * ..."; src/crawl/consumer.ts keeps it through a wait and a failure and removes it when the stage finishes).
 */
export const FIELD_SCHEMES_SEEN_WARNING_START = "fieldSchemes: this site runs Jira's field schemes";

/** Whether the snapshot is of a field-schemes site whose field schemes were not read (see the file comment). */
export function schemesUnreadOnSchemesSite(snapshot: Pick<Snapshot, 'stages'>): boolean {
  if (fieldModelOf(snapshot) !== 'unknown') return false;
  const own = snapshot.stages.fieldSchemes;
  if (own !== undefined && own.status !== 'done' && own.warnings.some((w) => w.startsWith(FIELD_SCHEMES_SEEN_WARNING_START))) return true;
  const meta = snapshot.stages.fieldConfigs;
  return meta?.status === 'skipped' && meta.warnings.some((w) => w.startsWith(FIELD_CONFIGS_UNUSED_WARNING_START));
}
