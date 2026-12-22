// The report's prose: the headline and the "not covered" lines. Plain English, Jira's own terms only.
import type { Snapshot, Stage, StageMeta } from '../model/types';
import { fieldModelOf } from './field-model';
import { schemesUnreadOnSchemesSite } from './schemes-site';
import { outsideAvailability } from './outside-schemes';
import type { ChangeSpec, Effect, ImpactItem } from './types';
import { andList, q } from './dependents';
import { transitionsOnScreens } from '../crawl/transition-screens';
import { isKeptChangingWarning } from '../crawl/shared';
import { GLOBAL_CONTEXT_REFUSAL, GLOBAL_CONTEXT_REFUSAL_MARK } from './verdicts';

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** ' for "Bug" and "Story" issues': each name quoted (JSM's names hold "or"), joined with "and", as the change applies to each. */
function workTypesPhrase(snapshot: Snapshot, ids: readonly string[] | undefined): string {
  if (ids === undefined || ids.length === 0) return '';
  // a work type whose name was not recorded is said by its id, never quoted as if the id were its name; the names are
  // sorted as the rows sort them (dependents.ts workTypeWords), so the headline and the rows name them in one order
  const nameOf = (id: string): string | undefined => (snapshot.workTypes ?? []).find((w) => w.id === id)?.name;
  const unique = [...new Set(ids)];
  const named = unique.flatMap((id) => { const n = nameOf(id); return n === undefined ? [] : [n]; })
    .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0));
  const unnamed = unique.filter((id) => nameOf(id) === undefined).sort((a, b) => Number(a) - Number(b) || (a < b ? -1 : a > b ? 1 : 0));
  const names = [...named.map(q), ...unnamed.map((id) => `issue type ${id}`)];
  return unnamed.length === 0 ? ` for ${andList(names)} issues` : ` for issues of ${andList(names)}`;
}

/** The most project keys a narrowContext headline names (the page's KEY_LIST_MAX). */
export const HEADLINE_KEY_MAX = 8;

/** 'Deleting "Severity"', 'Renaming "Severity" to "Impact"', ... */
export function changePhrase(change: ChangeSpec, fieldName: string, snapshot: Snapshot): string {
  switch (change.kind) {
    case 'delete':
      return `Deleting ${q(fieldName)}`;
    case 'rename':
      return `Renaming ${q(fieldName)} to ${q(change.newName)}`;
    case 'removeFromScreen': {
      const screen = snapshot.screens.find((s) => s.id === change.screenId);
      return `Removing ${q(fieldName)} from screen ${q(screen?.name ?? change.screenId)}`;
    }
    case 'hide': {
      const config = snapshot.fieldConfigs.find((c) => c.id === change.configId);
      return `Hiding ${q(fieldName)} in field configuration ${q(config?.name ?? change.configId)}`;
    }
    case 'narrowContext': {
      const keys = change.keepProjectIds.map((id) => snapshot.projects.find((p) => p.id === id)?.key ?? id);
      // Jira applies a context left with no project to every project: keeping none is deleting the field's contexts
      if (keys.length === 0) return `Removing ${q(fieldName)} from every project (deleting its contexts)`;
      // The first HEADLINE_KEY_MAX keys, then "and N more projects", as the page's selector lines do.
      const listed = keys.length <= HEADLINE_KEY_MAX
        ? keys.join(', ')
        : `${keys.slice(0, HEADLINE_KEY_MAX).join(', ')} and ${plural(keys.length - HEADLINE_KEY_MAX, 'more project', 'more projects')}`;
      return `Narrowing the context of ${q(fieldName)} to ${listed}`;
    }
    case 'removeFromFieldScheme': {
      const scheme = (snapshot.fieldSchemes ?? []).find((s) => s.id === change.schemeId);
      return `Removing ${q(fieldName)} from field scheme ${q(scheme?.name ?? change.schemeId)}${workTypesPhrase(snapshot, change.workTypeIds)}`;
    }
    case 'setRequiredInFieldScheme': {
      const scheme = (snapshot.fieldSchemes ?? []).find((s) => s.id === change.schemeId);
      return `Making ${q(fieldName)} ${change.required ? 'required' : 'optional'} in field scheme ${q(scheme?.name ?? change.schemeId)}${workTypesPhrase(snapshot, change.workTypeIds)}`;
    }
  }
}

