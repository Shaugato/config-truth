// Regression tests for the impact engine.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { CONFIG, F, P, SCREEN, quillbrookSnapshot } from '../fixtures/snapshot';
import { QBOARD, QF, QFILTER, QP, QRT, QS, QSCREEN, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const WF_NAME = 'Quillbrook incident workflow';
const transition = (r: ImpactReport, id: string): ImpactItem | undefined => items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/${id}`);
const fitsContract = (r: ImpactReport): void => {
  for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
};

/** The workflows' projects not known: the projectUsages read failed ('failed'), or the stage only dropped warnings ('maybe'). */
function unread(s: Snapshot, ids: readonly string[], why: 'failed' | 'maybe'): Snapshot {
  s.workflows = s.workflows.map((w) => (ids.includes(w.id) ? { ...w, projectIds: [] } : w));
  s.stages.workflows.warnings = why === 'maybe'
    ? ['… and 3 more warnings not kept']
    : ids.map((id) => `workflows: 404 on /rest/api/3/workflow/${encodeURIComponent(id)}/projectUsages; the projects using workflow ${s.workflows.find((w) => w.id === id)?.name ?? id} could not be read`);
  return s;
}

const MAYBE_WORDS = `workflow "${WF_NAME}" lists no project, but the workflows stage did not keep all its warnings, so whether its projects were read is not known`;

describe('make required, no-group request type whose project create screen lacks the field: the form alone is the reason', () => {
  it('scheme 35, Effort points: 38 and 39 give the form as the reason, and the create screen as a clause of its own', () => {
    const r = impactOf(fs(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    for (const [id, name] of [[QRT.emailed, 'Emailed request'], [QRT.report, 'Report an incident']] as const) {
      const row = items(r, 'portal').find((i) => i.objectId === id)!;
      expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-28', summary: 'If a channel uses its form, its requests are expected to be refused' });
      expect(row.consequence).toBe(`The request form of "${name}" does not show the field, which becomes required: Jira refuses a create without "Effort points" ("Effort points is required.", the wording Jira gave when a REST create left out a different required field), so requests raised through that form cannot supply it and are expected to be refused (the form itself was not tested); the request type has no request type group, so customers never see that form; the create screen of ITS ("Quillbrook incident screen") does not show the field either, as the project's create-screen row says; which channels use this form (email, if one is set up) was not read`);
      // the create screen is never part of the reason the form cannot supply the field
      expect(row.consequence).not.toMatch(/does not show (it|the field) either, so/);
      expect(row.consequence).not.toContain('so a request of type');
    }
  });

  it('the same opening as the row for a project whose create screen shows the field (Severity)', () => {
    const lack = items(impactOf(fs(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'portal').find((i) => i.objectId === QRT.emailed)!;
    const shows = items(impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'portal').find((i) => i.objectId === QRT.emailed)!;
    const lead = (c: string): string => c.replace(/"(Effort points|Severity)"/g, '"F"').replace(/(Effort points|Severity) is required\./g, 'F is required.').split('; the create screen')[0]!;
    expect(lead(lack.consequence)).toBe(lead(shows.consequence));
    expect(shows.consequence).toContain('; the create screen of ITS ("Quillbrook incident screen") shows the field, so a create there can still supply the field;');
  });

  it('some create screens lack the field: that clause is its own too', () => {
    const s = fs();
    // a second screen scheme of ITS's issue type screen scheme creates on a screen that shows Effort points
    s.screens = [...s.screens, { id: '19999', name: 'Second ITS screen', description: null }];
    s.screenFieldUses = [...s.screenFieldUses, { screenId: '19999', fieldId: QF.effortPoints }];
    s.screenSchemes = [...s.screenSchemes, { id: '19998', name: 'Second ITS screen scheme', screens: { default: '19999', create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10044'] }];
    const r = impactOf(s, QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const row = items(r, 'portal').find((i) => i.objectId === QRT.emailed)!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toMatch(/^The request form of "Emailed request" does not show the field, which becomes required: /);
    expect(row.consequence).toContain('; some create screens of ITS ("Quillbrook incident screen") do not show the field either (');
    expect(row.consequence).not.toMatch(/either[^;]*, so /);
  });
});

describe('remove from a field scheme, a board located in a project of R that may use another scheme keeps its location caveat', () => {
  /** APPS listed on scheme 1 too (scheme 36 also holds Story Points there), board 40 located in APPS showing APPS and PAPI. */
  function apsOnDefault(): Snapshot {
    const s = fs();
    s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === QS.defaultScheme ? { ...x, projectIds: [...x.projectIds, QP.APPS] } : x));
    // its filter names both projects: a filter naming only PAPI would show no issue from its location APPS
    s.filters = s.filters.map((f) => (f.id === QFILTER.papiBoard ? { ...f, jql: 'project in (APPS, PAPI) ORDER BY Rank ASC' } : f));
    s.boards = s.boards.map((b) => (b.id === QBOARD.papi ? { ...b, projectKey: 'APPS', projectId: QP.APPS, projectIds: [QP.APPS, QP.PAPI] }
      // board 43 stays located in PAPI, which uses the scheme, and shows APPS too
      : b.id === QBOARD.platform ? { ...b, projectIds: [QP.PAPI, QP.PDASH, QP.APPS] } : b));
    return s;
  }

  it('Story Points out of scheme 1: board 40 (located in APPS, which may keep it) says the untested case holds if APPS uses the scheme', () => {
    const r = impactOf(apsOnDefault(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.papi)!;
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-13' });
    expect(board.consequence).toContain('APPS may use another field scheme that holds the field, and then keeps it');
    expect(board.consequence).toContain('; the board is located in APPS; if APPS uses "Default Field Scheme", the location lacks the field, and what Jira does with a board whose location lacks the field was not tested');
    // a board located in a project of R known to use the scheme keeps the plain caveat
    const platform = items(r, 'boards').find((i) => i.objectId === QBOARD.platform)!;
    expect(platform).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-13' });
    expect(platform.consequence).toContain('; the board is located in PAPI, and what Jira does with a board whose location lacks the field was not tested');
    expect(platform.consequence).not.toContain('if PAPI uses');
    fitsContract(r);
  });

  it('a board located outside R that keeps the field still gets no location caveat', () => {
    const s = fs();
    // board 43 located in APPS (scheme 36 holds Story Points there), showing PAPI too
    s.boards = s.boards.map((b) => (b.id === QBOARD.platform ? { ...b, projectKey: 'APPS', projectId: QP.APPS, projectIds: [QP.APPS, QP.PAPI] } : b));
    const board = items(impactOf(s, QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme }), 'boards').find((i) => i.objectId === QBOARD.platform)!;
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-13' });
    expect(board.consequence).toContain('the field stays in APPS, where the board is located');
    expect(board.consequence).not.toContain('what Jira does with a board whose location lacks the field was not tested');
  });
});

describe('the scheme row lists only the projects of R when the scheme gives the field only some work types', () => {
  // scheme 1 holds Story Points only on Epic and Story; PDASH has Task and Sub-task only, so it is not in R
  const scheme = (r: ImpactReport): ImpactItem => items(r, 'fieldSchemes').find((i) => i.objectId === QS.defaultScheme)!;
  const data = (r: ImpactReport): ImpactItem => items(r, 'data')[0]!;
  const cases: Array<[string, ChangeSpec]> = [
    ['remove, no W', { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme }],
    ['remove, W = Epic and Story', { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.epic, WT.story] }],
    ['make required, no W', { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true }],
    ['make required, W = Epic and Story', { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true, workTypeIds: [WT.epic, WT.story] }],
  ];
  for (const [label, change] of cases) {
    it(`Story Points, scheme 1, ${label}: the scheme row lists PAPI only, as the data row does`, () => {
      const r = impactOf(fs(), QF.storyPoints, change);
      expect(scheme(r).projectKeys).toEqual(['PAPI']);
      expect(data(r).projectKeys).toEqual(['PAPI']);
      fitsContract(r);
    });
  }

  it('the same effective removal lists the same projects with and without W', () => {
    const noW = scheme(impactOf(fs(), QF.storyPoints, cases[0]![1]));
    const withW = scheme(impactOf(fs(), QF.storyPoints, cases[1]![1]));
    expect(noW.projectKeys).toEqual(withW.projectKeys);
    expect(noW.consequence).toBe('The field leaves "Default Field Scheme"; it is no longer available in PAPI');
  });

  it('a field the scheme holds on every work type still lists every project of the scheme', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    expect(scheme(r).projectKeys).toEqual(['PAPI', 'PDASH']);
    const req = impactOf(fs(), QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    expect(scheme(req).projectKeys).toEqual(['PAPI', 'PDASH']);
  });

  it('a row that ends the report (already optional) keeps the scheme\'s own projects', () => {
    const r = impactOf(fs(), QF.storyPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: false });
    expect(scheme(r)).toMatchObject({ effect: 'NONE', projectKeys: ['PAPI', 'PDASH'] });
  });
});

