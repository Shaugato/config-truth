// Stage `fields`. Calls GET /rest/api/3/field/search?type=custom&expand=... (paged, 50 per page) for the custom fields
// and, once the listing is complete, GET /rest/api/3/field (one array) for clause names and the system fields.
// Writes `fields`, `systemFields`. Cursor: `<seq>:<startAt of the next search page>`; a checkpoint writes the fields
// read so far (clause names empty), merged by id on resume, and the final invocation fills every field's clause names.
// field/search is ordered by name (it cannot order by id), so a field trashed, renamed or created between invocations
// shifts the fields after it. A resume therefore takes its first page from a little before startAt, and only from a
// field already stored (pageFromCursor's anchor), and the final invocation checks the result by id:
//   - a custom field GET /field lists that the search did not return, and a field stored by an earlier invocation that
//     neither this invocation's pages nor GET /field list, are looked up with GET /field/search?type=custom&id=...
//     (50 ids a call, same expansions). GET /field leaves out fields used in no project the app can browse (the test site:
//     Design, Vulnerability), so its silence alone does not mean a field is gone;
//   - a stored field the lookup does not return is trashed or deleted: dropped (logged);
//   - a listed field the lookup does not return either is recorded from the list alone, with a warning, since its lock
//     state and counts are unknown (isLocked false, counts and searcherKey null);
//   - when the search's total is larger than the fields it confirmed, some were missed: a warning says so.
// A field's description is stored with every account-id or email shaped part replaced by `(user)` (descriptionOf).
import { jiraJson, pageOffset, query } from '../jira/fetch';
import type { FieldRec, SystemFieldRec } from '../model/types';
import { replaceAccountIdsAndEmails } from './jql-redact';
import type { StageContext, StageRunner } from './stage';
import { asArr, asObj, bool, chunks, collectItem, fetchOpts, isCustomFieldId, mergeByKey, num, pageFromCursor, seqCursor, str } from './shared';

const PAGE = 50;
/** how far before the checkpoint's startAt a resume starts reading (doubled while the page found there was not read) */
const RESUME_BACKOFF = 10;
const EXPAND = 'searcherKey,screensCount,contextsCount,isLocked,lastUsed';
const SEARCH_PATH = `/rest/api/3/field/search${query({ type: 'custom', expand: EXPAND })}`;
/** field/search filtered to these custom field ids (Jira ignores the filter for an id that is not a custom field's). */
export function searchByIdPath(ids: readonly string[]): string {
  return `/rest/api/3/field/search${query({ type: 'custom', id: ids, expand: EXPAND })}`;
}
/** ids per by-id lookup: one page of 50 */
const LOOKUP_CHUNK = 50;

interface FieldListEntry {
  id: string;
  name: string;
  custom: boolean;
  clauseNames: string[];
  schema: Record<string, unknown> | null;
}

function parseFieldListEntry(raw: unknown): FieldListEntry | null {
  const o = asObj(raw);
  const id = o ? str(o['id']) : null;
  if (!o || id === null) return null;
  const clauseNames = asArr(o['clauseNames']).flatMap((c) => (typeof c === 'string' ? [c] : []));
  return { id, name: str(o['name']) ?? '', custom: bool(o['custom']) || isCustomFieldId(id), clauseNames, schema: asObj(o['schema']) };
}

/** A field's description as stored: as Jira sends it, with every account-id or email shaped part replaced by `(user)`. */
export function descriptionOf(raw: unknown): string | null {
  const text = str(raw);
  return text === null ? null : replaceAccountIdsAndEmails(text);
}

export function parseSearchedField(raw: unknown, clauseNames: readonly string[]): FieldRec | null {
  const o = asObj(raw);
  const id = o ? str(o['id']) : null;
  if (!o || id === null) return null;
  const schema = asObj(o['schema']);
  const lastUsed = asObj(o['lastUsed']);
  return {
    id,
    name: str(o['name']) ?? '',
    typeKey: schema ? str(schema['custom']) : null,
    schemaType: schema ? str(schema['type']) : null,
    schemaItems: schema ? str(schema['items']) : null,
    searcherKey: str(o['searcherKey']),
    isLocked: bool(o['isLocked']),
    lastUsedType: lastUsed ? str(lastUsed['type']) : null,
    lastUsedAt: lastUsed ? str(lastUsed['value']) : null,
    screensCount: num(o['screensCount']),
    contextsCount: num(o['contextsCount']),
    // shown on the Field page; an account id or email in it (an owner contact) becomes "(user)" (no personal data)
    description: descriptionOf(o['description']),
    clauseNames: [...clauseNames],
  };
}

/** A custom field that GET /rest/api/3/field lists but the search did not: recorded with what the list knows. */
function fieldFromListOnly(e: FieldListEntry): FieldRec {
  return {
    id: e.id,
    name: e.name,
    typeKey: e.schema ? str(e.schema['custom']) : null,
    schemaType: e.schema ? str(e.schema['type']) : null,
    schemaItems: e.schema ? str(e.schema['items']) : null,
    searcherKey: null,
    isLocked: false,
    lastUsedType: null,
    lastUsedAt: null,
    screensCount: null,
    contextsCount: null,
    description: null,
    clauseNames: [...e.clauseNames],
  };
}

