// Hiding a field in a field configuration, and the request types of the projects using it: a form that shows the
// field, one that holds it only as a hidden preset, and a project whose field configuration scheme maps more than one
// configuration (which work type uses which one is read by the crawl but not kept).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { CONFIG_WORK_TYPES_LINE } from '../../src/impact/text';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { quillbrookSnapshot, CONFIG, F, REQUEST_TYPE } from '../fixtures/snapshot';
import { items } from './helpers';

const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const portal = (r: ImpactReport): ImpactItem => items(r, 'portal').find((i) => i.objectId === REQUEST_TYPE.reportIncident)!;
const hide = (s: Snapshot): ImpactReport => impactOf(s, F.severity, { kind: 'hide', configId: CONFIG.itsIncident });

/** The ITS field configuration scheme maps "ITS incident fields" and the default configuration. */
function twoConfigs(): Snapshot {
  const s = quillbrookSnapshot();
  s.fieldConfigSchemes = s.fieldConfigSchemes.map((c) => (c.id === '10500' ? { ...c, configIds: [CONFIG.itsIncident, CONFIG.defaultConfig] } : c));
  return s;
}

/** "Report an incident" holds Severity only as a hidden preset. */
function presetOnly(s: Snapshot = quillbrookSnapshot()): Snapshot {
  s.requestTypes = s.requestTypes.map((t) => (t.id === REQUEST_TYPE.reportIncident ? { ...t, portalFieldIds: [F.affectedService], requiredFieldIds: [], hiddenFieldIds: [F.severity] } : t));
  return s;
}

describe('hide x portal when the project\'s field configuration scheme maps several configurations', () => {
  it('MAY_CHANGE, said as holding if the request type\'s work type uses the configuration, and not counted as BREAKS', () => {
    const r = hide(twoConfigs());
    const row = portal(r);
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-12', projectKeys: ['ITS'] });
    expect(row.consequence).toBe('If the request type\'s work type uses "ITS incident fields": a hidden field cannot be shown on the request form; the request type form loses the field; its project\'s field configuration scheme maps more than one configuration, and which work type uses which field configuration is read by the crawl but not kept');
    expect(row.summary).toBe('The form may lose the field, if its work type uses this configuration');
    expect(r.totals.BREAKS).toBe(0);
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });

  it('the configuration row no longer says the field leaves every screen and issue view of those projects', () => {
    const row = items(hide(twoConfigs()), 'fieldConfigs')[0]!;
    expect(row.consequence).toBe('Jira refuses to hide a required field until it is made optional; once optional and hidden, the field disappears from every screen and issue view of the work types that use "ITS incident fields", in the projects whose field configuration scheme maps it (which work type uses which field configuration is read by the crawl but not kept)');
    expect(row.summary).toBe('It must be made optional first, then it leaves the screens of the work types using it');
  });

  it('Not covered says which work type uses which field configuration is not kept', () => {
    expect(hide(twoConfigs()).notCovered).toContain(CONFIG_WORK_TYPES_LINE);
    expect(hide(quillbrookSnapshot()).notCovered).not.toContain(CONFIG_WORK_TYPES_LINE);
  });

  it('the control: one configuration per scheme keeps BREAKS and the plain sentence', () => {
    const row = portal(hide(quillbrookSnapshot()));
    expect(row).toMatchObject({ effect: 'BREAKS', consequence: 'A hidden field cannot be shown on the request form; the request type form loses the field', summary: 'The request type form loses the field' });
  });
});

describe('hide x portal for a request type that holds the field only as a hidden preset', () => {
  it('MAY_CHANGE F-12: its hidden preset may stop being set (not tested)', () => {
    const row = portal(hide(presetOnly()));
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-12', summary: 'Its hidden preset may stop being set (not tested)' });
    expect(row.consequence).toBe('The form holds the field only as a hidden preset, so it never showed it, and whether Jira still sets that preset once the field configuration hides the field was not tested');
  });

  it('with several configurations too: the same summary, said as holding if its work type uses the configuration', () => {
    const row = portal(hide(presetOnly(twoConfigs())));
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.summary).toBe('Its hidden preset may stop being set (not tested)');
    expect(row.consequence.startsWith('If the request type\'s work type uses "ITS incident fields": the form holds the field only as a hidden preset')).toBe(true);
  });
});

describe('README', () => {
  it('the hide rows say so', () => {
    const readme = read('README.md');
    expect(readme).toContain('| hide | portal | request type in a project using the configuration, whose form shows the field. MAY_CHANGE when the project\'s field configuration scheme maps more than one configuration');
    expect(readme).toContain('summary "Its hidden preset may stop being set (not tested)"');
    expect(readme).toContain('the field disappears only on "the work types that use" it');
  });
});
