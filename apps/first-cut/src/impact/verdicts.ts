// Verdicts whose effect or wording rests on how Jira behaves after a change, each settled (or bounded) by a controlled
// write on a test site, or a read-only probe: docs/jira-behaviour-evidence.md, sections E1 to E7, P1 and P2, cited on
// every entry as [E1] and so on.
// [D] marks Jira's own documentation where no write settled it. Each verdict is one entry here, so a later experiment
// changes the effect or the sentence in one place; the evaluators read nothing else for these cases.
//
// Rules applied: what was observed beats documentation and inference; where nothing failed that a user can see, the
// effect is not BREAKS; where Jira gave an error, refused or hid a transition, or emptied a board, it is BREAKS and the
// sentence quotes Jira's text; where nothing settled it, MAY_CHANGE and the sentence says what was not tested.
import type { WorkflowRuleRef } from '../model/types';
import { isRequiredFieldValidator } from '../crawl/rule-scan';
import { isBuiltInRule, ruleTypeLabel, trashTestedRule } from './rule-words';
import type { MaybeLiveValues } from './jql-scope';
import type { Effect } from './types';
import { SENTENCE_KEY_MAX, fit, keyList, lowerLead, named } from './summary';

/**
 * One verdict: its effect and rule, its sentence, and its one-line summary (ImpactItem.summary), built side by side so
 * they cannot drift. The summary never claims more than the sentence; by default it takes the field's name.
 */
export interface OpenVerdict<Args extends unknown[], S extends unknown[] = [field: string]> {
  effect: Effect;
  rule: string;
  consequence: (...args: Args) => string;
  summary: (...args: S) => string;
}

/** Jira's JQL validation error for a clause it does not know, as `POST /jql/parse?validation=strict` wrote it [E1, E3, E4]. */
export const jqlUnknownFieldError = (clause: string): string =>
  `"Field '${clause}' does not exist or you do not have permission to view it."`;

/**
 * Jira's JQL validation error for an ORDER BY field it cannot sort by, as `POST /jql/parse?validation=strict` wrote it
 * [P1]: the same text for a never-existing name, a trashed field's name and a trashed field's cf[N].
 */
export const jqlUnknownSortError = (clause: string): string => `"Not able to sort using field '${clause}'."`;

/**
 * Jira's JQL validation error for a project clause value that names no project the caller can see, as `POST
 * /jql/parse?validation=strict` wrote it (read-only on the test site, 21 Dec 2026):
 * "The value 'CTSSW' does not exist for the field 'project'." for a key (CTSSW is in the trash), "A value with ID
 * '10000' does not exist for the field 'project'." for a numeric value, the clause name as the JQL writes it, one
 * error per value. Search (`POST /search/jql`) answered 200 with no issues for such a text.
 */
export const jqlUnknownProjectError = (value: string, clause: string): string => (/^\d+$/.test(value.trim())
  ? `"A value with ID '${value.trim()}' does not exist for the field '${clause}'."`
  : `"The value '${value}' does not exist for the field '${clause}'."`);

/**
 * Said of a JQL text whose project clause names only projects the app knows nothing of (jql-scope.ts
 * deadProjectClause): if they were deleted, the text already fails validation and returns no issues, so the change
 * makes no difference there; Jira gives the same error for a project the caller cannot browse, so they may be live.
 * Args: the values as written, the clause name as written, who the text is ('the filter'), and what it returns
 * ('it returns' or 'the board shows').
 */
/**
 * Whether a dead project clause names a value shaped like a project key: such a value may be a key a project the app
 * can see had before its key was changed (Atlassian's Server and Data Center page "Editing a project key" says JQL
 * keeps accepting the old key; on Cloud this was not tested), so nothing may say it matches no project the app can see.
 */
export const anyKeyShaped = (values: readonly string[]): boolean => values.some((v) => /^[A-Za-z][A-Za-z0-9_]*$/.test(v.trim()));

export const DEAD_PROJECTS_LEAD = (values: readonly string[], clause: string, whose: string, shows: string): string => {
  const one = values.length === 1;
  const list = values.length <= 1 ? (values[0] ?? '') : `${values.slice(0, -1).join(', ')} and ${values[values.length - 1]}`;
  const former = anyKeyShaped(values)
    ? `, or ${one ? 'it is a former key' : 'they are former keys'} of a project the app can see (Jira Server and Data Center keep accepting a project's old key in JQL; not tested on Cloud)`
    : '';
  // a key-shaped value may be a former key of a project the app can see, so it is said to be no such project's key
  // (not to match none); a numeric id matches no project the app can see
  const unknown = anyKeyShaped(values) ? `which ${one ? 'is the key' : 'are the keys'} of no project the app can see` : `which ${one ? 'matches' : 'match'} no project the app can see`;
  return `The project clause of ${whose} names only ${list}, ${unknown}: if ${one ? 'it was' : 'they were'} deleted, Jira's JQL validation already reports ${jqlUnknownProjectError(values[0] ?? '', clause)}${one ? '' : ' (one such error for each)'} and ${shows} no issues today, so this change makes no difference there (Jira gives the same error for a project the caller cannot browse); if ${one ? 'it is' : 'they are'} live and the app only lacks access to ${one ? 'it' : 'them'}${former}`;
};

/**
 * [P1] What search does with such a sort field: a read-only probe on the test site, 20 Dec 2026 (no write; README "Basis").
 * `POST /search/jql` with filter 10053's where clause and `ORDER BY <field> ASC, created DESC` answered 200 with the
 * same 5 issues, in the order `ORDER BY created DESC` gives, for a never-existing name, a trashed field's name and a
 * trashed field's cf[N]; `ORDER BY Severity ASC, created DESC` gave another order. A renamed field's old name was not
 * probed (no write was made).
 */
export const UNSORTABLE_SEARCH = 'search still returned the same issues, ordered by the remaining sort keys only (seen for a never-existing and a trashed field)';

/** UNSORTABLE_SEARCH without its source, for a sentence that has already said where the sort error was seen [P1]. */
export const UNSORTABLE_SEARCH_SHORT = 'for an unknown sort field, search returned the same issues sorted by the remaining sort keys only';

/** Jira's error for a create without a field that is required [E5] (the `errors` entry for the field). */
export const requiredFieldError = (fieldName: string): string => `"${fieldName} is required."`;

/**
 * [E5] Where Jira's "<F> is required." message was seen: only for Contract tier (customfield_10123, SUPON), in a REST
 * create that left it out. For any other field the text follows that form; it was not seen for that field.
 */
export const REQUIRED_MESSAGE_SEEN = 'the wording Jira gave when a REST create left out a different required field';

/** What E5 covered of a create refused for a missing required field: a REST create only, never the UI create form. */
export const UI_CREATE_NOT_TESTED = `(${REQUIRED_MESSAGE_SEEN}; the UI create form was not tested)`;

/** Jira's text for a create without the field, with where that wording was seen: '"F is required.", the wording Jira gave ...'. */
export const requiredFieldAnswer = (fieldName: string): string => `${requiredFieldError(fieldName)}, ${REQUIRED_MESSAGE_SEEN}`;

/** Appended to every automation sentence that says what a rule does: no experiment ran an automation rule. */
export const RULE_NOT_RUN = '(an automation rule was not run)';

/** Jira's text for a create without a required field, with what was tested: '"F is required." (the wording Jira gave ...; ...)'. */
export const requiredFieldRefusal = (fieldName: string): string => `${requiredFieldError(fieldName)} ${UI_CREATE_NOT_TESTED}`;

/**
 * [E5] What was seen, first: 'Jira refuses to create Bug issues in APPS without "F" ("F is required.", the wording Jira
 * gave when a REST create left out a different required field)'. A sentence about the UI create form follows it, hedged
 * with UI_CREATE_EXPECTED_TO_FAIL.
 */
export const createRefused = (what: string, key: string, fieldName: string): string =>
  `Jira refuses to create ${what} in ${key} without "${fieldName}" (${requiredFieldAnswer(fieldName)})`;

/** [E5] The UI outcome that follows from a refused create and a create screen without the field: expected, not tested. */
export const UI_CREATE_FAILS = (creating: string): string => `${creating} through the UI is expected to fail (the UI create form was not tested)`;

/** UI_CREATE_FAILS as the end of a sentence that gave the reason: 'so creating them through the UI is expected to fail (...)'. */
export const UI_CREATE_EXPECTED_TO_FAIL = (creating: string): string => `so ${UI_CREATE_FAILS(creating)}`;

/**
 * [E5] The REST create endpoint E5 exercised, and what it did not: requests raised through the JSM request API
 * (POST /rest/servicedeskapi/request) were not tested.
 */
export const REST_CREATE_STILL_WORKS = 'Jira REST creates (POST /rest/api/3/issue) that set the field still work; the JSM request API was not tested';

/** Jira's error for a REST edit or create that sets a field the project's field scheme does not hold [E2]. */
export const cannotBeSetError = (fieldId: string): string =>
  `"Field '${fieldId}' cannot be set. It is not on the appropriate screen, or unknown."`;

/** How a request type form holds a field: shown (optional), required, or only as a hidden preset value. */
export type FormHold = 'visible' | 'required' | 'hidden';

/**
 * removeFromFieldScheme and narrowContext x a request type whose form holds the field, in a project that loses it. The
 * JSM form was not tested. What was seen [E2, on a field-schemes site]: a REST create (POST /rest/api/3/issue) that set
 * a field no longer in the project's field scheme was refused with cannotBeSetError. So a form that still sends the
 * field (it requires it, or sets a hidden preset) may get its requests refused instead of quietly dropping the field;
 * either way the form breaks, so the effect stays BREAKS. Args: where the field goes ('in ITS', 'on "Bug" issues in
 * ITS'), the field id, how the form holds it, and whether the refusal was seen on this field model (narrowContext runs
 * on field-configuration sites, where it was not tested).
 */
export const FORM_LOSES_FIELD_VERDICT = (where: string, fieldId: string, hold: FormHold, seenHere: boolean): { consequence: string; summary: string } => {
  const refused = seenHere
    ? `Jira refused a REST create that set a field no longer in the project's field scheme (${cannotBeSetError(fieldId)})`
    : `on a field-schemes site, Jira refused a REST create that set a field no longer in the project's field scheme (${cannotBeSetError(fieldId)}), and on this kind of site that was not tested`;
  const lead = `The field is no longer available ${where}`;
  if (hold === 'required') {
    return {
      consequence: `${lead}, and the request type form requires it: ${refused}, so requests raised through the form may be refused, or the form may lose the field (the request type form was not tested)`,
      summary: 'Requests may be refused, the form requires the field (not tested)',
    };
  }
  if (hold === 'hidden') {
    return {
      consequence: `${lead}, and the request type form sets it as a hidden preset value, which can no longer be set: ${refused}, so requests may be refused, or arrive without the preset value (the request type form was not tested)`,
      summary: 'Its preset can no longer be set, requests may be refused (not tested)',
    };
  }
  return {
    consequence: `${lead}, so the request type form is expected to lose it; ${refused}, so requests that still send a value in it may be refused instead (the request type form was not tested)`,
    summary: 'The form is expected to lose the field, or its requests may be refused (not tested)',
  };
};

/** How the request type's form holds the field (requestTypeSubject's reading). */
export const formHoldOf = (rt: { portalFieldIds: readonly string[]; requiredFieldIds: readonly string[]; hiddenFieldIds: readonly string[] }, fieldId: string): FormHold =>
  (rt.requiredFieldIds.includes(fieldId) ? 'required' : !rt.portalFieldIds.includes(fieldId) && rt.hiddenFieldIds.includes(fieldId) ? 'hidden' : 'visible');

/** Jira's error for a transition whose post function names a field in the trash [E4/E7]. */
export const trashedRuleError = (fieldName: string): string =>
  `"We can't perform this action because a rule in this work item's workflow references the ${fieldName} field, which is in the trash. Ask your Jira admin to restore the field or remove the rule from the workflow."`;

/**
 * [E4/E7] Where trashedRuleError's text was seen: only for Vendor reference (SUPON-4). For any other field the text
 * follows that form with the field's name put in; it was not seen for that field.
 */
export const TRASHED_RULE_MESSAGE_SEEN = 'the wording Jira gave when a post function named a different field in the trash';

/**
 * How a workflow rule on the field is told apart for the verdicts below: Jira's own rules by kind, the types the trash
 * test tried (rule-words.ts trashTestedRule: the required-field validator, the Update field post function and the
 * field-value condition [E4, E7]) apart from Jira's other rule types, and another app's rule (rule-words.ts
 * isBuiltInRule: connect:*, forge:*, a vendor's class, or a field found inside an app's JSON settings) by kind as well,
 * since no experiment tried one.
 */
export type RuleCase = 'requiredValidator' | 'otherValidator' | 'postFunction' | 'condition' | 'untestedPostFunction' | 'untestedCondition'
  | 'appValidator' | 'appPostFunction' | 'appCondition';

export function ruleCaseOf(ref: WorkflowRuleRef): RuleCase {
  if (!isBuiltInRule(ref)) return ref.ruleKind === 'validator' ? 'appValidator' : ref.ruleKind === 'postFunction' ? 'appPostFunction' : 'appCondition';
  if (ref.ruleKind === 'validator') return isRequiredFieldValidator(ref.ruleKind, ref.ruleType, ref.ruleSubType) ? 'requiredValidator' : 'otherValidator';
  // a built-in post function or condition of a type the trash test did not try ("Copy value from other field")
  if (trashTestedRule(ref) === null) return ref.ruleKind === 'postFunction' ? 'untestedPostFunction' : 'untestedCondition';
  return ref.ruleKind;
}

/** The rule cases whose delete sentence opens on what was not tested ("Whether ..."), never on what Jira does. */
export const UNTESTED_RULE_CASES: ReadonlySet<RuleCase> = new Set<RuleCase>(['otherValidator', 'untestedPostFunction', 'untestedCondition', 'appValidator', 'appPostFunction', 'appCondition']);

/** [E4, E7] What the trash did to Jira's own rules, said beside another app's rule of the same kind. */
const BUILT_IN_POST_FUNCTION_SEEN = 'with a built-in Update field post function on a field in the trash, Jira refused the transition with a 422';
const BUILT_IN_CONDITION_SEEN = 'a built-in field-value condition on a field in the trash hid its transition';

/**
 * delete x workflow rules [E4, E7]. The rules keep naming the field while it is in the trash (Atlassian's "removed
 * from ... advanced workflow functions" did not hold for these built-in rules), and restoring the field brings the
 * old behaviour back. Observed: a required-field validator lets the transition through without a value (204 where the
 * control gave 400); a condition hides its transition; a post function (Update field) makes the transition fail with
 * 422. Other validator, post function and condition types were not tested.
 * Args: the transition name quoted, the field name unquoted, and "workflow "W" is used in KEYS".
 */
export const DELETE_RULE_VERDICTS: Record<RuleCase, OpenVerdict<[t: string, field: string, used: string], [t: string, field: string]>> = {
  requiredValidator: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (t, field, used) => `Transition ${t} no longer requires "${field}" while the field is in the trash: Jira lets it complete without a value; ${used}`,
    summary: (t, field) => fit(...named(field, (f) => `${t} stops requiring ${f} while the field is in the trash`), 'The transition stops requiring the field while the field is in the trash'),
  },
  otherValidator: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (t, field, used) => `Whether the validator on transition ${t} still checks "${field}" while the field is in the trash was not tested (a required-field validator stopped checking it); ${used}`,
    summary: (t, field) => fit(...named(field, (f) => `The validator on ${t} may stop checking ${f} (not tested)`), 'The validator may stop checking the field (not tested)'),
  },
  postFunction: {
    effect: 'BREAKS',
    rule: 'F-09',
    consequence: (t, field, used) => `Transition ${t} fails while the field is in the trash: Jira answers with a 422, ${trashedRuleError(field)} (${TRASHED_RULE_MESSAGE_SEEN}); ${used}`,
    summary: (t, field) => fit(...named(field, (f) => `${t} fails while ${f} is in the trash`), 'The transition fails while the field is in the trash'),
  },
  condition: {
    effect: 'BREAKS',
    rule: 'F-09',
    consequence: (t, field, used) => `Transition ${t} is no longer offered while the field is in the trash: its condition on "${field}" does not pass; ${used}`,
    summary: (t, field) => fit(...named(field, (f) => `${t} is no longer offered while ${f} is in the trash`), 'The transition is no longer offered while the field is in the trash'),
  },
  // a built-in post function or condition of a type the trash test did not try: what it does is said only as possible
  untestedPostFunction: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (t, field, used) => `Whether transition ${t} fails while "${field}" is in the trash was not tested for this type of built-in post function (${BUILT_IN_POST_FUNCTION_SEEN}); ${used}`,
    summary: (t, field) => fit(...named(field, (f) => `${t} may fail while ${f} is in the trash (rule type not tested)`),
      `${t} may fail while the field is in the trash (rule type not tested)`, 'The transition may fail while the field is in the trash (rule type not tested)'),
  },
  untestedCondition: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (t, field, used) => `Whether transition ${t} is still offered while "${field}" is in the trash was not tested for this type of built-in condition (${BUILT_IN_CONDITION_SEEN}); ${used}`,
    summary: (t, field) => fit(...named(field, (f) => `${t} may not be offered while ${f} is in the trash (rule type not tested)`),
      `${t} may not be offered while the field is in the trash (rule type not tested)`, 'The transition may not be offered while the field is in the trash (rule type not tested)'),
  },
  // another app's rule: no experiment tried one, and its own logic may read a field with no value either way (an
  // expression such as `issue.customfield_N == null` passes, `!= null` refuses), so only what is not known is said
  appValidator: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (t, field, used) => `Whether the validator on transition ${t}, another app's rule, stops checking "${field}" while the field is in the trash, or refuses the transition because the field has no value, was not tested (a built-in required-field validator stopped checking it); ${used}`,
    summary: (t, field) => fit(...named(field, (f) => `The validator on ${t} may stop checking ${f} or refuse issues (not tested)`),
      `The validator on ${t} may stop checking the field or refuse issues (not tested)`, 'The validator may stop checking the field or refuse issues (not tested)'),
  },
  appPostFunction: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (t, field, used) => `Whether transition ${t} fails while "${field}" is in the trash was not tested for another app's post function (${BUILT_IN_POST_FUNCTION_SEEN}); ${used}`,
    summary: (t, field) => fit(...named(field, (f) => `${t} may fail while ${f} is in the trash (app rule, not tested)`),
      `${t} may fail while the field is in the trash (app rule, not tested)`, 'The transition may fail while the field is in the trash (app rule, not tested)'),
  },
  appCondition: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (t, field, used) => `Whether transition ${t} is still offered while "${field}" is in the trash was not tested for another app's condition (${BUILT_IN_CONDITION_SEEN}; an app's condition may also pass when the field has no value); ${used}`,
    summary: (t, field) => fit(...named(field, (f) => `${t} may not be offered while ${f} is in the trash (app rule, not tested)`),
      `${t} may not be offered while the field is in the trash (app rule, not tested)`, 'The transition may not be offered while the field is in the trash (app rule, not tested)'),
  },
};

