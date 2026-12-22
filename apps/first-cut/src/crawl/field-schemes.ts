// Stage `fieldSchemes` (docs/field-schemes.md 4.2): the field schemes of a site that runs Jira's field-schemes model.
// Calls, every /config/fieldschemes* one with header X-ExperimentalApi: opt-in and page size 100 (Jira's maximum):
//   1. GET /rest/api/3/config/fieldschemes (paged, each page overlapping the one before: pageOffsetOverlapping, which
//      needs only a stable order; see listSchemes). 401/403/404 on the first page skips the stage; a 404 means the
//      feature is off, so the site still uses field configurations (fieldModelOf in src/impact/field-model.ts reads
//      the `fieldSchemes: 404 on first call ...` warning). A list that answers 200 with no scheme at all is not a
//      field-schemes site either: such a site always has its default scheme (Jira refuses to delete it; the test site lists
//      scheme 1 `isDefault: true`). The stage then writes its four arrays empty and warns NO_FIELD_SCHEME_WARNING
//      (SKIP_MODEL_MARKER: the stage shows as skipped, and fieldConfigs reads the legacy field configurations).
//   2. GET /rest/api/3/issuetype (one call) -> workTypes.
//   3. GET /rest/api/3/issuetypescheme/project?projectId=... (company-managed projects in batches of 50, paged 50) and
//      GET /rest/api/3/issuetypescheme/mapping?issueTypeSchemeId=... (the schemes in use, batches of 50, paged 50) ->
//      projectWorkTypes. A company-managed project with no row uses the default issue type scheme 10000; a
//      team-managed project offers the issue types scoped to it.
//   4. Per scheme: GET /config/fieldschemes/{id}/projects (paged, each page overlapping the one before by one place, as
//      is /fields: pageOffsetOverlapping; rows with deleted:true are dropped; a deleted:false row
//      the projects stage did not record is dropped from projectIds but warned about, one warning per project (see
//      unseenProjectWarning): the app may lack Browse permission there, or the project is archived or new, and the scheme
//      is still in use) and GET /config/fieldschemes/{id}/fields (paged; system fields and custom fields the
//      fields stage did not record, i.e. trashed ones, are dropped; a FieldSchemeItem is kept only when the field is
//      held in a non-default way). A 404 on either means the scheme was deleted during the crawl: a warning, and the
//      scheme is left out of the list (never recorded with empty lists, which would read as a scheme no project uses
//      and holding nothing). Any other error (400, 403, 5xx) fails the stage, so the field model is 'unknown' and the
//      resolver refuses field-scheme changes instead of judging them from a scheme it could not read. So does a 404
//      that cannot mean a deleted scheme: one on the default scheme (Jira does not let anyone delete it; it is read
//      first), or on every listed scheme. Jira's API documents a 404 there when the feature is switched off
//      (schemeReadsUnavailableError).
//   5. Only when some custom field is held by no field scheme that a project uses: GET /rest/api/3/field/search?type=custom
//      &id=...&projectIds=<one company-managed project> (AVAILABILITY_PATH; at most MAX_AVAILABILITY_CALLS reads),
//      because Jira makes some product fields available outside field schemes (checkConsistency). The same read, per
//      company-managed project whose one field scheme leaves out a custom field that another scheme holds as a field it
//      will not remove (Jira- or product-managed, FieldSchemeItem.canRemove false), names the projects where Jira makes
//      such a field available anyway (availableOutsideSchemes; at most MAX_OUTSIDE_SCHEME_CALLS reads).
// Ids are normalised to strings (Jira sends numbers in lists, strings by id). Writes `fieldSchemes`,
// `fieldSchemeItems`, `workTypes`, `projectWorkTypes`. Cursor: the index of the next scheme, with `:gone=<n>` appended
// once invocations of the run have left n schemes out on a 404, and `:unseen=<ids>` naming the schemes read so far that a
// project the app cannot see uses (parseSchemesCursor), so the final invocation still withholds the "in no field
// scheme" count, and still counts those schemes as in use, however the checkpoints fell. An invocation that left a
// scheme out on a 404 and read the last scheme checkpoints before the closing check (step 5), which calls Jira: the
// stored list no longer holds that scheme, so only the cursor's `:gone` keeps the count withheld if Jira's hourly limit
// stops the check and the stage runs again from its last checkpoint. A fresh run writes the work types and, at a checkpoint,
// the whole scheme list (schemes not read yet have empty lists; schemes left out on a 404 are gone from it, and the
// cursor counts in the stored list), so a resume reads neither the scheme list nor the work types again; nor does a
// resume whose cursor says a scheme was left out and whose stored list is empty (it fails the stage, as above).
// Once Jira has listed at least one field scheme (or a resume finds the stored list), the stage records SCHEMES_SEEN_LINE
// as a stop line (StageContext.stopLine): if the stage then fails or the crawl stops for Jira's hourly limit, the failed
// stage keeps it, so the engine knows the site runs field schemes that were not read (src/impact/schemes-site.ts); the
// consumer removes it when the stage finishes.
import { JiraHttpError, JiraLongWaitError, collect, jiraJson, pageOffset, query } from '../jira/fetch';
import type { FieldRec, FieldSchemeItem, FieldSchemeRec, ProjectRec, ProjectWorkTypes, WorkTypeRec } from '../model/types';
import { FIELD_SCHEMES_SEEN_WARNING_START } from '../impact/schemes-site';
import type { StageContext, StageRunner } from './stage';
import {
  EXPERIMENTAL_API, SKIP_MARKER, SKIP_MODEL_MARKER, asArr, asObj, bool, chunks, collectItem, cursorIndex, droppedWarningCount, fetchOpts, idStr, isCustomFieldId,
  isItemMissOrForbidden, isSkipStatus, mergeByKey, num, pageOffsetOverlapping, str, uniq,
} from './shared';

