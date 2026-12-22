// Stage `projects`. Calls GET /rest/api/3/project/search (paged, 100 per page, Jira's default order by key). Writes
// `projects`. Each page after the first overlaps the page before by one place and is taken only when it holds a project
// already read (pageOffsetOverlapping): a project trashed or archived between two pages moves every later project up
// one place, and without the check the one that moved onto the page already read would never be recorded, and every
// stage and report that reads the project list would leave it out.
import type { ProjectRec } from '../model/types';
import type { StageRunner } from './stage';
import { asObj, bool, collectFirstCall, idStr, pageOffsetOverlapping, str } from './shared';

const PAGE = 100;
export const PROJECT_SEARCH_PATH = '/rest/api/3/project/search';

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
      pageOffsetOverlapping<unknown>(ctx, 'projects', PROJECT_SEARCH_PATH, PAGE, (raw) => idStr(asObj(raw)?.['id'])),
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