/**
 * delete x a post function or condition on a field-schemes snapshot whose every live workflow project lacks the field:
 * the 422 and the hidden transition were seen in a project whose field scheme held the field [E4]; in a project where
 * it is not available, what the rule does with a field in the trash was not tested, so MAY_CHANGE. Args: transition
 * quoted, the field's name, where ('ITS, where the field is not available'), and which projects use the workflow.
 * Summary args: transition, field name, the project keys.
 */
export const DELETE_RULE_OUTSIDE_VERDICTS: Record<'postFunction' | 'condition', OpenVerdict<[t: string, field: string, where: string, used: string], [t: string, field: string, keys: string]>> = {
  postFunction: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (t, field, where, used) => `Transition ${t} may fail while the field is in the trash: in ${where}, whether it fails was not tested; in a project whose field scheme held the field, Jira answered with a 422, ${trashedRuleError(field)} (${TRASHED_RULE_MESSAGE_SEEN}); ${used}`,
    summary: (t, field, keys) => fit(...named(field, (f) => `${t} may fail while ${f} is in the trash (not tested in ${keys})`),
      ...named(field, (f) => `${t} may fail while ${f} is in the trash (not tested there)`), 'The transition may fail while the field is in the trash (not tested there)'),
  },
  condition: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (t, field, where, used) => `Transition ${t} may no longer be offered while the field is in the trash: in ${where}, whether its condition on "${field}" still passes was not tested; in a project whose field scheme held the field, the condition did not pass and the transition was not offered; ${used}`,
    summary: (t, field, keys) => fit(...named(field, (f) => `${t} may no longer be offered while ${f} is in the trash (not tested in ${keys})`),
      ...named(field, (f) => `${t} may no longer be offered while ${f} is in the trash (not tested there)`), 'The transition may no longer be offered while the field is in the trash (not tested there)'),
  },
};

/**
 * delete x any rule in a workflow whose projects are not known (workflowUsageUnreadWhy): whether any project runs the
 * transition is not known, so MAY_CHANGE; the sentence is the rule's own, said as holding if a project uses the
 * workflow. Summary args: transition, field name, and why ('failed': "(projects not read)"; 'maybe', the workflow lists
 * no project and the stage dropped warnings: "(projects not known)", since the read may not have failed; 'hidden', the
 * workflow lists only projects the app cannot see that may be live: "(project not visible)").
 */
export const DELETE_RULE_UNREAD_SUMMARIES: Record<RuleCase, (t: string, field: string, why?: 'failed' | 'maybe' | 'hidden') => string> = {
  requiredValidator: (t, field, why = 'failed') => fit(...named(field, (f) => `${t} may stop requiring ${f} while it is in the trash (${unreadMark(why)})`),
    `The transition may stop requiring the field while it is in the trash (${unreadMark(why)})`),
  otherValidator: (t, field) => DELETE_RULE_VERDICTS.otherValidator.summary(t, field),
  // another app's rule: its own summary already says it may, and what is not known (not tested)
  appValidator: (t, field) => DELETE_RULE_VERDICTS.appValidator.summary(t, field),
  appPostFunction: (t, field) => DELETE_RULE_VERDICTS.appPostFunction.summary(t, field),
  appCondition: (t, field) => DELETE_RULE_VERDICTS.appCondition.summary(t, field),
  untestedPostFunction: (t, field) => DELETE_RULE_VERDICTS.untestedPostFunction.summary(t, field),
  untestedCondition: (t, field) => DELETE_RULE_VERDICTS.untestedCondition.summary(t, field),
  postFunction: (t, field, why = 'failed') => fit(...named(field, (f) => `${t} may fail while ${f} is in the trash (${unreadMark(why)})`),
    `The transition may fail while the field is in the trash (${why === 'failed' ? 'its projects were not read' : why === 'maybe' ? 'its projects are not known' : unreadMark(why)})`),
  condition: (t, field, why = 'failed') => fit(...named(field, (f) => `${t} may no longer be offered while ${f} is in the trash (${unreadMark(why)})`),
    `The transition may not be offered while the field is in the trash (${unreadMark(why)})`),
};

/**
 * 'projects not read' when the crawl's read of the workflow's projects failed, 'projects not known' when it may not
 * have, 'project not visible' when the workflow lists only projects the app cannot see that may be live.
 */
function unreadMark(why: 'failed' | 'maybe' | 'hidden'): string {
  return why === 'failed' ? 'projects not read' : why === 'maybe' ? 'projects not known' : 'project not visible';
}

/**
 * delete x a required-field validator on a transition whose post function on the same field makes it fail, or whose
 * condition on it keeps it from being offered, while the field is in the trash [E4]: the validator stops requiring the
 * field, but the transition does not complete anyway, so the sentence never says that Jira lets it complete. The
 * transition's one item joins it to the post function's or condition's sentence. Args: transition quoted, field name,
 * "workflow "W" is used in KEYS", and what stops the transition.
 */
export const DELETE_VALIDATOR_BESIDE_STOP: {
  consequence: (t: string, field: string, used: string, stop: 'fails' | 'hidden') => string;
  summary: (t: string, field: string, stop: 'fails' | 'hidden') => string;
} = {
  consequence: (t, field, used, stop) => `Transition ${t} no longer requires "${field}" through its validator while the field is in the trash, but ${stop === 'fails' ? 'its post function on the field makes it fail' : 'its condition on the field keeps it from being offered'}, so it still does not complete; ${used}`,
  // what the item says first: the transition fails, or is not offered (the post function's or condition's own summary)
  summary: (t, field, stop) => DELETE_RULE_VERDICTS[stop === 'fails' ? 'postFunction' : 'condition'].summary(t, field),
};

/**
 * delete x a required-field validator on a transition that has another rule on the same field whose trash behaviour
 * was not tested (another app's post function, condition or validator, or a built-in rule of a type the trash test did
 * not try) and no built-in post function or condition that stops it: the validator stops requiring the field [E4], but whether the
 * transition then completes depends on that rule, so the sentence never says that Jira lets it complete. The
 * transition's one item opens on the other rule, whose summary it keeps (that rule's own sentence says what was not
 * tested). Args: transition quoted, field name, "workflow "W" is used in KEYS", and the other rule in words ('another
 * app's post function', 'its "Field changed" validator').
 */
export const DELETE_VALIDATOR_BESIDE_UNTESTED = (t: string, field: string, used: string, other: string): string =>
  `Transition ${t} no longer requires "${field}" through its built-in validator while the field is in the trash; whether it then completes depends on ${other} on it, which was not tested; ${used}`;

/**
 * Evidence note on a workflow rule of a deleted field [E4]: the trash experiment ran Jira's own required-field
 * validator, Update field post function and field-value condition, which kept naming the field while it was in the trash
 * and worked as before on restore (rule-words.ts trashTestedRule). Any other rule, built-in or another app's, gets a
 * note that says it was not tested; for an app's rule it adds what Atlassian documents. The note names the rule, so a
 * transition item merged from several rules (onePerObject says each "; " clause once) keeps one note per kind of rule.
 */
export function trashedRuleNote(ref: WorkflowRuleRef): string {
  const tested = trashTestedRule(ref);
  if (tested !== null) return `tested for ${tested}: it keeps naming the field while the field is in the trash, and restoring the field brings the old behaviour back`;
  const kind = ref.ruleKind === 'postFunction' ? 'post function' : ref.ruleKind;
  const which = isBuiltInRule(ref)
    ? `the "${ruleTypeLabel(ref.ruleType, ref.ruleSubType)}" ${kind}`
    : `another app's ${kind} (Atlassian: a trashed field is removed from third-party apps that use it)`;
  return `not tested for ${which}: the trash test tried only a built-in required-field validator, Update field post function and field-value condition, which kept naming the field while it was in the trash`;
}

/** How a JQL text names the field, for delete and rename: in a where clause by name, there only by id, or only in ORDER BY. */
export type JqlFormCase = 'byName' | 'byId' | 'orderOnly';

/**
 * delete only: a where clause that names the field only by cf[N] is told apart by how it relies on an empty value
 * (jql-scope.ts emptyClauseUse) [P3]: 'byIdEmpty' when every issue it matches must pass `cf[N] is EMPTY` (or `= EMPTY`,
 * `in (EMPTY)`), 'byIdSomeEmpty' when such a clause is there but other issues can match without it; and, with no such
 * clause, 'byIdNotEmpty' when every clause on the field only asks for a value (`cf[N] is not EMPTY`, `!= EMPTY`,
 * `not in (EMPTY)`, `NOT cf[N] is EMPTY`: jql-scope.ts onlyNotEmptyClauses), which no experiment tried on a trashed
 * field that held values. A where clause that names the field by name is 'byName' when every issue it matches must pass a
 * clause on that name (AND-ed, on every side of an OR, or a NOT over that one clause), and 'byNameSome' when the clause
 * sits beside others that can match without it (OR-ed): jql-scope.ts byNameClauseUse. 'byNameById': such a text whose
 * every match needs the clause on the name or a clause on the same field by cf[N] (`Severity = x OR cf[10114] = y`):
 * it may keep the cf[N] matches at first and later return none (jql-scope.ts ownIdClauseUse 'all'). 'byNameShared':
 * every clause the text writes for the field is by a name another custom field also answers to (jql-scope.ts
 * otherFieldsNamed): the name is expected to stay known, meaning the other field (not tested).
 */
export type DeleteJqlCase = JqlFormCase | 'byNameSome' | 'byIdEmpty' | 'byIdSomeEmpty' | 'byIdNotEmpty' | 'byNameById' | 'byNameShared';

/**
 * [a read-only probe on the test site, 21 Dec 2026; docs/jira-behaviour-evidence.md P3c] A clause on a trashed
 * field's name (ct-seed-affected-services) or on a never-existing name matched no issue: `project = APPS AND F ~ "a*"`,
 * `AND NOT F ~ "a*"`, `AND F != x` and `AND F is EMPTY` all counted 0. OR-ed with another clause, the other clause still
 * returned its issues: `project = APPS AND (F is not EMPTY OR issuetype is not EMPTY)` and `F ~ "a*" OR project = APPS`
 * both returned APPS's 12 issues, with the unknown-field validation error.
 */
export const BY_NAME_OR_KEPT = 'a clause on that name matches no issue, but the clauses OR-ed with it still return their issues (seen for a trashed and a never-existing field)';

/**
 * [a read-only probe on the test site, 21 Dec 2026; docs/jira-behaviour-evidence.md P3c] Under a NOT over
 * a group, search treats a clause on a trashed or never-existing name as unknown, not as false (three-valued logic,
 * jql-scope.ts nameTruths): `project = APPS AND NOT (F = "x" OR priority = Highest)` counted 0 where `NOT priority =
 * Highest` counted 12, and `NOT (F = "x" AND priority = Highest)` counted 12. Said, in place of BY_NAME_OR_KEPT, of a
 * text that still matches issues and whose clause on the name sits under a NOT over a group (byNameClauseUse
 * underGroupNot); a text that can match nothing that way is a 'byName' text, which returns no issues.
 */
export const BY_NAME_NOT_GROUP = 'search treats a clause on that name as unknown, neither true nor false: a NOT over an OR group holding it matched no issue, and a NOT over an AND group holding it kept only the issues the other clauses of the group ruled out (seen for a trashed and a never-existing field)';

/**
 * delete or rename x a JQL text that names the field only by a name another custom field in the snapshot also answers
 * to (jql-scope.ts otherFieldsNamed; the crawl notes that Jira resolves which one the query means). Not tested: no two
 * custom fields on the test site share a name (a read-only probe, 21 Dec 2026). E1, E4 and P3 cover only names no live field holds, so
 * "does not exist" and "returns no issues" are not claimed: once this field is in the trash (or renamed) the name is
 * expected to mean the other field only, so validation has no reason to call it unknown, and which field Jira matched
 * for it before was not read. Args: the name as Jira reads it, the other fields ('"Severity" (customfield_10999)'),
 * how many, and the change.
 */
export const sharedNameWords = (name: string, others: string, many: boolean, change: 'delete' | 'rename'): string =>
  `"${name}" is also a JQL name of ${others}, so once this field is ${change === 'delete' ? 'in the trash' : 'renamed'} that name is expected to mean ${many ? 'those fields' : 'that field'} only, and the JQL to stay valid; which field Jira matched for the name before was not read, so what it returns may change (not tested)`;

/** sharedNameWords for a text that also names the field in other ways: a clause added to its own sentence. */
export const sharedNameNote = (name: string, others: string, many: boolean, change: 'delete' | 'rename'): string =>
  `it also says "${name}", a JQL name ${others} ${many ? 'also have' : 'also has'}, which once this field is ${change === 'delete' ? 'in the trash' : 'renamed'} is expected to mean ${many ? 'those fields' : 'that field'} only (not tested)`;

/**
 * [P3] What search did with an EMPTY clause on a field in the trash: `project = APPS AND cf[10053] is EMPTY` gave 0 of
 * APPS's 12 issues (read-only, 20 Dec 2026). That field had been in the trash for a month; E4 (+0 s, +30 s after the
 * trash) did not try an EMPTY clause, so right after a delete it was not tested.
 */
export const TRASHED_EMPTY_MATCHES_NONE = 'an "is EMPTY" clause on a field in the trash matched no issue (seen for a field in the trash for a month, not right after a delete)';

/** The board clause of a delete row whose filter or sub-filter matches only through such a clause (merged as a "shows none" clause). */
export const TRASHED_EMPTY_BOARD_NONE = `${TRASHED_EMPTY_MATCHES_NONE}, so the board shows none`;

/**
 * [E4] What search by cf[N] did right after a delete: filter 10059 (`project = SUPON AND cf[10122] ~ "VND*"`) still
 * counted and returned its 5 issues at +0 s and at +30 s after the trash. E4 checked nothing later, and tried no other
 * clause by cf[N].
 */
export const TRASHED_BY_ID_AT_FIRST = 'a "~" clause by cf[N] still returned the stored values in the 30 s after the trash';

/**
 * [P3, P3b: read-only probes] On the test site, every cf[N] clause tried on the 20 fields in the trash since
 * 22 Nov 2026 matched no issue: `is EMPTY` and `is not EMPTY` (whole site), and `~` and `>=` value clauses. For a field
 * search treats as usual, `is EMPTY` and `is not EMPTY` together match every issue. Those fields' issues were in
 * projects since deleted, so whether stored values stop matching, or none were left to match, was not shown.
 */
export const TRASHED_BY_ID_LATER = 'on fields in the trash for a month, every cf[N] clause tried matched no issue, "is EMPTY" included';

/**
 * BY_NAME_OR_KEPT for a 'some' text whose OR-ed clauses include the field's own cf[N] clauses (jql-scope.ts
 * ownIdClauseUse 'some'): those keep the stored values only at first [E4], and on fields in the trash for a month
 * every cf[N] clause tried matched no issue [P3].
 */
export const BY_NAME_OR_KEPT_BY_ID = `a clause on that name matches no issue, but the clauses OR-ed with it on other fields still return their issues (seen for a trashed and a never-existing field); its clauses on the same field by cf[N] may keep matching at first (${TRASHED_BY_ID_AT_FIRST}) and later match nothing (${TRASHED_BY_ID_LATER})`;

/**
 * A 'byNameById' text (jql-scope.ts ownIdClauseUse 'all'): every issue it matches must pass the clause on the name,
 * which matches nothing [P3 OR probe], or a clause on the same field by cf[N], which kept the stored values in the 30 s
 * after the trash [E4] and matched no issue on fields in the trash for a month [P3].
 */
const BY_NAME_OR_OWN_ID = `a clause on that name matches no issue (seen for a trashed and a never-existing field), and every other issue it matches must pass a clause on the same field by cf[N]: ${TRASHED_BY_ID_AT_FIRST}, but ${TRASHED_BY_ID_LATER}`;

/** What is known of an `is not EMPTY` clause by cf[N] on a trashed field holding values: nothing tested [E4, P3]. */
const NOT_EMPTY_UNTESTED = `whether its "is not EMPTY" clause by cf[N] still matches the stored values while the field is in the trash was not tested (${TRASHED_BY_ID_AT_FIRST}; ${TRASHED_BY_ID_LATER})`;

/**
 * delete x JQL [E4, P1]. Both forms fail strict validation, quoting the clause as written. By name, search returns no
 * issues and gives no error (a board on such a filter showed 0 issues). By cf[N], search still returned the stored
 * values in the 30 s after the trash (a `~` clause) [E4]; on fields in the trash for a month every cf[N] clause tried
 * matched no issue [P3], so the sentence bounds both (byId). An `is not EMPTY` clause by cf[N] on a trashed field holding
 * values was never tried, so that case says so (byIdNotEmpty). Only in ORDER BY: validation says "Not able to sort
 * using field ..." and search returns the same issues without that sort [P1]. A cf[N] EMPTY clause matched no issue
 * [P3], so a text that matches only through one gets none (byIdEmpty), and one with such a clause beside others loses
 * what it matched through it (byIdSomeEmpty). Restoring the field repairs all of it.
 * Args: Jira's validation sentence ("Jira's JQL validation reports ..."), the restore clause, and, for 'byNameSome', what
 * search keeps (BY_NAME_OR_KEPT, or BY_NAME_NOT_GROUP for a clause under a NOT over a group).
 */
