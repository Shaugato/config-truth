// Pure helpers for the page: labels, times, sorting, the crawl trace and the "not covered" list. No React, no DOM,
// so test/ui/format.test.ts runs them in plain vitest.
import type { AnswerOf, FieldOptions, FieldSummary, IdleSchemeUse, OutsideSchemeReach, UnplacedState } from '../../src/api';
import type { ChangeSpec, Effect, ImpactItem, ImpactReport } from '../../src/impact/types';
import type { FieldModel } from '../../src/impact/field-model';
import { fieldModelOf } from '../../src/impact/field-model';
import { schemesUnreadOnSchemesSite } from '../../src/impact/schemes-site';
import type { CrawlStatus, FieldRec, Stage, StageMeta } from '../../src/model/types';
import { STAGES } from '../../src/model/types';
import type { ImpactAnswerTrim, UnpackedImpactReport } from '../../src/resolver-deps';

export const STAGE_LABEL: Record<Stage, string> = {
  projects: 'Projects',
  fields: 'Custom fields',
  contexts: 'Field contexts',
  screens: 'Screens',
  fieldSchemes: 'Field schemes',
  fieldConfigs: 'Field configurations',
  workflows: 'Workflows',
  filters: 'Filters',
  boards: 'Boards',
  requestTypes: 'Request types',
};

/** One line per stage for the "How it reads your site" disclosure. */
export const STAGE_EXPLAINER: Record<Stage, string> = {
  projects: 'Lists every project (company- and team-managed), so later stages can name the projects a thing reaches.',
  fields: 'Lists every custom field with its type, searcher, lock state and last-used date, plus the system fields so JQL names are never confused.',
  contexts: 'Reads each field\u2019s contexts: which projects and issue types the field exists in (global or scoped).',
  screens: 'Reads which screens hold the field, then screen schemes and issue type screen schemes down to the project.',
  fieldSchemes: 'Reads every field scheme: the projects that use it, the custom fields it holds, where a field is required or limited to some work types, and each project\u2019s work types. On a site that still uses field configurations this stage is skipped.',
  fieldConfigs: 'Reads the field configurations that hide or require the field, and the schemes that map them to projects. On a site that uses field schemes this stage is skipped: Jira no longer applies field configurations there.',
  workflows: 'Reads every workflow and scans each transition\u2019s conditions, validators and post functions for the field id.',
  filters: 'Reads every saved filter\u2019s JQL and finds the field by name, alias or cf[id], in the WHERE clause or ORDER BY.',
  boards: 'Reads every board: its filter, estimation and ranking field, quick filters and kanban sub-filter.',
  requestTypes: 'Reads the request types of each service desk the app can see, and which custom fields sit on each request form (visible, required or hidden), with its work type and request type groups (a request type in no group is not on the customer portal). Jira shows hidden form fields and restricted request types only to a desk administrator, so on a desk where the app is only an agent they are not read. To read them, give the app a project role that has the Administer projects permission on the desk’s project (being an agent there is not enough).',
};

/** What the app never reads, whatever the crawl did. Shown on every coverage list. */
export const NEVER_READ: readonly string[] = [
  'Automation rules: Forge cannot read them. Import the rules export on the Automation page to cover them.',
  'Dashboards and gadgets that filter or group by the field.',
  'Confluence pages with Jira macros or charts that name the field.',
  'Settings of other Marketplace apps that store the field id.',
  'Issue history and the values themselves, beyond the live count on the Field page.',
];

export const EFFECT_LABEL: Record<Effect, string> = { BREAKS: 'Breaks', MAY_CHANGE: 'May change', COSMETIC: 'Cosmetic', NONE: 'Unaffected' };
export const EFFECT_CLASS: Record<Effect, string> = { BREAKS: 'breaks', MAY_CHANGE: 'may', COSMETIC: 'cosmetic', NONE: 'none' };
export const EFFECTS: readonly Effect[] = ['BREAKS', 'MAY_CHANGE', 'COSMETIC', 'NONE'];

const TYPE_WORDS: Record<string, string> = {
  select: 'Select list (single)',
  multiselect: 'Select list (multiple)',
  cascadingselect: 'Select list (cascading)',
  radiobuttons: 'Radio buttons',
  multicheckboxes: 'Checkboxes',
  float: 'Number',
  textfield: 'Short text',
  textarea: 'Paragraph',
  readonlyfield: 'Read-only text',
  datepicker: 'Date',
  datetime: 'Date and time',
  userpicker: 'User',
  multiuserpicker: 'Users',
  grouppicker: 'Group',
  multigrouppicker: 'Groups',
  labels: 'Labels',
  url: 'URL',
  version: 'Version',
  multiversion: 'Versions',
  project: 'Project',
  importid: 'Import id',
  'gh-sprint': 'Sprint',
  'gh-lexo-rank': 'Rank',
  'sd-request-participants': 'Request participants',
  'sd-customer-organizations': 'Organizations',
  // Atlassian-managed types seen on the live dev site (scripts/out/live/snapshot.json, 20 Dec 2026)
  'atlassian-team': 'Team',
  'atlas-project': 'Project (Atlassian Home)',
  goals: 'Goals',
  'focus-areas': 'Focus areas',
  'agent-sessions': 'Agent sessions',
  'jwm-category': 'Category',
  firstresponsedate: 'Date of first response',
  timeinstatus: 'Time in status',
  'gh-epic-color': 'Epic colour',
  'gh-epic-label': 'Epic name',
  'gh-epic-link': 'Epic link',
  'gh-epic-status': 'Epic status',
  'jsw-issue-color': 'Issue colour',
  'jsw-story-points': 'Story points',
  'jpo-custom-field-parent': 'Parent link (Plans)',
  'jpo-custom-field-baseline-start': 'Target start (Plans)',
  'jpo-custom-field-baseline-end': 'Target end (Plans)',
  'sd-sla-field': 'SLA',
  'sd-approvals': 'Approvals',
  'sd-sentiment': 'Sentiment',
  'sd-request-language': 'Request language',
  'sd-request-feedback': 'Satisfaction rating',
  'sd-request-feedback-date': 'Satisfaction date',
  'vp-origin': 'Request type',
  'responders-entity-field-cftype': 'Responders',
  'status-pages-entity-field-cftype': 'Status pages',
  'proforma-forms-field-cftype': 'Forms',
  'forms-total-field-cftype': 'Forms count (total)',
  'forms-open-field-cftype': 'Forms count (open)',
  'forms-submitted-field-cftype': 'Forms count (submitted)',
  'forms-locked-field-cftype': 'Forms count (locked)',
  'work-category-field-cftype': 'Work category',
  designcf: 'Designs (development)',
  devsummarycf: 'Development summary',
  vulnerabilitycf: 'Vulnerabilities (development)',
  'read-only-string-issue-field': 'Read-only text',
};

/**
 * 'com.atlassian.jira.plugin.system.customfieldtypes:select' -> 'Select list (single)'. A type this app has no words for
 * is named as such, with its key tail so it can still be looked up: 'Other type (weird-thing)'.
 */
export function fieldTypeLabel(field: Pick<FieldRec, 'typeKey' | 'schemaType'>): string {
  if (field.typeKey) {
    const tail = field.typeKey.slice(field.typeKey.lastIndexOf(':') + 1);
    return TYPE_WORDS[tail] ?? `Other type (${tail})`;
  }
  return field.schemaType ?? 'Unknown type';
}

