// Stage `workflows`. Reads workflows through the newer workflows API first (workflows-v2.ts). When that search answers
// 404 or 410 on the first call, the stage falls back to the deprecated GET /rest/api/3/workflow/search?expand=
// transitions,transitions.rules,statuses,schemes,projects (paged, 50 per page; classicPath); 401/403 skip the stage.
// Every rule configuration (conditions, also nested conditionsTree, validators, post functions) goes through
// rule-scan.ts. Writes `workflows`, `workflowSchemes`,
// `workflowRuleRefs`; every workflow record also carries the transitions that show a screen and whether its projects were
// read (transition-screens.ts). On both paths the system workflow "jira" also gets the projects on Jira's Default
// Workflow Scheme (default-workflow-scheme.ts). Cursor (newer API only): `<seq>:<id of the last workflow read>`; a resume searches again from the
// start, reads every workflow the store does not hold yet, and drops stored workflows (and their refs) no longer listed.
// The search's points do not count toward the points checkpoint (StageContext.startPointsCount): a search that alone
// costs CHECKPOINT_POINTS (src/crawl/long-wait.ts) would otherwise leave room for one workflow per invocation.
import { JiraHttpError, pageOffset, query } from '../jira/fetch';
import type { WorkflowRec, WorkflowRuleRef, WorkflowSchemeRec } from '../model/types';
import { clearSubTypeOf, ignoreContextOf, isRequiredFieldValidator, ruleSubTypeOf, scanRuleForFieldRefs } from './rule-scan';
import type { RuleLike } from './rule-scan';
import type { StageContext, StageResult, StageRunner } from './stage';
import { asArr, asObj, bool, fetchOpts, idStr, mergeByKey, seqCursor, skipReason, str } from './shared';
import { SYSTEM_WORKFLOW_NAME, projectsOnDefaultWorkflowScheme } from './default-workflow-scheme';
import { crawlWorkflowsV2, searchWorkflowsV2 } from './workflows-v2';
import { screensHoldingCustomFields } from './transition-screens';
import type { TransitionScreenRec, WorkflowRecWithScreens } from './transition-screens';

const PAGE = 50;
const PATH = `/rest/api/3/workflow/search${query({ expand: 'transitions,transitions.rules,statuses,schemes,projects' })}`;

type RuleKind = WorkflowRuleRef['ruleKind'];

/** Every `{type, configuration}` object reachable from a rules node; compound conditionsTree nodes are walked through. */
export function collectRules(node: unknown, out: RuleLike[] = []): RuleLike[] {
  if (Array.isArray(node)) {
    for (const n of node) collectRules(n, out);
    return out;
  }
  const o = asObj(node);
  if (!o) return out;
  if (typeof o['type'] === 'string' && o['configuration'] !== undefined) {
    out.push({ type: o['type'], configuration: o['configuration'] });
    return out;
  }
  for (const v of Object.values(o)) collectRules(v, out);
  return out;
}

