// User-facing sentences must read right on any Jira site: no test-site label or another site's field id, and a
// request type form that holds a field only as a hidden preset is said in plain words.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../src/impact/types';
import { QF, QRT, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { F, quillbrookSnapshot } from '../fixtures/snapshot';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const texts = (i: ImpactItem): string[] => [i.what, i.consequence, i.summary];

describe('no test-site label or test-site field id in a sentence', () => {
  it('rename to a name another custom field answers to: "(not tested)" without a site label', () => {
    const row = all(impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Customer impact' })).find((i) => i.rule === 'F-16' && i.objectId === QF.customerImpact)!;
    expect(row.consequence).toContain('or Jira may ask for cf[N] instead (not tested)');
    expect(row.consequence).not.toContain('the test site');
  });

  it('rename to a system field\'s name: the example is a test site\'s field "Project", with cf[N], not its id', () => {
    const row = all(impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Project' })).find((i) => i.rule === 'F-16' && i.objectId === 'project')!;
    expect(row.consequence).toBe('JQL that says "Project" means the system field, not this one: Jira gives a custom field named like a system field no bare-name JQL clause (on a test site, a custom field named "Project" had only the clauses cf[N] and Project[AtlassianProject]), so JQL on this field must use cf[10114]; what smart values with the new name resolve to was not tested');
  });

  it('a name two custom fields share (delete and rename): "(not tested)" without a site label', () => {
    const s = fs();
    s.fields = [...s.fields, { ...s.fields.find((f) => f.id === QF.severity)!, id: 'customfield_10999', clauseNames: ['cf[10999]', 'Severity'] }];
    for (const change of [{ kind: 'delete' }, { kind: 'rename', newName: 'Impact level' }] as ChangeSpec[]) {
      const shared = all(impactOf(s, QF.severity, change)).filter((i) => i.consequence.includes('is also a JQL name of'));
      expect(shared.length).toBeGreaterThan(0);
      for (const i of shared) expect(i.consequence).toContain('so what it returns may change (not tested)');
    }
  });

  it('no sentence of any change on either fixture names the test site', () => {
    const changes: [ReturnType<typeof fs>, string, ChangeSpec][] = [
      [fs(), QF.severity, { kind: 'delete' }],
      [fs(), QF.severity, { kind: 'rename', newName: 'Customer impact' }],
      [fs(), QF.severity, { kind: 'rename', newName: 'Project' }],
      [fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }],
      [quillbrookSnapshot(), F.severity, { kind: 'delete' }],
      [quillbrookSnapshot(), F.severity, { kind: 'rename', newName: 'Customer impact' }],
    ];
    for (const [s, field, change] of changes) {
      for (const i of all(impactOf(s, field, change))) for (const t of texts(i)) expect(t).not.toMatch(/the test site|cf\[10042\]/);
    }
  });
});

describe('a request type form that holds the field only as a hidden preset', () => {
  it('reads "on its portal form as a hidden field with a preset value"', () => {
    const s = fs();
    s.requestTypes = s.requestTypes.map((rt) => (rt.id === QRT.ask ? { ...rt, hiddenFieldIds: [QF.severity] } : rt));
    const row = all(impactOf(s, QF.severity, { kind: 'delete' })).find((i) => i.objectKind === 'requestType' && i.objectId === QRT.ask)!;
    expect(row.what).toBe('Request type "Ask a question" in ITS has "Severity" on its portal form as a hidden field with a preset value');
  });
});
