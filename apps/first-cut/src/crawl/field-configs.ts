// Stage `fieldConfigs`. First decides the field model (docs/field-schemes.md 4.4), from the fieldSchemes stage's outcome
// where the consumer hands it over (ctx.stages, read with fieldModelOf): done means the site runs Jira's field schemes;
// skipped on a 404 means it does not. A fieldSchemes stage that did not finish but keeps the line
// FIELD_SCHEMES_SEEN_WARNING_START (src/impact/schemes-site.ts: Jira listed at least one field scheme before it
// stopped) also means field schemes, with no probe. Otherwise (that stage failed or was refused, or no outcome is at
// hand) it probes GET /rest/api/3/config/fieldschemes?maxResults=1 (header X-ExperimentalApi: opt-in): a 200 that
// lists a scheme means field schemes. The fieldSchemes stage's `fieldSchemes: not used on this site; ...` warning (the
// list answered with no scheme), and a probe that answers 200 with no scheme, mean the legacy reads decide: a site on
// field schemes always has its default scheme. A 4xx on the probe (401/403/404 as the spec says, and also 400, 405 or
// 410 from an experimental endpoint) is logged and the legacy reads decide, so an odd answer from the probe never
// costs the field configurations. A 5xx or 429 after its retries says nothing about the model, so the stage fails
// rather than read the legacy configurations, which on a field-schemes site answer 200 with data Jira does not apply
// there (docs/field-schemes.md 1.2). On a field-schemes site the stage writes its arrays empty (the legacy reads do not describe what
// Jira applies there: docs/field-schemes.md 1.2), warns `fieldConfigs: not used on this site; ...` (SKIP_MODEL_MARKER,
// shown as skipped) and reads nothing else. The warning says only what the app knows on every such site: field schemes
// replace field configurations. It makes no claim about what the legacy reads would answer, since none is made.
// Otherwise it calls GET /rest/api/3/fieldconfiguration (paged; 401/403/404 on a fresh run skips the stage); per configuration
// GET /rest/api/3/fieldconfiguration/{id}/fields (paged; only hidden or required custom fields are kept); both with each
// page overlapping the one before (pageOffsetOverlapping), so an item deleted mid-list cannot move another out of reach; then
// GET /rest/api/3/fieldconfigurationscheme (paged, names), GET /rest/api/3/fieldconfigurationscheme/mapping (paged)
// and GET /rest/api/3/fieldconfigurationscheme/project?projectId=... (projects in batches of 50, paged).
// Writes `fieldConfigs`, `fieldConfigItems`, `fieldConfigSchemes`.
// Projects with no scheme use the default configuration: they are recorded under a synthetic scheme with id
// DEFAULT_SCHEME_ID so the reach of the default configuration is in the snapshot.
// Cursor: `<seq>:list:<id of the last configuration read>`. `fieldConfigs` holds the whole list from the first
// invocation on, and a resume goes on after that configuration in the stored list, found by id, without listing the
// configurations again: the list costs 1 point per page plus 1 per configuration of Jira's hourly app quota, which on
// every resume would add up (and would count toward the 10,000-point checkpoint, src/crawl/long-wait.ts). A
// configuration deleted since the list was read answers 404 on its fields and gets the usual warning; one made since
// is not read (as for one made after the list was read in one invocation). A cursor of the older form `<seq>:<id>` (a
// run checkpointed by an earlier version), or one whose configuration the stored list does not hold, lists the
// configurations again (those points do not count toward the checkpoint) and goes on after that configuration, found by
// id (never by its old index: a configuration deleted since the checkpoint would shift the next one under it); when it
// is gone, every configuration whose items are not stored yet is read (a configuration with no hidden or required
// custom field stores none, so it is read again), and items of configurations no longer listed are dropped. A cursor
// naming the last configuration means only the scheme calls remain.
import { JiraHttpError, JiraLongWaitError, collect, jiraJson, pageOffset, query } from '../jira/fetch';
import { fieldModelOf } from '../impact/field-model';
import { FIELD_SCHEMES_SEEN_WARNING_START } from '../impact/schemes-site';
import { FIELD_SCHEMES_UNUSED_PREFIX } from './field-schemes';
import type { FieldConfigItem, FieldConfigRec, FieldConfigSchemeRec, Stage, StageMeta } from '../model/types';
import type { StageContext, StageRunner } from './stage';
import {
  EXPERIMENTAL_API, SKIP_MODEL_MARKER, asArr, asObj, bool, chunks, collectFirstCall, collectItem, cursorParts, fetchOpts, idStr, isCustomFieldId, mergeByKey, pageOffsetOverlapping,
  seqCursor, str,
} from './shared';