/**
 * Counts every BREAKS item as a "thing" (the same number the page's Breaks total shows); each item is one object (a
 * filter with two references to the field is one item). "Across N projects" counts the projects the breaking
 * configuration objects reach (stored-value rows left out); the stored-value rows add their own "(any values stored
 * in M projects)" so a delete never reads as breaking nothing, hedged as the rows are: the snapshot holds no value
 * counts (the page fetches the live count). A "make required" report's row for the issues without a value
 * (MAY_CHANGE F-26, area data) is hedged the same way, "(and any issues without a value in M projects)", and not
 * counted as a thing that may change: the snapshot cannot tell whether any issue lacks a value. When that row is the
 * only one that may change, the headline ends "; any issues without a value in M projects now lack a required value"
 * (", but ..." when nothing breaks): a fact of the change itself, not a claim about what Jira then asks (the row's own
 * sentence says that, and on a field no screen shows nothing asks).
 */
export function headline(change: ChangeSpec, fieldName: string, snapshot: Snapshot, items: readonly ImpactItem[]): string {
  const counted = countedHeadline(change, fieldName, snapshot, items);
  const refusal = globalContextRefusalOf(change, items);
  return refusal === null ? counted : `${counted} ${refusal.headline}`;
}

/**
 * narrowContext that must delete or limit a global context (a context row carries GLOBAL_CONTEXT_REFUSAL_MARK): Jira's
 * REST API documents that it refuses that from April 2026, so the headline and Not covered say Jira may refuse the
 * change (change-context.ts). Null otherwise.
 */
function globalContextRefusalOf(change: ChangeSpec | undefined, items: readonly ImpactItem[] | undefined): ReturnType<typeof GLOBAL_CONTEXT_REFUSAL> | null {
  if (change?.kind !== 'narrowContext' || items === undefined) return null;
  return items.some((i) => i.area === 'contexts' && i.consequence.includes(GLOBAL_CONTEXT_REFUSAL_MARK)) ? GLOBAL_CONTEXT_REFUSAL(change.keepProjectIds.length === 0) : null;
}

function countedHeadline(change: ChangeSpec, fieldName: string, snapshot: Snapshot, items: readonly ImpactItem[]): string {
  const phrase = changePhrase(change, fieldName, snapshot);
  const breaking = items.filter((i) => i.effect === 'BREAKS');
  const dataRows = breaking.filter((i) => i.area === 'data');
  const missing = items.filter((i) => i.effect === 'MAY_CHANGE' && i.area === 'data' && i.rule === 'F-26');
  const mayChange = items.filter((i) => i.effect === 'MAY_CHANGE' && !missing.includes(i)).length;
  const missingProjects = new Set(missing.flatMap((i) => i.projectKeys));
  const missingWhere = missingProjects.size > 0 ? `in ${plural(missingProjects.size, 'project')}` : 'anywhere';
  if (breaking.length === 0) {
    const but = mayChange > 0
      ? `, but ${plural(mayChange, 'thing')} may change${missing.length > 0 ? ` (and any issues without a value ${missingWhere})` : ''}`
      : missing.length > 0 ? `, but any issues without a value ${missingWhere} now lack a required value` : '';
    return `${phrase} breaks nothing the crawl can see${but}.`;
  }
  const projects = new Set(breaking.filter((i) => i.area !== 'data').flatMap((i) => i.projectKeys));
  const valueProjects = new Set(dataRows.flatMap((i) => i.projectKeys));
  const across = projects.size === 0 ? '' : ` across ${plural(projects.size, 'project')}`;
  const values = dataRows.length === 0 ? '' : valueProjects.size > 0 ? ` (any values stored in ${plural(valueProjects.size, 'project')})` : ' (any stored values)';
  const may = mayChange > 0
    ? `; ${plural(mayChange, 'thing')} may change${missing.length > 0 ? ` (and any issues without a value ${missingWhere})` : ''}`
    : missing.length > 0 ? `; any issues without a value ${missingWhere} now lack a required value` : '';
  return `${phrase} breaks ${plural(breaking.length, 'thing')}${across}${values}${may}.`;
}

export function totalsOf(items: readonly ImpactItem[]): Record<Effect, number> {
  const totals: Record<Effect, number> = { BREAKS: 0, MAY_CHANGE: 0, COSMETIC: 0, NONE: 0 };
  for (const item of items) totals[item.effect] += 1;
  return totals;
}