export const SCHEME_PAGE = 100;
const ISSUE_TYPE_SCHEME_PAGE = 50;
const IDS_PER_CALL = 50;
export const LIST_PATH = '/rest/api/3/config/fieldschemes';
/** Jira's default issue type scheme; a company-managed project with no issue type scheme row uses it */
export const DEFAULT_ISSUE_TYPE_SCHEME_ID = '10000';

export const NOT_ENABLED_EXPLANATION = 'this site still uses field configurations (read by fieldConfigs)';
export const REFUSED_EXPLANATION = "the app may not read field schemes, so the site's field model is unknown";
/** The start of the warning a fieldSchemes run that found the model unused leaves (fieldConfigs reads it). */
export const FIELD_SCHEMES_UNUSED_PREFIX = `fieldSchemes: ${SKIP_MODEL_MARKER}`;
/** The warning when the scheme list answers with no scheme: a site on field schemes always has its default one. */
export const NO_FIELD_SCHEME_WARNING =
  `${FIELD_SCHEMES_UNUSED_PREFIX}; GET ${LIST_PATH} lists no field scheme (a site on field schemes always has its default one), so ${NOT_ENABLED_EXPLANATION}`;

/** The stop line of a stage that has listed a field scheme (see the file comment). */
export const SCHEMES_SEEN_LINE = `${FIELD_SCHEMES_SEEN_WARNING_START}, but this stage has not read them all, so where each custom field is available is not known`;

/**
 * The scheme list, or null (after the skip warning) when its first page answers 401/403/404. `listed` runs once a page
 * names a scheme, so a later page that fails still leaves SCHEMES_SEEN_LINE. The list comes in a stable order: on the
 * test site (a read-only probe, 22 Dec 2026) id order and name order are the same, so which of them Jira uses was not
 * settled, and Jira's API reference names none. Each page overlaps the one before (pageOffsetOverlapping), which needs
 * only that the order is stable: a scheme deleted while the list is read moves unread schemes up, which the overlap
 * check catches, so the next scheme is not left on a page already read, where it would never be read and its projects
 * would be warned as having no field scheme; a scheme added before the read position brings back one already read,
 * which is yielded once.
 */
async function listSchemes(ctx: StageContext, skipOnRefusal: boolean, listed: () => void): Promise<unknown[] | null> {
  const out: unknown[] = [];
  const pages = pageOffsetOverlapping<unknown>(ctx, 'fieldSchemes', LIST_PATH, SCHEME_PAGE, (raw) => idStr(asObj(raw)?.['id']), EXPERIMENTAL_API);
  let first = true;
  for (;;) {
    let step: IteratorResult<unknown[], void>;
    try {
      step = await pages.next();
    } catch (e) {
      if (first && skipOnRefusal && isSkipStatus(e)) {
        ctx.warn(`fieldSchemes: ${e.status} ${SKIP_MARKER}${LIST_PATH}; ${e.status === 404 ? NOT_ENABLED_EXPLANATION : REFUSED_EXPLANATION}`);
        return null;
      }
      throw e;
    }
    first = false;
    if (step.done) return out;
    if (step.value.length > 0) listed();
    out.push(...step.value);
  }
}

export function parseScheme(raw: unknown): FieldSchemeRec | null {
  const o = asObj(raw);
  const id = o ? idStr(o['id']) : null;
  if (!o || id === null) return null;
  return {
    id,
    name: str(o['name']) ?? '',
    // not stored: nothing reads it, and an admin's free text can name a person (the app stores no personal data)
    description: null,
    isDefault: bool(o['isDefault']),
    projectIds: [],
    fieldIds: [],
    reportedFieldsCount: num(o['fieldsCount']),
  };
}

/**
 * One item of GET /config/fieldschemes/{id}/fields as a FieldSchemeItem, or null when it holds the field the default
 * way (optional on every work type, removable, requirement changeable), which the scheme's fieldIds alone records.
 */
export function parseSchemeItem(schemeId: string, raw: unknown): FieldSchemeItem | null {
  const o = asObj(raw);
  const fieldId = o ? str(o['fieldId']) : null;
  if (!o || fieldId === null) return null;
  const params = asObj(o['parameters']);
  const required = params?.['isRequired'];
  const isRequired = typeof required === 'boolean' ? required : null;
  const workTypeIds = uniq(asArr(o['restrictedToWorkTypes']).flatMap((w) => {
    const id = idStr(w);
    return id === null ? [] : [id];
  }));
  const workTypeRequired: FieldSchemeItem['workTypeRequired'] = [];
  for (const w of asArr(o['workTypeParameters'])) {
    const wo = asObj(w);
    const workTypeId = wo ? idStr(wo['workTypeId']) : null;
    const r = wo?.['isRequired'];
    if (workTypeId === null || typeof r !== 'boolean' || workTypeRequired.some((x) => x.workTypeId === workTypeId)) continue;
    workTypeRequired.push({ workTypeId, isRequired: r });
  }
  const ops = asArr(o['allowedOperations']).flatMap((x) => (typeof x === 'string' ? [x] : []));
  const item: FieldSchemeItem = {
    schemeId,
    fieldId,
    isRequired,
    workTypeIds,
    workTypeRequired,
    canRemove: ops.includes('REMOVE'),
    canChangeRequired: ops.includes('CHANGE_REQUIRED'),
  };
  const isDefault = item.isRequired === false && workTypeIds.length === 0 && workTypeRequired.length === 0 && item.canRemove && item.canChangeRequired;
  return isDefault ? null : item;
}

