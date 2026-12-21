// A team-managed project keeps its own custom fields outside field schemes. GET /rest/api/3/field lists such a field
// (it lists only fields used in a project the app can browse), field/search does not, so the fields stage records it
// from the list alone and warns. JQL knows it: no field scheme holding it must not make it "unknown to JQL".
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { fieldsUnknownToJql } from '../../src/impact/jql-scope';
import { buildIndex } from '../../src/impact/index';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const TEAM_FIELD = 'customfield_10200';
const LIST_ONLY_WARNING = `fields: 1 custom field is listed by GET /rest/api/3/field but not returned by field/search: Team effort (${TEAM_FIELD}); recorded without its lock state, screen and context counts, so whether Jira locks it is unknown`;

function withTeamField(opts: { teamProject: boolean; warning: boolean }): Snapshot {
  const s = fs();
  if (opts.teamProject) s.projects.push({ id: '10050', key: 'TEAM', name: 'Team planning', typeKey: 'software', simplified: true });
  s.fields.push({
    id: TEAM_FIELD, name: 'Team effort', typeKey: 'com.pyxis.greenhopper.jira:jsw-story-points', schemaType: 'number', schemaItems: null,
    searcherKey: null, isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null,
    clauseNames: [`cf[10200]`, 'Team effort'],
  });
  if (opts.warning && s.stages.fields !== undefined) s.stages.fields.warnings = [...s.stages.fields.warnings, LIST_ONLY_WARNING];
  s.filters.push({ id: '20001', name: 'Big TEAM items', jql: 'project = TEAM AND "Team effort" > 3', sharing: 'loggedin', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '20001', subId: null, fieldId: TEAM_FIELD, form: 'NAME', asWritten: '"Team effort"', place: 'where' });
  return s;
}

describe('a team-managed project\'s own field is not unknown to JQL', () => {
  for (const opts of [{ teamProject: true, warning: true }, { teamProject: true, warning: false }, { teamProject: false, warning: true }]) {
    it(`team project ${opts.teamProject}, list-only warning ${opts.warning}: left out of fieldsUnknownToJql`, () => {
      expect(fieldsUnknownToJql(buildIndex(withTeamField(opts)))?.has(TEAM_FIELD)).toBe(false);
    });
  }

  it('delete: the filter BREAKS (F-06), never "JQL already does not know it"', () => {
    const r = impactOf(withTeamField({ teamProject: true, warning: true }), TEAM_FIELD, { kind: 'delete' });
    const f = all(r).find((i) => i.objectKind === 'filter' && i.objectId === '20001')!;
    expect(f).toMatchObject({ effect: 'BREAKS', rule: 'F-06' });
    expect(f.consequence).not.toContain('already does not know');
    const d = all(r).find((i) => i.area === 'data')!;
    expect(d.consequence).not.toContain('already hidden');
  });

  it('rename: the filter BREAKS (F-01)', () => {
    const r = impactOf(withTeamField({ teamProject: true, warning: true }), TEAM_FIELD, { kind: 'rename', newName: 'Points' });
    expect(all(r).find((i) => i.objectKind === 'filter' && i.objectId === '20001')).toMatchObject({ effect: 'BREAKS', rule: 'F-01' });
  });

  it('a field field/search returned (it has a searcher), in no field scheme, stays unknown to JQL', () => {
    const s = withTeamField({ teamProject: true, warning: true });
    s.fields.push({ ...s.fields.find((f) => f.id === TEAM_FIELD)!, id: 'customfield_10201', name: 'Old estimate', clauseNames: ['cf[10201]', 'Old estimate'],
      searcherKey: 'com.atlassian.jira.plugin.system.customfieldtypes:exactnumber', screensCount: 0, contextsCount: 1, lastUsedType: 'NOT_TRACKED' });
    const ids = fieldsUnknownToJql(buildIndex(s));
    expect(ids?.has('customfield_10201')).toBe(true);
    expect(ids?.has(TEAM_FIELD)).toBe(false);
  });
});
