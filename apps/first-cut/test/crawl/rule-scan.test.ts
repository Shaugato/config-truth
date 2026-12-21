import { describe, expect, it } from 'vitest';
import { ignoreContextOf, isRequiredFieldValidator, ruleSubTypeOf, scanRuleForFieldRefs } from '../../src/crawl/rule-scan';
import { collectRules } from '../../src/crawl/workflows';

const KNOWN = new Set(['customfield_10001', 'customfield_10002', 'customfield_10003']);

describe('scanRuleForFieldRefs', () => {
  it('reads a FieldRequiredValidator fieldIds array (system ids ignored)', () => {
    const r = scanRuleForFieldRefs({ type: 'FieldRequiredValidator', configuration: { ignoreContext: true, fieldIds: ['customfield_10002', 'versions', 'customfield_10003'] } }, KNOWN);
    expect(r).toEqual([
      { fieldId: 'customfield_10002', path: 'configuration.fieldIds[0]' },
      { fieldId: 'customfield_10003', path: 'configuration.fieldIds[2]' },
    ]);
  });

  it('reads an UpdateIssueCustomFieldPostFunction fieldId', () => {
    expect(scanRuleForFieldRefs({ type: 'UpdateIssueCustomFieldPostFunction', configuration: { fieldId: 'customfield_10001', fieldValue: '10050', mode: 'replace' } }, KNOWN)).toEqual([
      { fieldId: 'customfield_10001', path: 'configuration.fieldId' },
    ]);
  });

  it('reads CopyValueFromOtherFieldPostFunction source and destination', () => {
    expect(scanRuleForFieldRefs({ type: 'CopyValueFromOtherFieldPostFunction', configuration: { sourceFieldId: 'customfield_10003', destinationFieldId: 'customfield_10001', copyType: 'same' } }, KNOWN)).toEqual([
      { fieldId: 'customfield_10003', path: 'configuration.sourceFieldId' },
      { fieldId: 'customfield_10001', path: 'configuration.destinationFieldId' },
    ]);
  });

  it('reads a ValueFieldCondition and ignores its value even when it looks like a field id', () => {
    expect(scanRuleForFieldRefs({ type: 'ValueFieldCondition', configuration: { fieldId: 'customfield_10001', fieldValue: 'Critical', comparator: '=' } }, KNOWN)).toEqual([
      { fieldId: 'customfield_10001', path: 'configuration.fieldId' },
    ]);
  });

  it('resolves numeric ids under field keys only when known, and cf[] inside any text', () => {
    const r = scanRuleForFieldRefs(
      { type: 'X', configuration: { fieldId: 10002, other: 10001, fieldKey: '10003', note: 'copies cf[10001] and cf[77777]', fields: 'customfield_10001,customfield_10003' } },
      KNOWN,
    );
    expect(r).toEqual([
      { fieldId: 'customfield_10002', path: 'configuration.fieldId' },
      { fieldId: 'customfield_10003', path: 'configuration.fieldKey' },
      { fieldId: 'customfield_10001', path: 'configuration.note' },
      { fieldId: 'customfield_77777', path: 'configuration.note' },
      { fieldId: 'customfield_10001', path: 'configuration.fields' },
      { fieldId: 'customfield_10003', path: 'configuration.fields' },
    ]);
  });

  it('walks nested objects and arrays and records the JSON path', () => {
    const r = scanRuleForFieldRefs({ type: 'ScriptedCondition', configuration: { steps: [{ when: { field: 'customfield_10002' } }, { then: { set: ['customfield_10001'] } }] } }, KNOWN);
    expect(r).toEqual([
      { fieldId: 'customfield_10002', path: 'configuration.steps[0].when.field' },
      { fieldId: 'customfield_10001', path: 'configuration.steps[1].then.set[0]' },
    ]);
  });

  it('returns nothing without a configuration', () => {
    expect(scanRuleForFieldRefs({ type: 'RemoteOnlyCondition' }, KNOWN)).toEqual([]);
    expect(scanRuleForFieldRefs({ type: 'RemoteOnlyCondition', configuration: {} }, KNOWN)).toEqual([]);
  });
});