/**
 * Why a field on a field-schemes site reaches no project, for its Reach cell: an IdleSchemeUse when only field schemes
 * no listed project uses hold it (the fields.list answer's idleSchemeUse), 'workTypes' when a scheme a project uses
 * holds it only for work types those projects do not use, and undefined when no field scheme holds it. A field that a
 * scheme a project uses holds only for such work types, and that a scheme a project the app cannot see uses also holds
 * (the answer's unseenSchemeUseOfUsedFields), is 'unseen'; when that project only may use it, 'workTypesMaybeUnseen'.
 */
export type NoReachReason = IdleSchemeUse | 'workTypes' | 'workTypesMaybeUnseen';

/** The NoReachReason of a field-schemes field from the fields.list answer's maps (see NoReachReason). */
export function noReachReasonOf(
  fieldId: string,
  heldByUsedScheme: boolean,
  idleSchemeUse: Readonly<Record<string, IdleSchemeUse>>,
  usedToo: Readonly<Record<string, Exclude<IdleSchemeUse, 'none'>>>,
): NoReachReason | undefined {
  const idle = idleSchemeUse[fieldId];
  if (idle !== undefined) return idle;
  const also = usedToo[fieldId];
  if (also === 'unseen') return 'unseen';
  if (also === 'maybeUnseen') return 'workTypesMaybeUnseen';
  return heldByUsedScheme ? 'workTypes' : undefined;
}

/**
 * The reach of a field with a global context on a field-configuration site that records team-managed projects, when the
 * reach leaves one out (the fields.list and field.options answers' globalContextTeamManaged): a global context reaches
 * every company-managed project, and a team-managed project only when a context of the field lists it
 * (src/impact/index.ts contextProjectIds). `teamManaged`: how many team-managed projects the reach holds;
 * `projectReach`: the whole reach (the field's projectReach). The reach is every company-managed project plus those
 * team-managed ones, so when the two counts are equal the snapshot records no company-managed project, and the label
 * says so instead of "All company-managed projects". `contexts`: the field's context count, for the Field page's lede
 * ("through N contexts"), said right after the company-managed clause; left out when the reach is no project.
 */
export function companyManagedReachLabel(teamManaged: number, projectReach: number, contexts?: number | null): string {
  const through = contexts !== undefined && contexts !== null ? ` through ${plural(contexts, 'context')}` : '';
  if (projectReach <= teamManaged) {
    // no company-managed project in the snapshot: the global context reaches none
    const none = 'a global context reaches only company-managed projects, and the snapshot records none';
    if (teamManaged === 0) return `No projects (${none})`;
    return `${plural(teamManaged, 'team-managed project')} a context lists${through} (${none})`;
  }
  const label = `All company-managed projects (global context)${through}`;
  return teamManaged > 0 ? `${label} and ${plural(teamManaged, 'team-managed project')} a context lists` : label;
}

/**
 * The Reach column of the fields list: the engine's FieldSummary.projectReach. On a field-schemes site the engine counts
 * the projects whose field scheme holds the field (for the work types those projects use) and gives -1 when that is
 * every project; elsewhere it counts the projects the field's contexts reach, -1 for a global context (one whose reach
 * leaves out a team-managed project is counted, and labelled by companyManagedReachLabel). `noReach` says
 * why a field-schemes field reaches no project (see NoReachReason). With the field model 'unknown' (the Field schemes
 * stage did not finish and nothing says the site runs field schemes) the count is still the contexts', but on a
 * field-schemes site contexts do not decide where a field is available, so the label says the model is not known.
 */
export function reachLabel(projectReach: number, model: FieldModel = 'fieldConfigurations', noReach?: NoReachReason): string {
  if (model === 'fieldSchemes') {
    if (projectReach < 0) return 'All projects (field schemes)';
    if (projectReach === 0) {
      if (noReach === 'none') return 'No projects (only in field schemes no project uses)';
      if (noReach === 'unseen') return 'No projects the app can see (in a field scheme a project the app cannot see uses)';
      if (noReach === 'maybeUnseen') return 'No projects the app can see (only in field schemes no project the app can see uses)';
      if (noReach === 'workTypes') return 'No projects (its field schemes hold it only for work types their projects do not use)';
      if (noReach === 'workTypesMaybeUnseen') return 'No projects the app can see (a project the app cannot see may use one of its field schemes)';
      return 'No projects (in no field scheme)';
    }
    return `${plural(projectReach, 'project')} (field schemes)`;
  }
  if (model === 'unknown') return `${reachCountLabel(projectReach)} by its contexts (field model not known)`;
  if (projectReach < 0) return 'All projects (global context)';
  if (projectReach === 0) return 'No projects';
  return projectReach === 1 ? '1 project' : `${projectReach} projects`;
}

/**
 * The Reach cell of a field that no field scheme a project uses holds and whose availability outside the field schemes is
 * open (the fields.list answer's unplacedAvailability): Jira lists it as available in a company-managed project without
 * the crawl recording which ('listed'), or the crawl could not tell whether Jira does ('unsettled'). Its reach is then
 * not known, so the cell names no count.
 */
export function unplacedReachLabel(state: UnplacedState): string {
  return state === 'listed'
    ? 'Not known: in no field scheme, but Jira lists it as available in a company-managed project (which one was not recorded)'
    : 'Not known: in no field scheme, and the crawl could not tell whether Jira makes it available outside field schemes';
}

/**
 * The Field page's words, after "in no field scheme a project uses", for such a field (unplacedReachLabel): what is
 * known of where it is available.
 */
export function unplacedFieldNote(state: UnplacedState): string {
  return state === 'listed'
    ? 'Jira lists it as available in a company-managed project anyway (which one was not recorded)'
    : 'the crawl could not tell whether Jira makes it available outside field schemes, so where it is available is not known';
}

/**
 * The words, after "in no field scheme a project uses", for such a field when Jira also lists it outside field schemes in
 * more projects than the crawl named (the crawl names 5 per field, then ", and N more"): the named projects are said
 * apart, and this says the rest is not known.
 */
export const UNPLACED_MORE_NOTE = 'Jira lists it as available outside field schemes in more projects than the crawl named (see the crawl status), so where else it is available is not known';

/**
 * The Reach cell of a field in no field scheme a project uses that Jira lists outside field schemes in more projects than
 * the crawl named (both unplacedAvailability and outsideSchemeReach): the projects it knows, then that the rest is not known.
 */
export function unplacedOutsideReachLabel(projectReach: number, split: OutsideSchemeReach): string {
  if (projectReach < 0) return outsideReachLabel(projectReach, split);
  return `At least ${outsideReachLabel(projectReach, split)}; Jira lists it in more projects than the crawl named`;
}

/** "its field scheme" for one project, "their field schemes" for several. */
export function ownSchemeWords(projects: number): string {
  return projects === 1 ? 'its field scheme' : 'their field schemes';
}

/**
 * The Reach cell of a field Jira lists in some project outside that project's field scheme (the fields.list answer's
 * outsideSchemeReach): the count, then how it splits, so the field schemes are not credited with those projects.
 */
export function outsideReachLabel(projectReach: number, split: OutsideSchemeReach): string {
  const parts = [
    ...(split.schemes > 0 ? [`${split.schemes} through field schemes`] : []),
    `${split.outside} outside ${ownSchemeWords(split.outside)}`,
    ...(split.other > 0 ? [`${split.other} on no field scheme the crawl recorded`] : []),
  ];
  return `${projectReach < 0 ? 'All projects' : plural(projectReach, 'project')}: ${parts.join(', ')}`;
}

