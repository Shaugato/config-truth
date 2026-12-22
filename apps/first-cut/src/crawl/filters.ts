// Stage `filters`. Calls GET /rest/api/3/filter/search?expand=jql,sharePermissions,subscriptions,favouritedCount
// &overrideSharePermissions=true&orderBy=id (paged, 100 per page). The filter's owner is neither asked for nor stored:
// the app stores no personal data, so no account id, user name or email goes into the snapshot. Each filter's JQL goes
// through jql-redact.ts before it is stored (user values become "(user)": an account id, email or display name in a
// saved query is personal data) and then jql-refs.ts. Writes `filters`, `jqlFieldRefs`; a filter's sharedProjectIds come from its project and projectRole shares. The search is ordered by id
// (orderBy=id), so filters created during the crawl come last and the filters already read are a prefix of the list.
// Cursor: `<seq>:<startAt of the next page>`; on resume the pages already read stay in the store, the first page is
// taken from a little before startAt and only from a filter already stored (pageFromCursor's anchor), so a filter
// deleted since the checkpoint cannot shift an unread one in front of startAt. Within an invocation each next page
// starts at the last filter of the page before and is taken only when that filter was read (pageFromCursor's anchor
// again), so a filter deleted from a page already read cannot move the next unread one onto that page. The records of
// a re-read filter replace their earlier copies (filters by id, refs by source filter). A filter deleted after it was
// read stays.
// Saved-filter clauses (`filter = 10052`, `savedFilter in (...)`, ...) are followed once every filter is read (the
// invocation that reads the last page): each filter also gets the rows of the filters it includes, transitively,
// written `filter = 10052 -> Severity` (filter-inclusions.ts); a clause naming a filter that was not read is a warning.
// A custom field GET /rest/api/3/field does not list for the app (used only in projects it cannot browse) is matched by
// its display name (jql-refs.ts displayNameClauses); the rows so matched are logged.
import { query } from '../jira/fetch';
import type { FilterRec, JqlFieldRef } from '../model/types';
import { inheritedFilterRefs, isInheritedRef } from './filter-inclusions';
import { displayNameClauses, findJqlFieldRefsWith, jqlRefIndex } from './jql-refs';
import { NO_USER_FIELDS, jqlUserFieldsOf, redactJqlUsers } from './jql-redact';
import type { JqlUserFields } from './jql-redact';
import type { JqlNamedField, JqlRefIndex } from './jql-refs';
import type { StageContext, StageRunner } from './stage';
import { asArr, asObj, idStr, mergeByKey, num, pageFromCursor, seqCursor, str } from './shared';

const PAGE = 100;
/** how far before the checkpoint's startAt a resume starts reading (doubled while the page found there was not read) */
const RESUME_BACKOFF = 10;
const PATH = `/rest/api/3/filter/search${query({ expand: 'jql,sharePermissions,subscriptions,favouritedCount', overrideSharePermissions: true, orderBy: 'id' })}`;

/**
 * `subscriptions` as filter/search sends it (a plain array of {id,user?,group?}) or as GET /filter/{id} sends it
 * ({size, items}); either way the count of subscriptions.
 */
export function subscriptionCountOf(v: unknown): number {
  if (Array.isArray(v)) return v.length;
  const o = asObj(v);
  if (!o) return 0;
  return num(o['size']) ?? asArr(o['items']).length;
}

/** The project ids a filter is shared with: sharePermissions of type project or projectRole, each naming project.id. */
export function sharedProjectIdsOf(sharePermissions: unknown): string[] {
  const ids: string[] = [];
  for (const p of asArr(sharePermissions)) {
    const share = asObj(p);
    const type = str(share?.['type']);
    if (type !== 'project' && type !== 'projectRole') continue;
    const pid = idStr(asObj(share?.['project'])?.['id']);
    if (pid !== null && !ids.includes(pid)) ids.push(pid);
  }
  return ids;
}

/**
 * A filter as stored. Its JQL goes through redactJqlUsers (`users`: the custom user fields; without it only the system
 * user clauses and id or email shaped values are replaced), so no account id, email or display name is kept.
 */
