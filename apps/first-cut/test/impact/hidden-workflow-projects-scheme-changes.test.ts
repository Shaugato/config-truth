// Every change kind, not only delete: a workflow whose only project the change reaches is one the app cannot see (the
// fieldSchemes stage warned it uses the field scheme) gets the rule's own row, said as holding if that project is live.
import { describe, expect, it } from 'vitest';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, QS, QSCREEN, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const transition = (r: ImpactReport, id: string): ImpactItem | undefined => items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/${id}`);
const KNOWN = '; workflow "Quillbrook incident workflow" lists HIDDEN (10099), which the app cannot see: Jira lists it on field scheme "Quillbrook Apps field scheme" as not deleted (see Not covered), but it may be archived, so whether it is live is not known';

/** The Quillbrook workflow lists only HIDDEN (10099), which the fieldSchemes stage warned uses field scheme 36 (APPS's). */
function hiddenOnly(projectIds: string[] = ['10099']): Snapshot {
  const s = fs();
  s.workflows = s.workflows.map((w) => (w.id === WORKFLOW ? { ...w, projectIds } : w));
  s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.apps, name: 'Quillbrook Apps field scheme' }, '10099', 'HIDDEN')];
  return s;
}

const run = (s: Snapshot, field: string, change: ChangeSpec): ImpactReport => impactOf(s, field, change);

describe('removeFromFieldScheme 36: the workflow runs only in HIDDEN (10099), warned on 36', () => {
  const r = run(hiddenOnly(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps });

  it('the Start work validator row is there, MAY_CHANGE, opened "If HIDDEN (10099) is live," and names no project', () => {
    const start = transition(r, '21')!;
    expect(start).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09', projectKeys: [] });
    expect(start.consequence.startsWith('If HIDDEN (10099) is live, transition "Start work" there no longer requires "Severity": Jira skips a field the project\'s field scheme does not hold')).toBe(true);
    expect(start.consequence).toContain(KNOWN);
    // Start work's screen holds Severity: the same item says users there no longer see or set it on that screen
    expect(start.consequence.endsWith('if HIDDEN (10099) is live, users completing transition "Start work" there no longer see or set "Severity" on its screen "Quillbrook incident screen", although the screen still lists it')).toBe(true);
    expect(start.summary).toBe('If HIDDEN (10099) is live, Start work stops requiring Severity');
  });

  it('the Reopen post function row is there too (not tested), and every summary fits', () => {
    const reopen = transition(r, '41')!;
    expect(reopen).toMatchObject({ effect: 'MAY_CHANGE', projectKeys: [] });
    expect(reopen.consequence.startsWith('If HIDDEN (10099) is live, ')).toBe(true);
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });

  it('a workflow that lists HIDDEN under another field scheme only gets no row', () => {
    const s = hiddenOnly();
    s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.defaultScheme, name: 'Default Field Scheme' }, '10099', 'HIDDEN')];
    expect(transition(run(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), '21')).toBeUndefined();
  });

  it('the control: the workflow lists APPS (seen) as well, and the row names APPS with no condition', () => {
    const start = transition(run(hiddenOnly([QP.APPS, '10099']), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }), '21')!;
    expect(start.projectKeys).toEqual(['APPS']);
    expect(start.consequence.startsWith('Transition "Start work" in APPS no longer requires "Severity"')).toBe(true);
  });
});

describe('setRequiredInFieldScheme 36: the workflow runs only in HIDDEN (10099)', () => {
  it('Customer impact required: the Start work transition-screen row is there, said as holding if HIDDEN is live', () => {
    const r = run(hiddenOnly(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    const start = transition(r, '21')!;
    expect(start).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26', projectKeys: [] });
    expect(start.consequence.startsWith('If HIDDEN (10099) is live, transition "Start work" there shows screen "Quillbrook incident screen", which holds "Customer impact"')).toBe(true);
    expect(start.consequence.endsWith(KNOWN)).toBe(true);
    expect(start.summary).toBe('If HIDDEN (10099) is live, Start work is expected to ask for Customer impact');
    // the Resolve validator already requires Customer impact: its NONE row is there too
    expect(transition(r, '31')).toMatchObject({ effect: 'NONE', rule: 'FS-01', projectKeys: [] });
  });

  it('Severity optional: the Start work validator and the Reopen post function rows are there, NONE', () => {
    const r = run(hiddenOnly(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    const start = transition(r, '21')!;
    expect(start).toMatchObject({ effect: 'NONE', rule: 'FS-02', projectKeys: [] });
    expect(start.consequence).toBe(`If HIDDEN (10099) is live, transition "Start work" there still requires "Severity" through its validator; its screen "Quillbrook incident screen" stops marking the field required (seen in the transitions metadata)${KNOWN}`);
    const reopen = transition(r, '41')!;
    expect(reopen).toMatchObject({ effect: 'NONE', rule: 'FS-02', projectKeys: [] });
    expect(reopen.consequence.startsWith('If HIDDEN (10099) is live, transition "Reopen" there has a post function that clears "Severity"')).toBe(true);
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });

  it('Severity required, with a clearing post function: the Reopen row says which edit screens there show the field is not known', () => {
    const s = hiddenOnly();
    s.fieldSchemeItems = s.fieldSchemeItems.map((i) => (i.schemeId === QS.apps && i.fieldId === QF.severity ? { ...i, isRequired: false } : i));
    const reopen = transition(run(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true }), '41')!;
    expect(reopen).toMatchObject({ effect: 'MAY_CHANGE', projectKeys: [] });
    expect(reopen.consequence).toContain('which edit screens there show the field is not known');
    expect(reopen.consequence.startsWith('If HIDDEN (10099) is live, ')).toBe(true);
  });
});

describe('removeFromScreen 10062: the workflow runs only in HIDDEN (10099), on a field scheme that holds Severity', () => {
  it('the Start work transition-screen row is there, MAY_CHANGE F-30, said as holding if HIDDEN is live', () => {
    const r = run(hiddenOnly(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
    const start = transition(r, '21')!;
    expect(start).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-30', projectKeys: [] });
    expect(start.consequence.startsWith('If HIDDEN (10099) is live, issues without a value in "Severity" there may no longer complete transition "Start work" from Jira\'s screens')).toBe(true);
    expect(start.consequence).toContain('workflow "Quillbrook incident workflow" lists HIDDEN (10099), which the app cannot see');
    expect(summaryFits(start.summary)).toBe(true);
  });

  it('none when HIDDEN is warned only on a field scheme that does not hold Severity', () => {
    const s = hiddenOnly();
    s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.defaultScheme, name: 'Default Field Scheme' }, '10099', 'HIDDEN')];
    expect(transition(run(s, QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), '21')).toBeUndefined();
  });
});
