// The fixture snapshot (ui/src/fixture-snapshot.ts) is meant to show what the app shows on the seeded test site. This test runs the
// engine on both, for every change the live crawl runner wrote a report for (scripts/out/live/impact/<field>/*.json),
// and checks they agree on the headline, the totals and each item's effect, rule, object and projects. The fixture
// carries an imported automation rule and the live crawl does not, so the fixture's automation is left out here.
// Item text is not compared: project lists in it follow each record's own order, which may differ.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import type { ChangeSpec, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { FX_FIELD, fixtureSnapshot } from '../../ui/src/fixture-snapshot';

const LIVE_DIR = fileURLToPath(new URL('../../scripts/out/live/', import.meta.url));
const SEEDED = [FX_FIELD.severity, FX_FIELD.customerImpact, FX_FIELD.affectedService, FX_FIELD.effortPoints, FX_FIELD.targetReleaseDate, FX_FIELD.rootCause];

function shape(r: ImpactReport) {
  const items = r.groups
    .flatMap((g) => g.items)
    .map((i) => `${i.effect} ${i.rule} ${i.objectKind}:${i.objectId} [${[...i.projectKeys].sort().join(',')}]`)
    .sort();
  return { headline: r.headline, totals: r.totals, items };
}

describe.skipIf(!existsSync(LIVE_DIR + 'snapshot.json'))('fixture snapshot vs the live crawl', () => {
  it('the engine gives the same report on the fixture and on the live snapshot for every change the runner wrote', () => {
    const live = JSON.parse(readFileSync(LIVE_DIR + 'snapshot.json', 'utf8')) as Snapshot;
    const fx: Snapshot = { ...fixtureSnapshot(), automation: null };
    let compared = 0;
    for (const fieldId of SEEDED) {
      const dir = `${LIVE_DIR}impact/${fieldId}/`;
      if (!existsSync(dir)) continue;
      for (const name of readdirSync(dir)) {
        const written = JSON.parse(readFileSync(dir + name, 'utf8')) as { change?: ChangeSpec };
        if (!written.change) continue;
        expect(shape(impactOf(fx, fieldId, written.change)), `${fieldId} ${name}`).toEqual(shape(impactOf(live, fieldId, written.change)));
        compared += 1;
      }
    }
    expect(compared).toBeGreaterThan(30);
  });
  it('Rank and Story Points have the same dependents on the fixture as on the live crawl (board 41 and the seven Rank filters)', () => {
    const live = JSON.parse(readFileSync(LIVE_DIR + 'snapshot.json', 'utf8')) as Snapshot;
    const fx: Snapshot = { ...fixtureSnapshot(), automation: null };
    for (const fieldId of [FX_FIELD.rank, FX_FIELD.storyPoints]) {
      for (const change of [{ kind: 'delete' }, { kind: 'rename', newName: 'Renamed field' }] as ChangeSpec[]) {
        expect(shape(impactOf(fx, fieldId, change)), `${fieldId} ${change.kind}`).toEqual(shape(impactOf(live, fieldId, change)));
      }
    }
    // the records Rank depends on, and the stage counts the Overview shows for them
    const ids = (xs: { id: string }[]) => xs.map((x) => x.id).sort();
    expect(ids(fx.filters)).toEqual(ids(live.filters));
    expect(ids(fx.boards)).toEqual(ids(live.boards));
    expect(fx.boards.find((b) => b.id === '41')).toEqual(live.boards.find((b) => b.id === '41'));
    expect(fx.stages.filters.count).toBe(live.stages.filters.count);
    expect(fx.stages.boards.count).toBe(live.stages.boards.count);
    const rank = impactOf(fx, FX_FIELD.rank, { kind: 'delete' });
    expect(rank.groups.flatMap((g) => g.items).filter((i) => i.objectKind === 'board').map((i) => i.objectId).sort()).toEqual(['39', '40', '41']);
  });
});
