// Verdicts for deleting a custom field (rules F-06 to F-13).
import { numericFieldId, type AutomationRef, type FieldConfigItem, type FieldRec, type FieldSchemeRec, type JqlFieldRef, type WorkflowRuleRef } from '../model/types';
import { linkFor } from './links';
import { ruleTypeLabel } from './rule-words';
import { hasLiveProject, isAvailable, requiredForWorkType, type SnapshotIndex } from './index';
import { byNameClauseUse, emptyClauseUse, fieldsMaybeUnknownToJql, fieldsUnknownToJql, idleUnseenDoubt, isListOnlyField, onlyNotEmptyClauses, otherFieldsNamed, ownIdClauseUse, writtenName } from './jql-scope';
import { andKeys, fit, keyList, named } from './summary';
import {
  andList, automationRuleSubject, automationRules, boardFieldUseSubject, boardSubject, componentWords, configItemSubject, contextSubject,
  fieldSchemeSubject, issuesSubject, jqlSources, jqlSourceSubject, q, requestTypeSubject, ruleRefSubject, screenSubject, verdict,
  lowerFirst, upperFirst, workflowInNoLiveProject, workflowProjectIds, workflowUsageUnread, workflowUsageUnreadWhy, usageUnreadWords, automationScopeNotLive, automationScopeNotLiveRow,
  workflowHiddenProjects, automationScopeUnseen, ifScopeLive, unsureSchemeWords, workTypeWords, issuesOfTypes,
} from './dependents';
import type { HiddenProject, JqlSource, Subject } from './dependents';
import type { ImpactItem } from './types';
import { onDeadProjects } from './dead-projects';
import { unknownWhy } from './change-screen';
import { fullTextDeleteItems } from './full-text';
import { UNSETTLED_IF_UNUSED, UNSETTLED_SUMMARY, unsettledJqlRow } from './unsettled-jql';
import {
  CONFIG_WORK_TYPES_NOT_KEPT, BY_NAME_NOT_GROUP, BY_NAME_OR_KEPT, DELETE_VALIDATOR_BESIDE_UNTESTED, BY_NAME_OR_KEPT_BY_ID, DELETE_BOARD_VERDICTS, DELETE_IDLE_AUTOMATION, DELETE_IDLE_DATA_VERDICT, DELETE_UNSETTLED_AUTOMATION, IDLE_UNSEEN_DOUBT, IDLE_UNSEEN_SUMMARY, DELETE_IDLE_JQL_VERDICT, DELETE_JQL_ALSO_SORTS, DELETE_JQL_VERDICTS, DELETE_RULE_OUTSIDE_VERDICTS, DELETE_RULE_UNREAD_SUMMARIES, DELETE_RULE_VERDICTS, DELETE_VALIDATOR_BESIDE_STOP, RULE_NOT_RUN, TRASHED_BY_ID_AT_FIRST, TRASHED_BY_ID_LATER, trashedRuleNote, jqlUnknownFieldError,
  jqlUnknownSortError, ruleCaseOf, UNTESTED_RULE_CASES, type RuleCase, sharedNameNote, sharedNameWords, type DeleteJqlCase, type JqlFormCase,
} from './verdicts';

/**
 * Whether the field scheme makes the field required: '' when it requires it on every work type it gives the field,
 * ' for "Bug" issues' when only on some (workTypeRequired, or the work types it gives the field that a per-work-type
 * setting leaves required), ' on every work type except "Task"' when it requires it scheme-wide but a per-work-type
 * setting makes it optional on some, null when it does not.
 */
function requiredInScheme(ix: SnapshotIndex, schemeId: string, fieldId: string): string | null {
  const item = ix.schemeItem(schemeId, fieldId);
  if (item === null) return null;
  if (item.isRequired === true) {
    // the scheme gives the field only some work types: name those it stays required on
    if (item.workTypeIds.length > 0) {
      const req = item.workTypeIds.filter((w) => requiredForWorkType(item, w));
      if (req.length === 0) return null;
      return req.length === new Set(item.workTypeIds).size ? '' : ` for ${issuesOfTypes(ix, req)}`;
    }
    const optional = item.workTypeRequired.filter((r) => !r.isRequired).map((r) => r.workTypeId);
    return optional.length === 0 ? '' : ` on every work type except ${workTypeWords(ix, optional)}`;
  }
  const some = item.workTypeRequired.filter((r) => r.isRequired).map((r) => r.workTypeId);
  return some.length === 0 ? null : ` for ${issuesOfTypes(ix, some)}`;
}

/**
 * The clause as Jira names it in its error: unquoted (single or double quotes) and unescaped (\<char>, \uXXXX), as
 * strict validation wrote it for `'Nonexistent zq field'`, `Nonexistent\ zq\ field` and `Nonexistent\u0020zq`
 * (jql-scope.ts writtenName); cf[N] as written.
 */
export function clauseAsJiraNamesIt(asWritten: string): string {
  return writtenName(asWritten);
}

/**
 * The references of one JQL text whose written name another custom field also answers to (otherFieldsNamed), split
 * from the others, with the words for them: '"Severity" (customfield_10999)'. Such a name is expected to stay known
 * after a delete or rename, meaning the other field (verdicts.ts sharedNameWords; not tested).
 */
export function splitSharedRefs(ix: SnapshotIndex, field: FieldRec, refs: readonly JqlFieldRef[]): {
  own: JqlFieldRef[]; shared: JqlFieldRef[]; name: string; others: string; many: boolean;
} {
  const shared: JqlFieldRef[] = [];
  const own: JqlFieldRef[] = [];
  const others = new Map<string, FieldRec>();
  for (const ref of refs) {
    const named = otherFieldsNamed(ix, field, ref);
    if (named.length === 0) own.push(ref);
    else {
      shared.push(ref);
      for (const f of named) others.set(f.id, f);
    }
  }
  const list = [...others.values()].map((f) => `"${f.name}" (${f.id})`);
  const others2 = list.length <= 1 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  return { own, shared, name: shared[0] === undefined ? '' : writtenName(shared[0].asWritten), others: others2, many: others.size > 1 };
}

/**
 * Jira's own JQL error, quoted as strict validation writes it (single quotes around the clause as written in the
 * JQL, closing full stop) [jira-behaviour-evidence E1, E3, E4]. Search itself gives no error for such a clause.
 */
export const FIELD_DOES_NOT_EXIST = (asWritten: string): string =>
  `Jira's JQL validation reports ${jqlUnknownFieldError(clauseAsJiraNamesIt(asWritten))}`;

/** Jira's validation error for an ORDER BY field it cannot sort by, quoted as strict validation writes it [verdicts.ts P1]. */
export const SORT_NOT_POSSIBLE = (asWritten: string): string =>
  `Jira's JQL validation reports ${jqlUnknownSortError(clauseAsJiraNamesIt(asWritten))}`;

/** Jira's validation sentence for one reference: the sort error for an ORDER BY reference, the unknown-field error elsewhere. */
export function jqlErrorFor(ref: JqlFieldRef): string {
  return ref.place === 'orderBy' ? SORT_NOT_POSSIBLE(ref.asWritten) : FIELD_DOES_NOT_EXIST(ref.asWritten);
}

/** Atlassian's note on the custom-field trash, appended to every automation dependent of a deleted field (not tested). */
export const TRASHED_FIELD_NOTE = 'Atlassian: a trashed field is removed from any automations, advanced workflow functions, or third-party apps that use it';

/**
 * Said where a row names the projects where the field is available: a project whose field scheme no longer holds the
 * field may still store values, hidden there, which JQL still matches [E2]; the snapshot does not record them.
 */
/**
 * Said on the data row of a field-schemes site whose field schemes were not read (SnapshotIndex.schemesUnread): the
 * contexts do not tell where the field is available there, so the row names every company-managed project.
 */
export const SCHEMES_UNREAD_WHERE = "the site's field schemes could not be read, so the projects named are every company-managed project, where the field may be available; which of them have it is not known";

/**
 * Said on the data row when the crawl could not tell which field model the site runs (fieldModelOf 'unknown', and not a
 * field-schemes site whose schemes were not read): the projects named are the ones the field's contexts cover, which on a
 * site that runs field schemes do not decide where a field is available (every field has a global context there: E6).
 */
export const MODEL_UNKNOWN_WHERE = "the crawl could not tell whether the site runs field schemes or field configurations, so the projects named are those the field's contexts cover; on a site that runs field schemes, contexts do not decide where a field is available";

/**
 * Said on the data row of a field that no field scheme a project uses holds, but that the crawl found Jira lists as
 * available in some company-managed project ('listed'), or could not tell ('unsettled'): Jira makes some product fields
 * available outside field schemes (docs/field-schemes.md 2.5), so the row names every company-managed project.
 */
