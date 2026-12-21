// Stage `projects`. Calls GET /rest/api/3/project/search (paged, 100 per page). Writes `projects`.
import { pageOffset } from '../jira/fetch';
import type { ProjectRec } from '../model/types';
import type { StageRunner } from './stage';
import { asObj, bool, collectFirstCall, fetchOpts, idStr, str } from './shared';

const PAGE = 100;

export function parseProject(raw: unknown): ProjectRec | null {
  const o = asObj(raw);
  const id = o ? idStr(o['id']) : null;
  if (!o || id === null) return null;
  return {
    id,
    key: str(o['key']) ?? '',
    name: str(o['name']) ?? '',
    typeKey: str(o['projectTypeKey']) ?? '',
    simplified: bool(o['simplified']),
  };
}

export const projectsStage: StageRunner = {
  stage: 'projects',
  needs: [],
  async run(ctx) {
    const raw = await collectFirstCall<unknown>(
      ctx,
      'projects',
      pageOffset<unknown>(ctx.fetch, '/rest/api/3/project/search', PAGE, fetchOpts(ctx)),
      'the app may not browse projects on this site',
    );
    const projects: ProjectRec[] = [];
    for (const r of raw ?? []) {
      const p = parseProject(r);
      if (p) projects.push(p);
    }
    await ctx.write('projects', projects);
    return { done: true, count: projects.length };
  },
};
