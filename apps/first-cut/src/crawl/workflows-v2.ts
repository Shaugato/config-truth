// The workflows stage's primary path: GET /rest/api/3/workflows/search?expand=values.transitions (paged 50; top-level
// `statuses[]` collected across pages; this is the only search that returns team-managed workflows), per workflow
// GET /rest/api/3/workflow/{id}/projectUsages and GET /rest/api/3/workflow/{id}/workflowSchemes (cursor paged; a 404
// per workflow is a warning) only for a workflow with at least one rule naming a custom field, or with a transition
// screen that holds a custom field (or may: transition-screens.ts screensHoldingCustomFields); any other workflow is
// stored with projectIds and schemeIds empty and projectsRead false: no report reads them. For the system workflow
// "jira" so read, the projects on Jira's Default Workflow Scheme are added (default-workflow-scheme.ts: that scheme has
// no id, so the usage list may leave them out). Every workflow keeps the
// transitions that show a screen (transitionScreens, transition-screens.ts), from the search response itself. Then
// GET /rest/api/3/workflowscheme (paged) for scheme names when such a workflow is in a scheme. The per-workflow loop
// checkpoints when the budget runs out, naming the last workflow read (workflows.ts keeps the cursor and the partial
// arrays); a resume searches again from the start and reads only the workflows the store does not hold yet.
// Rules here are `{ruleKey, parameters}`; parameters are scanned by rule-scan.ts with root `parameters`.
// Writes nothing itself: workflows.ts writes what this returns.
import { JiraHttpError, collect, jiraJson, pageOffset, query } from '../jira/fetch';
import type { WorkflowRuleRef, WorkflowSchemeRec } from '../model/types';
import { SYSTEM_WORKFLOW_NAME, projectsOnDefaultWorkflowScheme } from './default-workflow-scheme';
import { clearSubTypeOf, ignoreContextOf, isRequiredFieldValidator, ruleSubTypeOf, scanRuleForFieldRefs } from './rule-scan';
import type { StageContext } from './stage';
import { asArr, asObj, bool, collectCursorPages, fetchOpts, idStr, isItemMiss, skipReason, str } from './shared';
import { showsCustomFieldScreen } from './transition-screens';
import type { TransitionScreenRec, WorkflowRecWithScreens } from './transition-screens';

const PAGE = 50;
const SEARCH_PATH = `/rest/api/3/workflows/search${query({ expand: 'values.transitions' })}`;
type RuleKind = WorkflowRuleRef['ruleKind'];

export interface WorkflowsV2Result {
  workflows: WorkflowRecWithScreens[];
  refs: WorkflowRuleRef[];
  /** the id of the last workflow read when the budget ran out with workflows left, else null (then `schemes` is complete) */
  lastId: string | null;
  schemes: WorkflowSchemeRec[];
}

export interface WorkflowsV2Search {
  workflows: unknown[];
  statusNames: Map<string, string>;
}

/** Every `{ruleKey, parameters}` rule reachable from a node (condition groups nest through `conditionGroups`). */
export function collectRuleKeyRules(node: unknown, out: { ruleKey: string; parameters: unknown }[] = []): { ruleKey: string; parameters: unknown }[] {
  if (Array.isArray(node)) {
    for (const n of node) collectRuleKeyRules(n, out);
    return out;
  }
  const o = asObj(node);
  if (!o) return out;
  if (typeof o['ruleKey'] === 'string') {
    out.push({ ruleKey: o['ruleKey'], parameters: o['parameters'] ?? {} });
    return out;
  }
  for (const v of Object.values(o)) collectRuleKeyRules(v, out);
  return out;
}

/**
 * The pages of the newer search from workflow index `fromIndex` on (each page's top-level `statuses` cover the
 * workflows on it). The workflows stage always searches from 0, on a resume too: an index into the list fetched
 * again would skip a workflow once an earlier one is deleted between invocations. On a fresh run (`ctx.cursor === null`) a 401/403 on the first page skips the stage (warning,
 * 'skip') and a 404/410 says the endpoint is absent ('gone': workflows.ts then tries the deprecated search).
 */
