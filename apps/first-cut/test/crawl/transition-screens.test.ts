// Every transition that shows a screen is kept on its workflow record (transition-screens.ts), not only transitions
// with a rule naming a custom field, and a workflow whose transition screen holds a custom field has its projects read.
// Without this, "make required" could not list a Resolve transition whose screen holds the field, and "remove from
// screen" on a screen used only as a transition screen named no transition or project.
import { describe, expect, it } from 'vitest';
import { workflowsStage } from '../../src/crawl/workflows';
import {
  screensHoldingCustomFields, transitionScreensOf, transitionsOnScreens, transitionsShowingScreen, workflowProjectsRead,
} from '../../src/crawl/transition-screens';
import type { Stage, StageMeta, WorkflowRec } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { FIELDS } from '../fixtures/jira/site';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const V2_PATH = '/rest/api/3/workflows/search?expand=values.transitions&orderBy=created';
const SUPPORT_ID = '7c000000-0000-4000-8000-000000000001';
const REVIEW_ID = '7c000000-0000-4000-8000-000000000002';
const STATUSES = [
  { statusReference: '20001', name: 'To Do', statusCategory: 'TODO' },
  { statusReference: '20002', name: 'Resolved', statusCategory: 'DONE' },
  { statusReference: '20003', name: 'Closed', statusCategory: 'DONE' },
];
const NO_RULES = { conditions: { operation: 'ALL', conditions: [], conditionGroups: [] }, validators: [], actions: [] };

/**
 * "Support workflow": Resolve shows screen 10099 (holds a custom field) through transitionScreen; Close shows screen
 * 10200 (holds none) through the jira.fieldscreen.id property only. No rule names a custom field.
 */
const SUPPORT = {
  id: SUPPORT_ID, name: 'Support workflow', statuses: STATUSES.map((s) => ({ statusReference: s.statusReference })),
  transitions: [
    { id: '1', name: 'Create', type: 'INITIAL', toStatusReference: '20001', properties: {}, ...NO_RULES },
    { id: '51', name: 'Resolve', type: 'DIRECTED', toStatusReference: '20002', properties: {}, transitionScreen: { ruleKey: 'system:transition-screen', parameters: { screenId: '10099' } }, ...NO_RULES },
    { id: '61', name: 'Close', type: 'DIRECTED', toStatusReference: '20003', properties: { 'jira.fieldscreen.id': '10200' }, ...NO_RULES },
  ],
};
/** "Review workflow": Close shows screen 10200 only, which holds no custom field. */
const REVIEW = {
  id: REVIEW_ID, name: 'Review workflow', statuses: STATUSES.map((s) => ({ statusReference: s.statusReference })),
  transitions: [
    { id: '1', name: 'Create', type: 'INITIAL', toStatusReference: '20001', properties: {}, ...NO_RULES },
    { id: '61', name: 'Close', type: 'DIRECTED', toStatusReference: '20003', properties: {}, transitionScreen: { ruleKey: 'system:transition-screen', parameters: { screenId: '10200' } }, ...NO_RULES },
  ],
};

const usage = (id: string, projects: string[]) => ({ workflowId: id, projects: { values: projects.map((p) => ({ id: p })) } });
const schemes = (id: string, ids: string[]) => ({ workflowId: id, workflowSchemes: { values: ids.map((s) => ({ id: s })) } });

function routes(): Route[] {
  return [
    { path: V2_PATH, paged: { items: [SUPPORT, REVIEW], style: 'offset', pageSize: 1, extra: () => ({ statuses: STATUSES }) } },
    { path: `/rest/api/3/workflow/${SUPPORT_ID}/projectUsages`, body: usage(SUPPORT_ID, ['10036', '10039']) },
    { path: `/rest/api/3/workflow/${SUPPORT_ID}/workflowSchemes`, body: schemes(SUPPORT_ID, ['10300']) },
    { path: `/rest/api/3/workflow/${REVIEW_ID}/projectUsages`, body: usage(REVIEW_ID, ['10037']) },
    { path: `/rest/api/3/workflow/${REVIEW_ID}/workflowSchemes`, body: schemes(REVIEW_ID, ['10301']) },
    { path: '/rest/api/3/workflowscheme', paged: { items: [{ id: 10300, name: 'Support scheme' }, { id: 10301, name: 'Review scheme' }], style: 'offset', pageSize: 50 } },
  ];
}

