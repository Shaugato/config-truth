// Stage `workflows`. Reads the newer workflows search first (workflows-v2.ts: GET /rest/api/3/workflows/search, the
// only search that lists team-managed workflows); 401/403 on its first page skip the stage. Only when that search is
// absent (404 or 410 on its first page) the stage reads the deprecated GET /rest/api/3/workflow/search?expand=
// transitions,transitions.rules,statuses,schemes,projects (paged, 50 per page) instead. Every rule configuration
// (conditions, also nested conditionsTree, validators, post functions) goes through rule-scan.ts. Writes `workflows`,
// `workflowSchemes`, `workflowRuleRefs`; every workflow record also carries the transitions that show a screen and
// whether its projects were read (transition-screens.ts). On both paths the system workflow "jira" also gets the
// projects on Jira's Default Workflow Scheme (default-workflow-scheme.ts).
// Cursor (newer search only): `<seq>:<list position after the last workflow read>:<its id>`. A resume goes on from that
// position (workflows-v2.ts walkWorkflowsV2) rather than searching from the start again, so each invocation pays only
// for the pages it reads: the whole search costs about one point per workflow it lists, and searching it again on every
// resume could spend a whole hour's share of Jira's points (src/crawl/long-wait.ts HOURLY_SHARE_POINTS) on a site with
// many thousands of workflows and leave room for one workflow an hour. A cursor of the earlier form (`<seq>:<id>`, from
// a version that searched from the start on every resume) starts the stage again. A workflow deleted after this crawl
// read it stays in the snapshot: when the search's last page lists fewer workflows than the stage holds, a warning says so.
import { JiraHttpError, pageOffset, query } from '../jira/fetch';
import type { WorkflowRec, WorkflowRuleRef, WorkflowSchemeRec } from '../model/types';
import { clearSubTypeOf, ignoreContextOf, isRequiredFieldValidator, ruleSubTypeOf, scanRuleForFieldRefs } from './rule-scan';
import type { RuleLike } from './rule-scan';
import type { StageContext, StageResult, StageRunner } from './stage';
import { asArr, asObj, bool, cursorParts, fetchOpts, idStr, mergeByKey, seqCursor, skipReason, str } from './shared';
import { SYSTEM_WORKFLOW_NAME, projectsOnDefaultWorkflowScheme } from './default-workflow-scheme';
import { walkWorkflowsV2, workflowSchemesNamed } from './workflows-v2';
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

/** The list position and workflow id a checkpoint names (`<seq>:<next>:<id>`); null for no cursor or one of the earlier form. */
export function workflowCheckpointOf(cursor: string | null): { next: number; lastId: string } | null {
  const m = /^(\d+):(.+)$/.exec(cursorParts(cursor).tail ?? '');
  if (!m) return null;
  const next = Number(m[1]);
  return Number.isSafeInteger(next) && next > 0 ? { next, lastId: m[2] ?? '' } : null;
}

/** The warning when the search now lists fewer workflows than the stage holds: some it read were deleted since. */
export function deletedWhileReadWarning(held: number, listed: number): string {
  const n = held - listed;
  const one = n === 1;
  return `workflows: the search now lists ${listed} workflows, ${n} fewer than this crawl read, so ${one ? 'a workflow was' : `${n} workflows were`} deleted while the crawl ran; ${one ? 'it is' : 'they are'} still in this snapshot (which ${one ? 'one' : 'ones'} is not known). Start a new crawl to leave ${one ? 'it' : 'them'} out`;
}

export const workflowsStage: StageRunner = {
  stage: 'workflows',
  needs: ['fields'],
  async run(ctx) {
    const known = new Set((await ctx.read('fields')).map((f) => f.id));
    const from = workflowCheckpointOf(ctx.cursor);
    if (ctx.cursor !== null && from === null) ctx.log(`workflows: checkpoint ${ctx.cursor} is of an earlier form that names no list position; reading the workflows again from the start`);
    const stored: WorkflowRec[] = from === null ? [] : await ctx.read('workflows');
    const storedRefs: WorkflowRuleRef[] = from === null ? [] : await ctx.read('workflowRuleRefs');
    const walk = await walkWorkflowsV2(ctx, from?.next ?? 0, new Set(stored.map((w) => w.id)), known, await holdingScreens(ctx));
    if (walk === 'skip') {
      await writeAll(ctx, [], [], []);
      return { done: true, count: 0 };
    }
    if (walk === 'gone') return classicPath(ctx, known);
    const workflows = mergeByKey(stored, walk.workflows, (w) => w.id);
    const refs = [...storedRefs, ...walk.refs];
    if (walk.checkpoint !== null) {
      await writeAll(ctx, workflows, [], refs);
      return { done: false, cursor: seqCursor(ctx.cursor, `${walk.checkpoint.next}:${walk.checkpoint.lastId}`), count: workflows.length };
    }
    if (walk.total !== null && walk.total < workflows.length) ctx.warn(deletedWhileReadWarning(workflows.length, walk.total));
    const schemes = await workflowSchemesNamed(ctx, new Set(workflows.flatMap((w) => w.schemeIds)));
    await writeAll(ctx, workflows, schemes, refs);
    return { done: true, count: workflows.length };
  },
};