/**
 * The reach of a field on a field-schemes site whose field schemes the crawl could not read (schemesUnreadOnSchemesSite):
 * the engine then counts the company-managed projects, where the field may be available (-1 when that is every project);
 * the contexts tell nothing there.
 */
export function schemesUnreadReachLabel(projectReach: number): string {
  if (projectReach < 0) return 'May be available in every project (field schemes not read)';
  if (projectReach === 0) return 'No company-managed projects (field schemes not read)';
  return `May be available in ${plural(projectReach, 'company-managed project')} (field schemes not read)`;
}

/** A snapshot read over more than this before its "as of" says so on the Overview (readSpanOf). */
export const READ_SPAN_NOTE_MS = 60 * 60 * 1000;

/**
 * When reading the snapshot began (the earliest start of its stages) and how many whole hours before its "as of", when
 * that is more than READ_SPAN_NOTE_MS: a crawl that waited for Jira's hourly limit, or for this site's share of it, can
 * take many hours, and the "as of" is when it finished, so what its first stages read is older than that. Null otherwise.
 */
export function readSpanOf(coverage: Pick<AnswerOf<'snapshot.coverage'>, 'asOf' | 'stages'> | null): { from: string; hours: number } | null {
  if (!coverage) return null;
  const end = Date.parse(coverage.asOf);
  const starts = coverage.stages.map((s) => (s.startedAt === null ? NaN : Date.parse(s.startedAt))).filter((t) => Number.isFinite(t));
  if (!Number.isFinite(end) || starts.length === 0) return null;
  const first = Math.min(...starts);
  if (end - first <= READ_SPAN_NOTE_MS) return null;
  return { from: new Date(first).toISOString(), hours: Math.floor((end - first) / READ_SPAN_NOTE_MS) };
}

/** Whether the coverage answer is of a field-schemes site whose field schemes were not read (null coverage: no). */
export function schemesUnreadOfCoverage(coverage: AnswerOf<'snapshot.coverage'> | null): boolean {
  if (!coverage) return false;
  const stages = Object.fromEntries(coverage.stages.map((s) => [s.stage, s])) as Record<Stage, StageMeta>;
  return schemesUnreadOnSchemesSite({ stages });
}

/** A project reach count without saying what decides it (used when the field model could not be read). */
export function reachCountLabel(projectReach: number): string {
  if (projectReach < 0) return 'All projects';
  if (projectReach === 0) return 'No projects';
  return plural(projectReach, 'project');
}

/** The site's field model from the coverage answer's stage list (null coverage: unknown). */
export function fieldModelOfCoverage(coverage: AnswerOf<'snapshot.coverage'> | null): FieldModel {
  if (!coverage) return 'unknown';
  const stages = Object.fromEntries(coverage.stages.map((s) => [s.stage, s])) as Record<Stage, StageMeta>;
  return fieldModelOf({ stages });
}

/** The crawl's marker for a stage whose Jira model the site does not use (src/crawl/shared.ts SKIP_MODEL_MARKER). */
const MODEL_UNUSED = 'not used on this site';

/**
 * A stage skipped because the site runs the other field model: fieldConfigs on a field-schemes site, or fieldSchemes
 * (404 on its first call) on a field-configuration site. That is the expected state, not a gap in coverage.
 */
export function isModelSkip(meta: Pick<StageMeta, 'stage' | 'status' | 'warnings'>): boolean {
  if (meta.status !== 'skipped') return false;
  if (meta.warnings.some((w) => w.startsWith(`${meta.stage}: ${MODEL_UNUSED}`))) return true;
  return meta.stage === 'fieldSchemes' && meta.warnings.some((w) => w.startsWith('fieldSchemes: 404 on first call '));
}

/**
 * The plain note shown for a model skip, in place of a warning. A Field configurations skip says the previous stage read
 * the field schemes only when the Field schemes stage (`schemes`, the same run's) finished: the fieldConfigs probe can
 * find a field-schemes site after the Field schemes stage failed (src/impact/schemes-site.ts).
 */
export function modelSkipNote(meta: Pick<StageMeta, 'stage'>, schemes: Pick<StageMeta, 'status'>): string {
  if (meta.stage === 'fieldSchemes') return 'Not used on this site: it still uses field configurations, which the next stage reads.';
  return schemes.status === 'done'
    ? 'Not used on this site: it uses field schemes, which the previous stage read. Jira no longer applies field configurations here.'
    : 'Not used on this site: it runs Jira’s field schemes, but the Field schemes stage did not finish, so they were not read.';
}