/** The fields field/search returns for these custom field ids; a 400/404 on a lookup is a warning and an empty result. */
async function lookUpByIds(ctx: StageContext, ids: readonly string[]): Promise<{ found: Map<string, FieldRec>; failed: Set<string> }> {
  const found = new Map<string, FieldRec>();
  const failed = new Set<string>();
  for (const chunk of chunks(ids, LOOKUP_CHUNK)) {
    const wanted = new Set(chunk);
    let ok = true;
    const values = await collectItem<unknown>(ctx, pageOffset<unknown>(ctx.fetch, searchByIdPath(chunk), PAGE, fetchOpts(ctx)), (e) => {
      ok = false;
      return `fields: ${e.status} on ${e.path}; ${chunk.length} custom field${chunk.length === 1 ? '' : 's'} could not be looked up by id`;
    });
    if (!ok) for (const id of chunk) failed.add(id);
    for (const raw of values) {
      const rec = parseSearchedField(raw, []);
      if (rec && wanted.has(rec.id)) found.set(rec.id, rec);
    }
  }
  return { found, failed };
}

export const fieldsStage: StageRunner = {
  stage: 'fields',
  needs: [],
  async run(ctx) {
    const existing: FieldRec[] = ctx.cursor === null ? [] : await ctx.read('fields');
    const stored = new Set(existing.map((f) => f.id));
    const added: FieldRec[] = [];
    const page = await pageFromCursor<unknown>(
      ctx,
      'fields',
      SEARCH_PATH,
      PAGE,
      'the app may not read custom fields on this site',
      (values) => {
        for (const raw of values) {
          const rec = parseSearchedField(raw, []);
          if (rec) added.push(rec);
        }
      },
      { backoff: RESUME_BACKOFF, wasRead: (raw) => stored.has(str(asObj(raw)?.['id']) ?? '') },
    );
    if (page.skipped) {
      await ctx.write('fields', []);
      await ctx.write('systemFields', []);
      return { done: true, count: 0 };
    }
    const merged = mergeByKey(existing, added, (f) => f.id);
    if (page.nextStartAt !== null) {
      await ctx.write('fields', merged);
      return { done: false, cursor: seqCursor(ctx.cursor, String(page.nextStartAt)), count: merged.length };
    }

    const listed = asArr(await jiraJson<unknown>(ctx.fetch, '/rest/api/3/field', {}, fetchOpts(ctx)));
    const entries = new Map<string, FieldListEntry>();
    const systemFields: SystemFieldRec[] = [];
    for (const raw of listed) {
      const e = parseFieldListEntry(raw);
      if (!e) continue;
      entries.set(e.id, e);
      if (!e.custom) systemFields.push({ id: e.id, name: e.name, clauseNames: e.clauseNames });
    }

    // what to confirm by id: listed fields the search missed, and earlier-read fields nothing in this invocation lists
    const searchedNow = new Set(added.map((f) => f.id));
    const have = new Set(merged.map((f) => f.id));
    const listedMissing = [...entries.values()].filter((e) => e.custom && !have.has(e.id)).map((e) => e.id);
    const unconfirmed = new Set(merged.filter((f) => !searchedNow.has(f.id) && !entries.has(f.id)).map((f) => f.id));
    // only customfield_<n> ids go in the id filter: Jira drops the filter for any other id and lists every field
    const toLookUp = [...listedMissing, ...unconfirmed].filter(isCustomFieldId);
    const lookup = toLookUp.length === 0 ? { found: new Map<string, FieldRec>(), failed: new Set<string>() } : await lookUpByIds(ctx, toLookUp);

    const fields: FieldRec[] = [];
    for (const f of merged) {
      const again = lookup.found.get(f.id);
      if (unconfirmed.has(f.id) && isCustomFieldId(f.id) && !again && !lookup.failed.has(f.id)) {
        ctx.log(`fields: ${f.id} (${f.name}) was read before the checkpoint but Jira no longer lists it (trashed or deleted since); left out`);
        continue;
      }
      fields.push(again ?? f);
    }
    const listOnly: string[] = [];
    for (const id of listedMissing) {
      const again = lookup.found.get(id);
      if (again) {
        ctx.log(`fields: ${id} (${again.name}) was not in the field/search pages read; read by id`);
        fields.push(again);
        continue;
      }
      const e = entries.get(id);
      if (!e) continue;
      fields.push(fieldFromListOnly(e));
      listOnly.push(e.name === '' ? id : `${e.name} (${id})`);
    }
    for (const f of fields) f.clauseNames = [...(entries.get(f.id)?.clauseNames ?? [])];

    if (listOnly.length > 0) {
      const n = listOnly.length;
      ctx.warn(
        `fields: ${n} custom field${n === 1 ? ' is' : 's are'} listed by GET /rest/api/3/field but not returned by field/search: ${listOnly.slice(0, 3).join(', ')}${n > 3 ? `, and ${n - 3} more` : ''}; recorded without ${n === 1 ? 'its' : 'their'} lock state, screen and context counts, so whether Jira locks ${n === 1 ? 'it' : 'them'} is unknown`,
      );
    }
    const confirmed = fields.length - listOnly.length;
    if (page.total !== null && page.total > confirmed) {
      const missed = page.total - confirmed;
      ctx.warn(`fields: field/search counts ${page.total} custom fields but the crawl read ${confirmed}; fields changed while it ran, so ${missed} may be missing; run a new crawl`);
    }

    await ctx.write('fields', fields);
    await ctx.write('systemFields', systemFields);
    return { done: true, count: fields.length };
  },
};
