// A field the field scheme gives only some work types (Jira's default setup: Story Points on Epic and Story only): a
// sentence that says where the field stays, or where the scheme still requires it, names those work types, never "the
// other work types there", most of which never had the field.
import { describe, expect, it } from 'vitest';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { impactOf } from '../../src/impact/engine';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QS, WT, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const REOPEN = `${WORKFLOW}/41`;

describe('removeFromFieldScheme for some work types x a board estimating with the field', () => {
  it('Story Points off Story in scheme 1: the board row says it stays on Epic issues, not on "the other work types"', () => {
    const r = impactOf(fs(), QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.story] });
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.papi)!;
    expect(board).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-13' });
    expect(board.consequence).toBe('"Story Points" leaves "Story" issues in PAPI but stays on "Epic" issues there, so the board\'s estimates of "Story" issues may stop (which work types the board shows was not read)');
    expect(board.consequence).not.toContain('the other work types');
  });

  it('a field on every work type keeps the generic clause', () => {
    const s = fs();
    s.fieldSchemeItems = s.fieldSchemeItems.filter((i) => !(i.schemeId === QS.defaultScheme && i.fieldId === QF.storyPoints));
    const r = impactOf(s, QF.storyPoints, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme, workTypeIds: [WT.story] });
    const board = items(r, 'boards').find((i) => i.objectId === QBOARD.papi)!;
    expect(board.consequence).toContain('"Story Points" leaves "Story" issues in PAPI but stays on the other work types there');
  });
});

/** Severity in scheme 36 given only Bug and Task, required on both. */
function severityOnBugAndTask(): Snapshot {
  const s = fs();
  s.fieldSchemeItems = s.fieldSchemeItems.filter((i) => !(i.schemeId === QS.apps && i.fieldId === QF.severity));
  s.fieldSchemeItems.push({ schemeId: QS.apps, fieldId: QF.severity, isRequired: true, workTypeIds: [WT.bug, WT.task], workTypeRequired: [], canRemove: true, canChangeRequired: true });
  return s;
}

const reopenRow = (s: Snapshot) => items(impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false, workTypeIds: [WT.bug] }), 'workflows')
  .find((i) => i.objectId === REOPEN)!;

describe('make optional for W x a clearing post function, on a field the scheme gives only some work types', () => {
  it('names the work types that stay required (Task), not "the other work types there"', () => {
    const row = reopenRow(severityOnBugAndTask());
    expect(row).toMatchObject({ effect: 'NONE', rule: 'FS-02' });
    expect(row.consequence).not.toContain('on the other work types there');
    expect(row.consequence).toContain('so the "Bug" issues it moves no longer lack a value the scheme requires; on "Task" issues there the scheme still requires the field, so the "Task" issues it moves still end up without a required value, as before');
  });

  it('the workflow runs only in a project the app cannot see: the scheme item\'s own work types are named', () => {
    const s = severityOnBugAndTask();
    s.workflows = s.workflows.map((w) => (w.id === WORKFLOW ? { ...w, projectIds: ['10099'] } : w));
    s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.apps, name: 'Quillbrook Apps field scheme' }, '10099', 'HIDDEN')];
    const row = reopenRow(s);
    expect(row.consequence).not.toContain('on the other work types there');
    expect(row.consequence).toContain('on "Task" issues there the scheme still requires the field, so the "Task" issues it moves still end up without a required value, as before');
  });
});