const STAGE_LABEL: Record<Stage, string> = {
  projects: 'Projects',
  fields: 'Custom fields',
  contexts: 'Field contexts',
  screens: 'Screens and screen schemes',
  fieldSchemes: 'Field schemes',
  fieldConfigs: 'Field configurations',
  workflows: 'Workflows',
  filters: 'Filters',
  boards: 'Boards',
  requestTypes: 'Request types',
};

/** The stage was skipped because the site runs the other field model: not a gap in what was read. */
function modelLine(snapshot: Snapshot, meta: StageMeta): string | null {
  const model = fieldModelOf(snapshot);
  if (meta.stage === 'fieldConfigs' && model === 'fieldSchemes' && meta.status === 'skipped') {
    return "Field configurations: not used on this site, which runs Jira's field schemes; those were read instead";
  }
  if (meta.stage === 'fieldConfigs' && schemesUnreadOnSchemesSite(snapshot)) {
    return "Field configurations: not used on this site, which runs Jira's field schemes; those could not be read, so where each field is available and where it is required is not known";
  }
  if (meta.stage === 'fieldSchemes' && model === 'fieldConfigurations') {
    return 'Field schemes: not used on this site, which runs field configurations; those were read instead';
  }
  return null;
}

/**
 * Product-managed fields with availability outside the field scheme (docs/field-schemes.md 2.5): said only when the
 * crawl could not ask every company-managed project (the Field schemes line then names the projects not asked).
 */
export const PRODUCT_MANAGED_CAVEAT =
  "Jira makes some product fields (such as JSM's Status pages and Incident manager) available in projects whose field scheme does not hold them; in the projects not asked (see Field schemes), the reports take availability from field schemes only";
/**
 * src/crawl/field-schemes.ts outsideSchemeWarnings, the projects that were not asked which product fields Jira makes
 * available outside their field scheme. Matched here, not imported, so the UI bundle does not take in the crawl code.
 */
const OUTSIDE_SCHEME_UNASKED_RE = /^fieldSchemes: \d+ company-managed projects? (?:was|were) not asked which product fields Jira makes available there outside the project's field scheme/;

/**
 * The Not covered line for the product fields the crawl found available outside their project's field scheme
 * (outside-schemes.ts), or null. The reports include every field and project the crawl's warning names
 * (SnapshotIndex.fieldProjectIds), so a line is needed only when the warning counted some it did not name: their
 * reports take availability as not known in each company-managed project whose field scheme leaves such a field out and
 * that the warning does not name (SnapshotIndex.outsideUncounted).
 */
export function outsideSchemeLine(snapshot: Pick<Snapshot, 'stages' | 'projects'>): string | null {
  const found = outsideAvailability(snapshot);
  if (!found.found || found.complete) return null;
  return "Product fields Jira makes available in a project whose field scheme does not hold them: the crawl found more than it names (see the crawl status), so the reports of those fields take their availability as not known in each company-managed project whose field scheme leaves them out and that the crawl did not name";
}

export const REST_INTEGRATIONS_LINE =
  "Integrations that create or edit issues through the REST API: not read (they are refused for fields not in the project's field scheme, or missing a required one)";
export const WORKFLOW_WORK_TYPES_LINE =
  "Which work type uses which workflow (a workflow scheme's work type mapping): not read; workflows are followed to projects, not to work types";
/** Not covered, on the delete of a free-text custom field (full-text.ts fullTextDeleteItems). */
export const FULL_TEXT_INCLUDED_LINE =
  'Full-text searches (text ~) that a filter takes from another saved filter through a filter = clause: not followed, so the filters that include such a search are not listed (the searches a filter, quick filter or sub-filter writes itself are)';
/**
 * Not covered, on the delete of a free-text custom field when an automation export is imported: the import keeps the
 * fields a rule's parts name, not its JQL, so a JQL condition, trigger or lookup that searches with `text ~` (which also
 * searches the field's values, full-text.ts) leaves nothing to list.
 */
export const FULL_TEXT_AUTOMATION_LINE =
  'Full-text searches (text ~) in automation rule JQL (JQL conditions, scheduled triggers, lookups): not read, so rules that find issues through this field\'s values are not listed';
