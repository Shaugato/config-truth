// The snapshot: what one crawl of a Jira site recorded about custom fields and everything that refers to them.
// Every record is plain JSON (no Dates, no bigints) so it round-trips through Forge KVS unchanged.
// Field ids are Jira's `customfield_NNNNN` strings throughout; numeric ids appear only inside JQL `cf[NNNNN]`.

export const STAGES = [
  'projects',
  'fields',
  'contexts',
  'screens',
  'fieldSchemes',
  'fieldConfigs',
  'workflows',
  'filters',
  'boards',
  'requestTypes',
] as const;
export type Stage = (typeof STAGES)[number];

export interface ProjectRec {
  id: string;
  key: string;
  name: string;
  /** software | service_desk | business */
  typeKey: string;
  /** true for team-managed (next-gen) projects */
  simplified: boolean;
}

export interface FieldRec {
  id: string;
  name: string;
  /** Jira's custom type key, e.g. com.atlassian.jira.plugin.system.customfieldtypes:float; null when Jira gave none */
  typeKey: string | null;
  /** schema.type, e.g. number, string, array, option, user, datetime */
  schemaType: string | null;
  /** schema.items for arrays */
  schemaItems: string | null;
  searcherKey: string | null;
  isLocked: boolean;
  /** Jira's lastUsed.type: TRACKED | NOT_TRACKED | NO_INFORMATION; null when not expanded */
  lastUsedType: string | null;
  /** ISO time of last use when TRACKED */
  lastUsedAt: string | null;
  screensCount: number | null;
  contextsCount: number | null;
  description: string | null;
  /** Jira's JQL clause names for the field (display name and any aliases); filled from GET /rest/api/3/field */
  clauseNames: string[];
}

/** A system (built-in) field: needed only so a JQL reference to `Status` is never mistaken for a custom field. */
export interface SystemFieldRec {
  id: string;
  name: string;
  clauseNames: string[];
}

export interface ContextRec {
  fieldId: string;
  id: string;
  name: string;
  isGlobalContext: boolean;
  isAnyIssueType: boolean;
  /** empty when isGlobalContext */
  projectIds: string[];
  /** empty when isAnyIssueType */
  issueTypeIds: string[];
}

export interface ScreenRec {
  id: string;
  name: string;
  description: string | null;
}

/** The field sits on this screen (from GET /rest/api/3/field/{fieldId}/screens; the tab is not known). */
export interface ScreenFieldUse {
  fieldId: string;
  screenId: string;
}

export interface ScreenSchemeRec {
  id: string;
  name: string;
  /** screen ids per operation; `default` is the fallback for the others */
  screens: { default: string | null; create: string | null; edit: string | null; view: string | null };
  /** issue type screen schemes that use this screen scheme (any issue type) */
  issueTypeScreenSchemeIds: string[];
}

export interface IssueTypeScreenSchemeRec {
  id: string;
  name: string;
  projectIds: string[];
}

/** One field scheme (field-schemes sites only; docs/field-schemes.md 4.1). Ids normalised to strings. */
export interface FieldSchemeRec {
  id: string;
  name: string;
  description: string | null;
  isDefault: boolean;
  /** live projects using the scheme: GET /config/fieldschemes/{id}/projects minus deleted:true rows and projects the projects stage did not record */
  projectIds: string[];
  /** custom field ids in the scheme that the fields stage recorded (system fields and trashed fields dropped) */
  fieldIds: string[];
  /** Jira's fieldsCount, kept for diagnostics only: it is not the length of the field list */
  reportedFieldsCount: number | null;
}

/**
 * How one field scheme holds one custom field, stored only when it differs from "optional on every work type, removable,
 * requirement changeable": required anywhere, restricted to work types, a per-work-type override, or an operation Jira
 * withholds. A field in FieldSchemeRec.fieldIds with no row here has exactly that default.
 */
export interface FieldSchemeItem {
  schemeId: string;
  fieldId: string;
  /** parameters.isRequired; null when Jira gave no `parameters` (the field is restricted to work types) */
  isRequired: boolean | null;
  /** restrictedToWorkTypes; empty = every work type of every project using the scheme */
  workTypeIds: string[];
  /** workTypeParameters with isRequired, per work type (ids as strings) */
  workTypeRequired: { workTypeId: string; isRequired: boolean }[];
  /** false when allowedOperations lacks REMOVE (Jira will not take the field out of the scheme) */
  canRemove: boolean;
  /** false when allowedOperations lacks CHANGE_REQUIRED */
  canChangeRequired: boolean;
}

/** A work type (issue type). From GET /rest/api/3/issuetype. */
export interface WorkTypeRec {
  id: string;
  name: string;
  subtask: boolean;
}

/** The work types a project offers: its issue type scheme's mapping. */
export interface ProjectWorkTypes {
  projectId: string;
  workTypeIds: string[];
}

export interface FieldConfigRec {
  id: string;
  name: string;
  isDefault: boolean;
}

