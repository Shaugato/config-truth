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
