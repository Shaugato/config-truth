// The screens stage does not call /field/{id}/screens for a field whose screensCount (fields stage, field/search
// expand=screensCount) is exactly 0: Jira already says the field is on no screen. A count of null (not expanded, or a
// field the search did not list) or above 0 is still read. A skipped field gets no warning, so its screens read as read.
import { describe, expect, it } from 'vitest';
import { screensStage } from '../../src/crawl/screens';
import type { FieldRec, StageMeta } from '../../src/model/types';
import { buildIndex } from '../../src/impact/index';
import { emptySnapshot } from '../../src/model/types';
import { FIELDS, PROJECTS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const base = FIELDS[0]!;
const ON_NO_SCREEN: FieldRec = { ...base, id: 'customfield_10601', name: 'Root cause', screensCount: 0 };
const ON_TWO_SCREENS: FieldRec = { ...base, id: 'customfield_10602', name: 'Customer impact', screensCount: 2 };
const NOT_COUNTED: FieldRec = { ...base, id: 'customfield_10603', name: 'Affected service', screensCount: null };

const routes: Route[] = [
  { path: '/rest/api/3/field/customfield_10602/screens', paged: { items: [{ id: 1, name: 'Default Screen' }, { id: 10062, name: 'Incident screen' }], style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/field/customfield_10603/screens', paged: { items: [{ id: 10062, name: 'Incident screen' }], style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/screens', paged: { items: [{ id: 1, name: 'Default Screen' }, { id: 10062, name: 'Incident screen' }], style: 'offset', pageSize: 50 } },
  { path: '/rest/api/3/screenscheme?expand=issueTypeScreenSchemes', paged: { items: [], style: 'offset', pageSize: 50 } },
  { path: /issuetypescreenscheme\/project/, paged: { items: [], style: 'offset', pageSize: 50 } },
  { path: /issuetypescreenscheme\/mapping/, paged: { items: [], style: 'offset', pageSize: 50 } },
];

describe('screens stage: fields Jira counts on no screen', () => {
  it('makes 2 /screens calls for counts 0, 2 and null, and warns about none of the three fields', async () => {
    const jira = fakeJira(routes);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fields', [ON_NO_SCREEN, ON_TWO_SCREENS, NOT_COUNTED]);
    expect(await screensStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    const fieldCalls = jira.calls.filter((c) => /\/field\/[^/]+\/screens/.test(c));
    expect(fieldCalls).toHaveLength(2);
    expect(fieldCalls.some((c) => c.includes('customfield_10601'))).toBe(false);
    expect(await f.ctx.read('screenFieldUses')).toEqual([
      { fieldId: 'customfield_10602', screenId: '1' },
      { fieldId: 'customfield_10602', screenId: '10062' },
      { fieldId: 'customfield_10603', screenId: '10062' },
    ]);
    expect(f.warnings).toEqual([]);

    // the engine reads every one of the three fields' screens as read
    const snap = emptySnapshot('run-1', '2026-12-21T00:00:00.000Z');
    snap.stages.screens = { ...snap.stages.screens, status: 'done', warnings: f.warnings } satisfies StageMeta;
    snap.fields = [ON_NO_SCREEN, ON_TWO_SCREENS, NOT_COUNTED];
    snap.screenFieldUses = await f.ctx.read('screenFieldUses');
    const ix = buildIndex(snap);
    for (const field of snap.fields) expect(ix.screensReadFor(field.id)).toBe(true);
    expect(ix.screenUsesOf(ON_NO_SCREEN.id)).toEqual([]);
  });

  it('skips the stage when the screens list is its first call and answers 403 (every field counted on no screen)', async () => {
    const jira = fakeJira([{ path: '/rest/api/3/screens', status: 403 }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fields', [ON_NO_SCREEN]);
    expect(await screensStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(f.warnings[0]).toMatch(/^screens: 403 on first call \/rest\/api\/3\/screens/);
    expect(await f.ctx.read('screenSchemes')).toEqual([]);
  });

  it('skips the stage on a 403 from the first field it reads, after fields counted on no screen', async () => {
    const jira = fakeJira([{ path: '/rest/api/3/field/customfield_10602/screens', status: 403 }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    await seed(f, 'fields', [ON_NO_SCREEN, ON_TWO_SCREENS]);
    expect(await screensStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(f.warnings[0]).toMatch(/^screens: 403 on first call \/rest\/api\/3\/field\/customfield_10602\/screens/);
  });
});