export const DELETE_JQL_VERDICTS: Record<'filter' | 'board_quick_filter' | 'board_sub_filter', Record<DeleteJqlCase, OpenVerdict<[gone: string, restore: string, kept?: string]>>> = {
  filter: {
    byName: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The filter's JQL names a field in the trash: ${gone}; search by that name returns no issues, so the filter and every board, dashboard gadget and subscription on it get none; ${restore}`,
      summary: (field) => fit(...named(field, (f) => `Returns no issues once ${f} is in the trash`)),
    },
    // the clause on the name is OR-ed with others: Jira still returns what they match
    byNameSome: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore, kept = BY_NAME_OR_KEPT) => `The filter's JQL names a field in the trash: ${gone}; ${kept}, so the filter loses the issues it matched only through that clause; ${restore}`,
      summary: (field) => fit(...named(field, (f) => `JQL stops validating, issues matched only through ${f} drop out`)),
    },
    byNameById: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The filter's JQL names a field in the trash: ${gone}; ${BY_NAME_OR_OWN_ID}, so the filter may keep those issues at first and later return none; ${restore}`,
      summary: () => 'JQL stops validating, and it may later return no issues',
    },
    // gone: sharedNameWords (no validation error is expected)
    byNameShared: {
      effect: 'MAY_CHANGE', rule: 'F-06',
      consequence: (gone, restore) => `The filter's JQL names the field only by a name another custom field also has: ${gone}; ${restore}`,
      summary: () => 'The name is shared with another field: results may change (not tested)',
    },
    byId: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The filter's JQL names a field in the trash: ${gone}; ${TRASHED_BY_ID_AT_FIRST}, so the results may look unchanged at first; ${TRASHED_BY_ID_LATER}, so later the issues it matched through the field may drop out; ${restore}`,
      summary: () => 'JQL stops validating, results may look unchanged at first',
    },
    byIdNotEmpty: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The filter's JQL names a field in the trash: ${gone}; ${NOT_EMPTY_UNTESTED}, so the issues it matches through that clause may still come back or drop out; ${restore}`,
      summary: (field) => fit(...named(field, (f) => `JQL stops validating, its matches through ${f} may stay or drop out`)),
    },
    byIdEmpty: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The filter's JQL names a field in the trash: ${gone}; it matches only issues without a value in the field, and ${TRASHED_EMPTY_MATCHES_NONE}, so the filter and every board, dashboard gadget and subscription on it get none; ${restore}`,
      summary: (field) => fit(...named(field, (f) => `Returns no issues once ${f} is in the trash`)),
    },
    byIdSomeEmpty: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The filter's JQL names a field in the trash: ${gone}; ${TRASHED_EMPTY_MATCHES_NONE}, so the issues it matched through its EMPTY clause on the field drop out; what it matches through its other clauses may look unchanged at first (${TRASHED_BY_ID_AT_FIRST}; ${TRASHED_BY_ID_LATER}); ${restore}`,
      summary: () => 'JQL stops validating, issues matched through its EMPTY clause drop out',
    },
    orderOnly: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The filter's JQL sorts by a field in the trash: ${gone}; ${UNSORTABLE_SEARCH}, so the issues may come back in another order; ${restore}`,
      summary: () => 'JQL stops validating, the same issues may come back in another order',
    },
  },
  board_quick_filter: {
    byName: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The quick filter's JQL names a field in the trash: ${gone}; search by that name returns no issues, so the quick filter matches none; ${restore}`,
      summary: (field) => fit(...named(field, (f) => `Matches no issues once ${f} is in the trash`)),
    },
    byNameSome: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore, kept = BY_NAME_OR_KEPT) => `The quick filter's JQL names a field in the trash: ${gone}; ${kept}, so the quick filter no longer matches the issues it matched only through that clause; ${restore}`,
      summary: (field) => fit(...named(field, (f) => `JQL stops validating, issues matched only through ${f} drop out`)),
    },
    byNameById: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The quick filter's JQL names a field in the trash: ${gone}; ${BY_NAME_OR_OWN_ID}, so the quick filter may match those issues at first and later match none; ${restore}`,
      summary: () => 'JQL stops validating, and it may later match no issues',
    },
    byNameShared: {
      effect: 'MAY_CHANGE', rule: 'F-06',
      consequence: (gone, restore) => `The quick filter's JQL names the field only by a name another custom field also has: ${gone}; ${restore}`,
      summary: () => 'The name is shared with another field: matches may change (not tested)',
    },
    byId: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The quick filter's JQL names a field in the trash: ${gone}; ${TRASHED_BY_ID_AT_FIRST}, so the quick filter may still match them at first; ${TRASHED_BY_ID_LATER}, so later the issues it matched through the field may drop out; ${restore}`,
      summary: () => 'JQL stops validating, results may look unchanged at first',
    },
    byIdNotEmpty: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The quick filter's JQL names a field in the trash: ${gone}; ${NOT_EMPTY_UNTESTED}, so the issues it matches through that clause may still come back or drop out; ${restore}`,
      summary: (field) => fit(...named(field, (f) => `JQL stops validating, its matches through ${f} may stay or drop out`)),
    },
    byIdEmpty: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The quick filter's JQL names a field in the trash: ${gone}; it matches only issues without a value in the field, and ${TRASHED_EMPTY_MATCHES_NONE}, so the quick filter matches none; ${restore}`,
      summary: (field) => fit(...named(field, (f) => `Matches no issues once ${f} is in the trash`)),
    },
    byIdSomeEmpty: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The quick filter's JQL names a field in the trash: ${gone}; ${TRASHED_EMPTY_MATCHES_NONE}, so the quick filter no longer matches the issues it matched through its EMPTY clause on the field; what it matches through its other clauses may look unchanged at first (${TRASHED_BY_ID_AT_FIRST}; ${TRASHED_BY_ID_LATER}); ${restore}`,
      summary: () => 'JQL stops validating, issues matched through its EMPTY clause drop out',
    },
    orderOnly: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The quick filter's JQL sorts by a field in the trash: ${gone}; ${UNSORTABLE_SEARCH}, so the issues may come back in another order; ${restore}`,
      summary: () => 'JQL stops validating, the same issues may come back in another order',
    },
  },
  // a sub-filter's item is the board itself, so it follows DELETE_BOARD_VERDICTS: only an empty board is BREAKS
  board_sub_filter: {
    byName: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The sub-filter's JQL names a field in the trash: ${gone}; search by that name returns no issues, so the board shows none; ${restore}`,
      summary: (field) => fit(...named(field, (f) => `The board shows no issues once ${f} is in the trash`)),
    },
    // the board still shows what the clauses OR-ed with the one on the name match: not an empty board, so MAY_CHANGE
    byNameSome: {
      effect: 'MAY_CHANGE', rule: 'F-06',
      consequence: (gone, restore, kept = BY_NAME_OR_KEPT) => `The sub-filter's JQL names a field in the trash: ${gone}; ${kept}, so the board may show fewer issues: those it showed only through that clause drop out; ${restore}`,
      summary: (field) => fit(...named(field, (f) => `The board may show fewer issues: those shown only through ${f} drop out`)),
    },
    byNameById: {
      effect: 'MAY_CHANGE', rule: 'F-06',
      consequence: (gone, restore) => `The sub-filter's JQL names a field in the trash: ${gone}; ${BY_NAME_OR_OWN_ID}, so the board may show those issues at first and later show none; ${restore}`,
      summary: () => 'The board may look unchanged at first, later it may show no issues',
    },
    byNameShared: {
      effect: 'MAY_CHANGE', rule: 'F-06',
      consequence: (gone, restore) => `The sub-filter's JQL names the field only by a name another custom field also has: ${gone}, so the board may show other issues; ${restore}`,
      summary: () => 'The board may show other issues: the name is shared (not tested)',
    },
    byId: {
      effect: 'MAY_CHANGE', rule: 'F-06',
      consequence: (gone, restore) => `The sub-filter's JQL names a field in the trash: ${gone}; ${TRASHED_BY_ID_AT_FIRST}, so the board may look unchanged at first; ${TRASHED_BY_ID_LATER}, so later the issues it shows through the field may drop out; ${restore}`,
      summary: (field) => fit(...named(field, (f) => `The board may look unchanged at first, issues shown through ${f} may drop out`)),
    },
    byIdNotEmpty: {
      effect: 'MAY_CHANGE', rule: 'F-06',
      consequence: (gone, restore) => `The sub-filter's JQL names a field in the trash: ${gone}; ${NOT_EMPTY_UNTESTED}, so the issues the board shows through that clause may stay or drop out; ${restore}`,
      summary: (field) => fit(...named(field, (f) => `Issues the board shows through ${f} may stay or drop out (not tested)`)),
    },
    // an empty board is BREAKS (README); the clause is one of BOARD_SHOWS_NONE_CLAUSES, so a merged board item says it once
    byIdEmpty: {
      effect: 'BREAKS', rule: 'F-06',
      consequence: (gone, restore) => `The sub-filter's JQL names a field in the trash: ${gone}; it matches only issues without a value in the field; ${TRASHED_EMPTY_BOARD_NONE}; ${restore}`,
      summary: (field) => fit(...named(field, (f) => `The board shows no issues once ${f} is in the trash`)),
    },
    byIdSomeEmpty: {
      effect: 'MAY_CHANGE', rule: 'F-06',
      consequence: (gone, restore) => `The sub-filter's JQL names a field in the trash: ${gone}; ${TRASHED_EMPTY_MATCHES_NONE}, so the board may show fewer issues: those it showed through the sub-filter's EMPTY clause on the field drop out; ${restore}`,
      summary: () => 'The board may show fewer issues: those shown through an EMPTY clause drop out',
    },
    // worded as the board's filter rows below, so a board whose filter and sub-filter both name the field says it once
    orderOnly: {
      effect: 'MAY_CHANGE', rule: 'F-06',
      consequence: (gone, restore) => `The sub-filter's JQL sorts by a field in the trash: ${gone}; which issues it shows does not depend on the field, and ${UNSORTABLE_SEARCH}, so they may come back in another order; ${restore}`,
      summary: () => 'The board shows the same issues, maybe in another order',
    },
  },
};

/**
 * delete x a JQL text whose where clause may still match issues (by cf[N], or a clause on the name OR-ed with others)
 * and whose ORDER BY names the field as well [E4, P1]: the sort field is dropped. P1 shows only that search drops a
 * sort key it does not know; which issues such a text returns is said by its own sentence, so this clause says only
 * the order. Args: Jira's sort error, quoted.
 */
export const DELETE_JQL_ALSO_SORTS = (sortError: string): string =>
  `its ORDER BY names the field too, and validation also reports ${sortError}; for an unknown sort field, search dropped that sort key and sorted by the others (seen for a never-existing and a trashed field), so whatever it returns may come back in another order`;

/**
 * delete x a board built on a filter that names the field [E4, P1, P3]: by name the board showed 0 issues; by cf[N] search
 * still returned the stored values in the 30 s after the trash, and matched no issue on fields in the trash for a
 * month, so nothing a user sees was shown to fail (MAY_CHANGE); only in ORDER BY, search keeps the issues
 * and drops that sort. A filter with a cf[N] where clause is byId (jqlFormOf), never orderOnly, so "does not depend on
 * the field" holds wherever orderOnly is used. Args: Jira's validation sentence for the filter ("Jira's JQL validation
 * reports ..."), and the restore clause.
 */
export const DELETE_BOARD_VERDICTS: Record<DeleteJqlCase, OpenVerdict<[gone: string, restore: string, kept?: string]>> = {
  byName: {
    effect: 'BREAKS', rule: 'F-06',
    consequence: (gone, restore) => `The board's filter names a field in the trash: ${gone}; search by that name returns no issues, so the board shows none; ${restore}`,
    summary: (field) => fit(...named(field, (f) => `The board shows no issues once ${f} is in the trash`)),
  },
  // the clause on the name is OR-ed with others, which still return their issues: not an empty board, so MAY_CHANGE
  byNameSome: {
    effect: 'MAY_CHANGE', rule: 'F-06',
    consequence: (gone, restore, kept = BY_NAME_OR_KEPT) => `The board's filter names a field in the trash: ${gone}; ${kept}, so the board may show fewer issues: those it showed only through that clause drop out; ${restore}`,
    summary: (field) => fit(...named(field, (f) => `The board may show fewer issues: those shown only through ${f} drop out`)),
  },
  byNameById: {
    effect: 'MAY_CHANGE', rule: 'F-06',
    consequence: (gone, restore) => `The board's filter names a field in the trash: ${gone}; ${BY_NAME_OR_OWN_ID}, so the board may show those issues at first and later show none; ${restore}`,
    summary: () => 'The board may look unchanged at first, later it may show no issues',
  },
  byNameShared: {
    effect: 'MAY_CHANGE', rule: 'F-06',
    consequence: (gone, restore) => `The board's filter names the field only by a name another custom field also has: ${gone}, so the board may show other issues; ${restore}`,
    summary: () => 'The board may show other issues: the name is shared (not tested)',
  },
  byId: {
    effect: 'MAY_CHANGE', rule: 'F-06',
    consequence: (gone, restore) => `The board's filter names a field in the trash: ${gone}; ${TRASHED_BY_ID_AT_FIRST}, so the board may look unchanged at first; ${TRASHED_BY_ID_LATER}, so later the issues it shows through the field may drop out; ${restore}`,
    summary: (field) => fit(...named(field, (f) => `The board may look unchanged at first, issues shown through ${f} may drop out`)),
  },
  byIdNotEmpty: {
    effect: 'MAY_CHANGE', rule: 'F-06',
    consequence: (gone, restore) => `The board's filter names a field in the trash: ${gone}; ${NOT_EMPTY_UNTESTED}, so the issues the board shows through that clause may stay or drop out; ${restore}`,
    summary: (field) => fit(...named(field, (f) => `Issues the board shows through ${f} may stay or drop out (not tested)`)),
  },
  // [P3] a filter that matches only issues without a value matched none: an empty board is BREAKS (README)
  byIdEmpty: {
    effect: 'BREAKS', rule: 'F-06',
    consequence: (gone, restore) => `The board's filter names a field in the trash: ${gone}; it matches only issues without a value in the field; ${TRASHED_EMPTY_BOARD_NONE}; ${restore}`,
    summary: (field) => fit(...named(field, (f) => `The board shows no issues once ${f} is in the trash`)),
  },
  byIdSomeEmpty: {
    effect: 'MAY_CHANGE', rule: 'F-06',
    consequence: (gone, restore) => `The board's filter names a field in the trash: ${gone}; ${TRASHED_EMPTY_MATCHES_NONE}, so the board may show fewer issues: those it showed through the filter's EMPTY clause on the field drop out; ${restore}`,
    summary: () => 'The board may show fewer issues: those shown through an EMPTY clause drop out',
  },
  orderOnly: {
    effect: 'MAY_CHANGE', rule: 'F-06',
    consequence: (gone, restore) => `The board's filter sorts by a field in the trash: ${gone}; which issues it shows does not depend on the field, and ${UNSORTABLE_SEARCH}, so they may come back in another order; ${restore}`,
    summary: () => 'The board shows the same issues, maybe in another order',
  },
};

/**
 * narrowContext x a required-field validator, by its ignoreContext flag (field-configuration sites only; the change is
 * refused on field-schemes sites). [D] Jira's REST docs for system:validate-field-value: "When set to true, the
 * validator doesn't check a required field if its context isn't configured for the current issue. When set to false,
 * the validator requires a field even if its context is invalid." Not tested on a field-configuration site, so every
 * case is MAY_CHANGE: the only run of the flag (E2e, E3, on a field-schemes site) found an ignoreContext-off validator
 * did not block where the field was unavailable, against the documented behaviour.
 * Args: the transition name quoted, the dropped project keys, the field name quoted.
 */
export const NARROW_VALIDATOR_VERDICTS: Record<'on' | 'off' | 'unknown', OpenVerdict<[t: string, keys: string, field: string], [t: string, keys: string, field: string]>> = {
  on: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (t, keys, field) => `Transition ${t} no longer requires ${field} in ${keys}: with ignoreContext on, Jira documents that the validator skips a field whose context does not cover the issue`,
    summary: (t, keys, field) => fit(...named(field, (f) => `${t} stops requiring ${f} in ${keys} (documented, not tested)`), 'The transition stops requiring the field there (documented, not tested)'),
  },
  // documented only, so MAY_CHANGE (README: what no experiment settled); the one run of an ignoreContext-off validator,
  // on a field-schemes site, let the transition through where the project's field scheme did not hold the field [E2e, E3]
  off: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (t, keys, field) => `Issues in ${keys} without a value in ${field} may no longer complete transition ${t}: with ignoreContext off, Jira documents that the validator requires the field even where its context does not apply (not tested on a field-configuration site; on a field-schemes site, such a validator let the transition through where the project's field scheme did not hold the field)`,
    summary: (t, keys, field) => fit(...named(field, (f) => `${t} may block issues without ${f} in ${keys} (not tested)`), 'The transition may block issues without a value (not tested)'),
  },
  unknown: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (t, keys, field) => `The field is no longer available in ${keys}; the crawl could not read the validator's ignoreContext flag, so transition ${t} either stops requiring ${field} there (flag on) or blocks issues without a value (flag off)`,
    summary: (t, _keys, field) => fit(...named(field, (f) => `${t} either stops requiring ${f} or blocks (flag not read)`), 'The transition either stops requiring the field or blocks (flag not read)'),
  },
};

/**
 * hide and narrowContext x a filter, quick filter, sub-filter or board whose JQL can return issues from none of the
 * projects the change reaches (its project clause names only others, or rules them out: jqlCoverIds), while the field
 * stays available elsewhere: the change touches only issues in those projects, so what the JQL returns does not change.
 * The same reading as removeFromFieldScheme's REMOVE_FS_JQL_OUTSIDE, without its "stays valid" (seen there [E2], not
 * tested for these changes). Args: a board's row, the keys the JQL can return issues from, the keys the change reaches,
 * and words after them (', the project using "X"'). A cover longer than SENTENCE_KEY_MAX keys (a `project != X`
 * filter on a large site covers almost every project) is not listed: the sentence says what the JQL rules out.
 */
export const JQL_OUTSIDE_CHANGE = (board: boolean, coverKeys: readonly string[], keys: readonly string[], after: string): { consequence: string; summary: string } => {
  const them = keyList(keys);
  const covers = coverKeys.length === 0 || coverKeys.length > SENTENCE_KEY_MAX ? `returns no issue from ${them}${after}` : `covers only ${coverKeys.join(', ')}, not ${them}${after}`;
  return {
    consequence: `Its JQL ${covers}, so what ${board ? 'the board shows' : 'it returns'} does not change`,
    summary: board ? 'Not affected: the board covers none of the projects the change reaches' : 'Not affected: the JQL covers none of the projects the change reaches',
  };
};

/**
 * The words that name the values a text's project clauses give beside the projects they resolve, where such a value may
 * be a live project the app cannot browse (jql-scope.ts maybeLiveProjectParts): a value the text's own project clause
 * names is said to be named there, one that only a saved filter it runs names is said to be named by that filter (as
 * dependents.ts unresolvedProjectsNote says it). `naming` ends with why none is a project the app can see; `values`, all
 * of them, as written; `which` and `former` are for the condition that follows.
 */
