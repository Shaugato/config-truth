// Regressions for the crawl:
// (1) a field whose contexts could not be read stays "contexts unknown" past the 50-warning cap: addWarning lists every
//     such field in one line that is never dropped, so the engine answers 'unknown', never a false "available nowhere";
// (2) a board whose filter is not among the filters read is always a warning (and its filter is read by id for the
//     board's projects), so the missing filter dependency shows under the stage's warnings instead of vanishing.
import { describe, expect, it } from 'vitest';
import { boardsStage } from '../../src/crawl/boards';
import { contextsStage } from '../../src/crawl/contexts';
import { gapWarnings } from '../../src/impact/text';
import { MAX_WARNINGS, addWarning } from '../../src/crawl/shared';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { emptySnapshot } from '../../src/model/types';
import type { FieldRec, FilterRec, ProjectRec, StageMeta } from '../../src/model/types';
import { fakeCtx, seed } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const field = (n: number): FieldRec => ({
  id: `customfield_${n}`, name: `Field ${n}`, typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:textfield', schemaType: 'string', schemaItems: null,
  searcherKey: null, isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: [`cf[${n}]`, `Field ${n}`],
});
const APPS: ProjectRec = { id: '10036', key: 'APPS', name: 'Quillbrook Apps', typeKey: 'software', simplified: false };
const meta = (stage: StageMeta['stage'], status: StageMeta['status'], warnings: string[]): StageMeta => ({ stage, status, startedAt: null, finishedAt: null, count: 0, calls: 0, warnings, error: null });
const unread = (status: number, what: string, id: string) => `contexts: ${status} on ${what} of ${id}; its contexts could not be read`;
/** the engine's test for "this field's contexts were not all read" (src/impact/index.ts contextsReadFor) */
const engineSeesUnread = (warnings: readonly string[], id: string) => warnings.some((w) => w.startsWith('contexts: ') && w.includes(` of ${id};`));

