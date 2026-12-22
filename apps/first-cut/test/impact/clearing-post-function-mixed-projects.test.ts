// Make optional for some work types x a post function that clears the field, in a workflow two projects of one field
// scheme use: the row says "on the other work types there the scheme still requires the field" only when that holds in
// every project of the row. A project where no other work type stays required (or only some do) must not fall under
// that clause: then the work types that stay required are named per project.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { Snapshot } from '../../src/model/types';
import { QF, QS, WT, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const REOPEN = `${WORKFLOW}/41`;
const APPS_TYPES = [WT.epic, WT.task, WT.subtask, WT.story, WT.bug];
const ITS_TYPES = [WT.submitRequest, WT.askQuestion, WT.emailed];

/**
 * ITS moves to scheme 36 beside APPS (scheme 35 keeps no project) and offers only its three service work types;
 * Severity in 36 is required per work type on `required`.
 */
function sharedScheme(required: readonly string[]): Snapshot {
  const s = fs();
  for (const sc of s.fieldSchemes) {
    if (sc.id === QS.its) sc.projectIds = [];
    if (sc.id === QS.apps) sc.projectIds = ['10036', '10039'];
  }
  s.projectWorkTypes = s.projectWorkTypes.map((p) => (p.projectId === '10039' ? { ...p, workTypeIds: [...ITS_TYPES] } : p));
  s.fieldSchemeItems = s.fieldSchemeItems.filter((i) => !(i.schemeId === QS.apps && i.fieldId === QF.severity));
  s.fieldSchemeItems.push({
    schemeId: QS.apps, fieldId: QF.severity, isRequired: false, workTypeIds: [],
    workTypeRequired: required.map((w) => ({ workTypeId: w, isRequired: true })), canRemove: true, canChangeRequired: true,
  });
  return s;
}

const optionalFor = (s: Snapshot, w: string[]) =>
  items(impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false, workTypeIds: w }), 'workflows')
    .find((i) => i.objectId === REOPEN)!;

describe('make optional for W x a clearing post function, two projects on one scheme', () => {
  it('one project keeps every other work type required, the other none: the row names the work types per project', () => {
    const row = optionalFor(sharedScheme([...APPS_TYPES, WT.submitRequest]), [WT.bug, WT.submitRequest]);
    expect(row).toMatchObject({ effect: 'NONE', rule: 'FS-02', projectKeys: ['APPS', 'ITS'] });
    // ITS's other work types (Ask a question, Emailed request) are not required: the generic clause would claim they are
    expect(row.consequence).not.toContain('on the other work types there');
    expect(row.consequence).toContain('; on "Epic", "Story", "Sub-task" and "Task" issues in APPS the scheme still requires the field, so those issues it moves still end up without a required value, as before');
    expect(row.consequence).not.toMatch(/"Ask a question"|"Emailed request"/);
  });

  it('every other work type stays required in both projects: the generic clause stays', () => {
    const row = optionalFor(sharedScheme([...APPS_TYPES, ...ITS_TYPES]), [WT.bug, WT.submitRequest]);
    expect(row.consequence).toContain('; on the other work types there the scheme still requires the field, so the issues of those work types it moves still end up without a required value, as before');
  });

  it('one project keeps only some of its other work types required: each project gets its own list', () => {
    const row = optionalFor(sharedScheme([...APPS_TYPES, WT.submitRequest, WT.askQuestion]), [WT.bug, WT.submitRequest]);
    expect(row.consequence).not.toContain('on the other work types there');
    expect(row.consequence).toContain('on "Epic", "Story", "Sub-task" and "Task" issues in APPS and on "Ask a question" issues in ITS the scheme still requires the field, so those issues it moves still end up without a required value');
  });

  it('a project whose work types were not recorded is said by what the scheme item leaves required there', () => {
    const s = sharedScheme([]);
    // scheme-wide required, optional for "Ask a question"; ITS's work types were not recorded
    const item = s.fieldSchemeItems.find((i) => i.schemeId === QS.apps && i.fieldId === QF.severity)!;
    item.isRequired = true;
    item.workTypeRequired = [{ workTypeId: WT.askQuestion, isRequired: false }];
    s.projectWorkTypes = s.projectWorkTypes.filter((p) => p.projectId !== '10039');
    const row = optionalFor(s, [WT.bug]);
    expect(row.consequence).not.toContain('on the other work types there');
    expect(row.consequence).toContain('on "Epic", "Story", "Sub-task" and "Task" issues in APPS and on the other work types in ITS except "Ask a question" issues the scheme still requires the field, so those issues it moves still end up without a required value');
  });
});