function maybeLiveWords(parts: MaybeLiveValues): { naming: string; values: string[]; which: string; former: string } {
  const values = [...parts.direct, ...parts.included];
  const one = values.length === 1;
  const and = (list: readonly string[]): string => (list.length <= 1 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);
  const leads = [
    ...(parts.direct.length > 0 ? [`its project clause also names ${and(parts.direct)}`] : []),
    ...(parts.included.length > 0 ? [`a saved filter it runs through a filter clause names ${and(parts.included)}`] : []),
  ];
  const notKnown = one ? 'which is not the key, id or name of any project the app can see' : 'none of which is the key, id or name of a project the app can see';
  return {
    naming: `${leads.join(', and ')}, ${notKnown}`,
    values,
    which: one ? 'it is' : 'one is',
    former: anyKeyShaped(values) ? ', or a former key of a project,' : '',
  };
}

/**
 * JQL_OUTSIDE_CHANGE for a text whose project clauses (its own, or a saved filter's it runs) also name values no project
 * the app can see answers to, where such a value may be a live project the app cannot browse (a field-configuration
 * site: jql-scope.ts maybeLiveProjectParts) or, for a key-shaped value, a former key of a project (Jira Server and Data
 * Center keep accepting a project's old key in JQL; not tested on Cloud). Of the projects the app can see the text
 * returns issues only from those its clauses resolve, none of which the change reaches; whether the change reaches what
 * the other value names cannot be told, so MAY_CHANGE on that condition alone. `parts`: those values, as written, split
 * by where they are named (maybeLiveWords).
 */
export const JQL_OUTSIDE_MAYBE_LIVE = (board: boolean, coverKeys: readonly string[], keys: readonly string[], after: string, parts: MaybeLiveValues): { effect: Effect; consequence: string; summary: string } => {
  const them = keyList(keys);
  const covers = coverKeys.length === 0 || coverKeys.length > SENTENCE_KEY_MAX ? `returns no issue from ${them}${after}` : `covers only ${coverKeys.join(', ')}, not ${them}${after}`;
  const { naming, values, which, former } = maybeLiveWords(parts);
  const or = values.length <= 1 ? (values[0] ?? '') : `${values.slice(0, -1).join(', ')} or ${values[values.length - 1]}`;
  const what = board ? 'the board shows' : 'it returns';
  return {
    effect: 'MAY_CHANGE',
    consequence: `Its JQL ${covers}, so what ${what} from the projects the app can see does not change; ${naming}: if ${which} a live project the app cannot browse${former} and this change reaches that project, what ${what} from there may change (not tested)`,
    summary: fit(`May change only if ${or} names a project the change reaches`, 'May change only if its JQL names another project the change reaches'),
  };
};

/**
 * hide x a filter, quick filter, sub-filter or board whose JQL can return issues from none of the projects using the
 * configuration, when the change leaves the field hidden in every project that has it (another configuration already
 * hides it elsewhere): the change touches none of the issues it returns, but whether Jira still accepts JQL on a field
 * hidden everywhere was not tested, so MAY_CHANGE (as NARROW_JQL_KEEP_NONE_VERDICT's `outside` case). Args: as
 * JQL_OUTSIDE_CHANGE, and `parts` as JQL_OUTSIDE_MAYBE_LIVE: when some value may be a live project the app cannot browse,
 * the sentence says the change touches none of the issues it returns from the projects the app can see, and what it
 * returns from such a project may change if the change reaches it.
 */
export const HIDE_JQL_OUTSIDE_HIDDEN_EVERYWHERE = (board: boolean, coverKeys: readonly string[], keys: readonly string[], after: string, parts: MaybeLiveValues = { direct: [], included: [] }): { consequence: string; summary: string } => {
  const them = keyList(keys);
  const covers = coverKeys.length === 0 || coverKeys.length > SENTENCE_KEY_MAX ? `returns no issue from ${them}${after}` : `covers only ${coverKeys.join(', ')}, not ${them}${after}`;
  const what = board ? 'the board shows' : 'it returns';
  const tail = 'whether Jira still accepts JQL on a field hidden everywhere was not tested';
  if (parts.direct.length + parts.included.length === 0) {
    return {
      consequence: `Its JQL ${covers}, so the change touches none of the issues ${what}; but the change leaves the field hidden in every project that has it, and ${tail}`,
      summary: board ? "The board's JQL may stop validating (not tested)" : 'The JQL may stop validating (not tested)',
    };
  }
  const { naming, which, former } = maybeLiveWords(parts);
  return {
    consequence: `Its JQL ${covers}, so the change touches none of the issues ${what} from the projects the app can see; ${naming}: if ${which} a live project the app cannot browse${former} and this change reaches that project, what ${what} from there may change (not tested); and the change leaves the field hidden in every project the app can see that has it, and ${tail}`,
    summary: board ? "The board's JQL may stop validating (not tested)" : 'The JQL may stop validating (not tested)',
  };
};

/**
 * How a hide or narrowContext JQL text uses the field (change-screen.ts jqlFieldUse): 'sortOnly' when it names the
 * field only in ORDER BY (no clause on it, so the issues it returns are not expected to change, only their order);
 * 'value' when its where clause matches only issues holding a value in it; 'other' for the rest (`F is EMPTY`, a
 * clause on the field OR-ed with others), where neither direction was tested.
 */
export type JqlUse = 'sortOnly' | 'value' | 'other';

/**
 * hide x a JQL text that may return issues from the projects using the configuration. Hidden fields leave the search
 * index (Atlassian KB); not tested. Args: the field name and the configuration's name (quoted), when the JQL can
 * return issues from only some of those projects, their keys (null: every project using the configuration), and how
 * it uses the field: a value clause may then match no issues there; what an IS EMPTY clause matches is not claimed
 * either way; a sort-only text keeps its issues and only their order is in question.
 */
export const HIDE_JQL_VERDICT: OpenVerdict<[field: string, config: string, keys: readonly string[] | null, use?: JqlUse], [board: boolean, use?: JqlUse]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-29',
  consequence: (field, config, keys, use = 'value') => {
    const where = keys === null ? `the projects that use ${config}` : `${keyList(keys)}, which ${keys.length === 1 ? 'uses' : 'use'} ${config}`;
    const rest = keys === null ? '(not tested)' : '(not tested; its JQL covers no other project using it)';
    if (use === 'sortOnly') {
      return `Its JQL names ${field} only in ORDER BY, so the issues it returns are not expected to change; hidden fields are dropped from the search index (Atlassian KB), so issues from ${where} may come back in another order ${rest}`;
    }
    return use === 'value'
      ? `Hidden fields are dropped from the search index (Atlassian KB), so its clauses on ${field} may match no issues from ${where} ${rest}`
      : `Hidden fields are dropped from the search index (Atlassian KB), so what its clauses on ${field} match in ${where} may change ${rest}`;
  },
  summary: (board, use = 'value') => (use === 'sortOnly'
    ? (board ? 'The board shows the same issues, their order may change (not tested)' : 'Returns the same issues, their order may change (not tested)')
    : use === 'value'
      ? (board ? 'The board may show no issues from those projects (not tested)' : 'May match no issues from the projects using this configuration (not tested)')
      : (board ? 'What the board shows from those projects may change (not tested)' : 'What it matches in the projects using this configuration may change (not tested)')),
};

/**
 * narrowContext x JQL while some project keeps the field. Not tested on a field-configuration site; on a field-schemes
 * site, values hidden from a project kept matching [E2]. Args: the dropped project keys, joined; the field name; how
 * the JQL uses the field (HIDE_JQL_VERDICT).
 */
export const NARROW_JQL_VERDICT: OpenVerdict<[lostKeys: string, field: string, use?: JqlUse], [lostKeys: string, use?: JqlUse]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-20',
  consequence: (lostKeys, _field, use = 'value') => use === 'sortOnly'
    ? `Its JQL names the field only in ORDER BY, so the issues it returns are not expected to change; issues in ${lostKeys} may come back in another order once the field no longer applies there (not tested)`
    : use === 'value'
      ? `Issues in ${lostKeys} may keep matching clauses on the field or stop matching: not tested on a field-configuration site (on a field-schemes site, values hidden from a project kept matching)`
      : `What its clauses on the field match in ${lostKeys} may change: not tested on a field-configuration site (on a field-schemes site, values hidden from a project kept matching)`,
  summary: (lostKeys, use = 'value') => (use === 'sortOnly'
    ? fit(`Same issues, those in ${lostKeys} may sort differently (not tested)`, 'Same issues, those in the dropped projects may sort differently (not tested)')
    : use === 'value'
      ? fit(`Issues in ${lostKeys} may keep or stop matching (not tested)`, 'Issues in the dropped projects may keep or stop matching (not tested)')
      : fit(`What it matches in ${lostKeys} may change (not tested)`, 'What it matches in the dropped projects may change (not tested)')),
};

/**
 * narrowContext keeping no project (every context removed). Not tested on a field-configuration site. On a
 * field-schemes site a field available in no project fails strict JQL validation by name and by cf[N] [E3], so the
 * old "The JQL stays valid" is not claimed. Args: the dropped project keys, joined; the field name.
 */
export const NARROW_JQL_KEEP_NONE_VERDICT: OpenVerdict<[lostKeys: string, field: string, outside?: boolean, use?: JqlUse], [lostKeys: string, outside?: boolean, use?: JqlUse]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-20',
  // `outside`: the JQL can return issues from none of the dropped projects (jqlCoverIds), so only validation is open;
  // `use`: a sort-only text keeps its issues, and what a clause such as IS EMPTY then matches is not claimed
  consequence: (lostKeys, field, outside = false, use = 'value') => `${outside
    ? `No project keeps the field; its JQL covers none of the projects that lose it (${lostKeys}), so the issues it matches do not change there`
    : use === 'sortOnly' ? `No project keeps the field; its JQL names it only in ORDER BY, so the issues it matches are not expected to change, only their order in ${lostKeys}`
      : use === 'value' ? `No project keeps the field, so issues in ${lostKeys} may stop matching`
        : `No project keeps the field, so what its clauses on the field match in ${lostKeys} may change`}; whether Jira still accepts JQL on a field with no context was not tested (on a field-schemes site, a field available in no project fails JQL validation: ${jqlUnknownFieldError(field)})`,
  summary: (_lostKeys, outside = false, use = 'value') => (outside || use === 'sortOnly' ? 'The JQL may stop validating (not tested)'
    : use === 'value' ? 'Issues may stop matching, and the JQL may stop validating (not tested)' : 'What it matches may change, and the JQL may stop validating (not tested)'),
};

/**
 * rename x saved JQL that names the field [E1]. The saved JQL is never rewritten (read back at +0 s, +45 s, +600 s).
 * Strict validation reports the old name as unknown at once, but search kept matching one old name for over 15
 * minutes and dropped another within a minute. Args: Jira's validation sentence, and what follows for this source.
 */
export const RENAME_JQL_BY_NAME_VERDICT: OpenVerdict<[gone: string, then: string, who?: string], [kind: 'filter' | 'board_quick_filter' | 'board_sub_filter']> = {
  effect: 'BREAKS',
  rule: 'F-01',
  consequence: (gone, then, who = 'The JQL') => `${who} still says the old name, and ${gone}; ${then}`,
  // RENAME_THEN, shortened: validation fails at once, the results may follow later
  summary: (kind) => ({
    filter: 'JQL stops validating at once, and may return no issues later',
    board_quick_filter: 'JQL stops validating at once, and may match no issues later',
    board_sub_filter: 'The sub-filter stops validating, the board may later show no issues',
  })[kind],
};

/**
 * The screens crawl reads which work type uses which screen scheme (GET /issuetypescreenscheme/mapping, every row with
 * its issueTypeId), but keeps only the link from screen scheme to issue type screen scheme: the snapshot has no work
 * type there, so create screens are followed to projects, not to work types. Said wherever that limit decides a row.
 */
export const SCREEN_SCHEME_WORK_TYPES_NOT_KEPT = 'which work type uses which screen scheme is read by the crawl but not kept';

/**
 * The field-configurations crawl reads which work type uses which field configuration (GET
 * /fieldconfigurationscheme/mapping), but keeps only the configurations a scheme maps (FieldConfigSchemeRec.configIds):
 * when a project's scheme maps more than one, which of them a work type uses is not known. Said wherever that limit
 * decides a row.
 */
export const CONFIG_WORK_TYPES_NOT_KEPT = 'which work type uses which field configuration is read by the crawl but not kept';

/** Marks a narrowContext context row whose change Jira documents it refuses (GLOBAL_CONTEXT_REFUSAL). */
export const GLOBAL_CONTEXT_REFUSAL_MARK = '(CHANGE-3019)';

/**
 * narrowContext x a global context the change must delete (no project kept: `deletes`), or delete or limit to projects
 * (it covers a dropped project). Jira's REST API reference documents that from April 2026 it refuses both, with no
 * field-model qualifier (DELETE
 * /rest/api/3/field/{fieldId}/context/{contextId}: "will not allow removing the global context"; PUT
 * .../context/{contextId}/project: "will not allow adding projects to the global context"; CHANGE-3019). Both were
 * refused with 400 on a field-schemes site [E6]; on a field-configuration site neither was tested. The report's other
 * rows say what happens if the change is made; this says it may not be.
 */
export const GLOBAL_CONTEXT_REFUSAL = (deletes: boolean): { clause: string; summary: string; headline: string; notCovered: string } => {
  const act = deletes ? 'delete a global context' : 'delete a global context or limit it to projects';
  return {
    clause: `Jira's REST API documents that from April 2026 it refuses to ${act} ${GLOBAL_CONTEXT_REFUSAL_MARK}, and Jira refused this on a field-schemes site; on a field-configuration site it was not tested, so Jira may refuse this change (the other rows say what happens if it is made)`,
    summary: deletes ? 'Jira may refuse: it documents that a global context cannot be deleted' : 'Jira may refuse: it documents that a global context cannot be deleted or limited',
    headline: `Jira documents that it refuses to ${act} ${GLOBAL_CONTEXT_REFUSAL_MARK}, so it may refuse this change.`,
    notCovered: `Whether Jira lets a global context be ${deletes ? 'deleted' : 'deleted or limited to projects'} on a field-configuration site: not tested; its REST API documents that it refuses this from April 2026 ${GLOBAL_CONTEXT_REFUSAL_MARK}`,
  };
};

/**
 * hide x a board that estimates or ranks with the field and shows issues from projects using the configuration
 * (`keys`). A hidden field leaves every screen and issue view there, so an estimate can no longer be entered or seen on
 * those issues; what the board's estimation statistic or ordering does with a hidden field was never tested, so the row
 * is MAY_CHANGE. `workTypesOf`: the configuration's name when a project the row names maps it beside other
 * configurations, so only the work types using it lose the field (CONFIG_WORK_TYPES_NOT_KEPT).
 */
export const HIDE_BOARD_VERDICT = (use: 'estimates' | 'ranks', keys: string, workTypesOf: string | null): { effect: Effect; rule: string; consequence: string; summary: string } => {
  const where = workTypesOf === null ? keys : `${keys} on the work types that use ${workTypesOf} (${CONFIG_WORK_TYPES_NOT_KEPT})`;
  return use === 'estimates'
    ? {
      effect: 'MAY_CHANGE',
      rule: 'F-13',
      consequence: `The field is hidden in ${where}, so its estimates can no longer be entered or seen on those issues (it leaves every screen and issue view there); what the board's estimation statistic does with a hidden field was not tested`,
      summary: fit(`Estimates for issues in ${keys} may stop showing on the board (not tested)`, 'Estimates for those issues may stop showing on the board (not tested)'),
    }
    : {
      effect: 'MAY_CHANGE',
      rule: 'F-13',
      consequence: `The field is hidden in ${where} (it leaves every screen and issue view there); whether the board can still order those issues by a hidden field was not tested`,
      summary: fit(`The board may stop ordering issues in ${keys} (not tested)`, 'The board may stop ordering those issues (not tested)'),
    };
};

/**
 * hide x a request type in a project using the configuration [D: a hidden field cannot be shown on a form]. When the
 * project's field configuration scheme maps more than one configuration, the request type's work type may use another
 * one (CONFIG_WORK_TYPES_NOT_KEPT), so MAY_CHANGE. A form that holds the field only as a hidden preset never showed it:
 * whether Jira still sets the preset once the field configuration hides the field was not tested, so MAY_CHANGE.
 * Args: whether the form shows the field (false: a hidden preset only), and the configuration's name quoted when the
 * work type may use another configuration (null otherwise).
 */
export const HIDE_PORTAL_VERDICT = (visible: boolean, maybeOther: string | null): { effect: Effect; rule: string; consequence: string; summary: string } => {
  const own = visible
    ? 'a hidden field cannot be shown on the request form; the request type form loses the field'
    : 'the form holds the field only as a hidden preset, so it never showed it, and whether Jira still sets that preset once the field configuration hides the field was not tested';
  const effect: Effect = visible && maybeOther === null ? 'BREAKS' : 'MAY_CHANGE';
  const consequence = maybeOther === null
    ? `${own.charAt(0).toUpperCase()}${own.slice(1)}`
    : `If the request type's work type uses ${maybeOther}: ${own}; its project's field configuration scheme maps more than one configuration, and ${CONFIG_WORK_TYPES_NOT_KEPT}`;
  const summary = visible
    ? (maybeOther === null ? 'The request type form loses the field' : fit("The form may lose the field, if its work type uses this configuration", 'The request type form may lose the field'))
    : 'Its hidden preset may stop being set (not tested)';
  return { effect, rule: 'F-12', consequence, summary };
};

/** Who a rename sentence opens on, by source kind: a sub-filter's item is its board, so it says whose JQL it is. */
/**
 * delete x the field's values, when no field scheme a live project uses holds the field [E3, E2d]: issue reads already
 * leave its values out in every project, so nothing stops showing at once; the delete moves them to the trash, and after
 * 60 days they are gone for good, which keeps the row BREAKS.
 */
export const DELETE_IDLE_DATA_VERDICT = {
  effect: 'BREAKS',
  rule: 'F-11',
  consequence: "No field scheme a live project uses holds the field, so its values are already hidden in every project (issue reads leave them out); the delete moves the field and its values to the custom-field trash for 60 days, where they can be restored with all data, then they are deleted for good",
  summary: 'Values are already hidden, the trash deletes them for good after 60 days',
} as const;

/**
 * delete x a JQL text naming a field no field scheme a live project uses holds [E3, E2d]: JQL already does not know the
 * field, by name and by cf[N] (strict validation reports it unknown today), so the delete does not make validation fail.
 * Search still returned the values of a field in no field scheme in the minutes watched [E3], and a by-name clause on a
 * field in the trash returned nothing [E4]; what search does with such a field once it is in the trash was not tested,
 * so MAY_CHANGE, never BREAKS. Args: Jira's validation sentence (jqlErrorFor), and whether the row is a board's.
 */
