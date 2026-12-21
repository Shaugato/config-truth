// A first crawl that Jira's hourly limit stops in the fieldSchemes stage (src/crawl/consumer.ts stopForLongWait): the
// stage fails, every later stage (fieldConfigs too) is skipped as "not read because Jira's hourly limit ...", and with
// no snapshot stored yet the run is published. The stage's first call had listed the site's field schemes, so it keeps
// the marker FIELD_SCHEMES_SEEN_WARNING_START: the engine must then treat the site as a field-schemes site whose schemes
// were not read (every company-managed project "may"), never fall back to the contexts, which are all global there.
// Without the marker the field model is truly unknown, and the delete data row says the contexts decided its projects.
import { describe, expect, it } from 'vitest';
import { fieldSummaries, impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { fieldModelOf } from '../../src/impact/field-model';
import { FIELD_SCHEMES_SEEN_WARNING_START, schemesUnreadOnSchemesSite } from '../../src/impact/schemes-site';
import { MODEL_UNKNOWN_WHERE, SCHEMES_UNREAD_WHERE } from '../../src/impact/change-delete';
import { STAGES, type Snapshot } from '../../src/model/types';
import { QF, QP, QSCREEN, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const QUOTA = "Jira's hourly limit on this app's calls is used up";

/** The snapshot shape stopForLongWait publishes when the fieldSchemes stage got the long wait. */
function quotaStopped(marker: boolean): Snapshot {
  const s = fs();
  const meta = s.stages.fieldSchemes;
  meta.status = 'failed';
  meta.error = `${QUOTA}, so the crawl stopped. Start a new crawl after 14:00 UTC`;
  meta.warnings = marker ? [`${FIELD_SCHEMES_SEEN_WARNING_START}; they were not all read`] : [];
  s.fieldSchemes = [];
  s.fieldSchemeItems = [];
  s.workTypes = [];
  s.projectWorkTypes = [];
  const after = STAGES.slice(STAGES.indexOf('fieldSchemes') + 1);
  for (const stage of after) {
    s.stages[stage] = { ...s.stages[stage], status: 'skipped', count: 0, warnings: [`${stage}: not read because ${QUOTA}`], error: null };
  }
  s.workflows = [];
  s.workflowSchemes = [];
  s.workflowRuleRefs = [];
  s.filters = [];
  s.jqlFieldRefs = [];
  s.boards = [];
  s.requestTypes = [];
  return s;
}

describe('fieldSchemes stopped by the hourly limit after it listed the schemes', () => {
  it('is a field-schemes site whose schemes were not read, though fieldConfigs never ran', () => {
    const s = quotaStopped(true);
    expect(fieldModelOf(s)).toBe('unknown');
    expect(schemesUnreadOnSchemesSite(s)).toBe(true);
    expect(buildIndex(s).schemesUnread).toBe(true);
  });

  it('reach is the company-managed projects where the field may be available, never "every project (global context)"', () => {
    // every project here is company-managed, so the count is every project (-1), which the Fields page shows as "May be
    // available in every project (field schemes not read)"; a team-managed project is left out of it
    expect(fieldSummaries(quotaStopped(true)).every((x) => x.projectReach === -1)).toBe(true);
    const team = quotaStopped(true);
    team.projects.push({ id: '10099', key: 'TEAMX', name: 'Team space', typeKey: 'software', simplified: true });
    expect(fieldSummaries(team).every((x) => x.projectReach === 4)).toBe(true);
    const ix = buildIndex(quotaStopped(true));
    expect(ix.availabilityIn(QF.severity, QP.APPS)).toBe('unknown');
  });

  it('delete: the data row says the projects named are those where the field may be available', () => {
    const data = items(impactOf(quotaStopped(true), QF.severity, { kind: 'delete' }), 'data')[0]!;
    expect(data.consequence.endsWith(`; ${SCHEMES_UNREAD_WHERE}`)).toBe(true);
  });

  it('removeFromScreen: no "Users in APPS no longer see the field" stated as fact, every project row hedged', () => {
    const r = impactOf(quotaStopped(true), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    const projects = items(r, 'screens').filter((i) => i.objectKind === 'project');
    expect(projects.length).toBeGreaterThan(0);
    for (const row of projects) {
      expect(row.effect).toBe('MAY_CHANGE');
      expect(row.consequence).toContain("the crawl could not read the site's field schemes");
    }
  });

  it('Not covered: field configurations are said to be unused, field schemes as not read, with the marker', () => {
    const lines = impactOf(quotaStopped(true), QF.severity, { kind: 'delete' }).notCovered;
    expect(lines).toContain("Field configurations: not used on this site, which runs Jira's field schemes; those could not be read, so where each field is available and where it is required is not known");
    expect(lines.some((l) => l.startsWith('Field schemes were not read: ') && l.includes("this site runs Jira's field schemes"))).toBe(true);
  });
});

describe('fieldSchemes stopped before it listed anything: the field model is not known', () => {
  it('the contexts decide the reach, and the data row says so', () => {
    const s = quotaStopped(false);
    expect(schemesUnreadOnSchemesSite(s)).toBe(false);
    const data = items(impactOf(s, QF.severity, { kind: 'delete' }), 'data')[0]!;
    expect(data.consequence.endsWith(`; ${MODEL_UNKNOWN_WHERE}`)).toBe(true);
    expect(MODEL_UNKNOWN_WHERE).toContain("the projects named are those the field's contexts cover");
  });

  it('a stage that is done ignores a stray marker', () => {
    const s = fs();
    s.stages.fieldSchemes.warnings.push(`${FIELD_SCHEMES_SEEN_WARNING_START}; they were not all read`);
    expect(schemesUnreadOnSchemesSite(s)).toBe(false);
  });
});