const PAGE = 50;
/** The cursor tail of a checkpoint whose configuration list is stored (`fieldConfigs`): `list:<id>`. */
const LIST_TAIL = 'list:';
/**
 * Page size of a configuration's items: Jira's own cap there (a read-only probe on the test site, 22 Dec 2026: maxResults
 * 1000 answered maxResults 200). Every configuration lists nearly every field, and the endpoint takes no filter
 * (OpenAPI getFieldConfigurationItems: id, startAt, maxResults), so the items are most of a crawl's points of Jira's
 * hourly app quota on a field-configuration site; the largest page saves only the calls' own points.
 */
const FIELDS_PAGE = 200;
const PROJECTS_PER_CALL = 50;
export const DEFAULT_SCHEME_ID = 'default';
export const DEFAULT_SCHEME_NAME = 'No field configuration scheme (default field configuration)';
export const FIELD_SCHEMES_PROBE_PATH = '/rest/api/3/config/fieldschemes?maxResults=1';
export const NOT_USED_WARNING =
  `fieldConfigs: ${SKIP_MODEL_MARKER}; it runs Jira's field schemes (read by fieldSchemes), which replace field configurations, so the app does not read field configurations here`;

/**
 * True when the site runs field schemes: the fieldSchemes stage ended done, or stopped after Jira listed a scheme (its
 * FIELD_SCHEMES_SEEN_WARNING_START line), or (when its outcome does not tell) the field-schemes list answers 200 with at
 * least one scheme. False when that stage was skipped on a 404 or found no scheme, or the probe got a 4xx or listed no
 * scheme; the legacy reads then decide. A 5xx or 429 on the probe (after its retries), a network failure (no answer at
 * all) and a long wait (JiraLongWaitError: Jira's hourly app quota) propagate: none of them tells the model.
 */
async function usesFieldSchemes(ctx: StageContext): Promise<boolean> {
  const model = ctx.stages ? fieldModelOf({ stages: ctx.stages as Record<Stage, StageMeta> }) : 'unknown';
  if (model === 'fieldSchemes') return true;
  // Jira already listed a field scheme to the fieldSchemes stage, which then stopped: the site runs field schemes, and
  // the probe, on the same experimental API, would most likely get the error that stopped that stage
  const own = ctx.stages?.fieldSchemes;
  if (own !== undefined && own.status !== 'done' && own.warnings.some((w) => w.startsWith(FIELD_SCHEMES_SEEN_WARNING_START))) {
    ctx.log('fieldConfigs: the fieldSchemes stage stopped after Jira listed field schemes; this site runs field schemes');
    return true;
  }
  // checked before the model: fieldModelOf also reads this warning as 'fieldConfigurations', and the log says why
  if (ctx.stages?.fieldSchemes?.warnings.some((w) => w.startsWith(FIELD_SCHEMES_UNUSED_PREFIX))) {
    ctx.log('fieldConfigs: the fieldSchemes stage found no field scheme; reading the legacy field configurations');
    return false;
  }
  if (model === 'fieldConfigurations') {
    ctx.log('fieldConfigs: the fieldSchemes stage found field schemes off (404); reading the legacy field configurations');
    return false;
  }
  try {
    const body = await jiraJson<unknown>(ctx.fetch, FIELD_SCHEMES_PROBE_PATH, EXPERIMENTAL_API, fetchOpts(ctx));
    if (asArr(asObj(body)?.['values']).length > 0) return true;
    ctx.log(`fieldConfigs: ${FIELD_SCHEMES_PROBE_PATH} lists no field scheme; reading the legacy field configurations`);
    return false;
  } catch (e) {
    // Jira's hourly app quota says nothing about the model, and every later call would get it too: it ends the run. A
    // 5xx or 429 after the retries says nothing about the model either: the stage fails, as reading the legacy
    // configurations would store data Jira does not apply on a field-schemes site
    if (e instanceof JiraHttpError && !(e instanceof JiraLongWaitError) && e.status !== 429 && e.status < 500) {
      ctx.log(`fieldConfigs: ${e.status} on ${FIELD_SCHEMES_PROBE_PATH}; reading the legacy field configurations`);
      return false;
    }
    throw e;
  }
}

