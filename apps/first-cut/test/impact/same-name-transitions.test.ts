// Jira lets one workflow hold two transitions with the same name, target status and screen (JSM's default service
// workflow has two "Resolved" transitions to "Done" on one screen). Their rows must be told apart: each names its
// transition id in what it found, its object name and its evidence. A transition with a name of its own keeps its words.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import type { WorkflowRecWithScreens } from '../../src/crawl/transition-screens';
import { QF, QP, QS, QSCREEN, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const SERVICE_WF = 'a1b2c3d4-0000-4000-8000-000000000121';
const RESOLVE_SCREEN = '99958';
const transitions = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items).filter((i) => i.objectKind === 'transition' && i.objectId.startsWith(`${SERVICE_WF}/`));

/** The fixture plus "Service request workflow" (ITS), whose two "Resolved" transitions (131, 121) go to Done on "Resolve screen", which holds Root cause. */
function twins(): Snapshot {
  const s = fs();
  s.screens = [...s.screens, { id: RESOLVE_SCREEN, name: 'Resolve screen', description: '' }];
  s.screenFieldUses.push({ fieldId: QF.rootCause, screenId: RESOLVE_SCREEN });
  s.workflowSchemes = [...s.workflowSchemes, { id: '10077', name: 'Service request workflow scheme' }];
  const service: WorkflowRecWithScreens = {
    id: SERVICE_WF, name: 'Service request workflow', isDefault: false, schemeIds: ['10077'], projectIds: [QP.ITS], transitionCount: 6, projectsRead: true,
    transitionScreens: [
      { transitionId: '131', transitionName: 'Resolved', toStatusName: 'Done', screenId: RESOLVE_SCREEN },
      { transitionId: '121', transitionName: 'Resolved', toStatusName: 'Done', screenId: RESOLVE_SCREEN },
      { transitionId: '141', transitionName: 'Respond', toStatusName: 'Waiting for customer', screenId: RESOLVE_SCREEN },
    ],
  };
  s.workflows = [...s.workflows.map((w): WorkflowRecWithScreens => (w.id === WORKFLOW
    ? { ...w, transitionScreens: [{ transitionId: '21', transitionName: 'Start work', toStatusName: 'In Progress', screenId: QSCREEN.incident }], projectsRead: true }
    : { ...w, transitionScreens: [], projectsRead: true })), service];
  return s;
}

function expectApart(rows: readonly ImpactItem[]): void {
  const resolved = rows.filter((i) => i.objectName.startsWith('Resolved'));
  expect(resolved).toHaveLength(2);
  const [a, b] = resolved as [ImpactItem, ImpactItem];
  expect(a.what).not.toBe(b.what);
  expect(a.objectName).not.toBe(b.objectName);
  expect(a.evidence).not.toBe(b.evidence);
  for (const row of resolved) {
    const id = row.objectId.split('/')[1]!;
    expect(row.what).toContain(`Transition "Resolved" (id ${id}, to "Done") in workflow "Service request workflow"`);
    expect(row.objectName).toBe(`Resolved (Service request workflow, transition id ${id})`);
    expect(row.evidence).toContain(`transition "Resolved" (id ${id}) shows screen "Resolve screen" (${RESOLVE_SCREEN})`);
  }
  // a transition with a name of its own is not given an id
  const respond = rows.find((i) => i.objectName.startsWith('Respond'));
  if (respond !== undefined) {
    expect(respond.what).toContain('Transition "Respond" (to "Waiting for customer")');
    expect(respond.objectName).toBe('Respond (Service request workflow)');
  }
}

describe('two transitions of one workflow with the same name', () => {
  it('setRequiredInFieldScheme(35, true) for Root cause: the two "Resolved" rows can be told apart', () => {
    const rows = transitions(impactOf(twins(), QF.rootCause, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }));
    expectApart(rows);
  });

  it('removeFromFieldScheme(35) for Root cause: the two "Resolved" rows can be told apart', () => {
    const rows = transitions(impactOf(twins(), QF.rootCause, { kind: 'removeFromFieldScheme', schemeId: QS.its }));
    expectApart(rows);
  });

  it('removeFromScreen(Resolve screen) for Root cause: the two "Resolved" rows can be told apart', () => {
    const rows = transitions(impactOf(twins(), QF.rootCause, { kind: 'removeFromScreen', screenId: RESOLVE_SCREEN }));
    expectApart(rows);
  });

  it('a workflow rule row on one of the twins names its id too', () => {
    const s = twins();
    s.workflowRuleRefs = [...s.workflowRuleRefs, {
      workflowId: SERVICE_WF, workflowName: 'Service request workflow', transitionId: '121', transitionName: 'Resolved', toStatusName: 'Done', ruleKind: 'validator',
      ruleType: 'system:validate-field-value', ruleSubType: 'fieldRequired', fieldId: QF.rootCause, path: 'parameters.fieldsRequired', hasScreen: true, transitionScreenId: RESOLVE_SCREEN, ignoreContext: true,
    }];
    const row = transitions(impactOf(s, QF.rootCause, { kind: 'delete' })).find((i) => i.objectId === `${SERVICE_WF}/121`)!;
    expect(row.what).toBe('Validator "Field required" on transition "Resolved" (id 121, to "Done") in workflow "Service request workflow" names "Root cause"');
    expect(row.objectName).toBe('Resolved (Service request workflow, transition id 121)');
  });
});

describe("a screen row's evidence tells same-name transitions apart", () => {
  it('delete, rename and removeFromScreen: each "Resolved" that shows the screen is named once, with its id; "Respond" keeps its name alone', () => {
    const s = twins();
    for (const change of [{ kind: 'delete' }, { kind: 'rename', newName: 'Cause found' }, { kind: 'removeFromScreen', screenId: RESOLVE_SCREEN }] as const) {
      const r = impactOf(s, QF.rootCause, change);
      const screen = r.groups.flatMap((g) => g.items).find((i) => i.objectKind === 'screen' && i.objectId === RESOLVE_SCREEN)!;
      expect(screen.evidence, change.kind).toBe('Screen "Resolve screen" is shown by workflow transitions only: '
        + 'transition "Resolved" (id 131) of workflow "Service request workflow" shows it; '
        + 'transition "Resolved" (id 121) of workflow "Service request workflow" shows it; '
        + 'transition "Respond" of workflow "Service request workflow" shows it');
    }
  });
});