describe('a workflow that lists no project in a stage that only dropped warnings is not said to have failed', () => {
  it('delete Severity, overflow only: Reopen MAY_CHANGE, its sentence says what was seen, its summary "(projects not known)"', () => {
    const r = impactOf(unread(fs(), [WORKFLOW], 'maybe'), QF.severity, { kind: 'delete' });
    const reopen = transition(r, '41')!;
    expect(reopen).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09' });
    expect(reopen.consequence).toMatch(/^If a project uses workflow "Quillbrook incident workflow", transition "Reopen" fails while the field is in the trash/);
    expect(reopen.consequence).toMatch(/; workflow "Quillbrook incident workflow" lists no project, but the workflows stage did not keep all its warnings, so whether its projects were read, and so whether any project runs transition "Reopen", is not known$/);
    expect(reopen.summary).toBe('Reopen may fail while Severity is in the trash (projects not known)');
    for (const i of items(r, 'workflows')) {
      expect(i.consequence).not.toContain('could not be read');
      expect(i.summary).not.toContain('not read');
    }
    fitsContract(r);
  });

  it('delete Severity, the projectUsages read failed: the sentence still says it could not be read', () => {
    const reopen = transition(impactOf(unread(fs(), [WORKFLOW], 'failed'), QF.severity, { kind: 'delete' }), '41')!;
    expect(reopen.consequence).toContain('; which projects use workflow "Quillbrook incident workflow" could not be read, so whether any project runs transition "Reopen" is not known');
    expect(reopen.summary).toBe('Reopen may fail while Severity is in the trash (projects not read)');
  });

  it('every other change kind, overflow only: the rows close with what was seen, never "could not be read"', () => {
    const changes: ChangeSpec[] = [
      { kind: 'removeFromScreen', screenId: QSCREEN.incident },
      { kind: 'removeFromFieldScheme', schemeId: QS.apps },
      { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug] },
      { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true },
      { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false },
    ];
    let rows = 0;
    for (const field of [QF.severity, QF.customerImpact, QF.affectedService]) {
      for (const change of changes) {
        const r = impactOf(unread(fs(), [WORKFLOW], 'maybe'), field, change);
        for (const i of items(r, 'workflows').filter((x) => x.objectId.startsWith(`${WORKFLOW}/`))) {
          rows++;
          expect(i.consequence, `${field} ${JSON.stringify(change)} ${i.objectId}`).not.toContain('could not be read');
          expect(i.consequence.endsWith(MAYBE_WORDS), i.consequence).toBe(true);
          expect(i.summary).not.toContain('were not read');
        }
        fitsContract(r);
      }
    }
    expect(rows).toBeGreaterThan(5);
  });

  it('removeFromScreen 10062 x Severity, overflow only: the transition-screen row (no keys) says what was seen', () => {
    const row = transition(impactOf(unread(fs(), [WORKFLOW], 'maybe'), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), '21')!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-30', projectKeys: [] });
    expect(row.consequence).toMatch(/^If a project uses workflow "Quillbrook incident workflow", /);
    expect(row.consequence.endsWith(`; ${MAYBE_WORDS}`)).toBe(true);
  });
});