describe('addWarning keeps every field whose contexts could not be read past the cap', () => {
  it('lists the fields past the cap in one line before the counting line, with their statuses, once each', () => {
    const w: string[] = [];
    for (let i = 0; i < MAX_WARNINGS; i++) addWarning(w, `contexts: note ${i}`);
    addWarning(w, 'contexts: something else that is dropped');
    addWarning(w, unread(400, 'the context list', 'customfield_1'));
    addWarning(w, unread(404, 'the project mapping', 'customfield_2'));
    addWarning(w, unread(404, 'the issue type mapping', 'customfield_2')); // same field again: nothing to add
    addWarning(w, unread(400, 'the context list', 'customfield_10')); // customfield_1 is a prefix of it: still added
    addWarning(w, 'contexts: another dropped one');
    expect(w).toHaveLength(MAX_WARNINGS + 2);
    expect(w[MAX_WARNINGS]).toBe('contexts: the contexts of 3 more fields could not be read (400, 404), so where they apply is unknown: of customfield_1; of customfield_2; of customfield_10;');
    expect(w[MAX_WARNINGS + 1]).toBe('… and 2 more warnings not kept');
    for (const id of ['customfield_1', 'customfield_2', 'customfield_10']) expect(engineSeesUnread(w, id)).toBe(true);
    expect(engineSeesUnread(w, 'customfield_3')).toBe(false);
  });

  it('does not repeat a field already named by a kept warning, and a line made earlier (a resumed stage) is extended', () => {
    const w: string[] = [unread(400, 'the context list', 'customfield_7')];
    for (let i = 1; i < MAX_WARNINGS; i++) addWarning(w, `contexts: note ${i}`);
    addWarning(w, unread(404, 'the project mapping', 'customfield_7'));
    expect(w).toHaveLength(MAX_WARNINGS);
    addWarning(w, unread(400, 'the context list', 'customfield_8'));
    const stored = [...w]; // the stage meta as the consumer saved it at a checkpoint
    addWarning(stored, unread(400, 'the context list', 'customfield_9'));
    expect(stored[MAX_WARNINGS]).toBe('contexts: the contexts of 2 more fields could not be read (400), so where they apply is unknown: of customfield_8; of customfield_9;');
    expect(stored).toHaveLength(MAX_WARNINGS + 1);
  });

  it('a 55-field crawl with 51 unreadable context lists: field 51 reads as unknown, not available nowhere', async () => {
    const fields = Array.from({ length: 55 }, (_, i) => field(20000 + i));
    const routes: Route[] = fields.map((f, i) =>
      i < 51
        ? { path: `/rest/api/3/field/${f.id}/context`, status: 400 }
        : { path: `/rest/api/3/field/${f.id}/context`, paged: { items: [{ id: 30000 + i, name: 'Global', isGlobalContext: true, isAnyIssueType: true }], style: 'offset', pageSize: 50 } },
    );
    const f = fakeCtx(fakeJira(routes).fetch);
    const kept: string[] = [];
    f.ctx.warn = (m) => addWarning(kept, m); // as the consumer keeps them
    await seed(f, 'fields', fields);
    expect((await contextsStage.run(f.ctx)).done).toBe(true);
    for (const fd of fields.slice(0, 51)) expect(engineSeesUnread(kept, fd.id)).toBe(true);
    for (const fd of fields.slice(51)) expect(engineSeesUnread(kept, fd.id)).toBe(false);
    expect(kept[MAX_WARNINGS]).toBe('contexts: the contexts of 1 more field could not be read (400), so where they apply is unknown: of customfield_20050;');

    // a field-configurations snapshot: both fields required in APPS and on APPS's create screen 10062
    const f1 = fields[0]!.id;
    const f51 = fields[50]!.id;
    const snap = emptySnapshot('r', '2026-12-20T00:00:00.000Z');
    snap.projects = [APPS];
    snap.fields = fields;
    snap.contexts = await f.ctx.read('contexts');
    snap.stages.fieldSchemes = meta('fieldSchemes', 'skipped', ['fieldSchemes: 404 on first call /rest/api/3/config/fieldschemes; x']);
    snap.stages.contexts = meta('contexts', 'done', kept);
    for (const s of ['projects', 'fields', 'screens', 'fieldConfigs'] as const) snap.stages[s] = meta(s, 'done', []);
    snap.screens = [{ id: '10062', name: 'APPS create', description: null }];
    snap.screenFieldUses = [{ fieldId: f1, screenId: '10062' }, { fieldId: f51, screenId: '10062' }];
    snap.screenSchemes = [{ id: '10056', name: 'APPS SS', screens: { default: '10062', create: '10062', edit: '10062', view: '10062' }, issueTypeScreenSchemeIds: ['10044'] }];
    snap.issueTypeScreenSchemes = [{ id: '10044', name: 'APPS ITSS', projectIds: ['10036'] }];
    snap.fieldConfigs = [{ id: '10000', name: 'Default', isDefault: true }];
    snap.fieldConfigItems = [
      { configId: '10000', fieldId: f1, isHidden: false, isRequired: true, renderer: null },
      { configId: '10000', fieldId: f51, isHidden: false, isRequired: true, renderer: null },
    ];
    snap.fieldConfigSchemes = [{ id: 'default', name: 'default', projectIds: ['10036'], configIds: ['10000'] }];
    const ix = buildIndex(snap);
    expect(ix.fieldModel).toBe('fieldConfigurations');
    expect(ix.availabilityIn(f1, '10036')).toBe('unknown');
    expect(ix.availabilityIn(f51, '10036')).toBe('unknown');
    // the same failure gives the same answer for field 1 and field 51 (before the fix field 51 read NONE)
    const effects = (id: string) => impactOf(snap, id, { kind: 'removeFromScreen', screenId: '10062' }).groups.flatMap((g) => g.items.map((i) => i.effect));
    expect(effects(f51)).toEqual(effects(f1));
    expect(effects(f51)).not.toContain('NONE');
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// boards: the board's filter is not among the filters read
// ---------------------------------------------------------------------------------------------------------------------

const F10052: FilterRec = { id: '10052', name: 'Open S1 incidents', jql: 'project in (APPS, ITS) AND cf[10114] = S1', sharing: 'project', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 };
const LATE_PATH = '/rest/api/3/filter/10099?overrideSharePermissions=true';

function boardRoutes(boards: { id: number; filterId: string; projects: unknown[] }[], late: Route | null): Route[] {
  return [
    { path: '/rest/agile/1.0/board?includePrivate=true', paged: { items: boards.map((b) => ({ id: b.id, name: `Board ${b.id}`, type: 'kanban', location: { projectId: 10036, projectKey: 'APPS' } })), style: 'offset', pageSize: 50 } },
    { path: '/rest/agile/1.0/board?projectTypeLocation=service_desk&includePrivate=true', paged: { items: [], style: 'offset', pageSize: 50 } },
    ...boards.flatMap((b): Route[] => [
      { path: `/rest/agile/1.0/board/${b.id}/configuration`, body: { id: b.id, name: `Board ${b.id}`, type: 'kanban', filter: { id: b.filterId } } },
      { path: `/rest/agile/1.0/board/${b.id}/quickfilter`, paged: { items: [], style: 'offset', pageSize: 50 } },
      { path: `/rest/agile/1.0/board/${b.id}/project`, paged: { items: b.projects, style: 'offset', pageSize: 50 } },
    ]),
    ...(late ? [late] : []),
  ];
}

async function runBoards(routes: Route[], projects: ProjectRec[] = [APPS]) {
  const jira = fakeJira(routes);
  const f = fakeCtx(jira.fetch);
  await seed(f, 'projects', projects);
  await seed(f, 'fields', [field(10114)]);
  await seed(f, 'systemFields', []);
  await seed(f, 'filters', [F10052]);
  await seed(f, 'jqlFieldRefs', []);
  const r = await boardsStage.run(f.ctx);
  return { f, jira, r, boards: await f.ctx.read('boards') };
}

describe('boards: a board whose filter is not among the filters read', () => {
  it('warns with the status when the filter cannot be read, even though Jira lists the board\'s projects', async () => {
    // the test site read-only probe, 20 Dec 2026: GET /rest/api/3/filter/10099?overrideSharePermissions=true answers 404
    const { f, r, boards } = await runBoards(boardRoutes([{ id: 42, filterId: '10099', projects: [{ id: '10036', key: 'APPS' }] }], { path: LATE_PATH, status: 404 }));
    expect(r).toEqual({ done: true, count: 1 });
    expect(boards[0]?.filterId).toBe('10099');
    expect(boards[0]?.projectIds).toEqual(['10036']);
    expect(f.warnings).toEqual([`boards: 404 on ${LATE_PATH}; the filter of board 42 (Board 42) is not among the filters read and could not be read: the fields its JQL names are not known`]);
    // the report's "partly read" line picks it up
    expect(gapWarnings(meta('boards', 'done', f.warnings))).toEqual(f.warnings);
  });

  it('when the filter can be read by id, warns that its fields are not in the reports and takes the board\'s projects from its JQL', async () => {
    const PAPI: ProjectRec = { id: '10037', key: 'PAPI', name: 'Platform API', typeKey: 'software', simplified: false };
    const late: Route = { path: LATE_PATH, body: { id: '10099', name: 'Late incidents', jql: 'project = PAPI AND cf[10114] = S1', owner: { accountId: 'a', displayName: 'Ana' }, sharePermissions: [] } };
    const { f, boards } = await runBoards(boardRoutes([{ id: 42, filterId: '10099', projects: [] }], late), [APPS, PAPI]);
    expect(boards[0]?.projectIds).toEqual(['10037']);
    expect(f.warnings).toEqual(['boards: the filter 10099 (Late incidents) of board 42 (Board 42) is not among the filters read: its JQL was read for the board\'s projects only, so the fields it names are not in the reports']);
  });

  it('reads a missing filter once for several boards, warns for each board, and makes no call for a filter that was read', async () => {
    const { f, jira } = await runBoards(boardRoutes([
      { id: 42, filterId: '10099', projects: [{ id: '10036' }] },
      { id: 44, filterId: '10099', projects: [{ id: '10036' }] },
      { id: 45, filterId: '10052', projects: [{ id: '10036' }] },
    ], { path: LATE_PATH, status: 404 }));
    expect(jira.calls.filter((c) => c.startsWith('/rest/api/3/filter/'))).toEqual([LATE_PATH]);
    expect(f.warnings.map((w) => /board (\d+)/.exec(w)?.[1])).toEqual(['42', '44']);
  });
});