/** How one field configuration treats one custom field. Only rows where isHidden or isRequired is true are stored. */
export interface FieldConfigItem {
  configId: string;
  fieldId: string;
  isHidden: boolean;
  isRequired: boolean;
  renderer: string | null;
}

export interface FieldConfigSchemeRec {
  id: string;
  name: string;
  projectIds: string[];
  /** every field configuration the scheme maps an issue type (or the default) to */
  configIds: string[];
}

export interface WorkflowRec {
  /** workflow entity id when Jira gives one, else the name */
  id: string;
  name: string;
  isDefault: boolean;
  schemeIds: string[];
  /** projects reached through the schemes (from expand=projects) */
  projectIds: string[];
  transitionCount: number;
}

export interface WorkflowSchemeRec {
  id: string;
  name: string;
}

/** One workflow rule whose configuration names a custom field. */
export interface WorkflowRuleRef {
  workflowId: string;
  workflowName: string;
  transitionId: string;
  transitionName: string;
  /** the status the transition goes to, by name, when known */
  toStatusName: string | null;
  ruleKind: 'condition' | 'validator' | 'postFunction';
  /** Jira's rule type, e.g. FieldRequiredValidator, UpdateIssueCustomFieldPostFunction, ValueFieldCondition */
  ruleType: string;
  /**
   * The newer API's `parameters.ruleType` for rule keys that bundle several validators under one key
   * (system:validate-field-value: fieldRequired | fieldChanged | fieldHasSingleValue | fieldMatchesRegularExpression |
   * dateFieldComparison | windowDateComparison), or 'clearsField' (CLEARS_FIELD_SUBTYPE, src/crawl/rule-scan.ts) on a
   * post function that clears its field (system:update-field with an empty value, or ClearFieldValuePostFunction; the
   * value a post function sets is never stored); null for other legacy rules and when absent
   */
  ruleSubType: string | null;
  fieldId: string;
  /** the configuration key path where the field id was found, e.g. configuration.fieldIds[0] */
  path: string;
  /** whether the transition shows a screen (then a required field can be filled); null when unknown */
  hasScreen: boolean | null;
  /** the id of the screen the transition shows (legacy `screen.id`; v2 `transitionScreen.parameters.screenId` or the jira.fieldscreen.id property); null when none or unknown */
  transitionScreenId: string | null;
  /**
   * A required-field validator's `ignoreContext` flag (legacy `configuration.ignoreContext`, v2 `parameters.ignoreContext`;
   * 'true'/'false' strings or booleans): true means the validator skips the field where its context does not apply.
   * null when absent or for every other rule
   */
  ignoreContext: boolean | null;
}

export interface FilterRec {
  id: string;
  name: string;
  jql: string;
  /** 'private' when no share permissions, else the share kinds joined (e.g. project, group, loggedin, global) */
  sharing: string;
  /** project ids the filter is shared with (sharePermissions type project or projectRole, project.id); empty when none */
  sharedProjectIds: string[];
  favouritedCount: number;
  subscriptionCount: number;
}

/** A JQL text that names a custom field, by name or by `cf[NNNNN]`. One row per field per source. */
export interface JqlFieldRef {
  sourceKind: 'filter' | 'board_quick_filter' | 'board_sub_filter';
  /** filter id, or board id for board sources */
  sourceId: string;
  /** quick filter id for board_quick_filter */
  subId: string | null;
  fieldId: string;
  /** NAME: the display name (or an alias) was written; ID: cf[NNNNN] or customfield_NNNNN */
  form: 'NAME' | 'ID';
  /** the text as written in the JQL */
  asWritten: string;
  /** where in the query: a where clause or the ORDER BY */
  place: 'where' | 'orderBy';
}

export interface BoardRec {
  id: string;
  name: string;
  /** scrum | kanban | simple */
  type: string;
  filterId: string | null;
  projectKey: string | null;
  projectId: string | null;
  /** every project the board shows issues from (GET /rest/agile/1.0/board/{id}/project), ids as strings; empty when unread */
  projectIds: string[];
  estimationFieldId: string | null;
  rankFieldId: string | null;
  quickFilters: { id: string; name: string; jql: string }[];
  /** the board's sub-filter JQL (kanban) when set */
  subFilterJql: string | null;
}

export interface RequestTypeRec {
  serviceDeskId: string;
  projectId: string;
  projectKey: string;
  id: string;
  name: string;
  /** the work type (issue type) requests of this type create; null when Jira gave none */
  issueTypeId: string | null;
  /** request type groups; empty = not shown on the customer portal (email, agent or API only) */
  groupIds: string[];
  /** custom fields on the portal form (visible) */
  portalFieldIds: string[];
  /** of those, the ones marked required */
  requiredFieldIds: string[];
  /** custom fields hidden on the form but preset with a value */
  hiddenFieldIds: string[];
}

