// Regression tests for the impact engine.
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addWarning } from '../../src/crawl/shared';
import { RENAME_VALIDATOR_CONSEQUENCE, RENAME_VALIDATOR_SUMMARY } from '../../src/impact/change-rename';
import { unsureSummary, validatorRowSummary } from '../../src/impact/change-scheme';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import { SET_REQUIRED_DATA_SUMMARY } from '../../src/impact/verdicts';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, QS, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const ROOT = new URL('../../', import.meta.url);
// line breaks in the prose are read as spaces
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8').replace(/\s+/g, ' ');
const LIVE_SNAPSHOT = new URL('scripts/out/live/snapshot.json', ROOT);
const live = (): Snapshot => JSON.parse(readFileSync(LIVE_SNAPSHOT, 'utf8')) as Snapshot;
const SIX = [QF.severity, QF.customerImpact, QF.affectedService, QF.effortPoints, QF.targetRelease, QF.rootCause];

/** Every field-scheme change of the six Quillbrook fields: whole scheme, each single work type, and Submit + Bug. */
function schemeChanges(s: Snapshot): [string, ChangeSpec][] {
  const out: [string, ChangeSpec][] = [];
  for (const fieldId of SIX) {
    for (const scheme of s.fieldSchemes ?? []) {
      const types = [...new Set(scheme.projectIds.flatMap((p) => (s.projectWorkTypes ?? []).find((x) => x.projectId === p)?.workTypeIds ?? []))];
      for (const w of [undefined, [WT.submitRequest, WT.bug], ...types.map((t) => [t])]) {
        const on = w === undefined ? {} : { workTypeIds: w };
        out.push([fieldId, { kind: 'removeFromFieldScheme', schemeId: scheme.id, ...on }]);
        out.push([fieldId, { kind: 'setRequiredInFieldScheme', schemeId: scheme.id, required: true, ...on }]);
        out.push([fieldId, { kind: 'setRequiredInFieldScheme', schemeId: scheme.id, required: false, ...on }]);
      }
    }
  }
  return out;
}

/** The snapshot with a project also listed on another field scheme, and the fieldSchemes warning the crawl gives for it. */
function alsoOn(s: Snapshot, projectId: string, key: string, schemeId: string): Snapshot {
  s.fieldSchemes = (s.fieldSchemes ?? []).map((sc) => (sc.id === schemeId ? { ...sc, projectIds: [...sc.projectIds, projectId] } : sc));
  const on = (s.fieldSchemes ?? []).filter((sc) => sc.projectIds.includes(projectId)).map((sc) => sc.id);
  const warnings = [...s.stages.fieldSchemes.warnings];
  addWarning(warnings, `fieldSchemes: project ${key} is listed on schemes ${on.join(', ')}; the app cannot tell which one Jira uses`);
  s.stages.fieldSchemes.warnings = warnings;
  return s;
}

/** The summary contract: words that match the effect, and the 90-character limit. */
function checkSummaries(r: ImpactReport, label: string): number {
  let n = 0;
  for (const i of all(r)) {
    const at = `${label} ${i.effect} ${i.rule} ${i.objectKind}:${i.objectId}: ${i.summary}`;
    expect(summaryFits(i.summary), at).toBe(true);
    if (/^May change\b/.test(i.summary)) expect(i.effect, at).toBe('MAY_CHANGE');
    if (/^Not affected\b/.test(i.summary)) expect(i.effect, at).toBe('NONE');
    n++;
  }
  return n;
}

