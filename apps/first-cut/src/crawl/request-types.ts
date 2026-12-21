// Stage `requestTypes`. Calls GET /rest/servicedeskapi/servicedesk (paged start/limit); per desk
// GET /rest/servicedeskapi/servicedesk/{id}/requesttype (paged) and GET /rest/api/3/mypermissions?projectId=<desk's
// project>&permissions=ADMINISTER_PROJECTS; per request type
// GET /rest/servicedeskapi/servicedesk/{id}/requesttype/{rtId}/field?expand=hiddenFields. On the per-desk and per-type
// calls 400/403/404 is a warning for that desk or type (the app is often not an agent on a desk) and the stage goes on.
// A request type whose form could not be read is left out with that warning, never recorded with empty field lists:
// that would read exactly like a form that holds no custom field (and make "required" look like it breaks the form).
// Writes `requestTypes` (each with the issueTypeId and groupIds the request type list gives). A 401/403/404 on the desk
// list of a fresh run means no Jira Service Management (on a resume it fails the stage: never written as "none"; the
// consumer then removes what earlier invocations stored, dropFailedStageRecords).
// The desk list holds only the desks the app can see, so every service_desk project the projects stage recorded that
// no visible desk belongs to gets a warning (unseenDeskWarning; NO_DESK_VISIBLE when no desk at all is visible).
// Jira shows hidden form fields and restricted request types only to a desk administrator (JSM REST API: GET
// .../requesttype/{id}/field and GET .../servicedesk/{id}/requesttype), and the Service Desk Team role makes the app only
// an agent. So for each desk whose request types were listed the app asks Jira whether it has Administer projects on
// the desk's project; when it has not, the desk gets notAdminWarning, worded `no ... is visible to the app` so that every
// report's Not covered names the gap (src/impact/text.ts gapWarnings). When nothing at all was read and something was
// refused (every desk or form refused, or no desk visible), the consumer's wasSkipped marks the stage skipped, so the
// gap shows in Not covered. Cursor: `<seq>:<deskId>:<rtId>` of the last request type read. A resume lists the desks
// again and starts at that desk by id (every desk when it is gone, or for a cursor of the older index form), lists its
// request types again and reads every one the store does not hold yet; it never indexes into a list it fetched again,
// so a desk or request type deleted since the checkpoint cannot make it skip the next one. Stored request types of a
// desk no longer listed, or no longer in their desk's list, are dropped.
import { JiraHttpError, collect, jiraJson, pageServiceDesk, query } from '../jira/fetch';
import type { RequestTypeRec } from '../model/types';
import type { StageContext, StageRunner } from './stage';
import { asArr, asObj, collectFirstCall, cursorParts, fetchOpts, idStr, isCustomFieldId, isItemMissOrForbidden, mergeByKey, seqCursor, str, uniq } from './shared';

/** What the admin is told to do: an agent (Service Desk Team) sees neither hidden form fields nor restricted request types. */
function roleAdvice(where: string): string {
  return `give the app a project role with the Administer projects permission on ${where} (the Service Desk Team role makes it only an agent, which is not enough)`;
}

export const NO_DESK_VISIBLE = `requestTypes: no service desk is visible to the app; ${roleAdvice('each service desk project')}`;

function deskProject(desk: { id: string; projectKey: string }): string {
  return desk.projectKey !== '' ? desk.projectKey : `the project of service desk ${desk.id}`;
}

/** The note a 403 on a desk's request type list or a form gets. */
function refusedNote(desk: { id: string; projectKey: string }): string {
  return `the app may not read this service desk: ${roleAdvice(deskProject(desk))}`;
}

/** The warning for a service-desk project whose desk the app cannot see (the consumer's wasSkipped reads `no ... is visible to the app`). */
export function unseenDeskWarning(projectKey: string): string {
  return `requestTypes: no service desk of project ${projectKey} is visible to the app, so its request types are not read; ${roleAdvice(projectKey)}`;
}

/**
 * The warning for a desk whose project the app cannot administer: Jira hides its hidden form fields and restricted
 * request types from the app. Worded `requestTypes: no ... is visible to the app` so that every report's Not covered
 * names it (src/impact/text.ts gapWarnings), and so that a stage that read nothing else is skipped (wasSkipped).
 */
export function notAdminWarning(projectKey: string, deskId = ''): string {
  const of = projectKey !== '' ? `project ${projectKey}` : `service desk ${deskId}`;
  const on = deskProject({ id: deskId, projectKey });
  return `requestTypes: no hidden form field or restricted request type of ${of} is visible to the app, so any there are not in the reports: Jira shows them only to a desk administrator, and the app does not have the Administer projects permission on ${on}; to read them, ${roleAdvice(on)}`;
}

