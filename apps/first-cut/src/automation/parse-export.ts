// Parses a Jira automation rules export (the JSON an admin downloads from System > Automation rules > Export)
// and finds every reference to a custom field. Pure; runs in the admin's browser so the export never leaves it.
import type { AutomationRef } from '../model/types';
import { scanJql, type NameLookup } from './jql-scan';
import { DEFAULT_SYSTEM_FIELD_NAMES, asString, isObject, rulesOf, scopeOf, type JsonObject, type RuleScope } from './export-scope';

export interface FieldNameIndex {
  id: string;
  name: string;
  clauseNames: string[];
}

export interface ParsedExport {
  ruleCount: number;
  ruleIds: string[];
  refs: AutomationRef[];
  /** plain statements about parts of the file that were not understood */
  warnings: string[];
}

type Json = unknown;

const FIELD_KEYS = new Set(['field', 'fieldid', 'selectedfield', 'customfieldid', 'fieldkey']);
const JQL_KEYS = new Set(['jql', 'query', 'jqlquery']);
const SMART_PREFIXES = ['issue.fields.', 'issue.', 'triggerissue.', 'destinationissue.', 'createdissue.', 'changelog.', 'fieldchange.'];

interface Component {
  kind: string;
  type: string;
}

interface Walker {
  ids: ReadonlySet<string>;
  names: NameLookup;
  /** names sorted longest first, for smart values with spaces */
  nameList: readonly string[];
  /** lowercase system field names: `{{issue.priority}}` is the system field even when a custom field is named Priority */
  systemNames: ReadonlySet<string>;
  refs: AutomationRef[];
  seen: Set<string>;
  warnings: string[];
}

function componentKind(component: unknown): string | null {
  const c = asString(component);
  if (c === null) return null;
  const up = c.toUpperCase();
  if (up.includes('TRIGGER')) return 'trigger';
  if (up.includes('CONDITION')) return 'condition';
  if (up.includes('ACTION')) return 'action';
  if (up.includes('BRANCH')) return 'branch';
  return c.toLowerCase();
}

function record(w: Walker, scope: RuleScope, comp: Component, path: string, fieldId: string, form: 'NAME' | 'ID', asWritten: string): void {
  const key = `${scope.ruleId}|${fieldId}|${path}`;
  if (w.seen.has(key)) return;
  w.seen.add(key);
  w.refs.push({
    ruleId: scope.ruleId, ruleName: scope.ruleName, state: scope.state, componentKind: comp.kind, componentType: comp.type,
    fieldId, form, asWritten, path, projectIds: scope.projectIds,
  });
}

/** `{{issue.Severity}}`, `{{issue.fields.customfield_10050}}`, `{{#issue.Story points estimate}}`: the field after a known prefix. */
function smartValueField(body: string, w: Walker): { fieldId: string; form: 'NAME' | 'ID' } | null {
  const trimmed = body.trim().replace(/^[#/^]+/, '').trim();
  const low = trimmed.toLowerCase();
  const prefix = SMART_PREFIXES.find((p) => low.startsWith(p));
  if (prefix === undefined) return null;
  const rest = trimmed.slice(prefix.length);
  const restLow = rest.toLowerCase();
  const id = /^customfield_\d+/.exec(restLow);
  if (id && w.ids.has(id[0])) return { fieldId: id[0], form: 'ID' };
  const head = (/^[^.|}\s]*/.exec(restLow)?.[0] ?? '').trim();
  if (w.systemNames.has(head)) return null;
  for (const name of w.nameList) {
    if (!restLow.startsWith(name)) continue;
    const next = restLow[name.length];
    if (next === undefined || /[\s.|}),]/.test(next)) return { fieldId: w.names.get(name) ?? '', form: 'NAME' };
  }
  return null;
}

function scanString(w: Walker, scope: RuleScope, comp: Component, path: string, key: string, text: string): void {
  for (const m of text.matchAll(/\{\{([^{}]*)\}\}/g)) {
    const hit = smartValueField(m[1] ?? '', w);
    if (hit) record(w, scope, comp, path, hit.fieldId, hit.form, m[0]);
  }
  const keyLow = key.toLowerCase();
  if (JQL_KEYS.has(keyLow) || comp.type.toLowerCase().includes('jql')) {
    for (const hit of scanJql(text, w.names, w.ids)) record(w, scope, comp, path, hit.fieldId, hit.form, hit.asWritten);
  }
  // `fieldId: "Severity"` or `field: { value: "Severity" }`: a field selector by name
  if (FIELD_KEYS.has(keyLow) || FIELD_KEYS.has(parentKey(path))) {
    const byName = w.names.get(text.trim().toLowerCase());
    if (byName !== undefined) record(w, scope, comp, path, byName, 'NAME', text);
  }
  for (const m of text.matchAll(/\bcustomfield_(\d+)\b/g)) {
    if (w.ids.has(m[0])) record(w, scope, comp, path, m[0], 'ID', m[0]);
  }
  for (const m of text.matchAll(/\bcf\[\s*(\d+)\s*\]/gi)) {
    const fieldId = `customfield_${m[1]}`;
    if (w.ids.has(fieldId)) record(w, scope, comp, path, fieldId, 'ID', m[0]);
  }
}

