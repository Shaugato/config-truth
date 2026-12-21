import { describe, expect, it } from 'vitest';
import { runCrawlEvent, wasSkipped } from '../../src/crawl/consumer';
import { NO_DESK_VISIBLE, notAdminWarning, requestTypesStage, unseenDeskWarning } from '../../src/crawl/request-types';
import { gapWarnings } from '../../src/impact/text';
import { impactOf } from '../../src/impact/engine';
import type { CrawlStatus, RequestTypeRec } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { QF, QRT, QS, quillbrookFieldSchemesSnapshot } from '../impact/fixtures-fs';
import { RT_21_FIELDS_RAW, RT_22_FIELDS_RAW, SERVICE_DESKS_RAW, SUP_REQUEST_TYPES_RAW } from '../fixtures/jira/service-desk';
import { PROJECTS } from '../fixtures/jira/site';
import { RUN_ID, fakeCtx, seed } from './fake-ctx';
import type { FakeCtx } from './fake-ctx';
import { fakeJira } from './fake-jira';
import type { Route } from './fake-jira';

const routes: Route[] = [
  { path: '/rest/servicedeskapi/servicedesk', paged: { items: SERVICE_DESKS_RAW, style: 'servicedesk', pageSize: 50 } },
  { path: '/rest/servicedeskapi/servicedesk/1/requesttype', paged: { items: SUP_REQUEST_TYPES_RAW, style: 'servicedesk', pageSize: 2 } },
  { path: '/rest/servicedeskapi/servicedesk/1/requesttype/21/field?expand=hiddenFields', body: RT_21_FIELDS_RAW },
  { path: '/rest/servicedeskapi/servicedesk/1/requesttype/22/field?expand=hiddenFields', body: RT_22_FIELDS_RAW },
  // request type 23: its fields answer 404
];

const EXPECTED: RequestTypeRec[] = [
  { serviceDeskId: '1', projectId: '10001', projectKey: 'SUP', id: '21', name: 'Report a problem', issueTypeId: '10004', groupIds: ['1'], portalFieldIds: ['customfield_10001', 'customfield_10003'], requiredFieldIds: ['customfield_10001'], hiddenFieldIds: ['customfield_10002'] },
  { serviceDeskId: '1', projectId: '10001', projectKey: 'SUP', id: '22', name: 'Ask a question', issueTypeId: '10005', groupIds: ['1'], portalFieldIds: [], requiredFieldIds: [], hiddenFieldIds: [] },
];
// request type 23's form answers 404, so it is left out rather than recorded as a form with no custom field