export const DELETE_IDLE_JQL_VERDICT: OpenVerdict<[gone: string, board: boolean], [board: boolean]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-06',
  consequence: (gone, board) => `No field scheme a live project uses holds the field, so JQL already does not know it: ${gone}, and the delete does not change that; search still returned the values of a field in no field scheme in the minutes watched, and a clause by name on a field in the trash returned nothing, so what ${board ? 'the board shows' : 'it returns'} may change once the field is in the trash (not tested for a field in no field scheme)`,
  summary: (board) => (board ? 'Its JQL already fails validation, what the board shows may change (not tested)' : 'JQL already fails validation, what it returns may change (not tested)'),
};

/**
 * delete x an automation rule that uses a field no field scheme a live project uses holds [E3, E2d]: Jira already
 * refuses to set such a field on edit and create ("cannot be set"), issue reads leave its values out, and JQL validation
 * already reports it unknown, so a trigger watching it may already not fire and the rule's other parts that use it may
 * already fail. What the delete changes for such a rule was not tested (no rule was run), so MAY_CHANGE, never BREAKS.
 * `what`: the parts' own words (change-delete.ts idleRuleParts); the caller adds IDLE_UNSEEN_DOUBT when it applies.
 */
export const DELETE_IDLE_AUTOMATION = {
  effect: 'MAY_CHANGE',
  consequence: (what: string): string => `No field scheme a live project uses holds the field, so Jira already refuses to set it on edit and create, issue reads already leave its values out, and JQL already does not know it: ${what}; what the delete changes for the rule was not tested ${RULE_NOT_RUN}`,
  summary: (trigger: boolean): string => (trigger
    ? 'Its trigger may already not fire, what the delete changes was not tested'
    : 'Its parts may already fail, what the delete changes was not tested'),
} as const;

/**
 * delete x an automation rule that uses a field whose availability the crawl could not settle (fieldsMaybeUnknownToJql):
 * what holds if no project has the field (unsettled-jql.ts UNSETTLED_IF_UNUSED's place), and the row's summary.
 */
export const DELETE_UNSETTLED_AUTOMATION = {
  ifUnused: (trigger: boolean): string => `Jira already refuses to set the field on edit and create and JQL already does not know it, so ${trigger ? 'the rule may already not run' : 'the parts that use it may already fail or behave differently'}, and what the delete changes for the rule was not tested`,
  summary: (field: string, trigger: boolean): string => (trigger
    ? fit(...named(field, (f) => `The rule may stop running once ${f} is deleted (availability not known)`), 'The rule may stop running once the field is deleted (availability not known)')
    : fit(...named(field, (f) => `A part of the rule may fail once ${f} is deleted (availability not known)`), 'A part of the rule may fail once the field is deleted (availability not known)')),
} as const;

/**
 * rename x a JQL text that names, by name, a field no field scheme a live project uses holds [E3, E1]: JQL already does
 * not know the field, so the rename changes nothing there now; the saved JQL is never rewritten [E1], so if the field is
 * added back to a field scheme a live project uses, the old name no longer names it. MAY_CHANGE for that. Args: Jira's
 * validation sentence (jqlErrorFor), and who says the old name ('the JQL', "the board's filter").
 */
export const RENAME_IDLE_JQL_VERDICT: OpenVerdict<[gone: string, who: string], []> = {
  effect: 'MAY_CHANGE',
  rule: 'F-01',
  consequence: (gone, who) => `No field scheme a live project uses holds the field, so JQL already does not know it: ${gone}; the rename changes nothing there now, but ${who} still says the old name (saved JQL is never rewritten), so if the field is added back to a field scheme a live project uses, that name no longer names it`,
  summary: () => 'Already unknown to JQL, the old name stays broken if the field comes back',
};

/**
 * Added to every idle row (DELETE_IDLE_DATA_VERDICT, DELETE_IDLE_JQL_VERDICT, DELETE_IDLE_AUTOMATION,
 * RENAME_IDLE_JQL_VERDICT, the rename automation part) when a live project the app cannot see uses a field scheme (jql-scope.ts idleUnseenDoubt): the crawl
 * asked only the projects it can see whether Jira makes the field available outside their field scheme, as it does for
 * some product fields (docs/field-schemes.md 2.5), so the field may be in use, and known to JQL, through that project.
 */
export const IDLE_UNSEEN_DOUBT = "this holds unless Jira makes the field available in a live project the app cannot see (see Not covered), outside that project's field scheme, as it does for some product fields: the crawl could not ask that project";

/** The idle rows' summaries when IDLE_UNSEEN_DOUBT applies: said as possible, never as settled. */
export const IDLE_UNSEEN_SUMMARY = {
  deleteData: 'Values may already be hidden, the trash deletes them for good after 60 days',
  deleteJql: (board: boolean): string => (board ? 'Its JQL may already fail validation, what the board shows may change (not tested)' : 'JQL may already fail validation, what it returns may change (not tested)'),
  renameJql: 'May already be unknown to JQL, the old name stays broken if the field comes back',
  renameAutomation: 'Its JQL may already fail validation, the old name stays broken if the field comes back',
} as const;

export const RENAME_WHO: Record<'filter' | 'board_quick_filter' | 'board_sub_filter', string> = {
  filter: 'The JQL',
  board_quick_filter: 'The JQL',
  board_sub_filter: "The sub-filter's JQL",
};

/**
 * What follows a rename for a JQL text whose where clause names the field, by source kind [E1]. E1 saw search keep
 * matching one old name for over 900 s unused and drop another within a minute, so coming back empty is only possible.
 */
export const RENAME_THEN: Record<'filter' | 'board_quick_filter' | 'board_sub_filter', string> = {
  filter: 'results may look unchanged for a while (Jira kept matching some old names for over 15 minutes, others for under a minute), then it may return no issues',
  board_quick_filter: 'results may look unchanged for a while (Jira kept matching some old names for over 15 minutes, others for under a minute), then it may match no issues',
  // worded as RENAME_BOARD_BY_NAME_VERDICT ends, so a board whose filter and sub-filter both say the name says it once
  board_sub_filter: 'the board may keep showing its issues for a while (Jira kept matching some old names for over 15 minutes, others for under a minute), then it may show none',
};

/**
 * What a JQL text whose ORDER BY says the name does in its where clause, from its own rows: 'names the field only by
 * cf[10114], which a rename leaves alone' (the where clause's id row, as written), or 'does not name the field'.
 */
export const renameWhereClause = (whereById: string | null): string =>
  whereById === null ? 'does not name the field' : `names the field only by ${whereById}, which a rename leaves alone`;

/**
 * What follows a rename for a JQL text that names the field by name only in its ORDER BY [P1, E1]: the where clause
 * does not use the field's name (it names it by cf[N], given as written, or not at all), so the same issues come
 * back; an unknown sort field is dropped by search [P1]. Args: the where clause's id row as written, or null.
 */
export const RENAME_THEN_ORDER_ONLY = (whereById: string | null): string =>
  `the where clause ${renameWhereClause(whereById)}, so the same issues come back, but maybe in another order: ${UNSORTABLE_SEARCH_SHORT}`;

/**
 * What validation likely says of an old name in ORDER BY [P1, E1]. P1 saw "Not able to sort using field" for a trashed
 * field and a never-existing name; E1 saw an old name in a where clause reported unknown at once. Sorting by a renamed
 * field's old name itself was not tested (no write was made for it), so the text is "likely". Args: Jira's sort error.
 */
export const RENAME_SORT_LIKELY = (sortError: string): string =>
  `Jira's JQL validation likely reports ${sortError} (seen for a trashed and a never-existing field; sorting by a renamed field's old name was not tested)`;

/**
 * rename x a JQL text whose where clause says the name and whose ORDER BY says it too [P1, E1]: validation reports the
 * where clause at once (E1), and likely the sort as well (P1 saw both errors for a never-existing name in that shape;
 * an old name was not probed). Args: Jira's sort error, quoted. Joined after Jira's where-clause error.
 */
export const RENAME_ALSO_SORTS_LIKELY = (sortError: string): string =>
  `and likely also ${sortError} (seen for a trashed and a never-existing field; sorting by a renamed field's old name was not tested)`;

/**
 * rename x an automation component that runs JQL and says the old name [E1]: the rule's JQL is not rewritten, strict
 * validation reports the old name at once, and search kept matching one old name for over 15 minutes and dropped another
 * within a minute, as for a saved filter. The rule was not run. Args: the component(s) ('its condition
 * "jira.jql.condition"'), whether there are several, and Jira's validation sentence.
 */
export const RENAME_AUTOMATION_JQL_VERDICT: OpenVerdict<[part: string, many: boolean, gone: string], []> = {
  effect: 'BREAKS',
  rule: 'F-04',
  consequence: (part, many, gone) => `${part} still ${many ? 'say' : 'says'} the old name, and ${gone}; ${many ? 'their' : 'its'} search may keep matching for a while (Jira kept matching some old names for over 15 minutes, others for under a minute), then it may match no issues, so the rule may stop acting on them`,
  summary: () => 'Its JQL stops validating, and may later match no issues',
};

/**
 * rename x a JQL text that names the field by name only in its ORDER BY [P1, E1]: nothing a user sees was shown to
 * fail, and the validation text for an old name is inferred, so MAY_CHANGE (README: what no experiment settled).
 * Args: Jira's sort error, quoted; who the sentence opens on; the where clause's cf[N] row as written, or null.
 */
export const RENAME_JQL_ORDER_ONLY_VERDICT: OpenVerdict<[sortError: string, who?: string, whereById?: string | null], [board: boolean]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-01',
  consequence: (sortError, who = 'The JQL', whereById = null) => `${who} still sorts by the old name, and ${RENAME_SORT_LIKELY(sortError)}; ${RENAME_THEN_ORDER_ONLY(whereById)}`,
  summary: (board) => (board ? 'The board shows the same issues, maybe in another order' : 'The same issues come back, maybe in another order'),
};

/**
 * rename x a JQL text whose where clause says the old name in a clause it can match issues without (OR-ed with others,
 * or under a NOT over a group: jql-scope.ts byNameClauseUse 'some'). E1 saw an old name stop matching (dropped to 0) and
 * strict validation call it unknown; a clause on a name Jira does not know matched no issue while the clauses OR-ed
 * with it kept returning theirs (P3 OR probe, BY_NAME_OR_KEPT; under a NOT over a group, BY_NAME_NOT_GROUP), so once
 * search stops matching the old name, the text loses only what it matched through that clause, never every issue. An
 * old name itself was not probed in that shape. Args: what search keeps (BY_NAME_OR_KEPT or BY_NAME_NOT_GROUP).
 */
export const RENAME_THEN_SOME: Record<'filter' | 'board_quick_filter' | 'board_sub_filter', (kept: string) => string> = {
  filter: (kept) => `results may look unchanged for a while (${RENAME_KEPT_MATCHING}), then it may lose the issues it matched only through that clause (${renameKept(kept)})`,
  board_quick_filter: (kept) => `results may look unchanged for a while (${RENAME_KEPT_MATCHING}), then it may stop matching the issues it matched only through that clause (${renameKept(kept)})`,
  board_sub_filter: (kept) => `the board may keep showing its issues for a while (${RENAME_KEPT_MATCHING}), then it may show fewer: those it showed only through that clause drop out (${renameKept(kept)})`,
};

/** How long search kept matching an old name [E1]. */
const RENAME_KEPT_MATCHING = 'Jira kept matching some old names for over 15 minutes, others for under a minute';

/** What search keeps once an old name is unknown, said as seen for other names. */
const renameKept = (kept: string): string => `once search no longer knows the old name: ${kept}; an old name was not probed in that shape`;

/**
 * rename x such a text ('some'), by source kind: validation fails at once as for every by-name text (BREAKS for a
 * filter or quick filter, as delete's byNameSome rows); a sub-filter's item is its board, which may show fewer issues but
 * not none (MAY_CHANGE: only an empty board is BREAKS). Args: Jira's validation sentence, what search keeps.
 */
export const RENAME_JQL_BY_NAME_SOME_VERDICTS: Record<'filter' | 'board_quick_filter' | 'board_sub_filter', OpenVerdict<[gone: string, kept: string], []>> = {
  filter: {
    effect: 'BREAKS', rule: 'F-01',
    consequence: (gone, kept) => `The JQL still says the old name, and ${gone}; ${RENAME_THEN_SOME.filter(kept)}`,
    summary: () => 'JQL stops validating at once, and may lose some issues later',
  },
  board_quick_filter: {
    effect: 'BREAKS', rule: 'F-01',
    consequence: (gone, kept) => `The JQL still says the old name, and ${gone}; ${RENAME_THEN_SOME.board_quick_filter(kept)}`,
    summary: () => 'JQL stops validating at once, and may match fewer issues later',
  },
  board_sub_filter: {
    effect: 'MAY_CHANGE', rule: 'F-01',
    consequence: (gone, kept) => `The sub-filter's JQL still says the old name, and ${gone}; ${RENAME_THEN_SOME.board_sub_filter(kept)}`,
    summary: () => 'The sub-filter stops validating, the board may later show fewer issues',
  },
};

/** rename x a board built on a filter whose old name sits in a clause it can match issues without ('some'): MAY_CHANGE, as above. */
export const RENAME_BOARD_BY_NAME_SOME_VERDICT: OpenVerdict<[gone: string, kept: string], []> = {
  effect: 'MAY_CHANGE',
  rule: 'F-01',
  consequence: (gone, kept) => `The board's filter still says the old name, and ${gone}; ${RENAME_THEN_SOME.board_sub_filter(kept)}`,
  summary: () => "The board's filter stops validating, the board may later show fewer issues",
};

/** rename x a board built on a filter that names the field [E1: board 45 kept its 5 issues for 10 minutes; no board was seen empty]. Args: Jira's validation sentence. */
export const RENAME_BOARD_BY_NAME_VERDICT: OpenVerdict<[gone: string], []> = {
  effect: 'BREAKS',
  rule: 'F-01',
  consequence: (gone) => `The board's filter still says the old name, and ${gone}; the board may keep showing its issues for a while (Jira kept matching some old names for over 15 minutes, others for under a minute), then it may show none`,
  summary: () => "The board's filter stops validating, the board may later show no issues",
};

/**
 * rename x a board whose filter names the field by name only in its ORDER BY [P1, E1]. Args: Jira's sort error, quoted;
 * the filter's where-clause cf[N] row as written, or null.
 */
export const RENAME_BOARD_ORDER_ONLY_VERDICT: OpenVerdict<[sortError: string, whereById?: string | null], []> = {
  effect: 'MAY_CHANGE',
  rule: 'F-01',
  consequence: (sortError, whereById = null) => `The board's filter still sorts by the old name, and ${RENAME_SORT_LIKELY(sortError)}; its where clause ${renameWhereClause(whereById)}, so the board shows the same issues, but maybe in another order: ${UNSORTABLE_SEARCH_SHORT}`,
  summary: () => 'The board shows the same issues, maybe in another order',
};

/**
 * rename x a JQL text that names the field by name only in its ORDER BY, when its where clause also says the new name,
 * which another field already answers to (RENAME_NEW_NAME_CLASH): only the sort part, since "the same issues come
 * back" is not known there. Args: Jira's sort error, quoted; who the sentence opens on.
 */
export const RENAME_ORDER_ONLY_SORT = (sortError: string, who: string): string => `${who} still sorts by the old name, and ${RENAME_SORT_LIKELY(sortError)}`;

/**
 * rename x a JQL text that says the old name only where another custom field also answers to it (sharedNameWords):
 * not tested (no two custom fields on the test site share a name), so MAY_CHANGE. Args: who the sentence opens on, and
 * sharedNameWords(..., 'rename').
 */
export const RENAME_JQL_SHARED_VERDICT: OpenVerdict<[who: string, shared: string], [board: boolean]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-01',
  consequence: (who, shared) => `${who} still says the old name, but ${shared}`,
  summary: (board) => (board ? 'The board may show other issues: the old name is shared (not tested)' : 'The old name is shared with another field: results may change (not tested)'),
};

/**
 * rename x a JQL text that already says the new name, which another custom field answers to in JQL (one of its clause
 * names): after the rename two custom fields answer to it. How Jira binds a name two custom fields share was not
 * tested (no two custom fields on the test site share a name; a read-only probe, 21 Dec 2026), so MAY_CHANGE, F-16. Args: who the
 * sentence opens on, the name as written (unescaped), the other field ('"Customer impact" (customfield_10115)'), and
 * what may change ('what it returns', 'what the board shows').
 */
export const RENAME_NEW_NAME_CLASH: OpenVerdict<[who: string, written: string, other: string, outcome: string], [kind: 'filter' | 'board_quick_filter' | 'board_sub_filter' | 'board']> = {
  effect: 'MAY_CHANGE',
  rule: 'F-16',
  consequence: (who, written, other, outcome) => `${who} says "${written}", which today means ${other}; after the rename two custom fields answer to that name, and what Jira then matches (either field, or a validation error asking for cf[N]) was not tested, so ${outcome} may change`,
  summary: (kind) => ({
    filter: 'It says a name two fields will share: results may change (not tested)',
    board_quick_filter: 'It says a name two fields will share: matches may change (not tested)',
    board_sub_filter: 'Its JQL says a name two fields will share: the board may change (not tested)',
    board: 'Its filter says a name two fields will share: the board may change (not tested)',
  })[kind],
};

/**
 * Every change x JQL that takes another saved filter's query through a saved-filter clause (`filter = 10052`) [P2]:
 * Jira runs the included filter's query (`filter = 10053` returned 10053's issues, in 10053's own order), and strict
 * validation gave no error for `filter = N` where filter N's own JQL fails it, but only for an unknown project value
 * (filters 10000-10008); an unknown field inside an included filter, which delete and rename cause, was not tested (no
 * filter on the test site names one, and making one is a write). What an including JQL returns after a change was not tested.
 */
export const INCLUSION_ERROR_NOT_TESTED =
  "whether Jira's JQL validation of this JQL reports an unknown field inside that filter was not tested (it gave no error for \"filter = 10000\", although filter 10000's own JQL fails on an unknown project value)";

/** [P2] Closes every inclusion sentence whose included filter is affected. */
export const INCLUSION_RESULT_NOT_TESTED = 'what this JQL returns after the change was not tested';

/** [P2, E1] Said of a rename when every row the text takes names the field by cf[N]. */
export const INCLUSION_TAKES_BY_ID_ONLY = 'the rows it takes from that filter name the field by cf[N], an id a rename leaves alone';