interface IssueTypeEntry {
  rec: WorkTypeRec;
  /** the team-managed project the issue type is scoped to, when it is */
  scopeProjectId: string | null;
}

function parseIssueType(raw: unknown): IssueTypeEntry | null {
  const o = asObj(raw);
  const id = o ? idStr(o['id']) : null;
  if (!o || id === null) return null;
  const scope = asObj(o['scope']);
  return { rec: { id, name: str(o['name']) ?? '', subtask: bool(o['subtask']) }, scopeProjectId: scope ? idStr(asObj(scope['project'])?.['id']) : null };
}

/** Calls 2 and 3: the work types and the work types each project offers. A 400/403/404 is a warning and leaves them empty. */
async function readWorkTypes(ctx: StageContext, projects: readonly ProjectRec[]): Promise<{ workTypes: WorkTypeRec[]; projectWorkTypes: ProjectWorkTypes[] }> {
  const o = fetchOpts(ctx);
  let path = '/rest/api/3/issuetype';
  try {
    const types = asArr(await jiraJson<unknown>(ctx.fetch, path, {}, o)).flatMap((r) => {
      const t = parseIssueType(r);
      return t ? [t] : [];
    });
    const workTypes = types.map((t) => t.rec);

    const companyManaged = projects.filter((p) => !p.simplified);
    const schemeOfProject = new Map<string, string>();
    for (const batch of chunks(companyManaged.map((p) => p.id), IDS_PER_CALL)) {
      path = `/rest/api/3/issuetypescheme/project${query({ projectId: batch })}`;
      for (const raw of await collect(pageOffset<unknown>(ctx.fetch, path, ISSUE_TYPE_SCHEME_PAGE, o))) {
        const row = asObj(raw);
        const schemeId = idStr(asObj(row?.['issueTypeScheme'])?.['id']);
        if (schemeId === null) continue;
        for (const p of asArr(row?.['projectIds'])) {
          const pid = idStr(p);
          if (pid !== null && !schemeOfProject.has(pid)) schemeOfProject.set(pid, schemeId);
        }
      }
    }
    for (const p of companyManaged) if (!schemeOfProject.has(p.id)) schemeOfProject.set(p.id, DEFAULT_ISSUE_TYPE_SCHEME_ID);

    const typesOfScheme = new Map<string, string[]>();
    for (const batch of chunks(uniq([...schemeOfProject.values()]), IDS_PER_CALL)) {
      path = `/rest/api/3/issuetypescheme/mapping${query({ issueTypeSchemeId: batch })}`;
      for (const raw of await collect(pageOffset<unknown>(ctx.fetch, path, ISSUE_TYPE_SCHEME_PAGE, o))) {
        const m = asObj(raw);
        const schemeId = m ? idStr(m['issueTypeSchemeId']) : null;
        const typeId = m ? idStr(m['issueTypeId']) : null;
        if (schemeId === null || typeId === null) continue;
        const list = typesOfScheme.get(schemeId) ?? [];
        if (!list.includes(typeId)) list.push(typeId);
        typesOfScheme.set(schemeId, list);
      }
    }

    const projectWorkTypes: ProjectWorkTypes[] = projects.map((p) => ({
      projectId: p.id,
      workTypeIds: p.simplified
        ? types.filter((t) => t.scopeProjectId === p.id).map((t) => t.rec.id)
        : [...(typesOfScheme.get(schemeOfProject.get(p.id) ?? DEFAULT_ISSUE_TYPE_SCHEME_ID) ?? [])],
    }));
    return { workTypes, projectWorkTypes };
  } catch (e) {
    if (!isItemMissOrForbidden(e)) throw e;
    ctx.warn(`fieldSchemes: ${e.status} on ${path}; the work types of each project could not be read`);
    return { workTypes: [], projectWorkTypes: [] };
  }
}

/** A 404 on a per-scheme read: the scheme is gone (deleted during the crawl). Nothing else is taken for a miss. */
function isGone(e: unknown): e is JiraHttpError {
  return e instanceof JiraHttpError && e.status === 404;
}

/**
 * The error that fails the stage when a 404 on the per-scheme reads cannot mean a scheme deleted during the crawl: Jira
 * refuses to delete the default scheme (docs/field-schemes.md, "Deleting a scheme"), and Jira's API documents a 404 on
 * /config/fieldschemes/{id}/fields when the feature is switched off. Leaving the schemes out would read as a site whose
 * schemes hold nothing, so the stage fails and the field model is 'unknown', as for a 400, 403 or 5xx there.
 */
export function schemeReadsUnavailableError(what: string): Error {
  return new Error(`${what}, so Jira's per-scheme field scheme reads are not available to the app and where each custom field is available is not known (Jira also answers 404 there when they are switched off)`);
}

/** The stage error when the default scheme answers 404 on its own reads. */
export function defaultSchemeGoneError(scheme: Pick<FieldSchemeRec, 'id' | 'name'>, path: string): Error {
  return schemeReadsUnavailableError(`${path} answered 404 for the default field scheme ${scheme.id} (${scheme.name}), which Jira does not let anyone delete`);
}

/** The stage error when every scheme Jira listed answered 404 on its own reads. */
export const ALL_SCHEMES_GONE_WHAT = 'every field scheme Jira listed answered 404 on its own reads, yet a site on field schemes always keeps its default scheme';

/**
 * The warning for a live project (deleted:false on the scheme's /projects) that the projects stage did not record. It
 * starts `fieldSchemes: no project ... is visible to the app`, so src/impact/text.ts gapWarnings lists it under Not
 * covered as a gap, and it names the scheme's id (unseenProjectSchemeIds reads it back).
 */