describe('requestTypes stage', () => {
  it('writes every request type with its visible, required and hidden custom fields', async () => {
    const jira = fakeJira(routes);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    expect(await requestTypesStage.run(f.ctx)).toEqual({ done: true, count: 2 });
    expect(await f.ctx.read('requestTypes')).toEqual(EXPECTED);
    expect(f.warnings).toEqual([
      'requestTypes: 404 on /rest/servicedeskapi/servicedesk/1/requesttype/23/field?expand=hiddenFields; the form fields of request type 23 (Legacy request) in SUP could not be read, so it is left out',
    ]);
    expect(jira.calls.filter((c) => c.includes('/requesttype?'))).toHaveLength(2);
    expect(jira.calls[0]).toBe('/rest/servicedeskapi/servicedesk?start=0&limit=50');
  });

  it('keeps each request type\'s issue type and request type groups from the list, ids as strings', async () => {
    const jira = fakeJira([
      { path: '/rest/servicedeskapi/servicedesk', paged: { items: SERVICE_DESKS_RAW, style: 'servicedesk', pageSize: 50 } },
      // Jira sends ids as strings; a number form is normalised, and a missing issueTypeId stays null
      { path: '/rest/servicedeskapi/servicedesk/1/requesttype', paged: { items: [{ id: 21, name: 'Report a problem', issueTypeId: 10004, groupIds: [1, '2', 1] }, { id: '24', name: 'No type' }], style: 'servicedesk', pageSize: 50 } },
      { path: '/rest/servicedeskapi/servicedesk/1/requesttype/21/field?expand=hiddenFields', body: RT_22_FIELDS_RAW },
      { path: '/rest/servicedeskapi/servicedesk/1/requesttype/24/field?expand=hiddenFields', body: RT_22_FIELDS_RAW },
    ]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    await requestTypesStage.run(f.ctx);
    expect((await f.ctx.read('requestTypes')).map((r) => [r.id, r.issueTypeId, r.groupIds])).toEqual([
      ['21', '10004', ['1', '2']],
      ['24', null, []],
    ]);
  });

  it('checkpoints inside a desk and resumes without duplicates', async () => {
    const jira = fakeJira(routes);
    const first = fakeCtx(jira.fetch, { outOfTimeAfter: 1 });
    await seed(first, 'projects', PROJECTS);
    expect(await requestTypesStage.run(first.ctx)).toEqual({ done: false, cursor: '1:1:21', count: 1 });
    const second = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '1:1:21', outOfTimeAfter: 1 });
    expect(await requestTypesStage.run(second.ctx)).toEqual({ done: false, cursor: '2:1:22', count: 2 });
    const third = fakeCtx(jira.fetch, { store: first.store, kvs: first.kvs, cursor: '2:1:22' });
    expect(await requestTypesStage.run(third.ctx)).toEqual({ done: true, count: 2 });
    expect(await third.ctx.read('requestTypes')).toEqual(EXPECTED);
    expect(jira.calls.filter((c) => c.includes('/21/field'))).toHaveLength(1);
  });

  it('skips the stage on a 404 first call (no Jira Service Management)', async () => {
    const jira = fakeJira([{ path: '/rest/servicedeskapi/servicedesk', status: 404 }]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    expect(await requestTypesStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(await f.ctx.read('requestTypes')).toEqual([]);
    expect(f.warnings[0]).toMatch(/^requestTypes: 404 on first call \/rest\/servicedeskapi\/servicedesk\?start=0&limit=50; Jira Service Management/);
  });

  it('treats a 403 on one desk\'s request types or one type\'s fields as a warning for that item and goes on', async () => {
    const HR_DESK = { id: '2', projectId: '10005', projectName: 'People Ops', projectKey: 'HR' };
    const jira = fakeJira([
      { path: '/rest/servicedeskapi/servicedesk', paged: { items: [HR_DESK, ...SERVICE_DESKS_RAW], style: 'servicedesk', pageSize: 50 } },
      // the app is not an agent on the HR desk: its request types are forbidden
      { path: '/rest/servicedeskapi/servicedesk/2/requesttype', status: 403, body: { errorMessage: 'You are not an agent' } },
      { path: '/rest/servicedeskapi/servicedesk/1/requesttype', paged: { items: SUP_REQUEST_TYPES_RAW, style: 'servicedesk', pageSize: 50 } },
      { path: '/rest/servicedeskapi/servicedesk/1/requesttype/21/field?expand=hiddenFields', body: RT_21_FIELDS_RAW },
      { path: '/rest/servicedeskapi/servicedesk/1/requesttype/22/field?expand=hiddenFields', status: 403 },
      { path: '/rest/servicedeskapi/servicedesk/1/requesttype/23/field?expand=hiddenFields', status: 404 },
    ]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', PROJECTS);
    expect(await requestTypesStage.run(f.ctx)).toEqual({ done: true, count: 1 });
    // 22 (403) and 23 (404) are left out: an unread form must not look like a form with no custom field
    expect(await f.ctx.read('requestTypes')).toEqual(EXPECTED.slice(0, 1));
    expect(f.warnings).toEqual([
      'requestTypes: 403 on /rest/servicedeskapi/servicedesk/2/requesttype; the request types of service desk 2 (HR) could not be listed; the app may not read this service desk: give the app a project role with the Administer projects permission on HR (the Service Desk Team role makes it only an agent, which is not enough)',
      'requestTypes: 403 on /rest/servicedeskapi/servicedesk/1/requesttype/22/field?expand=hiddenFields; the form fields of request type 22 (Ask a question) in SUP could not be read, so it is left out; the app may not read this service desk: give the app a project role with the Administer projects permission on SUP (the Service Desk Team role makes it only an agent, which is not enough)',
      'requestTypes: 404 on /rest/servicedeskapi/servicedesk/1/requesttype/23/field?expand=hiddenFields; the form fields of request type 23 (Legacy request) in SUP could not be read, so it is left out',
    ]);
  });

  it('warns when no desk is visible although the site has a JSM project, and stays quiet when it has none', async () => {
    const empty = (): Route => ({ path: '/rest/servicedeskapi/servicedesk', paged: { items: [], style: 'servicedesk', pageSize: 50 } });
    const withJsm = fakeCtx(fakeJira([empty()]).fetch);
    await seed(withJsm, 'projects', PROJECTS);
    expect(await requestTypesStage.run(withJsm.ctx)).toEqual({ done: true, count: 0 });
    expect(withJsm.warnings).toEqual([NO_DESK_VISIBLE]);
    expect(NO_DESK_VISIBLE).toBe('requestTypes: no service desk is visible to the app; give the app a project role with the Administer projects permission on each service desk project (the Service Desk Team role makes it only an agent, which is not enough)');

    const withoutJsm = fakeCtx(fakeJira([empty()]).fetch);
    await seed(withoutJsm, 'projects', PROJECTS.filter((p) => p.typeKey !== 'service_desk'));
    expect(await requestTypesStage.run(withoutJsm.ctx)).toEqual({ done: true, count: 0 });
    expect(withoutJsm.warnings).toEqual([]);
  });

  it('leaves out a request type whose form answered 403, so making a field required does not claim the form breaks', async () => {
    const ITS = [{ id: '34', projectId: '10039', projectKey: 'ITS' }];
    const TYPES = [{ id: QRT.submit, name: 'Submit a request or incident', issueTypeId: '10049', groupIds: ['34'] }];
    const FORM = '/rest/servicedeskapi/servicedesk/34/requesttype/36/field?expand=hiddenFields';
    const base: Route[] = [
      { path: '/rest/servicedeskapi/servicedesk', paged: { items: ITS, style: 'servicedesk', pageSize: 50 } },
      { path: '/rest/servicedeskapi/servicedesk/34/requesttype', paged: { items: TYPES, style: 'servicedesk', pageSize: 50 } },
    ];
    // the site's one service-desk project is ITS, whose desk is visible
    const projects = [...PROJECTS.filter((p) => p.typeKey !== 'service_desk'), { id: '10039', key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', simplified: false }];
    const refused = fakeCtx(fakeJira([...base, { path: FORM, status: 403 }]).fetch);
    await seed(refused, 'projects', projects);
    expect(await requestTypesStage.run(refused.ctx)).toEqual({ done: true, count: 0 });
    expect(await refused.ctx.read('requestTypes')).toEqual([]);
    expect(refused.warnings).toEqual([
      `requestTypes: 403 on ${FORM}; the form fields of request type 36 (Submit a request or incident) in ITS could not be read, so it is left out; the app may not read this service desk: give the app a project role with the Administer projects permission on ITS (the Service Desk Team role makes it only an agent, which is not enough)`,
    ]);

    // the same form, readable, shows Customer impact
    const readable = fakeCtx(fakeJira([...base, { path: FORM, body: { requestTypeFields: [{ fieldId: 'summary', visible: true, required: true }, { fieldId: QF.customerImpact, visible: true, required: false }] } }]).fetch);
    await seed(readable, 'projects', projects);
    await requestTypesStage.run(readable.ctx);
    expect((await readable.ctx.read('requestTypes')).map((r) => [r.id, r.portalFieldIds])).toEqual([[QRT.submit, [QF.customerImpact]]]);

    // the engine over what the 403 crawl stored: no BREAKS F-28 for request type 36
    const snap = quillbrookFieldSchemesSnapshot();
    snap.requestTypes = await refused.ctx.read('requestTypes');
    const rep = impactOf(snap, QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const portal = rep.groups.find((g) => g.area === 'portal')?.items ?? [];
    expect(portal.filter((i) => i.objectId === QRT.submit && i.effect === 'BREAKS')).toEqual([]);
  });
});

/** Runs the real requestTypes stage through the consumer, the other stages already done. */
async function throughConsumer(routes: Route[]): Promise<{ f: FakeCtx; meta: CrawlStatus['stages']['requestTypes'] }> {
  const jira = fakeJira(routes);
  const f = fakeCtx(jira.fetch);
  await seed(f, 'projects', [{ id: '10039', key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', simplified: false }]);
  const run: CrawlStatus = { runId: RUN_ID, startedAt: '2026-12-20T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(RUN_ID, '').stages, lastEventAt: null };
  for (const s of STAGES) if (s !== 'requestTypes') run.stages[s].status = 'done';
  await f.store.setCurrent(run);
  let t = Date.parse('2026-12-20T00:00:00.000Z');
  await runCrawlEvent({ runId: RUN_ID, stage: 'requestTypes' }, { store: f.store, fetch: jira.fetch, runners: [requestTypesStage], enqueue: async () => undefined, now: () => new Date((t += 10)) });
  return { f, meta: (await f.store.getCurrent())!.stages.requestTypes };
}

describe('requestTypes: a service-desk project whose desk the app cannot see', () => {
  const ITS_DESK = { id: '34', projectId: '10039', projectKey: 'ITS' };
  const SITE = [
    { id: '10039', key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', simplified: false },
    { id: '10050', key: 'HR', name: 'HR desk', typeKey: 'service_desk', simplified: false },
    { id: '10051', key: 'FAC', name: 'Facilities', typeKey: 'service_desk', simplified: false },
    { id: '10036', key: 'APPS', name: 'Quillbrook Apps', typeKey: 'software', simplified: false },
  ];
  const routesWith = (desks: unknown[]): Route[] => [
    { path: '/rest/servicedeskapi/servicedesk', paged: { items: desks, style: 'servicedesk', pageSize: 50 } },
    { path: '/rest/servicedeskapi/servicedesk/34/requesttype', paged: { items: [{ id: '39', name: 'Report an incident', issueTypeId: '10049', groupIds: [] }], style: 'servicedesk', pageSize: 50 } },
    { path: '/rest/servicedeskapi/servicedesk/34/requesttype/39/field?expand=hiddenFields', body: { requestTypeFields: [{ fieldId: 'customfield_10114', visible: true, required: true }] } },
  ];

  it('warns once per unseen project when another desk is visible, and still reads the visible desk', async () => {
    const f = fakeCtx(fakeJira(routesWith([ITS_DESK])).fetch);
    await seed(f, 'projects', SITE);
    expect(await requestTypesStage.run(f.ctx)).toEqual({ done: true, count: 1 });
    expect(f.warnings).toEqual([unseenDeskWarning('HR'), unseenDeskWarning('FAC')]);
    expect(unseenDeskWarning('HR')).toBe('requestTypes: no service desk of project HR is visible to the app, so its request types are not read; give the app a project role with the Administer projects permission on HR (the Service Desk Team role makes it only an agent, which is not enough)');
    expect((await f.ctx.read('requestTypes')).map((r) => r.id)).toEqual(['39']);
    // the consumer keeps it done (something was read), with the gap among its warnings
    const meta = { stage: 'requestTypes' as const, status: 'running' as const, startedAt: null, finishedAt: null, count: 1, calls: 0, warnings: f.warnings, error: null };
    expect(wasSkipped('requestTypes', meta)).toBe(false);
    // and marks it skipped when that leaves nothing read
    expect(wasSkipped('requestTypes', { ...meta, count: 0, warnings: [unseenDeskWarning('HR')] })).toBe(true);
  });

  it('matches a desk to its project by id, or by key when the desk has no project id, and says nothing when every desk is seen', async () => {
    const f = fakeCtx(fakeJira(routesWith([ITS_DESK, { id: '40', projectId: '10050' }, { id: '41', projectKey: 'FAC' }])).fetch);
    await seed(f, 'projects', SITE);
    await requestTypesStage.run(f.ctx);
    expect(f.warnings.filter((w) => /is visible to the app/.test(w))).toEqual([]);
  });

  it('keeps the single NO_DESK_VISIBLE line when no desk at all is visible', async () => {
    const f = fakeCtx(fakeJira(routesWith([])).fetch);
    await seed(f, 'projects', SITE);
    expect(await requestTypesStage.run(f.ctx)).toEqual({ done: true, count: 0 });
    expect(f.warnings).toEqual([NO_DESK_VISIBLE]);
  });
});

describe('requestTypes stage that read nothing because it was refused', () => {
  const DESK: Route = { path: '/rest/servicedeskapi/servicedesk', paged: { items: [{ id: '34', projectId: '10039', projectKey: 'ITS' }], style: 'servicedesk', pageSize: 50 } };

  it.each([
    ['every desk\'s request type list answers 403', [DESK, { path: '/rest/servicedeskapi/servicedesk/34/requesttype', status: 403 }]],
    ['every form answers 403', [DESK, { path: '/rest/servicedeskapi/servicedesk/34/requesttype', paged: { items: [{ id: '36', name: 'Submit a request or incident' }, { id: '39', name: 'Report an incident' }], style: 'servicedesk', pageSize: 50 } }, { path: /\/requesttype\/\d+\/field/, status: 403 }]],
    ['no desk is visible although ITS is a service desk project', [{ path: '/rest/servicedeskapi/servicedesk', paged: { items: [], style: 'servicedesk', pageSize: 50 } }]],
  ] as const)('is skipped, not done, when %s, and Not covered names request types', async (_what, routes) => {
    const { meta } = await throughConsumer([...routes] as Route[]);
    expect(meta).toMatchObject({ status: 'skipped', count: 0 });
    expect(meta.warnings.length).toBeGreaterThan(0);

    const snap = quillbrookFieldSchemesSnapshot();
    snap.stages.requestTypes = meta;
    snap.requestTypes = [];
    const rep = impactOf(snap, QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    expect(rep.notCovered.filter((l) => /^Request types were not read: /.test(l))).toHaveLength(1);
  });

  it('stays done when one request type was read and another refused', async () => {
    const { meta } = await throughConsumer([
      DESK,
      { path: '/rest/servicedeskapi/servicedesk/34/requesttype', paged: { items: [{ id: '36', name: 'Submit a request or incident' }, { id: '39', name: 'Report an incident' }], style: 'servicedesk', pageSize: 50 } },
      { path: '/rest/servicedeskapi/servicedesk/34/requesttype/36/field?expand=hiddenFields', status: 403 },
      { path: '/rest/servicedeskapi/servicedesk/34/requesttype/39/field?expand=hiddenFields', body: { requestTypeFields: [{ fieldId: 'summary', visible: true, required: true }] } },
    ]);
    expect(meta).toMatchObject({ status: 'done', count: 1 });
    expect(meta.warnings).toHaveLength(1);
  });
});

describe('requestTypes: a desk where the app is only an agent', () => {
  const ITS_DESK = { id: '34', projectId: '10039', projectKey: 'ITS' };
  const PERMS = '/rest/api/3/mypermissions?projectId=10039&permissions=ADMINISTER_PROJECTS';
  const perms = (have: boolean): Route => ({ path: PERMS, body: { permissions: { ADMINISTER_PROJECTS: { key: 'ADMINISTER_PROJECTS', havePermission: have } } } });
  const desk = (types: unknown[]): Route[] => [
    { path: '/rest/servicedeskapi/servicedesk', paged: { items: [ITS_DESK], style: 'servicedesk', pageSize: 50 } },
    { path: '/rest/servicedeskapi/servicedesk/34/requesttype', paged: { items: types, style: 'servicedesk', pageSize: 50 } },
    // as an agent, the form shows no hidden field: nothing in the answer says one was left out
    { path: '/rest/servicedeskapi/servicedesk/34/requesttype/39/field?expand=hiddenFields', body: { requestTypeFields: [{ fieldId: 'summary', visible: true, required: true }] } },
  ];
  const ONE_TYPE = [{ id: '39', name: 'Report an incident', issueTypeId: '10049', groupIds: [] }];

  it('warns that hidden form fields and restricted request types are not read, and Not covered names it (agent-only desk)', async () => {
    const jira = fakeJira([...desk(ONE_TYPE), perms(false)]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', [{ id: '10039', key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', simplified: false }]);
    expect(await requestTypesStage.run(f.ctx)).toEqual({ done: true, count: 1 });
    expect(jira.calls).toContain(PERMS);
    expect(f.warnings).toEqual([notAdminWarning('ITS', '34')]);
    expect(notAdminWarning('ITS', '34')).toBe(
      'requestTypes: no hidden form field or restricted request type of project ITS is visible to the app, so any there are not in the reports: Jira shows them only to a desk administrator, and the app does not have the Administer projects permission on ITS; to read them, give the app a project role with the Administer projects permission on ITS (the Service Desk Team role makes it only an agent, which is not enough)',
    );

    // through the consumer the stage is done (a request type was read), but every report says it is partly read
    const { meta } = await throughConsumer([...desk(ONE_TYPE), perms(false)]);
    expect(meta).toMatchObject({ status: 'done', count: 1 });
    expect(gapWarnings(meta)).toEqual([notAdminWarning('ITS', '34')]);
    const snap = quillbrookFieldSchemesSnapshot();
    snap.stages.requestTypes = meta;
    const rep = impactOf(snap, QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    expect(rep.notCovered.filter((l) => l.startsWith('Request types: partly read: no hidden form field or restricted request type of project ITS is visible to the app'))).toHaveLength(1);
  });

  it('is skipped when the agent-only desk lists no request type at all (every one may be restricted)', async () => {
    const { meta } = await throughConsumer([...desk([]), perms(false)]);
    expect(meta).toMatchObject({ status: 'skipped', count: 0 });
    expect(meta.warnings).toEqual([notAdminWarning('ITS', '34')]);
  });

  it('says nothing when the app may administer the desk\'s project', async () => {
    const jira = fakeJira([...desk(ONE_TYPE), perms(true)]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', [{ id: '10039', key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', simplified: false }]);
    expect(await requestTypesStage.run(f.ctx)).toEqual({ done: true, count: 1 });
    expect(jira.calls.filter((c) => c.startsWith('/rest/api/3/mypermissions'))).toEqual([PERMS]);
    expect(f.warnings).toEqual([]);
  });

  it('warns when Jira refuses to say whether the app administers the desk, and stays quiet on a 404 (project gone)', async () => {
    const refused = fakeCtx(fakeJira([...desk(ONE_TYPE), { path: PERMS, status: 403 }]).fetch);
    await seed(refused, 'projects', []);
    await requestTypesStage.run(refused.ctx);
    expect(refused.warnings).toEqual([
      `requestTypes: 403 on ${PERMS}; whether the app is a desk administrator on ITS could not be read, so hidden form fields and restricted request types there may be missing from the reports`,
    ]);
    expect(gapWarnings({ ...emptySnapshot(RUN_ID, '').stages.requestTypes, status: 'done', count: 1, warnings: refused.warnings })).toEqual(refused.warnings);

    const gone = fakeCtx(fakeJira(desk(ONE_TYPE)).fetch);
    await seed(gone, 'projects', []);
    expect(await requestTypesStage.run(gone.ctx)).toEqual({ done: true, count: 1 });
    expect(gone.warnings).toEqual([]);
  });

  it('asks by project key when the desk names no project id, and checks a desk only once its request types are listed', async () => {
    const byKey = '/rest/api/3/mypermissions?projectKey=ITS&permissions=ADMINISTER_PROJECTS';
    const jira = fakeJira([
      { path: '/rest/servicedeskapi/servicedesk', paged: { items: [{ id: '34', projectKey: 'ITS' }, { id: '35', projectId: '10040', projectKey: 'HR' }], style: 'servicedesk', pageSize: 50 } },
      { path: '/rest/servicedeskapi/servicedesk/34/requesttype', paged: { items: [], style: 'servicedesk', pageSize: 50 } },
      { path: '/rest/servicedeskapi/servicedesk/35/requesttype', status: 403 },
      { path: byKey, body: { permissions: { ADMINISTER_PROJECTS: { havePermission: true } } } },
    ]);
    const f = fakeCtx(jira.fetch);
    await seed(f, 'projects', []);
    await requestTypesStage.run(f.ctx);
    expect(jira.calls.filter((c) => c.startsWith('/rest/api/3/mypermissions'))).toEqual([byKey]);
  });
});