export function parseWorkflow(
  raw: unknown,
  knownFieldIds: ReadonlySet<string>,
): { workflow: WorkflowRecWithScreens; schemes: WorkflowSchemeRec[]; refs: WorkflowRuleRef[] } | null {
  const o = asObj(raw);
  if (!o) return null;
  const idObj = asObj(o['id']);
  const name = idObj ? (str(idObj['name']) ?? '') : (str(o['name']) ?? '');
  const id = (idObj ? idStr(idObj['entityId']) : null) ?? name;
  if (id === '') return null;

  const schemes: WorkflowSchemeRec[] = [];
  for (const s of asArr(o['schemes'])) {
    const so = asObj(s);
    const sid = so ? idStr(so['id']) : null;
    if (so && sid !== null) schemes.push({ id: sid, name: str(so['name']) ?? '' });
  }
  const projectIds = asArr(o['projects']).flatMap((p) => {
    const pid = idStr(asObj(p)?.['id']);
    return pid === null ? [] : [pid];
  });
  const statusNames = new Map<string, string>();
  for (const s of asArr(o['statuses'])) {
    const so = asObj(s);
    const sid = so ? idStr(so['id']) : null;
    if (so && sid !== null) statusNames.set(sid, str(so['name']) ?? '');
  }

  const refs: WorkflowRuleRef[] = [];
  const transitionScreens: TransitionScreenRec[] = [];
  const transitions = asArr(o['transitions']);
  for (const t of transitions) {
    const to = asObj(t);
    if (!to) continue;
    const transitionId = idStr(to['id']) ?? '';
    const transitionName = str(to['name']) ?? '';
    const toStatus = idStr(to['to']);
    const toStatusName = toStatus !== null ? (statusNames.get(toStatus) ?? null) : null;
    const screen = asObj(to['screen']);
    const hasScreen = screen !== null;
    const transitionScreenId = screen === null ? null : idStr(screen['id']);
    if (hasScreen) transitionScreens.push({ transitionId, transitionName, toStatusName, screenId: transitionScreenId });
    const rules = asObj(to['rules']);
    if (!rules) continue;
    const kinds: [RuleKind, unknown[]][] = [
      ['condition', [rules['conditions'], rules['conditionsTree']]],
      ['validator', [rules['validators']]],
      ['postFunction', [rules['postFunctions']]],
    ];
    for (const [ruleKind, nodes] of kinds) {
      const seen = new Set<string>();
      for (const rule of collectRules(nodes)) {
        const ruleType = str(rule.type) ?? '';
        // a post function that clears its field records CLEARS_FIELD_SUBTYPE (the value it sets is not stored)
        const ruleSubType = ruleSubTypeOf(rule.configuration) ?? (ruleKind === 'postFunction' ? clearSubTypeOf(ruleType, rule.configuration) : null);
        const ignoreContext = isRequiredFieldValidator(ruleKind, ruleType, ruleSubType) ? ignoreContextOf(rule.configuration) : null;
        for (const hit of scanRuleForFieldRefs(rule, knownFieldIds)) {
          const key = `${ruleType}|${hit.fieldId}|${hit.path}`;
          if (seen.has(key)) continue;
          seen.add(key);
          refs.push({
            workflowId: id, workflowName: name, transitionId, transitionName, toStatusName, ruleKind, ruleType, ruleSubType,
            fieldId: hit.fieldId, path: hit.path, hasScreen, transitionScreenId, ignoreContext,
          });
        }
      }
    }
  }

  return {
    // expand=projects lists the workflow's projects with the search itself
    workflow: { id, name, isDefault: bool(o['isDefault']), schemeIds: schemes.map((s) => s.id), projectIds, transitionCount: transitions.length, transitionScreens, projectsRead: true },
    schemes,
    refs,
  };
}

/** The deprecated search, all pages; 'skip' on 401/403/404/410 of the first page (warning), else the error propagates. */
async function classicSearch(ctx: StageContext): Promise<unknown[] | 'skip'> {
  const pages = pageOffset<unknown>(ctx.fetch, PATH, PAGE, fetchOpts(ctx));
  const out: unknown[] = [];
  let first = true;
  for (;;) {
    let next: IteratorResult<unknown[], void>;
    try {
      next = await pages.next();
    } catch (e) {
      if (first && e instanceof JiraHttpError && [401, 403, 404, 410].includes(e.status)) {
        ctx.warn(skipReason('workflows', e, 'neither workflow search is readable on this site (the newer one is absent, the deprecated one refused)'));
        return 'skip';
      }
      throw e;
    }
    first = false;
    if (next.done) return out;
    out.push(...next.value);
  }
}

async function writeAll(ctx: StageContext, workflows: WorkflowRec[], schemes: WorkflowSchemeRec[], refs: WorkflowRuleRef[]): Promise<void> {
  await ctx.write('workflows', workflows);
  await ctx.write('workflowSchemes', schemes);
  await ctx.write('workflowRuleRefs', refs);
}