export async function searchWorkflowsV2(ctx: StageContext, fromIndex = 0): Promise<WorkflowsV2Search | 'skip' | 'gone'> {
  const workflows: unknown[] = [];
  const statusNames = new Map<string, string>();
  let startAt = fromIndex;
  let first = true;
  for (;;) {
    let body: Record<string, unknown> | null;
    try {
      body = asObj(await jiraJson<unknown>(ctx.fetch, `${SEARCH_PATH}&startAt=${startAt}&maxResults=${PAGE}`, {}, fetchOpts(ctx)));
    } catch (e) {
      if (first && ctx.cursor === null && e instanceof JiraHttpError) {
        if (e.status === 401 || e.status === 403) {
          ctx.warn(skipReason('workflows', e, 'the app may not read workflows on this site'));
          return 'skip';
        }
        if (e.status === 404 || e.status === 410) {
          ctx.log(`workflows: ${e.status} on ${e.path}; the newer workflows search is absent, trying the deprecated workflow search`);
          return 'gone';
        }
      }
      throw e;
    }
    first = false;
    const values = asArr(body?.['values']);
    workflows.push(...values);
    for (const s of asArr(body?.['statuses'])) {
      const so = asObj(s);
      const name = so ? str(so['name']) : null;
      if (!so || name === null) continue;
      for (const key of [idStr(so['statusReference']), idStr(so['id'])]) if (key !== null) statusNames.set(key, name);
    }
    startAt += values.length;
    if (values.length === 0 || body?.['isLast'] === true) break;
    const total = body?.['total'];
    if (typeof total === 'number' && startAt >= total) break;
  }
  return { workflows, statusNames };
}

function refsOfWorkflow(
  o: Record<string, unknown>, id: string, name: string, statusNames: Map<string, string>, known: ReadonlySet<string>,
): { refs: WorkflowRuleRef[]; transitionCount: number; transitionScreens: TransitionScreenRec[] } {
  const refs: WorkflowRuleRef[] = [];
  const transitionScreens: TransitionScreenRec[] = [];
  const transitions = asArr(o['transitions']);
  for (const t of transitions) {
    const to = asObj(t);
    if (!to) continue;
    const transitionId = idStr(to['id']) ?? '';
    const transitionName = str(to['name']) ?? '';
    const toRef = idStr(to['toStatusReference']);
    const toStatusName = toRef !== null ? (statusNames.get(toRef) ?? null) : null;
    const props = asObj(to['properties']);
    const transitionScreen = asObj(to['transitionScreen']);
    const propScreenId = props === null ? null : idStr(props['jira.fieldscreen.id']);
    const hasScreen = transitionScreen !== null || propScreenId !== null;
    const transitionScreenId = idStr(asObj(transitionScreen?.['parameters'])?.['screenId']) ?? propScreenId;
    if (hasScreen) transitionScreens.push({ transitionId, transitionName, toStatusName, screenId: transitionScreenId });
    const kinds: [RuleKind, unknown][] = [
      ['condition', to['conditions']],
      ['validator', to['validators']],
      ['postFunction', to['actions']],
    ];
    for (const [ruleKind, node] of kinds) {
      const seen = new Set<string>();
      for (const rule of collectRuleKeyRules(node)) {
        // a post function that clears its field records CLEARS_FIELD_SUBTYPE (the value it sets is not stored)
        const ruleSubType = ruleSubTypeOf(rule.parameters) ?? (ruleKind === 'postFunction' ? clearSubTypeOf(rule.ruleKey, rule.parameters) : null);
        const ignoreContext = isRequiredFieldValidator(ruleKind, rule.ruleKey, ruleSubType) ? ignoreContextOf(rule.parameters) : null;
        for (const hit of scanRuleForFieldRefs({ type: rule.ruleKey, configuration: rule.parameters }, known, 'parameters')) {
          const key = `${rule.ruleKey}|${hit.fieldId}|${hit.path}`;
          if (seen.has(key)) continue;
          seen.add(key);
          refs.push({
            workflowId: id, workflowName: name, transitionId, transitionName, toStatusName, ruleKind, ruleType: rule.ruleKey, ruleSubType,
            fieldId: hit.fieldId, path: hit.path, hasScreen, transitionScreenId, ignoreContext,
          });
        }
      }
    }
  }
  return { refs, transitionCount: transitions.length, transitionScreens };
}