export function unseenProjectWarning(scheme: Pick<FieldSchemeRec, 'id' | 'name'>, projectId: string, projectKey: string | null): string {
  const project = projectKey === null || projectKey === '' ? projectId : `${projectKey} (${projectId})`;
  return `fieldSchemes: no project ${project} is visible to the app, but it uses field scheme ${scheme.id} (${scheme.name}), so the app does not read that project's screen scheme, workflow scheme or issues, and a report names it only where a filter, board, automation rule or workflow lists it (the app may lack Browse permission there, or the project is archived or was created during the crawl)`;
}

const UNSEEN_PROJECT_RE = /^fieldSchemes: no project [^;]*? is visible to the app, but it uses field scheme (\S+) \(/;
/**
 * For the impact engine: the ids of the field schemes that a live project the app cannot see uses (from the
 * fieldSchemes stage's warnings), and whether the stage dropped warnings past the cap, so any scheme with no recorded
 * project may be one of them too. Such a scheme's projectIds leave that project out, so "no project uses it" is not known.
 */
export function unseenProjectSchemeIds(warnings: readonly string[]): { schemeIds: Set<string>; maybeMore: boolean } {
  const schemeIds = new Set<string>();
  for (const w of warnings) {
    const m = UNSEEN_PROJECT_RE.exec(w);
    if (m?.[1] !== undefined) schemeIds.add(m[1]);
  }
  // the counting line wherever it is (src/crawl/shared.ts droppedWarningCount): a list an earlier version stored can
  // have the stage's waited line after it
  return { schemeIds, maybeMore: droppedWarningCount(warnings) > 0 };
}

const UNSEEN_PROJECT_IDS_RE = /^fieldSchemes: no project (?:\S+ \((\d+)\)|(\d+)) is visible to the app, but it uses field scheme (\S+) \(/;

/**
 * unseenProjectSchemeIds with the project ids: scheme id -> the ids of the live projects the app cannot see that use it
 * (a project warned under several schemes is listed on each of them, so which one it uses is not known).
 */
export function unseenProjectsByScheme(warnings: readonly string[]): { bySchemeId: Map<string, Set<string>>; maybeMore: boolean } {
  const bySchemeId = new Map<string, Set<string>>();
  for (const w of warnings) {
    const m = UNSEEN_PROJECT_IDS_RE.exec(w);
    const projectId = m?.[1] ?? m?.[2];
    const schemeId = m?.[3];
    if (projectId === undefined || schemeId === undefined) continue;
    const set = bySchemeId.get(schemeId) ?? new Set<string>();
    set.add(projectId);
    bySchemeId.set(schemeId, set);
  }
  return { bySchemeId, maybeMore: unseenProjectSchemeIds(warnings).maybeMore };
}

/** What call 4 read of one scheme: its non-default items, and whether a live project the app cannot see uses it. */
interface SchemeRead {
  items: FieldSchemeItem[];
  unseenProjects: boolean;
}

/**
 * Call 4 for one scheme: fills its projectIds (as soon as /projects is read) and fieldIds and answers its non-default
 * items, or null when the scheme answered 404 (it is gone; the caller leaves it out). Any other error propagates.
 */
async function readScheme(ctx: StageContext, scheme: FieldSchemeRec, liveProjects: ReadonlySet<string>, knownFields: ReadonlySet<string>): Promise<SchemeRead | null> {
  const base = `${LIST_PATH}/${encodeURIComponent(scheme.id)}`;
  let gone = false;
  // the default scheme cannot have been deleted, so its 404 is not a miss: it fails the stage (schemeReadsUnavailableError)
  const missed = (path: string) => (e: unknown): e is JiraHttpError => {
    if (!isGone(e)) return false;
    if (scheme.isDefault) throw defaultSchemeGoneError(scheme, path);
    return true;
  };
  const warning = (path: string) => (e: JiraHttpError) => {
    gone = true;
    return `fieldSchemes: ${e.status} on ${path}; scheme ${scheme.id} (${scheme.name}) was not found, so it is left out (it was probably deleted during the crawl)`;
  };
  scheme.projectIds = [];
  scheme.fieldIds = [];

  // Both lists overlap each page with the page before (pageOffsetOverlapping): a project or field taken out of the scheme
  // between two pages moves every later one up a place, and the one that moved onto the page already read would read as
  // not in the scheme (for a field: in no field scheme and available nowhere, when no other scheme holds it).
  const projectRows = await collectItem<unknown>(
    ctx,
    pageOffsetOverlapping<unknown>(ctx, 'fieldSchemes', `${base}/projects`, SCHEME_PAGE, (raw) => idStr(asObj(raw)?.['id']), EXPERIMENTAL_API),
    warning(`${base}/projects`),
    missed(`${base}/projects`),
  );
  if (gone) return null;
  const projectIds: string[] = [];
  const unseen: { id: string; key: string | null }[] = [];
  for (const raw of projectRows) {
    const p = asObj(raw);
    const id = p ? idStr(p['id']) : null;
    if (!p || id === null) continue;
    if (p['deleted'] === true) {
      ctx.log(`fieldSchemes: scheme ${scheme.id} lists project ${id} as deleted; dropped`);
      continue;
    }
    if (!liveProjects.has(id)) {
      // Jira lists it as live, so the scheme is in use: a warning, never a silent drop
      if (!unseen.some((u) => u.id === id)) unseen.push({ id, key: str(p['key']) });
      continue;
    }
    if (!projectIds.includes(id)) projectIds.push(id);
  }
  scheme.projectIds = projectIds;

  const fieldRows = await collectItem<unknown>(
    ctx,
    pageOffsetOverlapping<unknown>(ctx, 'fieldSchemes', `${base}/fields`, SCHEME_PAGE, (raw) => str(asObj(raw)?.['fieldId']), EXPERIMENTAL_API),
    warning(`${base}/fields`),
    missed(`${base}/fields`),
  );
  if (gone) return null;
  // warned only once the scheme is known to be kept (a scheme gone on /fields is left out with its own warning)
  for (const u of unseen) ctx.warn(unseenProjectWarning(scheme, u.id, u.key));
  const fieldIds: string[] = [];
  const items: FieldSchemeItem[] = [];
  for (const raw of fieldRows) {
    const fieldId = str(asObj(raw)?.['fieldId']);
    if (fieldId === null || !isCustomFieldId(fieldId) || !knownFields.has(fieldId) || fieldIds.includes(fieldId)) continue;
    fieldIds.push(fieldId);
    const item = parseSchemeItem(scheme.id, raw);
    if (item) items.push(item);
  }
  scheme.fieldIds = fieldIds;
  return { items, unseenProjects: unseen.length > 0 };
}

const GONE_FLAG = 'gone';
const UNSEEN_PREFIX = 'unseen=';

export interface SchemesCursor {
  /** the index of the next scheme in the stored list */
  index: number;
  /** an earlier invocation left a scheme out on a 404 */
  goneEarlier: boolean;
  /** how many schemes earlier invocations left out on a 404 (a cursor written before the count reads as 1) */
  goneCount: number;
  /** the schemes read by earlier invocations that a live project the app cannot see uses */
  unseenEarlier: string[];
}

/**
 * The cursor `<index>`, then `:gone=<n>` when earlier invocations left n schemes out on a 404 (`:gone`, written before
 * the count, reads as 1), then `:unseen=<ids>` (comma separated, URI-encoded) naming the schemes read so far that a
 * project the app cannot see uses. The count makes every checkpoint differ from the cursor its invocation started from
 * even when every scheme it read was left out (the index then stays where it was): the consumer stops a stage that hands
 * back the checkpoint it started from (src/crawl/consumer.ts NO_PROGRESS_ERROR_START).
 */
export function parseSchemesCursor(cursor: string | null): SchemesCursor {
  if (cursor === null) return { index: 0, goneEarlier: false, goneCount: 0, unseenEarlier: [] };
  const [index, ...flags] = cursor.split(':');
  const unseen = flags.find((f) => f.startsWith(UNSEEN_PREFIX));
  const unseenEarlier = unseen === undefined ? [] : unseen.slice(UNSEEN_PREFIX.length).split(',').filter((x) => x !== '').map((x) => decodeURIComponent(x));
  const goneFlag = flags.find((f) => f === GONE_FLAG || f.startsWith(`${GONE_FLAG}=`));
  const counted = goneFlag === undefined ? 0 : goneFlag === GONE_FLAG ? 1 : Number(goneFlag.slice(GONE_FLAG.length + 1));
  const goneCount = goneFlag === undefined ? 0 : Number.isInteger(counted) && counted >= 1 ? counted : 1;
  return { index: cursorIndex(index ?? null), goneEarlier: goneCount > 0, goneCount, unseenEarlier };
}

/** `goneCount`: how many schemes the run has left out on a 404 so far (0: none). */
export function schemesCursor(index: number, goneCount: number, unseen: readonly string[] = []): string {
  const parts = [String(index)];
  if (goneCount > 0) parts.push(`${GONE_FLAG}=${goneCount}`);
  if (unseen.length > 0) parts.push(`${UNSEEN_PREFIX}${unseen.map((id) => encodeURIComponent(id)).join(',')}`);
  return parts.join(':');
}

/** How many of the custom fields available nowhere the info warning names; the rest are counted. */
export const UNAVAILABLE_NAMED = 3;

/** `Design (customfield_10040), Vulnerability (customfield_10041)`, then `, and 2 more` past UNAVAILABLE_NAMED. */
export function namedFieldList(ids: readonly string[], names: ReadonlyMap<string, string>): string {
  const shown = ids.slice(0, UNAVAILABLE_NAMED).map((id) => {
    const name = names.get(id) ?? '';
    return name === '' ? id : `${name} (${id})`;
  });
  const more = ids.length - shown.length;
  return `${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
}

/**
 * The read that tells whether custom fields are available in one project: GET /rest/api/3/field/search with `type=custom`,
 * the fields as `id` and one project as `projectIds` (Jira answers 400 "Only one project can be queried at a time." to
 * more). A read-only probe on the test site, 22 Dec 2026, shows that it follows field schemes and also what Jira makes
 * available outside them: Severity, which the field scheme of one project holds and the scheme of another does not, is
 * listed for the first and not for the second; JSM's Status pages and Incident manager are listed for a service project
 * whose field scheme does not hold them (docs/field-schemes.md 2.5).
 */
export const AVAILABILITY_PATH = '/rest/api/3/field/search';
/** custom field ids per availability read (one page of field/search) */
export const AVAILABILITY_IDS_PER_CALL = 50;
/** At most this many availability reads per crawl; past it the warning says only what the field schemes show. */
export const MAX_AVAILABILITY_CALLS = 100;

/**
 * Which of `candidates` (custom fields no field scheme that a project uses holds) Jira lists as available in one of the
 * company-managed `projects`: service projects first (where Jira makes JSM's own fields available outside field schemes),
 * stopping once every candidate is found. `complete` is false when not every project was asked about every candidate
 * left: MAX_AVAILABILITY_CALLS reached, or a read answered an error (logged; Jira's hourly app quota propagates).
 */
async function availableInAProject(ctx: StageContext, candidates: readonly string[], projects: readonly ProjectRec[]): Promise<{ available: Set<string>; complete: boolean }> {
  const left = new Set(candidates);
  const available = new Set<string>();
  const ordered = [...projects.filter((p) => p.typeKey === 'service_desk'), ...projects.filter((p) => p.typeKey !== 'service_desk')];
  let calls = 0;
  for (const p of ordered) {
    if (left.size === 0) break;
    for (const batch of chunks([...left], AVAILABILITY_IDS_PER_CALL)) {
      if (calls >= MAX_AVAILABILITY_CALLS) {
        ctx.log(`fieldSchemes: ${MAX_AVAILABILITY_CALLS} reads did not settle where ${left.size} custom field(s) are available; the warning says only what the field schemes show`);
        return { available, complete: false };
      }
      calls += 1;
      const path = `${AVAILABILITY_PATH}${query({ type: 'custom', id: batch, projectIds: p.id, startAt: 0, maxResults: AVAILABILITY_IDS_PER_CALL })}`;
      let body: unknown;
      try {
        body = await jiraJson<unknown>(ctx.fetch, path, {}, fetchOpts(ctx));
      } catch (e) {
        if (e instanceof JiraHttpError && !(e instanceof JiraLongWaitError)) {
          ctx.log(`fieldSchemes: ${e.status} on ${path}; where those custom fields are available is not known, so the warning says only what the field schemes show`);
          return { available, complete: false };
        }
        throw e;
      }
      for (const raw of asArr(asObj(body)?.['values'])) {
        const id = str(asObj(raw)?.['id']);
        if (id !== null && left.delete(id)) available.add(id);
      }
    }
  }
  return { available, complete: true };
}

/** At most this many reads look for product fields Jira makes available in a project whose field scheme leaves them out. */
export const MAX_OUTSIDE_SCHEME_CALLS = 100;
/** How many projects the outside-scheme warning names per field; the rest are counted. */
export const OUTSIDE_SCHEME_PROJECTS_NAMED = 5;
/** The start of the warning that names product fields Jira makes available outside a project's field scheme. */
export const OUTSIDE_SCHEME_PREFIX = 'fieldSchemes: Jira lists ';

/**
 * Custom fields that some field scheme holds as a field it will not remove (allowedOperations without REMOVE: Jira- or
 * product-managed, FieldSchemeItem.canRemove false) and that Jira lists as available in a company-managed project whose
 * one field scheme does not hold them. A read-only probe on the test site, 22 Dec 2026: JSM's Status pages and Incident
 * manager are held (ADD only) by the schemes of the software projects, not by the service project's scheme, yet
 * field/search lists both for the service project; Severity (removable) follows the schemes. So a project's field scheme
 * alone under-states where a product field is available. Per project (service projects first): one read per 50 of the
 * fields its scheme leaves out, at most MAX_OUTSIDE_SCHEME_CALLS reads in all. `found`: field id -> project keys, in
 * project order; `unasked`: the keys of the projects not read (the cap, or a read that answered an error: logged).
 */
async function availableOutsideSchemes(
  ctx: StageContext, schemes: readonly FieldSchemeRec[], items: readonly FieldSchemeItem[], projects: readonly ProjectRec[],
): Promise<{ found: Map<string, string[]>; unasked: string[] }> {
  const managed = uniq(items.filter((it) => !it.canRemove).map((it) => it.fieldId)).sort();
  const found = new Map<string, string[]>();
  const unasked: string[] = [];
  if (managed.length === 0) return { found, unasked };
  const ordered = [...projects.filter((p) => p.typeKey === 'service_desk'), ...projects.filter((p) => p.typeKey !== 'service_desk')];
  let calls = 0;
  let stopped = false;
  for (const p of ordered) {
    const on = schemes.filter((sc) => sc.projectIds.includes(p.id));
    if (on.length !== 1 || !on[0]) continue; // no scheme, or several: warned in checkConsistency
    const held = new Set(on[0].fieldIds);
    const ask = managed.filter((id) => !held.has(id));
    if (ask.length === 0) continue;
    const batches = chunks(ask, AVAILABILITY_IDS_PER_CALL);
    if (stopped || calls + batches.length > MAX_OUTSIDE_SCHEME_CALLS) {
      stopped = true;
      unasked.push(p.key);
      continue;
    }
    for (const batch of batches) {
      calls += 1;
      const path = `${AVAILABILITY_PATH}${query({ type: 'custom', id: batch, projectIds: p.id, startAt: 0, maxResults: AVAILABILITY_IDS_PER_CALL })}`;
      let body: unknown;
      try {
        body = await jiraJson<unknown>(ctx.fetch, path, {}, fetchOpts(ctx));
      } catch (e) {
        if (e instanceof JiraHttpError && !(e instanceof JiraLongWaitError)) {
          ctx.log(`fieldSchemes: ${e.status} on ${path}; which product fields Jira makes available outside ${p.key}'s field scheme is not known`);
          stopped = true;
          break;
        }
        throw e;
      }
      const asked = new Set(batch);
      for (const raw of asArr(asObj(body)?.['values'])) {
        const id = str(asObj(raw)?.['id']);
        if (id === null || !asked.has(id)) continue;
        const keys = found.get(id) ?? [];
        if (!keys.includes(p.key)) keys.push(p.key);
        found.set(id, keys);
      }
    }
    if (stopped) unasked.push(p.key);
  }
  if (unasked.length > 0) ctx.log(`fieldSchemes: ${MAX_OUTSIDE_SCHEME_CALLS} reads (or a refused read) left ${unasked.length} project(s) not asked which product fields Jira makes available outside their field scheme`);
  return { found, unasked };
}