export const UNPLACED_WHERE = (how: 'listed' | 'unsettled'): string => how === 'listed'
  ? 'no field scheme a project uses holds the field, but Jira lists it as available in a company-managed project (Jira makes some product fields available outside field schemes), so the projects named are every company-managed project; which of them have it is not known'
  : 'no field scheme a project uses holds the field, and the crawl could not tell whether Jira makes it available in a company-managed project anyway, so the projects named are every company-managed project; which of them have it, if any, is not known';

/**
 * Said on the data row of a field the crawl's outside-scheme warning lists in more projects than it names
 * (SnapshotIndex.outsideUncounted): the row also names the company-managed projects whose field scheme leaves the field
 * out and that the warning does not name (fieldMaybeProjectIds), as Jira may list it there.
 */
export const OUTSIDE_UNCOUNTED_WHERE = (keys: string): string =>
  `Jira lists the field as available outside field schemes in more projects than the crawl named (see the crawl status), so the projects named include ${keys}, where it may be available; which of them have it is not known`;

const HIDDEN_VALUES_REST = 'a project whose field scheme no longer holds it may still store values, hidden there (JQL still matches them), which the snapshot does not record';
export const HIDDEN_VALUES_ELSEWHERE = `the projects named are those where the field is available; ${HIDDEN_VALUES_REST}`;

/**
 * Said instead of HIDDEN_VALUES_ELSEWHERE when the field is available in no project the app can see, so the row names
 * none: a field recorded from GET /field's list alone may be a team-managed project's own field, which no field scheme
 * holds (jql-scope.ts listOnlyFieldIds), and the crawl does not read which project holds it; any other such field may
 * still have values stored, hidden, in projects whose field scheme no longer holds it [E2].
 */
export const NO_PROJECT_NAMED = (listOnly: boolean): string => listOnly
  ? 'the row names no project: no field scheme of a project the app can see holds the field; it may be a team-managed project\'s own field (a team-managed project keeps its fields outside field schemes), and which project holds it was not read'
  : 'the row names no project: the field is available in no project the app can see; a project whose field scheme no longer holds it may still store values, hidden there (JQL still matches them), which the snapshot does not record';

/** Restoring the field from the trash brings back what names it (README F-11 row; observed in E4). */
const RESTORE_REPAIRS = 'restoring the field from the trash within 60 days repairs it';

/** The stored-values row opens the issues that hold a value now (`cf[N] is not EMPTY`); a non-numeric id keeps the field link. */
function withValuesSearch(subject: Subject, field: FieldRec): Subject {
  const n = numericFieldId(field.id);
  return n === null ? subject : { ...subject, link: linkFor({ kind: 'issues', jql: `cf[${n}] is not EMPTY` }) };
}

function withNote(subject: Subject, note: string): Subject {
  return { ...subject, evidence: subject.evidence === null ? note : `${subject.evidence}; ${note}` };
}

/**
 * How a JQL text names the field: in a where clause by name (wins over an id there), only by id in a where clause, or
 * only in its ORDER BY. The ref is the one Jira's error is quoted from. Null for no refs.
 */
export function jqlFormOf(refs: readonly JqlFieldRef[]): { form: JqlFormCase; ref: JqlFieldRef } | null {
  const where = refs.filter((r) => r.place !== 'orderBy');
  const byName = where.find((r) => r.form === 'NAME');
  if (byName) return { form: 'byName', ref: byName };
  const byId = where[0];
  if (byId) return { form: 'byId', ref: byId };
  const first = refs[0];
  return first ? { form: 'orderOnly', ref: first } : null;
}

/** The JQL text of a source: a filter's, a quick filter's or a board's sub-filter's; null when the snapshot lacks it. */
export function sourceJql(ix: SnapshotIndex, source: Pick<JqlSource, 'sourceKind' | 'sourceId' | 'subId'>): string | null {
  if (source.sourceKind === 'filter') return ix.filtersById.get(source.sourceId)?.jql ?? null;
  const board = ix.boardsById.get(source.sourceId);
  if (source.sourceKind === 'board_sub_filter') return board?.subFilterJql ?? null;
  return board?.quickFilters.find((f) => f.id === source.subId)?.jql ?? null;
}

/**
 * The delete case of a JQL text: jqlFormOf's form, with a where clause by name told apart by whether every issue it
 * matches must pass a clause on that name ('byName': it returns none) or such a clause is OR-ed with others that still
 * return their issues ('byNameSome'; byNameClauseUse in jql-scope.ts, read-only probe of 21 Dec 2026), a cf[N] where
 * clause told apart by how it relies on an empty value of the field [P3: an EMPTY clause on a field in the trash matched
 * no issue] (emptyClauseUse in jql-scope.ts), and, with no such clause, by whether every clause on the field only asks
 * for a value (`is not EMPTY`: never tried on a trashed field that held values; onlyNotEmptyClauses in jql-scope.ts).
 */
export function deleteCaseOf(ix: SnapshotIndex, field: FieldRec, form: JqlFormCase, jql: string | null): DeleteJqlCase {
  if (form === 'byName' && jql !== null) {
    if (byNameClauseUse(ix, jql, field).use !== 'some') return 'byName';
    // the clauses it can still match through may be the field's own cf[N] clauses, which later match nothing [P3]
    return ownIdClauseUse(ix, jql, field) === 'all' ? 'byNameById' : 'byNameSome';
  }
  if (form !== 'byId' || jql === null) return form;
  const use = emptyClauseUse(ix, jql, field);
  if (use !== 'none') return use === 'all' ? 'byIdEmpty' : 'byIdSomeEmpty';
  return onlyNotEmptyClauses(ix, jql, field) ? 'byIdNotEmpty' : 'byId';
}

/** The cases whose where clause may still return issues, so an ORDER BY on the field may change the order. */
const ORDER_MAY_CHANGE: ReadonlySet<DeleteJqlCase> = new Set(['byNameSome', 'byNameById', 'byId', 'byIdSomeEmpty', 'byIdNotEmpty']);


/**
 * Jira's validation sentence for a JQL text naming a deleted field: the where clause's error, and, when its where
 * clause names the field by name (or matches only through an EMPTY clause on it) and its ORDER BY names it too, the
 * sort error as well (P1: strict validation of that shape reported both); such a text returns no issues, so the order
 * is not mentioned. A cf[N] where clause that still matches values gets the sort error in its own clause
 * (DELETE_JQL_ALSO_SORTS), which also says the order may change.
 */
export function deleteJqlErrors(how: { form: DeleteJqlCase; ref: JqlFieldRef }, sortRef: JqlFieldRef | undefined): string {
  if (ORDER_MAY_CHANGE.has(how.form) || how.form === 'orderOnly' || sortRef === undefined) return jqlErrorFor(how.ref);
  return `${jqlErrorFor(how.ref)} and ${jqlUnknownSortError(clauseAsJiraNamesIt(sortRef.asWritten))}`;
}

/**
 * delete x a field scheme with a live project that requires the field [E4]: the scheme kept the field's entry while it
 * was in the trash, but whether Jira still refuses creates without it was not tested. The row names the projects using
 * the scheme: those the app can see, and those it cannot see by the key the fieldSchemes stage's warning gives
 * (reachKeys does the same); with neither, it speaks of the projects using the scheme. A project listed on more than one
 * field scheme may use another one, so the row then holds there only if it uses this one (as the scheme changes say).
 */