const LIMIT = 50;

interface Desk {
  id: string;
  projectId: string;
  projectKey: string;
}

function parseDesk(raw: unknown): Desk | null {
  const o = asObj(raw);
  const id = o ? idStr(o['id']) : null;
  if (!o || id === null) return null;
  return { id, projectId: idStr(o['projectId']) ?? '', projectKey: str(o['projectKey']) ?? '' };
}

/** The desk a resume starts at: the desk id in a `<seq>:<deskId>:<rtId>` cursor; null for a fresh run or another form. */
function resumeDeskId(cursor: string | null): string | null {
  const tail = cursorParts(cursor).tail;
  if (tail === null) return null;
  const parts = tail.split(':');
  return parts.length === 2 && parts[0] ? parts[0] : null;
}

interface RequestTypeEntry {
  id: string;
  name: string;
  issueTypeId: string | null;
  groupIds: string[];
}

/** The desk's request types; null (after a warning) when the list could not be read. */
async function requestTypesOfDesk(ctx: StageContext, desk: Desk): Promise<RequestTypeEntry[] | null> {
  const path = `/rest/servicedeskapi/servicedesk/${encodeURIComponent(desk.id)}/requesttype`;
  let rows: unknown[];
  try {
    rows = await collect(pageServiceDesk<unknown>(ctx.fetch, path, LIMIT, fetchOpts(ctx)));
  } catch (e) {
    if (!isItemMissOrForbidden(e)) throw e;
    ctx.warn(`requestTypes: ${e.status} on ${path}; the request types of service desk ${desk.id} (${desk.projectKey}) could not be listed${e.status === 403 ? `; ${refusedNote(desk)}` : ''}`);
    return null;
  }
  return rows.flatMap((r) => {
    const o = asObj(r);
    const id = o ? idStr(o['id']) : null;
    if (!o || id === null) return [];
    const groupIds = uniq(asArr(o['groupIds']).flatMap((g) => {
      const gid = idStr(g);
      return gid === null ? [] : [gid];
    }));
    return [{ id, name: str(o['name']) ?? '', issueTypeId: idStr(o['issueTypeId']), groupIds }];
  });
}

/**
 * Whether the app is a desk administrator on the desk's project (GET /rest/api/3/mypermissions, ADMINISTER_PROJECTS),
 * warned when it is not (notAdminWarning) or when Jira refused to say. Being only an agent, the app is shown neither the
 * hidden fields of a request form nor the restricted request types of the desk, and nothing else in Jira's answers says
 * that something was left out. A 404 (the project was deleted during the crawl) is logged only. A Jira administrator
 * without a project role there is told it lacks the permission too (Jira answers false for it).
 */
async function checkDeskAdmin(ctx: StageContext, desk: Desk): Promise<void> {
  const project = desk.projectId !== '' ? { projectId: desk.projectId } : desk.projectKey !== '' ? { projectKey: desk.projectKey } : null;
  if (project === null) {
    ctx.log(`requestTypes: service desk ${desk.id} names no project, so whether the app may administer it is not checked`);
    return;
  }
  const path = `/rest/api/3/mypermissions${query({ ...project, permissions: 'ADMINISTER_PROJECTS' })}`;
  let body: unknown;
  try {
    body = await jiraJson<unknown>(ctx.fetch, path, {}, fetchOpts(ctx));
  } catch (e) {
    if (e instanceof JiraHttpError && e.status === 404) {
      ctx.log(`requestTypes: 404 on ${path}; the project of service desk ${desk.id} is gone`);
      return;
    }
    if (!isItemMissOrForbidden(e) && !(e instanceof JiraHttpError && e.status === 401)) throw e;
    ctx.warn(`requestTypes: ${e.status} on ${path}; whether the app is a desk administrator on ${deskProject(desk)} could not be read, so hidden form fields and restricted request types there may be missing from the reports`);
    return;
  }
  const have = asObj(asObj(asObj(body)?.['permissions'])?.['ADMINISTER_PROJECTS'])?.['havePermission'];
  if (have !== true) ctx.warn(notAdminWarning(desk.projectKey, desk.id));
}