export function plural(n: number, word: string, pluralWord = `${word}s`): string {
  return `${n} ${n === 1 ? word : pluralWord}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return 'never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
}

const ISO_INSTANT = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z\b/g;

/** A report line with every ISO instant in it written as formatDateTime writes it (the Not covered automation line). */
export function readableDates(line: string): string {
  return line.replace(ISO_INSTANT, (iso) => formatDateTime(iso));
}

/** "A", "A and B", "A, B and C". */
export function andList(items: readonly string[]): string {
  if (items.length <= 1) return items.join('');
  return `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`;
}

/**
 * `iso` as "HH:MM UTC", with " on YYYY-MM-DD" when its UTC date is not that of `now`; rounded up to the minute when
 * `up`, else down. The crawl's wait lines (src/crawl/long-wait.ts) and the resolver's refusals (src/resolver.ts
 * utcMinute) write times so, and a note shown next to them must use the same clock. `iso` itself when it is not a time.
 */
export function utcMinute(iso: string, now: Date = new Date(), up = false): string {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const m = up ? Math.ceil(t / 60_000) * 60_000 : Math.floor(t / 60_000) * 60_000;
  const at = new Date(m).toISOString();
  const hm = `${at.slice(11, 16)} UTC`;
  return at.slice(0, 10) === now.toISOString().slice(0, 10) ? hm : `${hm} on ${at.slice(0, 10)}`;
}

export function formatTime(iso: string | null | undefined): string {
  if (!iso) return '--:--:--';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '--:--:--';
  return d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
}

/** Whole local calendar days from the date of `then` to the date of `now` (0 on the same local date). */
function localDaysBetween(then: Date, now: Date): number {
  const day = (d: Date) => Date.UTC(d.getFullYear(), d.getMonth(), d.getDate());
  return Math.round((day(now) - day(then)) / 86_400_000);
}

/**
 * 'just now', '4 min ago', '3 h ago', 'yesterday', '12 days ago', or a date beyond 60 days. From 24 hours on, the days
 * are counted between local calendar dates, as formatDateTime shows the date next to it: a time on the day before
 * today is 'yesterday', one two dates back is '2 days ago', however many hours that is.
 */
export function relativeTime(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return 'never';
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return iso;
  const s = Math.round((now.getTime() - t) / 1000);
  if (s < 45) return 'just now';
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = localDaysBetween(new Date(t), now);
  // a day longer than 24 hours (a daylight-saving change) can hold 24 hours on one date
  if (d < 1) return `${h} h ago`;
  if (d === 1) return 'yesterday';
  if (d <= 60) return `${d} days ago`;
  return formatDateTime(iso);
}

export function durationLabel(startIso: string | null, endIso: string | null, now: Date = new Date()): string {
  if (!startIso) return '-';
  const start = Date.parse(startIso);
  const end = endIso ? Date.parse(endIso) : now.getTime();
  if (!Number.isFinite(start) || !Number.isFinite(end)) return '-';
  const s = Math.max(0, Math.round((end - start) / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest === 0 ? `${m} min` : `${m} min ${rest} s`;
}

/**
 * The Field page lede's last-use part, a phrase that reads on its own: "last used 4 days ago" only when Jira gave a
 * date; otherwise what Jira said (lastUsedLabel's words are for the Fields table's "Last used" column, under its header).
 */
export function lastUsedPhrase(field: Pick<FieldRec, 'lastUsedType' | 'lastUsedAt'>, now: Date = new Date()): string {
  if (field.lastUsedType === 'TRACKED') return field.lastUsedAt ? `last used ${relativeTime(field.lastUsedAt, now)}` : 'last use tracked by Jira, but no date given';
  if (field.lastUsedType === 'NOT_TRACKED') return 'last use not tracked by Jira';
  if (field.lastUsedType === 'NO_INFORMATION') return 'Jira has no last-use date for it';
  return 'last use not known';
}

export function lastUsedLabel(field: Pick<FieldRec, 'lastUsedType' | 'lastUsedAt'>, now: Date = new Date()): string {
  if (field.lastUsedType === 'TRACKED') return field.lastUsedAt ? relativeTime(field.lastUsedAt, now) : 'tracked, no date';
  if (field.lastUsedType === 'NOT_TRACKED') return 'not tracked';
  if (field.lastUsedType === 'NO_INFORMATION') return 'no information';
  return 'unknown';
}

export interface ChangeNames {
  screens?: Map<string, string>;
  configs?: Map<string, string>;
  projects?: Map<string, string>;
  schemes?: Map<string, string>;
  workTypes?: Map<string, string>;
}

/**
 * Work-type ids in the order the report names them (workTypeWords in src/impact/dependents.ts): by name, letter case
 * ignored, then the ids with no name by number. Jira lists a field's work types in a field scheme in no fixed order, and
 * an admin ticks them in any order, so the page sorts them the same way before it says them.
 */
export function sortWorkTypeIds(ids: readonly string[], names: ReadonlyMap<string, string> | undefined): string[] {
  const nameOf = (id: string): string | undefined => names?.get(id);
  const byText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  const named = ids.filter((id) => nameOf(id) !== undefined)
    .sort((a, b) => {
      const na = nameOf(a) ?? '';
      const nb = nameOf(b) ?? '';
      return na.localeCompare(nb, 'en', { sensitivity: 'base' }) || byText(na, nb) || byText(a, b);
    });
  const unnamed = ids.filter((id) => nameOf(id) === undefined).sort((a, b) => Number(a) - Number(b) || byText(a, b));
  return [...named, ...unnamed];
}

/**
 * " for “Bug” and “Task”": each work type quoted, as field, scheme and screen names are, and joined with "and". A work
 * type name can hold "or" or a comma (the service desk's "Submit a request or incident"), so unquoted names joined with
 * commas read as more work types than the change names. Sorted as the report sorts them (sortWorkTypeIds).
 */
function workTypesPart(ids: readonly string[] | undefined, names: ChangeNames): string {
  if (!ids || ids.length === 0) return '';
  return ` for ${andList(sortWorkTypeIds(ids, names.workTypes).map((id) => `\u201c${names.workTypes?.get(id) ?? id}\u201d`))}`;
}

/**
 * The sentence under the Field scheme selector that says what the change does in the picked scheme, limited to the
 * work types the change names (the same quoted list as the Evaluating line), or the whole scheme when it names none.
 */
export function schemeChangeSentence(kind: SchemeKind, makeRequired: boolean, workTypeIds: readonly string[] | undefined, workTypeNames: Map<string, string>): string {
  const part = workTypesPart(workTypeIds, { workTypes: workTypeNames });
  if (kind === 'setRequiredInFieldScheme') return `The change makes it ${makeRequired ? 'required' : 'optional'} there${part}.`;
  return `The change takes it out of the scheme${part}.`;
}

/** How many project keys a sentence lists before it shortens the list to the first ones and "and N more projects". */
export const KEY_LIST_MAX = 8;

/**
 * A project-key list for a sentence or a label: "all projects" when it covers every live project (`every`), the keys
 * when there are at most KEY_LIST_MAX, else the first KEY_LIST_MAX and "and N more projects". `full` is every key, for a
 * title, when the text does not list them all (null otherwise); `text` is '' for no key (the caller words that case).
 */
export function projectKeysText(keys: readonly string[], every = false): { text: string; full: string | null } {
  const all = keys.join(', ');
  if (keys.length === 0) return { text: '', full: null };
  if (every) return { text: 'all projects', full: all };
  if (keys.length <= KEY_LIST_MAX) return { text: all, full: null };
  return { text: `${keys.slice(0, KEY_LIST_MAX).join(', ')} and ${plural(keys.length - KEY_LIST_MAX, 'more project', 'more projects')}`, full: all };
}

/** How many work type names a direction chip lists before it shortens the list to the first ones and "and N more work types". */
export const WORK_TYPE_LIST_MAX = 3;

/**
 * A work-type name list for a chip label: every name when there are at most WORK_TYPE_LIST_MAX, else the first
 * WORK_TYPE_LIST_MAX and "and N more work types". `full` is every name, for a title, when the text does not list them
 * all (null otherwise). A service desk's work type names are long ("[System] Service request with approvals"), so a
 * chip that named every one would run over the chips under it.
 */
export function workTypeListText(names: readonly string[], max = WORK_TYPE_LIST_MAX): { text: string; full: string | null } {
  const all = names.join(', ');
  if (names.length <= max) return { text: all, full: null };
  return { text: `${names.slice(0, max).join(', ')} and ${plural(names.length - max, 'more work type', 'more work types')}`, full: all };
}

/**
 * Whether a report row's project keys include every live project of the site (`liveProjectKeys` from field.options).
 * Exact: each live key must be in the row; a row key Jira no longer knows (a project id the snapshot has no key for)
 * never stands in for a live one. False when the live list is unknown or has fewer than two projects.
 */
export function keysCoverEveryProject(keys: readonly string[], liveProjectKeys: readonly string[] | null | undefined): boolean {
  if (!liveProjectKeys || liveProjectKeys.length < 2) return false;
  const have = new Set(keys);
  return liveProjectKeys.every((k) => have.has(k));
}

/**
 * A report row's Projects cell: projectKeysText of its keys, "all projects" when they include every live project.
 * The cell shows `text`, with `full` (every key) in its title when the text does not list them all.
 */
export function rowKeysText(keys: readonly string[], liveProjectKeys: readonly string[] | null | undefined = null): { text: string; full: string | null } {
  return projectKeysText(keys, keysCoverEveryProject(keys, liveProjectKeys));
}

/** Whether a scheme's live projects are every live project of the site (liveProjectCount from field.options). */
export function schemeCoversEveryProject(s: Pick<SchemeOption, 'projectKeys'>, liveProjectCount: number | null | undefined): boolean {
  return typeof liveProjectCount === 'number' && liveProjectCount > 1 && new Set(s.projectKeys).size >= liveProjectCount;
}

export function changeLabel(change: ChangeSpec, names: ChangeNames = {}): string {
  switch (change.kind) {
    case 'delete':
      return 'Delete the field';
    case 'rename':
      return change.newName.trim() ? `Rename to \u201c${change.newName.trim()}\u201d` : 'Rename (type a new name)';
    case 'removeFromScreen':
      return `Remove from screen \u201c${names.screens?.get(change.screenId) ?? change.screenId}\u201d`;
    case 'hide':
      return `Hide in field configuration \u201c${names.configs?.get(change.configId) ?? change.configId}\u201d`;
    case 'narrowContext': {
      // shortened as every other key list on the page; changeLabelFull gives every key, for a title
      const keys = change.keepProjectIds.map((id) => names.projects?.get(id) ?? id);
      // Jira cannot narrow a context to no project (a context with no project applies to every project): keeping none means deleting the contexts
      return keys.length === 0 ? 'Remove from every project (delete its contexts)' : `Restrict to ${projectKeysText(keys).text}`;
    }
    case 'removeFromFieldScheme':
      return `Remove from field scheme \u201c${names.schemes?.get(change.schemeId) ?? change.schemeId}\u201d${workTypesPart(change.workTypeIds, names)}`;
    case 'setRequiredInFieldScheme':
      return `Make ${change.required ? 'required' : 'optional'} in field scheme \u201c${names.schemes?.get(change.schemeId) ?? change.schemeId}\u201d${workTypesPart(change.workTypeIds, names)}`;
  }
}

/**
 * The change's label with nothing shortened, for a title, when changeLabel shortens it (a Restrict to projects that keeps
 * more than KEY_LIST_MAX projects); null otherwise.
 */
export function changeLabelFull(change: ChangeSpec, names: ChangeNames = {}): string | null {
  if (change.kind !== 'narrowContext') return null;
  const keys = change.keepProjectIds.map((id) => names.projects?.get(id) ?? id);
  const short = projectKeysText(keys);
  return short.full === null ? null : `Restrict to ${short.full}`;
}

/**
 * The line under the Restrict to projects selector: how many of the listed projects are kept, and their keys (`keysText`,
 * shortened by projectKeysText). "Keeping 3 of the 60 projects listed: APPS, ITS, PAPI."
 */
export function keptLine(kept: number, listed: number, keysText: string): string {
  return listed <= 1 ? `Keeping ${keysText}.` : `Keeping ${kept} of the ${listed} projects listed: ${keysText}.`;
}

// ---------- the Field page's change chips and field scheme selector ----------

export type SchemeOption = FieldOptions['fieldSchemes'][number];
export type SchemeKind = 'removeFromFieldScheme' | 'setRequiredInFieldScheme';

const COMMON_KINDS: readonly ChangeSpec['kind'][] = ['delete', 'rename', 'removeFromScreen'];
/** The changes the Field page offers on each field model. */
export const KINDS_BY_MODEL: Record<FieldModel, readonly ChangeSpec['kind'][]> = {
  fieldSchemes: [...COMMON_KINDS, 'removeFromFieldScheme', 'setRequiredInFieldScheme'],
  fieldConfigurations: [...COMMON_KINDS, 'hide', 'narrowContext'],
  unknown: COMMON_KINDS,
};
const KIND_LABEL: Record<Exclude<ChangeSpec['kind'], 'setRequiredInFieldScheme'>, string> = {
  delete: 'Delete',
  rename: 'Rename',
  removeFromScreen: 'Remove from screen',
  hide: 'Hide in field configuration',
  narrowContext: 'Restrict to projects',
  removeFromFieldScheme: 'Remove from field scheme',
};

/** Why a scheme cannot take this change, or null when it can. */
export function schemeBlock(s: SchemeOption, kind: SchemeKind): string | null {
  if (!s.holdsField) return 'does not hold the field';
  if (kind === 'removeFromFieldScheme' && !s.canRemove) return 'Jira does not allow removing this field from it';
  if (kind === 'setRequiredInFieldScheme' && !s.canChangeRequired) return 'Jira does not allow changing whether this field is required in it';
  return null;
}

/** The field's per-work-type requirement flags in one scheme (FieldOptionsAnswer.workTypeRequiredByScheme). */
export type WorkTypeFlags = readonly { workTypeId: string; isRequired: boolean }[];

/**
 * Whether the scheme makes the field required for one work type: the work type's own flag wins over the scheme-wide
 * setting, exactly as the engine reads it (requiredForWorkType in src/impact/index.ts).
 */
export function requiredFor(s: Pick<SchemeOption, 'isRequired'>, flags: WorkTypeFlags, workTypeId: string): boolean {
  const own = flags.find((f) => f.workTypeId === workTypeId);
  return own ? own.isRequired : s.isRequired === true;
}

/** The requirement in words, from the same data the engine reads: the scheme-wide setting and the per-work-type flags. */
function requirementWords(s: SchemeOption, workTypeNames: Map<string, string>, flags: WorkTypeFlags): { only: string; words: string; mixed: boolean } {
  const list = (ids: readonly string[]) => sortWorkTypeIds(ids, workTypeNames).map((id) => workTypeNames.get(id) ?? id).join(', ');
  if (s.workTypeIds.length > 0) {
    const req = s.workTypeIds.filter((id) => requiredFor(s, flags, id));
    const opt = s.workTypeIds.filter((id) => !requiredFor(s, flags, id));
    const only = ` for ${list(s.workTypeIds)} only`;
    if (opt.length === 0) return { only, words: 'required', mixed: false };
    if (req.length === 0) return { only, words: 'optional', mixed: false };
    return { only, words: `required for ${list(req)}, optional for ${list(opt)}`, mixed: true };
  }
  const base = s.isRequired === true;
  const others = flags.filter((f) => f.isRequired !== base).map((f) => f.workTypeId);
  const extra = others.length > 0 ? `, ${base ? 'optional' : 'required'} for ${list(others)}` : '';
  return { only: '', words: `${base ? 'required' : 'optional'}${extra}`, mixed: false };
}

/** How the scheme holds the field today, in words ("holds it for Epic, Story only, required"). */
export function schemeState(s: SchemeOption, workTypeNames: Map<string, string>, flags: WorkTypeFlags = []): string {
  if (!s.holdsField) return 'does not hold the field';
  const r = requirementWords(s, workTypeNames, flags);
  return r.mixed ? `holds it${r.only}: ${r.words}` : `holds it${r.only}, ${r.words}`;
}

/** "required", "optional", "required for Epic, Story only": the Field schemes row of the snapshot card. */
export function schemeHoldDetail(s: SchemeOption, workTypeNames: Map<string, string>, flags: WorkTypeFlags = []): string {
  const r = requirementWords(s, workTypeNames, flags);
  return r.mixed ? `${r.only.trim()}: ${r.words}` : `${r.words}${r.only}`;
}

/** The work types a scheme holds the field for, split by whether the field is required for them today. */
export interface RequirementSplit {
  required: string[];
  optional: string[];
}

export function requirementSplit(s: Pick<SchemeOption, 'isRequired'>, flags: WorkTypeFlags, offered: readonly string[]): RequirementSplit {
  return { required: offered.filter((id) => requiredFor(s, flags, id)), optional: offered.filter((id) => !requiredFor(s, flags, id)) };
}

/**
 * The directions "Make required/optional in field scheme" can go that change something: required when some offered work
 * type is optional today, optional when some is required (both when it is mixed). With no work type known, the
 * scheme-wide setting decides.
 */
export function requirementDirections(s: Pick<SchemeOption, 'isRequired'>, split: RequirementSplit): ('required' | 'optional')[] {
  if (split.required.length === 0 && split.optional.length === 0) return [s.isRequired === true ? 'optional' : 'required'];
  const out: ('required' | 'optional')[] = [];
  if (split.optional.length > 0) out.push('required');
  if (split.required.length > 0) out.push('optional');
  return out;
}

/**
 * "name · KEY, KEY · state", and the reason when the scheme cannot take the change. The keys are shortened as
 * projectKeysText shortens them ("all projects" when `liveProjectCount` says the scheme's projects are every one).
 */
export function schemeOptionLabel(s: SchemeOption, kind: SchemeKind, workTypeNames: Map<string, string>, flags: WorkTypeFlags = [], liveProjectCount: number | null = null): string {
  const keys = projectKeysText(s.projectKeys, schemeCoversEveryProject(s, liveProjectCount)).text || 'no live project';
  const block = schemeBlock(s, kind);
  const state = schemeState(s, workTypeNames, flags);
  return `${s.name}${s.isDefault ? ' (default)' : ''} · ${keys} · ${block && block !== 'does not hold the field' ? `${state} · ${block}` : state}`;
}

/** A field scheme that holds the field but that no listed project uses (the field.options answer's idleSchemes). */
export type IdleScheme = { name: string; use: IdleSchemeUse };

/** The strongest use among idle schemes: a project the app cannot see uses one, may use one, or none uses any. */
function idleUse(idle: readonly IdleScheme[]): IdleSchemeUse | null {
  if (idle.length === 0) return null;
  if (idle.some((s) => s.use === 'unseen')) return 'unseen';
  return idle.some((s) => s.use === 'maybeUnseen') ? 'maybeUnseen' : 'none';
}

/** How many scheme names a sentence lists before "and N more". */
const SCHEME_NAME_MAX = 3;

/** “A”, “A” and “B”, or “A”, “B”, “C” and 2 more. */
function schemeNamesText(idle: readonly IdleScheme[]): string {
  const names = idle.slice(0, SCHEME_NAME_MAX).map((s) => `“${s.name}”`);
  const more = idle.length - names.length;
  if (more > 0) return `${names.join(', ')} and ${more} more`;
  return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * The Field page's reach phrase for a field that no scheme a listed project uses holds, when some field scheme still
 * holds it (idleSchemes): which schemes, and whether a project the app cannot see uses one. Null when there is none
 * (the field is in no field scheme).
 */
export function idleSchemesPhrase(idle: readonly IdleScheme[]): string | null {
  const use = idleUse(idle);
  if (use === null) return null;
  const one = idle.length === 1;
  const where = `only in field scheme${one ? '' : 's'} ${schemeNamesText(idle)}`;
  if (use === 'none') return `${where}, which no project uses, so available in no project`;
  if (use === 'unseen') {
    return one
      ? `${where}, which a project the app cannot see uses, so available in no project the app can see`
      : `${where}, which no project the app can see uses (a project the app cannot see uses at least one of them), so available in no project the app can see`;
  }
  return `${where}, which no project the app can see uses (a project the app cannot see may use ${one ? 'it' : 'one of them'}), so available in no project the app can see`;
}

/**
 * The Field page's "available in …" words for a field that no listed project gets: "no project", or "no project the app
 * can see" when a project the app cannot see uses (or may use) a field scheme that holds it (`idle`).
 */
export function noProjectText(idle: readonly IdleScheme[]): string {
  const use = idleUse(idle);
  return use === 'unseen' || use === 'maybeUnseen' ? 'no project the app can see' : 'no project';
}

/** How an idle field scheme is used, for the Field page's "Field schemes" row: "used by no project" and the like. */
export function idleSchemeUseNote(use: IdleSchemeUse): string {
  if (use === 'unseen') return 'used by a project the app cannot see';
  if (use === 'maybeUnseen') return 'a project the app cannot see may use it';
  return 'used by no project';
}

/** The chip's reason when no scheme can take the change. `idle`: the schemes no listed project uses that hold the field. */
export function noSchemeReason(schemes: readonly SchemeOption[], kind: SchemeKind, idle: readonly IdleScheme[] = []): string {
  if (!schemes.some((s) => s.holdsField)) {
    const use = idleUse(idle);
    if (use === 'none') return `Only ${idle.length === 1 ? 'a field scheme that no project uses holds' : 'field schemes that no project uses hold'} this field.`;
    if (use !== null) return `Only ${idle.length === 1 ? 'a field scheme that no project the app can see uses holds' : 'field schemes that no project the app can see uses hold'} this field.`;
  }
  if (schemes.length === 0) return 'The snapshot lists no field scheme with a live project.';
  if (!schemes.some((s) => s.holdsField)) return 'No field scheme holds this field.';
  return kind === 'removeFromFieldScheme'
    ? 'Jira does not allow removing this field from any field scheme that holds it.'
    : 'Jira does not allow changing whether this field is required in any field scheme that holds it.';
}

/** The chip label of a change kind; the field-scheme requirement chip says which way it flips the setting. */
export function kindLabel(kind: ChangeSpec['kind'], makeRequired: boolean): string {
  if (kind === 'setRequiredInFieldScheme') return makeRequired ? 'Make required in field scheme' : 'Make optional in field scheme';
  return KIND_LABEL[kind];
}

/**
 * Why a report row's Open button is disabled: the row has no Jira address (the engine gives none, for example for a
 * field scheme, whose admin page address is not confirmed), or it has one but the site URL is not known: still being
 * read (`siteReading`), or not read (site.info failed or gave no URL; the page header offers Try again).
 */
export function noLinkReason(baseUrl: string | null, link: string | null, siteReading = false): string {
  if (link && !baseUrl) return siteReading ? 'No link: the site URL is still being read.' : 'No link: the site URL could not be read. Try again from the page header.';
  if (link && linkTooLong(baseUrl, link)) {
    return searchOfLink(link) !== null
      ? 'No link: this search is too long for one Jira address. Its JQL is under Details.'
      : 'No link: the Jira address is too long to open.';
  }
  return 'No link: this app has no Jira address for this object.';
}

/**
 * The longest address the page opens. Jira Cloud answers 414 (Request-URI Too Long) for a request path between 8,191 and
 * 8,196 characters (a read-only probe on the test site, 22 Dec 2026), and an issue search that lists every project of
 * a large field scheme passes that, so a longer address is not offered: the button is disabled and says why.
 */
export const MAX_OPEN_URL_LENGTH = 8000;

/** Whether the row's address on the site would be longer than MAX_OPEN_URL_LENGTH. */
export function linkTooLong(baseUrl: string | null, link: string | null): boolean {
  const url = siteUrl(baseUrl, link);
  return url !== null && url.length > MAX_OPEN_URL_LENGTH;
}

/** siteUrl, or null when that address is longer than MAX_OPEN_URL_LENGTH (noLinkReason then says why). */
export function openableUrl(baseUrl: string | null, link: string | null): string | null {
  const url = siteUrl(baseUrl, link);
  return url !== null && url.length <= MAX_OPEN_URL_LENGTH ? url : null;
}

/** The app version for the page header: "v1.2.3" when it looks like a version (starts with a digit), else nothing. */
export function versionLabel(appVersion: string | null): string | null {
  return appVersion && /^\d/.test(appVersion) ? `v${appVersion}` : null;
}

/** `/secure/...` + base URL -> absolute; an absolute link stays; null when the base URL is unknown. */
export function siteUrl(baseUrl: string | null, link: string | null): string | null {
  if (!link) return null;
  if (/^https?:\/\//i.test(link)) return link;
  if (!baseUrl) return null;
  return `${baseUrl.replace(/\/+$/, '')}${link.startsWith('/') ? '' : '/'}${link}`;
}

export type FieldSort = 'dependents' | 'name' | 'lastUsed';

export function filterFields(fields: readonly FieldSummary[], query: string): FieldSummary[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...fields];
  return fields.filter((f) => f.field.name.toLowerCase().includes(q) || f.field.id.toLowerCase().includes(q) || fieldTypeLabel(f.field).toLowerCase().includes(q));
}

export function sortFields(fields: readonly FieldSummary[], by: FieldSort): FieldSummary[] {
  const out = [...fields];
  const byName = (a: FieldSummary, b: FieldSummary) => a.field.name.localeCompare(b.field.name, undefined, { sensitivity: 'base' }) || a.field.id.localeCompare(b.field.id);
  if (by === 'name') return out.sort(byName);
  if (by === 'lastUsed') {
    const t = (f: FieldSummary) => (f.field.lastUsedType === 'TRACKED' && f.field.lastUsedAt ? Date.parse(f.field.lastUsedAt) : -1);
    return out.sort((a, b) => t(a) - t(b) || byName(a, b));
  }
  return out.sort((a, b) => b.dependents - a.dependents || byName(a, b));
}

export interface TraceLine {
  at: string | null;
  stage: Stage | null;
  kind: 'run' | 'stage' | 'warning' | 'error' | 'end';
  status: StageMeta['status'] | 'running' | 'done' | 'failed';
  text: string;
}

/**
 * What a failed run leaves, from crawl.status latestRunId: a failed run stores no snapshot (src/crawl/consumer.ts
 * finish), so the one stored, if any, is an earlier run's. With none stored, nothing stays: the page says so and asks
 * for a new crawl.
 */
export function failedRunOutcome(runId: string, latestRunId: string | null): string {
  if (latestRunId === null) return 'no snapshot is stored yet. Start a new crawl.';
  if (latestRunId === runId) return 'the stored snapshot is from this run.';
  return 'the earlier snapshot stays.';
}

/**
 * The activity trace of a crawl, oldest first (newest at the bottom), built only from the status record and, for a
 * failed run's last line, the run the stored snapshot is from (crawl.status latestRunId). A stage that has not started
 * has no line, except the waiting line of a running run that waits before starting it (src/crawl/consumer.ts puts the
 * wait on this site's share of Jira's hourly limit on the next stage when the share is spent between stages), timed at
 * the run's last sign of life, as a wait at a checkpoint shows under its running stage.
 */
export function traceLines(status: CrawlStatus | null, latestRunId: string | null): TraceLine[] {
  if (!status) return [];
  const lines: TraceLine[] = [{ at: status.startedAt, stage: null, kind: 'run', status: 'running', text: `run ${status.runId} queued` }];
  for (const stage of STAGES) {
    const m = status.stages[stage];
    if (m.status === 'pending') {
      if (status.state !== 'running') continue;
      const label = STAGE_LABEL[stage];
      for (const w of m.warnings) {
        if (w.startsWith(`${stage}: waiting: `)) lines.push({ at: status.lastEventAt ?? status.startedAt, stage, kind: 'warning', status: 'pending', text: `${label}: ${warningText(stage, w)}` });
      }
      continue;
    }
    const label = STAGE_LABEL[stage];
    if (m.status === 'running') {
      lines.push({ at: m.startedAt, stage, kind: 'stage', status: 'running', text: `${label}: reading\u2026 ${m.calls} calls so far, ${m.count} records` });
    } else if (m.status === 'done') {
      lines.push({ at: m.finishedAt ?? m.startedAt, stage, kind: 'stage', status: 'done', text: `${label}: done, ${plural(m.count, 'record')} in ${plural(m.calls, 'call')} (${durationLabel(m.startedAt, m.finishedAt)})` });
    } else if (isModelSkip(m)) {
      lines.push({ at: m.finishedAt ?? m.startedAt, stage, kind: 'stage', status: 'skipped', text: `${label}: ${modelSkipNote(m, status.stages.fieldSchemes).replace(/^Not used/, 'not used')}` });
      continue;
    } else if (m.status === 'skipped') {
      lines.push({ at: m.finishedAt ?? m.startedAt, stage, kind: 'stage', status: 'skipped', text: `${label}: skipped${m.error ? ` (${m.error})` : ''}` });
    } else {
      lines.push({ at: m.finishedAt ?? m.startedAt, stage, kind: 'error', status: 'failed', text: `${label}: failed${m.error ? ` (${m.error})` : ''}` });
    }
    for (const w of m.warnings) lines.push({ at: m.finishedAt ?? m.startedAt, stage, kind: 'warning', status: m.status, text: `${label}: ${warningText(stage, w)}` });
  }
  if (status.state === 'done') lines.push({ at: status.finishedAt, stage: null, kind: 'end', status: 'done', text: `run ${status.runId} finished; snapshot stored` });
  if (status.state === 'failed') lines.push({ at: status.finishedAt, stage: null, kind: 'end', status: 'failed', text: `run ${status.runId} failed; ${failedRunOutcome(status.runId, latestRunId).replace(/\.$/, '')}` });
  return lines;
}

/**
 * The "Not covered" list for the Overview. With a snapshot: the engine's own lines (snapshot.coverage notCovered, from
 * src/impact/text.ts notCovered with no change named), which every impact report lists before the lines that apply only
 * to its change, with dates in words. Without a snapshot nothing has been read: what the app never reads, whatever the
 * crawl does.
 */
export function notCoveredLines(coverage: AnswerOf<'snapshot.coverage'> | null): string[] {
  if (!coverage) return [...NEVER_READ];
  return coverage.notCovered.map(readableDates);
}

/**
 * A stage warning without its leading "<stage>: " (the crawl writes every warning that way; the page already names the
 * stage next to it, so it would read "Field schemes: fieldSchemes: ...").
 */
export function warningText(stage: Stage, warning: string): string {
  const prefix = `${stage}: `;
  return warning.startsWith(prefix) ? warning.slice(prefix.length) : warning;
}

/** Distinct (id, name) options of one object kind from a report, in report order. */
export function optionsFromReport(report: ImpactReport | null, kind: ImpactItem['objectKind']): { id: string; name: string }[] {
  if (!report) return [];
  const seen = new Map<string, string>();
  for (const g of report.groups) for (const it of g.items) if (it.objectKind === kind && !seen.has(it.objectId)) seen.set(it.objectId, it.objectName);
  return [...seen].map(([id, name]) => ({ id, name }));
}

/**
 * Projects the field reaches, with ids, out of a report: project rows when the engine emitted them, else the ids in
 * context rows' evidence (`projects=10000,10001`) paired with their project keys. Empty when the report gives no ids
 * (a global context names every project by key but none by id).
 */
export function projectOptionsFromReport(report: ImpactReport | null): { id: string; key: string }[] {
  if (!report) return [];
  const byId = new Map<string, string>();
  for (const g of report.groups) {
    for (const it of g.items) {
      if (it.objectKind === 'project') {
        const key = it.projectKeys[0] ?? it.objectName.split(' ')[0] ?? it.objectId;
        if (!byId.has(it.objectId)) byId.set(it.objectId, key);
      }
    }
  }
  if (byId.size === 0) {
    for (const g of report.groups) {
      for (const it of g.items) {
        if (it.objectKind !== 'context' || !it.evidence) continue;
        const m = /projects=([^;]+)/.exec(it.evidence);
        if (!m || !m[1] || m[1] === '-') continue;
        const ids = m[1].split(',').map((s) => s.trim()).filter(Boolean);
        ids.forEach((id, i) => {
          if (!byId.has(id)) byId.set(id, it.projectKeys[i] ?? id);
        });
      }
    }
  }
  return [...byId].map(([id, key]) => ({ id, key })).sort((a, b) => a.key.localeCompare(b.key));
}

export function countText(n: number | null): string {
  if (n === null) return 'unknown';
  return n.toLocaleString();
}

const COUNT_WORDS: { key: keyof FieldSummary['counts']; one: string; many: string }[] = [
  { key: 'screens', one: 'screen', many: 'screens' },
  { key: 'fieldConfigs', one: 'field configuration', many: 'field configurations' },
  { key: 'workflowRules', one: 'workflow rule', many: 'workflow rules' },
  { key: 'filters', one: 'filter', many: 'filters' },
  { key: 'boards', one: 'board', many: 'boards' },
  { key: 'requestTypes', one: 'request type', many: 'request types' },
  { key: 'automationRules', one: 'automation rule', many: 'automation rules' },
];

/**
 * What the fieldConfigs count slot holds (src/impact/engine.ts fieldSummaries): on a field-schemes snapshot the field
 * schemes with a live project that hold the field, otherwise the field configurations that hide or require it. null =
 * the field model is not known yet (its answer is still loading).
 */
function configWords(model: FieldModel | null): { one: string; many: string } {
  if (model === 'fieldSchemes') return { one: 'field scheme', many: 'field schemes' };
  if (model === null) return { one: 'field scheme or configuration', many: 'field schemes or configurations' };
  return { one: 'field configuration', many: 'field configurations' };
}

/**
 * "2 screens · 1 field configuration · 2 workflow rules" from the non-zero counts; "nothing in the snapshot" when all are
 * zero. The fieldConfigs slot is worded by the field model (see configWords).
 */
export function countsSummary(counts: FieldSummary['counts'], model: FieldModel | null = 'fieldConfigurations'): string {
  const parts = COUNT_WORDS.filter((c) => counts[c.key] > 0).map((c) => {
    const w = c.key === 'fieldConfigs' ? configWords(model) : c;
    return plural(counts[c.key], w.one, w.many);
  });
  return parts.length === 0 ? 'nothing in the snapshot' : parts.join(' · ');
}

/**
 * The parts of a report sentence, split on Markdown inline-code backticks: `code` parts are the backticked runs. The page
 * shows report text as plain text, so a sentence written with `~` or `is EMPTY` in backticks would show the backticks
 * themselves; the page renders these parts as inline code instead. Only balanced pairs count: a sentence with an odd
 * number of backticks is one plain part, as written.
 */
export function inlineCodeParts(text: string): { code: boolean; text: string }[] {
  const parts = text.split('`');
  if (parts.length < 3 || parts.length % 2 === 0) return [{ code: false, text }];
  return parts.map((t, i) => ({ code: i % 2 === 1, text: t })).filter((p) => p.text !== '');
}