/** [P2] The opening of an inclusion sentence: 'The filter's JQL takes the query of filter "X" (10052), which takes ...'. */
export const inclusionTakes = (who: string, head: string, inner: string | null): string =>
  `${who} takes the query of ${head}${inner === null ? '' : `, which takes ${inner}`}, so what it returns depends on what that filter returns`;

/** [P2] The summaries of the inclusion sentences (inclusions.ts inclusionConsequence), by case. */
export const INCLUSION_SUMMARY = {
  byIdOnly: 'Not affected: the filter it takes names the field by id',
  unaffected: 'Follows the filter it takes, which this change does not break',
  affected: 'Results may change: it takes the query of an affected filter (not tested)',
} as const;

/**
 * Where a removeFromFieldScheme sentence says the field goes, from `on` (' on Bug issues', or '' for every work type)
 * and whether it is located: when the projects named lose different work types, `on` names each project itself
 * (' on Bug issues in APPS and on Ask a question issues in ITS') and the sentence leaves out its own place words.
 */
const placed = (on: string, located: boolean, place: string): string => (located ? on : `${on}${place}`);

/**
 * What a removeFromFieldScheme row says of the JQL's validation: "stays valid" [E2], or, for a text whose project clause
 * names values no project the app can see answers to (jql-scope.ts unmatchedProjectValues), that its validation does
 * not change: Jira's strict validation already reports such a value unless some project answers to it (read-only on
 * the test site, 22 Dec 2026: "The value 'GONEZZ' does not exist for the field 'project'."), and the change leaves the
 * project clause alone.
 */
const validWords = (reported: readonly string[]): string => {
  if (reported.length === 0) return 'stays valid';
  const one = reported.length === 1;
  const list = one ? reported[0]! : `${reported.slice(0, -1).join(', ')} and ${reported[reported.length - 1]!}`;
  return `validates as before (its project clause also names ${list}, ${one ? 'which is not the key, id or name of' : 'none of which is the key, id or name of'} a project the app can see; Jira's validation reports such a value unless some project answers to it, and this change does not touch that clause)`;
};

/**
 * What a removeFromFieldScheme NONE row says the JQL matches, by how it uses the field (change-screen.ts jqlFieldUse)
 * [E2]: a value clause still matches the values stored in the projects of R; any other clause on the field (`F is
 * EMPTY`, a clause OR-ed with others) matches the same issues as before (E2 counted a value clause and `cf[N] is EMPTY`
 * unchanged); a text that names the field only in ORDER BY returns the same issues, and whether search still sorts by
 * the values hidden there was not tested (E2 counted issues and did not check their order). A text whose where clause
 * names the field and whose ORDER BY sorts by it too (`sorts`) says the same of its order. `far`: when which projects
 * of R the project clause covers is not known, 'as far as its project clause covers it', said after the keys.
 */
const removeFsKept = (keys: string, on: string, located: boolean, use: JqlUse, sorts = false, far = '', reported: readonly string[] = []): string => {
  const valid = validWords(reported);
  if (use === 'sortOnly') {
    return `${valid} and its where clause does not name the field, so the same issues come back; whether search still sorts them by the values hidden${placed(on, located, ` in ${keys}${far === '' ? '' : ` (${far})`}`)} was not tested`;
  }
  const where = far === '' ? keys : `${keys}, ${far}`;
  // E2 counted the issues a search returned, never their order
  const sortTail = sorts ? '; its ORDER BY sorts by the field too, and whether search still sorts the issues by the values hidden there was not tested' : '';
  return use === 'other'
    ? `${valid}, and its clauses on the field match the same issues as before in ${where}, although the field is hidden${placed(on, located, ' there')} (after a field left a project's field scheme, a value clause and an is EMPTY clause on it counted the same issues as before)${sortTail}`
    : `${valid} and still matches any values stored in ${where}, although the field is hidden${placed(on, located, ' there')}${sortTail}`;
};

/**
 * The summary of a removeFromFieldScheme NONE row, by how the JQL uses the field; `sortKeys`: the keys named, when
 * short; `sorts`: its ORDER BY sorts by the field too, and the order was not tested.
 */
const removeFsKeptSummary = (board: boolean, use: JqlUse, sortKeys: string | null, sorts = false, reported: readonly string[] = []): string => {
  // the last resorts say "issue order", never "their order": after "stored values", "their" would read as the values.
  // A board's shorter form still names its JQL ("board JQL"): the board shows what its JQL returns, so the board itself
  // never "matches" anything
  if (use === 'sortOnly') {
    const lead = board ? 'Not affected: the board shows the same issues' : 'Not affected: the same issues come back';
    return fit(...(sortKeys === null ? [] : [`${lead} (sorting in ${sortKeys} not tested)`]), `${lead} (issue order not tested)`);
  }
  if (sorts) {
    const leads = use === 'other'
      ? (board ? ["Not affected: the board's JQL matches the same issues", 'Not affected: board JQL matches the same issues'] : ['Not affected: matches the same issues'])
      : (board ? ["Not affected: the board's JQL still matches any stored values", 'Not affected: board JQL matches any stored values'] : ['Not affected: still matches any stored values']);
    return fit(...(sortKeys === null ? [] : leads.map((lead) => `${lead} (sorting in ${sortKeys} not tested)`)),
      ...leads.map((lead) => `${lead} (issue order not tested)`), 'Not affected: same matches, issue order not tested');
  }
  // a text whose project clause names a value Jira already reports does not "stay valid" (validWords)
  const valid = reported.length === 0 ? ' stays valid and' : '';
  if (use === 'other') return board ? `Not affected: the board's JQL${valid} matches the same issues` : `Not affected: the JQL${valid} matches the same issues`;
  return board ? `Not affected: the board's JQL${valid} still matches any stored values` : `Not affected: the JQL${valid} still matches any stored values`;
};

/**
 * removeFromFieldScheme x JQL while another field scheme with a live project still holds the field [E2]: strict
 * validation stays clean and counts are unchanged; issue reads omit the value. Args: the project keys of the scheme,
 * ' on Bug issues' when the change names work types ('' otherwise), whether that names each project (placed), how
 * the JQL uses the field, whether its ORDER BY sorts by the field too, and the qualifier for keys whose cover is not
 * known (removeFsKept). Summary args: how it uses the field, the keys to name for a text that sorts by the field, and
 * whether a text with a clause on the field sorts by it too.
 */
export const REMOVE_FS_JQL_VERDICT: OpenVerdict<[keys: string, on?: string, located?: boolean, use?: JqlUse, sorts?: boolean, far?: string, reported?: readonly string[]], [use?: JqlUse, sortKeys?: string | null, sorts?: boolean, reported?: readonly string[]]> = {
  effect: 'NONE',
  rule: 'F-29',
  consequence: (keys, on = '', located = false, use = 'value', sorts = false, far = '', reported = []) => `The JQL ${removeFsKept(keys, on, located, use, sorts, far, reported)}`,
  summary: (use = 'value', sortKeys = null, sorts = false, reported = []) => removeFsKeptSummary(false, use, sortKeys, sorts, reported),
};

/**
 * removeFromFieldScheme x a JQL text (or a board on one) whose project clause covers none of the projects of R [E2]: it
 * stays valid, and the projects it returns issues from keep the field, so what it returns does not change. Args:
 * whether the row is a board's, the projects it covers ('' when it covers none: a negated project clause ruled out every
 * project left), the keys of R, and the project values its texts name that no project the app can see answers to
 * (validWords: then it validates as before, not "stays valid").
 */
export const REMOVE_FS_JQL_OUTSIDE = (board: boolean, coverKeys: string, keys: string, reported: readonly string[] = []): string =>
  `${board ? 'The board shows what its JQL returns: the JQL' : 'The JQL'} ${validWords(reported)} and ${coverKeys === '' ? `does not cover ${keys}` : `covers only ${coverKeys}, not ${keys}`}, so what ${board ? 'the board shows' : 'it returns'} does not change`;

/** The summary of REMOVE_FS_JQL_OUTSIDE. */
export const REMOVE_FS_JQL_OUTSIDE_SUMMARY = (board: boolean): string =>
  (board ? 'Not affected: the board covers none of the projects that lose the field' : 'Not affected: the JQL covers none of the projects that lose the field');

/**
 * What search did with a sort key Jira does not know [P1], and what is not settled for a field in no field scheme.
 * Read-only probe, 20 Dec 2026: `ORDER BY cf[99999]`, a
 * never-existing name and the trashed cf[10053] all answered search 200 with APPS's 12 issues. The only fields in no
 * field scheme on the test site, Design (cf[10040]) and Vulnerability (cf[10041]), answer 400 "Your query couldn't be
 * processed..." on ORDER BY, but so does the same plugin's "development" field (cf[10000]), which schemes 1 and 36 hold
 * (strict parse: "Field 'cf[10000]' does not support sorting."): that 400 comes from the field type (development
 * integration fields cannot be sorted), so it does not tell what search does with an ordinary field in no scheme.
 * Strict parse of `ORDER BY cf[10040]` gave "Not able to sort using field 'cf[10040]'.", the text for a key Jira does
 * not know (a known development field gives "does not support sorting").
 */
export const UNKNOWN_SORT_SEARCH_NOT_SETTLED = 'search dropped a sort key Jira does not know and sorted by the remaining keys (seen for a trashed and a never-existing field; not settled for a field in no field scheme)';

/**
 * removeFromFieldScheme (last live scheme) x a JQL text whose where clause names the field and whose ORDER BY names it
 * too [P1, E3, P3]: validation likely reports the sort key as well (that shape was not parsed for a field
 * in no scheme; the sort error alone was, for Design cf[10040]). Args: Jira's sort error, quoted.
 */
export const REMOVE_FS_LAST_ALSO_SORTS = (sortError: string): string =>
  `its ORDER BY names the field too, and validation likely also reports ${sortError} (seen for sort keys Jira does not know, a field in no field scheme among them); ${UNKNOWN_SORT_SEARCH_NOT_SETTLED}, so the issues may come back in another order`;

/**
 * removeFromFieldScheme x JQL when S is the last field scheme with a live project that holds the field [E3, E2d: a
 * scheme no live project uses counts as no scheme after about 15 s]. Strict validation then fails by name and by
 * cf[N]; search still returned the stored values in the minutes watched. Args: Jira's validation sentence, and Jira's
 * sort error when the ORDER BY names the field too (REMOVE_FS_LAST_ALSO_SORTS).
 */
export const REMOVE_FS_JQL_LAST_VERDICT: OpenVerdict<[gone: string, sortError?: string | null], []> = {
  effect: 'BREAKS',
  rule: 'F-29',
  consequence: (gone, sortError = null) => `No other field scheme with a live project holds the field, so it becomes unknown to JQL by name and by cf[N]: ${gone}; search still returned the stored values in the minutes after, so results may look unchanged at first${sortError === null ? '' : `; ${REMOVE_FS_LAST_ALSO_SORTS(sortError)}`}`,
  summary: () => 'JQL stops validating, results may look unchanged at first',
};

/**
 * removeFromFieldScheme (last live scheme) x a filter or quick filter that names the field only in its ORDER BY [P1,
 * E3, P3]: validation reports the sort key ("Not able to sort ...", seen for Design cf[10040], in no
 * field scheme), as delete's orderOnly row does (BREAKS); the where clause does not use the field. Args: Jira's sort
 * error sentence.
 */
export const REMOVE_FS_JQL_LAST_ORDER_ONLY_VERDICT: OpenVerdict<[gone: string], []> = {
  effect: 'BREAKS',
  rule: 'F-29',
  consequence: (gone) => `No other field scheme with a live project holds the field, so JQL no longer knows it: ${gone}; the where clause does not name the field, and ${UNKNOWN_SORT_SEARCH_NOT_SETTLED}, so the issues may come back in another order`,
  summary: () => 'JQL stops validating, the same issues may come back in another order',
};

/**
 * removeFromFieldScheme x a board built on a filter that names the field (or whose sub-filter names it), while another
 * field scheme with a live project holds the field [E2]: the board shows what its filter returns, and that JQL stays
 * valid and keeps matching. Args: as REMOVE_FS_JQL_VERDICT.
 */
export const REMOVE_FS_BOARD_VERDICT: OpenVerdict<[keys: string, on?: string, located?: boolean, use?: JqlUse, sorts?: boolean, far?: string, reported?: readonly string[]], [use?: JqlUse, sortKeys?: string | null, sorts?: boolean, reported?: readonly string[]]> = {
  effect: 'NONE',
  rule: 'F-29',
  consequence: (keys, on = '', located = false, use = 'value', sorts = false, far = '', reported = []) => `The board shows what its JQL returns: the JQL ${removeFsKept(keys, on, located, use, sorts, far, reported)}`,
  summary: (use = 'value', sortKeys = null, sorts = false, reported = []) => removeFsKeptSummary(true, use, sortKeys, sorts, reported),
};

/**
 * removeFromFieldScheme x a board built on such a filter (or with such a sub-filter), when S is the last field scheme
 * with a live project that holds the field [E2d, E3]: validation fails, but search still returned the stored values in
 * the minutes watched, and what a board shows was not tested; so not BREAKS (nothing a user sees was shown to fail).
 * Args: Jira's validation sentence.
 */
export const REMOVE_FS_BOARD_LAST_VERDICT: OpenVerdict<[gone: string, sortError?: string | null], []> = {
  effect: 'MAY_CHANGE',
  rule: 'F-29',
  consequence: (gone, sortError = null) => `No other field scheme with a live project holds the field, so the board's JQL names a field unknown to JQL by name and by cf[N]: ${gone}; search still returned the stored values in the minutes after, so the board may look unchanged at first; what it shows later was not tested${sortError === null ? '' : `; ${REMOVE_FS_LAST_ALSO_SORTS(sortError)}`}`,
  summary: () => "The board's JQL stops validating, the board may look unchanged at first",
};

/**
 * removeFromFieldScheme (last live scheme) x a board whose filter (or sub-filter) names the field only in its ORDER BY
 * [P1, P3]: which issues it shows does not depend on the field; the order may change. Args: Jira's sort
 * error sentence.
 */
export const REMOVE_FS_BOARD_LAST_ORDER_ONLY_VERDICT: OpenVerdict<[gone: string], []> = {
  effect: 'MAY_CHANGE',
  rule: 'F-29',
  consequence: (gone) => `No other field scheme with a live project holds the field, so the board's JQL sorts by a field JQL no longer knows: ${gone}; which issues it shows does not depend on the field, and ${UNKNOWN_SORT_SEARCH_NOT_SETTLED}, so they may come back in another order`,
  summary: () => 'The board shows the same issues, maybe in another order',
};

/**
 * removeFromFieldScheme x JQL when whether S is the last live scheme holding the field cannot be told: a project is
 * listed on more than one field scheme, and the crawl cannot tell which one Jira uses. Args: why (that project), and
 * the last-scheme sentence it would get, lower-cased.
 */
export const REMOVE_FS_LAST_UNSURE: OpenVerdict<[why: string, last: string], [lastSummary: string]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-29',
  consequence: (why, last) => `Whether this is the last field scheme with a live project that holds the field is unknown: ${why}; if it is, ${last}`,
  summary: (lastSummary) => fit(`If this is the last scheme holding the field: ${lowerLead(lastSummary)}`, 'May stop validating, if this is the last scheme holding the field'),
};

/**
 * removeFromFieldScheme x an automation JQL condition [E2, E3]: JQL keeps matching the stored values while another
 * field scheme with a live project holds the field; after the last one it fails validation. The rule was not run.
 * Args: the component ('its condition "jira.jql.condition"'), the project keys, and Jira's validation sentence.
 */
export const REMOVE_FS_JQL_CONDITION: {
  kept: (part: string, keys: string) => string; last: (part: string, gone: string) => string; keptSummary: string; lastSummary: string;
} = {
  kept: (part, keys) => `${part} still matches any values stored in ${keys} (JQL kept matching after a scheme removal while another live scheme held the field)`,
  last: (part, gone) => `${part} names a field unknown to JQL once no field scheme with a live project holds it (${gone}); what the rule does then was not tested`,
  keptSummary: 'Not affected: its JQL still matches any stored values',
  lastSummary: 'Its JQL names a field JQL no longer knows (the rule was not run)',
};

/**
 * removeFromFieldScheme x a required-field validator [E2, E3]: with the field outside the project's scheme (held by
 * another live project's scheme, or by none), ignoreContext true and false both let the transition through without a
 * value (204 where the control gave 400). Nothing fails, but the check is gone. Args: project keys, transition quoted,
 * field name quoted, ' on Bug issues' when the change names work types, whether those words name each project, and
 * `kept`: the work types that keep the field there (keptWords): absent when the field covered every work type of
 * those projects ("on other work types"), 'on "Epic" issues' when the scheme gives it only some, '' when none keeps it.
 * A work type the field was never on never had the check [E2, E3], so the sentence never says it still requires it.
 */
export const REMOVE_FS_VALIDATOR_VERDICT: OpenVerdict<[keys: string, t: string, field: string, on?: string, located?: boolean, kept?: string], [keys: string, t: string, field: string, on?: string, located?: boolean]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-09',
  consequence: (keys, t, field, on = '', located = false, kept) => on === ''
    ? `Transition ${t} in ${keys} no longer requires ${field}: Jira skips a field the project's field scheme does not hold, whatever ignoreContext says`
    // [E2, E3] took the field out of the project's whole scheme; no experiment removed it from only some work types
    : `Transition ${t}${located ? '' : ` in ${keys}`} is expected to stop requiring ${field}${on}: Jira skipped a field the project's field scheme did not hold, whatever ignoreContext said, when the field left a project's whole field scheme (a removal from some work types was not tested); ${stillRequiresOn(kept)}`,
  summary: (keys, t, field, on = '', located = false) => (on === ''
    ? fit(...named(field, (f) => `${t} stops requiring ${f} in ${keys}`), ...named(field, (f) => `${t} stops requiring ${f}`), 'The transition stops requiring the field there')
    : fit(...named(field, (f) => `${t} may stop requiring ${f}${on}${located ? '' : ` in ${keys}`} (not tested)`),
      // the projects stay named while they fit, as the other workflow rows' summaries keep them (otherRuleSummaries)
      ...named(field, (f) => `${t} may stop requiring ${f} on some work types in ${keys} (not tested)`),
      ...named(field, (f) => `${t} may stop requiring ${f} on some work types (not tested)`),
      'The transition may stop requiring the field on some work types (not tested)')),
};

/**
 * The close of a removeFromFieldScheme validator sentence on some work types: where the validator still requires the
 * field (only the work types that keep it there: `kept`, see REMOVE_FS_VALIDATOR_VERDICT), then that which work type
 * uses which workflow was not read.
 */
