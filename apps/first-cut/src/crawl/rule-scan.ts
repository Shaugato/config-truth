// Pure: finds the custom fields a workflow rule's configuration names. Calls nothing, writes nothing.
//
// A reference is: a string equal to `customfield_NNNNN` (anywhere, also inside comma-separated lists such as
// fieldsRequired "customfield_1,customfield_2"); `cf[NNNNN]` inside any string; or a number/numeric string under a
// field-named key (fieldId, fieldIds, field, fields, fieldsRequired, sourceFieldId, destinationFieldId, fieldKey,
// customFieldId) that resolves to a known field id. The JSON path of each hit is recorded, e.g.
// `configuration.fieldIds[0]`; the root label is `configuration` for the classic `{type, configuration}` rule shape and
// `parameters` for the newer `{ruleKey, parameters}` shape (pass `root`).
//
// Rules from Connect and Forge apps (connect:expression-validator, connect:remote-workflow-function,
// forge:expression-validator, ...) keep their own settings in `parameters.config`, a JSON payload string, and often name
// fields inside a Jira expression (`issue.customfield_10114 != null`). So: a string that starts with `{` or `[` and
// parses as JSON is walked like the rest, its path marked `(JSON)` (`parameters.config(JSON).fieldId`); an object key
// equal to `customfield_NNNNN` is a reference; and a known field id that appears as a whole word inside longer text
// (`issue.customfield_10114`) is a reference, except in the value a rule sets or compares (`value`, `fieldValue`), which
// is the admin's own text. A field such a rule names only by its display name, or inside a script the app cannot read,
// is not found. Keys of an app's JSON payload that are not plain names (they may hold an account id or an email) are
// written `*` in the path, so the stored path never holds them.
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

/**
 * The ruleSubType the crawl records on a post function that clears its field. Jira's newer API has one rule key for
 * every Update field post function (system:update-field); the value it sets is `parameters.value`, and an empty value
 * clears the field: the test site's Reopen rule reads back `{"field":"customfield_10114","value":"","mode":""}`, which the older
 * API lists as ClearFieldValuePostFunction (docs/jira-behaviour-evidence.md, Reopen (61) and E7). The older API's
 * ClearFieldValuePostFunction gets it too. Only this flag is kept, never the value a post function sets (it may name a
 * person).
 */
export const CLEARS_FIELD_SUBTYPE = 'clearsField';

const UPDATE_FIELD = 'system:update-field';

/**
 * CLEARS_FIELD_SUBTYPE for a post function that clears its field: system:update-field whose `value` is the empty text
 * and whose `mode` is absent, empty or `replace` (append with nothing adds nothing), or the legacy
 * ClearFieldValuePostFunction. Null otherwise, and when the value is absent or not a text (then what it sets is unknown).
 */
export function clearSubTypeOf(ruleType: string, configuration: unknown): string | null {
  const low = ruleType.toLowerCase();
  if (low.endsWith('clearfieldvaluepostfunction')) return CLEARS_FIELD_SUBTYPE;
  if (low !== UPDATE_FIELD) return null;
  if (configuration === null || typeof configuration !== 'object' || Array.isArray(configuration)) return null;
  const o = configuration as Record<string, unknown>;
  const mode = o['mode'];
  const replaces = mode === undefined || mode === null || (typeof mode === 'string' && (mode === '' || mode.toLowerCase() === 'replace'));
  return o['value'] === '' && replaces ? CLEARS_FIELD_SUBTYPE : null;
}