describe('rows of a workflow whose projects are not known keep their outcome in the summary', () => {
  it('removeFromScreen 10062 x Customer impact: Resolve says what it may block', () => {
    const row = transition(impactOf(unread(fs(), [WORKFLOW], 'failed'), QF.customerImpact, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), '31')!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-30' });
    expect(row.summary).toBe('If a project of APPS, ITS uses this workflow, Resolve may block issues without the field');
  });

  it('setRequiredInFieldScheme 35 x Severity: the Reopen post function says it may leave issues without a required value', () => {
    const row = transition(impactOf(unread(fs(), [WORKFLOW], 'failed'), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), '41')!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    expect(row.summary).toBe('If ITS uses this workflow, Reopen may leave issues without a required value');
  });

  it('setRequiredInFieldScheme 35 x Customer impact: the Start work transition-screen row says it is expected to ask for the field', () => {
    const row = transition(impactOf(unread(fs(), [WORKFLOW], 'failed'), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), '21')!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26' });
    expect(row.summary).toBe('If ITS uses this workflow, Start work is expected to ask for Customer impact');
  });

  it('NONE validator rows keep the visible change: the transition screen now marks, or stops marking, the field', () => {
    const req = transition(impactOf(unread(fs(), [WORKFLOW], 'failed'), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), '21')!;
    expect(req).toMatchObject({ effect: 'NONE', rule: 'FS-01' });
    expect(req.summary).toBe('If ITS uses this workflow, the screen of Start work now marks Severity required');
    const opt = transition(impactOf(unread(fs(), [WORKFLOW], 'failed'), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false, workTypeIds: [WT.bug] }), '21')!;
    expect(opt).toMatchObject({ effect: 'NONE', rule: 'FS-02' });
    expect(opt.summary).toBe('If APPS uses this workflow, Start work marks Severity required on fewer work types');
  });

  const GENERIC = [
    'May change if a project uses this workflow (its projects were not read)',
    'May change if a project uses this workflow (its projects are not known)',
    'A visible change if a project uses this workflow (its projects were not read)',
    'A visible change if a project uses this workflow (its projects are not known)',
    'Nothing stops working, whichever project uses this workflow',
  ];

  it('sweep: no workflow row on either fixture falls back to the generic summary, whichever way the projects are unknown', () => {
    let rows = 0;
    for (const why of ['failed', 'maybe'] as const) {
      // field-schemes fixture: every change kind it models
      const fsChanges: ChangeSpec[] = [{ kind: 'delete' }, { kind: 'removeFromScreen', screenId: QSCREEN.incident }];
      for (const s of [QS.its, QS.apps, QS.defaultScheme]) {
        fsChanges.push({ kind: 'removeFromFieldScheme', schemeId: s }, { kind: 'removeFromFieldScheme', schemeId: s, workTypeIds: [WT.bug] });
        for (const required of [true, false]) {
          fsChanges.push({ kind: 'setRequiredInFieldScheme', schemeId: s, required }, { kind: 'setRequiredInFieldScheme', schemeId: s, required, workTypeIds: [WT.bug] });
        }
      }
      for (const field of Object.values(QF)) {
        for (const change of fsChanges) {
          const r = impactOf(unread(fs(), [WORKFLOW], why), field, change);
          for (const i of items(r, 'workflows')) {
            rows++;
            expect(GENERIC, `${why} ${field} ${JSON.stringify(change)} ${i.objectId}`).not.toContain(i.summary);
          }
          fitsContract(r);
        }
      }
      // field-configuration fixture: removeFromScreen, hide and narrowContext too
      const fcIds = ['its-incident', 'apps-bug', 'papi-release'];
      const fcChanges: ChangeSpec[] = [{ kind: 'delete' }, ...Object.values(SCREEN).map((screenId) => ({ kind: 'removeFromScreen' as const, screenId })),
        ...Object.values(CONFIG).map((configId) => ({ kind: 'hide' as const, configId })), ...Object.values(P).map((p) => ({ kind: 'narrowContext' as const, keepProjectIds: [p] })),
        { kind: 'narrowContext', keepProjectIds: [] }];
      for (const field of Object.values(F)) {
        for (const change of fcChanges) {
          const r = impactOf(unread(quillbrookSnapshot(), fcIds, why), field, change);
          for (const i of items(r, 'workflows')) {
            rows++;
            expect(GENERIC, `${why} ${field} ${JSON.stringify(change)} ${i.objectId}`).not.toContain(i.summary);
          }
          fitsContract(r);
        }
      }
    }
    expect(rows).toBeGreaterThan(40);
  });
});