function requiredSchemeRow(ix: SnapshotIndex, field: FieldRec, scheme: FieldSchemeRec, place: string, required: string): ImpactItem {
  const listed = [...new Set(scheme.projectIds)];
  const visible = listed.filter((p) => ix.projectsById.has(p));
  // only the projects with a work type the scheme requires the field for (its work type restriction and per-work-type
  // requirements met against the work types the project has; a project whose work types were not recorded keeps the
  // ones the scheme names, so it may): a create elsewhere never needed the field
  const seen = visible.filter((p) => ix.requirementUnder(scheme, field.id, p) !== null);
  const without = ix.projectKeys(visible.filter((p) => !seen.includes(p)));
  const hidden = listed.filter((p) => !ix.projectsById.has(p) && ix.unseenProjectKey(p) !== null).map((p) => ix.unseenProjectKey(p)!).sort();
  if (seen.length === 0 && hidden.length === 0 && without.length > 0) {
    return verdict('fieldSchemes', 'COSMETIC', 'F-10', fieldSchemeSubject(ix, scheme, field),
      `${place}; it is required there${required}, but none of the projects using it (${keyList(without)}) has a work type it is required for, so no create there needs it`,
      'Stays listed in the scheme while the field is in the trash');
  }
  const keys = [...ix.projectKeys(seen), ...hidden];
  const unsure = seen.filter((p) => ix.unsureScheme(p));
  const S = q(scheme.name);
  const K = keyList(keys);
  const where = keys.length === 0 ? 'the projects using this scheme' : K;
  const notes = [
    ...(without.length === 0 ? [] : [`${andKeys(without)} ${without.length === 1 ? 'has' : 'have'} no work type it is required for, so creates there do not need it`]),
    ...(hidden.length === 0 ? [] : [`${andKeys(hidden)} ${hidden.length === 1 ? 'is a project' : 'are projects'} the app cannot see (see Not covered)`]),
    ...(unsure.length === 0 ? [] : [`${unsureSchemeWords(ix, unsure)}, so this holds there only if ${unsure.length === 1 ? 'it uses' : 'they use'} ${S}`]),
  ];
  // every project the row names may use another field scheme: the summary says the row holds only if they use this one
  const allUnsure = unsure.length > 0 && unsure.length === keys.length;
  const UK = keyList(ix.projectKeys(unsure));
  // the scheme requires the field on only some work types of every project the row names (and none it cannot see is
  // named): the summary speaks of some creates, as the sentence names the work types
  const someOnly = hidden.length === 0 && seen.length > 0 && seen.every((p) => ix.requirementUnder(scheme, field.id, p)?.workTypeIds !== 'all');
  const creates = someOnly ? 'Some creates' : 'Creates';
  const summary = allUnsure
    ? fit(...named(field.name, (f) => `If ${UK} ${unsure.length === 1 ? 'uses' : 'use'} this scheme, ${lowerFirst(creates)} there may still require ${f} (not tested)`),
      `If ${UK} ${unsure.length === 1 ? 'uses' : 'use'} this scheme, ${lowerFirst(creates)} there may still require the field (not tested)`,
      `${creates} may still require the field while it is in the trash (not tested)`)
    : keys.length === 0
      ? fit(...named(field.name, (f) => `${creates} may still require ${f} while it is in the trash (not tested)`), `${creates} may still require the field while it is in the trash (not tested)`)
      : fit(...named(field.name, (f) => `${creates} in ${K} may still require ${f} while it is in the trash (not tested)`),
        `${creates} may still require the field while it is in the trash (not tested)`);
  return verdict('fieldSchemes', 'MAY_CHANGE', 'F-10', fieldSchemeSubject(ix, scheme, field),
    `${place}; it is required there${required}; whether Jira still refuses creates in ${where} without it while the field is in the trash was not tested (a required-field validator on a field in the trash stopped checking it), and the entry cannot be made optional meanwhile${notes.map((n) => `; ${n}`).join('')}`,
    summary);
}

/**
 * delete x a field configuration's setting for the field (field-configuration sites). The trash test [E4] ran on a
 * field-schemes site, where the scheme kept the field's entry (required flag included) while the field was in the trash
 * and gave it back on restore; what a field configuration does was not tested, so no row says the setting disappears.
 * A configuration that requires the field is MAY_CHANGE, as a field scheme that requires it is: whether Jira still
 * refuses creates without it was not tested. It names the projects that use the configuration and have the field (its
 * contexts reach them, or were not all read), as hide does (change-screen.ts hideItems): a configuration no project uses,
 * or whose projects the field's contexts do not reach, requires it for no create, so NONE. A project whose field
 * configuration scheme maps this configuration beside others uses it for some work types only, and which ones is not
 * kept (CONFIG_WORK_TYPES_NOT_KEPT). Any other setting is COSMETIC.
 */
function deleteConfigItemRow(ix: SnapshotIndex, field: FieldRec, item: FieldConfigItem): ImpactItem {
  const subject = configItemSubject(ix, item, field);
  const back = 'restoring the field should bring the setting back (not tested)';
  if (item.isRequired) {
    const usedBy = ix.configProjectIds(item.configId);
    if (usedBy.length === 0) {
      return verdict('fieldConfigs', 'NONE', 'F-10', subject,
        `It requires the field, but no project uses this field configuration, so no create needs it; ${back}`,
        'Not affected: no project uses this field configuration');
    }
    const withField = usedBy.filter((p) => isAvailable(ix.availabilityIn(field.id, p)) !== false);
    if (withField.length === 0) {
      return verdict('fieldConfigs', 'NONE', 'F-10', { ...subject, projectKeys: [] },
        `It requires the field, but no project that uses this field configuration has ${q(field.name)} (its contexts do not reach them), so no create there needs it; ${back}`,
        'Not affected: no project using this configuration has the field');
    }
    const keys = ix.projectKeys(withField.filter((p) => ix.projectsById.has(p)));
    const K = keyList(keys);
    const where = keys.length === 0 ? 'the projects using this field configuration' : K;
    // a project whose field configuration scheme maps this configuration beside others uses it for some work types only
    const sharedWith = (p: string): boolean => ix.snapshot.fieldConfigSchemes.some((s) => s.projectIds.includes(p) && s.configIds.includes(item.configId) && new Set(s.configIds).size > 1);
    const some = withField.filter(sharedWith);
    const someKeys = ix.projectKeys(some.filter((p) => ix.projectsById.has(p)));
    const someNote = some.length === 0 ? ''
      : `; ${someKeys.length === 0 ? 'the field configuration scheme of a project using it' : `in ${keyList(someKeys)}, the field configuration scheme`} maps it beside other configurations, so it applies there to some work types only (${CONFIG_WORK_TYPES_NOT_KEPT})`;
    const allSome = some.length === withField.length;
    const lead = allSome ? 'Some creates' : 'Creates';
    return verdict('fieldConfigs', 'MAY_CHANGE', 'F-10', withField.length < usedBy.length ? { ...subject, projectKeys: keys } : subject,
      `It requires the field${item.isHidden ? ' and hides it' : ''}; whether Jira still refuses creates in ${where} without it while the field is in the trash was not tested (a required-field validator on a field in the trash stopped checking it)${someNote}; ${back}`,
      keys.length === 0
        ? fit(...named(field.name, (f) => `${lead} may still require ${f} while it is in the trash (not tested)`), `${lead} may still require the field while it is in the trash (not tested)`)
        : fit(...named(field.name, (f) => `${lead} in ${K} may still require ${f} while it is in the trash (not tested)`),
          `${lead} may still require the field while it is in the trash (not tested)`));
  }
  const setting = item.isHidden ? 'hidden' : 'shown';
  return verdict('fieldConfigs', 'COSMETIC', 'F-10', subject,
    `Its setting (the field is ${setting} here) stays with the field while it is in the trash (not tested); ${back}`,
    'Its setting stays with the field in the trash (not tested)');
}

/** What a deleted field does to a workflow rule, by rule kind (the verdict lives in verdicts.ts). */
export function ruleConsequenceWhenGone(ix: SnapshotIndex, ref: WorkflowRuleRef, fieldName: string): string {
  const used = `workflow ${q(ref.workflowName)} is used in ${keyList(ix.projectKeys(workflowProjectIds(ix, ref.workflowId))) || 'no project'}`;
  return DELETE_RULE_VERDICTS[ruleCaseOf(ref)].consequence(q(ref.transitionName), fieldName, used);
}

/**
 * The workflow's projects where the field is not available for certain, on a field-schemes snapshot (none otherwise):
 * there a required-field validator on it already lets the transition through without a value [E2, E3: whatever
 * ignoreContext says], so deleting the field changes nothing for it. A project whose availability is unknown counts as
 * having the field.
 */
export function ruleProjectsWithoutField(ix: SnapshotIndex, ref: WorkflowRuleRef, field: FieldRec): string[] {
  if (ix.fieldModel !== 'fieldSchemes') return [];
  return workflowProjectIds(ix, ref.workflowId).filter((p) => isAvailable(ix.availabilityIn(field.id, p)) === false);
}

/**
 * On a field-schemes site, the workflow's projects where the crawl could not tell whether the field is available
 * (availabilityIn 'unknown': the field schemes were not read, a project on no recorded scheme or on several that
 * disagree, or a field Jira may make available outside the field schemes). The 422 and the hidden transition were seen
 * in a project whose field scheme held the field [E4]; where the field is not available, what a post function or
 * condition does was not tested, and a required-field validator already skips it [E2, E3].
 */
export function ruleProjectsUnsure(ix: SnapshotIndex, ref: WorkflowRuleRef, field: FieldRec): string[] {
  if (!ix.schemesSite) return [];
  return workflowProjectIds(ix, ref.workflowId).filter((p) => isAvailable(ix.availabilityIn(field.id, p)) === 'unknown');
}

