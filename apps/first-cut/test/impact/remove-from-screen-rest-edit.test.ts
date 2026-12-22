// removeFromScreen x a validator on the field: the REST-edit route a workflow row offers. [E5] (docs/jira-behaviour-
// evidence.md) saw a REST edit set a field that no screen held only for a field the project's field scheme required; a
// REST edit of an optional field that no screen holds was not tried (a field-configuration site refuses one with "cannot
// be set. It is not on the appropriate screen, or unknown."). So the route is said as seen only for projects whose
// field scheme requires the field, and as untested elsewhere. Also: the crawl reads which work type uses which screen
// scheme (the screens stage reads the issue type screen scheme mapping) but does not keep it, and every removeFromScreen
// sentence says so in the same words as Not covered.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QP, QS, QSCREEN, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const SEEN = "Jira accepted a REST edit of a field on no screen that the project's field scheme required";
const UNTESTED = "not tested for a field the project's field scheme leaves optional";

const transition = (r: ImpactReport, id: string): ImpactItem => all(r).find((i) => i.area === 'workflows' && i.objectId.endsWith(`/${id}`))!;

/** Make the field required in ITS's field scheme too. */
function requiredInIts(s: Snapshot, fieldId: string): Snapshot {
  s.fieldSchemeItems.push({ schemeId: QS.its, fieldId, isRequired: true, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true });
  return s;
}

describe('removeFromScreen F-30 rows: the REST-edit route only where the project\'s field scheme requires the field', () => {
  it('Severity (required in APPS, optional in ITS) off 10062: Start work says "can" for APPS and "may" for ITS', () => {
    const start = transition(impactOf(fs(), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), '21');
    expect(start.effect).toBe('BREAKS');
    expect(start.consequence.endsWith(`; a REST edit can still set it first in APPS (${SEEN}), and may in ITS (${UNTESTED})`)).toBe(true);
  });

  it('Customer impact (optional in both) off 10062: Resolve says the route is untested', () => {
    const resolve = transition(impactOf(fs(), QF.customerImpact, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), '31');
    expect(resolve.effect).toBe('BREAKS');
    expect(resolve.consequence).toContain(`; a REST edit may still set it first (${UNTESTED}: ${SEEN})`);
    expect(resolve.consequence).not.toContain('a REST edit can still set');
  });

  it('required in every project the row names: the route is said as seen, without a project list', () => {
    const s = requiredInIts(fs(), QF.customerImpact);
    s.fieldSchemeItems.push({ schemeId: QS.apps, fieldId: QF.customerImpact, isRequired: true, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true });
    const resolve = transition(impactOf(s, QF.customerImpact, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), '31');
    expect(resolve.consequence.endsWith(`; a REST edit can still set it first (${SEEN})`)).toBe(true);
    const start = transition(impactOf(requiredInIts(fs(), QF.severity), QF.severity, { kind: 'removeFromScreen', screenId: QSCREEN.incident }), '21');
    expect(start.consequence).toContain(`; a REST edit can still set it first (${SEEN})`);
    expect(start.consequence).not.toContain(UNTESTED);
  });

  it('no removeFromScreen workflow row says a REST edit "can" set a field without naming where it was seen', () => {
    for (const fieldId of [QF.severity, QF.customerImpact, QF.affectedService]) {
      for (const row of all(impactOf(fs(), fieldId, { kind: 'removeFromScreen', screenId: QSCREEN.incident })).filter((i) => i.area === 'workflows')) {
        expect(row.consequence, row.objectId).not.toContain('Jira accepted a REST edit of a field on no screen)');
      }
    }
  });

});

describe('removeFromScreen sentences: which work type uses which screen scheme is read but not kept', () => {
  it('no source string in src/impact says the mapping "is not read"', () => {
    const dir = new URL('../../src/impact/', import.meta.url);
    for (const name of readdirSync(dir).filter((n) => n.endsWith('.ts'))) {
      expect(readFileSync(new URL(name, dir), 'utf8'), name).not.toContain('screen scheme is not read');
    }
  });

  it('a second edit screen in APPS and ITS: the F-30 rows say "read by the crawl but not kept", as Not covered does', () => {
    const s = fs();
    s.screens.push({ id: '10099', name: 'Incident edit screen', description: '' });
    s.screenFieldUses.push({ fieldId: QF.severity, screenId: '10099' }, { fieldId: QF.customerImpact, screenId: '10099' });
    s.screenSchemes.push({ id: '10099', name: 'Incident edit scheme', screens: { default: '10099', create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10044'] });
    s.issueTypeScreenSchemes[2] = { ...s.issueTypeScreenSchemes[2]!, projectIds: [QP.APPS, QP.ITS] };
    for (const fieldId of [QF.severity, QF.customerImpact]) {
      const r = impactOf(s, fieldId, { kind: 'removeFromScreen', screenId: QSCREEN.incident });
      const rows = all(r).filter((i) => i.area === 'workflows');
      expect(rows.length, fieldId).toBeGreaterThan(0);
      for (const row of rows) {
        expect(row.consequence).not.toContain('screen scheme is not read');
        if (row.consequence.includes('another edit screen')) expect(row.consequence).toContain('which work type uses which screen scheme is read by the crawl but not kept');
      }
      expect(rows.some((i) => i.consequence.includes('read by the crawl but not kept')), fieldId).toBe(true);
    }
  });
});