/** From an automation rules export the admin pasted or uploaded in the page (Forge cannot read rules itself). */
export interface AutomationRef {
  ruleId: string;
  ruleName: string;
  state: string;
  /** which rule part: trigger | condition | action | branch */
  componentKind: string;
  /** Jira's component type, e.g. jira.issue.field.changed, jira.issue.edit, jira.jql.condition */
  componentType: string;
  fieldId: string;
  form: 'NAME' | 'ID';
  asWritten: string;
  /** JSON path inside the rule where the reference sits */
  path: string;
  /** project ids the rule is scoped to; empty = global */
  projectIds: string[];
}

export interface AutomationImport {
  importedAt: string;
  ruleCount: number;
  /** the rule names the admin imported; stored so the page can say which rules were covered */
  ruleIds: string[];
  refs: AutomationRef[];
}

/** Per-stage facts about the crawl that produced the snapshot (coverage, honesty). */
export interface StageMeta {
  stage: Stage;
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  startedAt: string | null;
  finishedAt: string | null;
  /** records written for this stage (the main record kind) */
  count: number;
  /** REST calls made */
  calls: number;
  /** plain statements about what could not be read, e.g. 'boards: 403, Jira Software not licensed' */
  warnings: string[];
  error: string | null;
}

export interface CrawlStatus {
  runId: string;
  startedAt: string;
  finishedAt: string | null;
  state: 'running' | 'done' | 'failed';
  stages: Record<Stage, StageMeta>;
  /** the last stage event the consumer handled, for the page's progress line */
  lastEventAt: string | null;
}

/** The complete snapshot as the impact engine reads it. */
export interface Snapshot {
  runId: string;
  asOf: string;
  stages: Record<Stage, StageMeta>;
  projects: ProjectRec[];
  fields: FieldRec[];
  systemFields: SystemFieldRec[];
  contexts: ContextRec[];
  screens: ScreenRec[];
  screenFieldUses: ScreenFieldUse[];
  screenSchemes: ScreenSchemeRec[];
  issueTypeScreenSchemes: IssueTypeScreenSchemeRec[];
  fieldSchemes: FieldSchemeRec[];
  fieldSchemeItems: FieldSchemeItem[];
  workTypes: WorkTypeRec[];
  projectWorkTypes: ProjectWorkTypes[];
  fieldConfigs: FieldConfigRec[];
  fieldConfigItems: FieldConfigItem[];
  fieldConfigSchemes: FieldConfigSchemeRec[];
  workflows: WorkflowRec[];
  workflowSchemes: WorkflowSchemeRec[];
  workflowRuleRefs: WorkflowRuleRef[];
  filters: FilterRec[];
  jqlFieldRefs: JqlFieldRef[];
  boards: BoardRec[];
  requestTypes: RequestTypeRec[];
  automation: AutomationImport | null;
}

/** Which snapshot arrays each stage fills. The store writes exactly these keys for a stage. */
export const STAGE_OUTPUTS: Record<Stage, readonly (keyof Snapshot)[]> = {
  projects: ['projects'],
  fields: ['fields', 'systemFields'],
  contexts: ['contexts'],
  screens: ['screens', 'screenFieldUses', 'screenSchemes', 'issueTypeScreenSchemes'],
  fieldSchemes: ['fieldSchemes', 'fieldSchemeItems', 'workTypes', 'projectWorkTypes'],
  fieldConfigs: ['fieldConfigs', 'fieldConfigItems', 'fieldConfigSchemes'],
  workflows: ['workflows', 'workflowSchemes', 'workflowRuleRefs'],
  filters: ['filters', 'jqlFieldRefs'],
  boards: ['boards', 'jqlFieldRefs'],
  requestTypes: ['requestTypes'],
};

export function emptySnapshot(runId: string, asOf: string): Snapshot {
  const stages = Object.fromEntries(
    STAGES.map((s) => [s, { stage: s, status: 'pending', startedAt: null, finishedAt: null, count: 0, calls: 0, warnings: [], error: null } satisfies StageMeta]),
  ) as unknown as Record<Stage, StageMeta>;
  return {
    runId,
    asOf,
    stages,
    projects: [],
    fields: [],
    systemFields: [],
    contexts: [],
    screens: [],
    screenFieldUses: [],
    screenSchemes: [],
    issueTypeScreenSchemes: [],
    fieldSchemes: [],
    fieldSchemeItems: [],
    workTypes: [],
    projectWorkTypes: [],
    fieldConfigs: [],
    fieldConfigItems: [],
    fieldConfigSchemes: [],
    workflows: [],
    workflowSchemes: [],
    workflowRuleRefs: [],
    filters: [],
    jqlFieldRefs: [],
    boards: [],
    requestTypes: [],
    automation: null,
  };
}

/** `customfield_10023` -> `10023`; null for anything else. */
export function numericFieldId(fieldId: string): string | null {
  const m = /^customfield_(\d+)$/.exec(fieldId);
  return m ? (m[1] ?? null) : null;
}