export function parseFilter(raw: unknown, users: JqlUserFields = NO_USER_FIELDS): FilterRec | null {
  const o = asObj(raw);
  const id = o ? idStr(o['id']) : null;
  if (!o || id === null) return null;
  const shareKinds = [...new Set(asArr(o['sharePermissions']).flatMap((p) => {
    const t = str(asObj(p)?.['type']);
    return t === null ? [] : [t];
  }))];
  return {
    id,
    name: str(o['name']) ?? '',
    jql: redactJqlUsers(str(o['jql']) ?? '', users),
    sharing: shareKinds.length === 0 ? 'private' : shareKinds.join(','),
    sharedProjectIds: sharedProjectIdsOf(o['sharePermissions']),
    favouritedCount: num(o['favouritedCount']) ?? 0,
    subscriptionCount: subscriptionCountOf(o['subscriptions']),
  };
}

/** A filter's rows; `index` is built once per invocation from the fields (jqlRefIndex), not once per filter. */
function refsOfFilter(f: FilterRec, index: JqlRefIndex): JqlFieldRef[] {
  if (f.jql === '') return [];
  return findJqlFieldRefsWith(f.jql, index).map((ref) => ({
    sourceKind: 'filter' as const,
    sourceId: f.id,
    subId: null,
    fieldId: ref.fieldId,
    form: ref.form,
    asWritten: ref.asWritten,
    place: ref.place,
  }));
}

/**
 * Logs the by-name rows that rest on a field's display name because GET /rest/api/3/field gave the app no clause names
 * for it (displayNameClauses): which fields, and how many rows.
 */
export function logDisplayNameRefs(ctx: Pick<StageContext, 'log'>, stage: string, refs: readonly JqlFieldRef[], fields: readonly JqlNamedField[], systemFields: readonly JqlNamedField[]): void {
  const byName = displayNameClauses(fields, systemFields);
  if (byName.size === 0) return;
  const counts = new Map<string, number>();
  for (const r of refs) if (r.form === 'NAME' && byName.has(r.fieldId)) counts.set(r.fieldId, (counts.get(r.fieldId) ?? 0) + 1);
  if (counts.size === 0) return;
  const names = new Map(fields.map((f) => [f.id, f.name]));
  const list = [...counts].map(([id, n]) => `${names.get(id) ?? id} (${id}): ${n}`).join(', ');
  ctx.log(`${stage}: JQL names fields that GET /rest/api/3/field does not list for the app, matched by display name: ${list}`);
}

export const filtersStage: StageRunner = {
  stage: 'filters',
  needs: ['fields'],
  async run(ctx) {
    const resuming = ctx.cursor !== null;
    const existing: FilterRec[] = resuming ? await ctx.read('filters') : [];
    const existingRefs: JqlFieldRef[] = resuming ? await ctx.read('jqlFieldRefs') : [];
    const added: FilterRec[] = [];
    const seen = new Set<string>();
    const stored = new Set(existing.map((f) => f.id));
    const fields = await ctx.read('fields');
    const systemFields = await ctx.read('systemFields');
    const users = jqlUserFieldsOf(fields, systemFields);
    const page = await pageFromCursor<unknown>(
      ctx,
      'filters',
      PATH,
      PAGE,
      'the app may not search filters on this site',
      (values) => {
        for (const r of values) {
          const f = parseFilter(r, users);
          if (!f || seen.has(f.id)) continue;
          seen.add(f.id);
          added.push(f);
        }
      },
      { backoff: RESUME_BACKOFF, idOf: (r) => idStr(asObj(r)?.['id']), stored },
    );
    if (page.skipped) {
      await ctx.write('filters', []);
      await ctx.write('jqlFieldRefs', []);
      return { done: true, count: 0 };
    }

    const filters = mergeByKey(existing, added, (f) => f.id);
    // inherited rows are recomputed from the direct ones once every filter is read
    const kept = existingRefs.filter((r) => !isInheritedRef(r) && (r.sourceKind !== 'filter' || !seen.has(r.sourceId)));
    const index = jqlRefIndex(fields, systemFields);
    const fresh = added.flatMap((f) => refsOfFilter(f, index));
    logDisplayNameRefs(ctx, 'filters', fresh, fields, systemFields);
    const direct = [...kept, ...fresh];
    const inherited = page.nextStartAt === null ? inheritedFilterRefs(filters, direct, { warn: (t) => ctx.warn(t), log: (t) => ctx.log(t) }) : [];
    await ctx.write('filters', filters);
    await ctx.write('jqlFieldRefs', [...direct, ...inherited]);
    return page.nextStartAt === null ? { done: true, count: filters.length } : { done: false, cursor: seqCursor(ctx.cursor, String(page.nextStartAt)), count: filters.length };
  },
};
