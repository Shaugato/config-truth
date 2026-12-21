// A field-schemes site whose field schemes were not read: the fieldSchemes stage failed (fieldModelOf 'unknown'), and
// the fieldConfigs stage skipped itself because the site runs field schemes. Every field has a global context on such a
// site, so the contexts must not decide where a field is available: every company-managed project is "may", the rows
// say why, and Not covered says what was not read.
import { describe, expect, it } from 'vitest';
import { fieldSummaries, impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { fieldModelOf } from '../../src/impact/field-model';
import { FIELD_CONFIGS_UNUSED_WARNING_START, schemesUnreadOnSchemesSite } from '../../src/impact/schemes-site';
import { SCHEMES_UNREAD_WHERE } from '../../src/impact/change-delete';
import { REST_INTEGRATIONS_LINE, PRODUCT_MANAGED_CAVEAT } from '../../src/impact/text';
import { NOT_USED_WARNING } from '../../src/crawl/field-configs';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { quillbrookSnapshot } from '../fixtures/snapshot';
import { items } from './helpers';

const TEAM = '10099';

/** The field-schemes fixture after a failed fieldSchemes stage (the consumer removes what a failed stage stored). */
function unread(): Snapshot {
  const s = fs();
  s.stages.fieldSchemes.status = 'failed';
  s.stages.fieldSchemes.error = 'Jira answered 503 on /rest/api/3/config/fieldschemes/36/fields';
  s.fieldSchemes = [];
  s.fieldSchemeItems = [];
  s.workTypes = [];
  s.projectWorkTypes = [];
  // a team-managed project keeps its own fields, outside field schemes
  s.projects.push({ id: TEAM, key: 'TEAMX', name: 'Team space', typeKey: 'software', simplified: true });
  return s;
}

describe('field schemes not read on a field-schemes site', () => {
  it('is told apart from a field-configuration site by the fieldConfigs stage\'s own warning', () => {
    expect(NOT_USED_WARNING.startsWith(FIELD_CONFIGS_UNUSED_WARNING_START)).toBe(true);
    expect(fieldModelOf(unread())).toBe('unknown');
    expect(schemesUnreadOnSchemesSite(unread())).toBe(true);
    // read field schemes, or a field-configuration site whose fieldSchemes stage failed: not this state
    expect(schemesUnreadOnSchemesSite(fs())).toBe(false);
    const fc = quillbrookSnapshot();
    fc.stages.fieldSchemes = { ...fc.stages.fieldSchemes, status: 'failed', error: 'HTTP 503' };
    expect(schemesUnreadOnSchemesSite(fc)).toBe(false);
    expect(buildIndex(fc).schemesUnread).toBe(false);
  });

  it('availability is unknown in every company-managed project, never the global context\'s "every project"', () => {
    const ix = buildIndex(unread());
    expect(ix.schemesUnread).toBe(true);
    expect(ix.schemesSite).toBe(true);
    for (const p of [QP.APPS, QP.ITS, QP.PAPI, QP.PDASH]) expect(ix.availabilityIn(QF.targetRelease, p)).toBe('unknown');
    expect(ix.availabilityIn(QF.targetRelease, TEAM)).toEqual([]);
    expect(ix.fieldProjectIds(QF.targetRelease).sort()).toEqual([QP.APPS, QP.PAPI, QP.PDASH, QP.ITS].sort());
    expect(ix.requirementIn(QF.severity, QP.APPS)).toBeNull();
    // the Fields page count is the company-managed projects where the field may be available, not every project
    expect(fieldSummaries(unread()).every((x) => x.projectReach === 4)).toBe(true);
  });

  it('delete: the data row says the projects named are those where the field may be available, and why', () => {
    const r = impactOf(unread(), QF.targetRelease, { kind: 'delete' });
    const data = items(r, 'data')[0]!;
    expect(data.projectKeys).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    expect(data.consequence.endsWith(`; ${SCHEMES_UNREAD_WHERE}`)).toBe(true);
    // the context row speaks of a field-schemes site, where contexts do not limit projects
    expect(items(r, 'contexts')[0]?.what).toContain('(field schemes decide where the field is available)');
    expect(items(r, 'contexts')[0]?.projectKeys).not.toContain('TEAMX');
  });

  it('removeFromScreen: the validator rows are hedged, with the reason, not stated for every project', () => {
    const r = impactOf(unread(), QF.severity, { kind: 'removeFromScreen', screenId: '10062' });
    const start = items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/21`)!;
    expect(start.effect).toBe('MAY_CHANGE');
    expect(start.consequence).toContain("whether the field is available there is unknown (the crawl could not read the site's field schemes)");
    expect(start.consequence).not.toContain('context');
    for (const row of items(r, 'screens').filter((i) => i.objectKind === 'project')) {
      expect(row.effect).toBe('MAY_CHANGE');
      expect(row.consequence).toContain("the crawl could not read the site's field schemes");
    }
  });

  it('Not covered says the field configurations are not used and the field schemes could not be read', () => {
    const r = impactOf(unread(), QF.severity, { kind: 'rename', newName: 'Impact level' });
    expect(r.notCovered).toContain('Field schemes were not read: Jira answered 503 on /rest/api/3/config/fieldschemes/36/fields');
    expect(r.notCovered).toContain("Field configurations: not used on this site, which runs Jira's field schemes; those could not be read, so where each field is available and where it is required is not known");
    expect(r.notCovered).toContain(REST_INTEGRATIONS_LINE);
    expect(r.notCovered).not.toContain(PRODUCT_MANAGED_CAVEAT);
  });
});

describe('removeFromScreen, required validator on a transition with no screen of its own, field schemes not read', () => {
  it('Customer impact / Resolve: says availability in APPS and ITS is unknown, and "may no longer be able to get one"', () => {
    const r = impactOf(unread(), QF.customerImpact, { kind: 'removeFromScreen', screenId: '10062' });
    const resolve = items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/31`)!;
    expect(resolve).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-30' });
    expect(resolve.consequence).toContain('Issues without a value in "Customer impact" may no longer be able to get one on the edit screen in APPS, ITS');
    expect(resolve.consequence).toContain("; whether the field is available there is unknown (the crawl could not read the site's field schemes)");
    expect(resolve.consequence).not.toContain('can no longer get one');
  });

  it('read field schemes: no doubt note (the field is surely available, so the row breaks)', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'removeFromScreen', screenId: '10062' });
    const resolve = items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/31`)!;
    expect(resolve.effect).toBe('BREAKS');
    expect(resolve.consequence).not.toContain('is unknown');
  });
});
