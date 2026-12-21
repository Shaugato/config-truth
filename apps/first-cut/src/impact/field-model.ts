// Which of Jira's two field models a snapshot was crawled from (docs/field-schemes.md 4.3).
// fieldSchemes: the fieldSchemes stage read the site's field schemes; availability and "required" live there, and
//   contexts no longer limit projects. fieldConfigurations: that stage was skipped on a 404 (the feature is off), or
//   its scheme list answered with no scheme at all (a site on field schemes always has its default one; the stage
//   warns `fieldSchemes: not used on this site; ...` and fieldConfigs reads the field configurations), so the legacy
//   field configurations and contexts decide. unknown: the stage failed, was refused, or has not run.
import type { Snapshot } from '../model/types';

/**
 * The start of the warning a fieldSchemes stage that found no field scheme leaves: the same text as
 * FIELD_SCHEMES_UNUSED_PREFIX in src/crawl/field-schemes.ts (test/crawl/empty-field-scheme-list.test.ts runs
 * fieldModelOf on that warning). It is written here, not imported, so the UI bundle that reads fieldModelOf does not
 * take in the crawl code.
 */
const FIELD_SCHEMES_UNUSED_WARNING_START = 'fieldSchemes: not used on this site';

export type FieldModel = 'fieldSchemes' | 'fieldConfigurations' | 'unknown';

export function fieldModelOf(snapshot: Pick<Snapshot, 'stages'>): FieldModel {
  const meta = snapshot.stages.fieldSchemes;
  if (meta === undefined) return 'unknown';
  if (meta.status === 'done') return 'fieldSchemes';
  if (meta.status === 'skipped' && meta.warnings.some((w) => w.startsWith('fieldSchemes: 404 on first call ') || w.startsWith(FIELD_SCHEMES_UNUSED_WARNING_START))) {
    return 'fieldConfigurations';
  }
  return 'unknown';
}

/** The plain answer the resolver gives when a field-configuration change is asked of a field-schemes snapshot. */
export const FIELD_SCHEMES_REFUSAL =
  'This site uses field schemes: hiding is done by removing the field from a field scheme, and contexts no longer limit projects.';
