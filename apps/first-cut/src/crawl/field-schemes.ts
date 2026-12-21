// Stage `fieldSchemes` (docs/field-schemes.md 4.2): the field schemes of a site that runs Jira's field-schemes model.
// Calls, every /config/fieldschemes* one with header X-ExperimentalApi: opt-in and page size 100 (Jira's maximum):
//   1. GET /rest/api/3/config/fieldschemes (paged). 401/403/404 on the first page skips the stage; a 404 means the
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
//   4. Per scheme: GET /config/fieldschemes/{id}/projects (paged; rows with deleted:true are dropped; a deleted:false row
//      the projects stage did not record is dropped from projectIds but warned about, one warning per project (see
//      unseenProjectWarning): the app may lack Browse permission there, or the project is archived or new, and the scheme
//      is still in use) and GET /config/fieldschemes/{id}/fields (paged; system fields and custom fields the
//      fields stage did not record, i.e. trashed ones, are dropped; a FieldSchemeItem is kept only when the field is
//      held in a non-default way). A 404 on either means the scheme was deleted during the crawl: a warning, and the
//      scheme is left out of the list (never recorded with empty lists, which would read as a scheme no project uses
//      and holding nothing). Any other error (400, 403, 5xx) fails the stage, so the field model is 'unknown' and the
//      resolver refuses field-scheme changes instead of judging them from a scheme it could not read.
// Ids are normalised to strings (Jira sends numbers in lists, strings by id). Writes `fieldSchemes`,
// `fieldSchemeItems`, `workTypes`, `projectWorkTypes`. Cursor: the index of the next scheme, with `:gone` appended once
// any invocation of the run left a scheme out on a 404, and `:unseen=<ids>` naming the schemes read so far that a
// project the app cannot see uses (parseSchemesCursor), so the final invocation still withholds the "in no field
// scheme" count, and still counts those schemes as in use, however the checkpoints fell. A fresh run writes the work types and, at a checkpoint,
// the whole scheme list (schemes not read yet have empty lists; schemes left out on a 404 are gone from it, and the
// cursor counts in the stored list), so a resume reads neither the scheme list nor the work types again.
import { JiraHttpError, collect, fetchOffsetPage, jiraJson, pageOffset, query } from '../jira/fetch';
import type { FieldRec, FieldSchemeItem, FieldSchemeRec, ProjectRec, ProjectWorkTypes, WorkTypeRec } from '../model/types';
import type { StageContext, StageRunner } from './stage';
import {
  EXPERIMENTAL_API, SKIP_MARKER, SKIP_MODEL_MARKER, asArr, asObj, bool, chunks, collectItem, cursorIndex, fetchOpts, idStr, isCustomFieldId, isItemMissOrForbidden,
  isSkipStatus, mergeByKey, num, str, uniq,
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

/** The scheme list, or null (after the skip warning) when its first page answers 401/403/404. */
async function listSchemes(ctx: StageContext, skipOnRefusal: boolean): Promise<unknown[] | null> {
  const out: unknown[] = [];
  let startAt = 0;
  let first = true;
  for (;;) {
    let page: { values: unknown[]; next: number | null };
    try {
      page = await fetchOffsetPage<unknown>(ctx.fetch, LIST_PATH, startAt, SCHEME_PAGE, fetchOpts(ctx), EXPERIMENTAL_API);
    } catch (e) {
      if (first && skipOnRefusal && isSkipStatus(e)) {
        ctx.warn(`fieldSchemes: ${e.status} ${SKIP_MARKER}${LIST_PATH}; ${e.status === 404 ? NOT_ENABLED_EXPLANATION : REFUSED_EXPLANATION}`);
        return null;
      }
      throw e;
    }
    first = false;
    out.push(...page.values);
    if (page.next === null) return out;
    startAt = page.next;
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
 * The warning for a live project (deleted:false on the scheme's /projects) that the projects stage did not record. It
 * starts `fieldSchemes: no project ... is visible to the app`, so src/impact/text.ts gapWarnings lists it under Not
 * covered as a gap, and it names the scheme's id (unseenProjectSchemeIds reads it back).
 */
export function unseenProjectWarning(scheme: Pick<FieldSchemeRec, 'id' | 'name'>, projectId: string, projectKey: string | null): string {
  const project = projectKey === null || projectKey === '' ? projectId : `${projectKey} (${projectId})`;
  return `fieldSchemes: no project ${project} is visible to the app, but it uses field scheme ${scheme.id} (${scheme.name}), so the app does not read that project's screen scheme, workflow scheme or issues, and a report names it only where a filter, board, automation rule or workflow lists it (the app may lack Browse permission there, or the project is archived or was created during the crawl)`;
}

const UNSEEN_PROJECT_RE = /^fieldSchemes: no project [^;]*? is visible to the app, but it uses field scheme (\S+) \(/;
/** src/crawl/shared.ts addWarning: past the warning cap, the stage's last warning counts the warnings it did not keep. */
const WARNINGS_DROPPED_RE = /^… and \d+ more warnings? not kept$/;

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
  const last = warnings[warnings.length - 1];
  return { schemeIds, maybeMore: last !== undefined && WARNINGS_DROPPED_RE.test(last) };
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
  const o = fetchOpts(ctx);
  const base = `${LIST_PATH}/${encodeURIComponent(scheme.id)}`;
  let gone = false;
  const warning = (path: string) => (e: JiraHttpError) => {
    gone = true;
    return `fieldSchemes: ${e.status} on ${path}; scheme ${scheme.id} (${scheme.name}) was not found, so it is left out (it was probably deleted during the crawl)`;
  };
  scheme.projectIds = [];
  scheme.fieldIds = [];

  const projectRows = await collectItem<unknown>(ctx, pageOffset<unknown>(ctx.fetch, `${base}/projects`, SCHEME_PAGE, o, EXPERIMENTAL_API), warning(`${base}/projects`), isGone);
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

  const fieldRows = await collectItem<unknown>(ctx, pageOffset<unknown>(ctx.fetch, `${base}/fields`, SCHEME_PAGE, o, EXPERIMENTAL_API), warning(`${base}/fields`), isGone);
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
  /** the schemes read by earlier invocations that a live project the app cannot see uses */
  unseenEarlier: string[];
}

/**
 * The cursor `<index>`, then `:gone` when an earlier invocation left a scheme out on a 404, then `:unseen=<ids>` (comma
 * separated, URI-encoded) naming the schemes read so far that a project the app cannot see uses.
 */
export function parseSchemesCursor(cursor: string | null): SchemesCursor {
  if (cursor === null) return { index: 0, goneEarlier: false, unseenEarlier: [] };
  const [index, ...flags] = cursor.split(':');
  const unseen = flags.find((f) => f.startsWith(UNSEEN_PREFIX));
  const unseenEarlier = unseen === undefined ? [] : unseen.slice(UNSEEN_PREFIX.length).split(',').filter((x) => x !== '').map((x) => decodeURIComponent(x));
  return { index: cursorIndex(index ?? null), goneEarlier: flags.includes(GONE_FLAG), unseenEarlier };
}

export function schemesCursor(index: number, anyGone: boolean, unseen: readonly string[] = []): string {
  const parts = [String(index)];
  if (anyGone) parts.push(GONE_FLAG);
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
 * Step 5: every company-managed project in exactly one scheme; custom fields in no scheme. Warnings only. `inUse`: the
 * schemes a live project the app cannot see uses; they count as used by a project, though their projectIds are empty.
 */
function checkConsistency(ctx: StageContext, schemes: readonly FieldSchemeRec[], projects: readonly ProjectRec[], fields: readonly FieldRec[], noneLeftOut: boolean, inUse: ReadonlySet<string>): void {
  const fieldIds = fields.map((f) => f.id);
  for (const p of projects) {
    if (p.simplified) continue; // team-managed projects keep their own fields
    const on = schemes.filter((s) => s.projectIds.includes(p.id));
    if (on.length === 0) ctx.warn(`fieldSchemes: project ${p.key} has no field scheme; field availability there is unknown`);
    else if (on.length > 1) ctx.warn(`fieldSchemes: project ${p.key} is listed on schemes ${on.map((s) => s.id).join(', ')}; the app cannot tell which one Jira uses`);
  }
  if (!noneLeftOut) return; // a scheme left out on a 404 may have held fields, so the count is not claimed
  // a scheme no project uses keeps nothing available (docs/jira-behaviour-evidence.md E2d), so it does not count
  const held = new Set(schemes.filter((s) => s.projectIds.length > 0 || inUse.has(s.id)).flatMap((s) => s.fieldIds));
  const anywhere = new Set(schemes.flatMap((s) => s.fieldIds));
  const unused = fieldIds.filter((id) => !held.has(id));
  const none = unused.length;
  if (none === 0) return;
  const idle = unused.filter((id) => anywhere.has(id)).length;
  const where = idle === 0 ? 'in no field scheme' : idle === none ? 'only in field schemes no project uses' : `in no field scheme that a project uses (${idle} only in schemes no project uses)`;
  const names = new Map(fields.map((f) => [f.id, f.name]));
  ctx.warn(`fieldSchemes: ${none} custom field${none === 1 ? ' is' : 's are'} ${where} and ${none === 1 ? 'is' : 'are'} available in no company-managed project: ${namedFieldList(unused, names)}`);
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
    if (schemes.length === 0) {
      // a fresh run (or a resume that finds no stored list): read the list and the work types
      const raw = await listSchemes(ctx, !resuming);
      if (raw === null || raw.length === 0) {
        if (raw !== null) ctx.warn(NO_FIELD_SCHEME_WARNING);
        for (const key of ['fieldSchemes', 'fieldSchemeItems', 'workTypes', 'projectWorkTypes'] as const) await ctx.write(key, []);
        return { done: true, count: 0 };
      }
      schemes = mergeByKey([], raw.flatMap((r) => {
        const s = parseScheme(r);
        return s ? [s] : [];
      }), (s) => s.id);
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
        return { done: false, cursor: schemesCursor(i + 1 - gone.size, parsed.goneEarlier || gone.size > 0, kept), count: schemes.length };
      }
    }
    await save();
    checkConsistency(ctx, schemes, projects, fields, !parsed.goneEarlier && gone.size === 0, unseen);
    return { done: true, count: schemes.length };
  },
};
