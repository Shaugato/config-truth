// The engine side of the crawl fix for a live project on a field scheme that the app cannot see
// (src/crawl/field-schemes.ts unseenProjectWarning). The fieldSchemes stage leaves such a project out of projectIds and
// warns; before this, the engine read the scheme as used by no live project: its rows said 'no live project uses the
// scheme, so nothing else changes' (COSMETIC), the delete and rename rows said 'Not affected: no live project uses this
// scheme', and another scheme could be called 'the last field scheme with a live project that holds it'.
import { describe, expect, it } from 'vitest';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { impactOf } from '../../src/impact/engine';
import { buildIndex, schemeLiveness } from '../../src/impact/index';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const ITS_SCHEME = 'Jira Service Management Field Configuration Scheme for Space ITS';

/** ITS (10039, on scheme 35) is live but the app cannot see it: the projects stage did not record it, the crawl warned. */
function itsUnseen(warnings?: string[]): Snapshot {
  const s = fs();
  s.projects = s.projects.filter((p) => p.id !== QP.ITS);
  s.fieldSchemes = s.fieldSchemes.map((x) => ({ ...x, projectIds: x.projectIds.filter((p) => p !== QP.ITS) }));
  s.stages.fieldSchemes.warnings = warnings ?? [unseenProjectWarning({ id: QS.its, name: ITS_SCHEME }, QP.ITS, 'ITS')];
  return s;
}

const schemeRow = (r: ImpactReport, id: string): ImpactItem => items(r, 'fieldSchemes').find((i) => i.objectId === id)!;

describe('a field scheme used only by a project the app cannot see', () => {
  it('removeFromFieldScheme: the scheme row says a project the app cannot see uses it, MAY_CHANGE, never "no live project uses the scheme"', () => {
    const r = impactOf(itsUnseen(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const row = schemeRow(r, QS.its);
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toBe(`The field leaves "${ITS_SCHEME}"; no project the app can see uses the scheme, but a live project the app cannot see uses it (see Not covered), so what else changes is not known`);
    expect(row.summary).toBe('The field leaves the scheme, its effect on projects the app cannot see is not known');
    expect(JSON.stringify(r)).not.toContain('no live project uses the scheme');
    expect(r.notCovered.join('\n')).toContain('no project ITS (10039) is visible to the app');
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });

  it('setRequiredInFieldScheme: the same, for making it required and optional', () => {
    for (const required of [true, false]) {
      const r = impactOf(itsUnseen(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required });
      const row = schemeRow(r, QS.its);
      const word = required ? 'required' : 'optional';
      if (!required) {
        // Customer impact is not required in scheme 35: already optional, the row ends the report as it did
        expect(row.effect).toBe('NONE');
        continue;
      }
      expect(row.effect).toBe('MAY_CHANGE');
      expect(row.consequence).toBe(`"Customer impact" becomes ${word} in "${ITS_SCHEME}"; no project the app can see uses the scheme, but a live project the app cannot see uses it (see Not covered), so what else changes is not known`);
      expect(summaryFits(row.summary), row.summary).toBe(true);
      expect(row.summary).toMatch(/cannot see/);
      expect(row.summary).not.toMatch(/nothing else changes/);
    }
  });

  it('the control: with no such warning, a scheme no live project uses still says so (COSMETIC)', () => {
    const r = impactOf(itsUnseen([]), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const row = schemeRow(r, QS.its);
    expect(row.effect).toBe('COSMETIC');
    expect(row.consequence).toBe(`The field leaves "${ITS_SCHEME}"; no live project uses the scheme, so nothing else changes`);
    expect(row.summary).toBe('The field leaves the scheme, nothing else changes');
  });

  it('the stage dropped warnings past the cap: any scheme may have such a project, said as "may use it"', () => {
    const r = impactOf(itsUnseen(['… and 4 more warnings not kept']), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its });
    const row = schemeRow(r, QS.its);
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toContain('; no project the app can see uses the scheme, but the fieldSchemes stage did not keep all its warnings, so a project the app cannot see may use it, so what else changes is not known');
  });

  it('a project warned under two schemes may use either: "is listed on it and on another field scheme, so it may use it"', () => {
    const w = [unseenProjectWarning({ id: QS.its, name: ITS_SCHEME }, QP.ITS, 'ITS'), unseenProjectWarning({ id: QS.ctsit, name: 'CTSIT scheme' }, QP.ITS, 'ITS')];
    const s = itsUnseen(w);
    const ix = buildIndex(s);
    expect(ix.unseenSchemeUse(QS.its)).toEqual({ use: 'maybe', why: 'listed' });
    expect(schemeLiveness(ix, ix.fieldSchemesById.get(QS.its)!)).toBe('maybe');
    const row = schemeRow(impactOf(s, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.its }), QS.its);
    expect(row.consequence).toContain('but a live project the app cannot see is listed on it and on another field scheme, so it may use it (see Not covered)');
  });

  it('the scheme counts as live: delete and rename rows no longer say "no live project uses this scheme"', () => {
    const ix = buildIndex(itsUnseen());
    expect(ix.unseenSchemeUse(QS.its)).toEqual({ use: 'certain', why: 'warned' });
    expect(schemeLiveness(ix, ix.fieldSchemesById.get(QS.its)!)).toBe('certain');
    for (const change of [{ kind: 'delete' as const }, { kind: 'rename' as const, newName: 'Incident severity' }]) {
      const row = schemeRow(impactOf(itsUnseen(), QF.severity, change), QS.its);
      expect(row.effect, change.kind).toBe('COSMETIC');
      expect(row.summary).not.toBe('Not affected: no live project uses this scheme');
    }
  });

  it('removing a field from the other scheme does not call that scheme "the last field scheme with a live project"', () => {
    // Affected service is in schemes 35 (ITS, unseen) and 36 (APPS) only
    const r = impactOf(itsUnseen(), QF.affectedService, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(JSON.stringify(r)).not.toContain('is the last field scheme with a live project');
    expect(JSON.stringify(r)).not.toContain('available in no company-managed project');
    const control = impactOf(itsUnseen([]), QF.affectedService, { kind: 'removeFromFieldScheme', schemeId: QS.apps });
    expect(JSON.stringify(control)).toContain('is the last field scheme with a live project');
  });
});
