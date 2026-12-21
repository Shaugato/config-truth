// The outer shape of an automation export: where the rules sit, and each rule's identity and project scope.
// Pure helpers for parse-export.ts.

export type JsonObject = Record<string, unknown>;

export const isObject = (v: unknown): v is JsonObject => typeof v === 'object' && v !== null && !Array.isArray(v);
export const asString = (v: unknown): string | null => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : null);

export interface RuleScope {
  ruleId: string;
  ruleName: string;
  state: string;
  /** project ids the rule is scoped to; empty = global */
  projectIds: string[];
}

/**
 * Jira's system fields a smart value `{{issue.X}}` always binds to, whatever custom field shares the name. Lowercase
 * comparison; a caller may pass the site's own list (GET /rest/api/3/field) instead.
 */
export const DEFAULT_SYSTEM_FIELD_NAMES: readonly string[] = [
  'summary', 'description', 'status', 'priority', 'assignee', 'reporter', 'key', 'project', 'issuetype', 'labels',
  'components', 'fixVersions', 'created', 'updated', 'resolution', 'duedate', 'environment',
];

/** `ari:cloud:jira:<site>:project/10001` -> `10001` */
const PROJECT_ARI = /^ari:cloud:jira:[^:]*:project\/(\d+)$/;

export function rulesOf(json: unknown): { rules: unknown[]; warning: string | null } {
  if (Array.isArray(json)) return { rules: json, warning: null };
  if (isObject(json) && Array.isArray(json['rules'])) return { rules: json['rules'], warning: null };
  // one rule as the automation REST API returns it: { rule: {...}, connections: [...] }
  if (isObject(json) && isObject(json['rule'])) return { rules: [json['rule']], warning: null };
  return { rules: [], warning: 'Unknown export shape: expected { "rules": [...] } or an array of rules; nothing was read' };
}

/**
 * Project ids from `projects[]` (objects with projectId/id, or bare ids), from `ruleScope.resources[]` project ARIs, and
 * from `ruleScopeARIs[]` (the shape the automation REST API gives a rule).
 */
function projectIdsOf(rule: JsonObject): string[] {
  const ids: string[] = [];
  const add = (id: string | null): void => {
    if (id !== null && !ids.includes(id)) ids.push(id);
  };
  const projects = Array.isArray(rule['projects']) ? rule['projects'] : [];
  for (const p of projects) add(isObject(p) ? asString(p['projectId']) ?? asString(p['id']) : asString(p));
  const scope = rule['ruleScope'];
  const resources = [
    ...(isObject(scope) && Array.isArray(scope['resources']) ? scope['resources'] : []),
    ...(Array.isArray(rule['ruleScopeARIs']) ? rule['ruleScopeARIs'] : []),
  ];
  for (const r of resources) {
    const m = typeof r === 'string' ? PROJECT_ARI.exec(r.trim()) : null;
    add(m?.[1] ?? null);
  }
  return ids;
}

export function scopeOf(rule: JsonObject, position: number, warnings: string[]): RuleScope {
  const id = asString(rule['id']) ?? asString(rule['uuid']);
  const name = asString(rule['name']);
  if (id === null || name === null) {
    warnings.push(`Rule ${position + 1} has no ${id === null ? 'id' : 'name'}; it is recorded as "${id ?? name ?? `rule ${position + 1}`}"`);
  }
  return { ruleId: id ?? name ?? `rule-${position + 1}`, ruleName: name ?? id ?? `Rule ${position + 1}`, state: asString(rule['state']) ?? 'UNKNOWN', projectIds: projectIdsOf(rule) };
}