async function classicPath(ctx: StageContext, known: ReadonlySet<string>): Promise<StageResult> {
  const raw = await classicSearch(ctx);
  const workflows: WorkflowRec[] = [];
  const schemes = new Map<string, WorkflowSchemeRec>();
  const refs: WorkflowRuleRef[] = [];
  if (raw !== 'skip') {
    for (const r of raw) {
      const parsed = parseWorkflow(r, known);
      if (!parsed) continue;
      const wf = parsed.workflow;
      // the projects on the Default Workflow Scheme (stored without an id) may be missing from expand=projects
      if (wf.isDefault || wf.name === SYSTEM_WORKFLOW_NAME) {
        const onDefault = await projectsOnDefaultWorkflowScheme(ctx, wf.projectIds);
        if (onDefault === null) wf.projectsRead = false;
        else wf.projectIds = [...wf.projectIds, ...onDefault];
      }
      workflows.push(wf);
      for (const s of parsed.schemes) if (!schemes.has(s.id)) schemes.set(s.id, s);
      refs.push(...parsed.refs);
    }
  }
  await writeAll(ctx, workflows, [...schemes.values()], refs);
  return { done: true, count: workflows.length };
}

/**
 * The screens that hold a custom field, for deciding which workflows' projects to read (screensHoldingCustomFields):
 * the screens stage's field uses, or 'unknown' when that stage did not finish or could not list some field's screens.
 * The screens stage runs before this one but is not one of its needs: a failed screens stage must not skip workflows.
 */
async function holdingScreens(ctx: StageContext): Promise<ReadonlySet<string> | 'unknown'> {
  const meta = ctx.stages?.screens;
  if (meta !== undefined && meta.status !== 'done') return 'unknown';
  let uses: { screenId: string }[];
  try {
    uses = await ctx.read('screenFieldUses');
  } catch {
    return 'unknown';
  }
  return screensHoldingCustomFields(uses, meta?.status, meta?.warnings);
}

export const workflowsStage: StageRunner = {
  stage: 'workflows',
  needs: ['fields'],
  async run(ctx) {
    const known = new Set((await ctx.read('fields')).map((f) => f.id));
    // a resume searches from the start again: the list position of a workflow moves when an earlier one is deleted
    const search = await searchWorkflowsV2(ctx, 0);
    if (search === 'skip') {
      await writeAll(ctx, [], [], []);
      return { done: true, count: 0 };
    }
    if (search === 'gone') return classicPath(ctx, known);
    ctx.startPointsCount?.();

    const stored: WorkflowRec[] = ctx.cursor === null ? [] : await ctx.read('workflows');
    const storedRefs: WorkflowRuleRef[] = ctx.cursor === null ? [] : await ctx.read('workflowRuleRefs');
    const listed = new Set(search.workflows.flatMap((r) => {
      const id = idStr(asObj(r)?.['id']);
      return id === null ? [] : [id];
    }));
    const previous = stored.filter((w) => listed.has(w.id));
    if (previous.length < stored.length) ctx.log(`workflows: ${stored.filter((w) => !listed.has(w.id)).map((w) => w.name).join(', ')} no longer listed since the checkpoint; dropped`);
    const v2 = await crawlWorkflowsV2(ctx, search, known, new Set(previous.map((w) => w.id)), previous.flatMap((w) => w.schemeIds), await holdingScreens(ctx));
    const workflows = mergeByKey(previous, v2.workflows, (w) => w.id);
    const redone = new Set(v2.workflows.map((w) => w.id));
    const kept = new Set(previous.map((w) => w.id));
    const refs = [...storedRefs.filter((r) => kept.has(r.workflowId) && !redone.has(r.workflowId)), ...v2.refs];
    await writeAll(ctx, workflows, v2.schemes, refs);
    return v2.lastId === null ? { done: true, count: workflows.length } : { done: false, cursor: seqCursor(ctx.cursor, v2.lastId), count: workflows.length };
  },
};
