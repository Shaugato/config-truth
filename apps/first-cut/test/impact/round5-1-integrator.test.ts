// The engine half of "Request type evidence names the work type by id only".
// The page already rewrites "work type 10050" with the name (ui/src/format.ts withWorkTypeNames); the engine now writes
// the name itself, so stored and exported reports (scripts/out/live) carry it too, and the page's rewrite leaves it alone.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { withWorkTypeNames } from '../../ui/src/format';
import { QF, QRT, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const portal = (r: ImpactReport, id: string): ImpactItem | undefined => all(r).find((i) => i.objectKind === 'requestType' && i.objectId === id);

describe('request type evidence names its work type, with the id after it', () => {
  it('Severity required in ITS\'s scheme 35: each request type names its work type as "<name>" (<id>)', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    expect(portal(r, QRT.ask)?.evidence).toBe('portal form: not on it; work type "Ask a question" (10050)');
    expect(portal(r, QRT.submit)?.evidence).toBe('portal form: not on it; work type "Submit a request or incident" (10049)');
    expect(portal(r, QRT.emailed)?.evidence).toBe('request form: not on it; work type "Emailed request" (10051); no request type group');
    expect(portal(r, QRT.report)?.evidence).toBe('request form: not on it; work type "Submit a request or incident" (10049); no request type group');
    for (const i of all(r)) expect(i.evidence ?? '').not.toMatch(/work type \d+/);
  });

  it('a work type the snapshot does not name stays as its id', () => {
    const s = fs();
    s.workTypes = s.workTypes.filter((w) => w.id !== '10050');
    const r = impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    expect(portal(r, QRT.ask)?.evidence).toBe('portal form: not on it; work type 10050');
  });

  it("the page's own rewrite leaves the engine's named evidence as written (no doubled name)", () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const evidence = portal(r, QRT.ask)?.evidence ?? '';
    expect(withWorkTypeNames(evidence, new Map([['10050', 'Ask a question']]))).toBe(evidence);
  });
});
