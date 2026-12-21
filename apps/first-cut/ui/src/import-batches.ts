// Splits one parsed automation export into automation.import payloads small enough for one Forge bridge call.
//
// Forge limits a front-end invocation request to 500 KB (developer.atlassian.com/platform/forge/limits-invocation), and
// Jira exports every rule of the site in one file, so a large export must be sent in parts. Each part holds whole rules,
// never part of one: the resolver's mergeAutomationImport replaces every stored reference of a rule id that a new part
// names, so a rule split across two parts would keep only its last part. The parts together carry exactly the parsed
// file: every rule id once, every reference once, and the first part carries any rules counted without a distinct id,
// so the merged import has the same rule count as one call with the whole file.
import type { AutomationRef } from '../../src/model/types';

export interface ImportPayload {
  ruleCount: number;
  ruleIds: string[];
  refs: AutomationRef[];
}

/** One part: the payload, and the rules it holds (for "these rules were not imported"). */
export interface ImportBatch {
  payload: ImportPayload;
  /** the rule names of the part's rules (the id when the file names the rule nowhere else), in file order */
  ruleLabels: string[];
}

/** The size a part may reach: under Forge's 500 KB request limit with room for the bridge's own envelope. */
export const IMPORT_BATCH_MAX_BYTES = 400_000;

const encoder = new TextEncoder();
/** The UTF-8 size of a value as JSON, which is how the bridge sends a payload. */
export function jsonBytes(v: unknown): number {
  return encoder.encode(JSON.stringify(v)).length;
}

interface RuleGroup {
  id: string;
  label: string;
  refs: AutomationRef[];
  bytes: number;
}

/**
 * The parts to send, in file order. A rule larger than `maxBytes` on its own gets a part of its own (it cannot be split);
 * the call may then fail, and the page names that rule. An export with no rule gives one empty part, so the import still
 * records the file.
 */
export function planImportBatches(parsed: ImportPayload, maxBytes: number = IMPORT_BATCH_MAX_BYTES): ImportBatch[] {
  const order: string[] = [];
  const byId = new Map<string, RuleGroup>();
  const groupOf = (id: string): RuleGroup => {
    let g = byId.get(id);
    if (!g) {
      g = { id, label: id, refs: [], bytes: 0 };
      byId.set(id, g);
      order.push(id);
    }
    return g;
  };
  for (const id of parsed.ruleIds) groupOf(id);
  for (const r of parsed.refs) {
    const g = groupOf(r.ruleId);
    g.refs.push(r);
    if (g.label === g.id && r.ruleName) g.label = r.ruleName;
  }
  const named = new Set(parsed.ruleIds);
  // rules the file counted beyond its distinct ids (duplicate or missing ids): carried by the first part
  const extra = Math.max(0, parsed.ruleCount - named.size);

  // a rule's share of a part: its id in ruleIds and its references in refs, each with a separating comma
  for (const g of byId.values()) g.bytes = (named.has(g.id) ? jsonBytes(g.id) + 1 : 0) + g.refs.reduce((n, r) => n + jsonBytes(r) + 1, 0);

  const batches: ImportBatch[] = [];
  let ids: string[] = [];
  let refs: AutomationRef[] = [];
  let labels: string[] = [];
  let bytes = 0;
  const base = (first: boolean): number => jsonBytes({ ruleCount: (first ? extra : 0) + 1_000_000, ruleIds: [], refs: [] });
  const flush = (): void => {
    const first = batches.length === 0;
    batches.push({ payload: { ruleCount: ids.length + (first ? extra : 0), ruleIds: ids, refs }, ruleLabels: labels });
    ids = [];
    refs = [];
    labels = [];
    bytes = 0;
  };
  for (const id of order) {
    const g = byId.get(id) as RuleGroup;
    if (labels.length > 0 && base(batches.length === 0) + bytes + g.bytes > maxBytes) flush();
    if (named.has(g.id)) ids.push(g.id);
    refs.push(...g.refs);
    labels.push(g.label);
    bytes += g.bytes;
  }
  if (labels.length > 0 || batches.length === 0) flush();
  return batches;
}
