// Stage `screens`. Per custom field: GET /rest/api/3/field/{id}/screens (paged; 400/404 is a warning; not called for a
// field whose screensCount from the fields stage is 0). Then
// GET /rest/api/3/screens and GET /rest/api/3/screenscheme?expand=issueTypeScreenSchemes (both paged, each page overlapping
// the one before: pageOffsetOverlapping) and
// GET /rest/api/3/issuetypescreenscheme/project?projectId=... (projects in batches of 50, paged), then
// GET /rest/api/3/issuetypescreenscheme/mapping?issueTypeScreenSchemeId=... (scheme ids in batches of 50, paged): the
// nested issueTypeScreenSchemes of a screen scheme is one page of a PageBean, so the mapping is what links a screen
// scheme to every issue type screen scheme that uses it. If the mapping is refused (400/403/404), the nested lists are
// used and every screen scheme whose nested list was not complete gets a warning.
// Writes `screens`, `screenFieldUses`, `screenSchemes`, `issueTypeScreenSchemes`.
// Cursor: the field index; `fields.length` means the per-field loop is done and only the site-wide calls remain.
import { JiraHttpError, collect, pageOffset, query } from '../jira/fetch';
import type { IssueTypeScreenSchemeRec, ScreenFieldUse, ScreenRec, ScreenSchemeRec } from '../model/types';
import type { StageContext, StageRunner } from './stage';
import { asArr, asObj, chunks, collectItem, cursorIndex, fetchOpts, idStr, isItemMissOrForbidden, isSkipStatus, mergeByKey, num, pageOffsetOverlapping, skipReason, str } from './shared';

const PAGE = 100;
const PROJECTS_PER_CALL = 50;

async function screensOfField(ctx: StageContext, fieldId: string): Promise<ScreenFieldUse[]> {
  const path = `/rest/api/3/field/${encodeURIComponent(fieldId)}/screens`;
  const rows = await collectItem<unknown>(
    ctx,
    pageOffset<unknown>(ctx.fetch, path, PAGE, fetchOpts(ctx)),
    (e: JiraHttpError) => `screens: ${e.status} on ${path}; the screens of ${fieldId} could not be listed (locked or unsupported field)`,
  );
  const out: ScreenFieldUse[] = [];
  for (const raw of rows) {
    const screenId = idStr(asObj(raw)?.['id']);
    if (screenId !== null) out.push({ fieldId, screenId });
  }
  return out;
}

function parseScreen(raw: unknown): ScreenRec | null {
  const o = asObj(raw);
  const id = o ? idStr(o['id']) : null;
  if (!o || id === null) return null;
  // the description is not stored: nothing reads it, and an admin's free text can name a person (no personal data)
  return { id, name: str(o['name']) ?? '', description: null };
}

function parseScreenScheme(raw: unknown): ScreenSchemeRec | null {
  const o = asObj(raw);
  const id = o ? idStr(o['id']) : null;
  if (!o || id === null) return null;
  const s = asObj(o['screens']) ?? {};
  const itss = asObj(o['issueTypeScreenSchemes']);
  const issueTypeScreenSchemeIds = asArr(itss?.['values']).flatMap((v) => {
    const vid = idStr(asObj(v)?.['id']);
    return vid === null ? [] : [vid];
  });
  return {
    id,
    name: str(o['name']) ?? '',
    screens: { default: idStr(s['default']), create: idStr(s['create']), edit: idStr(s['edit']), view: idStr(s['view']) },
    issueTypeScreenSchemeIds,
  };
}

/** Names of issue type screen schemes seen on screen schemes, so a scheme with no project still has a record. */
function namesFromScreenSchemes(raw: readonly unknown[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const r of raw) {
    for (const v of asArr(asObj(asObj(r)?.['issueTypeScreenSchemes'])?.['values'])) {
      const o = asObj(v);
      const id = o ? idStr(o['id']) : null;
      if (o && id !== null) names.set(id, str(o['name']) ?? '');
    }
  }
  return names;
}