/** `KEY1, KEY2`, then `, and 3 more` past `named`. */
function keyList(keys: readonly string[], named: number): string {
  const more = keys.length - named;
  return `${keys.slice(0, named).join(', ')}${more > 0 ? `, and ${more} more` : ''}`;
}

/**
 * The warnings for availableOutsideSchemes' answer (none when it found nothing and asked every project it needed).
 * The engine reads both texts back. The first (src/impact/outside-schemes.ts OUTSIDE_SCHEME_FOUND_RE) feeds where each
 * named field is available, so the reports count those projects; when it only counts some fields or projects ("and N
 * more"), src/impact/text.ts adds a Not covered line. The second (src/impact/text.ts OUTSIDE_SCHEME_UNASKED_RE) is a gap
 * of the Field schemes stage. test/impact/outside-scheme-availability.test.ts and outside-scheme-not-covered.test.ts
 * parse this function's own output, so they keep the texts in step. Both, and checkConsistency's "in no field scheme"
 * lines, are kept past the warning cap (src/crawl/shared.ts KEPT_PAST_CAP): they come after one warning per project the
 * app cannot see, and the engine reads them as data.
 */
export function outsideSchemeWarnings(found: ReadonlyMap<string, readonly string[]>, unasked: readonly string[], fields: readonly FieldRec[]): string[] {
  const out: string[] = [];
  const ids = fields.map((f) => f.id).filter((id) => found.has(id));
  for (const id of found.keys()) if (!ids.includes(id)) ids.push(id);
  if (ids.length > 0) {
    const names = new Map(fields.map((f) => [f.id, f.name]));
    const shown = ids.slice(0, UNAVAILABLE_NAMED).map((id) => {
      const name = names.get(id) ?? '';
      return `${name === '' ? id : `${name} (${id})`} in ${keyList(found.get(id) ?? [], OUTSIDE_SCHEME_PROJECTS_NAMED)}`;
    });
    const more = ids.length - shown.length;
    const n = ids.length;
    out.push(`${OUTSIDE_SCHEME_PREFIX}${n} custom field${n === 1 ? '' : 's'} as available in a project whose field scheme does not hold ${n === 1 ? 'it' : 'them'} (Jira makes some product fields available outside field schemes): ${shown.join('; ')}${more > 0 ? `; and ${more} more` : ''}`);
  }
  if (unasked.length > 0) {
    out.push(`fieldSchemes: ${unasked.length} company-managed project${unasked.length === 1 ? ' was' : 's were'} not asked which product fields Jira makes available there outside the project's field scheme (${keyList(unasked, OUTSIDE_SCHEME_PROJECTS_NAMED)})`);
  }
  return out;
}

