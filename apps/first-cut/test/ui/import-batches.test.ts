// Automation.import sends a large export in parts of whole rules, each under Forge's 500 KB
// front-end request limit, and the parts merged one after another store exactly what one call with the whole file would.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { parseAutomationExport } from '../../src/automation/parse-export';
import type { AutomationImport } from '../../src/model/types';
import { mergeAutomationImport } from '../../src/resolver-deps';
import { fixtureSnapshot } from '../../ui/src/fixture-snapshot';
import { IMPORT_BATCH_MAX_BYTES, jsonBytes, planImportBatches } from '../../ui/src/import-batches';

const SEEDED = JSON.parse(readFileSync(fileURLToPath(new URL('../../scripts/out/automation-rule.json', import.meta.url)), 'utf8')) as { rule: Record<string, unknown> };
const FORGE_REQUEST_LIMIT = 500 * 1024;

/** An export of `n` copies of the seeded rule (3 field references each), plus `plain` rules that name no field. */
function bigExport(n: number, plain = 0): { rules: Record<string, unknown>[] } {
  const rules: Record<string, unknown>[] = [];
  for (let i = 0; i < n; i++) rules.push({ ...SEEDED.rule, uuid: `rule-${String(i).padStart(4, '0')}`, name: `Escalate S1 incidents ${i + 1}` });
  for (let i = 0; i < plain; i++) rules.push({ name: `Private HR rule ${i + 1}`, uuid: `plain-${i}`, state: 'ENABLED', trigger: { type: 'jira.manual.trigger', value: {} }, components: [] });
  return { rules };
}

const fields = fixtureSnapshot().fields.map((f) => ({ id: f.id, name: f.name, clauseNames: f.clauseNames }));

describe('planImportBatches', () => {
  it('splits 2,000 references (667 rules) into parts under 400 KB, each holding whole rules, together exactly the file', () => {
    const parsed = parseAutomationExport(bigExport(667, 5), fields);
    expect(parsed.refs.length).toBe(2001);
    // one call with the whole file is over Forge's limit
    expect(jsonBytes({ ruleCount: parsed.ruleCount, ruleIds: parsed.ruleIds, refs: parsed.refs })).toBeGreaterThan(FORGE_REQUEST_LIMIT);
    const batches = planImportBatches(parsed);
    expect(batches.length).toBeGreaterThan(1);
    for (const b of batches) expect(jsonBytes(b.payload)).toBeLessThanOrEqual(IMPORT_BATCH_MAX_BYTES);
    // whole rules: no rule's references are in two parts, and each part names the rules whose references it carries
    const partOf = new Map<string, number>();
    batches.forEach((b, i) => {
      for (const r of b.payload.refs) {
        expect(partOf.get(r.ruleId) ?? i).toBe(i);
        partOf.set(r.ruleId, i);
        expect(b.payload.ruleIds).toContain(r.ruleId);
      }
    });
    // together: every rule id once, every reference once, in file order, and the rule count of the file
    expect(batches.flatMap((b) => b.payload.ruleIds)).toEqual(parsed.ruleIds);
    expect(batches.flatMap((b) => b.payload.refs)).toEqual(parsed.refs);
    expect(batches.reduce((n, b) => n + b.payload.ruleCount, 0)).toBe(parsed.ruleCount);
    expect(batches.flatMap((b) => b.ruleLabels)).toHaveLength(672);
    expect(batches[0]?.ruleLabels[0]).toBe('Escalate S1 incidents 1');
  });

  it('merged one after another, the parts store what one call with the whole file stores (with and without an earlier import)', () => {
    const parsed = parseAutomationExport(bigExport(700, 3), fields);
    const whole = { ruleCount: parsed.ruleCount, ruleIds: parsed.ruleIds, refs: parsed.refs };
    const earlier: AutomationImport = { importedAt: '2026-12-19T00:00:00.000Z', ruleCount: 2, ruleIds: ['other-rule', 'rule-0001'], refs: [{ ...parsed.refs[0]!, ruleId: 'other-rule' }, { ...parsed.refs[0]!, ruleId: 'rule-0001', asWritten: 'old copy' }] };
    for (const prev of [null, earlier]) {
      const once = mergeAutomationImport(prev, whole, '2026-12-20T05:00:00.000Z');
      let stored = prev;
      for (const b of planImportBatches(parsed)) stored = mergeAutomationImport(stored, b.payload, '2026-12-20T05:00:00.000Z');
      expect(stored?.ruleCount).toBe(once.ruleCount);
      expect(new Set(stored?.ruleIds)).toEqual(new Set(once.ruleIds));
      expect([...(stored?.refs ?? [])].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))).toEqual([...once.refs].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
      // the re-imported rule keeps only the new copy
      expect(stored?.refs.some((r) => r.asWritten === 'old copy')).toBe(false);
    }
  });

  it('a small file is one part equal to the whole payload; an empty file is one empty part; a rule over the limit gets a part of its own', () => {
    const parsed = parseAutomationExport(SEEDED, fields);
    expect(planImportBatches(parsed).map((b) => b.payload)).toEqual([{ ruleCount: parsed.ruleCount, ruleIds: parsed.ruleIds, refs: parsed.refs }]);
    expect(planImportBatches({ ruleCount: 0, ruleIds: [], refs: [] }).map((b) => b.payload)).toEqual([{ ruleCount: 0, ruleIds: [], refs: [] }]);
    const three = parseAutomationExport(bigExport(3), fields);
    const tiny = planImportBatches(three, 200);
    expect(tiny.map((b) => b.payload.ruleIds)).toEqual([['rule-0000'], ['rule-0001'], ['rule-0002']]);
    expect(tiny.map((b) => b.payload.refs.length)).toEqual([3, 3, 3]);
  });

  it('rules counted beyond their distinct ids ride on the first part, so the merged rule count matches the file', () => {
    const parsed = { ruleCount: 5, ruleIds: ['a', 'b', 'a'], refs: [] };
    const batches = planImportBatches(parsed, 60);
    expect(batches.reduce((n, b) => n + b.payload.ruleCount, 0)).toBe(mergeAutomationImport(null, parsed, 't').ruleCount);
    let stored: AutomationImport | null = null;
    for (const b of batches) stored = mergeAutomationImport(stored, b.payload, 't');
    expect(stored?.ruleCount).toBe(mergeAutomationImport(null, parsed, 't').ruleCount);
  });
});
