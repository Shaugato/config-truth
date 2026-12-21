// What the impact engine answers. Each verdict names its rule (F-NN, FS-NN; the README's verdict table lists them):
// an effect per dependent, the induced consequence, and a plain statement of why.

export type ChangeSpec =
  | { kind: 'delete' }
  | { kind: 'rename'; newName: string }
  | { kind: 'removeFromScreen'; screenId: string }
  /** field-configuration sites only: the resolver refuses it on a field-schemes snapshot */
  | { kind: 'hide'; configId: string }
  /** field-configuration sites only: on field-schemes sites contexts no longer limit projects */
  | { kind: 'narrowContext'; keepProjectIds: string[] }
  /** field-schemes sites: take the field out of scheme S (absent workTypeIds = every work type) */
  | { kind: 'removeFromFieldScheme'; schemeId: string; workTypeIds?: string[] }
  /** field-schemes sites: make the field required or optional in scheme S (absent workTypeIds = scheme-wide) */
  | { kind: 'setRequiredInFieldScheme'; schemeId: string; required: boolean; workTypeIds?: string[] };

export type Effect = 'BREAKS' | 'MAY_CHANGE' | 'COSMETIC' | 'NONE';

export type Area =
  | 'data'
  | 'jql'
  | 'boards'
  | 'workflows'
  | 'screens'
  | 'fieldSchemes'
  | 'fieldConfigs'
  | 'contexts'
  | 'portal'
  | 'automation';

export interface ImpactItem {
  effect: Effect;
  area: Area;
  /** the rule id in the product's table this verdict comes from, e.g. F-06 */
  rule: string;
  objectKind: 'filter' | 'board' | 'quickFilter' | 'workflow' | 'transition' | 'screen' | 'fieldScheme' | 'fieldConfig' | 'context' | 'requestType' | 'automationRule' | 'issues' | 'project';
  objectId: string;
  objectName: string;
  /** project keys the object reaches, when known (empty = unknown or none) */
  projectKeys: string[];
  /** exactly what was found, e.g. 'Validator "Field required" on transition "Resolve" requires Severity' */
  what: string;
  /**
   * One short plain line a viewer reads first (at most 90 characters, no semicolons, no quotes of Jira's error text):
   * the outcome for this object, e.g. 'Returns no issues once the field is deleted' or 'Stops requiring Severity on Start work'.
   * It must never claim more than `consequence`, which carries the full, hedged explanation.
   */
  summary: string;
  /** what the change does to it, in plain words */
  consequence: string;
  /** a path on the Jira site (starts with /) that opens the object */
  link: string | null;
  /** the exact evidence, e.g. the JQL as written, or the rule configuration key */
  evidence: string | null;
}

export interface ImpactGroup {
  area: Area;
  title: string;
  items: ImpactItem[];
}

export interface ImpactReport {
  fieldId: string;
  fieldName: string;
  change: ChangeSpec;
  asOf: string;
  totals: Record<Effect, number>;
  groups: ImpactGroup[];
  /** one line per area the snapshot could not read (its stage failed or was skipped), or that this app never reads */
  notCovered: string[];
  /** a short verdict for the header, e.g. 'Deleting Severity breaks 4 things in 3 projects.' */
  headline: string;
}