/** What deleteRuleRow has worked out for a rule before it reaches the projects of unknown availability. */
interface RuleRowParts {
  subject: Subject;
  ruleText: (t: string, used: string) => string;
  summaryKind: RuleCase;
  stop: DeleteStop;
  besideOf: DeleteBeside;
}

/** The summary of a rule row whose every project the field may or may not be available in. */
function unsureRuleSummary(kind: RuleCase, t: string, name: string, stop: DeleteStop): string {
  const tail = '(availability not known)';
  const which: RuleCase = kind === 'requiredValidator' && stop !== null ? (stop === 'fails' ? 'postFunction' : 'condition') : kind;
  if (which === 'postFunction') return fit(...named(name, (f) => `${t} may fail while ${f} is in the trash ${tail}`), `The transition may fail while the field is in the trash ${tail}`);
  if (which === 'condition') return fit(...named(name, (f) => `${t} may no longer be offered while ${f} is in the trash ${tail}`), `The transition may not be offered while the field is in the trash ${tail}`);
  if (which === 'requiredValidator') return fit(...named(name, (f) => `${t} may stop requiring ${f} while it is in the trash ${tail}`), `The transition may stop requiring the field while it is in the trash ${tail}`);
  // a rule whose trash behaviour was not tested: its own summary already says it may
  return DELETE_RULE_VERDICTS[which].summary(t, name);
}

/**
 * The delete row of a rule whose workflow runs in projects where the crawl could not tell whether the field is
 * available (ruleProjectsUnsure). Where some project of the workflow is known to have the field, the rule's own verdict
 * stands, with a clause on the others; where none is, what the rule does is said as holding if the field is available
 * there, MAY_CHANGE, so the headline does not count a break the evidence does not show.
 */
function unsureRuleRow(ix: SnapshotIndex, ref: WorkflowRuleRef, field: FieldRec, unsure: readonly string[], without: readonly string[], parts: RuleRowParts): ImpactItem {
  const { subject, ruleText, summaryKind, stop, besideOf } = parts;
  const name = field.name;
  const kind = ruleCaseOf(ref);
  const open = DELETE_RULE_VERDICTS[kind];
  const t = q(ref.transitionName);
  const all = workflowProjectIds(ix, ref.workflowId);
  const sure = all.filter((p) => !unsure.includes(p) && !without.includes(p));
  const UK = keyList(ix.projectKeys(unsure));
  const why = unknownWhy(ix, unsure, field.id);
  // what holds where the field is not available, for the rules whose sentence does not already say what was not tested
  const elsewhere = kind === 'requiredValidator' ? 'the validator already lets the transition through without a value (seen when a field was outside the project\'s field scheme, whatever ignoreContext says)'
    : kind === 'postFunction' ? 'whether the transition fails was not tested'
      : kind === 'condition' ? 'whether the transition is still offered was not tested' : null;
  const outNote = without.length === 0 || elsewhere === null ? '' : `; in ${keyList(ix.projectKeys(without))}, where the field is not available, ${elsewhere}`;
  const used = `workflow ${q(ref.workflowName)} is used in ${keyList(ix.projectKeys(all))}`;
  const keys = ix.projectKeys([...sure, ...unsure]);
  if (sure.length > 0) {
    const doubt = `whether the field is available in ${UK} is not known (${why})${elsewhere === null ? '' : `; where it is not, ${elsewhere}`}`;
    const summary = kind === 'requiredValidator' && stop !== null ? DELETE_VALIDATOR_BESIDE_STOP.summary(ref.transitionName, name, stop)
      : DELETE_RULE_VERDICTS[summaryKind].summary(ref.transitionName, name);
    return verdict('workflows', open.effect, open.rule, { ...subject, projectKeys: keys }, ruleText(t, `${used}; ${doubt}${outNote}`), summary);
  }
  const doubt = `whether the field is available there is not known (${why})${elsewhere === null ? '' : `; where it is not, ${elsewhere}`}`;
  const text = UNTESTED_RULE_CASES.has(kind) && besideOf === null
    ? ruleText(t, `${used}; whether the field is available in ${UK} is not known (${why})${outNote}`)
    : `If the field is available in ${UK}, ${lowerFirst(ruleText(t, used))}; ${doubt}${outNote}`;
  return verdict('workflows', 'MAY_CHANGE', open.rule, { ...subject, projectKeys: keys }, text, unsureRuleSummary(summaryKind, ref.transitionName, name, stop));
}

/**
 * The delete row of one workflow rule. A workflow no live project uses (it lists only deleted projects, or none: an
 * inactive workflow) runs nowhere: NONE; one whose projects the crawl could not read: MAY_CHANGE, said as holding if a
 * project uses it. On a field-schemes snapshot a required-field validator names only the workflow's projects where the
 * field is available (elsewhere it already skips the field [E2, E3]): NONE when that leaves none, and that NONE speaks
 * for the validator alone (another rule on the same transition may still change it). A post function, condition or
 * other validator keeps every project of the workflow; where the field is not available, what it does with a field in
 * the trash was not tested (the 422 and the hidden transition were seen in a project whose scheme held the field [E4]),
 * so when no project of the workflow has the field, a post function or condition is MAY_CHANGE.
 */