async function siteWide(ctx: StageContext, projectIds: readonly string[]): Promise<{ screens: ScreenRec[]; schemes: ScreenSchemeRec[]; itss: IssueTypeScreenSchemeRec[] }> {
  const o = fetchOpts(ctx);
  // both lists overlap each page with the one before (pageOffsetOverlapping), so a screen or screen scheme deleted while
  // the list is read cannot move another out of reach
  const byId = (raw: unknown): string | null => idStr(asObj(raw)?.['id']);
  const screens = (await collect(pageOffsetOverlapping<unknown>(ctx, 'screens', '/rest/api/3/screens', PAGE, byId))).flatMap((r) => {
    const s = parseScreen(r);
    return s ? [s] : [];
  });
  const rawSchemes = await collect(pageOffsetOverlapping<unknown>(ctx, 'screens', `/rest/api/3/screenscheme${query({ expand: 'issueTypeScreenSchemes' })}`, PAGE, byId));
  const schemes = rawSchemes.flatMap((r) => {
    const s = parseScreenScheme(r);
    return s ? [s] : [];
  });

  const itssById = new Map<string, IssueTypeScreenSchemeRec>();
  for (const batch of chunks(projectIds, PROJECTS_PER_CALL)) {
    const path = `/rest/api/3/issuetypescreenscheme/project${query({ projectId: batch })}`;
    for (const raw of await collect(pageOffset<unknown>(ctx.fetch, path, 50, o))) {
      const row = asObj(raw);
      const scheme = asObj(row?.['issueTypeScreenScheme']);
      const id = scheme ? idStr(scheme['id']) : null;
      if (!scheme || id === null) continue;
      const rec = itssById.get(id) ?? { id, name: str(scheme['name']) ?? '', projectIds: [] };
      for (const p of asArr(row?.['projectIds'])) {
        const pid = idStr(p);
        if (pid !== null && !rec.projectIds.includes(pid)) rec.projectIds.push(pid);
      }
      itssById.set(id, rec);
    }
  }
  for (const [id, name] of namesFromScreenSchemes(rawSchemes)) {
    if (!itssById.has(id)) itssById.set(id, { id, name, projectIds: [] });
  }

  // Every issue type screen scheme a project uses is in itssById, so the mapping read for those ids links each screen
  // scheme to every project-bearing scheme that uses it, whatever the nested page held.
  const mapped = await mappingOf(ctx, [...itssById.keys()]);
  if ('refused' in mapped) {
    // only the nested lists are left: a screen scheme whose nested list is complete lost nothing; one that is not is a gap
    for (const r of rawSchemes) {
      const cut = nestedShortfall(r);
      if (cut === null) continue;
      const left = cut.missing === null ? 'some' : `${cut.missing}`;
      ctx.warn(
        `screens: ${mapped.refused} on ${MAPPING_PATH}; ${left} of the issue type screen schemes using screen scheme ${cut.id} (${cut.name}) were not listed, so projects that reach it only through them are missing from screen reports`,
      );
    }
  } else {
    for (const s of schemes) {
      for (const itssId of mapped.bySchemeId.get(s.id) ?? []) if (!s.issueTypeScreenSchemeIds.includes(itssId)) s.issueTypeScreenSchemeIds.push(itssId);
    }
  }
  return { screens, schemes, itss: [...itssById.values()] };
}

const ITSS_PER_MAPPING_CALL = 50;
const MAPPING_PATH = '/rest/api/3/issuetypescreenscheme/mapping';

/**
 * GET /rest/api/3/issuetypescreenscheme/mapping for the given issue type screen schemes (50 ids per call, paged):
 * screen scheme id -> the ids of the issue type screen schemes that map a work type (or `default`) to it. `refused`
 * (the status, logged) when Jira answers 400/403/404; any other error propagates and fails the stage.
 */