/**
 * Step 5: every company-managed project in exactly one scheme; custom fields in no scheme; product fields Jira makes
 * available in a project whose scheme leaves them out (availableOutsideSchemes). Warnings only. `inUse`: the
 * schemes a live project the app cannot see uses; they count as used by a project, though their projectIds are empty.
 * A custom field that no field scheme a project uses holds is not taken as available nowhere on that alone: Jira makes
 * some product fields available outside field schemes (JSM's Status pages and Incident manager in a service project:
 * docs/field-schemes.md 2.5), so those fields are first looked up per company-managed project (availableInAProject).
 * The ones Jira lists somewhere get their own line; the rest are said to be available in no company-managed project
 * only when every such project was asked, and in no company-managed project "the app can see" when a live project the
 * app cannot see uses a field scheme (`inUse` not empty): that project was not asked.
 */
async function checkConsistency(
  ctx: StageContext, schemes: readonly FieldSchemeRec[], items: readonly FieldSchemeItem[], projects: readonly ProjectRec[], fields: readonly FieldRec[], noneLeftOut: boolean,
  inUse: ReadonlySet<string>,
): Promise<void> {
  const fieldIds = fields.map((f) => f.id);
  for (const p of projects) {
    if (p.simplified) continue; // team-managed projects keep their own fields
    const on = schemes.filter((s) => s.projectIds.includes(p.id));
    if (on.length === 0) ctx.warn(`fieldSchemes: project ${p.key} has no field scheme; field availability there is unknown`);
    else if (on.length > 1) ctx.warn(`fieldSchemes: project ${p.key} is listed on schemes ${on.map((s) => s.id).join(', ')}; the app cannot tell which one Jira uses`);
  }
  const outside = await availableOutsideSchemes(ctx, schemes, items, projects.filter((p) => !p.simplified));
  for (const w of outsideSchemeWarnings(outside.found, outside.unasked, fields)) ctx.warn(w);
  if (!noneLeftOut) return; // a scheme left out on a 404 may have held fields, so the count is not claimed
  // a scheme no project uses keeps nothing available (docs/jira-behaviour-evidence.md E2d), so it does not count
  const held = new Set(schemes.filter((s) => s.projectIds.length > 0 || inUse.has(s.id)).flatMap((s) => s.fieldIds));
  const anywhere = new Set(schemes.flatMap((s) => s.fieldIds));
  const candidates = fieldIds.filter((id) => !held.has(id));
  if (candidates.length === 0) return;
  const names = new Map(fields.map((f) => [f.id, f.name]));
  // a candidate the outside-scheme reads already found listed in a project needs no read of its own
  const check = await availableInAProject(ctx, candidates.filter((id) => !outside.found.has(id)), projects.filter((p) => !p.simplified));
  for (const id of candidates) if (outside.found.has(id)) check.available.add(id);
  const viaJira = candidates.filter((id) => check.available.has(id));
  if (viaJira.length > 0) {
    const n = viaJira.length;
    ctx.warn(`fieldSchemes: ${n} custom field${n === 1 ? ' is' : 's are'} in no field scheme that a project uses, yet Jira lists ${n === 1 ? 'it' : 'them'} as available in a company-managed project (Jira makes some product fields available outside field schemes): ${namedFieldList(viaJira, names)}`);
  }
  const unused = candidates.filter((id) => !check.available.has(id));
  const none = unused.length;
  if (none === 0) return;
  const idle = unused.filter((id) => anywhere.has(id)).length;
  const where = idle === 0 ? 'in no field scheme' : idle === none ? 'only in field schemes no project uses' : `in no field scheme that a project uses (${idle} only in schemes no project uses)`;
  // a live project the app cannot see (inUse) was not asked: Jira may make a product field available there outside its
  // field scheme, so the claim covers only the projects the app can see
  const reach = inUse.size > 0 ? ' the app can see' : '';
  const claim = check.complete ? ` and ${none === 1 ? 'is' : 'are'} available in no company-managed project${reach}` : '';
  ctx.warn(`fieldSchemes: ${none} custom field${none === 1 ? ' is' : 's are'} ${where}${claim}: ${namedFieldList(unused, names)}`);
}