/** The screens stage's field uses: Affected service (customfield_10002 here) is on screen 10099 only. */
const USES = [{ fieldId: 'customfield_10002', screenId: '10099' }];

function stagesWith(screens: Partial<StageMeta>): Record<Stage, StageMeta> {
  const stages = emptySnapshot('run-test-1', '2026-12-21T00:00:00.000Z').stages;
  return { ...stages, screens: { ...stages.screens, ...screens } };
}

const usageCalls = (calls: readonly string[]) => calls.filter((c) => /\/workflow\/[^/]+\/(projectUsages|workflowSchemes)/.test(c));

describe('workflows stage: transitions that show a screen', () => {
  it('keeps every transition screen, rule or not, and reads projects only for the workflow whose transition screen holds a custom field', async () => {
    const jira = fakeJira(routes());
    const f = fakeCtx(jira.fetch, { stages: stagesWith({ status: 'done', warnings: [] }) });
    await seed(f, 'fields', FIELDS);
    await seed(f, 'screenFieldUses', USES);
    expect(await workflowsStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    const workflows = await f.ctx.read('workflows');
    const support = workflows.find((w) => w.id === SUPPORT_ID)!;
    const review = workflows.find((w) => w.id === REVIEW_ID)!;

    expect(transitionScreensOf(support)).toEqual([
      { transitionId: '51', transitionName: 'Resolve', toStatusName: 'Resolved', screenId: '10099' },
      { transitionId: '61', transitionName: 'Close', toStatusName: 'Closed', screenId: '10200' },
    ]);
    expect(support).toMatchObject({ projectIds: ['10036', '10039'], schemeIds: ['10300'] });
    expect(workflowProjectsRead(support)).toBe(true);
    // Review's only screen holds no custom field: no usage call, and the record says its projects were not read
    expect(transitionScreensOf(review)).toEqual([{ transitionId: '61', transitionName: 'Close', toStatusName: 'Closed', screenId: '10200' }]);
    expect(review).toMatchObject({ projectIds: [], schemeIds: [] });
    expect(workflowProjectsRead(review)).toBe(false);
    expect(usageCalls(jira.calls).every((c) => c.includes(SUPPORT_ID))).toBe(true);
    expect(usageCalls(jira.calls)).toHaveLength(2);
    expect(await f.ctx.read('workflowRuleRefs')).toEqual([]);
    expect(await f.ctx.read('workflowSchemes')).toEqual([{ id: '10300', name: 'Support scheme' }]);

    // what the reports read: the transitions that show screen 10099, with their workflow
    expect(transitionsShowingScreen(workflows, '10099')).toEqual([
      { workflowId: SUPPORT_ID, workflowName: 'Support workflow', transitionId: '51', transitionName: 'Resolve', toStatusName: 'Resolved', screenId: '10099' },
    ]);
    expect(transitionsOnScreens(workflows)).toHaveLength(3);
    expect(f.warnings).toEqual([]);
  });

  const cases: [string, Partial<StageMeta>][] = [
    ['did not finish', { status: 'skipped', warnings: ['screens: not read because the projects stage failed'] }],
    ['could not list a field\'s screens', { status: 'done', warnings: ['screens: 400 on /rest/api/3/field/customfield_10003/screens; the screens of customfield_10003 could not be listed (locked or unsupported field)'] }],
    ['folded its per-field warnings', { status: 'done', warnings: ['screens: the screens of 120 more fields could not be listed (400), so which screens hold them is unknown: /field/customfield_1/screens;'] }],
  ];
  for (const [label, screens] of cases) {
    it(`reads the projects of every workflow with a transition screen when the screens stage ${label}`, async () => {
      const jira = fakeJira(routes());
      const f = fakeCtx(jira.fetch, { stages: stagesWith(screens) });
      await seed(f, 'fields', FIELDS);
      await seed(f, 'screenFieldUses', USES);
      await workflowsStage.run(f.ctx);
      const workflows = await f.ctx.read('workflows');
      expect(workflows.map((w) => [w.id, w.projectIds, workflowProjectsRead(w)])).toEqual([
        [SUPPORT_ID, ['10036', '10039'], true],
        [REVIEW_ID, ['10037'], true],
      ]);
    });
  }

  it('keeps the lists across a checkpoint', async () => {
    const jira = fakeJira(routes());
    const first = fakeCtx(jira.fetch, { outOfTimeAfter: 1, stages: stagesWith({ status: 'done', warnings: [] }) });
    await seed(first, 'fields', FIELDS);
    await seed(first, 'screenFieldUses', USES);
    expect(await workflowsStage.run(first.ctx)).toMatchObject({ done: false });
    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: `1:${SUPPORT_ID}`, stages: stagesWith({ status: 'done', warnings: [] }) });
    expect(await workflowsStage.run(second.ctx)).toEqual({ done: true, count: 2 });
    const workflows = await second.ctx.read('workflows');
    expect(transitionsOnScreens(workflows)?.map((t) => `${t.workflowName}/${t.transitionName}/${t.screenId}`)).toEqual([
      'Support workflow/Resolve/10099', 'Support workflow/Close/10200', 'Review workflow/Close/10200',
    ]);
    expect(workflows.map(workflowProjectsRead)).toEqual([true, false]);
  });

  it('records the screen of the deprecated search\'s transitions too, with projects read', async () => {
    const PATH = '/rest/api/3/workflow/search?expand=transitions,transitions.rules,statuses,schemes,projects';
    const legacy = {
      id: { name: 'Old support workflow', entityId: 'old-1' }, isDefault: false, schemes: [], projects: [{ id: '10036' }],
      statuses: [{ id: '20002', name: 'Resolved' }],
      transitions: [{ id: '51', name: 'Resolve', to: '20002', screen: { id: '10099' }, rules: { conditions: [], validators: [], postFunctions: [] } }, { id: '61', name: 'Close', to: '20002' }],
    };
    const jira = fakeJira([{ path: V2_PATH, status: 404 }, { path: PATH, paged: { items: [legacy], style: 'offset', pageSize: 50 } }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'fields', FIELDS);
    await workflowsStage.run(f.ctx);
    const [w] = await f.ctx.read('workflows');
    expect(transitionScreensOf(w!)).toEqual([{ transitionId: '51', transitionName: 'Resolve', toStatusName: 'Resolved', screenId: '10099' }]);
    expect(workflowProjectsRead(w!)).toBe(true);
  });

  it('answers null for a record stored before the lists were kept', () => {
    const old: WorkflowRec = { id: 'w1', name: 'Old', isDefault: false, schemeIds: [], projectIds: [], transitionCount: 2 };
    expect(transitionScreensOf(old)).toBeNull();
    expect(workflowProjectsRead(old)).toBeNull();
    expect(transitionsOnScreens([old])).toBeNull();
    expect(transitionsShowingScreen([old], '10099')).toBeNull();
  });

  it('screensHoldingCustomFields: the field uses when the screens stage is whole, else unknown', () => {
    expect(screensHoldingCustomFields(USES, 'done', [])).toEqual(new Set(['10099']));
    expect(screensHoldingCustomFields(USES, undefined, undefined)).toEqual(new Set(['10099']));
    expect(screensHoldingCustomFields(USES, 'failed', [])).toBe('unknown');
    expect(screensHoldingCustomFields([], 'done', ['screens: 403 on first call /rest/api/3/field/customfield_10001/screens; the app may not read screens on this site'])).toBe('unknown');
  });
});
