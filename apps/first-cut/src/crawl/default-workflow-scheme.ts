// The projects on Jira's Default Workflow Scheme, for the workflows stage. That scheme's workflow is the read-only system
// workflow "jira" (transition screens Workflow Screen and Resolve Issue Screen). Jira stores the scheme without an id
// (REST docs of GET /rest/api/3/workflowscheme/project: "If the project is associated with the Default Workflow Scheme
// no ID is returned"), so a usage list built from scheme associations, such as GET /rest/api/3/workflow/{id}/projectUsages,
// may leave those projects out, and an empty list would then read as "no project uses workflow jira". Calls
// GET /rest/api/3/workflowscheme/project?projectId=... (up to 100 ids a call; team-managed projects are left out, Jira
// ignores them) for the company-managed projects the projects stage recorded, and answers each project whose workflow
// scheme has no id and names the workflow "jira". A 400/401/403/404 is a warning, and the answer is then null: the
// caller stores the workflow with projectsRead false, so a report says which projects use it could not be read.
import { JiraHttpError, jiraJson, query } from '../jira/fetch';
import type { StageContext } from './stage';
import { asArr, asObj, fetchOpts, idStr, isItemMissOrForbidden, str } from './shared';

/** Jira's name for its built-in default workflow (the newer workflows API has no isDefault flag). */
export const SYSTEM_WORKFLOW_NAME = 'jira';
const BATCH = 100;

/** Whether a scheme from workflowscheme/project is the Default Workflow Scheme using workflow "jira". */
function isDefaultSchemeWithJira(scheme: Record<string, unknown> | null): boolean {
  if (scheme === null || idStr(scheme['id']) !== null) return false;
  const named = [str(scheme['defaultWorkflow']), ...Object.values(asObj(scheme['issueTypeMappings']) ?? {}).map((v) => str(v))].filter((n): n is string => n !== null);
  // the Default Workflow Scheme holds only "jira"; an answer that names no workflow at all is taken as that scheme
  return named.length === 0 || named.includes(SYSTEM_WORKFLOW_NAME);
}

/**
 * The ids of the company-managed projects (other than `known`) on the Default Workflow Scheme; null (after a warning)
 * when Jira refused the read or the projects stage did not finish (then the list cannot be complete).
 */
export async function projectsOnDefaultWorkflowScheme(ctx: StageContext, known: readonly string[]): Promise<string[] | null> {
  const projectsMeta = ctx.stages?.projects;
  if (projectsMeta !== undefined && projectsMeta.status !== 'done') {
    ctx.log('workflows: the projects stage did not finish, so the projects on the Default Workflow Scheme are not looked up');
    return null;
  }
  const skip = new Set(known);
  const ids = (await ctx.read('projects')).filter((p) => !p.simplified && !skip.has(p.id)).map((p) => p.id);
  const found: string[] = [];
  for (let i = 0; i < ids.length; i += BATCH) {
    const path = `/rest/api/3/workflowscheme/project${query({ projectId: ids.slice(i, i + BATCH) })}`;
    let body: unknown;
    try {
      body = await jiraJson<unknown>(ctx.fetch, path, {}, fetchOpts(ctx));
    } catch (e) {
      if (!isItemMissOrForbidden(e) && !(e instanceof JiraHttpError && e.status === 401)) throw e;
      ctx.warn(`workflows: ${e.status} on ${path}; the projects on Jira's Default Workflow Scheme (workflow ${SYSTEM_WORKFLOW_NAME}) could not be read, so which projects use workflow ${SYSTEM_WORKFLOW_NAME} is not known`);
      return null;
    }
    for (const v of asArr(asObj(body)?.['values'])) {
      const o = asObj(v);
      if (!o || !isDefaultSchemeWithJira(asObj(o['workflowScheme']))) continue;
      for (const p of asArr(o['projectIds'])) {
        const pid = idStr(p);
        if (pid !== null && !found.includes(pid)) found.push(pid);
      }
    }
  }
  return found;
}