export const CREATE_ACTIONS_LINE =
  'Automation Create issue actions that do not set the field: not read (such an action is expected to fail once the field is required: Jira refused a REST create without a required field, and an automation rule was not run)';
export const CONFIG_WORK_TYPES_LINE =
  "Which work type uses which field configuration (a field configuration scheme's work type mapping): read, but not kept; field configurations are followed to projects, not to work types";
export const TRANSITION_SCREENS_LINE =
  "Transition screens: recorded only for transitions that carry a workflow rule naming a custom field; another transition whose screen holds the field (Jira then marks it required there, so completing it is expected to ask for a value; not tested) is not listed";

/** How many of a done stage's gap warnings the "partly read" line quotes; the rest are counted. */
export const PARTLY_READ_SHOWN = 3;

/**
 * The warnings of a done stage that say something was not read: a refused or missing call ("<stage>: <status> on
 * <path>; ..."), something the app cannot see ("<stage>: no ... is visible to the app", such as a service-desk project
 * whose desk is hidden from it), a project whose field scheme could not be told, or a list that kept changing while it
 * was read until the pager gave up (src/crawl/shared.ts keptChangingWarning). Info lines (such as the count of
 * custom fields in no field scheme) say nothing was missed and are left out.
 */
export function gapWarnings(meta: StageMeta): string[] {
  const call = new RegExp(`^${meta.stage}: \\d{3} on `);
  const unseen = new RegExp(`^${meta.stage}: no [^;]* is visible to the app`);
  return meta.warnings.filter(
    (w) =>
      call.test(w) ||
      unseen.test(w) ||
      isKeptChangingWarning(meta.stage, w) ||
      /^fieldSchemes: project \S+ (has no field scheme|is listed on schemes)/.test(w) ||
      OUTSIDE_SCHEME_UNASKED_RE.test(w) ||
      BOARD_FILTER_UNREAD_RE.test(w) ||
      FOLDED_CONTEXTS_RE.test(w) ||
      FOLDED_SCREENS_RE.test(w),
  );
}

/**
 * src/crawl/shared.ts addWarning: past the warning cap, the last warning of the stage counts the warnings it did not
 * keep (it has no stage prefix). Some of them may have been gaps, so the "partly read" line counts them apart from the
 * gaps it knows of, and a stage that kept no gap but dropped warnings still gets a line.
 */
const OVERFLOW_RE = /^… and (\d+) more warnings? not kept$/;

/** How many warnings the stage dropped past the cap (0 when it kept them all). */
function droppedWarnings(meta: StageMeta): number {
  const last = meta.warnings[meta.warnings.length - 1];
  const m = last === undefined ? null : OVERFLOW_RE.exec(last);
  return m ? Number(m[1]) : 0;
}

/** src/crawl/boards.ts: a board whose filter is not among the filters read (its fields are not in the reports). */
const BOARD_FILTER_UNREAD_RE = /^boards: the filter \S+ .*is not among the filters read/;
/** src/crawl/shared.ts addWarning: past the warning cap, one line lists every further field whose contexts were not read. */
const FOLDED_CONTEXTS_RE = /^contexts: (the contexts of (\d+) more fields? could not be read(?: \([\d, ]+\))?)/;
/** src/crawl/shared.ts addWarning: past the warning cap, one line lists every further field whose screens were not listed. */
const FOLDED_SCREENS_RE = /^screens: (the screens of (\d+) more fields? could not be listed(?: \([\d, ]+\))?)/;

/** How a gap warning is quoted and how many gaps it stands for (the folded contexts line stands for each field it lists). */
function gapShown(stage: Stage, w: string): { text: string; weight: number } {
  const folded = FOLDED_CONTEXTS_RE.exec(w) ?? FOLDED_SCREENS_RE.exec(w);
  if (folded) return { text: folded[1] ?? w, weight: Math.max(1, Number(folded[2] ?? '1')) };
  const prefix = `${stage}: `;
  return { text: w.startsWith(prefix) ? w.slice(prefix.length) : w, weight: 1 };
}

