// Stage `contexts`. Per custom field: GET /rest/api/3/field/{id}/context (paged), then /context/projectmapping for the
// non-global contexts and /context/issuetypemapping for the contexts that are not "any issue type" (both paged, context
// ids in batches of CONTEXT_IDS_PER_CALL, skipped when no context needs them). Writes `contexts`. Checkpoints with the
// field index as cursor.
import { JiraHttpError, pageOffset, query } from '../jira/fetch';
import type { ContextRec } from '../model/types';
import type { StageContext, StageRunner } from './stage';
import { asObj, bool, chunks, collectItem, cursorIndex, fetchOpts, idStr, isSkipStatus, mergeByKey, skipReason, str } from './shared';

const PAGE = 50;
/**
 * Context ids per mapping call. Jira refuses more than 100 contextId parameters on projectmapping (400 "The number of
 * contextId parameters can't be more than 100.") and answers 414 to a URL of about 600 ids on both mapping endpoints
 * (a read-only probe on the test site, 21 Dec 2026); 50 matches the crawl's other id-batched reads.
 */
export const CONTEXT_IDS_PER_CALL = 50;

function contextKey(c: ContextRec): string {
  return `${c.fieldId}|${c.id}`;
}

async function contextsOfField(ctx: StageContext, fieldId: string): Promise<ContextRec[]> {
  const base = `/rest/api/3/field/${encodeURIComponent(fieldId)}/context`;
  const warn = (what: string) => (e: JiraHttpError) => `contexts: ${e.status} on ${what} of ${fieldId}; its contexts could not be read`;
  const rawContexts = await collectItem<unknown>(ctx, pageOffset<unknown>(ctx.fetch, base, PAGE, fetchOpts(ctx)), warn('the context list'));

  const out: ContextRec[] = [];
  for (const raw of rawContexts) {
    const o = asObj(raw);
    const id = o ? idStr(o['id']) : null;
    if (!o || id === null) continue;
    out.push({
      fieldId,
      id,
      name: str(o['name']) ?? '',
      isGlobalContext: bool(o['isGlobalContext']),
      isAnyIssueType: bool(o['isAnyIssueType']),
      projectIds: [],
      issueTypeIds: [],
    });
  }

  const byId = new Map(out.map((c) => [c.id, c]));
  const projectScoped = out.filter((c) => !c.isGlobalContext).map((c) => c.id);
  for (const batch of chunks(projectScoped, CONTEXT_IDS_PER_CALL)) {
    const path = `${base}/projectmapping${query({ contextId: batch })}`;
    const rows = await collectItem<unknown>(ctx, pageOffset<unknown>(ctx.fetch, path, PAGE, fetchOpts(ctx)), warn('the project mapping'));
    for (const raw of rows) {
      const o = asObj(raw);
      const contextId = o ? idStr(o['contextId']) : null;
      const projectId = o ? idStr(o['projectId']) : null;
      const c = contextId !== null ? byId.get(contextId) : undefined;
      if (c && projectId !== null && !c.projectIds.includes(projectId)) c.projectIds.push(projectId);
    }
  }
  const typeScoped = out.filter((c) => !c.isAnyIssueType).map((c) => c.id);
  for (const batch of chunks(typeScoped, CONTEXT_IDS_PER_CALL)) {
    const path = `${base}/issuetypemapping${query({ contextId: batch })}`;
    const rows = await collectItem<unknown>(ctx, pageOffset<unknown>(ctx.fetch, path, PAGE, fetchOpts(ctx)), warn('the issue type mapping'));
    for (const raw of rows) {
      const o = asObj(raw);
      const contextId = o ? idStr(o['contextId']) : null;
      const issueTypeId = o ? idStr(o['issueTypeId']) : null;
      const c = contextId !== null ? byId.get(contextId) : undefined;
      if (c && issueTypeId !== null && !c.issueTypeIds.includes(issueTypeId)) c.issueTypeIds.push(issueTypeId);
    }
  }
  return out;
}

export const contextsStage: StageRunner = {
  stage: 'contexts',
  needs: ['fields'],
  async run(ctx) {
    const fields = await ctx.read('fields');
    const start = cursorIndex(ctx.cursor);
    let contexts: ContextRec[] = ctx.cursor === null ? [] : await ctx.read('contexts');
    const added: ContextRec[] = [];

    for (let i = start; i < fields.length; i++) {
      const field = fields[i];
      if (!field) continue;
      try {
        added.push(...(await contextsOfField(ctx, field.id)));
      } catch (e) {
        // the stage's very first call answering 401/403 means field configuration is not permitted at all
        if (i === start && ctx.cursor === null && isSkipStatus(e) && e.status !== 404) {
          ctx.warn(skipReason('contexts', e, 'the app may not read field contexts on this site'));
          await ctx.write('contexts', []);
          return { done: true, count: 0 };
        }
        throw e;
      }
      if (ctx.outOfTime() && i + 1 < fields.length) {
        contexts = mergeByKey(contexts, added, contextKey);
        await ctx.write('contexts', contexts);
        return { done: false, cursor: String(i + 1), count: contexts.length };
      }
    }
    contexts = mergeByKey(contexts, added, contextKey);
    await ctx.write('contexts', contexts);
    return { done: true, count: contexts.length };
  },
};