function parseConfig(raw: unknown): FieldConfigRec | null {
  const o = asObj(raw);
  const id = o ? idStr(o['id']) : null;
  if (!o || id === null) return null;
  return { id, name: str(o['name']) ?? '', isDefault: bool(o['isDefault']) };
}

async function itemsOfConfig(ctx: StageContext, configId: string): Promise<FieldConfigItem[]> {
  const path = `/rest/api/3/fieldconfiguration/${encodeURIComponent(configId)}/fields`;
  const rows = await collectItem<unknown>(
    ctx,
    // overlapping pages (pageOffsetOverlapping): a field taken off the configuration while it is read cannot move a
    // hidden or required field out of reach
    pageOffsetOverlapping<unknown>(ctx, 'fieldConfigs', path, FIELDS_PAGE, (raw) => str(asObj(raw)?.['id'])),
    (e: JiraHttpError) => `fieldConfigs: ${e.status} on ${path}; the fields of configuration ${configId} could not be read`,
  );
  const out: FieldConfigItem[] = [];
  for (const raw of rows) {
    const o = asObj(raw);
    const fieldId = o ? str(o['id']) : null;
    if (!o || fieldId === null || !isCustomFieldId(fieldId)) continue;
    const isHidden = bool(o['isHidden']);
    const isRequired = bool(o['isRequired']);
    if (!isHidden && !isRequired) continue;
    out.push({ configId, fieldId, isHidden, isRequired, renderer: str(o['renderer']) });
  }
  return out;
}

async function schemes(ctx: StageContext, projectIds: readonly string[], defaultConfigId: string | null): Promise<FieldConfigSchemeRec[]> {
  const o = fetchOpts(ctx);
  const byId = new Map<string, FieldConfigSchemeRec>();
  const get = (id: string, name: string | null): FieldConfigSchemeRec => {
    const rec = byId.get(id) ?? { id, name: name ?? '', projectIds: [], configIds: [] };
    if (name && !rec.name) rec.name = name;
    byId.set(id, rec);
    return rec;
  };

  for (const raw of await collect(pageOffset<unknown>(ctx.fetch, '/rest/api/3/fieldconfigurationscheme', PAGE, o))) {
    const s = asObj(raw);
    const id = s ? idStr(s['id']) : null;
    if (s && id !== null) get(id, str(s['name']));
  }
  for (const raw of await collect(pageOffset<unknown>(ctx.fetch, '/rest/api/3/fieldconfigurationscheme/mapping', PAGE, o))) {
    const m = asObj(raw);
    const schemeId = m ? idStr(m['fieldConfigurationSchemeId']) : null;
    const configId = m ? idStr(m['fieldConfigurationId']) : null;
    if (schemeId === null || configId === null) continue;
    const rec = get(schemeId, null);
    if (!rec.configIds.includes(configId)) rec.configIds.push(configId);
  }
  const unassigned: string[] = [];
  for (const batch of chunks(projectIds, PROJECTS_PER_CALL)) {
    const path = `/rest/api/3/fieldconfigurationscheme/project${query({ projectId: batch })}`;
    for (const raw of await collect(pageOffset<unknown>(ctx.fetch, path, PAGE, o))) {
      const row = asObj(raw);
      const scheme = asObj(row?.['fieldConfigurationScheme']);
      const pids = asArr(row?.['projectIds']).flatMap((p) => {
        const id = idStr(p);
        return id === null ? [] : [id];
      });
      const schemeId = scheme ? idStr(scheme['id']) : null;
      if (!scheme || schemeId === null) {
        unassigned.push(...pids);
        continue;
      }
      const rec = get(schemeId, str(scheme['name']));
      for (const pid of pids) if (!rec.projectIds.includes(pid)) rec.projectIds.push(pid);
    }
  }
  if (unassigned.length > 0) {
    byId.set(DEFAULT_SCHEME_ID, {
      id: DEFAULT_SCHEME_ID,
      name: DEFAULT_SCHEME_NAME,
      projectIds: [...new Set(unassigned)],
      configIds: defaultConfigId === null ? [] : [defaultConfigId],
    });
  }
  return [...byId.values()];
}

