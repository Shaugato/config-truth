// Shared by the engine tests: the items of one area, their "EFFECT RULE" labels, and the per-area counts of a report.
import type { Area, Effect, ImpactItem, ImpactReport } from '../../src/impact/types';

export const items = (r: ImpactReport, area: Area): ImpactItem[] => r.groups.find((g) => g.area === area)?.items ?? [];
export const effects = (r: ImpactReport, area: Area): string[] => items(r, area).map((i) => `${i.effect} ${i.rule}`);
export const areaCounts = (r: ImpactReport): Record<string, number> => Object.fromEntries(r.groups.map((g) => [g.area, g.items.length]));
export const totals = (r: ImpactReport): Record<Effect, number> => r.totals;