/**
 * The Edit/Create issue action's "additional fields" JSON: its `fields` and `update` keys are field names or ids. The
 * export holds it as a JSON string (parsed here, then walked for smart values in the values) or already as an object.
 * False when a string could not be parsed (the caller then scans the raw text as usual).
 */
function scanAdvancedFields(w: Walker, scope: RuleScope, comp: Component, path: string, node: unknown): boolean {
  let parsed: unknown = node;
  if (typeof node === 'string') {
    try {
      parsed = JSON.parse(node);
    } catch {
      w.warnings.push(`Rule "${scope.ruleName}": advancedFields at ${path} is not valid JSON; its field names were not read`);
      return false;
    }
  }
  if (!isObject(parsed)) return false;
  for (const section of ['fields', 'update'] as const) {
    const block = parsed[section];
    if (!isObject(block)) continue;
    for (const key of Object.keys(block)) {
      const keyPath = `${path}.${section}.${key}`;
      const low = key.trim().toLowerCase();
      if (w.ids.has(key.trim())) record(w, scope, comp, keyPath, key.trim(), 'ID', key);
      else if (!w.systemNames.has(low)) {
        const byName = w.names.get(low);
        if (byName !== undefined) record(w, scope, comp, keyPath, byName, 'NAME', key);
      }
    }
  }
  if (typeof node === 'string') walk(w, scope, comp, path, '', parsed);
  return true;
}

/** The key one level up: for `components[0].value.field.value` -> `field`. */
function parentKey(path: string): string {
  const parts = path.split('.');
  const parent = parts[parts.length - 2] ?? '';
  return parent.replace(/\[\d+\]$/, '').toLowerCase();
}

function walk(w: Walker, scope: RuleScope, comp: Component, path: string, key: string, node: Json): void {
  const advanced = key.toLowerCase() === 'advancedfields';
  if (typeof node === 'string') {
    if (advanced && scanAdvancedFields(w, scope, comp, path, node)) return;
    scanString(w, scope, comp, path, key, node);
    return;
  }
  if (Array.isArray(node)) {
    node.forEach((child, i) => walk(w, scope, comp, `${path}[${i}]`, key, child));
    return;
  }
  if (!isObject(node)) return;
  if (advanced) scanAdvancedFields(w, scope, comp, path, node);
  const kind = componentKind(node['component']);
  const here: Component = kind === null ? comp : { kind, type: asString(node['type']) ?? comp.type };
  for (const [childKey, child] of Object.entries(node)) {
    if (child === null || child === undefined) continue;
    walk(w, scope, here, path === '' ? childKey : `${path}.${childKey}`, childKey, child);
  }
}

export function parseAutomationExport(json: unknown, fields: readonly FieldNameIndex[], systemFieldNames: readonly string[] = DEFAULT_SYSTEM_FIELD_NAMES): ParsedExport {
  const warnings: string[] = [];
  const { rules, warning } = rulesOf(json);
  if (warning) warnings.push(warning);
  const names = new Map<string, string>();
  for (const f of fields) {
    for (const n of [f.name, ...f.clauseNames]) {
      const low = n.trim().toLowerCase();
      if (low !== '' && !names.has(low)) names.set(low, f.id);
    }
  }
  const w: Walker = {
    ids: new Set(fields.map((f) => f.id)),
    names,
    nameList: [...names.keys()].sort((a, b) => b.length - a.length),
    systemNames: new Set(systemFieldNames.map((n) => n.trim().toLowerCase())),
    refs: [],
    seen: new Set(),
    warnings,
  };
  const ruleIds: string[] = [];
  rules.forEach((rule, i) => {
    if (!isObject(rule)) {
      warnings.push(`Rule ${i + 1} is not an object and was skipped`);
      return;
    }
    const scope = scopeOf(rule, i, warnings);
    ruleIds.push(scope.ruleId);
    const trigger = rule['trigger'];
    if (trigger !== undefined && trigger !== null) {
      const type = isObject(trigger) ? asString(trigger['type']) ?? '' : '';
      walk(w, scope, { kind: 'trigger', type }, 'trigger', 'trigger', trigger);
    }
    const components = rule['components'];
    if (components !== undefined && components !== null) walk(w, scope, { kind: 'component', type: '' }, 'components', 'components', components);
  });
  return { ruleCount: ruleIds.length, ruleIds, refs: w.refs, warnings };
}
