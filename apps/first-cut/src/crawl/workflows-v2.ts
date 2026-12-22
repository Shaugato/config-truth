// The workflows stage's primary path: GET /rest/api/3/workflows/search?expand=values.transitions&orderBy=created (paged
// 50; each page's top-level `statuses[]` names the statuses of its workflows; this is the only search that returns
// team-managed workflows), per workflow
// GET /rest/api/3/workflow/{id}/projectUsages and GET /rest/api/3/workflow/{id}/workflowSchemes (cursor paged; a 404
// per workflow is a warning) only for a workflow with at least one rule naming a custom field, or with a transition
// screen that holds a custom field (or may: transition-screens.ts screensHoldingCustomFields); any other workflow is
// stored with projectIds and schemeIds empty and projectsRead false: no report reads them. For the system workflow
// "jira" so read, the projects on Jira's Default Workflow Scheme are added (default-workflow-scheme.ts: that scheme has
// no id, so the usage list may leave them out). Every workflow keeps the
// transitions that show a screen (transitionScreens, transition-screens.ts), from the search response itself. Then
// GET /rest/api/3/workflowscheme (paged, each page overlapping the one before: pageOffsetOverlapping) for scheme names
// when such a workflow is in a scheme.
// The walk (walkWorkflowsV2) reads the search a page at a time and each new workflow as it comes, and checkpoints when
// the budget runs out, naming the list position after the last workflow read (workflows.ts keeps the cursor and the
// partial arrays). A resume goes on from that position: it does not search from the start again, so a site with
// thousands of workflows does not pay for the whole search on every invocation (that search alone can cost this
// installation's hourly share of Jira's points, src/crawl/long-wait.ts HOURLY_SHARE_POINTS). The search is ordered by
// creation time, so a workflow created during the crawl is listed at the end and moves nothing; a deletion moves the
// later workflows up the list, so every page after the first (on a resume, the first too) starts at the last workflow
// read and is checked to hold a workflow already read (see walkWorkflowsV2).
// Rules here are `{ruleKey, parameters}`; parameters are scanned by rule-scan.ts with root `parameters`.
// Writes nothing itself: workflows.ts writes what this returns.
import { JiraHttpError, collect, jiraJson, query } from '../jira/fetch';
import type { WorkflowRuleRef, WorkflowSchemeRec } from '../model/types';
import { SYSTEM_WORKFLOW_NAME, projectsOnDefaultWorkflowScheme } from './default-workflow-scheme';
import { clearSubTypeOf, ignoreContextOf, isRequiredFieldValidator, ruleSubTypeOf, scanRuleForFieldRefs } from './rule-scan';
import type { StageContext } from './stage';
import { asArr, asObj, bool, collectCursorPages, fetchOpts, idStr, isItemMiss, pageOffsetOverlapping, skipReason, str } from './shared';
import { showsCustomFieldScreen } from './transition-screens';
import type { TransitionScreenRec, WorkflowRecWithScreens } from './transition-screens';

const PAGE = 50;
// orderBy=created: a read-only probe on the test site, 22 Dec 2026, answered 200 in creation order (stable across pages;
// without orderBy the order is by name, where a rename moves a workflow; docs/jira-behaviour-evidence.md P5)
const SEARCH_PATH = `/rest/api/3/workflows/search${query({ expand: 'values.transitions', orderBy: 'created' })}`;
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

/** One page of the newer search. */
export interface WorkflowsV2Page {
  values: unknown[];
  /** the page's top-level `statuses`, by statusReference and by id */
  statusNames: Map<string, string>;
  /** true when no page follows this one */
  last: boolean;
  /** the number of workflows the search lists now, when the page says */
  total: number | null;
}

/**
 * The page of the newer search that starts at list position `startAt`. With `first` (the stage's first call of a fresh
 * run) a 401/403 skips the stage (warning, 'skip') and a 404/410 says the endpoint is absent ('gone': workflows.ts then
 * tries the deprecated search); any other error, and any error otherwise, propagates.
 */