export const fieldSchemesStage: StageRunner = {
  stage: 'fieldSchemes',
  needs: ['projects', 'fields'],
  async run(ctx) {
    const projects = await ctx.read('projects');
    const fields = await ctx.read('fields');
    const liveProjects = new Set(projects.map((p) => p.id));
    const knownFields = new Set(fields.map((f) => f.id));
    const resuming = ctx.cursor !== null;

    let schemes: FieldSchemeRec[] = resuming ? await ctx.read('fieldSchemes') : [];
    let items: FieldSchemeItem[] = resuming ? await ctx.read('fieldSchemeItems') : [];
    const parsed = parseSchemesCursor(ctx.cursor);
    let start = parsed.index;
    const seen = () => ctx.stopLine?.(SCHEMES_SEEN_LINE);
    // a resume whose cursor says a scheme was left out reads no list again, even when the stored list is empty (every
    // scheme was left out): listing again would read every scheme again and leave them out again, without end
    if (schemes.length > 0 || parsed.goneEarlier) seen();
    else {
      // a fresh run (or a resume that finds no stored list): read the list and the work types
      const raw = await listSchemes(ctx, !resuming, seen);
      if (raw === null || raw.length === 0) {
        if (raw !== null) ctx.warn(NO_FIELD_SCHEME_WARNING);
        for (const key of ['fieldSchemes', 'fieldSchemeItems', 'workTypes', 'projectWorkTypes'] as const) await ctx.write(key, []);
        return { done: true, count: 0 };
      }
      // the default scheme first: Jira does not let anyone delete it, so a 404 on its reads fails the stage
      // (defaultSchemeGoneError) before any other scheme is left out as deleted
      const parsedList = mergeByKey([], raw.flatMap((r) => {
        const s = parseScheme(r);
        return s ? [s] : [];
      }), (s) => s.id);
      schemes = [...parsedList.filter((s) => s.isDefault), ...parsedList.filter((s) => !s.isDefault)];
      items = [];
      start = 0;
      const wt = await readWorkTypes(ctx, projects);
      await ctx.write('workTypes', wt.workTypes);
      await ctx.write('projectWorkTypes', wt.projectWorkTypes);
    }

    const itemKey = (it: FieldSchemeItem) => `${it.schemeId}|${it.fieldId}`;
    const list = schemes;
    const redone = new Set<string>();
    const gone = new Set<string>();
    const added: FieldSchemeItem[] = [];
    const save = async () => {
      schemes = list.filter((sc) => !gone.has(sc.id));
      items = mergeByKey(items.filter((it) => !redone.has(it.schemeId) && !gone.has(it.schemeId)), added, itemKey);
      await ctx.write('fieldSchemes', schemes);
      await ctx.write('fieldSchemeItems', items);
    };
    // the schemes a live project the app cannot see uses: those of earlier invocations (still in the list) and this one's
    const unseen = new Set(parsed.unseenEarlier);
    for (let i = start; i < list.length; i++) {
      const scheme = list[i];
      if (!scheme) continue;
      redone.add(scheme.id);
      unseen.delete(scheme.id);
      const read = await readScheme(ctx, scheme, liveProjects, knownFields);
      if (read === null) gone.add(scheme.id);
      else {
        added.push(...read.items);
        if (read.unseenProjects) unseen.add(scheme.id);
      }
      if (ctx.outOfTime() && i + 1 < list.length) {
        await save();
        // every scheme left out in this invocation sat before i + 1, so the next one's index in the stored list moves down
        const kept = [...unseen].filter((id) => !gone.has(id));
        return { done: false, cursor: schemesCursor(i + 1 - gone.size, parsed.goneCount + gone.size, kept), count: schemes.length };
      }
    }
    await save();
    // nothing left: every listed scheme answered 404 on its own reads, in this invocation or earlier ones
    if (schemes.length === 0) throw schemeReadsUnavailableError(ALL_SCHEMES_GONE_WHAT);
    if (gone.size > 0) {
      // the stored list no longer holds the schemes left out now, and the closing check below calls Jira: were Jira's
      // hourly limit to stop it there, the stage would run again from its last checkpoint, whose cursor predates the 404,
      // with its warnings put back as they were, and would never see the left-out scheme again. So it checkpoints first:
      // the next invocation runs only the check, from a cursor that says a scheme was left out, with the 404 warning kept
      const kept = [...unseen].filter((id) => !gone.has(id));
      return { done: false, cursor: schemesCursor(schemes.length, parsed.goneCount + gone.size, kept), count: schemes.length };
    }
    await checkConsistency(ctx, schemes, items, projects, fields, !parsed.goneEarlier, unseen);
    return { done: true, count: schemes.length };
  },
};