/**
 * The JQL of a row's issue-search link (`/issues/?jql=...`, as src/impact/links.ts builds it), or null when the link
 * is not an issue search. A row with no evidence of its own (the "Issues may hold values" rows) shows this in Details,
 * labelled as the link's search, so Details never opens on the consequence alone when the row rests on a search.
 */
export function searchOfLink(link: string | null): string | null {
  if (link === null) return null;
  const m = /^\/issues\/\?jql=([^&#]*)$/.exec(link);
  if (!m) return null;
  try {
    const jql = decodeURIComponent(m[1]!).trim();
    return jql === '' ? null : jql;
  } catch {
    return null;
  }
}

/**
 * A request type row's evidence names its work type by id ("work type 10050"); with the snapshot's work type names
 * this reads 'work type "Ask a question" (10050)'. An id with no known name, and evidence that already gives the name,
 * stay as written.
 */
export function withWorkTypeNames(evidence: string, names: ReadonlyMap<string, string>): string {
  return evidence.replace(/\bwork type (\d+)\b/g, (whole, id: string) => {
    const name = names.get(id);
    return name ? `work type "${name}" (${id})` : whole;
  });
}

/**
 * The "Make required" report's row for the issues without a value (MAY_CHANGE F-26, area data). The engine's headline
 * leaves these rows out of its "N things may change" and adds "(and any issues without a value in M projects)" instead
 * (src/impact/text.ts headline), since the snapshot cannot tell whether any issue lacks a value.
 */
export function isWithoutValueRow(it: Pick<ImpactItem, 'effect' | 'area' | 'rule'>): boolean {
  return it.effect === 'MAY_CHANGE' && it.area === 'data' && it.rule === 'F-26';
}

/**
 * The numbers on the report's four tiles, counted as the headline counts them: the May change tile leaves out the
 * issues-without-a-value rows (`withoutValue` says how many there are, for the tile's caption), so the tile under the
 * headline never shows a different number from the headline.
 */
export function reportTiles(report: Pick<UnpackedImpactReport, 'groups' | 'trimmed'>): { counts: Record<Effect, number>; withoutValue: number } {
  // rows the resolver left out of a report too large to send (packImpactReport) still count
  const counts: Record<Effect, number> = { ...(report.trimmed?.leftOut ?? { BREAKS: 0, MAY_CHANGE: 0, COSMETIC: 0, NONE: 0 }) };
  let withoutValue = 0;
  for (const g of report.groups) {
    for (const it of g.items) {
      if (isWithoutValueRow(it)) withoutValue += 1;
      else counts[it.effect] += 1;
    }
  }
  return { counts, withoutValue };
}

/**
 * The width class of an impact report's Projects column, shared by every group's table so the columns line up from one
 * group to the next. It follows the longest project list in the whole report (its keys joined with ", "): up to 10
 * characters (one key, or "APPS, ITS") -> report--keys-s (7em, one line); up to 32 -> report--keys-m (10em, 16
 * characters a line, so at most two lines, as many as 12em gives such a list); longer -> the default 12em, where a list
 * of every project wraps between keys. What was found gets the width the Projects column does not need. The list
 * measured is the one the cell shows (rowKeysText): at most KEY_LIST_MAX keys and "and N more projects", or "all projects".
 */
export function keysColumnClass(report: Pick<ImpactReport, 'groups'>, liveProjectKeys: readonly string[] | null = null): '' | 'report--keys-s' | 'report--keys-m' {
  let longest = 0;
  for (const g of report.groups) for (const it of g.items) longest = Math.max(longest, rowKeysText(it.projectKeys, liveProjectKeys).text.length);
  return longest <= 10 ? 'report--keys-s' : longest <= 32 ? 'report--keys-m' : '';
}

/**
 * The notice over a report the resolver cut to stay under Forge's 5 MB answer limit (packImpactReport): how many rows
 * are not shown, by effect, and that the counts include them. Null when nothing was left out.
 */
export function trimmedNotice(trim: ImpactAnswerTrim | undefined): string | null {
  if (!trim) return null;
  const parts = EFFECTS.filter((e) => trim.leftOut[e] > 0).map((e) => `${trim.leftOut[e].toLocaleString('en-US')} ${EFFECT_LABEL[e]}`);
  const n = EFFECTS.reduce((t, e) => t + trim.leftOut[e], 0);
  if (n === 0) return null;
  return `This report is too large to send to the page at once (Forge allows 5 MB per answer), so ${n.toLocaleString('en-US')} ${n === 1 ? 'row is' : 'rows are'} not shown: ${parts.join(', ')}. The least serious rows were left out first. The counts above include them.`;
}
