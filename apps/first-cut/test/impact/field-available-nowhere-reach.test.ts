// A filter that names no project and matches only issues with a value in a field that is available in no project the
// app can see (no field scheme of a live project holds it, or it is a team-managed project's own field): nothing
// narrows where it can return issues from, so the row never says "it can return issues from no project, where the
// field is available", and the delete data row never says "the projects named are ..." while it names none.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const filterRow = (r: ImpactReport, id: string): ImpactItem => all(r).find((i) => i.objectKind === 'filter' && i.objectId === id)!;

/** Root cause taken out of every field scheme, plus filter 20401 `"Root cause" is not EMPTY` shared with ITS. */
function rootCauseNowhere(): Snapshot {
  const s = fs();
  s.fieldSchemes = (s.fieldSchemes ?? []).map((sc) => ({ ...sc, fieldIds: sc.fieldIds.filter((f) => f !== QF.rootCause) }));
  s.fieldSchemeItems = (s.fieldSchemeItems ?? []).filter((i) => i.fieldId !== QF.rootCause);
  s.filters.push({ id: '20401', name: 'Incidents with a root cause', jql: '"Root cause" is not EMPTY ORDER BY created DESC', sharing: 'project', sharedProjectIds: [QP.ITS], favouritedCount: 0, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '20401', subId: null, fieldId: QF.rootCause, form: 'NAME', asWritten: '"Root cause"', place: 'where' });
  return s;
}

const TEAM_FIELD = 'customfield_10200';
const LIST_ONLY_WARNING = `fields: 1 custom field is listed by GET /rest/api/3/field but not returned by field/search: Team effort (${TEAM_FIELD}); recorded without its lock state, screen and context counts, so whether Jira locks it is unknown`;

/** A team-managed project TEAM with its own field "Team effort" (recorded from GET /field's list alone), and filter `"Team effort" > 3`. */
function teamField(): Snapshot {
  const s = fs();
  s.projects.push({ id: '10050', key: 'TEAM', name: 'Team planning', typeKey: 'software', simplified: true });
  s.fields.push({
    id: TEAM_FIELD, name: 'Team effort', typeKey: 'com.pyxis.greenhopper.jira:jsw-story-points', schemaType: 'number', schemaItems: null,
    searcherKey: null, isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null,
    clauseNames: ['cf[10200]', 'Team effort'],
  });
  if (s.stages.fields !== undefined) s.stages.fields.warnings = [...s.stages.fields.warnings, LIST_ONLY_WARNING];
  s.filters.push({ id: '20402', name: 'Big team items', jql: '"Team effort" > 3', sharing: 'loggedin', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '20402', subId: null, fieldId: TEAM_FIELD, form: 'NAME', asWritten: '"Team effort"', place: 'where' });
  return s;
}

describe('a field available in no field scheme of a live project', () => {
  for (const change of [{ kind: 'delete' }, { kind: 'rename', newName: 'Cause' }] as const) {
    it(`${change.kind}: the filter row says its JQL does not limit the projects and names every project`, () => {
      const f = filterRow(impactOf(rootCauseNowhere(), QF.rootCause, change), '20401');
      expect(f.what).toContain('its JQL does not limit the projects, so it can return issues from every project');
      expect(f.what).not.toContain('from no project');
      expect(f.what).not.toContain('where the field is available');
      expect([...f.projectKeys].sort()).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    });
  }
});

describe("a team-managed project's own field", () => {
  it('delete: the filter row names every project, TEAM included, never "no project"', () => {
    const r = impactOf(teamField(), TEAM_FIELD, { kind: 'delete' });
    const f = filterRow(r, '20402');
    expect(f).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(f.projectKeys).toContain('TEAM');
    expect(f.what).toContain('its JQL does not limit the projects, so it can return issues from every project');
    expect(f.what).not.toContain('from no project');
  });

  it('delete: the data row names no project and says why, never "the projects named are those where the field is available"', () => {
    const r = impactOf(teamField(), TEAM_FIELD, { kind: 'delete' });
    const d = all(r).find((i) => i.area === 'data')!;
    expect(d.projectKeys).toEqual([]);
    expect(d.consequence).not.toContain('the projects named are those where the field is available');
    expect(d.consequence).toContain("the row names no project: no field scheme of a project the app can see holds the field; it may be a team-managed project's own field (a team-managed project keeps its fields outside field schemes), and which project holds it was not read");
  });
});