async function mappingOf(ctx: StageContext, itssIds: readonly string[]): Promise<{ bySchemeId: Map<string, string[]> } | { refused: number }> {
  const bySchemeId = new Map<string, string[]>();
  for (const batch of chunks(itssIds, ITSS_PER_MAPPING_CALL)) {
    const path = `${MAPPING_PATH}${query({ issueTypeScreenSchemeId: batch })}`;
    let rows: unknown[];
    try {
      rows = await collect(pageOffset<unknown>(ctx.fetch, path, PAGE, fetchOpts(ctx)));
    } catch (e) {
      if (isItemMissOrForbidden(e)) {
        ctx.log(`screens: ${e.status} on ${MAPPING_PATH}; screen scheme links are taken from the screen scheme list only`);
        return { refused: e.status };
      }
      throw e;
    }
    for (const raw of rows) {
      const row = asObj(raw);
      const itssId = idStr(row?.['issueTypeScreenSchemeId']);
      const schemeId = idStr(row?.['screenSchemeId']);
      if (itssId === null || schemeId === null) continue;
      const ids = bySchemeId.get(schemeId) ?? [];
      if (!ids.includes(itssId)) ids.push(itssId);
      bySchemeId.set(schemeId, ids);
    }
  }
  return { bySchemeId };
}

/**
 * A screen scheme whose nested issueTypeScreenSchemes page is not the whole list (isLast false, or a total above the
 * values sent): its id, name and how many were left out (null when Jira gave no total). Null when the list is complete.
 */
function nestedShortfall(raw: unknown): { id: string; name: string; missing: number | null } | null {
  const o = asObj(raw);
  const id = o ? idStr(o['id']) : null;
  const nested = asObj(o?.['issueTypeScreenSchemes']);
  if (!o || id === null || !nested) return null;
  const sent = asArr(nested['values']).length;
  const total = num(nested['total']);
  const short = (total !== null && total > sent) || nested['isLast'] === false;
  if (!short) return null;
  return { id, name: str(o['name']) ?? '', missing: total !== null && total > sent ? total - sent : null };
}

export const screensStage: StageRunner = {
  stage: 'screens',
  needs: ['projects', 'fields'],
  async run(ctx) {
    const fields = await ctx.read('fields');
    const start = cursorIndex(ctx.cursor);
    let uses: ScreenFieldUse[] = ctx.cursor === null ? [] : await ctx.read('screenFieldUses');
    const added: ScreenFieldUse[] = [];
    const useKey = (u: ScreenFieldUse) => `${u.fieldId}|${u.screenId}`;

    // the stage's very first call answering 401/403 on a fresh run means screens are not readable at all: skip the stage
    let called = false;
    const skipStage = async (e: JiraHttpError): Promise<{ done: true; count: 0 }> => {
      ctx.warn(skipReason('screens', e, 'the app may not read screens on this site'));
      for (const key of ['screens', 'screenFieldUses', 'screenSchemes', 'issueTypeScreenSchemes'] as const) await ctx.write(key, []);
      return { done: true, count: 0 };
    };

    for (let i = start; i < fields.length; i++) {
      const field = fields[i];
      if (!field) continue;
      // Jira's field/search screensCount (fields stage) of exactly 0: the field is on no screen, so its screens call
      // would answer an empty list (screensCount equalled the /field/{id}/screens total for all 70 custom fields of the
      // test site, 55 of them 0: a read-only probe on the test site, 21 Dec 2026). An unknown count (null: not expanded,
      // or a field the search did not list) is still read. A skipped field gets no warning: its screens are read, and
      // there are none.
      if (field.screensCount === 0) continue;
      try {
        added.push(...(await screensOfField(ctx, field.id)));
      } catch (e) {
        if (!called && ctx.cursor === null && isSkipStatus(e) && e.status !== 404) return skipStage(e);
        throw e;
      }
      called = true;
      if (ctx.outOfTime()) {
        uses = mergeByKey(uses, added, useKey);
        await ctx.write('screenFieldUses', uses);
        return { done: false, cursor: String(i + 1), count: uses.length };
      }
    }
    uses = mergeByKey(uses, added, useKey);
    await ctx.write('screenFieldUses', uses);

    const projects = await ctx.read('projects');
    let site: Awaited<ReturnType<typeof siteWide>>;
    try {
      site = await siteWide(
        ctx,
        projects.map((p) => p.id),
      );
    } catch (e) {
      // every field was on no screen, so the screens list is the stage's first call
      if (!called && ctx.cursor === null && isSkipStatus(e) && e.status !== 404) return skipStage(e);
      throw e;
    }
    const { screens, schemes, itss } = site;
    await ctx.write('screens', screens);
    await ctx.write('screenSchemes', schemes);
    await ctx.write('issueTypeScreenSchemes', itss);
    return { done: true, count: screens.length };
  },
};