export const fieldConfigsStage: StageRunner = {
  stage: 'fieldConfigs',
  needs: ['projects'],
  async run(ctx) {
    if (ctx.cursor === null && (await usesFieldSchemes(ctx))) {
      for (const key of ['fieldConfigs', 'fieldConfigItems', 'fieldConfigSchemes'] as const) await ctx.write(key, []);
      ctx.warn(NOT_USED_WARNING);
      return { done: true, count: 0 };
    }
    const tail = cursorParts(ctx.cursor).tail;
    const fromList = tail !== null && tail.startsWith(LIST_TAIL) ? tail.slice(LIST_TAIL.length) : null;
    let configs: FieldConfigRec[] | null = null;
    let items: FieldConfigItem[] = [];
    let todo: FieldConfigRec[] = [];
    if (fromList !== null) {
      // a resume from the list stored at the first invocation: nothing is listed again
      const storedList = await ctx.read('fieldConfigs');
      const at = storedList.findIndex((c) => c.id === fromList);
      if (at >= 0) {
        configs = storedList;
        items = await ctx.read('fieldConfigItems');
        todo = storedList.slice(at + 1);
        ctx.log(`fieldConfigs: going on from the configuration list stored at the first invocation: ${todo.length} of ${storedList.length} configurations left`);
      } else {
        ctx.log(`fieldConfigs: the stored configuration list does not hold the checkpoint's configuration ${fromList}; listing the configurations again`);
      }
    }
    if (configs === null) {
      const rawConfigs = await collectFirstCall<unknown>(
        ctx,
        'fieldConfigs',
        pageOffsetOverlapping<unknown>(ctx, 'fieldConfigs', '/rest/api/3/fieldconfiguration', PAGE, (raw) => idStr(asObj(raw)?.['id'])),
        'the app may not read field configurations on this site',
      );
      if (rawConfigs === null) {
        for (const key of ['fieldConfigs', 'fieldConfigItems', 'fieldConfigSchemes'] as const) await ctx.write(key, []);
        return { done: true, count: 0 };
      }
      const listedConfigs = rawConfigs.flatMap((r) => {
        const c = parseConfig(r);
        return c ? [c] : [];
      });
      configs = listedConfigs;
      await ctx.write('fieldConfigs', listedConfigs);
      // the list is read: only the configurations' own reads count toward the points checkpoint
      ctx.startPointsCount?.();

      const listed = new Set(listedConfigs.map((c) => c.id));
      const stored: FieldConfigItem[] = ctx.cursor === null ? [] : await ctx.read('fieldConfigItems');
      items = stored.filter((it) => listed.has(it.configId));
      todo = listedConfigs;
      if (ctx.cursor !== null) {
        const lastId = fromList ?? tail;
        const at = listedConfigs.findIndex((c) => c.id === lastId);
        if (at >= 0) todo = listedConfigs.slice(at + 1);
        else {
          const read = new Set(items.map((it) => it.configId));
          todo = listedConfigs.filter((c) => !read.has(c.id));
          ctx.log(`fieldConfigs: the checkpoint's configuration ${lastId ?? '(none)'} is not listed now; reading every configuration with no stored items`);
        }
      }
    }
    const added: FieldConfigItem[] = [];
    const itemKey = (it: FieldConfigItem) => `${it.configId}|${it.fieldId}`;
    for (const config of todo) {
      added.push(...(await itemsOfConfig(ctx, config.id)));
      if (ctx.outOfTime()) {
        items = mergeByKey(items, added, itemKey);
        await ctx.write('fieldConfigItems', items);
        return { done: false, cursor: seqCursor(ctx.cursor, `${LIST_TAIL}${config.id}`), count: configs.length };
      }
    }
    items = mergeByKey(items, added, itemKey);
    await ctx.write('fieldConfigItems', items);

    const projects = await ctx.read('projects');
    const defaultConfigId = configs.find((c) => c.isDefault)?.id ?? null;
    await ctx.write(
      'fieldConfigSchemes',
      await schemes(
        ctx,
        projects.map((p) => p.id),
        defaultConfigId,
      ),
    );
    return { done: true, count: configs.length };
  },
};