function partlyReadLine(stage: Stage, gaps: readonly string[], dropped = 0): string {
  const all = gaps.map((w) => gapShown(stage, w));
  const shown = all.slice(0, PARTLY_READ_SHOWN);
  const more = all.slice(PARTLY_READ_SHOWN).reduce((n, g) => n + g.weight, 0);
  const notKept = dropped === 0 ? '' : `${dropped} more ${dropped === 1 ? 'warning was' : 'warnings were'} not kept, so other parts may not have been read either (see the crawl status)`;
  if (all.length === 0) return `${STAGE_LABEL[stage]}: ${notKept}`;
  return `${STAGE_LABEL[stage]}: partly read: ${shown.map((g) => g.text).join('; ')}${more > 0 ? `; and ${more} more (see the crawl status)` : ''}${notKept === '' ? '' : `; ${notKept}`}`;
}

/**
 * The line of a stage that failed or was skipped. A failed stage leads with its error (src/crawl/consumer.ts keeps the
 * warnings it logged before it threw, and drops every record it stored, so the error is why none of it is in the
 * reports: a quota stop, a 5xx or a timeout, never the per-object warnings before it). A skipped stage's reason is a
 * warning ("not read because the X stage failed", or the refusal that made it skip), so those lead. Either way at most
 * PARTLY_READ_SHOWN warnings are quoted and the rest counted, as partlyReadLine does, so a stage with hundreds of
 * warnings gives a short line.
 */
function notReadLine(meta: StageMeta): string {
  const dropped = droppedWarnings(meta);
  const kept = dropped > 0 ? meta.warnings.slice(0, -1) : meta.warnings;
  const label = STAGE_LABEL[meta.stage];
  const more = (n: number): string => (n > 0 ? `; and ${n} more (see the crawl status)` : '');
  if (meta.status === 'failed') {
    const error = meta.error ?? 'no reason was recorded';
    if (kept.length === 0 && dropped === 0) return `${label} were not read: ${error}`;
    const prefix = `${meta.stage}: `;
    const shown = kept.slice(0, PARTLY_READ_SHOWN).map((w) => (w.startsWith(prefix) ? w.slice(prefix.length) : w));
    const rest = kept.length - shown.length + dropped;
    return shown.length === 0
      ? `${label} were not read: ${error}; before it failed, the stage logged ${dropped} ${dropped === 1 ? 'warning' : 'warnings'} (see the crawl status)`
      : `${label} were not read: ${error}; before it failed, the stage warned: ${shown.join('; ')}${more(rest)}`;
  }
  if (kept.length === 0) return `${label} were not read: ${meta.error ?? 'no reason was recorded'}`;
  // the warning that says why it was not read first, then the others in the order logged
  const why = new RegExp(`^${meta.stage}: not read\\b`);
  const ordered = [...kept.filter((w) => why.test(w)), ...kept.filter((w) => !why.test(w))];
  const shown = ordered.slice(0, PARTLY_READ_SHOWN);
  return `${label} were not read: ${shown.join('; ')}${more(ordered.length - shown.length + dropped)}`;
}

/**
 * Whether a "Make required" report makes the field required anywhere: it has the stored-values row, which is written
 * only when some project of R gets the requirement now. Without the items (callers that list coverage only), assumed.
 */
function makesRequired(items: readonly ImpactItem[] | undefined): boolean {
  return items === undefined || items.some((i) => i.area === 'data' && i.rule === 'F-26');
}

/**
 * The "Not covered" lines. With the report's items, the lines about a change's consequences (unread Create issue
 * actions, unrecorded transition screens) are left out when the change does nothing (a report that stops at once).
 */
