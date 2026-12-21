// Pure: finds the custom fields a workflow rule's configuration names. Calls nothing, writes nothing.
//
// A reference is: a string equal to `customfield_NNNNN` (anywhere, also inside comma-separated lists such as
// fieldsRequired "customfield_1,customfield_2"); `cf[NNNNN]` inside any string; or a number/numeric string under a
// field-named key (fieldId, fieldIds, field, fields, fieldsRequired, sourceFieldId, destinationFieldId, fieldKey,
// customFieldId) that resolves to a known field id. The JSON path of each hit is recorded, e.g.
// `configuration.fieldIds[0]`; the root label is `configuration` for the classic `{type, configuration}` rule shape and
// `parameters` for the newer `{ruleKey, parameters}` shape (pass `root`).

export interface RuleRefFound {
  fieldId: string;
  path: string;
}

export interface RuleLike {
  type?: unknown;
  configuration?: unknown;
}

const VALIDATE_FIELD_VALUE = 'system:validate-field-value';

/** The newer API's `parameters.ruleType` (fieldRequired, fieldChanged, ...) when it is a string; null otherwise. */
export function ruleSubTypeOf(configuration: unknown): string | null {
  if (configuration === null || typeof configuration !== 'object' || Array.isArray(configuration)) return null;
  const v = (configuration as Record<string, unknown>)['ruleType'];
  return typeof v === 'string' && v !== '' ? v : null;
}

/** `ignoreContext` as Jira writes it ('true'/'false' strings or booleans); null when absent or unreadable. */
export function ignoreContextOf(configuration: unknown): boolean | null {
  if (configuration === null || typeof configuration !== 'object' || Array.isArray(configuration)) return null;
  const v = (configuration as Record<string, unknown>)['ignoreContext'];
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string') {
    const low = v.trim().toLowerCase();
    if (low === 'true') return true;
    if (low === 'false') return false;
  }
  return null;
}

/**
 * A validator that requires the field to hold a value: a legacy type naming "required" (FieldRequiredValidator), or the
 * newer system:validate-field-value with ruleType fieldRequired. The other subtypes (fieldChanged, dateFieldComparison,
 * ...) name a field without requiring a value.
 */
export function isRequiredFieldValidator(ruleKind: string, ruleType: string, ruleSubType: string | null): boolean {
  if (ruleKind !== 'validator') return false;
  if (ruleType.toLowerCase() === VALIDATE_FIELD_VALUE) return ruleSubType === 'fieldRequired';
  return /required/i.test(ruleType);
}

const FIELD_KEYS = new Set(['fieldid', 'fieldids', 'field', 'fields', 'fieldsrequired', 'sourcefieldid', 'destinationfieldid', 'fieldkey', 'customfieldid']);
const CF_IN_TEXT = /cf\s*\[\s*(\d+)\s*\]/gi;
const CUSTOM_ID = /^customfield_(\d+)$/i;

export function scanRuleForFieldRefs(rule: RuleLike, knownFieldIds: ReadonlySet<string>, root: 'configuration' | 'parameters' = 'configuration'): RuleRefFound[] {
  const found: RuleRefFound[] = [];
  const seen = new Set<string>();
  const add = (fieldId: string, path: string) => {
    const k = `${fieldId}|${path}`;
    if (seen.has(k)) return;
    seen.add(k);
    found.push({ fieldId, path });
  };

  const visit = (value: unknown, path: string, underFieldKey: boolean): void => {
    if (typeof value === 'string') {
      visitString(value, path, underFieldKey);
      return;
    }
    if (typeof value === 'number' && Number.isInteger(value) && underFieldKey) {
      const id = `customfield_${value}`;
      if (knownFieldIds.has(id)) add(id, path);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => visit(v, `${path}[${i}]`, underFieldKey));
      return;
    }
    if (value !== null && typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        visit(v, `${path}.${k}`, FIELD_KEYS.has(k.toLowerCase()));
      }
    }
  };

  const visitString = (text: string, path: string, underFieldKey: boolean): void => {
    const trimmed = text.trim();
    const direct = CUSTOM_ID.exec(trimmed);
    if (direct) {
      add(`customfield_${direct[1]}`, path);
      return;
    }
    if (underFieldKey && /^\d+$/.test(trimmed)) {
      const id = `customfield_${trimmed}`;
      if (knownFieldIds.has(id)) add(id, path);
      return;
    }
    if (trimmed.includes(',')) {
      for (const part of trimmed.split(',')) {
        const m = CUSTOM_ID.exec(part.trim());
        if (m) add(`customfield_${m[1]}`, path);
        else if (underFieldKey && /^\d+$/.test(part.trim()) && knownFieldIds.has(`customfield_${part.trim()}`)) add(`customfield_${part.trim()}`, path);
      }
    }
    // Jira reads the number in cf[...] as a number: `cf[010114]` is cf[10114] (strict jql/parse on the test site, 21 Dec 2026)
    for (const m of text.matchAll(CF_IN_TEXT)) add(`customfield_${(m[1] ?? '').replace(/^0+(?=\d)/, '')}`, path);
    if (underFieldKey && knownFieldIds.has(trimmed)) add(trimmed, path);
  };

  visit(rule.configuration, root, false);
  return found;
}