export async function searchPageV2(ctx: StageContext, startAt: number, first = false): Promise<WorkflowsV2Page | 'skip' | 'gone'> {
  let body: Record<string, unknown> | null;
  try {
    body = asObj(await jiraJson<unknown>(ctx.fetch, `${SEARCH_PATH}&startAt=${startAt}&maxResults=${PAGE}`, {}, fetchOpts(ctx)));
  } catch (e) {
    if (first && e instanceof JiraHttpError) {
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
  const values = asArr(body?.['values']);
  const statusNames = new Map<string, string>();
  for (const s of asArr(body?.['statuses'])) {
    const so = asObj(s);
    const name = so ? str(so['name']) : null;
    if (!so || name === null) continue;
    for (const key of [idStr(so['statusReference']), idStr(so['id'])]) if (key !== null) statusNames.set(key, name);
  }
  const rawTotal = body?.['total'];
  const total = typeof rawTotal === 'number' && Number.isSafeInteger(rawTotal) && rawTotal >= 0 ? rawTotal : null;
  const last = values.length === 0 || body?.['isLast'] === true || (total !== null && startAt + values.length >= total);
  return { values, statusNames, last, total };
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
 * Reads one workflow of the search: its rule refs and transition screens from the search response, and its projects and
 * schemes (projectUsages, workflowSchemes) only when the reports need them. `holding` is the set of screens that hold a
 * custom field (transition-screens.ts screensHoldingCustomFields): a workflow with a transition screen in it (or any
 * transition screen, when 'unknown') has its projects read.
 */
async function readWorkflowV2(
  ctx: StageContext, o: Record<string, unknown>, id: string, statusNames: Map<string, string>, known: ReadonlySet<string>,
  holding: ReadonlySet<string> | 'unknown',
): Promise<{ workflow: WorkflowRecWithScreens; refs: WorkflowRuleRef[] }> {
  const name = str(o['name']) ?? id;
  const { refs, transitionCount, transitionScreens } = refsOfWorkflow(o, id, name, statusNames, known);
  // the reports read a workflow's projects and schemes through a rule ref (src/impact looks a workflow up by a ref's
  // workflowId) or through a transition whose screen holds the field, so a workflow with neither a rule naming a
  // custom field nor a transition screen holding one costs no usage call: its lists are left empty
  const wanted = refs.length > 0 || showsCustomFieldScreen(transitionScreens, holding);
  // the newer API has no isDefault flag; Jira's built-in default workflow is the one named "jira"
  const isDefault = bool(o['isDefault']) || name === SYSTEM_WORKFLOW_NAME;
  let projectIds = wanted ? await usageIds(ctx, id, name, 'projectUsages') : [];
  // the projects on the Default Workflow Scheme (stored without an id) may be missing from the usage list
  if (wanted && isDefault && projectIds !== null) {
    const onDefault = await projectsOnDefaultWorkflowScheme(ctx, projectIds);
    projectIds = onDefault === null ? null : [...projectIds, ...onDefault];
  }
  const schemeIds = wanted ? await usageIds(ctx, id, name, 'workflowSchemes') : [];
  return {
    workflow: {
      id, name, isDefault, schemeIds: schemeIds ?? [], projectIds: projectIds ?? [], transitionCount,
      transitionScreens, projectsRead: wanted && projectIds !== null,
    },
    refs,
  };
}

/** The schemes named by id, with their names from GET /rest/api/3/workflowscheme (not read when there are none). */
export async function workflowSchemesNamed(ctx: StageContext, schemeIds: ReadonlySet<string>): Promise<WorkflowSchemeRec[]> {
  if (schemeIds.size === 0) return [];
  const names = new Map<string, string>();
  for (const r of await collect(pageOffsetOverlapping<unknown>(ctx, 'workflows', '/rest/api/3/workflowscheme', PAGE, (raw) => idStr(asObj(raw)?.['id'])))) {
    const so = asObj(r);
    const sid = so ? idStr(so['id']) : null;
    if (so && sid !== null) names.set(sid, str(so['name']) ?? '');
  }
  return [...schemeIds].map((sid) => ({ id: sid, name: names.get(sid) ?? '' }));
}

/**
 * Reads every workflow of an already fetched search whose id is not in `alreadyRead`, in search order; checkpoints
 * (lastId) when `ctx.outOfTime()` with workflows left. `holding` as readWorkflowV2 takes it; defaults to no screen (only
 * rule refs decide).
 */
export async function crawlWorkflowsV2(
  ctx: StageContext, search: WorkflowsV2Search, known: ReadonlySet<string>, alreadyRead: ReadonlySet<string>, schemeIdsKnown: Iterable<string>,
  holding: ReadonlySet<string> | 'unknown' = new Set<string>(),
): Promise<WorkflowsV2Result> {
  const workflows: WorkflowRecWithScreens[] = [];
  const refs: WorkflowRuleRef[] = [];
  const schemeIdsSeen = new Set<string>(schemeIdsKnown);
  const todo = search.workflows.flatMap((r) => {
    const o = asObj(r);
    const id = o ? idStr(o['id']) : null;
    return o && id !== null && !alreadyRead.has(id) ? [{ o, id }] : [];
  });
  for (let i = 0; i < todo.length; i++) {
    const { o, id } = todo[i]!;
    const read = await readWorkflowV2(ctx, o, id, search.statusNames, known, holding);
    for (const s of read.workflow.schemeIds) schemeIdsSeen.add(s);
    refs.push(...read.refs);
    workflows.push(read.workflow);
    if (i + 1 < todo.length && ctx.outOfTime()) return { workflows, refs, lastId: id, schemes: [] };
  }
  return { workflows, refs, lastId: null, schemes: await workflowSchemesNamed(ctx, schemeIdsSeen) };
}

/** What walkWorkflowsV2 read. */
export interface WorkflowsV2Walk {
  /** the workflows this walk read (none the store held already) */
  workflows: WorkflowRecWithScreens[];
  refs: WorkflowRuleRef[];
  /**
   * Where the stage goes on from when the budget ran out with workflows left: the list position after the last workflow
   * read (or passed) and that workflow's id; null when the walk reached the end of the list.
   */
  checkpoint: { next: number; lastId: string } | null;
  /** the number of workflows the search said it lists, on the last page read; null when it did not say */
  total: number | null;
}

/**
 * Walks the newer search a page at a time from list position `next` (0 on a fresh run) and reads each workflow whose id
 * is not in `stored` (the ones earlier invocations of this run read), in list order; checkpoints when `ctx.outOfTime()`
 * with workflows left. Returns 'skip' or 'gone' as searchPageV2 does on the first page of a fresh run.
 *
 * Every workflow before `next` was read by an earlier invocation (the list is walked in order, and a workflow created
 * since is listed at the end). A deletion since then moves the later workflows up, so a workflow not read yet may now
 * sit before `next`: a resume therefore reads the page from `next - 1` (the last workflow read) and goes on from there
 * only when that page holds a workflow already read. Every workflow not read yet was listed after every one read, and
 * still is, so it is on that page or after it. When the page holds none (the last workflow read was deleted, or more
 * workflows before it than a page), the walk steps back a page at a time, down to the start of the list at most.
 * Workflows read already are passed over without a call, so only the pages are read again.
 *
 * The same holds between two pages of one invocation: reading a page's workflows takes time (usage calls per workflow),
 * and a workflow deleted from a page already read moves the first workflow of the next page onto the page just read.
 * So each next page starts at the last workflow of the page before (one workflow of overlap) and gets the same check.
 * A page of a single workflow has no overlap to give: the walk then goes on from the position after it.
 */
export async function walkWorkflowsV2(
  ctx: StageContext, next: number, stored: ReadonlySet<string>, known: ReadonlySet<string>, holding: ReadonlySet<string> | 'unknown',
): Promise<WorkflowsV2Walk | 'skip' | 'gone'> {
  const read = new Set(stored);
  const workflows: WorkflowRecWithScreens[] = [];
  const refs: WorkflowRuleRef[] = [];
  let at = Math.max(0, next - 1);
  let checking = next > 0;
  let first = ctx.cursor === null;
  for (;;) {
    const page = await searchPageV2(ctx, at, first);
    if (page === 'skip' || page === 'gone') return page;
    first = false;
    const ids = page.values.map((v) => idStr(asObj(v)?.['id']));
    if (checking && at > 0 && !ids.some((id) => id !== null && read.has(id))) {
      const back = Math.max(0, at - PAGE);
      ctx.log(`workflows: the search's page from position ${at} lists no workflow this crawl read, so workflows this crawl read were deleted since; reading the page from position ${back} to find where the crawl left off`);
      at = back;
      continue;
    }
    checking = false;
    let readOnPage = 0;
    for (let j = 0; j < page.values.length; j++) {
      const o = asObj(page.values[j]);
      const id = ids[j] ?? null;
      if (!o || id === null || read.has(id)) continue;
      read.add(id);
      readOnPage += 1;
      const one = await readWorkflowV2(ctx, o, id, page.statusNames, known, holding);
      workflows.push(one.workflow);
      refs.push(...one.refs);
      const more = j + 1 < page.values.length || !page.last;
      if (more && ctx.outOfTime()) return { workflows, refs, checkpoint: { next: at + j + 1, lastId: id }, total: page.total };
    }
    if (page.last) return { workflows, refs, checkpoint: null, total: page.total };
    // a page of workflows read already (after a step back): the budget is checked here too, once the walk is past
    // where it started, so a long walk over such pages still checkpoints
    const end = at + page.values.length;
    const lastId = [...ids].reverse().find((id) => id !== null) ?? null;
    if (readOnPage === 0 && end > next && lastId !== null && ctx.outOfTime()) return { workflows, refs, checkpoint: { next: end, lastId }, total: page.total };
    // the next page starts at this page's last workflow, so a deletion on a page read already cannot move an unread
    // workflow out of reach (see above); a page of one workflow cannot overlap and still move on
    const overlap = page.values.length > 1;
    at = overlap ? end - 1 : end;
    checking = overlap;
  }
}