export function deleteRuleRow(ix: SnapshotIndex, ref: WorkflowRuleRef, field: FieldRec, stop: DeleteStop = null, beside: DeleteBeside = null): ImpactItem {
  const name = field.name;
  const kind = ruleCaseOf(ref);
  const open = DELETE_RULE_VERDICTS[kind];
  // a required-field validator beside a post function that makes the transition fail (or a condition that hides it)
  // never says Jira lets the transition complete (DELETE_VALIDATOR_BESIDE_STOP); nor beside a rule whose trash behaviour
  // was not tested (DELETE_VALIDATOR_BESIDE_UNTESTED), whose summary it then keeps
  const besideOf = kind === 'requiredValidator' && stop === null ? beside : null;
  const ruleText = (t: string, used: string): string => (kind === 'requiredValidator' && stop !== null
    ? DELETE_VALIDATOR_BESIDE_STOP.consequence(t, name, used, stop)
    : besideOf !== null ? DELETE_VALIDATOR_BESIDE_UNTESTED(t, name, used, besideOf.words) : open.consequence(t, name, used));
  const summaryKind: RuleCase = besideOf !== null ? besideOf.kind : kind;
  const subject = withNote(ruleRefSubject(ix, ref, field), trashedRuleNote(ref));
  const W = q(ref.workflowName);
  const t = q(ref.transitionName);
  // the workflow lists no project the app can see, but some it cannot see that may be live: said as holding if one is
  const hidden = workflowProjectIds(ix, ref.workflowId).length === 0 && !workflowUsageUnread(ix, ref.workflowId) ? workflowHiddenProjects(ix, ref.workflowId) : [];
  if (hidden.length > 0) return hiddenRuleRow(ix, ref, field, hidden, stop, besideOf);
  // a workflow no live project uses runs in no live project: nothing changes for it, as for a field scheme no live
  // project uses, whether it lists projects known not to be live or none at all
  if (workflowInNoLiveProject(ix, ref.workflowId)) {
    const listed = [...new Set(ix.workflowsById.get(ref.workflowId)?.projectIds ?? [])];
    const why = listed.length === 0
      ? `no project uses workflow ${W}`
      : `no live project uses workflow ${W} (the ${listed.length === 1 ? 'project it lists' : 'projects it lists'}, ${listed.join(', ')}, ${listed.length === 1 ? 'is' : 'are'} not visible to the app, and no field scheme lists ${listed.length === 1 ? 'it' : 'them'} as not deleted)`;
    return verdict('workflows', 'NONE', open.rule, subject,
      `Nothing changes: ${why}, so transition ${t} runs in no live project`,
      'Not affected: no live project uses this workflow');
  }
  // which projects use the workflow is not known: what the rule does is said as holding where it runs; the sentence
  // says the read failed only when the crawl said so (usageUnreadWords)
  const why = workflowUsageUnreadWhy(ix, ref.workflowId);
  if (why !== null) {
    const unread = why === 'failed'
      ? `${usageUnreadWords(why, W)}, so whether any project runs transition ${t} is not known`
      : `workflow ${W} lists no project, but the workflows stage did not keep all its warnings, so whether its projects were read, and so whether any project runs transition ${t}, is not known`;
    const text = ruleText(t, unread);
    return verdict('workflows', 'MAY_CHANGE', open.rule, subject,
      UNTESTED_RULE_CASES.has(kind) ? text : `If a project uses workflow ${W}, ${lowerFirst(text)}`,
      DELETE_RULE_UNREAD_SUMMARIES[summaryKind](ref.transitionName, name, why));
  }
  const without = ruleProjectsWithoutField(ix, ref, field);
  // the workflow also lists projects the app cannot see that may be live and may have the field (their field schemes
  // are not all known to lack it): a row that rests on the visible projects lacking the field holds only for those
  const unseen = without.length > 0 ? hiddenMayHaveField(ix, workflowHiddenProjects(ix, ref.workflowId), field) : [];
  const unsure = ruleProjectsUnsure(ix, ref, field);
  if (unsure.length > 0) return unsureRuleRow(ix, ref, field, unsure, without, { subject, ruleText, summaryKind, stop, besideOf });
  if (without.length === 0) {
    if (kind === 'requiredValidator' && (stop !== null || besideOf !== null)) {
      return verdict('workflows', open.effect, open.rule, subject, ruleText(t, `workflow ${W} is used in ${keyList(ix.projectKeys(workflowProjectIds(ix, ref.workflowId)))}`),
        stop !== null ? DELETE_VALIDATOR_BESIDE_STOP.summary(ref.transitionName, name, stop) : DELETE_RULE_VERDICTS[summaryKind].summary(ref.transitionName, name));
    }
    return verdict('workflows', open.effect, open.rule, subject, ruleConsequenceWhenGone(ix, ref, name), ruleSummaryWhenGone(ref, name));
  }
  const all = workflowProjectIds(ix, ref.workflowId);
  const withField = all.filter((p) => !without.includes(p));
  const outKeys = keyList(ix.projectKeys(without));
  const where = `${outKeys}, where the field is not available`;
  if (kind === 'requiredValidator') {
    const skips = `in ${where}, the validator already lets the transition through without a value (seen when a field was outside the project's field scheme, whatever ignoreContext says)`;
    if (withField.length === 0 && unseen.length > 0) {
      // the visible projects lack the field, but a project the app cannot see may have it: there, if it is live, the
      // validator stops requiring the field (or the transition still does not complete, beside a stop)
      const h = hiddenWords(unseen);
      return verdict('workflows', 'MAY_CHANGE', open.rule, subject,
        `${upperFirst(skips)}, so nothing changes for this validator there; ${h.cond}, ${lowerFirst(ruleText(t, `workflow ${W} is used in ${outKeys} and also lists ${h.used}`))}`,
        DELETE_RULE_UNREAD_SUMMARIES[summaryKind](ref.transitionName, name, 'hidden'));
    }
    if (withField.length === 0) {
      // the validator's own verdict: a post function or condition on the same transition may still change it, and the
      // transition's one item joins this sentence to theirs
      return verdict('workflows', 'NONE', open.rule, subject,
        `Nothing changes for this validator: ${skips}, so deleting the field does not change what this validator checks; workflow ${W} is used in ${outKeys}`,
        fit(`Not affected: the validator already skips the field in ${outKeys}`, 'Not affected: the validator already skips the field there'));
    }
    const inKeys = keyList(ix.projectKeys(withField));
    return verdict('workflows', open.effect, open.rule, { ...subject, projectKeys: ix.projectKeys(withField) },
      ruleText(t, `workflow ${W} is used in ${inKeys}; ${skips}`),
      stop !== null ? DELETE_VALIDATOR_BESIDE_STOP.summary(ref.transitionName, name, stop)
        : besideOf !== null ? DELETE_RULE_VERDICTS[besideOf.kind].summary(ref.transitionName, name)
        : fit(...named(name, (f) => `${ref.transitionName} stops requiring ${f} in ${inKeys} while the field is in the trash`), ruleSummaryWhenGone(ref, name)));
  }
  const used = `workflow ${W} is used in ${keyList(ix.projectKeys(all))}`;
  if (withField.length === 0 && (kind === 'postFunction' || kind === 'condition')) {
    // no project of the workflow the app can see has the field: the row rests only on what was not tested there; a
    // project it cannot see that may have the field gets the rule's own sentence, if it is live
    const outside = DELETE_RULE_OUTSIDE_VERDICTS[kind];
    if (unseen.length > 0) {
      const h = hiddenWords(unseen);
      return verdict('workflows', outside.effect, outside.rule, subject,
        `${outside.consequence(t, name, where, used)}; ${h.cond}, ${lowerFirst(open.consequence(t, name, `workflow ${W} also lists ${h.used}`))}`,
        DELETE_RULE_UNREAD_SUMMARIES[kind](ref.transitionName, name, 'hidden'));
    }
    return verdict('workflows', outside.effect, outside.rule, subject, outside.consequence(t, name, where, used), outside.summary(ref.transitionName, name, outKeys));
  }
  const notTested = kind === 'postFunction' ? `whether it also fails in ${where}, was not tested`
    : kind === 'condition' ? `whether it is also hidden in ${where}, was not tested`
      : kind === 'otherValidator' || kind === 'appValidator' ? `in ${where}, what the validator checks was not tested either`
        : `in ${where}, what the rule does was not tested either`;
  return verdict('workflows', open.effect, open.rule, subject, open.consequence(t, name, `${used}; ${notTested}`), ruleSummaryWhenGone(ref, name));
}

/** What makes a transition not complete while the field is in the trash: its post function fails, or its condition hides it. */
export type DeleteStop = 'fails' | 'hidden' | null;

/**
 * Another rule on the transition naming the field whose trash behaviour was not tested (another app's post function,
 * condition or validator, or a built-in rule of a type the trash test did not try, such as "Copy value from other
 * field"): its case and its words ("another app's post
 * function"). Beside it a required-field validator never says Jira lets the transition complete.
 */
export type DeleteBeside = { kind: RuleCase; words: string } | null;

/** The untested rule cases a required-field validator's row defers to, most telling first. */
const BESIDE_ORDER: readonly RuleCase[] = ['appPostFunction', 'untestedPostFunction', 'appCondition', 'untestedCondition', 'appValidator', 'otherValidator'];

/** DeleteBeside for one rule ref, or null when its trash behaviour was tested (or it is a required-field validator). */
export function deleteBesideOf(ref: WorkflowRuleRef): DeleteBeside {
  const kind = ruleCaseOf(ref);
  if (!BESIDE_ORDER.includes(kind)) return null;
  const label = q(ruleTypeLabel(ref.ruleType, ref.ruleSubType));
  const words = kind === 'appPostFunction' ? "another app's post function" : kind === 'appCondition' ? "another app's condition"
    : kind === 'appValidator' ? "another app's validator" : kind === 'untestedPostFunction' ? `its ${label} post function`
      : kind === 'untestedCondition' ? `its ${label} condition` : `its ${label} validator`;
  return { kind, words };
}

/**
 * Whether this rule's own delete row says its transition fails (a post function) or is no longer offered (a condition):
 * every case but a workflow no live project uses and the cases where no project of the workflow has the field (there
 * it only may, not tested). Said with the same condition as the validator's row when the workflow's projects are not
 * known or not visible, so the two rows never disagree.
 */
export function deleteRuleStop(ix: SnapshotIndex, ref: WorkflowRuleRef, field: FieldRec): DeleteStop {
  const kind = ruleCaseOf(ref);
  if (kind !== 'postFunction' && kind !== 'condition') return null;
  const stop = kind === 'postFunction' ? 'fails' : 'hidden';
  if (workflowUsageUnreadWhy(ix, ref.workflowId) !== null) return stop;
  const hidden = workflowProjectIds(ix, ref.workflowId).length === 0 ? workflowHiddenProjects(ix, ref.workflowId) : [];
  if (hidden.length > 0) return hiddenLackField(ix, hidden, field) ? null : stop;
  if (workflowInNoLiveProject(ix, ref.workflowId)) return null;
  const without = ruleProjectsWithoutField(ix, ref, field);
  const allWithout = without.length > 0 && workflowProjectIds(ix, ref.workflowId).every((p) => without.includes(p));
  // every visible project lacks the field, but a project the app cannot see may have it: there, if it is live, the
  // rule stops the transition, as deleteRuleRow says
  if (allWithout) return hiddenMayHaveField(ix, workflowHiddenProjects(ix, ref.workflowId), field).length > 0 ? stop : null;
  return stop;
}

/**
 * The hidden projects (workflowHiddenProjects) that may have the field: on a field-schemes snapshot, all but those the
 * fieldSchemes stage warned about on field schemes that all lack the field (hiddenLackField).
 */
export function hiddenMayHaveField(ix: SnapshotIndex, hidden: readonly HiddenProject[], field: FieldRec): HiddenProject[] {
  return hidden.filter((h) => !hiddenLackField(ix, [h], field));
}

