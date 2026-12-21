// Plain words for workflow rules: the rule kind, the rule type (legacy names and newer rule keys with their subtypes),
// and the one question the evaluators ask of a validator: does it require the field to hold a value?
import type { WorkflowRuleRef } from '../model/types';
import { isRequiredFieldValidator } from '../crawl/rule-scan';

const RULE_KIND_WORD: Record<WorkflowRuleRef['ruleKind'], string> = { condition: 'Condition', validator: 'Validator', postFunction: 'Post function' };

export function ruleKindWord(ref: WorkflowRuleRef): string {
  return RULE_KIND_WORD[ref.ruleKind];
}

/** Legacy rule type names (FieldRequiredValidator) and newer rule keys (system:update-field) in plain words. */
const RULE_TYPE_LABEL: Record<string, string> = {
  fieldrequiredvalidator: 'Field required',
  fieldchangedvalidator: 'Field changed',
  updateissuecustomfieldpostfunction: 'Update custom field',
  updateissuefieldfunction: 'Update field',
  clearfieldvaluepostfunction: 'Clear field value',
  'system:update-field': 'Update field',
  'system:copy-value-from-other-field': 'Copy value from other field',
  copyvaluefromotherfieldpostfunction: 'Copy value from other field',
  valuefieldcondition: 'Field value',
  'system:check-field-value': 'Check field value',
};

/** system:validate-field-value is one rule key; `parameters.ruleType` says which validator it is. */
const VALIDATE_FIELD_VALUE_LABEL: Record<string, string> = {
  fieldRequired: 'Field required',
  fieldChanged: 'Field changed',
  fieldHasSingleValue: 'Field has a single value',
  fieldMatchesRegularExpression: 'Field matches a pattern',
  dateFieldComparison: 'Date comparison',
  windowDateComparison: 'Date comparison',
};

export function ruleTypeLabel(ruleType: string, ruleSubType: string | null = null): string {
  const low = ruleType.toLowerCase();
  if (low === 'system:validate-field-value') {
    return (ruleSubType !== null ? VALIDATE_FIELD_VALUE_LABEL[ruleSubType] : undefined) ?? 'Validate field value';
  }
  return RULE_TYPE_LABEL[low] ?? ruleType;
}

/**
 * A rule Jira itself ships: a newer rule key `system:*` (system:update-field, system:check-field-value,
 * system:validate-field-value, ...), or a legacy type, written as Jira's older API writes its own rules
 * (FieldRequiredValidator, UpdateIssueFieldFunction: a bare name) or under Jira's own `com.atlassian.jira.` package;
 * and the field was not found inside a JSON payload (a path marked `(JSON)`, src/crawl/rule-scan.ts), which is how an
 * app keeps its settings. Every other rule is another app's: a key with an app prefix (connect:*, forge:*), or a
 * vendor's class. The trash experiments tried only built-in rules [E4, E7], so what such a rule does is never said as
 * seen.
 */
export function isBuiltInRule(ref: Pick<WorkflowRuleRef, 'ruleType' | 'path'>): boolean {
  if (ref.path.includes('(JSON)')) return false;
  const low = ref.ruleType.trim().toLowerCase();
  if (low.startsWith('system:')) return true;
  if (low.includes(':')) return false;
  return !low.includes('.') || low.startsWith('com.atlassian.jira.');
}

/** A validator that requires the field to hold a value (legacy FieldRequiredValidator, or validate-field-value/fieldRequired). */
export function requiresField(ref: WorkflowRuleRef): boolean {
  return isRequiredFieldValidator(ref.ruleKind, ref.ruleType, ref.ruleSubType);
}

/**
 * A "Field changed" validator: it passes only when the field is changed during the transition (Jira's REST docs for
 * `system:validate-field-value`, ruleType `fieldChanged`; legacy FieldChangedValidator).
 */
export function isFieldChangedValidator(ref: WorkflowRuleRef): boolean {
  if (ref.ruleKind !== 'validator') return false;
  const low = ref.ruleType.toLowerCase();
  if (low === 'system:validate-field-value') return ref.ruleSubType === 'fieldChanged';
  return low === 'fieldchangedvalidator' || low.endsWith('.fieldchangedvalidator');
}