/** The request type with its form fields, or null (after a warning) when its form could not be read. */
async function fieldsOfRequestType(ctx: StageContext, desk: Desk, rt: RequestTypeEntry): Promise<RequestTypeRec | null> {
  const rec: RequestTypeRec = {
    serviceDeskId: desk.id, projectId: desk.projectId, projectKey: desk.projectKey, id: rt.id, name: rt.name, issueTypeId: rt.issueTypeId, groupIds: rt.groupIds,
    portalFieldIds: [], requiredFieldIds: [], hiddenFieldIds: [],
  };
  const path = `/rest/servicedeskapi/servicedesk/${encodeURIComponent(desk.id)}/requesttype/${encodeURIComponent(rt.id)}/field${query({ expand: 'hiddenFields' })}`;
  let body: unknown;
  try {
    body = await jiraJson<unknown>(ctx.fetch, path, {}, fetchOpts(ctx));
  } catch (e) {
    if (!isItemMissOrForbidden(e)) throw e;
    ctx.warn(`requestTypes: ${e.status} on ${path}; the form fields of request type ${rt.id} (${rt.name}) in ${desk.projectKey} could not be read, so it is left out${e.status === 403 ? `; ${refusedNote(desk)}` : ''}`);
    return null;
  }
  for (const raw of asArr(asObj(body)?.['requestTypeFields'])) {
    const f = asObj(raw);
    const fieldId = f ? str(f['fieldId']) : null;
    if (!f || fieldId === null || !isCustomFieldId(fieldId)) continue;
    if (f['visible'] === false) {
      if (!rec.hiddenFieldIds.includes(fieldId)) rec.hiddenFieldIds.push(fieldId);
      continue;
    }
    if (!rec.portalFieldIds.includes(fieldId)) rec.portalFieldIds.push(fieldId);
    if (f['required'] === true && !rec.requiredFieldIds.includes(fieldId)) rec.requiredFieldIds.push(fieldId);
  }
  return rec;
}

export const requestTypesStage: StageRunner = {
  stage: 'requestTypes',
  needs: ['projects'],
  async run(ctx) {
    const rawDesks = await collectFirstCall<unknown>(
      ctx,
      'requestTypes',
      pageServiceDesk<unknown>(ctx.fetch, '/rest/servicedeskapi/servicedesk', LIMIT, fetchOpts(ctx)),
      'Jira Service Management is not licensed or the app may not read service desks',
    );
    if (rawDesks === null) {
      await ctx.write('requestTypes', []);
      return { done: true, count: 0 };
    }
    const desks = rawDesks.flatMap((r) => {
      const d = parseDesk(r);
      return d ? [d] : [];
    });
    const deskProjects = (await ctx.read('projects')).filter((p) => p.typeKey === 'service_desk');
    if (desks.length === 0 && deskProjects.length > 0) ctx.warn(NO_DESK_VISIBLE);
    else {
      const seenIds = new Set(desks.map((d) => d.projectId).filter((id) => id !== ''));
      const seenKeys = new Set(desks.map((d) => d.projectKey).filter((k) => k !== ''));
      for (const p of deskProjects) if (!seenIds.has(p.id) && !seenKeys.has(p.key)) ctx.warn(unseenDeskWarning(p.key));
    }

    const listedDesks = new Set(desks.map((d) => d.id));
    const stored: RequestTypeRec[] = ctx.cursor === null ? [] : await ctx.read('requestTypes');
    let records = stored.filter((r) => listedDesks.has(r.serviceDeskId));
    const key = (r: { serviceDeskId: string; id: string }) => `${r.serviceDeskId}|${r.id}`;
    const added: RequestTypeRec[] = [];
    const resumeAt = resumeDeskId(ctx.cursor);
    const found = resumeAt === null ? -1 : desks.findIndex((d) => d.id === resumeAt);
    if (ctx.cursor !== null && found < 0) ctx.log(`requestTypes: the checkpoint's desk ${resumeAt ?? '(none)'} is not listed now; every desk is listed again`);
    const startDesk = found < 0 ? 0 : found;

    for (let d = startDesk; d < desks.length; d++) {
      const desk = desks[d];
      if (!desk) continue;
      const types = await requestTypesOfDesk(ctx, desk);
      if (types === null) continue;
      await checkDeskAdmin(ctx, desk);
      const listedTypes = new Set(types.map((t) => t.id));
      records = records.filter((r) => r.serviceDeskId !== desk.id || listedTypes.has(r.id));
      const read = new Set(records.map(key));
      const todo = types.filter((t) => !read.has(key({ serviceDeskId: desk.id, id: t.id })));
      for (let r = 0; r < todo.length; r++) {
        const rt = todo[r];
        if (!rt) continue;
        const rec = await fieldsOfRequestType(ctx, desk, rt);
        if (rec) added.push(rec);
        if (ctx.outOfTime() && (r + 1 < todo.length || d + 1 < desks.length)) {
          records = mergeByKey(records, added, key);
          await ctx.write('requestTypes', records);
          return { done: false, cursor: seqCursor(ctx.cursor, `${desk.id}:${rt.id}`), count: records.length };
        }
      }
    }
    records = mergeByKey(records, added, key);
    await ctx.write('requestTypes', records);
    return { done: true, count: records.length };
  },
};