/**
 * How a row names the projects the app cannot see that a workflow lists besides those it can: the condition ('if
 * HIDDEN (10099) is live') and what is known of them, to follow "workflow W ... also lists ".
 */
function hiddenWords(hidden: readonly HiddenProject[]): { cond: string; used: string } {
  const one = hidden.length === 1;
  const who = andList(hidden.map((h) => h.label));
  const known = hidden.every((h) => h.kind === 'warned')
    ? `Jira lists ${one ? 'it' : 'them'} on a field scheme as not deleted (see Not covered), but ${one ? 'it' : 'they'} may be archived`
    : `${one ? 'it' : 'they'} may be deleted or archived, or the app may lack Browse permission there`;
  return {
    cond: one ? `if ${who} is live` : `if any of ${who} is live`,
    used: `${who}, which the app cannot see: ${known}, so whether ${one ? 'it is' : 'they are'} live is not known`,
  };
}

/**
 * On a field-schemes snapshot, whether every hidden project is one the fieldSchemes stage warned about and none of the
 * field schemes it is listed on holds the field: there the field is not available, whichever of them it uses.
 */
function hiddenLackField(ix: SnapshotIndex, hidden: readonly HiddenProject[], field: FieldRec): boolean {
  return ix.fieldModel === 'fieldSchemes' && hidden.every((h) => h.kind === 'warned' && h.schemeIds.length > 0
    && h.schemeIds.every((id) => ix.fieldSchemesById.get(id)?.fieldIds.includes(field.id) === false));
}

/**
 * The delete row of a rule in a workflow that lists no project the app can see, but some it cannot see that may be live
 * (workflowHiddenProjects): a project the fieldSchemes stage warned about (not deleted, so live or archived), or, where
 * nothing tells, one that may be deleted, archived, or one the app cannot browse. The rule's own sentence, said as
 * holding if such a project is live ("If HIDDEN (10099) is live, ..."), closed with what is known of it; never "not
 * live". MAY_CHANGE; a required-field validator whose hidden projects' field schemes all lack the field is NONE (it
 * already skips the field there [E2, E3]), and a post function or condition there rests on what was not tested.
 */
function hiddenRuleRow(ix: SnapshotIndex, ref: WorkflowRuleRef, field: FieldRec, hidden: readonly HiddenProject[], stop: DeleteStop, beside: DeleteBeside = null): ImpactItem {
  const name = field.name;
  const kind = ruleCaseOf(ref);
  const open = DELETE_RULE_VERDICTS[kind];
  const subject = withNote(ruleRefSubject(ix, ref, field), trashedRuleNote(ref));
  const W = q(ref.workflowName);
  const t = q(ref.transitionName);
  const one = hidden.length === 1;
  const who = andList(hidden.map((h) => h.label));
  const cond = one ? `If ${who} is live` : `If any of ${who} is live`;
  const known = hidden.every((h) => h.kind === 'warned')
    ? `Jira lists ${one ? 'it' : 'them'} on a field scheme as not deleted (see Not covered), but ${one ? 'it' : 'they'} may be archived`
    : `${one ? 'it' : 'they'} may be deleted or archived, or the app may lack Browse permission there`;
  const used = `workflow ${W} lists ${who}, which the app cannot see: ${known}, so whether ${one ? 'it is' : 'they are'} live is not known`;
  if (hiddenLackField(ix, hidden, field)) {
    const schemes = [...new Set(hidden.flatMap((h) => h.schemeIds))].map((id) => q(ix.fieldSchemesById.get(id)?.name ?? id));
    const lacks = `the field ${schemes.length === 1 ? 'scheme' : 'schemes'} it ${one ? 'is' : 'they are'} listed on (${schemes.join(', ')}) ${schemes.length === 1 ? 'does' : 'do'} not hold the field`;
    if (kind === 'requiredValidator') {
      return verdict('workflows', 'NONE', open.rule, subject,
        `Nothing changes for this validator: ${used}; ${lacks}, so there the validator already lets the transition through without a value (seen when a field was outside the project's field scheme, whatever ignoreContext says), and deleting the field does not change what this validator checks`,
        'Not affected: the validator already skips the field there');
    }
    if (kind === 'postFunction' || kind === 'condition') {
      const outside = DELETE_RULE_OUTSIDE_VERDICTS[kind];
      return verdict('workflows', outside.effect, outside.rule, subject,
        `${cond}, ${lowerFirst(outside.consequence(t, name, `${who}, where the field is not available`, `${used}; ${lacks}`))}`,
        outside.summary(ref.transitionName, name, who));
    }
  }
  const text = kind === 'requiredValidator' && stop !== null ? DELETE_VALIDATOR_BESIDE_STOP.consequence(t, name, used, stop)
    : kind === 'requiredValidator' && beside !== null ? DELETE_VALIDATOR_BESIDE_UNTESTED(t, name, used, beside.words) : open.consequence(t, name, used);
  return verdict('workflows', 'MAY_CHANGE', open.rule, subject,
    UNTESTED_RULE_CASES.has(kind) ? text : `${cond}, ${lowerFirst(text)}`,
    DELETE_RULE_UNREAD_SUMMARIES[kind === 'requiredValidator' && stop === null && beside !== null ? beside.kind : kind](ref.transitionName, name, 'hidden'));
}

/** The summary of ruleConsequenceWhenGone. */
export function ruleSummaryWhenGone(ref: WorkflowRuleRef, fieldName: string): string {
  return DELETE_RULE_VERDICTS[ruleCaseOf(ref)].summary(ref.transitionName, fieldName);
}

/**
 * The parts of DELETE_IDLE_AUTOMATION's sentence: what a trigger watching the field and the rule's other parts using it
 * may already do while no field scheme a live project uses holds the field.
 */
function idleRuleParts(triggers: readonly AutomationRef[], others: readonly AutomationRef[]): string {
  const parts: string[] = [];
  if (triggers.length > 0) parts.push(`${andList(triggers.map(componentWords))} ${triggers.length === 1 ? 'watches' : 'watch'} it, so the rule may already not run`);
  if (others.length > 0) parts.push(`${andList(others.map((r) => `${componentWords(r)} at ${r.path}`))} ${others.length === 1 ? 'refers' : 'refer'} to it, so ${others.length === 1 ? 'that part' : 'those parts'} may already fail or behave differently`);
  return parts.join('; ');
}