describe('collectRules', () => {
  it('finds rules in a flat list and inside a compound conditionsTree', () => {
    const tree = {
      nodeType: 'compound',
      operator: 'OR',
      conditions: [
        { nodeType: 'simple', type: 'A', configuration: { fieldId: 'customfield_10001' } },
        { nodeType: 'compound', operator: 'AND', conditions: [{ nodeType: 'simple', type: 'B', configuration: {} }] },
      ],
    };
    expect(collectRules([[{ type: 'C', configuration: {} }], tree]).map((r) => r.type)).toEqual(['C', 'A', 'B']);
  });
});

describe('scanRuleForFieldRefs, newer rule shape', () => {
  it('splits a comma-separated fieldsRequired under the classic shape too', () => {
    expect(scanRuleForFieldRefs({ type: 'FieldRequiredValidator', configuration: { fieldsRequired: 'customfield_10001,customfield_10002,versions' } }, KNOWN)).toEqual([
      { fieldId: 'customfield_10001', path: 'configuration.fieldsRequired' },
      { fieldId: 'customfield_10002', path: 'configuration.fieldsRequired' },
    ]);
  });

  it('labels paths with the parameters root for {ruleKey, parameters} rules', () => {
    expect(scanRuleForFieldRefs({ type: 'system:validate-field-value', configuration: { ruleType: 'fieldRequired', fieldsRequired: '10002,customfield_10003' } }, KNOWN, 'parameters')).toEqual([
      { fieldId: 'customfield_10002', path: 'parameters.fieldsRequired' },
      { fieldId: 'customfield_10003', path: 'parameters.fieldsRequired' },
    ]);
  });
});

describe('rule subtype, ignoreContext and the required-field question', () => {
  it('reads parameters.ruleType only when it is a non-empty string', () => {
    expect(ruleSubTypeOf({ ruleType: 'fieldChanged', fieldKey: 'customfield_10001' })).toBe('fieldChanged');
    expect(ruleSubTypeOf({ ruleType: '' })).toBeNull();
    expect(ruleSubTypeOf({ ruleType: 7 })).toBeNull();
    expect(ruleSubTypeOf({ fieldIds: ['customfield_10001'] })).toBeNull();
    expect(ruleSubTypeOf(null)).toBeNull();
    expect(ruleSubTypeOf(['ruleType'])).toBeNull();
  });

  it("reads ignoreContext as a boolean or as Jira's 'true'/'false' strings, else null", () => {
    expect(ignoreContextOf({ ignoreContext: true })).toBe(true);
    expect(ignoreContextOf({ ignoreContext: false })).toBe(false);
    expect(ignoreContextOf({ ignoreContext: 'true' })).toBe(true);
    expect(ignoreContextOf({ ignoreContext: 'False' })).toBe(false);
    expect(ignoreContextOf({ ignoreContext: 'yes' })).toBeNull();
    expect(ignoreContextOf({ errorMessage: 'x' })).toBeNull();
    expect(ignoreContextOf(undefined)).toBeNull();
  });

  it('only fieldRequired requires a value under system:validate-field-value; legacy names say "required"', () => {
    expect(isRequiredFieldValidator('validator', 'system:validate-field-value', 'fieldRequired')).toBe(true);
    for (const sub of ['fieldChanged', 'fieldHasSingleValue', 'fieldMatchesRegularExpression', 'dateFieldComparison', 'windowDateComparison', null]) {
      expect(isRequiredFieldValidator('validator', 'system:validate-field-value', sub), String(sub)).toBe(false);
    }
    expect(isRequiredFieldValidator('validator', 'FieldRequiredValidator', null)).toBe(true);
    expect(isRequiredFieldValidator('validator', 'FieldChangedValidator', null)).toBe(false);
    expect(isRequiredFieldValidator('condition', 'FieldRequiredValidator', null)).toBe(false);
    expect(isRequiredFieldValidator('postFunction', 'system:validate-field-value', 'fieldRequired')).toBe(false);
  });
});