describe('rename x a validator says its own error message may keep the old name', () => {
  it('Start work (Severity) and Resolve (Customer impact): COSMETIC F-05, summary and consequence name the error message', () => {
    for (const [fieldId, transition] of [[QF.severity, '21'], [QF.customerImpact, '31']] as const) {
      const r = impactOf(fs(), fieldId, { kind: 'rename', newName: 'Renamed' });
      const row = items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/${transition}`);
      expect(row).toMatchObject({ effect: 'COSMETIC', rule: 'F-05', summary: RENAME_VALIDATOR_SUMMARY, consequence: RENAME_VALIDATOR_CONSEQUENCE });
      expect(row?.summary).toBe('Nothing stops working, a custom error message may still say the old name');
      expect(row?.summary).not.toContain('Shows the new name');
      expect(row?.consequence).toContain("a custom error message on the validator that spells the field's name keeps the old name (the app does not keep validator error messages)");
      expect(summaryFits(row!.summary)).toBe(true);
    }
  });

  it('a post function (Reopen clears Severity) has no error message: it keeps "Shows the new name"', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Renamed' });
    const reopen = items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/41`);
    expect(reopen).toMatchObject({ effect: 'COSMETIC', rule: 'F-05', summary: 'Shows the new name, nothing stops working' });
    expect(reopen?.consequence).not.toContain('error message');
  });

  it('README row says so', () => {
    expect(read('README.md')).toContain("a workflow validator's row adds that a custom error message on it that spells the field's name keeps the old name");
  });
});