export function deleteItems(ix: SnapshotIndex, field: FieldRec): ImpactItem[] {
  const items: ImpactItem[] = [];
  const name = field.name;

  // on a field-schemes site the row names the projects where the field is available; values stored in a project whose
  // field scheme no longer holds the field are hidden there but still match JQL [E2], and the snapshot cannot see them
  // a field Jira may make available outside the field schemes (availabilityUnplaced): the row names every
  // company-managed project, and UNPLACED_WHERE says which of them have it is not known
  const unplaced = ix.availabilityUnplaced(field.id);
  const maybe = ix.fieldMaybeProjectIds(field.id);
  const where = [...ix.fieldProjectIds(field.id), ...maybe];
  const elsewhere = ix.fieldModel === 'fieldSchemes' && ix.snapshot.projects.some((p) => !p.simplified && !where.includes(p.id));
  // a field the outside-scheme warning lists in projects it does not name: the row names those it may be in, and says so
  const uncounted = unplaced === null && maybe.length > 0
    ? `${OUTSIDE_UNCOUNTED_WHERE(keyList(ix.projectKeys(maybe)))}${elsewhere ? `; ${HIDDEN_VALUES_REST}` : ''}`
    : null;
  // with no project named, the note says why rather than "the projects named are ..."
  const whereNote = ix.schemesUnread ? SCHEMES_UNREAD_WHERE : ix.fieldModel === 'unknown' ? MODEL_UNKNOWN_WHERE : ix.fieldModel !== 'fieldSchemes' ? null
    : unplaced !== null ? UNPLACED_WHERE(unplaced) : uncounted !== null ? uncounted : where.length === 0 ? NO_PROJECT_NAMED(isListOnlyField(ix, field.id)) : elsewhere ? HIDDEN_VALUES_ELSEWHERE : null;
  // a field no field scheme a live project uses holds is already unknown to JQL and its values already hidden [E3, E2d]:
  // nothing stops showing at once, and validation does not newly fail (fieldsUnknownToJql)
  const idle = fieldsUnknownToJql(ix)?.has(field.id) === true;
  // a live project the app cannot see was not asked whether Jira makes the field available there (idleUnseenDoubt)
  const idleDoubt = idle && idleUnseenDoubt(ix);
  const doubted = (text: string): string => (idleDoubt ? `${text}; ${IDLE_UNSEEN_DOUBT}` : text);
  // whether JQL knows the field now is not known (fieldsMaybeUnknownToJql): the JQL and board rows say both cases
  const unsettled = !idle && fieldsMaybeUnknownToJql(ix)?.has(field.id) === true;
  items.push(idle
    ? verdict('data', DELETE_IDLE_DATA_VERDICT.effect, DELETE_IDLE_DATA_VERDICT.rule,
      withValuesSearch(issuesSubject(ix, field, where, `Issues may hold values in ${q(name)}`), field), doubted(DELETE_IDLE_DATA_VERDICT.consequence),
      idleDoubt ? IDLE_UNSEEN_SUMMARY.deleteData : DELETE_IDLE_DATA_VERDICT.summary)
    // a field the crawl could not tell is available anywhere: its values stop showing only where it is
    : verdict('data', unplaced === 'unsettled' ? 'MAY_CHANGE' : 'BREAKS', 'F-11',
      withValuesSearch(issuesSubject(ix, field, where, `Issues may hold values in ${q(name)}`), field),
      `${unplaced === 'unsettled' ? 'Where the field is available, values' : 'Values'} stop showing and editing at once (${TRASHED_BY_ID_AT_FIRST}; ${TRASHED_BY_ID_LATER}); the field and its values sit in the custom-field trash for 60 days and can be restored with all data, then are deleted for good${whereNote === null ? '' : `; ${whereNote}`}`,
      unplaced === 'unsettled' ? 'Values may stop showing at once, and can be restored from the trash for 60 days' : 'Values stop showing at once, and can be restored from the trash for 60 days'));

  // one item per JQL text; how it names the field decides what search still returns, and Jira's error quotes that clause.
  // An ORDER BY on the field next to a where clause on it adds the sort error (P1: strict validation reports both);
  // only a where clause by cf[N] may still match the stored values, so only there may the order change too
  // a cf[N] where clause that matches only issues without a value matches none [P3] (deleteCaseOf)
  // a name another custom field also answers to is expected to stay known, meaning that field (splitSharedRefs): a text
  // that names the field only so is 'byNameShared'; elsewhere such a clause is one more clause on another field
  // (jql-scope.ts namesField leaves a shared name out), and the sentence adds a note on it
  type Named = { form: DeleteJqlCase; gone: string; sortRef: JqlFieldRef | undefined; note: string; kept: string; idleGone?: string; unsettled?: boolean };
  const filtersNamingField = new Map<string, Named>();
  for (const source of jqlSources(ix.jqlRefsOf(field.id))) {
    const subject = jqlSourceSubject(ix, source, field);
    if (!subject) continue;
    const split = splitSharedRefs(ix, field, source.refs);
    let row: Named;
    if (split.own.length === 0) {
      row = { form: 'byNameShared', gone: sharedNameWords(split.name, split.others, split.many, 'delete'), sortRef: undefined, note: '', kept: BY_NAME_OR_KEPT };
    } else {
      const named = jqlFormOf(split.own);
      if (!named) continue;
      const jql = sourceJql(ix, source);
      const how = { form: deleteCaseOf(ix, field, named.form, jql), ref: named.ref };
      const sortRef = how.form === 'orderOnly' ? undefined : split.own.find((r) => r.place === 'orderBy');
      // a clause on the name under a NOT over a group: search treats it as unknown there, so what it keeps is said so;
      // OR-ed with the field's own cf[N] clauses, those keep their issues only at first
      const notGroup = how.form === 'byNameSome' && jql !== null && byNameClauseUse(ix, jql, field).underGroupNot;
      const byIdToo = how.form === 'byNameSome' && jql !== null && ownIdClauseUse(ix, jql, field) === 'some';
      const note = split.shared.length > 0 ? `${sharedNameNote(split.name, split.others, split.many, 'delete')}; ` : '';
      row = { form: how.form, gone: deleteJqlErrors(how, sortRef), sortRef, note, kept: notGroup ? BY_NAME_NOT_GROUP : byIdToo ? BY_NAME_OR_KEPT_BY_ID : BY_NAME_OR_KEPT };
    }
    if (idle && split.own.length > 0) {
      // JQL already does not know the field: the delete changes no validation, and what search returns afterwards was
      // not tested for a field in no field scheme (DELETE_IDLE_JQL_VERDICT)
      const named = jqlFormOf(split.own)!;
      const gone = `${row.note}${jqlErrorFor(named.ref)}`;
      if (source.sourceKind === 'filter') filtersNamingField.set(source.sourceId, { ...row, idleGone: gone });
      const open = DELETE_IDLE_JQL_VERDICT;
      const sub = source.sourceKind === 'board_sub_filter';
      items.push(onDeadProjects(ix, verdict('jql', open.effect, open.rule, subject, doubted(open.consequence(gone, sub)),
        idleDoubt ? IDLE_UNSEEN_SUMMARY.deleteJql(sub) : open.summary(sub))));
      continue;
    }
    // the field may or may not be known to JQL now: the row says both cases (unsettled-jql.ts)
    const hedge = unsettled && split.own.length > 0;
    if (source.sourceKind === 'filter') filtersNamingField.set(source.sourceId, hedge ? { ...row, unsettled: true } : row);
    const open = DELETE_JQL_VERDICTS[source.sourceKind][row.form];
    const restore = row.sortRef && ORDER_MAY_CHANGE.has(row.form) ? `${row.note}${DELETE_JQL_ALSO_SORTS(jqlUnknownSortError(clauseAsJiraNamesIt(row.sortRef.asWritten)))}; ${RESTORE_REPAIRS}` : `${row.note}${RESTORE_REPAIRS}`;
    const ordinary = verdict('jql', open.effect, open.rule, subject, open.consequence(row.gone, restore, row.kept), open.summary(name));
    const sub = source.sourceKind === 'board_sub_filter';
    // a text whose project clause names only projects the app knows nothing of may already fail (onDeadProjects)
    items.push(onDeadProjects(ix, hedge ? unsettledJqlRow(ordinary, UNSETTLED_IF_UNUSED.delete(sub), UNSETTLED_SUMMARY.delete(name, sub)) : ordinary));
  }

  for (const board of ix.snapshot.boards) {
    if (board.estimationFieldId === field.id) {
      items.push(verdict('boards', 'BREAKS', 'F-13',
        boardFieldUseSubject(ix, board, `Board ${q(board.name)} estimates with ${q(name)}`, `estimationFieldId=${field.id}`, field),
        'The estimation statistic becomes unavailable; sprint commitment and velocity figures on the board stop',
        'Estimates stop: sprint commitment and velocity figures on the board stop'));
    }
    if (board.rankFieldId === field.id) {
      items.push(verdict('boards', 'BREAKS', 'F-13',
        boardFieldUseSubject(ix, board, `Board ${q(board.name)} ranks issues with ${q(name)}`, `rankFieldId=${field.id}`, field),
        'The board can no longer order its backlog by rank; drag-and-drop ordering stops working',
        'The board can no longer rank its backlog, drag-and-drop ordering stops'));
    }
    const how = board.filterId !== null ? filtersNamingField.get(board.filterId) : undefined;
    if (board.filterId !== null && how !== undefined && how.idleGone !== undefined) {
      const filter = ix.filtersById.get(board.filterId);
      const open = DELETE_IDLE_JQL_VERDICT;
      items.push(onDeadProjects(ix, verdict('boards', open.effect, open.rule,
        boardSubject(ix, board, `Board ${q(board.name)} is built on filter ${q(filter?.name ?? board.filterId)}, which names ${q(name)}`, filter?.jql ?? null, field),
        doubted(open.consequence(how.idleGone, true)), idleDoubt ? IDLE_UNSEEN_SUMMARY.deleteJql(true) : open.summary(true))));
    } else if (board.filterId !== null && how !== undefined) {
      const filter = ix.filtersById.get(board.filterId);
      const open = DELETE_BOARD_VERDICTS[how.form];
      // the filter's own restore clause, with "its filter's ORDER BY ..." in place of the sort sentence a filter row gets
      const restore = how.sortRef && ORDER_MAY_CHANGE.has(how.form) ? `${how.note}its filter's ORDER BY names the field too, so the issues may come back in another order; ${RESTORE_REPAIRS}` : `${how.note}${RESTORE_REPAIRS}`;
      const ordinary = verdict('boards', open.effect, open.rule,
        boardSubject(ix, board, `Board ${q(board.name)} is built on filter ${q(filter?.name ?? board.filterId)}, which names ${q(name)}`, filter?.jql ?? null, field),
        open.consequence(how.gone, restore, how.kept), open.summary(name));
      items.push(onDeadProjects(ix, how.unsettled === true ? unsettledJqlRow(ordinary, UNSETTLED_IF_UNUSED.delete(true), UNSETTLED_SUMMARY.delete(name, true)) : ordinary));
    }
  }

  // a full-text search (`text ~`) also searches a free-text custom field's values: those issues may drop out (full-text.ts)
  items.push(...fullTextDeleteItems(ix, field));

  // a transition whose post function on the field fails (or whose condition hides it) does not complete: its required-
  // field validator's row says so instead of "Jira lets it complete without a value". Its post function and condition
  // rows come first, so the transition's one item opens on what stops it (onePerObject keeps that order among equals)
  const refs = ix.ruleRefsOf(field.id);
  const stops = new Map<string, DeleteStop>();
  for (const ref of refs) {
    const stop = deleteRuleStop(ix, ref, field);
    const key = `${ref.workflowId}/${ref.transitionId}`;
    if (stop !== null && stops.get(key) !== 'fails') stops.set(key, stop);
  }
  // another rule on the same transition whose trash behaviour was not tested (another app's post function, condition or
  // validator, or a built-in rule of a type the trash test did not try): a required-field validator's row then says whether the
  // transition completes depends on it (DELETE_VALIDATOR_BESIDE_UNTESTED), never that Jira lets it complete
  const besides = new Map<string, NonNullable<DeleteBeside>>();
  for (const ref of refs) {
    const beside = deleteBesideOf(ref);
    const key = `${ref.workflowId}/${ref.transitionId}`;
    const had = besides.get(key);
    if (beside !== null && (had === undefined || BESIDE_ORDER.indexOf(beside.kind) < BESIDE_ORDER.indexOf(had.kind))) besides.set(key, beside);
  }
  // transitions in first-seen order; within one, every rule but its required-field validators first, so the
  // transition's one item opens on what may stop it
  const transitionOrder = [...new Set(refs.map((r) => `${r.workflowId}/${r.transitionId}`))];
  const rank = (ref: WorkflowRuleRef): number => transitionOrder.indexOf(`${ref.workflowId}/${ref.transitionId}`) * 2
    + (ruleCaseOf(ref) === 'requiredValidator' ? 1 : 0);
  for (const ref of [...refs].sort((a, b) => rank(a) - rank(b))) {
    const key = `${ref.workflowId}/${ref.transitionId}`;
    items.push(deleteRuleRow(ix, ref, field, stops.get(key) ?? null, besides.get(key) ?? null));
  }

  for (const rt of ix.requestTypesOf(field.id)) {
    const visible = rt.portalFieldIds.includes(field.id);
    const consequence = visible
      ? 'The form drops the field; new requests no longer capture it'
      : 'The form drops its hidden preset value for the field; new requests no longer get it';
    const summary = visible ? 'The form drops the field, new requests no longer capture it' : 'The form drops its preset value, new requests no longer get it';
    items.push(verdict('portal', 'BREAKS', 'F-12', requestTypeSubject(rt, field, ix), consequence, summary));
  }

  // one item per rule; a trigger on the field (F-07) decides the rule over its other parts (F-08)
  for (const rule of automationRules(ix.automationRefsOf(field.id))) {
    // a rule scoped only to projects that are not live runs in no live project, as a workflow no live project uses
    if (automationScopeNotLive(ix, rule.projectIds)) {
      const none = automationScopeNotLiveRow(rule.projectIds);
      items.push(verdict('automation', 'NONE', rule.refs.some((r) => r.componentKind === 'trigger') ? 'F-07' : 'F-08', withNote(automationRuleSubject(ix, rule, field), TRASHED_FIELD_NOTE), none.consequence, none.summary));
      continue;
    }
    const triggers = rule.refs.filter((r) => r.componentKind === 'trigger');
    const others = rule.refs.filter((r) => r.componentKind !== 'trigger');
    const parts: string[] = [];
    if (triggers.length > 0) parts.push(`${andList(triggers.map(componentWords))} ${triggers.length === 1 ? 'watches' : 'watch'} a field that no longer exists, so the rule stops running`);
    if (others.length > 0) parts.push(`${andList(others.map((r) => `${componentWords(r)} at ${r.path}`))} ${others.length === 1 ? 'refers' : 'refer'} to a field that no longer exists, so the action fails or the rule behaves differently`);
    const text = `${parts.join('; ')} ${RULE_NOT_RUN}`;
    // the rule was not run, so the summary keeps the sentence's own words: it stops running, or its part fails
    const summary = triggers.length > 0
      ? fit(...named(name, (f) => `The rule stops running: its trigger watches ${f}, which is deleted`), 'The rule stops running: its trigger watches a deleted field')
      : 'An action fails or the rule behaves differently: it uses a deleted field';
    const subject = withNote(automationRuleSubject(ix, rule, field), TRASHED_FIELD_NOTE);
    const ordinary = verdict('automation', 'BREAKS', triggers.length > 0 ? 'F-07' : 'F-08', subject, `${text.charAt(0).toUpperCase()}${text.slice(1)}`, summary);
    // a field no field scheme a live project uses holds: Jira already refuses to set it and JQL already does not know it
    // [E3], so the rule's trigger may already not fire; what the delete changes was not tested (DELETE_IDLE_AUTOMATION).
    // Whether JQL knows the field is not known (unsettled): both cases, as the JQL rows say them
    const row = idle
      ? verdict('automation', DELETE_IDLE_AUTOMATION.effect, triggers.length > 0 ? 'F-07' : 'F-08', subject,
        doubted(DELETE_IDLE_AUTOMATION.consequence(idleRuleParts(triggers, others))), DELETE_IDLE_AUTOMATION.summary(triggers.length > 0))
      : unsettled
        ? unsettledJqlRow(ordinary, DELETE_UNSETTLED_AUTOMATION.ifUnused(triggers.length > 0), DELETE_UNSETTLED_AUTOMATION.summary(name, triggers.length > 0))
        : ordinary;
    // scoped only to projects the app cannot see that may be live: said as holding if one is
    const unseen = automationScopeUnseen(ix, rule.projectIds);
    items.push(unseen === null ? row : ifScopeLive(row, unseen, row !== ordinary ? [] : triggers.length > 0
      ? ['the rule stops running: its trigger watches a deleted field', 'the rule stops running']
      : ['an action fails or the rule behaves differently', 'the rule may fail or behave differently']));
  }

  for (const use of ix.screenUsesOf(field.id)) {
    items.push(verdict('screens', 'COSMETIC', 'F-10', screenSubject(ix, use.screenId, field), 'The field leaves the screen while it is in the trash; restoring it puts it back',
      'The field leaves the screen, restoring it puts it back'));
  }
  for (const scheme of ix.fieldSchemesOf(field.id)) {
    // [E4] the scheme kept the field's row, without allowedOperations, while the field was in the trash; restore gave it back
    const place = `${q(scheme.name)} keeps listing the field while it is in the trash (Jira's API lists no allowed operations for that entry meanwhile), and restoring the field brings its place back as it was`;
    // a scheme no live project uses is listed but not counted (the Fields page counts only schemes with a live project)
    const required = requiredInScheme(ix, scheme.id, field.id);
    if (required !== null && hasLiveProject(ix, scheme)) {
      // the scheme requires the field (or requires it on some work types): a required-field validator on a field in the
      // trash stopped checking it [E4], but whether the scheme's own requirement still refuses creates was not tested,
      // and the entry lists no allowed operations meanwhile, so it cannot be made optional
      items.push(requiredSchemeRow(ix, field, scheme, place, required));
      continue;
    }
    items.push(hasLiveProject(ix, scheme)
      ? verdict('fieldSchemes', 'COSMETIC', 'F-10', fieldSchemeSubject(ix, scheme, field), place, 'Stays listed in the scheme while the field is in the trash')
      : verdict('fieldSchemes', 'NONE', 'F-10', fieldSchemeSubject(ix, scheme, field), `${place}; no live project uses this scheme, so nobody sees a change there`,
        'Not affected: no live project uses this scheme'));
  }
  for (const item of ix.configItemsOf(field.id)) items.push(deleteConfigItemRow(ix, field, item));
  for (const ctx of ix.contextsOf(field.id)) {
    items.push(verdict('contexts', 'COSMETIC', 'F-10', contextSubject(ix, ctx, field),
      'The context goes to the trash with the field and is deleted for good after 60 days; restoring the field within that time should bring it back (not tested)',
      'The context goes to the trash with the field'));
  }
  return items;
}
