// A project the app cannot see, in the keys of a JQL text, a board and an automation rule: a project the fieldSchemes
// stage warned about is named by the key that warning gives (never its bare id) and noted; any other id the app did
// not record is left out of the keys and noted.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { quillbrookSnapshot, F as CF, FILTER } from '../fixtures/snapshot';
import { QBOARD, QF, QFILTER, QP, QS, RULE, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const NOTE = 'APPS is a project the app cannot see (see Not covered)';

/** APPS is not among the recorded projects; the fieldSchemes stage warned that it uses the Apps field scheme. */
function appsUnseen(): Snapshot {
  const s = fs();
  s.projects = s.projects.filter((p) => p.id !== QP.APPS);
  s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.apps, name: 'Quillbrook Apps field scheme' }, QP.APPS, 'APPS')];
  return s;
}

describe('SnapshotIndex.projectKey for a project the app cannot see', () => {
  it('a warned project gives the key from the warning; any other id stays the id', () => {
    const ix = buildIndex(appsUnseen());
    expect(ix.projectKey(QP.APPS)).toBe('APPS');
    expect(ix.unseenProjectKey(QP.APPS)).toBe('APPS');
    expect(ix.projectKey('10777')).toBe('10777');
    expect(ix.unseenProjectKey(QP.ITS)).toBeNull();
  });
});

describe('delete with APPS unseen but warned', () => {
  const r = impactOf(appsUnseen(), QF.severity, { kind: 'delete' });

  it('the filters and the board name APPS by key, never 10036, and say the app cannot see it', () => {
    for (const i of [...items(r, 'jql'), ...items(r, 'boards')].filter((x) => ([QFILTER.openS1, QFILTER.byImpact, QBOARD.incident] as string[]).includes(x.objectId))) {
      expect(i.projectKeys, i.objectId).toEqual(['APPS', 'ITS']);
      expect(i.what.endsWith(`; ${NOTE}`), i.what).toBe(true);
    }
    for (const i of all(r)) {
      expect(i.projectKeys).not.toContain(QP.APPS);
      expect(summaryFits(i.summary), i.summary).toBe(true);
    }
  });

  it('the rule scoped to APPS is not said to run in no live project: it gets its delete row, keyed APPS, with the note', () => {
    const rule = items(r, 'automation').find((i) => i.objectId === RULE)!;
    expect(rule.effect).toBe('BREAKS');
    expect(rule.projectKeys).toEqual(['APPS']);
    expect(rule.what.endsWith(`; ${NOTE}`)).toBe(true);
    expect(rule.consequence).not.toContain('none of them a live project');
  });
});

describe('a JQL text reaching a project nobody recorded or warned about', () => {
  it('on a field-schemes site whose fieldSchemes stage finished, it is not live: left out of the keys, not counted', () => {
    const s = fs();
    // shared with a project the app did not record (Jira lists it by id)
    s.filters.push({ id: '10070', name: 'Desk S1 incidents', jql: 'project = ITS AND Severity = "S1 Critical"', sharing: 'project', sharedProjectIds: ['10777'], favouritedCount: 0, subscriptionCount: 0 });
    s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10070', subId: null, fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' });
    const row = items(impactOf(s, QF.severity, { kind: 'delete' }), 'jql').find((i) => i.objectId === '10070')!;
    expect(row.projectKeys).toEqual(['ITS']);
    expect(row.what).not.toContain('10777');
  });

  it('on a field-configuration site, where it may be live: left out of the keys and noted', () => {
    const s = quillbrookSnapshot();
    s.filters = s.filters.map((f) => (f.id === FILTER.openSev1 ? { ...f, sharedProjectIds: [...(f.sharedProjectIds ?? []), '10777'] } : f));
    const row = items(impactOf(s, CF.severity, { kind: 'delete' }), 'jql').find((i) => i.objectId === FILTER.openSev1)!;
    expect(row.projectKeys).not.toContain('10777');
    expect(row.projectKeys.length).toBeGreaterThan(0);
    expect(row.what).toContain('it also reaches project 10777, which the app cannot see');
  });
});

describe('README', () => {
  it('lists the row', () => {
    expect(readFileSync(new URL('../../README.md', import.meta.url), 'utf8')).toContain('is named by that key (`SnapshotIndex.projectKey` falls back to it, never to the bare id) and counted');
  });
});
