// The engine reads what the crawl writes:
// - a field whose screen list could not be read (per-field warning, or the folded line past the warning cap) is not
//   taken as "on no screen" (SnapshotIndex.screensReadFor);
// - the "Not covered" line counts the folded screens line by the fields it lists, and the warnings a stage dropped;
// - jql-scope reads a word token's unescaped value (Customer\ impact), as the crawl's refsOf does.
import { describe, expect, it } from 'vitest';
import { addWarning } from '../../src/crawl/shared';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { byNameClauseUse, requiresFieldValue } from '../../src/impact/jql-scope';
import { summaryFits } from '../../src/impact/summary';
import { notCovered } from '../../src/impact/text';
import { REMOVE_FROM_SCREEN_UNKNOWN, SET_REQUIRED_DATA_SCREENS_UNKNOWN } from '../../src/impact/verdicts';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QS, QSCREEN, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const PER_FIELD = (id: string) => `screens: 400 on /rest/api/3/field/${id}/screens; the screens of ${id} could not be listed (locked or unsupported field)`;

/** The fixture as if Severity's screen list had failed: its rows are gone and the screens stage warns for it. */
function severityScreensUnread(warning: 'perField' | 'folded'): Snapshot {
  const s = fs();
  s.screenFieldUses = s.screenFieldUses.filter((u) => u.fieldId !== QF.severity);
  const warnings: string[] = [];
  if (warning === 'perField') addWarning(warnings, PER_FIELD(QF.severity));
  else {
    for (let n = 0; n < 50; n++) addWarning(warnings, `screens: info line ${n}`);
    addWarning(warnings, PER_FIELD('customfield_1011'));
    addWarning(warnings, PER_FIELD(QF.severity));
  }
  s.stages.screens.warnings = warnings;
  return s;
}

describe('a field whose screens were not listed', () => {
  it('screensReadFor is false for that field only (per-field line and folded line; prefix ids kept apart)', () => {
    for (const how of ['perField', 'folded'] as const) {
      const ix = buildIndex(severityScreensUnread(how));
      expect(ix.screensReadFor(QF.severity)).toBe(false);
      expect(ix.screensReadFor(QF.customerImpact)).toBe(true);
      expect(ix.screensReadFor('customfield_101')).toBe(true);
    }
    expect(buildIndex(fs()).screensReadFor(QF.severity)).toBe(true);
    const failed = fs();
    failed.stages.screens.status = 'failed';
    expect(buildIndex(failed).screensReadFor(QF.severity)).toBe(false);
  });

  it('Remove from screen says it is not known, not "Nothing changes: the field is not on this screen"', () => {
    for (const how of ['perField', 'folded'] as const) {
      const r = impactOf(severityScreensUnread(how), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
      const rows = all(r);
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-32', consequence: REMOVE_FROM_SCREEN_UNKNOWN.consequence, summary: REMOVE_FROM_SCREEN_UNKNOWN.summary });
      expect(rows.some((i) => i.consequence.includes('not on this screen'))).toBe(false);
    }
    // with the list read, the field on no screen still gets NONE
    const off = fs();
    off.screenFieldUses = off.screenFieldUses.filter((u) => u.fieldId !== QF.severity);
    expect(all(impactOf(off, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }))[0]).toMatchObject({ effect: 'NONE', rule: 'F-32' });
  });

  it('Make required in ITS scheme claims no create screen lacks the field and no edit screen is missing', () => {
    const r = impactOf(severityScreensUnread('perField'), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const rows = all(r);
    const create = rows.filter((i) => i.area === 'screens' && i.rule === 'F-26');
    expect(create.length).toBeGreaterThan(0);
    for (const i of create) {
      expect(i.effect).toBe('MAY_CHANGE');
      expect(i.what).toContain('could not list which screens hold');
      expect(i.consequence).not.toMatch(/do(es)? not show/);
    }
    const data = rows.find((i) => i.area === 'data' && i.rule === 'F-26');
    expect(data?.summary).toBe(SET_REQUIRED_DATA_SCREENS_UNKNOWN.summary);
    expect(data?.consequence).toContain(SET_REQUIRED_DATA_SCREENS_UNKNOWN.text);
    expect(rows.some((i) => /no edit screen in \S+ shows the field/.test(i.consequence))).toBe(false);
    for (const i of rows) expect(summaryFits(i.summary), i.summary).toBe(true);
    // the same change with the list read still names the create screen that shows Severity
    const known = all(impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }));
    expect(known.some((i) => i.area === 'screens' && i.rule === 'F-26' && i.what.includes('could not list'))).toBe(false);
  });
});

describe('the "Not covered" line reads the folded screens line and the dropped-warnings count', () => {
  it('counts the folded screens line by the fields it lists', () => {
    const s = fs();
    const warnings: string[] = [];
    for (let n = 0; n < 50; n++) addWarning(warnings, PER_FIELD(`customfield_2${String(n).padStart(4, '0')}`));
    for (let n = 0; n < 5; n++) addWarning(warnings, PER_FIELD(`customfield_3${String(n).padStart(4, '0')}`));
    s.stages.screens.warnings = warnings;
    const line = notCovered(s).find((l) => l.startsWith('Screens and screen schemes: partly read'));
    // three quoted, 47 more per-field lines, and the folded line standing for 5 fields
    expect(line).toContain('; and 52 more (see the crawl status)');
    expect(line).not.toContain('not kept');
  });

  it('adds the warnings a stage did not keep, apart from the gaps it knows of', () => {
    const s = fs();
    const warnings: string[] = [];
    addWarning(warnings, 'boards: 404 on /rest/agile/1.0/board/7/configuration; board 7 was not read');
    for (let n = 0; n < 49; n++) addWarning(warnings, `boards: info ${n}`);
    for (let n = 0; n < 4; n++) addWarning(warnings, `boards: dropped ${n}`);
    s.stages.boards.warnings = warnings;
    const line = notCovered(s).find((l) => l.startsWith('Boards'));
    expect(line).toMatch(/partly read: 404 on \/rest\/agile\/1\.0\/board\/7\/configuration.*; 4 more warnings were not kept, so other parts may not have been read either \(see the crawl status\)$/);
    // a stage that kept no gap but dropped warnings still says so
    s.stages.boards.warnings = [...Array.from({ length: 50 }, (_, n) => `boards: info ${n}`), '… and 1 more warning not kept'];
    expect(notCovered(s).find((l) => l.startsWith('Boards'))).toMatch(/: 1 more warning was not kept, so other parts may not have been read either/);
  });
});

describe('jql-scope reads escaped words as Jira does', () => {
  const s = fs();
  const ix = buildIndex(s);
  const impact = s.fields.find((f) => f.id === QF.customerImpact)!;
  it('Customer\\ impact and Customer\\u0020impact name the field like "Customer impact"', () => {
    for (const jql of ['Customer\\ impact = High', 'Customer\\u0020impact = High', '"Customer impact" = High']) {
      expect(requiresFieldValue(ix, jql, impact), jql).toBe(true);
      expect(byNameClauseUse(ix, `${jql} OR project = APPS`, impact).use, jql).toBe('some');
    }
  });
});