describe('NONE FS-01/FS-02 validator rows say "Not affected:" only when the screen does not change', () => {
  it('setRequired 35 true (Severity): Start work names its screen now marking it required', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const row = items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/21`);
    expect(row).toMatchObject({ effect: 'NONE', rule: 'FS-01', summary: 'Start work still requires Severity, its screen now marks it required' });
    expect(row?.consequence).toContain('now also marks the field required');
  });

  it('setRequired 36 false (Severity): Start work names its screen stopping to mark it required', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    const row = items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/21`);
    expect(row).toMatchObject({ effect: 'NONE', rule: 'FS-02', summary: 'Start work still requires Severity, its screen stops marking it required' });
  });

  it('with work types: the summary says the marking changes on some work types only', () => {
    const off = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false, workTypeIds: [WT.bug] });
    const row = items(off, 'workflows').find((i) => i.objectId === `${WORKFLOW}/21`);
    expect(row?.summary).toBe('Start work still requires Severity, its screen marks it required on fewer work types');
    const on = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.submitRequest] });
    expect(items(on, 'workflows').find((i) => i.objectId === `${WORKFLOW}/21`)?.summary).toBe('Start work still requires Severity, its screen now marks it required on some work types');
  });

  it('Resolve (no screen) keeps "Not affected:"', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const row = items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/31`);
    expect(row).toMatchObject({ effect: 'NONE', rule: 'FS-01', summary: 'Not affected: Resolve already requires Customer impact through its validator' });
  });

  it('screens not listed: the summary says whether the screen marks it is not known', () => {
    const s = fs();
    s.screenFieldUses = s.screenFieldUses.filter((u) => u.fieldId !== QF.severity);
    const warnings: string[] = [];
    addWarning(warnings, `screens: 400 on /rest/api/3/field/${QF.severity}/screens; the screens of ${QF.severity} could not be listed (locked or unsupported field)`);
    s.stages.screens.warnings = warnings;
    const row = items(impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'workflows').find((i) => i.objectId === `${WORKFLOW}/21`);
    expect(row?.effect).toBe('NONE');
    expect(row?.summary).toBe('Start work still requires Severity, whether its screen marks it required is not known');
  });

  it('sweep: no NONE FS-01/FS-02 row whose consequence names a screen change opens with "Not affected"', () => {
    let checked = 0;
    for (const [fieldId, change] of schemeChanges(fs())) {
      for (const i of all(impactOf(fs(), fieldId, change))) {
        if (i.effect !== 'NONE' || !/FS-0[12]/.test(i.rule)) continue;
        if (/marks the field required|stops marking the field required/.test(i.consequence)) {
          checked++;
          expect(i.summary, i.consequence).not.toMatch(/^Not affected/);
        }
      }
    }
    expect(checked).toBeGreaterThan(0);
    expect(validatorRowSummary('A transition with a very long name indeed', 'A field with a long name too', false, 'marks', true).length).toBeLessThanOrEqual(90);
  });
});

describe('the make-required data row never says REST is the only way to set a value', () => {
  it('Effort points in scheme 35: the summary and consequence say a REST edit can set it, and other ways were not tested', () => {
    const data = items(impactOf(fs(), QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'data')[0];
    expect(data).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-26', summary: 'Issues without a value in ITS: no screen asks for one, a REST edit can set it' });
    expect(data?.consequence).toContain("so nothing on Jira's screens asks for a value there; a REST edit can still set it on issues without one (a REST edit set a field that was on no screen; other ways in, such as automation or import, were not tested)");
    expect(SET_REQUIRED_DATA_SUMMARY('APPS', 'PAPI')).toBe('Edits in APPS may ask for a value (not tested), in PAPI no screen asks for one');
  });

  it('sweep: no summary or consequence says "only through the REST API" or "only the REST API"; README and spec agree', () => {
    for (const [fieldId, change] of schemeChanges(fs())) {
      for (const i of all(impactOf(fs(), fieldId, change))) {
        expect(i.summary).not.toMatch(/only (through )?the REST API/);
        expect(i.consequence).not.toMatch(/only through the REST API|only the REST API/);
      }
    }
    expect(read('README.md')).not.toContain('only a REST edit can set it');
    expect(read('README.md')).not.toContain('only the REST API can set one');
    expect(read('docs/field-schemes.md')).not.toContain('can get it only through the REST API');
  });
});

describe('the removeFromFieldScheme data row summary keeps "no longer show or edit" when shortened', () => {
  it('Severity out of 36 for Bug: "Values on Bug issues in APPS no longer show or edit until the field is added back"', () => {
    const data = items(impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug] }), 'data')[0];
    expect(data).toMatchObject({ effect: 'BREAKS', rule: 'F-11', summary: 'Values on "Bug" issues in APPS no longer show or edit until the field is added back' });
  });

  it('Severity out of 35 for Submit a request or incident: the work-type fallback keeps the outcome', () => {
    const data = items(impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.submitRequest] }), 'data')[0];
    expect(data?.summary).toMatch(/^Values on (Submit a request or incident issues|some work types) in ITS no longer show or edit until the field is added back$/);
  });

  it('sweep: every F-11 data row of removeFromFieldScheme says "no longer show or edit", never "stay stored until"', () => {
    let checked = 0;
    for (const [fieldId, change] of schemeChanges(fs())) {
      if (change.kind !== 'removeFromFieldScheme') continue;
      for (const i of items(impactOf(fs(), fieldId, change), 'data')) {
        if (i.rule !== 'F-11') continue;
        checked++;
        expect(i.summary).toContain('no longer show or edit');
        expect(i.summary).not.toMatch(/stay stored until/);
      }
    }
    expect(checked).toBeGreaterThan(0);
  });
});

describe('with a project on two field schemes, the summary keeps the row\'s effect', () => {
  it('ITS also on 36: setRequired 35 true keeps the NONE FS-01 Start work row from saying "May change"', () => {
    const s = alsoOn(fs(), QP.ITS, 'ITS', QS.apps);
    const row = items(impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'workflows').find((i) => i.objectId === `${WORKFLOW}/21`);
    expect(row?.effect).toBe('NONE');
    expect(row?.rule).toBe('FS-01');
    expect(row?.summary).not.toMatch(/^May change/);
    expect(row?.consequence).toContain('so this holds there only if it uses');
  });

  it('APPS also on 1: setRequired 36 false keeps the NONE FS-02 row from saying "May change"', () => {
    const s = alsoOn(fs(), QP.APPS, 'APPS', QS.defaultScheme);
    const row = items(impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false }), 'workflows').find((i) => i.objectId === `${WORKFLOW}/21`);
    expect(row?.effect).toBe('NONE');
    expect(row?.summary).not.toMatch(/^May change/);
  });

  it('ITS also on 36: removeFromFieldScheme 35 for Submit + Bug gives COSMETIC rows no "May change" summary', () => {
    const s = alsoOn(fs(), QP.ITS, 'ITS', QS.apps);
    const r = impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.submitRequest, WT.bug] });
    const cosmetic = all(r).filter((i) => i.effect === 'COSMETIC');
    expect(cosmetic.length).toBeGreaterThan(0);
    for (const i of cosmetic) expect(i.summary).not.toMatch(/^May change/);
  });

  it('a BREAKS row made MAY_CHANGE keeps its outcome: Severity out of 35 says what happens to the values in ITS', () => {
    const s = alsoOn(fs(), QP.ITS, 'ITS', QS.apps);
    const data = items(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its }), 'data')[0];
    expect(data?.effect).toBe('MAY_CHANGE');
    expect(data?.summary).toMatch(/no longer show or edit/);
    expect(data?.summary).not.toContain('holds only if');
  });

  it('unsureSummary picks words by the final effect', () => {
    const long = 'Start work still requires Severity, its screen now marks it required on some work types';
    expect(unsureSummary(long, 'NONE', 'NONE', 'ITS', 'uses', 'Severity')).toBe('Nothing stops working, whichever field scheme ITS uses');
    expect(unsureSummary('Not affected: Start work already requires Severity through its validator', 'NONE', 'NONE', 'ITS', 'uses', 'Severity'))
      .toBe('Not affected: Start work already requires Severity through its validator');
    expect(unsureSummary('Users in ITS no longer see the field on some of its screens for Submit a request or incident issues', 'COSMETIC', 'COSMETIC', 'ITS', 'uses', 'Severity'))
      .toBe('A visible change if ITS uses this scheme, nothing stops working');
    expect(unsureSummary('Users in ITS no longer see the field', 'COSMETIC', 'COSMETIC', 'ITS', 'uses', 'Severity')).toBe('Users in ITS no longer see the field, if ITS uses this scheme');
    expect(unsureSummary('Creates of Bug issues in APPS are refused without the field, which the create screen lacks', 'BREAKS', 'MAY_CHANGE', 'APPS', 'uses', 'Severity'))
      .toBe('Creates of Bug issues in APPS are refused without the field, if APPS uses this scheme');
    expect(unsureSummary('Requests raised through its portal form are expected to be refused, which nothing shows', 'BREAKS', 'MAY_CHANGE', 'ITS', 'uses', 'Severity'))
      .toBe('May change: requests raised through its portal form are expected to be refused');
    expect(unsureSummary('Values on "Ask a question" issues in ITS no longer show or edit until the field is added back', 'BREAKS', 'MAY_CHANGE', 'ITS', 'uses', 'Severity'))
      .toBe('May change: values on some work types no longer show or edit until the field is added back');
  });

  for (const [label, make] of [
    ['ITS also on 36', () => alsoOn(fs(), QP.ITS, 'ITS', QS.apps)],
    ['APPS also on 1', () => alsoOn(fs(), QP.APPS, 'APPS', QS.defaultScheme)],
    ['APPS on 35 and ITS on 36', () => alsoOn(alsoOn(fs(), QP.ITS, 'ITS', QS.apps), QP.APPS, 'APPS', QS.its)],
  ] as const) {
    it(`sweep (${label}): "May change" only on MAY_CHANGE rows, "Not affected" only on NONE rows, no content-free fallback`, () => {
      const s = make();
      let n = 0;
      for (const [fieldId, change] of schemeChanges(s)) {
        const r = impactOf(s, fieldId, change);
        n += checkSummaries(r, `${fieldId} ${JSON.stringify(change)}`);
        for (const i of all(r)) expect(i.summary, `${fieldId} ${JSON.stringify(change)} ${i.rule}`).not.toContain('holds only if');
      }
      expect(n).toBeGreaterThan(500);
    });
  }

  it.runIf(existsSync(LIVE_SNAPSHOT))('live snapshot with ITS also on 36: the reported scenario', () => {
    const s = alsoOn(live(), QP.ITS, 'ITS', QS.apps);
    for (const fieldId of SIX) {
      for (const change of [
        { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true },
        { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds: [WT.submitRequest, WT.bug] },
        { kind: 'removeFromFieldScheme', schemeId: QS.its, workTypeIds: [WT.submitRequest, WT.bug] },
        { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.submitRequest, WT.bug] },
      ] as ChangeSpec[]) {
        checkSummaries(impactOf(s, fieldId, change), `${fieldId} ${JSON.stringify(change)}`);
      }
    }
    const row = items(impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }), 'workflows').find((i) => i.objectId === `${WORKFLOW}/21`);
    expect(row?.effect).toBe('NONE');
    expect(row?.summary).not.toMatch(/^May change/);
  });

  it('README says how the summary follows the effect', () => {
    expect(read('README.md')).toContain('only a MAY_CHANGE row (or a BREAKS row made MAY_CHANGE) may say "May change: ..."');
  });
});