/** The ids the usage read lists; null when it failed with an item miss (warned). */
async function usageIds(ctx: StageContext, workflowId: string, workflowName: string, what: 'projectUsages' | 'workflowSchemes'): Promise<string[] | null> {
  const path = `/rest/api/3/workflow/${encodeURIComponent(workflowId)}/${what}`;
  const listKey = what === 'projectUsages' ? 'projects' : 'workflowSchemes';
  let rows: unknown[];
  try {
    rows = await collectCursorPages(ctx, path, listKey);
  } catch (e) {
    if (!isItemMiss(e)) throw e;
    ctx.warn(`workflows: ${e.status} on ${path}; the ${what === 'projectUsages' ? 'projects' : 'schemes'} using workflow ${workflowName} could not be read`);
    return null;
  }
  return rows.flatMap((r) => {
    const id = idStr(asObj(r)?.['id']);
    return id === null ? [] : [id];
  });
}

/**
 * Reads every searched workflow whose id is not in `alreadyRead` (the ones an earlier invocation stored), in search
 * order; checkpoints (lastId) when `ctx.outOfTime()` with workflows left. `holding` is the set of screens that hold a
 * custom field (transition-screens.ts screensHoldingCustomFields): a workflow with a transition screen in it (or any
 * transition screen, when 'unknown') has its projects read. Defaults to no screen (only rule refs decide).
 */
export async function crawlWorkflowsV2(
  ctx: StageContext, search: WorkflowsV2Search, known: ReadonlySet<string>, alreadyRead: ReadonlySet<string>, schemeIdsKnown: Iterable<string>,
  holding: ReadonlySet<string> | 'unknown' = new Set<string>(),
): Promise<WorkflowsV2Result> {
  const { workflows: raw, statusNames } = search;
  const workflows: WorkflowRecWithScreens[] = [];
  const refs: WorkflowRuleRef[] = [];
  const schemeIdsSeen = new Set<string>(schemeIdsKnown);
  const todo = raw.flatMap((r) => {
    const o = asObj(r);
    const id = o ? idStr(o['id']) : null;
    return o && id !== null && !alreadyRead.has(id) ? [{ o, id }] : [];
  });
  for (let i = 0; i < todo.length; i++) {
    const { o, id } = todo[i]!;
    const name = str(o['name']) ?? id;
    const { refs: wfRefs, transitionCount, transitionScreens } = refsOfWorkflow(o, id, name, statusNames, known);
    // the reports read a workflow's projects and schemes through a rule ref (src/impact looks a workflow up by a ref's
    // workflowId) or through a transition whose screen holds the field, so a workflow with neither a rule naming a
    // custom field nor a transition screen holding one costs no usage call: its lists are left empty
    const wanted = wfRefs.length > 0 || showsCustomFieldScreen(transitionScreens, holding);
    // the newer API has no isDefault flag; Jira's built-in default workflow is the one named "jira"
    const isDefault = bool(o['isDefault']) || name === SYSTEM_WORKFLOW_NAME;
    let projectIds = wanted ? await usageIds(ctx, id, name, 'projectUsages') : [];
    // the projects on the Default Workflow Scheme (stored without an id) may be missing from the usage list
    if (wanted && isDefault && projectIds !== null) {
      const onDefault = await projectsOnDefaultWorkflowScheme(ctx, projectIds);
      projectIds = onDefault === null ? null : [...projectIds, ...onDefault];
    }
    const schemeIds = wanted ? await usageIds(ctx, id, name, 'workflowSchemes') : [];
    for (const s of schemeIds ?? []) schemeIdsSeen.add(s);
    refs.push(...wfRefs);
    workflows.push({
      id, name, isDefault, schemeIds: schemeIds ?? [], projectIds: projectIds ?? [], transitionCount,
      transitionScreens, projectsRead: wanted && projectIds !== null,
    });
    if (i + 1 < todo.length && ctx.outOfTime()) return { workflows, refs, lastId: id, schemes: [] };
  }

  const schemes: WorkflowSchemeRec[] = [];
  if (schemeIdsSeen.size > 0) {
    const names = new Map<string, string>();
    for (const r of await collect(pageOffset<unknown>(ctx.fetch, '/rest/api/3/workflowscheme', PAGE, fetchOpts(ctx)))) {
      const so = asObj(r);
      const sid = so ? idStr(so['id']) : null;
      if (so && sid !== null) names.set(sid, str(so['name']) ?? '');
    }
    for (const sid of schemeIdsSeen) schemes.push({ id: sid, name: names.get(sid) ?? '' });
  }
  return { workflows, refs, lastId: null, schemes };
}