function stillRequiresOn(kept: string | undefined): string {
  if (kept === '') return 'which work type uses which workflow was not read';
  return `${kept ?? 'on other work types'} it still requires it (which work type uses which workflow was not read)`;
}

/**
 * The places a removeFromFieldScheme workflow-rule summary names, most exact first, as its consequence says them: 'in
 * APPS, ITS', or with work types ' on Bug issues in APPS' (located: the words already name each project), then 'on some
 * work types in APPS'. Never a place wider than the consequence's.
 */
function otherRuleSummaries(build: (where: string) => string, keys: string, on: string, located: boolean): string[] {
  if (on === '') return [build(`in ${keys}`)];
  return [build(located ? on.trim() : `${on.trim()} in ${keys}`), build(`on some work types in ${keys}`)];
}

/**
 * removeFromFieldScheme x any other workflow rule on the field: not tested for scheme removal. The trash results [E4]
 * are named as the nearest evidence. Args: project keys, transition name quoted, ' on Bug issues' when the change
 * names work types, whether those words name each project, `tested`: whether the trash test tried this rule's own
 * type (rule-words.ts trashTestedRule: the Update field post function, the field-value condition), and `label`: the
 * rule's type in words (rule-words.ts ruleTypeLabel: "Update field", "Copy value from other field"), so that two rules
 * of one kind on one transition, whose sentences a merged transition item joins, each say which rule they are about.
 * For any other built-in type the trash result is said as what the tried type did, as delete's untestedPostFunction
 * and untestedCondition say it.
 */
export const REMOVE_FS_OTHER_RULE_VERDICTS: Record<WorkflowRuleRef['ruleKind'], OpenVerdict<[keys: string, t: string, on?: string, located?: boolean, tested?: boolean, label?: string], [t: string, keys: string, on?: string, located?: boolean]>> = {
  validator: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (keys, t, on = '', located = false, _tested = false, label) => `The field is no longer available${placed(on, located, ` in ${keys}`)}; whether the ${typed(label)}validator on transition ${t} still checks it there was not tested (a required-field validator stops checking)`,
    summary: (t, keys, on = '', located = false) => fit(...otherRuleSummaries((where) => `The validator on ${t} may stop checking the field ${where} (not tested)`, keys, on, located),
      on === '' ? 'The validator may stop checking the field where it leaves (not tested)' : 'The validator may stop checking the field on some work types (not tested)'),
  },
  postFunction: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (keys, t, on = '', located = false, tested = true, label) => `The field is no longer available${placed(on, located, ` in ${keys}`)}; what the ${typed(label)}post function on transition ${t} does there was not tested (${tested ? 'with the field in the trash, Jira refused the transition' : BUILT_IN_POST_FUNCTION_SEEN})`,
    summary: (t, keys, on = '', located = false) => fit(...otherRuleSummaries((where) => `${t} may fail ${where} once the field leaves (not tested)`, keys, on, located),
      on === '' ? 'The transition may fail where the field leaves (not tested)' : 'The transition may fail on some work types once the field leaves (not tested)'),
  },
  condition: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (keys, t, on = '', located = false, tested = true, label) => `The field is no longer available${placed(on, located, ` in ${keys}`)}; whether the ${typed(label)}condition on transition ${t} still passes there was not tested (${tested ? 'with the field in the trash, Jira stopped offering the transition' : BUILT_IN_CONDITION_SEEN})`,
    summary: (t, keys, on = '', located = false) => fit(...otherRuleSummaries((where) => `${t} may stop being offered ${where} once the field leaves (not tested)`, keys, on, located),
      on === '' ? 'The transition may stop being offered where the field leaves (not tested)' : 'The transition may stop being offered on some work types (not tested)'),
  },
};

/** A rule type's label as the words before its kind: '"Update field" ', or '' when not given. */
function typed(label: string | undefined): string {
  return label === undefined || label.trim() === '' ? '' : `"${label}" `;
}

/**
 * removeFromFieldScheme x another app's workflow rule on the field (rule-words.ts isBuiltInRule): not tested, as for
 * REMOVE_FS_OTHER_RULE_VERDICTS, and the trash results [E4] were seen only for built-in rules, so they are named as what
 * a built-in rule did. An app's validator may read a field with no value either way (an expression such as
 * `issue.customfield_N != null` refuses), so both directions are named. Args as REMOVE_FS_OTHER_RULE_VERDICTS.
 */
export const REMOVE_FS_APP_RULE_VERDICTS: Record<WorkflowRuleRef['ruleKind'], OpenVerdict<[keys: string, t: string, on?: string, located?: boolean, tested?: boolean, label?: string], [t: string, keys: string, on?: string, located?: boolean]>> = {
  validator: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (keys, t, on = '', located = false) => `The field is no longer available${placed(on, located, ` in ${keys}`)}; whether the validator on transition ${t}, another app's rule, stops checking it there, or refuses the transition because the field has no value, was not tested`,
    summary: (t, keys, on = '', located = false) => fit(...otherRuleSummaries((where) => `The validator on ${t} may stop checking the field or refuse issues ${where} (not tested)`, keys, on, located),
      `The validator on ${t} may stop checking the field or refuse issues (not tested)`,
      on === '' ? 'The validator may stop checking the field or refuse issues where it leaves (not tested)' : 'The validator may stop checking the field or refuse issues (not tested)'),
  },
  postFunction: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (keys, t, on = '', located = false) => `The field is no longer available${placed(on, located, ` in ${keys}`)}; what the post function on transition ${t}, another app's rule, does there was not tested (${BUILT_IN_POST_FUNCTION_SEEN})`,
    summary: REMOVE_FS_OTHER_RULE_VERDICTS.postFunction.summary,
  },
  condition: {
    effect: 'MAY_CHANGE',
    rule: 'F-09',
    consequence: (keys, t, on = '', located = false) => `The field is no longer available${placed(on, located, ` in ${keys}`)}; whether the condition on transition ${t}, another app's rule, still passes there was not tested (${BUILT_IN_CONDITION_SEEN})`,
    summary: REMOVE_FS_OTHER_RULE_VERDICTS.condition.summary,
  },
};

/**
 * removeFromFieldScheme x an Edit/Create issue action scoped to a project of R [E2]: REST edit and create as a user
 * were refused with 400 (and overrideScreenSecurity with 403). An automation rule was not run. Args: project keys,
 * field id, and the component ('its action "jira.issue.edit"').
 */
export const REMOVE_FS_SET_ACTION_VERDICT: OpenVerdict<[keys: string, fieldId: string, part?: string], [keys: string]> = {
  effect: 'BREAKS',
  rule: 'F-21',
  consequence: (keys, fieldId, part = 'The action') => `${part} can no longer set the field in ${keys}: Jira refuses REST edits and creates of a field the project's field scheme does not hold with ${cannotBeSetError(fieldId)}`,
  summary: (keys) => fit(`Its Edit/Create action can no longer set the field in ${keys}`, 'Its Edit/Create action can no longer set the field there'),
};

/**
 * removeFromFieldScheme on some work types x an Edit/Create issue action scoped to a project that keeps the field on
 * other work types [E2]: the action is refused only on issues of the removed work types, and the crawl does not read
 * which work types a rule acts on. Args: project keys, field id, the component, ' on Bug issues', whether those words
 * name each project, and `kept` as for REMOVE_FS_VALIDATOR_VERDICT (absent: "the other work types").
 */
export const REMOVE_FS_SET_ACTION_SOME_TYPES_VERDICT: OpenVerdict<[keys: string, fieldId: string, part: string, on: string, located?: boolean, kept?: string], [keys: string, on: string, located?: boolean]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-21',
  consequence: (keys, fieldId, part, on, located = false, kept) => `${part} can no longer set the field${placed(on, located, ` in ${keys}`)}: Jira refuses REST edits and creates of a field the project's field scheme does not hold with ${cannotBeSetError(fieldId)}; ${kept === '' ? '' : `the field stays ${kept === undefined ? 'on the other work types there' : `${kept} there`}, and `}which work types the rule acts on was not read`,
  summary: (keys, on, located = false) => fit(`Its Edit/Create action can no longer set the field${placed(on, located, ` in ${keys}`)}`, 'Its Edit/Create action can no longer set the field on some work types'),
};

/**
 * setRequiredInFieldScheme (true) x a transition whose screen holds the field. Observed (read-only, 20 Dec 2026):
 * `GET /issue/APPS-4/transitions?expand=transitions.fields` gave Start work's screen fields
 * with Severity `required: true` (scheme 36 requires it) and in ITS `required: false` (scheme 35 does not): the
 * transition screen follows the field scheme's required flag. Completing such a transition without the field was not
 * tried. Args: transition quoted, project keys, screen quoted, field quoted, and 'issues' or 'Bug or Task issues'.
 */
export const SET_REQUIRED_TRANSITION_SCREEN_VERDICT: OpenVerdict<[t: string, keys: string, screen: string, field: string, what: string], [t: string, field: string, what: string]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-26',
  consequence: (t, keys, screen, field, what) => `Transition ${t} in ${keys} shows screen ${screen}, which holds ${field}; Jira marks a field the field scheme requires as required on a transition screen (seen in the transitions metadata), so completing ${t} there is expected to ask for a value on ${what} without one (the transition itself was not run)`,
  summary: (t, field, what) => fit(
    ...named(field, (f) => `${t} is expected to ask for ${f} on ${what} without one`),
    ...named(field, (f) => `${t} is expected to ask for ${f} on some issues without one`),
    what === 'issues' ? 'The transition is expected to ask for the field on issues without one' : 'The transition is expected to ask for the field on some issues without one'),
};

/**
 * setRequiredInFieldScheme (true) x the stored values: how existing issues without a value fare [E5]: a REST edit of
 * other fields and a transition without a screen were not refused. Followed by what the projects' edit screens do.
 */
export const setRequiredDataLead = (what = 'issues'): string =>
  `Existing ${what} without a value are not blocked by an API edit of other fields or by a transition without a screen`;
export const SET_REQUIRED_DATA_LEAD = setRequiredDataLead();

/**
 * The summary of the data row SET_REQUIRED_DATA_LEAD opens: what may change for issues without a value, by what the
 * projects' screens do (change-scheme.ts editCase), never only what does not change. Args: the projects whose edit
 * screen holds the field; those where none does and no transition screen does either; those where no edit screen holds
 * it but the screen of a transition in their workflow does (completing it is expected to ask for a value, as the
 * transition's own row says); the issues that become required ('issues', or '"Bug" issues' when only some work
 * types do), so a summary never speaks of every issue when only some change; and those where no edit screen holds it
 * but a transition screen in a workflow whose projects were not read does (its screen may ask). Every shorter choice
 * that still names the projects comes before any that drops them, so a summary says where whenever it can.
 */
export const SET_REQUIRED_DATA_SUMMARY = (withScreen: string, without: string, transitionOnly = '', what = 'issues', mayVia = ''): string => {
  const typed = what !== 'issues';
  const What = `${what.charAt(0).toUpperCase()}${what.slice(1)}`;
  const some = typed ? ['some issues', 'Some issues'] as const : ['issues', 'Issues'] as const;
  // `mayVia`: projects with no edit screen holding the field, where a transition screen holding it may ask for a value
  // (its workflow's projects were not read): never "no screen asks" for them
  if (mayVia !== '') {
    if (withScreen === '' && without === '' && transitionOnly === '') {
      return fit(`${What} without a value in ${mayVia}: a transition screen may ask for one`,
        ...(typed ? [`Some issues without a value in ${mayVia}: a transition screen may ask for one`] : []),
        `${What} without a value: a transition screen may ask for one`, `${some[1]} without a value: a transition screen may ask for one`);
    }
    const lead = withScreen === '' ? 'Transition screens may ask for a value' : 'Edits or transition screens may ask for a value';
    return without === ''
      ? fit(`${lead} (not tested)`)
      : fit(`${lead} (not tested), in ${without} no screen asks for one`, `${lead} (not tested), in ${without} no screen asks`, `${lead} in some projects (not tested), no screen in others`);
  }
  if (without === '' && transitionOnly === '') {
    return fit(`Editing ${what} without a value in ${withScreen} may now ask for one (not tested)`,
      ...(typed ? [`Editing some issues without a value in ${withScreen} may now ask for one (not tested)`] : []),
      `Editing ${what} without a value may now ask for one (not tested)`, `Editing ${some[0]} without a value may now ask for one (not tested)`);
  }
  // E5 shows a REST edit setting a field on no screen; no other channel was tested, so no summary says REST is the only one
  if (withScreen === '' && transitionOnly === '') {
    return fit(`${What} without a value in ${without}: no screen asks for one, a REST edit can set it`,
      ...(typed ? [`Some issues without a value in ${without}: no screen asks for one, a REST edit can set it`] : []),
      `${What} without a value in ${without}: no screen asks for one`,
      ...(typed ? [`Some issues without a value in ${without}: no screen asks for one`] : []),
      `${What} without a value: no screen asks for one, a REST edit can set it`, `${some[1]} without a value: no screen asks for one, a REST edit can set it`);
  }
  if (withScreen === '' && without === '') {
    return fit(`${What} without a value in ${transitionOnly}: only transition screens are expected to ask for one`,
      ...(typed ? [`Some issues without a value in ${transitionOnly}: only transition screens are expected to ask`] : []),
      `${What} without a value: only transition screens are expected to ask for one`,
      `${some[1]} without a value: only transition screens are expected to ask for one`, `${some[1]} without a value: only transitions are expected to ask for one`);
  }
  const typedLead = typed ? `${What}: ` : '';
  if (transitionOnly === '') {
    return fit(`${typedLead}edits in ${withScreen} may ask for a value (not tested), in ${without} no screen asks for one`.replace(/^e/, 'E'),
      `Edits in ${withScreen} may ask for a value (not tested), in ${without} no screen asks for one`,
      'Edits may ask for a value in some projects (not tested), in others no screen asks for one');
  }
  if (without === '') {
    return fit(`${typedLead}edits in ${withScreen} may ask for a value (not tested), in ${transitionOnly} only transitions are expected to`.replace(/^e/, 'E'),
      `Edits in ${withScreen} may ask for a value (not tested), in ${transitionOnly} only transitions are expected to`,
      'Edits may ask for a value in some projects (not tested), in others only transitions are expected to');
  }
  if (withScreen === '') {
    return fit(`${typedLead}in ${transitionOnly} only transitions are expected to ask for a value, in ${without} no screen asks`.replace(/^i/, 'I'),
      `In ${transitionOnly} only transitions are expected to ask for a value, in ${without} no screen asks`,
      'Only transitions are expected to ask for a value in some projects, no screen in others');
  }
  return fit(`Edits in ${withScreen} may ask for a value (not tested), in ${transitionOnly} only transitions, in ${without} none`,
    'Edits or transitions may ask for a value in some projects (not tested), no screen in others');
};

/**
 * The crawl could not list which screens hold the field (src/crawl/screens.ts warned for /field/{id}/screens, or the
 * screens stage did not finish; SnapshotIndex.screensReadFor): no screen row of the field proves it is off a screen.
 */
export const SCREENS_NOT_LISTED = 'the crawl could not list which screens hold the field';

/** editCase (change-scheme.ts) when the field's screens were not listed: the data row's sentence and summary. */
export const SET_REQUIRED_DATA_SCREENS_UNKNOWN = {
  text: `${SCREENS_NOT_LISTED}, so whether an edit screen asks for a value is not known`,
  summary: 'Whether edits ask for a value is not known: the field\'s screens were not listed',
} as const;

/**
 * removeFromScreen when the field's screens were not listed and the snapshot has no row of it on this screen: whether
 * it is there is not known, so nothing is claimed either way.
 */
export const REMOVE_FROM_SCREEN_UNKNOWN = {
  consequence: `Not known: ${SCREENS_NOT_LISTED}, so whether it is on this screen, and what removing it changes, was not checked`,
  summary: 'Not known: the field\'s screens were not listed, so this screen was not checked',
} as const;

/**
 * setRequiredInFieldScheme (true) x a project of R whose create screens are known, when the field's screens were not
 * listed: whether a create screen shows the field is not known. Args: what is created ('issues' or 'Bug issues'), key.
 */
export const SET_REQUIRED_CREATE_SCREENS_UNKNOWN = (what: string, key: string): { consequence: string; summary: string } => ({
  consequence: `Creating ${what} in ${key} now needs a value; ${SCREENS_NOT_LISTED}, so whether the create screen shows it is not known`,
  summary: fit(`Creating ${what} in ${key} now needs a value (create screen not checked)`,
    ...(what === 'issues' ? ['Creating issues in the project now needs a value (create screen not checked)']
      : [`Creates of some work types in ${key} now need a value (create screen not checked)`, 'Creates of some work types now need a value (create screen not checked)'])),
});

/**
 * setRequiredInFieldScheme (true) x a transition with a recorded screen in a workflow of R, when the field's screens
 * were not listed: whether that screen holds the field (and so marks it required, as SET_REQUIRED_TRANSITION_SCREEN_VERDICT
 * says for one that does) is not known. Args: transition quoted, project keys, screen quoted, field quoted, and
 * 'issues' or 'Bug or Task issues'.
 */
export const SET_REQUIRED_TRANSITION_SCREEN_UNKNOWN_VERDICT: OpenVerdict<[t: string, keys: string, screen: string, field: string, what: string], [t: string, field: string]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-26',
  consequence: (t, keys, screen, field, what) => `Transition ${t} in ${keys} shows screen ${screen}; ${SCREENS_NOT_LISTED}, so whether that screen holds ${field}, and so whether completing ${t} will ask for a value on ${what} without one, is not known`,
  summary: (t, field) => fit(...named(field, (f) => `Whether ${t} will ask for ${f} is not known (screens not listed)`), 'Whether the transition will ask for the field is not known (screens not listed)'),
};

/**
 * The tail of the FS-01 / FS-02 validator rows when the field's screens were not listed and the transition has a
 * recorded screen: whether that screen marks the field required (now, or no longer) is not known. Args: the screen
 * quoted, and 'now also marks' or 'stops marking'.
 */
export const transitionScreenUnknownTail = (screen: string, marks: 'now also marks' | 'stops marking'): string =>
  `whether its screen ${screen} ${marks} the field required is not known (${SCREENS_NOT_LISTED})`;

/**
 * setRequiredInFieldScheme (false) x a project of R whose create screens are known, when the field's screens were not
 * listed: creates of the work types that stop being required no longer need a value; whether a create screen shows
 * the field is not known. Args: what is created ('issues' or 'Bug issues'), the project key.
 */