/** A post function the crawl recorded as clearing the field it names (clearSubTypeOf). */
export function clearsItsField(ref: { ruleKind: string; ruleSubType: string | null }): boolean {
  return ref.ruleKind === 'postFunction' && ref.ruleSubType === CLEARS_FIELD_SUBTYPE;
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
/** the value an Update field post function sets or a value condition compares: the admin's own text */
const VALUE_KEYS = new Set(['value', 'fieldvalue']);
const CF_IN_TEXT = /cf\s*\[\s*(\d+)\s*\]/gi;
const CUSTOM_ID = /^customfield_(\d+)$/i;
/** a field id as a whole word inside longer text: `issue.customfield_10114`, `issue['customfield_10114']` */
const CUSTOM_ID_IN_TEXT = /\bcustomfield_(\d+)\b/gi;
/** a key kept as written in a path: a plain name; anything else (an account id, an email, a display name) is `*` */
const PLAIN_KEY = /^[A-Za-z_$][\w$-]{0,63}$/;
const HEX_ID = /^[0-9a-f]{24}$/i;
/** JSON payloads nested in JSON strings are followed this deep */
const MAX_JSON_DEPTH = 4;
/** a longer string is not parsed (it is still searched as text) */
const MAX_JSON_CHARS = 200_000;

function pathKey(k: string): string {
  return PLAIN_KEY.test(k) && !HEX_ID.test(k) ? k : '*';
}

/** The parsed value of a string that is a JSON object or array; undefined for any other string. */
function parseJsonPayload(trimmed: string): unknown {
  const first = trimmed[0];
  if ((first !== '{' && first !== '[') || trimmed.length > MAX_JSON_CHARS) return undefined;
  try {
    const v: unknown = JSON.parse(trimmed);
    return v !== null && typeof v === 'object' ? v : undefined;
  } catch {
    return undefined;
  }
}

export function scanRuleForFieldRefs(rule: RuleLike, knownFieldIds: ReadonlySet<string>, root: 'configuration' | 'parameters' = 'configuration'): RuleRefFound[] {
  const found: RuleRefFound[] = [];
  const seen = new Set<string>();
  const add = (fieldId: string, path: string) => {
    const k = `${fieldId}|${path}`;
    if (seen.has(k)) return;
    seen.add(k);
    found.push({ fieldId, path });
  };

  const visit = (value: unknown, path: string, underFieldKey: boolean, underValueKey: boolean, jsonDepth: number): void => {
    if (typeof value === 'string') {
      visitString(value, path, underFieldKey, underValueKey, jsonDepth);
      return;
    }
    if (typeof value === 'number' && Number.isInteger(value) && underFieldKey) {
      const id = `customfield_${value}`;
      if (knownFieldIds.has(id)) add(id, path);
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((v, i) => visit(v, `${path}[${i}]`, underFieldKey, underValueKey, jsonDepth));
      return;
    }
    if (value !== null && typeof value === 'object') {
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        const childPath = `${path}.${pathKey(k)}`;
        // an app's payload may key its settings by field: {"customfield_10114": {...}}
        const keyId = CUSTOM_ID.exec(k.trim());
        if (keyId) add(`customfield_${keyId[1]}`, childPath);
        const low = k.toLowerCase();
        visit(v, childPath, FIELD_KEYS.has(low), VALUE_KEYS.has(low), jsonDepth);
      }
    }
  };

  const visitString = (text: string, path: string, underFieldKey: boolean, underValueKey: boolean, jsonDepth: number): void => {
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
    // a Connect or Forge rule's `config`: a JSON payload string, walked like the rest of the rule (not the value a rule
    // sets or compares, which may itself be JSON text)
    if (!underValueKey && jsonDepth < MAX_JSON_DEPTH) {
      const parsed = parseJsonPayload(trimmed);
      if (parsed !== undefined) {
        visit(parsed, `${path}(JSON)`, underFieldKey, false, jsonDepth + 1);
        return;
      }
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
    // a known field id inside a Jira expression or other text; not in the value a rule sets or compares
    if (!underValueKey) {
      for (const m of text.matchAll(CUSTOM_ID_IN_TEXT)) {
        const id = `customfield_${m[1] ?? ''}`;
        if (knownFieldIds.has(id)) add(id, path);
      }
    }
    if (underFieldKey && knownFieldIds.has(trimmed)) add(trimmed, path);
  };

  visit(rule.configuration, root, false, false, 0);
  return found;
}
