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

/** An Update field post function (system:update-field, or the legacy update-field functions). */
export function isUpdateFieldRule(ref: Pick<WorkflowRuleRef, 'ruleKind' | 'ruleType'>): boolean {
  if (ref.ruleKind !== 'postFunction') return false;
  const t = ref.ruleType.toLowerCase();
  return t === 'system:update-field' || t.includes('updateissuefield') || t.includes('updateissuecustomfield');
}

/**
 * Jira's "Copy value from other field" post function (system:copy-value-from-other-field, with the field to copy to in
 * parameters.targetFieldKey; the legacy CopyValueFromOtherFieldPostFunction). It writes its target field, and the value
 * it copies is the source field's, which the crawl does not read.
 */
export function isCopyValueRule(ref: Pick<WorkflowRuleRef, 'ruleKind' | 'ruleType'>): boolean {
  if (ref.ruleKind !== 'postFunction') return false;
  const t = ref.ruleType.toLowerCase();
  return t === 'system:copy-value-from-other-field' || t.includes('copyvaluefromotherfield');
}

/**
 * Whether a "Copy value from other field" rule ref is the field it copies into: `parameters.targetFieldKey`, or the
 * legacy `destinationFieldId` (src/crawl/rule-scan.ts keeps the path the field was found at). The source field's ref
 * (`sourceFieldKey`, `sourceFieldId`) only reads the field.
 */
export function copiesInto(ref: Pick<WorkflowRuleRef, 'ruleKind' | 'ruleType' | 'path'>): boolean {
  return isCopyValueRule(ref) && /targetfieldkey|destinationfieldid/i.test(ref.path);
}

/** Jira's field-value condition (system:check-field-value, or the legacy ValueFieldCondition). */
export function isFieldValueCondition(ref: Pick<WorkflowRuleRef, 'ruleKind' | 'ruleType'>): boolean {
  if (ref.ruleKind !== 'condition') return false;
  const t = ref.ruleType.toLowerCase();
  return t === 'system:check-field-value' || t.includes('valuefieldcondition');
}

/**
 * The trash experiment's rule this one is, in words, or null when none of them is [jira-behaviour-evidence E4: Jira's
 * own required-field validator (system:validate-field-value fieldRequired), Update field post function
 * (system:update-field) and field-value condition (system:check-field-value), on one workflow]. Only those were seen to
 * keep naming the field while it was in the trash and to work as before on restore.
 */
export function trashTestedRule(ref: WorkflowRuleRef): string | null {
  if (!isBuiltInRule(ref)) return null;
  if (requiresField(ref)) return 'a built-in required-field validator';
  if (isUpdateFieldRule(ref)) return 'a built-in Update field post function';
  if (isFieldValueCondition(ref)) return 'a built-in field-value condition';
  return null;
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