export const SET_OPTIONAL_CREATE_SCREENS_UNKNOWN = (what: string, key: string): { consequence: string; summary: string } => ({
  consequence: `Creating ${what} in ${key} no longer needs a value; ${SCREENS_NOT_LISTED}, so whether its create screens show the field, and stop marking it required, is not known`,
  summary: fit(`Creating ${what} in ${key} no longer needs a value (create screen not checked)`,
    ...(what === 'issues' ? ['Creating issues in the project no longer needs a value (create screen not checked)']
      : [`Creates of some work types in ${key} no longer need a value (create screen not checked)`, 'Creates of some work types no longer need a value (create screen not checked)'])),
});

/**
 * setRequiredInFieldScheme (true) x a request type whose form shows the field as optional (not required, not a hidden
 * preset), its work type becoming required. A request type form is not expected to make optional a field the field
 * scheme requires (not tested: no request form on the test site holds a seeded field), and E5 saw a
 * REST create without a required field refused. The form itself was not tested, so MAY_CHANGE. Args: the request type quoted, its form
 * ('portal form' or 'request form'), and the field quoted.
 */
export const SET_REQUIRED_OPTIONAL_ON_FORM_VERDICT: OpenVerdict<[rt: string, form: string, field: string], []> = {
  effect: 'MAY_CHANGE',
  rule: 'F-28',
  consequence: (rt, form, field) => `The ${form} of ${rt} shows ${field} as optional; once the field scheme requires it, the form is expected to ask for it, and requests without a value are expected to be refused (Jira refused a REST create without a required field; the request type form was not tested)`,
  summary: () => 'Its form is expected to require the field (not tested)',
};

/**
 * setRequiredInFieldScheme (false) x a request type whose form shows the field as required, its work type stopping
 * being required: whether the form required it because of the field scheme or through the request type's own
 * setting was not read, so whether it stops asking was not tested. Args: the request type quoted, its form, the field.
 */
export const SET_OPTIONAL_REQUIRED_ON_FORM_VERDICT: OpenVerdict<[rt: string, form: string, field: string], []> = {
  effect: 'MAY_CHANGE',
  rule: 'FS-02',
  consequence: (rt, form, field) => `The ${form} of ${rt} shows ${field} as required; if that comes from the field scheme, the form may stop requiring it, and if the request type sets it itself, it keeps requiring it (which one was not read, and the form was not tested)`,
  summary: () => 'Its form may stop requiring the field (not tested)',
};

/**
 * setRequiredInFieldScheme (true) x an Update field post function on the field in a workflow of R: the snapshot does
 * not keep the value it sets, and no transition was run, so MAY_CHANGE (the seeded Reopen sets Severity to empty).
 * Args: transition quoted, project keys, field quoted, what the projects' edit screens do with a missing value, and
 * the issues that become required now: 'issues' (every work type) or 'Bug or Task issues' (the others stay optional,
 * and which work type uses which workflow is not read).
 */
export const SET_REQUIRED_POST_FUNCTION_VERDICT: OpenVerdict<[t: string, keys: string, field: string, screens: string, what?: string], [t: string, field: string, what?: string]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-26',
  // the issues named as the sentence names them: 'issues', or only the work types that become required ('Bug issues')
  summary: (t, field, what = 'issues') => fit(
    ...named(field, (f) => `If the post function on ${t} clears ${f}, ${what} lack a required value`),
    ...(what === 'issues' ? [] : named(field, (f) => `If the post function on ${t} clears ${f}, some issues lack a required value`)),
    `If the post function clears the field, ${what === 'issues' ? 'issues' : 'some issues'} lack a required value`),
  consequence: (t, keys, field, screens, what = 'issues') => `Transition ${t} in ${keys} has an Update field post function on ${field} (the value it sets is not recorded, and the transition was not run): ${what === 'issues'
    ? 'if it clears the field, which the field scheme now requires, the issues it moves end up without a required value'
    : `if it clears the field, the ${what} it moves end up without a value the field scheme now requires for them (which work type uses which workflow was not read)`}; ${screens}`,
};

/**
 * setRequiredInFieldScheme (true) x a post function the crawl recorded as clearing the field (ruleSubType clearsField,
 * src/crawl/rule-scan.ts clearSubTypeOf: system:update-field with an empty value, or the older
 * ClearFieldValuePostFunction; the test site's Reopen reads back `{"field":"customfield_10114","value":"","mode":""}`). What it
 * does is known, so the sentence says it plainly; what Jira then does with an issue that lacks a now-required value
 * was not seen, and no transition was run, so MAY_CHANGE, as SET_REQUIRED_POST_FUNCTION_VERDICT. Same args.
 */
export const SET_REQUIRED_CLEARING_POST_FUNCTION_VERDICT: OpenVerdict<[t: string, keys: string, field: string, screens: string, what?: string], [t: string, field: string, what?: string]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-26',
  // the issues named as the sentence names them: 'the issues it moves', or only the work types that become required
  summary: (t, field, what = 'issues') => (what === 'issues'
    ? fit(...named(field, (f) => `The post function on ${t} clears ${f}, which the issues it moves now require`),
      ...named(field, (f) => `The post function on ${t} clears ${f}, which becomes required`),
      'A post function clears the field, which becomes required')
    : fit(...named(field, (f) => `The post function on ${t} clears ${f}, which ${what} now require`),
      ...named(field, (f) => `The post function on ${t} clears ${f}, which some issues now require`),
      'A post function clears the field, which some issues now require')),
  consequence: (t, keys, field, screens, what = 'issues') => `Transition ${t} in ${keys} has a post function that clears ${field} (it sets the field to empty; the transition was not run): ${what === 'issues'
    ? 'the field scheme now requires the field, so the issues it moves are expected to end up without a required value'
    : `the field scheme now requires the field for ${what}, so the ${what} it moves are expected to end up without a required value (which work type uses which workflow was not read)`}; ${screens}`,
};

/**
 * setRequiredInFieldScheme (true) x another post function that writes the field: Jira's "Copy value from other field"
 * with the field as its target (system:copy-value-from-other-field targetFieldKey; rule-words.ts isCopyValueRule), whose
 * value comes from another field of each issue, or another app's post function (or a built-in one of a type the app does
 * not know) that names the field, whose settings the app does not read. Either may leave the field empty, as an Update
 * field post function may (SET_REQUIRED_POST_FUNCTION_VERDICT); nothing was run, so MAY_CHANGE. Args: transition quoted,
 * project keys, field quoted, what the projects' edit screens do with a missing value, the issues that become required
 * now, and which post function: 'copy' or 'other' with its words ('another app\'s post function').
 */
export const SET_REQUIRED_WRITING_POST_FUNCTION_VERDICT: OpenVerdict<[t: string, keys: string, field: string, screens: string, what: string, how: { kind: 'copy' } | { kind: 'other'; words: string }], [t: string, field: string, what: string, copy: boolean]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-26',
  summary: (t, field, what, copy) => {
    const ifEmpty = copy ? 'copies an empty value into' : 'leaves';
    const tail = copy ? '' : ' empty';
    return fit(
      ...named(field, (f) => `If the post function on ${t} ${ifEmpty} ${f}${tail}, ${what} lack a required value`),
      ...(what === 'issues' ? [] : named(field, (f) => `If the post function on ${t} ${ifEmpty} ${f}${tail}, some issues lack a required value`)),
      `If the post function on ${t} ${copy ? 'copies an empty value' : 'leaves the field empty'}, some issues lack a required value`,
      `If a post function ${copy ? 'copies an empty value' : 'leaves the field empty'}, some issues lack a required value`);
  },
  consequence: (t, keys, field, screens, what, how) => {
    const has = how.kind === 'copy'
      ? `has a "Copy value from other field" post function that copies a value into ${field} (the value comes from another field of each issue, and the transition was not run)`
      : `has ${how.words} that names ${field} (what it writes into the field is not read, and the transition was not run)`;
    const ifEmpty = how.kind === 'copy' ? 'if the value it copies is empty' : 'if it leaves the field empty';
    return `Transition ${t} in ${keys} ${has}: ${what === 'issues'
      ? `${ifEmpty}, the issues it moves end up without a value the field scheme now requires`
      : `${ifEmpty}, the ${what} it moves end up without a value the field scheme now requires for them (which work type uses which workflow was not read)`}; ${screens}`;
  },
};

/**
 * setRequiredInFieldScheme x a workflow rule on the field that neither requires it nor writes it: a condition, a
 * validator that is not a required-field one, or a "Copy value from other field" post function that copies from it.
 * The scheme's required flag is not part of what such a rule reads, so the rule works as before; the row lists it, as
 * every other change kind does. Args: transition quoted, project keys, field quoted, the rule in words ('its "Check field
 * value" condition', "another app's validator"), 'required' or 'optional', and what the rule does with the field. The
 * sentence is one clause, so a transition item merged from two such rules (onePerObject says each "; " clause once)
 * keeps the outcome for each rule.
 */
export const SET_REQUIRED_RULE_UNCHANGED_VERDICT: {
  effect: Effect;
  consequence: (t: string, keys: string, field: string, rule: string, word: 'required' | 'optional', does: string) => string;
  summary: (t: string, kind: string) => string;
} = {
  effect: 'NONE',
  consequence: (t, keys, field, rule, word, does) => `Transition ${t} in ${keys} has ${rule} that ${does} ${field}, and making the field ${word} in the scheme does not change what that rule does`,
  summary: (t, kind) => fit(`Not affected: the ${kind} on ${t} works as before`, `Not affected: the ${kind} works as before`, 'Not affected: the rule works as before'),
};

/**
 * setRequiredInFieldScheme (false) x a post function the crawl recorded as clearing the field (the opposite change's
 * SET_REQUIRED_CLEARING_POST_FUNCTION_VERDICT): while the scheme requires the field, the issues it moves end up without
 * a required value; once the field is optional there, they no longer do. Nothing stops working, and nothing was run.
 * Args: transition quoted, project keys, field quoted, and ' on "Bug" issues (which work type ...)' when only some work
 * types stop being required ('' otherwise).
 */
export const SET_OPTIONAL_CLEARING_POST_FUNCTION_VERDICT: OpenVerdict<[t: string, keys: string, field: string, onTypes: string, who?: string, still?: { on: string; issues: string }], [t: string, field: string, some?: boolean]> = {
  effect: 'NONE',
  rule: 'FS-02',
  // `who`: the work types that stop being required ('"Bug" issues'), given only when the scheme still requires the
  // field on other work types of those projects: then only those issues stop lacking a required value. `still`: where
  // it still requires it ('on "Bug" issues there', and those issues: 'the "Bug" issues'), named whenever some other
  // work type there is optional; absent when every other work type there stays required
  consequence: (t, keys, field, onTypes, who, still) => `Transition ${t} in ${keys} has a post function that clears ${field} (it sets the field to empty; the transition was not run): the field scheme no longer requires the field there${onTypes}, so ${who === undefined
    ? 'the issues it moves no longer lack a value the scheme requires'
    : `the ${who} it moves no longer lack a value the scheme requires; ${still?.on ?? 'on the other work types there'} the scheme still requires the field, so ${still?.issues ?? 'the issues of those work types'} it moves still end up without a required value, as before`}`,
  // the scheme's setting is what changes: a required-field validator elsewhere in the workflow may still ask for a value
  summary: (t, field, some = false) => some
    ? fit(...named(field, (f) => `${t} still clears ${f}, which some work types no longer require`),
      'The transition still clears the field, which some work types no longer require')
    : fit(...named(field, (f) => `${t} still clears ${f}, which the field scheme no longer requires`),
      ...named(field, (f) => `${t} still clears ${f}, which the scheme no longer requires`),
      'The transition still clears the field, which the field scheme no longer requires'),
};

/**
 * removeFromFieldScheme x a required-field validator on a transition that also has a post function, condition or
 * other validator on the same field, another app's included (the mirror of DELETE_VALIDATOR_BESIDE_STOP and
 * DELETE_VALIDATOR_BESIDE_UNTESTED): the validator stops checking the field [E2, E3], but what the other rule does once
 * the field leaves the project's scheme was not tested (with the field in the trash, Jira refused the transition or
 * stopped offering it [E4]; an app's rules were not tried), so the sentence never says the transition goes through
 * without a value. The transition's one item opens on the other rule, whose summary it keeps. Args: as
 * REMOVE_FS_VALIDATOR_VERDICT, which other rule ('postFunction', 'condition' or 'validator'), where, whether that
 * rule is another app's, and `kept` as for REMOVE_FS_VALIDATOR_VERDICT.
 */
export const REMOVE_FS_VALIDATOR_BESIDE_RULE = (keys: string, t: string, field: string, other: 'postFunction' | 'condition' | 'validator', on = '', located = false, app = false, kept?: string): string => {
  // another app's rule is said so; a second validator is told apart from the required-field one
  const kindWord = other === 'postFunction' ? 'post function' : other === 'condition' ? 'condition' : 'other validator';
  const rule = app ? `${kindWord}, another app's rule,` : kindWord;
  const outcome = other === 'condition' ? 'whether the transition is still offered' : 'whether the transition then completes';
  return on === ''
    ? `Transition ${t} in ${keys} no longer requires ${field} through its validator (Jira skips a field the project's field scheme does not hold, whatever ignoreContext says), but what its ${rule} on the field does there was not tested, so ${outcome} is not known`
    : `Transition ${t}${located ? '' : ` in ${keys}`} is expected to stop requiring ${field}${on} through its validator (Jira skipped a field the project's field scheme did not hold when the field left a project's whole field scheme; a removal from some work types was not tested), but what its ${rule} on the field does there was not tested, so ${outcome} is not known; ${stillRequiresOn(kept)}`;
};

/**
 * setRequiredInFieldScheme (true) x a request type with no request type group (not shown on the customer portal) in a
 * project whose create screens all show the field. The request form does not show the field, so a request raised
 * through it cannot supply it and is expected to be refused (E5 saw a REST create without a required field refused; the
 * form itself was not tested), as for SET_REQUIRED_NO_GROUP_FORM_VERDICT. What is open is whether any channel (email,
 * if one is set up) raises requests through that form, which was not read; a create on the project's create screen can
 * still supply the field. So MAY_CHANGE, not BREAKS. Args: request type name quoted, Jira's refusal with what was seen
 * ("Jira refuses a create without ..."), and what the project's create screens show, naming them ('the create screen
 * of ITS ("Quillbrook incident screen") shows the field', or 'the create screens of KEY ("A", "B") all show the field').
 */
export const SET_REQUIRED_HIDDEN_FORM_VERDICT: OpenVerdict<[rt: string, refused: string, createScreens: string], []> = {
  effect: 'MAY_CHANGE',
  rule: 'F-28',
  // the form lacks the field either way: what is open is whether any channel raises requests through it (the create
  // screen is not part of that form, so it does not help a request raised there)
  summary: () => 'If a channel uses its form, its requests are expected to be refused',
  consequence: (rt, refused, createScreens) => `The request form of ${rt} does not show the field, which becomes required: ${refused}, so requests raised through that form cannot supply it and are expected to be refused (the form itself was not tested); the request type has no request type group, so customers never see that form; ${createScreens}, so a create there can still supply the field; which channels use this form (email, if one is set up) was not read`,
};

/**
 * setRequiredInFieldScheme (true) x a request type with no request type group whose form does not show the field, in a
 * project whose create screens do not all show it either. E5 saw a REST create without the field refused; the form
 * itself, and which channels use it, were not tested or read. The form lacks the field whatever the create screens
 * show (the create screen is not part of that form), so, as SET_REQUIRED_HIDDEN_FORM_VERDICT, what is open is whether
 * any channel raises requests through it: MAY_CHANGE. The create screens that lack the field are the
 * project's own BREAKS F-26 screens row, which counts that break. The sentence gives the form as the only reason a
 * request raised through it cannot supply the field, as SET_REQUIRED_HIDDEN_FORM_VERDICT does, and says what the
 * create screens show as a clause of its own. Args: request type name quoted, Jira's refusal with what was
 * seen ("Jira refuses a create without ..."), and what the project's create screens show ('the create screen of ITS
 * ("Quillbrook incident screen") does not show the field either').
 */
export const SET_REQUIRED_NO_GROUP_FORM_VERDICT: OpenVerdict<[rt: string, refused: string, createScreens: string], []> = {
  effect: 'MAY_CHANGE',
  rule: 'F-28',
  summary: () => 'If a channel uses its form, its requests are expected to be refused',
  consequence: (rt, refused, createScreens) => `The request form of ${rt} does not show the field, which becomes required: ${refused}, so requests raised through that form cannot supply it and are expected to be refused (the form itself was not tested); the request type has no request type group, so customers never see that form; ${createScreens}, as the project's create-screen row says; which channels use this form (email, if one is set up) was not read`,
};

/**
 * setRequiredInFieldScheme (true) x a request type with no request type group whose form does not show the field, in a
 * project for which the crawl recorded no create screen: whether the project's create screens show the field is not
 * known, so not BREAKS (README: what is not known is MAY_CHANGE). Args: request type name quoted, Jira's refusal with
 * what was seen ("Jira refuses a create without ..."), and the project key.
 */
export const SET_REQUIRED_NO_GROUP_UNRECORDED_VERDICT: OpenVerdict<[rt: string, refused: string, key: string, screensUnlisted?: boolean], []> = {
  effect: 'MAY_CHANGE',
  rule: 'F-28',
  // as SET_REQUIRED_HIDDEN_FORM_VERDICT: the form lacks the field whatever the create screens show, so the doubt is
  // whether a channel uses the form, not what the form can submit
  summary: () => 'If a channel uses its form, its requests are expected to be refused',
  // screensUnlisted: the project's create screens were recorded, but the field's own screens were not listed
  consequence: (rt, refused, key, screensUnlisted = false) => `The request form of ${rt} does not show the field, which becomes required: ${refused}, so requests raised through that form cannot supply it and are expected to be refused (the form itself was not tested); the request type has no request type group, so customers never see that form; ${screensUnlisted ? SCREENS_NOT_LISTED : `the crawl recorded no create screen for ${key}`}, so whether its create screens show the field was not checked; which channels use this form (email, if one is set up) was not read`,
};

/**
 * hide x a required-field validator in a project using the configuration (field-configuration sites). No experiment
 * covered hiding a field. Args: transition quoted, project keys.
 */
export const HIDE_VALIDATOR_VERDICT: OpenVerdict<[t: string, keys: string], [t: string]> = {
  effect: 'MAY_CHANGE',
  rule: 'F-09',
  summary: (t) => fit(`${t} may block: the hidden field cannot be filled (not tested)`, 'The transition may block: the hidden field cannot be filled (not tested)'),
  consequence: (t, keys) => `A required-field validator on a hidden field may block transition ${t} in ${keys}: the field cannot be filled there (not tested on a field-configuration site)`,
};