export function notCovered(snapshot: Snapshot, change?: ChangeSpec, items?: readonly ImpactItem[], opts: { wholeScheme?: boolean; someWorkTypes?: boolean; freeText?: boolean; freeTextField?: boolean } = {}): string[] {
  const lines: string[] = [];
  const model = fieldModelOf(snapshot);
  for (const meta of Object.values(snapshot.stages)) {
    if (meta.status === 'done') {
      const gaps = gapWarnings(meta);
      const dropped = droppedWarnings(meta);
      if (gaps.length > 0 || dropped > 0) lines.push(partlyReadLine(meta.stage, gaps, dropped));
      continue;
    }
    if (meta.status !== 'failed' && meta.status !== 'skipped') continue;
    const line = modelLine(snapshot, meta);
    if (line !== null) {
      lines.push(line);
      continue;
    }
    lines.push(notReadLine(meta));
  }
  const auto = snapshot.automation;
  lines.push(
    auto === null
      ? 'Automation rules: not read (Forge cannot read them); import an export on the Automation page'
      : `Automation rules: from the export imported ${auto.importedAt}, ${plural(auto.ruleCount, 'rule')}`,
  );
  lines.push('JSM queues and SLAs, Forms (ProForma), issue layouts and notification schemes: not read by this version');
  lines.push('Which work type uses which screen scheme inside an issue type screen scheme: read, but not kept; screens are followed to projects, not to work types');
  lines.push('Board swimlanes, card colours, card layout and the detail view: not read by this version');
  lines.push('Dashboards and gadgets, Confluence macros, other apps and integrations: not read by this version');
  lines.push('Workflow rules from other apps: a field they name only by its display name, or inside a script, is not found');
  if (model === 'fieldSchemes') {
    // the crawl asked every company-managed project which product fields Jira makes available outside its field scheme,
    // and the reports include what it named: a line only for what it could not ask or only counted
    if (snapshot.stages.fieldSchemes.warnings.some((w) => OUTSIDE_SCHEME_UNASKED_RE.test(w))) lines.push(PRODUCT_MANAGED_CAVEAT);
    const outside = outsideSchemeLine(snapshot);
    if (outside !== null) lines.push(outside);
    lines.push(REST_INTEGRATIONS_LINE);
  } else if (schemesUnreadOnSchemesSite(snapshot)) {
    // what Jira does on a field-schemes site holds whether or not the schemes were read
    lines.push(REST_INTEGRATIONS_LINE);
  }
  // a change that reaches a project on only some of its work types (the change names some, or the scheme gives the
  // field only some: opts.someWorkTypes, change-scheme.ts reachesSomeWorkTypes) reaches only the workflows of those work
  // types, which the crawl cannot tell apart. Without opts.someWorkTypes: a change naming work types, unless it is a
  // removal of all the field has in the scheme (opts.wholeScheme). With the report's items, a report with no workflow
  // row has nothing that line qualifies, so it is left out
  const schemeChange = change?.kind === 'removeFromFieldScheme' || change?.kind === 'setRequiredInFieldScheme';
  // removeFromScreen: opts.someWorkTypes when a workflow row names the work types the field is available on in a project
  // (change-screen.ts inWords: a scheme or a context gives it only some), since the row says the mapping was not read
  const partial = (schemeChange && (opts.someWorkTypes
    ?? ((change.workTypeIds?.length ?? 0) > 0 && !(change.kind === 'removeFromFieldScheme' && opts.wholeScheme === true))))
    || (change?.kind === 'removeFromScreen' && opts.someWorkTypes === true);
  const workflowRows = items === undefined || items.some((i) => i.area === 'workflows');
  if (partial && workflowRows) {
    lines.push(WORKFLOW_WORK_TYPES_LINE);
  }
  // hiding the field in a configuration that a project's scheme maps beside others: it applies to some work types only
  if (change?.kind === 'hide' && model !== 'fieldSchemes'
    && snapshot.fieldConfigSchemes.some((s) => s.configIds.includes(change.configId) && s.projectIds.length > 0 && new Set(s.configIds).size > 1)) {
    lines.push(CONFIG_WORK_TYPES_LINE);
  }
  // delete of a free-text field: the full-text searches its report lists are those a JQL text writes itself
  // (full-text.ts); one a filter takes from another through a saved-filter clause is not followed (opts.freeText: the
  // field is a free-text field, a filter writes `text ~`, and some JQL has a saved-filter clause)
  if (change?.kind === 'delete' && opts.freeText === true) lines.push(FULL_TEXT_INCLUDED_LINE);
  // delete of a free-text field with an automation export imported: what rule JQL searches with is not kept
  if (change?.kind === 'delete' && opts.freeTextField === true && auto !== null) lines.push(FULL_TEXT_AUTOMATION_LINE);
  if (change?.kind === 'setRequiredInFieldScheme' && change.required && makesRequired(items)) {
    const createActions = (auto as { createActions?: unknown } | null)?.createActions;
    if (!Array.isArray(createActions)) lines.push(CREATE_ACTIONS_LINE);
    // a snapshot whose workflow records list every transition that shows a screen covers them all
    if (transitionsOnScreens(snapshot.workflows) === null) lines.push(TRANSITION_SCREENS_LINE);
  }
  const refusal = globalContextRefusalOf(change, items);
  if (refusal !== null) lines.push(refusal.notCovered);
  return lines;
}
