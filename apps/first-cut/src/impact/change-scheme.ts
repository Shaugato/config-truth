// Verdicts for the two field-scheme changes (docs/field-schemes.md 4.6): taking a field out of a field scheme, or off
// some of its work types (removeFromFieldScheme), and making it required or optional there (setRequiredInFieldScheme).
// R is the live projects of the scheme, restricted to the work types the change names; "a project in R" is one whose
// field scheme is this scheme. A project listed on more than one scheme (the crawl cannot tell which one Jira uses) is
// in R of each, as "may": a row that rests only on such projects is at most MAY_CHANGE and says why (withUnsureNote).
import { numericFieldId, type AutomationRef, type FieldRec, type FieldSchemeItem, type FieldSchemeRec, type WorkflowRuleRef } from '../model/types';
import { linkFor } from './links';
import { defaultSchemeItem, intersectWorkTypes, isAvailable, requiredForWorkType, schemeLiveness, type SnapshotIndex } from './index';
import {
  andList, automationRuleSubject, automationRules, boardProjectIds, boardRowSubject, boardSubject, chainText, combineParts, componentWords, fieldSchemeSubject,
  isEditOrCreateAction, isJqlComponent, issuesSubject, jqlSources, jqlSourceSubject, listKeys, lowerFirst, onPortal, projectSubject, q, requestTypeSubject, ruleRefSubject,
  ifWorkflowUsed, ruleHitOf, unsureSchemeWords, verdict, workTypeWords, automationScopeNotLive, automationScopeUnseen, ifScopeLive, hiddenLabels, ifHiddenLive, workflowHiddenOnScheme,
  boardLocationOut, boardShownIds, transitionObjectName, transitionScreenEvidence, transitionTail, workflowProjectIds, usageUnreadWords, workflowUsageUnreadWhy,
} from './dependents';
import type { HiddenProject, PartVerdict, Subject, UsageUnknown } from './dependents';
import { editScreensHolding, issuesOfTypes, jqlFieldUse, unknownWhy, type JqlFieldUse } from './change-screen';
import { deadProjectClause, intersectCovers, jqlCoverIds, orderByNamesField, unmatchedProjectValues } from './jql-scope';
import { copiesInto, isBuiltInRule, isCopyValueRule, isUpdateFieldRule, requiresField, ruleTypeLabel, trashTestedRule } from './rule-words';
import { clearsItsField } from '../crawl/rule-scan';
import { unseenProjectsByScheme } from '../crawl/field-schemes';
import { transitionsOnScreens, workflowProjectsRead } from '../crawl/transition-screens';
import type { Area, Effect, ImpactItem } from './types';
import { FIELD_DOES_NOT_EXIST, clauseAsJiraNamesIt, jqlErrorFor, jqlFormOf } from './change-delete';
import {
  REMOVE_FS_BOARD_LAST_ORDER_ONLY_VERDICT, REMOVE_FS_BOARD_LAST_VERDICT, REMOVE_FS_BOARD_VERDICT, REMOVE_FS_JQL_CONDITION, REMOVE_FS_JQL_LAST_ORDER_ONLY_VERDICT,
  REMOVE_FS_JQL_LAST_VERDICT, REMOVE_FS_JQL_OUTSIDE, REMOVE_FS_JQL_VERDICT, REMOVE_FS_LAST_UNSURE,
  REMOVE_FS_APP_RULE_VERDICTS, REMOVE_FS_OTHER_RULE_VERDICTS, REMOVE_FS_SET_ACTION_SOME_TYPES_VERDICT, REMOVE_FS_SET_ACTION_VERDICT, REMOVE_FS_VALIDATOR_VERDICT,
  REST_CREATE_STILL_WORKS, RULE_NOT_RUN, setRequiredDataLead, SET_REQUIRED_HIDDEN_FORM_VERDICT, SET_REQUIRED_CLEARING_POST_FUNCTION_VERDICT, SET_REQUIRED_POST_FUNCTION_VERDICT, SET_REQUIRED_NO_GROUP_FORM_VERDICT,
  SET_REQUIRED_NO_GROUP_UNRECORDED_VERDICT, SET_REQUIRED_TRANSITION_SCREEN_VERDICT,
  UI_CREATE_EXPECTED_TO_FAIL, createRefused, jqlUnknownSortError, requiredFieldAnswer, requiredFieldRefusal,
  REMOVE_FS_JQL_OUTSIDE_SUMMARY, SCREEN_SCHEME_WORK_TYPES_NOT_KEPT, SET_REQUIRED_DATA_SUMMARY,
  SET_REQUIRED_CREATE_SCREENS_UNKNOWN, SET_REQUIRED_DATA_SCREENS_UNKNOWN, SET_OPTIONAL_CREATE_SCREENS_UNKNOWN, SET_OPTIONAL_REQUIRED_ON_FORM_VERDICT,
  SET_REQUIRED_OPTIONAL_ON_FORM_VERDICT, SET_REQUIRED_TRANSITION_SCREEN_UNKNOWN_VERDICT, transitionScreenUnknownTail,
  SET_OPTIONAL_CLEARING_POST_FUNCTION_VERDICT, REMOVE_FS_VALIDATOR_BESIDE_RULE, FORM_LOSES_FIELD_VERDICT, formHoldOf,
  SET_REQUIRED_RULE_UNCHANGED_VERDICT, SET_REQUIRED_WRITING_POST_FUNCTION_VERDICT,
} from './verdicts';
import { fit, keyList, lowerLead, named } from './summary';
import { onDeadProjects } from './dead-projects';
import type { JqlFieldRef } from '../model/types';

type WorkTypes = string[] | 'all';

/** A transition that shows a screen: from the workflow's own list (`fromList`), or from a rule recorded on it. */
interface TransitionShowing {
  workflowId: string;
  workflowName: string;
  transitionId: string;
  transitionName: string;
  toStatusName: string | null;
  screenId: string | null;
  fromList: boolean;
}

/**
 * Every transition that shows a screen, by `workflowId/transitionId`: each workflow record lists them
 * (src/crawl/transition-screens.ts); a snapshot stored before those lists were kept has a transition's screen only on
 * its workflow rules (any rule, on any field, gives it).
 */
function transitionsWithScreens(ix: SnapshotIndex): Map<string, TransitionShowing> {
  const listed = transitionsOnScreens(ix.snapshot.workflows);
  const out = new Map<string, TransitionShowing>();
  if (listed !== null) {
    for (const t of listed) {
      const key = `${t.workflowId}/${t.transitionId}`;
      if (t.screenId !== null && !out.has(key)) out.set(key, { ...t, fromList: true });
    }
    return out;
  }
  for (const ref of ix.snapshot.workflowRuleRefs) {
    const key = `${ref.workflowId}/${ref.transitionId}`;
    if (ref.transitionScreenId !== null && !out.has(key)) {
      out.set(key, {
        workflowId: ref.workflowId, workflowName: ref.workflowName, transitionId: ref.transitionId, transitionName: ref.transitionName,
        toStatusName: ref.toStatusName, screenId: ref.transitionScreenId, fromList: false,
      });
    }
  }
  return out;
}

/**
 * A Create issue action read from an automation export (docs/field-schemes.md 4.5). The import does not record these
 * yet; when a later import adds `createActions` to the snapshot, setRequiredInFieldScheme uses them (rule F-27).
 */
export interface CreateIssueAction {
  ruleId: string;
  ruleName: string;
  /** empty = global */
  projectIds: string[];
  /** empty = any */
  issueTypeIds: string[];
  setFieldIds: string[];
}

export function createActionsOf(ix: SnapshotIndex): CreateIssueAction[] | null {
  const raw = (ix.snapshot.automation as { createActions?: unknown } | null)?.createActions;
  return Array.isArray(raw) ? (raw as CreateIssueAction[]) : null;
}

/** One project of R: the work types of the change that apply there. */
interface Reach {
  projectId: string;
  key: string;
  workTypeIds: WorkTypes;
  /** listed on more than one field scheme: it may use another one */
  unsure: boolean;
}

interface Scope {
  scheme: FieldSchemeRec;
  item: FieldSchemeItem;
  holds: boolean;
  /** the change's work types, absent = every work type */
  asked: WorkTypes;
  /** asked ∩ the work types the scheme gives the field */
  affected: WorkTypes;
  /** the projects of R */
  reach: Reach[];
  /** ' for "Bug" and "Task" issues' when the change names work types, else '' */
  forTypes: string;
}

function scopeOf(ix: SnapshotIndex, field: FieldRec, scheme: FieldSchemeRec, workTypeIds: readonly string[] | undefined): Scope {
  const holds = scheme.fieldIds.includes(field.id);
  const item = ix.schemeItem(scheme.id, field.id) ?? defaultSchemeItem(scheme.id, field.id);
  const asked: WorkTypes = workTypeIds === undefined || workTypeIds.length === 0 ? 'all' : [...new Set(workTypeIds)];
  const affected = intersectWorkTypes(asked, item.workTypeIds.length > 0 ? item.workTypeIds : 'all');
  const reach: Reach[] = [];
  for (const projectId of new Set(scheme.projectIds)) {
    const project = ix.projectsById.get(projectId);
    if (!project) continue;
    // a scheme-wide change stays 'all'; a change on some work types keeps those the project offers
    const offered = affected === 'all' ? null : ix.projectWorkTypes(projectId);
    const here = intersectWorkTypes(affected, offered ?? 'all');
    if (here !== 'all' && here.length === 0) continue;
    reach.push({ projectId, key: project.key, workTypeIds: here, unsure: ix.unsureScheme(projectId) });
  }
  const forTypes = asked === 'all' ? '' : ` for ${issuesOfTypes(ix, affected === 'all' ? asked : affected)}`;
  // by key, so sentences, rows and links list the projects alike whatever order Jira lists the scheme's projects in
  reach.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  return { scheme, item, holds, asked, affected, reach, forTypes };
}

/**
 * The keys of these projects for a sentence or "what": at most SENTENCE_KEY_MAX, then "and N more projects" (keyList),
 * so a default field scheme with hundreds of projects does not make every row a wall of keys. A row's projectKeys, its
 * link and its JQL keep every key (jqlKeysOf).
 */
function keysOf(reach: readonly Reach[]): string {
  return keyList(reach.map((r) => r.key));
}

/** Every key of these projects, for a JQL text (a link, the live count): never shortened. */
function jqlKeysOf(reach: readonly Reach[]): string {
  return reach.map((r) => r.key).join(', ');
}

/**
 * The scheme row's subject: when the change reaches only some work types (it names some, or the scheme gives the field
 * only some), its projects are those of R (the scheme's projects that have one of them), as the data row names them, so a
 * project the change does not touch is not listed; none when no project has them. A scheme-wide change on a field the
 * scheme holds on every work type lists the scheme's projects.
 */
function schemeRowSubject(ix: SnapshotIndex, scope: Scope, field: FieldRec): Subject {
  const subject = fieldSchemeSubject(ix, scope.scheme, field);
  return scope.affected === 'all' ? subject : { ...subject, projectKeys: scope.reach.map((r) => r.key) };
}

/**
 * Why no project of R: no live project uses S, or none of those using it has the affected work types ('none of the
 * projects using "S" (ITS) has the affected work types'). When a live project the app cannot see uses S (or may), it
 * is only no project the app can see.
 */
function nobodyWords(ix: SnapshotIndex, scheme: FieldSchemeRec): string {
  const live = [...new Set(scheme.projectIds)].filter((p) => ix.projectsById.has(p));
  return live.length === 0
    ? (unseenWords(ix, scheme) === null ? 'no live project uses the scheme' : 'no project the app can see uses the scheme')
    : `none of the projects using ${q(scheme.name)} (${keyList(ix.projectKeys(live))}) has the affected work types`;
}

/**
 * A project the app cannot see that uses S, or may (SnapshotIndex.unseenSchemeUse; the fieldSchemes stage lists it under
 * Not covered): the words that follow nobodyWords, or null when there is none. Jira lists such a project on the scheme
 * as not deleted, but the crawl's warning says it may be archived, so it is never called live.
 */
function unseenWords(ix: SnapshotIndex, scheme: FieldSchemeRec): string | null {
  const { use, why } = ix.unseenSchemeUse(scheme.id);
  if (use === 'none') return null;
  if (why === 'warned') return 'a project the app cannot see uses it (see Not covered)';
  if (why === 'listed') return 'a project the app cannot see is listed on it and on another field scheme, so it may use it (see Not covered)';
  return 'the fieldSchemes stage did not keep all its warnings, so a project the app cannot see may use it';
}

/**
 * Why whether S is the last field scheme with a live project that holds the field is not known, from every source, joined
 * with '; ': projects the app can see that are listed on more than one field scheme (unsureSchemeWords); when no project
 * the app can see uses S, a project it cannot see that uses S, or may (it may be archived, and whether an archived
 * project's scheme keeps a field known was not tested); another scheme holding the field that a project the app cannot
 * see may use (warned under several schemes, or warnings the fieldSchemes stage did not keep).
 */
function lastDoubtWords(ix: SnapshotIndex, field: FieldRec, scheme: FieldSchemeRec, unsureIds: readonly string[], ownUnseen: boolean): string {
  const S = q(scheme.name);
  const out: string[] = [];
  if (unsureIds.length > 0) out.push(unsureSchemeWords(ix, unsureIds));
  const own = ownUnseen ? ix.unseenSchemeUse(scheme.id).why : null;
  const others = ix.fieldSchemesOf(field.id).filter((s) => s.id !== scheme.id && schemeLiveness(ix, s) === 'maybe' && ix.unseenSchemeUse(s.id).use === 'maybe');
  const otherDropped = others.some((s) => ix.unseenSchemeUse(s.id).why === 'dropped');
  if (own === 'warned') out.push(`no project the app can see uses ${S}, but a project it cannot see does (see Not covered), and whether that project is live (it may be archived) is not known`);
  if (own === 'listed') out.push(`no project the app can see uses ${S}, but a project it cannot see is listed on it and on another field scheme, so it may use it (see Not covered), and whether that project is live (it may be archived) is not known`);
  if (own === 'dropped') {
    out.push(`no project the app can see uses ${S}, but the fieldSchemes stage did not keep all its warnings, so a project the app cannot see may use ${otherDropped ? 'it or another field scheme that holds the field' : 'it'}`);
  }
  for (const s of others.filter((x) => ix.unseenSchemeUse(x.id).why === 'listed')) {
    out.push(`a project the app cannot see is listed on field scheme ${q(s.name)}, which holds the field, and on another one, so it may use ${q(s.name)} (see Not covered)`);
  }
  if (otherDropped && own !== 'dropped') {
    out.push('the fieldSchemes stage did not keep all its warnings, so a project the app cannot see may use another field scheme that holds the field');
  }
  return out.length > 0 ? out.join('; ') : 'the crawl cannot tell which field scheme some projects use';
}

/** The summary end of a scheme row whose change reaches no project the app can see, while one it cannot see may use S. */
const UNSEEN_SUMMARY_END = ', its effect on projects the app cannot see is not known';

/**
 * The summary of a removal's scheme row when no project the app can see loses the field: the field leaves the scheme,
 * or, when the change names work types and leaves the field on others of S, leaves it only for those (forTypes: ' for
 * "Bug" issues', '' for the whole scheme); then nothing else changes, or its effect on projects the app cannot see is
 * not known (unseen).
 */
export function leavesSchemeSummary(forTypes: string, unseen: boolean): string {
  const end = unseen ? UNSEEN_SUMMARY_END : ', nothing else changes';
  if (forTypes === '') return `The field leaves the scheme${end}`;
  return fit(`The field leaves the scheme${forTypes}${end}`, ...(unseen ? [`The field leaves${forTypes}, unknown effect on projects the app cannot see`] : []),
    `The field leaves the scheme for some work types${end}`,
    unseen ? 'The field leaves for some work types, unknown effect on projects the app cannot see' : 'The field leaves the scheme for some work types, nothing else changes');
}

/** The scheme row when the scheme is not in the snapshot. */
function unknownScheme(schemeId: string): ImpactItem {
  return verdict('fieldSchemes', 'NONE', 'F-10', {
    objectKind: 'fieldScheme', objectId: schemeId, objectName: `field scheme ${schemeId}`, projectKeys: [],
    what: `Field scheme ${schemeId} is not in the snapshot`, link: null, evidence: null,
  }, 'Nothing can be said about this scheme: the crawl did not record it', 'Unknown: the crawl did not record this field scheme');
}

/** A NONE scheme row that ends the report: the change does nothing, or Jira does not allow it. */
function stop(ix: SnapshotIndex, field: FieldRec, scope: Scope, rule: string, consequence: string, summary: string): ImpactItem[] {
  return [verdict('fieldSchemes', 'NONE', rule, fieldSchemeSubject(ix, scope.scheme, field), consequence, summary)];
}

/** The areas whose rows rest on which projects are in R (the JQL rows rest on whether S is the last live scheme). */
const R_AREAS: ReadonlySet<Area> = new Set(['data', 'screens', 'workflows', 'portal', 'automation', 'fieldSchemes']);

/** The scheme row of setRequiredInFieldScheme: what becomes required or optional in the scheme itself. */
function isSchemeSettingRow(item: ImpactItem): boolean {
  return item.area === 'fieldSchemes' && item.objectKind === 'fieldScheme' && (item.rule === 'FS-01' || item.rule === 'FS-02');
}

/**
 * A row that names projects of R listed on more than one field scheme says so; when those are the only projects of R
 * it names, it holds only if they use this scheme, so BREAKS becomes MAY_CHANGE. JQL rows and board rows on a filter
 * are left alone (they follow whether S is the last live scheme); a board's estimation and rank rows (F-13) are not.
 */
function withUnsureNote(ix: SnapshotIndex, items: readonly ImpactItem[], reach: readonly Reach[], schemeName: string, fieldName: string): ImpactItem[] {
  const unsure = new Map(reach.filter((r) => r.unsure).map((r) => [r.key, r.projectId]));
  if (unsure.size === 0) return [...items];
  const inR = new Set(reach.map((r) => r.key));
  const workTypeNames = (ix.snapshot.workTypes ?? []).map((w) => w.name);
  return items.map((item) => {
    if (!R_AREAS.has(item.area) && !(item.area === 'boards' && item.rule === 'F-13')) return item;
    const hit = item.projectKeys.filter((k) => inR.has(k));
    const doubtful = hit.filter((k) => unsure.has(k));
    if (doubtful.length === 0) return item;
    const only = doubtful.length === hit.length;
    // the summary forms match the row's own words (fit drops any that run long); the consequence names at most
    // SENTENCE_KEY_MAX keys
    const keys = doubtful.join(', ');
    const shortKeys = keyList(doubtful);
    const uses = doubtful.length === 1 ? 'uses' : 'use';
    const why = unsureSchemeWords(ix, doubtful.map((k) => unsure.get(k)!));
    // the setRequiredInFieldScheme scheme row says what happens to the scheme itself, which holds whichever scheme the
    // projects use: only what it means for them is conditional, and its summary stays as it is
    if (isSchemeSettingRow(item)) {
      return { ...item, consequence: `${item.consequence}; ${why}, so what this means for ${shortKeys} holds only if ${doubtful.length === 1 ? 'it uses' : 'they use'} ${schemeName}` };
    }
    const note = `${why}, so this holds there only if ${doubtful.length === 1 ? 'it uses' : 'they use'} ${schemeName}`;
    // when it rests only on such projects, the summary is said as holding only if they use this scheme
    const effect = only && item.effect === 'BREAKS' ? 'MAY_CHANGE' : item.effect;
    const summary = only ? unsureSummary(item.summary, item.effect, effect, keys, uses, fieldName, workTypeNames, keptNames(ix, item))
      : mixedUnsureSummary(item.summary, [item.projectKeys, hit], doubtful);
    return { ...item, effect, consequence: `${item.consequence}; ${note}`, summary };
  });
}

/**
 * The summary of a row that names projects known to use the scheme and projects listed on more than one field scheme
 * (doubtful), whose consequence says it holds for the doubtful ones only if they use this scheme: the summary never
 * states the outcome for them without that condition. Its list of projects (any of `lists`, as written or as keyList
 * shortens it) keeps the others and says the doubtful ones with the condition ('Start work stops requiring Severity in
 * APPS (ITS: if it uses this scheme)'), or 'and maybe ITS', or leaves them out; a summary that names no doubtful project
 * stays as it is.
 */
export function mixedUnsureSummary(summary: string, lists: readonly (readonly string[])[], doubtful: readonly string[]): string {
  const doubt = new Set(doubtful);
  const names = (s: string): boolean => doubtful.some((k) => new RegExp(`(^|[^A-Z0-9_])${escapeRe(k)}($|[^A-Z0-9_])`).test(s));
  if (!names(summary)) return summary;
  const d = keyList(doubtful);
  const cond = `if ${doubtful.length === 1 ? 'it uses' : 'they use'} this scheme`;
  const forms: string[] = [];
  for (const list of lists) {
    const sure = list.filter((k) => !doubt.has(k));
    if (sure.length === 0 || sure.length === list.length) continue;
    for (const written of new Set([list.join(', '), keyList(list)])) {
      if (!summary.includes(` in ${written}`)) continue;
      const kept = keyList(sure);
      forms.push(summary.replace(` in ${written}`, ` in ${kept} (${d}: ${cond})`), summary.replace(` in ${written}`, ` in ${kept} and maybe ${d}`),
        summary.replace(` in ${written}`, ` in ${kept}`));
    }
  }
  return fit(...forms.filter((f) => !names(f.replace(` (${d}: ${cond})`, '').replace(` and maybe ${d}`, ''))),
    `${summary} (${d}: ${cond})`, 'Holds in the projects known to use this scheme, not certain in the others');
}

/** The names a row's summary may name besides the field: the transition's (a workflow row), and the object's own. */
function keptNames(ix: SnapshotIndex, item: ImpactItem): string[] {
  const transition = item.objectKind === 'transition'
    ? ix.snapshot.workflowRuleRefs.find((r) => `${r.workflowId}/${r.transitionId}` === item.objectId)?.transitionName
    : undefined;
  return [...(transition === undefined ? [] : [transition]), item.objectName];
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The summary with its last ' on <work types> issues' phrase said as ' on some work types'; null when it has none. A
 * phrase of work types is a list of quoted names (workTypeWords: '"Bug", "Task" and "Story"', joined by ', ', ' and ' or
 * ' or '), so a name that holds "or" ('"Submit a request or incident"') is one name. With the snapshot's work-type names,
 * each quoted name must be one of them (or a bare id, as workTypeName gives for an unknown work type).
 */
export function shortenWorkTypes(summary: string, workTypeNames?: readonly string[]): string | null {
  const names = [...new Set(workTypeNames ?? [])].filter((n) => n.trim() !== '').sort((a, b) => b.length - a.length).map(escapeRe);
  const one = names.length > 0 ? `"(?:${[...names, '\\d+'].join('|')})"` : '"[^"]+"';
  const re = new RegExp(` on ${one}(?:(?:, | or | and )${one})* issues\\b`, 'g');
  const found = [...summary.matchAll(re)];
  const last = found[found.length - 1];
  if (last === undefined || last.index === undefined) return null;
  return `${summary.slice(0, last.index)} on some work types${summary.slice(last.index + last[0].length)}`;
}

/**
 * The summary with the field's own mention said as "the field"; null when it has no such mention, or when which mention
 * is the field's own cannot be told: a mention inside a kept name (the transition's: "Confirm Customer impact and
 * severity") is not the field's, and more than one mention outside them is left alone.
 */
export function swapFieldName(summary: string, fieldName: string, keep: readonly string[] = []): string | null {
  if (fieldName.length === 0) return null;
  const spans: Array<[number, number]> = [];
  for (const k of new Set(keep)) {
    if (k.length <= fieldName.length && k !== fieldName) continue;
    for (let i = summary.indexOf(k); i >= 0; i = summary.indexOf(k, i + 1)) spans.push([i, i + k.length]);
  }
  const own: number[] = [];
  for (let i = summary.indexOf(fieldName); i >= 0; i = summary.indexOf(fieldName, i + 1)) {
    const end = i + fieldName.length;
    if (!spans.some(([a, b]) => a <= i && end <= b)) own.push(i);
  }
  if (own.length !== 1) return null;
  const at = own[0]!;
  return `${summary.slice(0, at)}the field${summary.slice(at + fieldName.length)}`;
}

/**
 * The summary of a row that holds only if its projects (keys) use this scheme, chosen by the row's final effect, so a
 * NONE or COSMETIC row never reads "May change" and a MAY_CHANGE row keeps its outcome while it can: the summary with
 * the condition added (its own "in <keys>" dropped, and the field's name as "the field", to make it fit), then forms
 * that keep the effect's own words. A NONE row holds whichever scheme the project uses (the change does nothing there
 * otherwise), so its "Not affected" summary stays; a COSMETIC row is a visible change only if they use this scheme.
 */
export function unsureSummary(summary: string, before: Effect, effect: Effect, keys: string, uses: string, fieldName: string, workTypeNames?: readonly string[], keepNames?: readonly string[]): string {
  const cond = `if ${keys} ${uses} this scheme`;
  const forms = new Set<string>([summary]);
  // the keys are said in the condition: ' in ITS' can go from the outcome
  for (const f of [...forms]) if (f.split(` in ${keys}`).length === 2) forms.add(f.replace(` in ${keys}`, ''));
  // the field's name as "the field", as named() words it: only the field's own mention, never one inside the
  // transition's (or another kept) name, nor inside a project key
  for (const f of [...forms]) {
    const swapped = swapFieldName(f, fieldName, [...(keepNames ?? []), ...keys.split(', ')]);
    if (swapped !== null) forms.add(swapped.startsWith('the field') ? `T${swapped.slice(1)}` : swapped);
  }
  // a closing ", which ..." clause says why, not what happens: it can go before the outcome does
  for (const f of [...forms]) if (/, which [^,]*$/.test(f)) forms.add(f.replace(/, which [^,]*$/, ''));
  // 'on Ask a question issues' as 'on some work types', the engine's own short form for named work types: only a phrase
  // of work-type names (workTypeWords: 'Bug, Task or Story'), never one that opens at an earlier 'on <transition>'
  for (const f of [...forms]) {
    const short = shortenWorkTypes(f, workTypeNames);
    if (short !== null) forms.add(short);
  }
  const withCond = [...forms].map((f) => `${f}, ${cond}`);
  if (effect === 'NONE') {
    return fit(...withCond, ...(/^Not affected\b/.test(summary) ? [summary] : []),
      `Nothing stops working, whichever field scheme ${keys} ${uses}`, 'Nothing stops working, whichever field scheme the project uses');
  }
  if (effect === 'COSMETIC') {
    return fit(...withCond, `A visible change ${cond}, nothing stops working`, 'A visible change if the project uses this scheme, nothing stops working');
  }
  // MAY_CHANGE: a MAY_CHANGE row's own summary already says what may change, and keeps holding as a possibility; one
  // that said what breaks (a row demoted from BREAKS) is said as what may change
  const kept = before === 'MAY_CHANGE' ? [...forms] : [...forms].map((f) => `May change: ${lowerLead(f)}`);
  return fit(...withCond, ...kept, `May change: holds only if ${keys} ${uses} this field scheme`, 'May change: holds only if the project uses this field scheme');
}

/**
 * Whether removing the field from S for these work types takes it off every work type it has in every live project
 * of S: then the report treats the change as removing it from S (an empty restrictedToWorkTypes means every work type).
 * True for a change naming no work type.
 */
export function removesFromWholeScheme(ix: SnapshotIndex, fieldId: string, schemeId: string, workTypeIds?: readonly string[]): boolean {
  if (workTypeIds === undefined || workTypeIds.length === 0) return true;
  const scheme = ix.fieldSchemesById.get(schemeId);
  if (!scheme) return false;
  const live = scheme.projectIds.filter((p) => ix.projectsById.has(p));
  return live.length > 0 && live.every((p) => {
    const before = ix.fieldWorkTypesUnder(scheme, fieldId, p);
    const list = before === 'all' ? ix.projectWorkTypes(p) : before;
    return list !== null && list.every((w) => workTypeIds.includes(w));
  });
}

/**
 * Whether the change reaches some live project of S on only some of the work types that project offers: the change
 * names work types the project has others besides, or the scheme gives the field only some work types (its
 * restrictedToWorkTypes), so the change reaches only the workflows of those work types, which the crawl cannot tell
 * apart (text.ts WORKFLOW_WORK_TYPES_LINE). A project whose work types are not known counts when the change or the
 * scheme names work types. True also for a removal that leaves the field on no work type of S, when the scheme gave it
 * only some. For setRequiredInFieldScheme (`required` given), a work type the scheme already sets the asked way does
 * not change, so only the work types whose required flag changes count: making the field required while it is already
 * required for "Task" reaches the other work types only, and making it optional while it is required only for "Task"
 * reaches "Task" only.
 */
export function reachesSomeWorkTypes(ix: SnapshotIndex, fieldId: string, schemeId: string, workTypeIds?: readonly string[], required?: boolean): boolean {
  const scheme = ix.fieldSchemesById.get(schemeId);
  if (!scheme || !scheme.fieldIds.includes(fieldId)) return false;
  const asked = workTypeIds === undefined || workTypeIds.length === 0 ? null : new Set(workTypeIds);
  const item = required === undefined ? null : ix.schemeItem(schemeId, fieldId) ?? defaultSchemeItem(schemeId, fieldId);
  return [...new Set(scheme.projectIds)].filter((p) => ix.projectsById.has(p)).some((p) => {
    const held = ix.fieldWorkTypesUnder(scheme, fieldId, p);
    const offered = ix.projectWorkTypes(p);
    if (offered === null) return asked !== null || held !== 'all';
    const reached = offered.filter((w) => (held === 'all' || held.includes(w)) && (asked === null || asked.has(w))
      && (item === null || requiredForWorkType(item, w) !== required));
    return reached.length > 0 && reached.length < offered.length;
  });
}

/**
 * Work types per project in words: 'on "Epic" issues' when every project listed has the same ones, else located: 'on
 * "Epic" issues in APPS and on "Story" issues in ITS' (`located` true). Projects with none are left out; '' when none
 * has any.
 */
function typesPerProject(ix: SnapshotIndex, per: ReadonlyArray<{ key: string; types: readonly string[] }>): { on: string; located: boolean; types: string[] } {
  const groups = new Map<string, { keys: string[]; types: string[] }>();
  for (const { key, types } of per) {
    if (types.length === 0) continue;
    const sorted = [...new Set(types)].sort();
    const sig = sorted.join(',');
    const g = groups.get(sig) ?? { keys: [], types: [...new Set(types)] };
    g.keys.push(key);
    groups.set(sig, g);
  }
  const all = [...groups.values()];
  if (all.length === 0) return { on: '', located: false, types: [] };
  if (all.length === 1) return { on: `on ${issuesOfTypes(ix, all[0]!.types)}`, located: false, types: all[0]!.types };
  return {
    on: all.map((g) => `on ${issuesOfTypes(ix, g.types)} in ${keyList(g.keys)}`).join(' and '),
    located: true,
    types: [...new Set(all.flatMap((g) => g.types))],
  };
}

const NOT_ON_ASKED_TYPES_SUMMARY = 'Not affected: in this scheme the field is not on those work types';

function notOnAskedTypes(ix: SnapshotIndex, scope: Scope): string | null {
  if (scope.affected !== 'all' && scope.affected.length === 0) {
    return `Nothing changes: in ${q(scope.scheme.name)} the field is only on ${issuesOfTypes(ix, scope.item.workTypeIds)}`;
  }
  return null;
}

/**
 * The projects a workflow lists that the app cannot see and that the fieldSchemes stage warned use S, when no project
 * the change reaches that the app can see uses the workflow (hit) and its projects were read: Jira lists them on S as
 * not deleted, so the change reaches them if they are live, and the rule's row is said as holding if one is
 * (ifHiddenLive). Their work types are not known.
 */
function hiddenOnS(ix: SnapshotIndex, workflowId: string, schemeId: string, hit: readonly string[], unread: unknown): HiddenProject[] {
  return hit.length === 0 && unread === false ? workflowHiddenOnScheme(ix, workflowId, schemeId) : [];
}

export function removeFromFieldSchemeItems(ix: SnapshotIndex, field: FieldRec, schemeId: string, workTypeIds?: readonly string[]): ImpactItem[] {
  const scheme = ix.fieldSchemesById.get(schemeId);
  if (!scheme) return [unknownScheme(schemeId)];
  const scope = scopeOf(ix, field, scheme, workTypeIds);
  const S = q(scheme.name);
  if (!scope.holds) return stop(ix, field, scope, 'F-10', `Nothing changes: the field is not in ${S}`, 'Not affected: the field is not in this field scheme');
  if (!scope.item.canRemove) return stop(ix, field, scope, 'F-10', 'Jira does not allow removing this field from the scheme', 'Not allowed: Jira does not let this field leave the scheme');
  const off = notOnAskedTypes(ix, scope);
  if (off !== null) return stop(ix, field, scope, 'F-10', off, NOT_ON_ASKED_TYPES_SUMMARY);

  const items: ImpactItem[] = [];
  // the live projects listed on S (one also listed on another scheme may use that one: Reach.unsure)
  const live = [...new Set(scheme.projectIds)].filter((p) => ix.projectsById.has(p));
  // work types named, but every live project of S has the field only on those: the field is left on no work type of S,
  // which is taking it out of S (an empty restrictedToWorkTypes means every work type, so "none" is no work-type list)
  const asked = scope.asked;
  const leftOnNone = asked !== 'all' && removesFromWholeScheme(ix, field.id, scheme.id, asked);
  const whole = asked === 'all' || leftOnNone;
  // a change that leaves the field on no work type of S is a whole removal: every row words it as one (no "on <W> issues")
  const reach: Reach[] = whole ? scope.reach.map((r) => ({ ...r, workTypeIds: 'all' as const })) : scope.reach;
  // "last" means the last scheme with a live project: a scheme no live project uses counts as no scheme (E2d). A
  // project listed on several schemes leaves it unknown (lastUnsure) when it decides the answer
  const others = ix.fieldSchemesOf(field.id).filter((s) => s.id !== scheme.id).map((s) => schemeLiveness(ix, s));
  // no project of R the app can see, but one it cannot see uses S (or may): if that project is live, S may be the last
  // live scheme holding the field, and every JQL text naming it then stops validating (E2d, E3); it may be archived,
  // and an archived project's scheme was not tested, so the JQL rows are at most MAY_CHANGE (REMOVE_FS_LAST_UNSURE)
  const ownUnseen = reach.length === 0 && asked === 'all' && unseenWords(ix, scheme) !== null;
  const lastPossible = whole && (reach.length > 0 || ownUnseen) && !others.includes('certain');
  const lastScheme = lastPossible && !others.includes('maybe') && reach.some((r) => !r.unsure);
  const lastUnsure = lastPossible && !lastScheme;
  const unsureWhy = lastDoubtWords(ix, field, scheme, [
    ...reach.filter((r) => r.unsure).map((r) => r.projectId),
    ...ix.fieldSchemesOf(field.id).filter((s) => s.id !== scheme.id).flatMap((s) => s.projectIds).filter((p) => ix.projectsById.has(p) && ix.unsureScheme(p)),
  ], ownUnseen);
  const keys = keysOf(reach);
  const allTypes = leftOnNone
    ? `; these are all the work types the field has in ${S}, so it is left on none there, and the report treats the change as removing the field from the scheme (in Jira's field scheme API an empty work-type list means every work type)`
    : '';
  const last = lastScheme ? `; ${S} is the last field scheme with a live project that holds it, so it is then available in no company-managed project` : '';
  // no project of R: either no live project uses S, or none of those using it offers the affected work types
  const nobody = nobodyWords(ix, scheme);
  // the work types each project loses, in words: 'on Bug issues in APPS and on Ask a question issues in ITS' (a project's
  // own work types, not every work type the change names: W comes from the union of the scheme's projects' work types)
  const typedIn = (rs: readonly Reach[], on = 'on '): string => {
    const groups = new Map<string, Reach[]>();
    for (const r of rs) {
      const sig = r.workTypeIds === 'all' ? 'all' : [...r.workTypeIds].sort().join(',');
      groups.set(sig, [...(groups.get(sig) ?? []), r]);
    }
    return [...groups.values()].map((g) => {
      const types = g[0]!.workTypeIds;
      return `${types === 'all' ? '' : `${on}${issuesOfTypes(ix, types)} `}in ${keysOf(g)}`;
    }).join(' and ');
  };
  const availableWords = asked === 'all' ? `in ${keys}` : typedIn(scope.reach);
  // a change that leaves the field on no work type of S is a whole removal: the summary says so, as every other row does
  // (the sentence names the work types and then says these are all the field has there)
  const availableSummaryWords = whole ? `in ${keys}` : availableWords;
  // no project of R the app can see, but one it cannot see uses S (or may): what the change does there is not known
  const unseen = reach.length === 0 ? unseenWords(ix, scheme) : null;
  items.push(verdict('fieldSchemes', unseen === null ? 'COSMETIC' : 'MAY_CHANGE', 'F-10', schemeRowSubject(ix, scope, field), reach.length === 0
    ? (unseen === null
      ? `The field leaves ${S}${scope.forTypes}; ${nobody}, so nothing else changes${last}`
      : `The field leaves ${S}${scope.forTypes}; ${nobody}, but ${unseen}, so what ${lastUnsure ? 'changes in that project' : 'else changes'} is not known`)
    : `The field leaves ${S}${scope.forTypes}; it is no longer available ${availableWords}${allTypes}${last}`,
    reach.length === 0 ? leavesSchemeSummary(whole ? '' : scope.forTypes, unseen !== null)
      : fit(`The field is no longer available ${availableSummaryWords}`, whole ? 'The field is no longer available in the projects using this scheme' : 'The field is no longer available on the chosen work types')));
  // no project of R the app can see: nothing else changes, unless S may be the last live scheme holding the field
  // (ownUnseen), when the JQL and board rows follow
  if (reach.length === 0 && !lastUnsure) return items;
  const inR = new Set(reach.map((r) => r.projectId));
  const reachOf = (projectId: string): Reach | undefined => reach.find((r) => r.projectId === projectId);
  // on a change naming work types, a project of R keeps the field on its other work types (null: its work types are unknown)
  const keepsOther = (r: Reach): boolean | null => {
    if (whole || r.workTypeIds === 'all') return false;
    const before = ix.fieldWorkTypesUnder(scheme, field.id, r.projectId);
    const list = before === 'all' ? ix.projectWorkTypes(r.projectId) : before;
    if (list === null) return null;
    const removed = new Set(r.workTypeIds);
    return list.some((w) => !removed.has(w));
  };
  const keeping = new Set(reach.filter((r) => keepsOther(r) !== false).map((r) => r.projectId));
  /**
   * When some of the projects keep the field on other work types: ' on Bug issues' when every project named loses the
   * same work types (each project's own: reach's workTypeIds), else, located, ' on Bug issues in APPS and on Ask a
   * question issues in ITS' (the sentence then leaves out its own "in <keys>"). '' when none keeps the field.
   */
  const onWords = (projectIds: readonly string[]): { on: string; located: boolean } => {
    if (!projectIds.some((p) => keeping.has(p))) return { on: '', located: false };
    const named = reach.filter((r) => projectIds.includes(r.projectId));
    const sigs = new Set(named.map((r) => (r.workTypeIds === 'all' ? 'all' : [...r.workTypeIds].sort().join(','))));
    if (sigs.size === 1 && !sigs.has('all')) return { on: ` on ${issuesOfTypes(ix, named[0]!.workTypeIds as string[])}`, located: false };
    return { on: ` ${typedIn(named)}`, located: true };
  };
  const onFor = (projectIds: readonly string[]): string => onWords(projectIds).on;
  /**
   * The work types that keep the field in these projects, for a sentence that says what still holds there (the
   * validator still requires it, the field stays): undefined when the field is on every work type of such a project
   * (the sentence says "other work types"); 'on "Epic" issues', or located per project, when the scheme gives it only
   * some, so a work type the field was never on is never said to keep it; '' when none keeps it.
   */
  const keptOf = (projectIds: readonly string[]): { on: string; located: boolean } | undefined => {
    const per: Array<{ key: string; types: string[] }> = [];
    for (const p of projectIds) {
      const r = reachOf(p);
      if (!r || r.workTypeIds === 'all') continue;
      const before = ix.fieldWorkTypesUnder(scheme, field.id, p);
      if (before === 'all') return undefined;
      const offered = ix.projectWorkTypes(p);
      const removed = new Set(r.workTypeIds);
      per.push({ key: r.key, types: before.filter((w) => !removed.has(w) && (offered === null || offered.includes(w))) });
    }
    return typesPerProject(ix, per);
  };
  const keptWords = (projectIds: readonly string[]): string | undefined => keptOf(projectIds)?.on;
  // the same for a project of S the app cannot see: its work types are not known, so the scheme item's restriction
  const hiddenKept: string | undefined = whole || scope.item.workTypeIds.length === 0 ? undefined
    : typesPerProject(ix, [{ key: '', types: scope.item.workTypeIds.filter((w) => !asked.includes(w)) }]).on;
  /** 'Bug issues in APPS' / 'Bug issues in APPS and Ask a question issues in ITS', or the keys when none keeps the field */
  const leaves = (projectIds: readonly string[]): string => {
    if (onFor(projectIds) === '') return keyList(ix.projectKeys(projectIds));
    return typedIn(reach.filter((r) => projectIds.includes(r.projectId)), '');
  };

  // one data item for the field's values, as delete gives: the values are one object, whatever work types each project
  // loses, so the headline counts them once; where projects lose different work types the sentence, the subject and the
  // link name each project's own ('on "Task" and "Story" issues in PAPI and on "Task" issues in PDASH')
  const byTypes = new Map<string, Reach[]>();
  for (const r of reach) {
    const sig = r.workTypeIds === 'all' ? 'all' : [...r.workTypeIds].sort().join(',');
    byTypes.set(sig, [...(byTypes.get(sig) ?? []), r]);
  }
  if (reach.length > 0) {
    const groups = [...byTypes.values()];
    const where = keysOf(reach);
    const valuesIn = typedIn(reach);
    const typed = groups.every((g) => g[0]!.workTypeIds !== 'all');
    // the row opens the issues there that hold a value now (on the work types that lose the field)
    const n = numericFieldId(field.id);
    const scopeOfGroup = (g: readonly Reach[]): string => {
      const types = g[0]!.workTypeIds;
      return `project in (${jqlKeysOf(g)})${types === 'all' ? '' : ` AND issuetype in (${[...types].join(', ')})`}`;
    };
    const held = n === null ? null
      : groups.length === 1 ? `${scopeOfGroup(groups[0]!)} AND cf[${n}] is not EMPTY`
        : `(${groups.map((g) => `(${scopeOfGroup(g)})`).join(' OR ')}) AND cf[${n}] is not EMPTY`;
    // the work type is the noun when the change names some: '"Bug" issues in APPS may hold values in "Severity"'
    const whose = groups.map((g) => `${g[0]!.workTypeIds === 'all' ? 'issues' : issuesOfTypes(ix, g[0]!.workTypeIds)} in ${keysOf(g)}`).join(' and ');
    const subject = issuesSubject(ix, field, reach.map((r) => r.projectId), `${whose.charAt(0).toUpperCase()}${whose.slice(1)} may hold values in ${q(field.name)}`);
    items.push(verdict('data', 'BREAKS', 'F-11',
      held === null ? subject : { ...subject, link: linkFor({ kind: 'issues', jql: held }) },
      // [E2] issue reads, edit and create leave the field out, while JQL still matches the stored values
      `Values ${valuesIn} stay stored but no longer show or edit there (JQL still matches them) until the field is added back to ${S}; adding it back brings every value back`,
      // every shorter form keeps the outcome (the values no longer show or edit) and drops "stay stored" instead
      fit(`Values ${valuesIn} stay stored but no longer show or edit until the field is added back`,
        `Values ${valuesIn} no longer show or edit until the field is added back`,
        ...(typed
          ? [`Values on some work types in ${where} no longer show or edit until the field is added back`, 'Values on some work types no longer show or edit until the field is added back']
          : ['Values stay stored but no longer show or edit until the field is added back']))));
  }

  for (const r of reach) {
    const project = ix.projectsById.get(r.projectId);
    if (!project) continue;
    const chains = ix.screenUsesOf(field.id).flatMap((u) => ix.screenChains(u.screenId).filter((c) => c.projectId === r.projectId));
    if (chains.length === 0) continue;
    const screens = [...new Set(chains.map((c) => q(c.screen?.name ?? c.screenId)))];
    const names = screens.join(', ');
    const forTypes = onFor([r.projectId]) === '' || r.workTypeIds === 'all' ? '' : ` for ${issuesOfTypes(ix, r.workTypeIds)}`;
    items.push(verdict('screens', 'COSMETIC', 'F-10',
      projectSubject(project, `Project ${r.key} reaches ${screens.length === 1 ? 'screen' : 'screens'} ${names}, which hold${screens.length === 1 ? 's' : ''} ${q(field.name)}`, chains.map((c) => chainText(c, ix)).join('; ')),
      `Users in ${r.key} no longer see the field on ${names}${forTypes}, although the screen${screens.length === 1 ? ' still lists' : 's still list'} it`,
      fit(`Users in ${r.key} no longer see the field${forTypes}`,
        forTypes === '' ? 'Users in the project no longer see the field on its screens' : `Users in ${r.key} no longer see the field on some work types`,
        'Users in the project no longer see the field on some work types')));
  }

  // while another scheme with a live project holds the field, JQL stays valid and keeps matching (E2); after the last, it is unknown (E3)
  // a sub-filter's item is the board, and each board built on a filter here gets its own item: a board follows the board
  // verdicts (search still returned the values, so a board is MAY_CHANGE at most)
  // while the field stays known, a NONE row names only the projects of R its JQL can return issues from (its project
  // clause, or where the field is available when it names no project and can match only issues holding a value: an
  // `is EMPTY` clause matches anywhere, jqlCoverIds); "the projects ... it covers" when that is unknown
  const filterCover = (filterId: string | null): string[] | null => {
    const filter = filterId === null ? undefined : ix.filtersById.get(filterId);
    if (!filter) return null;
    return jqlCoverIds(ix, filter.jql, field);
  };
  const boardCover = (boardId: string, ownJql: string | null): string[] | null => {
    const board = ix.boardsById.get(boardId);
    if (!board) return null;
    const covers = [filterCover(board.filterId)];
    if (board.subFilterJql !== null && board.subFilterJql.trim() !== '') covers.push(jqlCoverIds(ix, board.subFilterJql, field));
    if (ownJql !== null) covers.push(jqlCoverIds(ix, ownJql, field));
    return intersectCovers(covers);
  };
  const sourceCover = (source: ReturnType<typeof jqlSources>[number]): string[] | null => {
    if (source.sourceKind === 'filter') return filterCover(source.sourceId);
    if (source.sourceKind === 'board_sub_filter') return boardCover(source.sourceId, null);
    const quick = ix.boardsById.get(source.sourceId)?.quickFilters.find((f) => f.id === source.subId);
    return boardCover(source.sourceId, quick?.jql ?? null);
  };
  // the JQL texts AND-ed for a source (a quick filter or sub-filter runs with its board's filter and sub-filter), for
  // how they use the field (jqlFieldUse: a value clause, an EMPTY or OR-ed clause, or only ORDER BY)
  const boardTexts = (boardId: string, ownJql: string | null): (string | null | undefined)[] => {
    const board = ix.boardsById.get(boardId);
    if (!board) return [];
    const filter = board.filterId === null ? undefined : ix.filtersById.get(board.filterId);
    return [filter?.jql, board.subFilterJql, ownJql];
  };
  const sourceTexts = (source: ReturnType<typeof jqlSources>[number]): (string | null | undefined)[] => {
    if (source.sourceKind === 'filter') return [ix.filtersById.get(source.sourceId)?.jql];
    if (source.sourceKind === 'board_sub_filter') return boardTexts(source.sourceId, null);
    return boardTexts(source.sourceId, ix.boardsById.get(source.sourceId)?.quickFilters.find((f) => f.id === source.subId)?.jql ?? null);
  };
  /** The NONE row's sentence and the projects of R it names. */
  // `sorts`: a text with a clause on the field whose ORDER BY sorts by it too; E2 counted issues, not their order, so the
  // row says the order was not tested, as for a text that names the field only in ORDER BY
  // `texts`: the JQL texts the row runs; a project value in them that no project the app can see answers to is one Jira's
  // validation already reports, so the row does not say the JQL stays valid (verdicts.ts validWords)
  const keptRow = (cover: string[] | null, board: boolean, use: JqlFieldUse, sorts: boolean, texts: readonly (string | null | undefined)[]): { text: string; summary: string; hit: string[] } => {
    const open = board ? REMOVE_FS_BOARD_VERDICT : REMOVE_FS_JQL_VERDICT;
    // a text whose project limit names only such values is said as holding only if they are live (onDeadProjects), and
    // then it does stay valid: those rows keep "stays valid"
    const dead = texts.some((t) => t !== null && t !== undefined && t.trim() !== '' && deadProjectClause(ix, t) !== null);
    const reported = dead ? [] : [...new Map(texts.flatMap((t) => unmatchedProjectValues(ix, t)).map((v) => [v.toLowerCase(), v])).values()];
    if (cover === null) {
      // which projects of R the clause covers is not known: R's keys, as far as the clause covers them
      const w = onWords([...inR]);
      return { text: open.consequence(keys, w.on, w.located, use, sorts, `as far as its project clause covers ${reach.length === 1 ? 'it' : 'them'}`, reported), summary: open.summary(use, null, sorts, reported), hit: [] };
    }
    const coverSet = new Set(cover);
    const hit = reach.map((r) => r.projectId).filter((p) => coverSet.has(p));
    if (hit.length === 0) return { text: REMOVE_FS_JQL_OUTSIDE(board, cover.length === 0 ? '' : keyList(ix.projectKeys(cover)), keys, reported), summary: REMOVE_FS_JQL_OUTSIDE_SUMMARY(board), hit };
    const w = onWords(hit);
    const hitKeys = keyList(ix.projectKeys(hit));
    return { text: open.consequence(hitKeys, w.on, w.located, use, sorts, '', reported), summary: open.summary(use, hitKeys, sorts, reported), hit };
  };
  const sortsBy = (texts: readonly (string | null | undefined)[]): boolean =>
    texts.some((t) => t !== null && t !== undefined && orderByNamesField(ix, t, field));
  const withKeys = (subject: Subject, hit: readonly string[]): Subject => ({ ...subject, projectKeys: [...new Set([...subject.projectKeys, ...ix.projectKeys(hit)])] });
  // after the last live scheme: Jira's validation error for the where clause, and the sort error too when the ORDER BY
  // names the field as well; a text that names it only in its ORDER BY gets its own sentence (the where clause does
  // not use the field)
  type Row = { effect: ImpactItem['effect']; rule: string; text: string; summary: string };
  const lastRow = (how: NonNullable<ReturnType<typeof jqlFormOf>>, refs: readonly JqlFieldRef[], board: boolean): Row => {
    if (how.form === 'orderOnly') {
      const open = board ? REMOVE_FS_BOARD_LAST_ORDER_ONLY_VERDICT : REMOVE_FS_JQL_LAST_ORDER_ONLY_VERDICT;
      return { effect: open.effect, rule: open.rule, text: open.consequence(jqlErrorFor(how.ref)), summary: open.summary() };
    }
    const sortRef = refs.find((r) => r.place === 'orderBy');
    const sortError = sortRef === undefined ? null : jqlUnknownSortError(clauseAsJiraNamesIt(sortRef.asWritten));
    const open = board ? REMOVE_FS_BOARD_LAST_VERDICT : REMOVE_FS_JQL_LAST_VERDICT;
    return { effect: open.effect, rule: open.rule, text: open.consequence(jqlErrorFor(how.ref), sortError), summary: open.summary() };
  };
  /** The last-scheme row, or, when whether S is the last cannot be told, that row as a MAY_CHANGE "if it is" */
  const lastOrUnsure = (row: Row): Row => lastUnsure
    ? { effect: REMOVE_FS_LAST_UNSURE.effect, rule: REMOVE_FS_LAST_UNSURE.rule, text: REMOVE_FS_LAST_UNSURE.consequence(unsureWhy, lowerFirst(row.text)), summary: REMOVE_FS_LAST_UNSURE.summary(row.summary) }
    : row;
  const filterRefs = new Map<string, { how: NonNullable<ReturnType<typeof jqlFormOf>>; refs: JqlFieldRef[] }>();
  for (const source of jqlSources(ix.jqlRefsOf(field.id))) {
    const subject = jqlSourceSubject(ix, source, field);
    const how = jqlFormOf(source.refs);
    if (!subject || !how) continue;
    if (source.sourceKind === 'filter') filterRefs.set(source.sourceId, { how, refs: source.refs });
    const sub = source.sourceKind === 'board_sub_filter';
    if (lastScheme || lastUnsure) {
      const row = lastOrUnsure(lastRow(how, source.refs, sub));
      items.push(onDeadProjects(ix, verdict('jql', row.effect, row.rule, subject, row.text, row.summary)));
    } else {
      const open = sub ? REMOVE_FS_BOARD_VERDICT : REMOVE_FS_JQL_VERDICT;
      const row = keptRow(sourceCover(source), sub, jqlFieldUse(ix, field, sourceTexts(source)), sortsBy(sourceTexts(source)), sourceTexts(source));
      items.push(onDeadProjects(ix, verdict('jql', open.effect, open.rule, withKeys(subject, row.hit), row.text, row.summary)));
    }
  }
  for (const board of ix.snapshot.boards) {
    const named = board.filterId === null ? undefined : filterRefs.get(board.filterId);
    if (!named || board.filterId === null) continue;
    const filter = ix.filtersById.get(board.filterId);
    const subject = boardSubject(ix, board, `Board ${q(board.name)} is built on filter ${q(filter?.name ?? board.filterId)}, which names ${q(field.name)}`, filter?.jql ?? null, field);
    if (lastScheme || lastUnsure) {
      const row = lastOrUnsure(lastRow(named.how, named.refs, true));
      items.push(onDeadProjects(ix, verdict('boards', row.effect, row.rule, subject, row.text, row.summary)));
      continue;
    }
    const row = keptRow(boardCover(board.id, null), true, jqlFieldUse(ix, field, boardTexts(board.id, null)), sortsBy(boardTexts(board.id, null)), boardTexts(board.id, null));
    items.push(onDeadProjects(ix, verdict('boards', REMOVE_FS_BOARD_VERDICT.effect, REMOVE_FS_BOARD_VERDICT.rule, withKeys(subject, row.hit), row.text, row.summary)));
  }

  // a board estimates (or ranks) in its location project: it breaks when the field leaves every work type there; where
  // the location keeps the field, only the issues it shows from projects of R lose their estimates (which those are
  // was not read); a board with no location project follows the projects it shows. The projects it shows are its
  // location and Jira's board list less any its filter or sub-filter rules out (`project != PAPI`), and less its
  // location when they name other projects only (boardShownIds), so a row never says it estimates issues from a
  // project it cannot show
  for (const board of ix.snapshot.boards) {
    if (board.estimationFieldId !== field.id && board.rankFieldId !== field.id) continue;
    // the projects it shows issues from: without its location when its filter or sub-filter rules it out or does not
    // name it (boardShownIds); each row names only the projects it is about (boardRowSubject)
    const shownIds = boardShownIds(ix, board);
    const hit = shownIds.filter((p) => inR.has(p));
    const location = board.projectId;
    const locationInR = location !== null && inR.has(location);
    const locationOut = boardLocationOut(ix, board);
    if (hit.length === 0) {
      // its filter or sub-filter rules out or does not name its own location, a project of R: it shows no issue from
      // there, but the location loses the field (unless it keeps it on other work types), and what Jira does with such
      // a board was not tested
      if (location === null || !locationInR || shownIds.includes(location) || keeping.has(location) || locationOut === null) continue;
      const loc = ix.projectKey(location);
      // what the projects it shows (none in R) have: only those where the field is available keep it; the others never
      // had it (or, when S is the last scheme holding it, none has it), so the sentence names who keeps it
      const shownRecorded = shownIds.filter((p) => ix.projectsById.has(p));
      const keepers = shownRecorded.filter((p) => isAvailable(ix.availabilityIn(field.id, p)) === true);
      const unsure = shownRecorded.filter((p) => isAvailable(ix.availabilityIn(field.id, p)) === 'unknown');
      const kk = keyList(ix.projectKeys(keepers));
      const uk = keyList(ix.projectKeys(unsure));
      const shownHas = keepers.length === shownRecorded.length && keepers.length > 0
        ? 'and the projects whose issues it shows keep the field'
        : keepers.length > 0 && unsure.length === 0
          ? `and the field stays in ${kk}, the only ${keepers.length === 1 ? 'project' : 'projects'} it shows that ${keepers.length === 1 ? 'has' : 'have'} it`
          : keepers.length > 0
            ? `and the field stays in ${kk}; whether it is available in ${uk}, whose issues the board also shows, is unknown (${unknownWhy(ix, unsure, field.id)})`
            : unsure.length > 0
              ? `and whether the field is available in ${uk}, whose issues it shows, is unknown (${unknownWhy(ix, unsure, field.id)}); no other project it shows has it`
              : 'and none of the projects whose issues it shows has the field';
      for (const [use, id] of [['estimates with', board.estimationFieldId], ['ranks issues with', board.rankFieldId]] as const) {
        if (id !== field.id) continue;
        const what = use === 'estimates with' ? 'estimates' : 'ranking';
        const subject = boardRowSubject(ix, board, `Board ${q(board.name)} ${use} ${q(field.name)} and is located in ${loc}`, `${use === 'estimates with' ? 'estimationFieldId' : 'rankFieldId'}=${field.id}`, [location]);
        items.push(verdict('boards', 'MAY_CHANGE', 'F-13', subject,
          `${q(field.name)} leaves ${leaves([location])}, where the board is located; ${locationOut}, so it shows no issue from there, ${shownHas}; what Jira does with a board whose location lacks the field it ${use === 'estimates with' ? 'estimates with' : 'ranks with'} was not tested`,
          fit(`The board's location ${loc} loses the field, its effect on ${what} was not tested`, `The board's location loses the field, its effect on ${what} was not tested`)));
      }
      continue;
    }
    const where = keyList(ix.projectKeys(hit));
    // the board breaks only where the field leaves every work type; where it stays on others, only some issues lose it
    const partly = location !== null && locationInR && shownIds.includes(location) ? keeping.has(location) : onFor(hit) !== '';
    for (const [use, id] of [['estimates with', board.estimationFieldId], ['ranks issues with', board.rankFieldId]] as const) {
      if (id !== field.id) continue;
      const subject = boardRowSubject(ix, board, `Board ${q(board.name)} ${use} ${q(field.name)}`, `${use === 'estimates with' ? 'estimationFieldId' : 'rankFieldId'}=${field.id}`, hit);
      const what = use === 'estimates with' ? 'estimates' : 'ranking';
      if (location !== null && !locationInR) {
        const loc = ix.projectKey(location);
        const there = isAvailable(ix.availabilityIn(field.id, location));
        const keeps = there === true ? `the field stays in ${loc}, where the board is located`
          : there === 'unknown' ? `the board is located in ${loc}, where whether the field is available is unknown`
            : `the board is located in ${loc}, which does not have the field`;
        items.push(verdict('boards', 'MAY_CHANGE', 'F-13', subject,
          `${q(field.name)} leaves ${leaves(hit)}, so the board's ${what} of issues from ${where} may stop; ${keeps} (which issues the board shows from ${where} was not read)`,
          fit(`The board's ${what} of issues from ${where} may stop`, `The board's ${what} of issues from those projects may stop`)));
        continue;
      }
      // the board also shows projects where the field stays available, or may: their issues keep their estimates, so
      // only those from R may lose them (what Jira does with a board whose location lacks the field was not tested).
      // A project may keep the field when its availability is unknown (outside R), or when it is a project of R listed
      // on another field scheme that holds the field (it may use that one; withUnsureNote says why), counted only
      // while the row also names a project of R known to use S
      const shown = shownIds;
      const keptSure = partly ? [] : shown.filter((p) => !inR.has(p) && isAvailable(ix.availabilityIn(field.id, p)) === true);
      const keptUnknown = partly ? [] : shown.filter((p) => !inR.has(p) && isAvailable(ix.availabilityIn(field.id, p)) === 'unknown');
      const otherSchemeHolds = (p: string): boolean => ix.schemesListing(p).some((sc) => {
        if (sc.id === scheme.id || !sc.fieldIds.includes(field.id)) return false;
        const types = ix.fieldWorkTypesUnder(sc, field.id, p);
        return types === 'all' || types.length > 0;
      });
      const unsureInR = hit.filter((p) => reachOf(p)?.unsure === true);
      const keptUnsure = partly || unsureInR.length === hit.length ? [] : unsureInR.filter(otherSchemeHolds);
      if (keptSure.length + keptUnknown.length + keptUnsure.length > 0) {
        const leaving = hit.filter((p) => !keptUnsure.includes(p));
        // the location is in R here (or there is none): it lacks the field afterwards, or, when it is a project of R that
        // may use another field scheme holding the field (keptUnsure), it lacks it if it uses S; either way what Jira does
        // with such a board was not tested
        const locKey = location === null ? '' : ix.projectKey(location);
        const at = location === null ? ''
          : keptUnsure.includes(location)
            ? `; the board is located in ${locKey}; if ${locKey} uses ${S}, the location lacks the field, and what Jira does with a board whose location lacks the field was not tested`
            : keptSure.includes(location) || keptUnknown.includes(location) ? ''
              : `; the board is located in ${locKey}, and what Jira does with a board whose location lacks the field was not tested`;
        const keys = (ids: readonly string[]): string => keyList(ix.projectKeys(ids));
        const why = [
          ...(keptSure.length > 0 ? [`the field stays in ${keys(keptSure)}, whose issues the board can also show`] : []),
          ...(keptUnknown.length > 0 ? [`whether the field is available in ${keys(keptUnknown)}, whose issues the board can also show, is unknown (${unknownWhy(ix, keptUnknown, field.id)})`] : []),
          ...(keptUnsure.length > 0 ? [`${keys(keptUnsure)} may use another field scheme that holds the field, and then keeps it`] : []),
        ];
        items.push(verdict('boards', 'MAY_CHANGE', 'F-13', subject,
          `${q(field.name)} leaves ${leaves(leaving)}, so the board's ${what} of issues from ${where} may stop; ${why.join('; ')}${at}`,
          fit(`The board's ${what} of issues from ${where} may stop`, `The board's ${what} of issues from those projects may stop`)));
        continue;
      }
      // where the field stays: on the work types that keep it (keptWords: only those the scheme gives it, so a work type
      // it was never on is not said to keep it), or "the other work types" when it was on every one
      const keptOn = partly ? keptOf(hit) : undefined;
      const stays = keptOn === undefined ? ' but stays on the other work types there'
        : keptOn.on === '' ? '' : ` but stays ${keptOn.on}${keptOn.located ? '' : ' there'}`;
      items.push(partly
        ? verdict('boards', 'MAY_CHANGE', 'F-13', subject,
          `${q(field.name)} leaves ${leaves(hit)}${stays}, so the board's ${what} of ${onWords(hit).located ? 'those issues' : onFor(hit).replace(/^ on /, '')} may stop (which work types the board shows was not read)`,
          `The board's ${what} of the issues that lose the field may stop`)
        // every project it shows loses the field or never had it there. E2: the values stay stored and JQL still matches
        // them, but issue reads no longer return them, and edit, create and REST writes refuse the field, so estimates
        // can no longer be entered or seen on the board's issues; what its estimation statistic (or ranking) does with
        // the hidden values was not tested, so the row says only that it is expected to stop
        : verdict('boards', 'BREAKS', 'F-13', subject,
          use === 'estimates with'
            ? `${q(field.name)} leaves ${leaves(hit)}, so no project whose issues the board shows has the field afterwards: estimates can no longer be entered or seen on its issues (issue views, edit and create drop the field there), and its estimation statistic, sprint commitment and velocity figures are expected to stop; the values stay stored and JQL still matches them, but what a board's estimates do with such hidden values was not tested`
            : `${q(field.name)} leaves ${leaves(hit)}, so no project whose issues the board shows has the field afterwards: its values are no longer returned on those issues and an issue edit cannot set them, so the board's ranking is expected to stop; the values stay stored and JQL still matches them, but what a board's ranking does with such hidden values was not tested`,
          use === 'estimates with'
            ? fit(`Estimates can no longer be entered or seen on the board's issues: ${where} loses the field`, "Estimates can no longer be entered or seen on the board's issues")
            : fit(`The board's ranking is expected to stop: ${where} loses the field`, "The board's ranking is expected to stop: its projects lose the field")));
    }
  }

  // a transition whose post function (or condition) on the field sits beside its required-field validator: what that
  // rule does once the field leaves was not tested, so the validator's row never says the transition goes through
  // without a value (REMOVE_FS_VALIDATOR_BESIDE_RULE). Its post function and condition rows come first, so the
  // transition's one item opens on what may stop it (onePerObject keeps that order among equals)
  // another app's validator whose key says "required" gets the app rows: Jira skipping the field was seen only for
  // built-in required-field validators [E2, E3] (rule-words.ts isBuiltInRule)
  const builtInRequired = (ref: WorkflowRuleRef): boolean => requiresField(ref) && isBuiltInRule(ref);
  const ruleRefs = ix.ruleRefsOf(field.id);
  // any other rule on the transition counts: a post function or condition, built-in or another app's, and a validator
  // that is not a built-in required-field one (another app's validator may refuse an issue with no value); the most
  // telling one is kept: a post function, then a condition, then a validator, another app's before a built-in one
  const besideRank = (b: { kind: WorkflowRuleRef['ruleKind']; app: boolean }): number =>
    (b.kind === 'postFunction' ? 0 : b.kind === 'condition' ? 2 : 4) + (b.app ? 0 : 1);
  const besides = new Map<string, { kind: WorkflowRuleRef['ruleKind']; app: boolean }>();
  for (const ref of ruleRefs) {
    if (builtInRequired(ref)) continue;
    const key = `${ref.workflowId}/${ref.transitionId}`;
    const next = { kind: ref.ruleKind, app: !isBuiltInRule(ref) };
    const had = besides.get(key);
    if (had === undefined || besideRank(next) < besideRank(had)) besides.set(key, next);
  }
  const transitionOrder = [...new Set(ruleRefs.map((r) => `${r.workflowId}/${r.transitionId}`))];
  const rank = (ref: WorkflowRuleRef): number => transitionOrder.indexOf(`${ref.workflowId}/${ref.transitionId}`) * 2
    + (builtInRequired(ref) ? 1 : 0);
  // the work types a project of S the app cannot see loses, in words: its work types are not known, so the change's own
  // (none for a change that takes the field out of S)
  const hiddenOn = whole ? '' : ` on ${issuesOfTypes(ix, scope.affected === 'all' ? asked : scope.affected)}`;
  for (const ref of [...ruleRefs].sort((a, b) => rank(a) - rank(b))) {
    // which projects use the workflow could not be read: the row is said as holding if a project of R uses it
    const { hit, unread } = ruleHitOf(ix, ref.workflowId, inR);
    // no project of R the app can see uses the workflow, but one it cannot see that uses S does: said as holding if it is
    // live. With no project of R the app can see, the scheme row says what changes for such a project is not known
    const hidden = reach.length > 0 ? hiddenOnS(ix, ref.workflowId, scheme.id, hit, unread) : [];
    if (hit.length === 0 && hidden.length === 0) continue;
    const hitKeys = hidden.length > 0 ? hiddenLabels(hidden) : keyList(ix.projectKeys(hit));
    const subject = { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys(hit) };
    const t = q(ref.transitionName);
    const { on, located } = hidden.length > 0 ? { on: hiddenOn, located: false } : onWords(hit);
    // the work types that keep the field there, which the validator still requires it on
    const kept = hidden.length > 0 ? hiddenKept : keptWords(hit);
    const app = !isBuiltInRule(ref);
    const open = builtInRequired(ref) ? null : (app ? REMOVE_FS_APP_RULE_VERDICTS : REMOVE_FS_OTHER_RULE_VERDICTS)[ref.ruleKind];
    const beside = open === null ? besides.get(`${ref.workflowId}/${ref.transitionId}`) ?? null : null;
    const row = open === null
      ? beside !== null
        ? verdict('workflows', REMOVE_FS_VALIDATOR_VERDICT.effect, REMOVE_FS_VALIDATOR_VERDICT.rule, subject, REMOVE_FS_VALIDATOR_BESIDE_RULE(hitKeys, t, q(field.name), beside.kind, on, located, beside.app, kept),
          (beside.app ? REMOVE_FS_APP_RULE_VERDICTS : REMOVE_FS_OTHER_RULE_VERDICTS)[beside.kind].summary(ref.transitionName, hitKeys, on, located))
        : verdict('workflows', REMOVE_FS_VALIDATOR_VERDICT.effect, REMOVE_FS_VALIDATOR_VERDICT.rule, subject, REMOVE_FS_VALIDATOR_VERDICT.consequence(hitKeys, t, q(field.name), on, located, kept),
          REMOVE_FS_VALIDATOR_VERDICT.summary(hitKeys, ref.transitionName, field.name, on, located))
      // a built-in rule names its type, so two rules of one kind on the transition (one item) each say which they are
      : verdict('workflows', open.effect, open.rule, subject, open.consequence(hitKeys, t, on, located, trashTestedRule(ref) !== null, app ? undefined : ruleTypeLabel(ref.ruleType, ref.ruleSubType)),
        open.summary(ref.transitionName, hitKeys, on, located));
    // short forms of the row's outcome, for when its summary does not fit with the condition
    const some = on === '' ? '' : ' on some work types';
    const kind = open === null ? beside?.kind ?? null : ref.ruleKind;
    const appOutcome = open === null ? beside?.app === true : app;
    const outcomes = open === null && beside === null
      ? [...named(field.name, (f) => `${ref.transitionName} ${on === '' ? 'stops' : 'may stop'} requiring ${f}${some}`), `The transition ${on === '' ? 'stops' : 'may stop'} requiring the field${some}`]
      : kind === 'validator' ? (appOutcome ? [`the validator on ${ref.transitionName} may stop checking the field or refuse issues${some}`, `the validator may stop checking the field or refuse issues${some}`]
        : [`the validator on ${ref.transitionName} may stop checking the field${some}`, `the validator may stop checking the field${some}`])
        : kind === 'postFunction' ? [`${ref.transitionName} may fail${some} once the field leaves`, `the transition may fail${some} once the field leaves`]
          : [`${ref.transitionName} may stop being offered${some}`, `the transition may stop being offered${some}`];
    items.push(unread ? ifWorkflowUsed(row, ref, ix.projectKeys(hit), field.name, unread, outcomes)
      : hidden.length > 0 ? ifHiddenLive(row, ref, hidden, field.name, outcomes, S) : row);
  }

  // a transition whose screen holds the field, in a workflow used by a project of R that does not reach that screen
  // through its screen schemes (the screens rows above cover those): users completing it there no longer see or set the
  // field on its screen. A transition with a rule on the field keeps one item (onePerObject), opened by the rule's row
  const onFieldScreens = new Set(ix.screenUsesOf(field.id).map((u) => u.screenId));
  for (const [key, tr] of transitionsWithScreens(ix)) {
    const screenId = tr.screenId;
    if (screenId === null || !onFieldScreens.has(screenId) || !ix.workflowsById.has(tr.workflowId)) continue;
    const { hit: users, unread } = ruleHitOf(ix, tr.workflowId, inR);
    const hit = users.filter((p) => !ix.screenChains(screenId).some((c) => c.projectId === p));
    const hidden = reach.length > 0 ? hiddenOnS(ix, tr.workflowId, scheme.id, users, unread) : [];
    const wf = ix.workflowsById.get(tr.workflowId)!;
    // the crawl did not ask which projects use the workflow (it asks for one whose transition screen holds a custom field)
    const notAsked = !unread && users.length === 0 && hidden.length === 0 && workflowProjectsRead(wf) === false
      && workflowProjectIds(ix, tr.workflowId).length === 0 && workflowUsageUnreadWhy(ix, tr.workflowId) === null;
    if (hit.length === 0 && hidden.length === 0 && !notAsked) continue;
    const T = tr.transitionName;
    const t = q(T);
    const W = q(tr.workflowName);
    const F = q(field.name);
    const screenName = q(ix.screensById.get(screenId)?.name ?? screenId);
    const to = transitionTail(ix, tr.workflowId, tr.transitionId, T, tr.toStatusName);
    const keysText = hidden.length > 0 ? hiddenLabels(hidden) : keyList(ix.projectKeys(hit));
    const { on, located } = hidden.length > 0 || notAsked ? { on: hiddenOn, located: false } : onWords(hit);
    const place = located ? on.trim() : `${on.trim() === '' ? '' : `${on.trim()} `}in ${keysText}`;
    const some = on === '' ? '' : ' on some work types';
    const subject: Subject = {
      objectKind: 'transition', objectId: key, objectName: transitionObjectName(ix, tr.workflowId, tr.transitionId, T, tr.workflowName), projectKeys: ix.projectKeys(hit),
      what: `Transition ${t}${to} in workflow ${W} shows screen ${screenName}, which holds ${F}`,
      link: linkFor({ kind: 'workflow', workflowName: tr.workflowName, transitionId: tr.transitionId }),
      evidence: transitionScreenEvidence(ix, tr.workflowId, T, screenId, tr.fromList, tr.transitionId),
    };
    const summaries = [...named(field.name, (f) => `${T} no longer shows ${f} on its screen${some} in ${keysText}`),
      ...named(field.name, (f) => `${T} no longer shows ${f} on its screen${some}`), `${T} no longer shows the field on its screen${some}`,
      `The transition no longer shows the field on its screen${some}`];
    const outcomes = [`${T} no longer shows the field on its screen${some}`, `the transition no longer shows the field on its screen${some}`];
    if (notAsked) {
      const inKeys = keysOf(reach);
      items.push(verdict('workflows', 'COSMETIC', 'F-10', { ...subject, projectKeys: [] },
        `If ${reach.length === 1 ? inKeys : `a project of ${inKeys}`} uses workflow ${W}, users completing transition ${t}${on} there no longer see or set ${F} on its screen ${screenName}, although the screen still lists it; which projects use workflow ${W} was not read`,
        fit(...outcomes.map((o) => `If a project uses this workflow, ${o}`), 'A visible change if a project uses this workflow (projects not read)')));
      continue;
    }
    const row = verdict('workflows', 'COSMETIC', 'F-10', subject,
      `Users completing transition ${t} ${place} no longer see or set ${F} on its screen ${screenName}, although the screen still lists it`, fit(...summaries));
    items.push(unread ? ifWorkflowUsed(row, tr, ix.projectKeys(hit), field.name, unread, outcomes)
      : hidden.length > 0 ? ifHiddenLive(row, tr, hidden, field.name, outcomes, S) : row);
  }

  for (const rt of ix.requestTypesOf(field.id)) {
    const r = reachOf(rt.projectId);
    if (!r) continue;
    if (r.workTypeIds !== 'all' && rt.issueTypeId === null) {
      const lost = FORM_LOSES_FIELD_VERDICT(`on those issues in ${rt.projectKey}`, field.id, formHoldOf(rt, field.id), true);
      items.push(verdict('portal', 'MAY_CHANGE', 'F-12', requestTypeSubject(rt, field, ix),
        `If the request type creates ${issuesOfTypes(ix, r.workTypeIds, 'or')}: ${lowerFirst(lost.consequence)}; the crawl did not record its work type`,
        fit(`The form may lose the field if the request type creates ${issuesOfTypes(ix, r.workTypeIds, 'or')}`, 'The form may lose the field (its work type was not recorded)')));
      continue;
    }
    if (r.workTypeIds !== 'all' && rt.issueTypeId !== null && !r.workTypeIds.includes(rt.issueTypeId)) continue;
    // where the project keeps the field on other work types, it leaves only the request type's own work type there
    const typeWords = rt.issueTypeId !== null ? issuesOfTypes(ix, [rt.issueTypeId]) : r.workTypeIds === 'all' ? null : issuesOfTypes(ix, r.workTypeIds);
    const onType = onFor([rt.projectId]) !== '' && typeWords !== null ? ` on ${typeWords}` : '';
    // the JSM form was not tested: a REST create that set a field no longer in the project's scheme was refused [E2], so
    // a form that still sends it may get its requests refused rather than lose the field quietly (FORM_LOSES_FIELD_VERDICT)
    const lost = FORM_LOSES_FIELD_VERDICT(`${onType === '' ? '' : `${onType.trimStart()} `}in ${rt.projectKey}`, field.id, formHoldOf(rt, field.id), true);
    items.push(verdict('portal', 'BREAKS', 'F-12', requestTypeSubject(rt, field, ix), lost.consequence, lost.summary));
  }

  // a JQL component once S is (or may be) the last live scheme holding the field: the field becomes unknown to JQL
  // validation everywhere, by name and by cf[N] [E3, E2d], whichever project the rule runs in
  const jqlLastPart = (refs: readonly AutomationRef[]): string =>
    `${REMOVE_FS_JQL_CONDITION.last(andList(refs.map(componentWords)), FIELD_DOES_NOT_EXIST(refs[0]?.asWritten ?? field.name))}${lastUnsure ? ` (whether no such scheme is left is unknown: ${unsureWhy})` : ''}`;
  // one item per rule: an Edit/Create action scoped to R decides it (BREAKS where the field leaves every work type)
  for (const rule of automationRules(ix.automationRefsOf(field.id))) {
    const global = rule.projectIds.length === 0;
    const hit = global ? [...inR] : rule.projectIds.filter((p) => inR.has(p));
    if (hit.length === 0) {
      // a rule that runs in no project of R (scoped elsewhere, or global while no project the app can see is in R):
      // only its JQL components change, and only once S is (or may be) the last live scheme holding the field. A rule
      // scoped only to projects that are not live runs nowhere
      const jqlRefs = rule.refs.filter(isJqlComponent);
      if (!(lastScheme || lastUnsure) || jqlRefs.length === 0 || automationScopeNotLive(ix, rule.projectIds)) continue;
      const subject = automationRuleSubject(ix, rule, field);
      // a scope project the app cannot see that the fieldSchemes stage warned uses S may lose the field itself: it is not
      // said to be outside the projects that lose the field, and only it is said to be one the app cannot see. Every
      // other project of the scope (one the app can see, which is not in R, or one it cannot see on another scheme) is
      const warnedOnS = unseenProjectsByScheme(ix.snapshot.stages?.fieldSchemes?.warnings ?? []).bySchemeId.get(scheme.id) ?? new Set<string>();
      const scopeIds = [...new Set(rule.projectIds)];
      const hiddenOnS = scopeIds.filter((p) => !ix.projectsById.has(p) && warnedOnS.has(p));
      const outside = scopeIds.filter((p) => !hiddenOnS.includes(p) && (ix.projectsById.has(p) || ix.unseenProjectKey(p) !== null));
      const hiddenKeys = keyList(ix.projectKeys(hiddenOnS));
      // scoped only to ids the app cannot see that may be live (nothing tells them from deleted projects): whether JQL
      // validates does not depend on the project, so the rule's JQL row holds if one of them is live
      const unseen = global ? null : automationScopeUnseen(ix, rule.projectIds);
      if (unseen !== null) {
        items.push(ifScopeLive(verdict('automation', 'MAY_CHANGE', 'F-29', subject,
          `Whether ${unseen.length === 1 ? 'it uses' : 'they use'} ${S} is not known, but ${jqlLastPart(jqlRefs)} ${RULE_NOT_RUN}`,
          lastUnsure ? 'Its JQL may name a field JQL no longer knows (not settled)' : REMOVE_FS_JQL_CONDITION.lastSummary), unseen));
        continue;
      }
      const where = global ? 'The rule is global'
        : hiddenOnS.length === 0 ? `The rule is scoped to ${listKeys(ix.projectKeys(outside))}, outside the projects that lose the field`
          : outside.length === 0 ? `The rule is scoped to ${hiddenKeys}, which the app cannot see (see Not covered), so what else changes for it there is not known`
            : `The rule is scoped to ${keyList(ix.projectKeys(outside))}, outside the projects that lose the field, and to ${hiddenKeys}, which the app cannot see (see Not covered), so what else changes for it in ${hiddenKeys} is not known`;
      items.push(verdict('automation', 'MAY_CHANGE', 'F-29', subject, `${where}, but ${jqlLastPart(jqlRefs)} ${RULE_NOT_RUN}`,
        lastUnsure ? 'Its JQL may name a field JQL no longer knows (not settled)' : REMOVE_FS_JQL_CONDITION.lastSummary));
      continue;
    }
    const hitKeys = keyList(ix.projectKeys(hit));
    const { on, located } = onWords(hit);
    const inHit = located ? on : `${on} in ${hitKeys}`;
    const subject: Subject = { ...automationRuleSubject(ix, rule, field), projectKeys: ix.projectKeys(hit) };
    // a JQL component follows the JQL verdict (E2: JQL kept matching; E3: unknown after the last live scheme); smart
    // values and field-value conditions read the issue's value, which is hidden
    const jqlPart = (refs: readonly AutomationRef[], where: string): string => lastScheme || lastUnsure
      ? jqlLastPart(refs)
      : REMOVE_FS_JQL_CONDITION.kept(andList(refs.map(componentWords)), where);
    if (global) {
      const parts = rule.refs.map((ref) => isEditOrCreateAction(ref) ? `${componentWords(ref)} cannot set it there`
        : ref.componentKind === 'trigger' ? `${componentWords(ref)} may no longer fire there`
          : isJqlComponent(ref) ? jqlPart([ref], hitKeys) : `${componentWords(ref)} reads nothing there`);
      items.push(verdict('automation', 'MAY_CHANGE', 'F-29', subject,
        `The rule is global, so it also runs in ${hitKeys}, where the field is unavailable${on}: ${[...new Set(parts)].join('; ')} ${RULE_NOT_RUN}`,
        'The global rule also runs where the field is no longer available'));
      continue;
    }
    const setters = rule.refs.filter(isEditOrCreateAction);
    const triggers = rule.refs.filter((r) => !isEditOrCreateAction(r) && r.componentKind === 'trigger');
    const others = rule.refs.filter((r) => !isEditOrCreateAction(r) && r.componentKind !== 'trigger');
    const jqlReaders = others.filter(isJqlComponent);
    const readers = others.filter((r) => !isJqlComponent(r));
    const parts: PartVerdict[] = [];
    if (setters.length > 0) {
      const open = on === '' ? REMOVE_FS_SET_ACTION_VERDICT : REMOVE_FS_SET_ACTION_SOME_TYPES_VERDICT;
      const summary = on === '' ? REMOVE_FS_SET_ACTION_VERDICT.summary(hitKeys) : REMOVE_FS_SET_ACTION_SOME_TYPES_VERDICT.summary(hitKeys, on, located);
      parts.push({ effect: open.effect, rule: open.rule, text: open.consequence(hitKeys, field.id, andList(setters.map(componentWords)), on, located, keptWords(hit)), summary });
    }
    if (triggers.length > 0) {
      parts.push({ effect: 'MAY_CHANGE', rule: 'F-29', text: `${andList(triggers.map(componentWords))} ${triggers.length === 1 ? 'watches' : 'watch'} a field that is unavailable${inHit}, so the rule may no longer fire there`,
        summary: fit(`The rule may no longer fire${inHit}`, on === '' ? 'The rule may no longer fire where the field leaves' : 'The rule may no longer fire on some work types') });
    }
    if (jqlReaders.length > 0) {
      parts.push({ effect: lastScheme || lastUnsure ? 'MAY_CHANGE' : 'NONE', rule: 'F-29', text: jqlPart(jqlReaders, hitKeys),
        summary: lastUnsure ? 'Its JQL may name a field JQL no longer knows (not settled)' : lastScheme ? REMOVE_FS_JQL_CONDITION.lastSummary : REMOVE_FS_JQL_CONDITION.keptSummary });
    }
    if (readers.length > 0) {
      parts.push({ effect: 'MAY_CHANGE', rule: 'F-29', text: `${andList(readers.map(componentWords))} ${readers.length === 1 ? 'reads' : 'read'} a field that is unavailable${inHit}, so ${readers.length === 1 ? 'it' : 'they'} may find no value there`,
        summary: fit(`The rule may find no value${inHit}`, on === '' ? 'The rule may find no value where the field leaves' : 'The rule may find no value on some work types') });
    }
    const v = combineParts(parts);
    items.push(verdict('automation', v.effect, v.rule, subject, `${v.text} ${RULE_NOT_RUN}`, v.summary));
  }
  // the scheme row of a change no project the app can see feels: it points at the JQL rows that follow from S being the
  // last live scheme, if it is
  const head = items[0];
  if (reach.length === 0 && head !== undefined && items.some((i) => i.area === 'jql' || i.area === 'boards')) {
    items[0] = { ...head, consequence: `${head.consequence}; whether ${S} is then the last field scheme with a live project that holds the field is not known either, and the filter and board rows say what follows if it is` };
  }
  return withUnsureNote(ix, items, reach, S, field.name);
}

/**
 * What Jira's screens do with a now-required field that has no value, per project of R: an edit screen that holds the
 * field marks it required, so an edit there may ask for a value (not tested); where no edit screen holds it, nothing on
 * Jira's screens asks for it, and a REST edit can still set it (E5: editmeta leaves out a required field that is off the
 * screen; a REST edit set a field that was on no screen; no other channel was tested, so it is never said to be the only one).
 */
function editAsks(ix: SnapshotIndex, field: FieldRec, reach: readonly Reach[], transitions: Iterable<TransitionShowing>): string {
  return editCase(ix, field, reach, transitions).text;
}

/**
 * The issues of these projects that become required, in words: 'issues' when every work type does in each, '"Bug"
 * issues' when each project has the same work types, else 'some issues'.
 */
function requiredIssuesWords(ix: SnapshotIndex, reach: readonly Reach[]): string {
  if (reach.every((r) => r.workTypeIds === 'all')) return 'issues';
  const sigs = new Set(reach.map((r) => (r.workTypeIds === 'all' ? 'all' : [...r.workTypeIds].sort().join(','))));
  const first = reach[0]?.workTypeIds;
  return sigs.size === 1 && first !== undefined && first !== 'all' ? issuesOfTypes(ix, first) : 'some issues';
}

/**
 * editAsks's sentence, and the data row's summary for the same case (SET_REQUIRED_DATA_SUMMARY). Per project of R: an
 * edit screen holds the field (it marks it required, so an edit may ask for a value); none does, but the screen of a
 * transition in one of its workflows does (Jira marks a field the scheme requires as required on a transition screen,
 * seen in the transitions metadata, so completing that transition is expected to ask for a value, as its own row says);
 * or no screen holds it. Where only some work types become required, the words say so ('on them'), and the summary
 * names those issues.
 */
function editCase(ix: SnapshotIndex, field: FieldRec, reach: readonly Reach[], transitions: Iterable<TransitionShowing>): { text: string; summary: string } {
  // the field's screens were not listed: no edit-screen row proves that no edit screen holds it
  if (!ix.screensReadFor(field.id)) return { ...SET_REQUIRED_DATA_SCREENS_UNKNOWN };
  const what = requiredIssuesWords(ix, reach);
  const onThem = what === 'issues' ? '' : ' on them';
  const onScreens = new Set(ix.screenUsesOf(field.id).map((u) => u.screenId));
  const holding = [...transitions].filter((t) => t.screenId !== null && onScreens.has(t.screenId));
  // the transitions of the project's workflows whose screen holds the field
  const transitionsIn = (projectId: string): string[] => [...new Set(holding.filter((t) => workflowProjectIds(ix, t.workflowId).includes(projectId)).map((t) => t.transitionName))];
  // a holding transition in a workflow whose projects are not known (the read failed or may have, or the crawl did not
  // ask): any project of R may use it, so its screen may ask for a value there, and no sentence says nothing asks
  const unknownUse = (t: TransitionShowing): UsageUnknown | null => {
    const why = workflowUsageUnreadWhy(ix, t.workflowId);
    if (why !== null) return why;
    const wf = ix.workflowsById.get(t.workflowId);
    return wf !== undefined && workflowProjectsRead(wf) === false && workflowProjectIds(ix, t.workflowId).length === 0 ? 'notAsked' : null;
  };
  const maybeHolding = holding.filter((t) => unknownUse(t) !== null);
  const withScreen = reach.filter((r) => editScreensHolding(ix, field, r.projectId).length > 0);
  const noEdit = reach.filter((r) => editScreensHolding(ix, field, r.projectId).length === 0);
  const viaTransition = noEdit.filter((r) => transitionsIn(r.projectId).length > 0);
  const mayVia = maybeHolding.length === 0 ? [] : noEdit.filter((r) => transitionsIn(r.projectId).length === 0);
  const without = noEdit.filter((r) => transitionsIn(r.projectId).length === 0 && !mayVia.includes(r));
  const summary = SET_REQUIRED_DATA_SUMMARY(keysOf(withScreen), keysOf(without), keysOf(viaTransition), what, keysOf(mayVia));
  const rest = 'a REST edit can still set it on issues without one (a REST edit set a field that was on no screen; other ways in, such as automation or import, were not tested)';
  const parts: string[] = [];
  if (withScreen.length === reach.length) {
    parts.push(`the edit screen marks the field required${onThem}, so an edit there may ask for a value (not tested)`);
  } else if (withScreen.length > 0) {
    const screens = [...new Set(withScreen.flatMap((r) => editScreensHolding(ix, field, r.projectId)))];
    const one = screens.length === 1;
    parts.push(`in ${keysOf(withScreen)} the edit ${one ? 'screen' : 'screens'} ${screens.join(', ')} ${one ? 'marks' : 'mark'} the field required${onThem}, so an edit there may ask for a value (not tested)`);
  }
  // one clause per set of transitions: 'no edit screen in ITS shows the field, but the screen of transition "Triage" does'
  const groups = new Map<string, Reach[]>();
  for (const r of viaTransition) {
    const sig = transitionsIn(r.projectId).join('\u0000');
    groups.set(sig, [...(groups.get(sig) ?? []), r]);
  }
  for (const [sig, group] of groups) {
    const names = sig.split('\u0000');
    const one = names.length === 1;
    parts.push(`no edit screen in ${keysOf(group)} shows the field, but the screen of ${one ? 'transition' : 'transitions'} ${andList(names.map(q))} does, so completing ${one ? 'it' : 'them'} there is expected to ask for a value${onThem === '' ? '' : ' on those issues'} (see ${one ? 'its' : 'their'} row)`);
  }
  if (mayVia.length > 0) {
    // 'no edit screen in ITS shows the field; if ITS uses workflow "W", the screen of transition "Triage" may ask ...'
    const K = keysOf(mayVia);
    const who = mayVia.length === 1 ? K : `a project of ${K}`;
    const byWorkflow = new Map<string, TransitionShowing[]>();
    for (const t of maybeHolding) byWorkflow.set(t.workflowId, [...(byWorkflow.get(t.workflowId) ?? []), t]);
    const clauses = [...byWorkflow.values()].map((ts) => {
      const names = [...new Set(ts.map((t) => t.transitionName))];
      const one = names.length === 1;
      const W = q(ts[0]!.workflowName);
      return `if ${who} uses workflow ${W}, completing ${one ? 'transition' : 'transitions'} ${andList(names.map(q))} there is expected to ask for a value${onThem === '' ? '' : ' on those issues'}, since ${one ? 'its screen holds' : 'their screens hold'} the field; ${usageUnreadWords(unknownUse(ts[0]!)!, W)}`;
    });
    parts.push(`no edit screen in ${K} shows the field; ${clauses.join('; ')}`);
  }
  if (without.length > 0) parts.push(`no edit screen in ${keysOf(without)} shows the field, so nothing on Jira's screens asks for a value there`);
  if (noEdit.length > 0) parts.push(rest);
  return { text: parts.join('; '), summary };
}

/**
 * The summary of a NONE FS-01/FS-02 row (a required-field validator on the field): the transition still requires it.
 * "Not affected:" only when the transition's screen does not change; when its screen starts or stops marking the field
 * required (seen in the transitions metadata), the summary says so, and says when that screen was not checked.
 * someTypes: the marking changes only on some work types.
 */
export function validatorRowSummary(transition: string, fieldName: string, required: boolean, screen: 'marks' | 'unknown' | 'none', someTypes: boolean): string {
  if (screen === 'none') {
    return required
      ? fit(...named(fieldName, (f) => `Not affected: ${transition} already requires ${f} through its validator`), 'Not affected: the transition already requires the field')
      : fit(...named(fieldName, (f) => `Not affected: the validator on ${transition} still requires ${f}`), 'Not affected: the validator still requires the field');
  }
  if (screen === 'unknown') {
    return fit(...named(fieldName, (f) => `${transition} still requires ${f}, whether its screen ${required ? 'marks it required' : 'stops marking it'} is not known`),
      ...named(fieldName, (f) => `${transition} still requires ${f}, its screen was not checked`),
      'The transition still requires the field, its screen was not checked');
  }
  const marks = required ? 'now marks it required' : 'stops marking it required';
  const on = someTypes ? ' on some work types' : '';
  return fit(...named(fieldName, (f) => `${transition} still requires ${f}, its screen ${marks}${on}`),
    ...(someTypes ? named(fieldName, (f) => `${transition} still requires ${f}, its screen marks it required on ${required ? 'more' : 'fewer'} work types`) : []),
    `The transition still requires the field, its screen ${marks}${on}`,
    `The validator still requires the field, the screen ${marks}${on}`,
    `Still required by the validator, the screen ${marks}${on}`);
}

/**
 * Short forms of validatorRowSummary's outcome, for ifWorkflowUsed when that summary does not fit with its condition:
 * what the transition's screen does ('the screen of Start work now marks Severity required'), or that it was not checked.
 * None for screen 'none' (that row is "Not affected").
 */
export function validatorRowOutcomes(transition: string, fieldName: string, required: boolean, screen: 'marks' | 'unknown' | 'none', someTypes: boolean): string[] {
  if (screen === 'none') return [];
  if (screen === 'unknown') return [`${transition} still requires the field, its screen was not checked`, 'the transition still requires the field, its screen was not checked'];
  const marks = required ? 'now marks' : 'stops marking';
  const on = someTypes ? ' on some work types' : '';
  return [...named(fieldName, (f) => `the screen of ${transition} ${marks} ${f} required${on}`),
    ...(someTypes ? named(fieldName, (f) => `${transition}'s screen marks ${f} required on ${required ? 'more' : 'fewer'} work types`) : []),
    `the transition's screen ${marks} the field required${on}`,
    // the transitions metadata marks the field on the transition itself (what was seen)
    ...(someTypes ? named(fieldName, (f) => `${transition} marks ${f} required on ${required ? 'more' : 'fewer'} work types`)
      : named(fieldName, (f) => `${transition} ${marks} ${f} required`))];
}

/** Whether the item already has the wanted requirement on every affected work type. */
function alreadyAs(item: FieldSchemeItem, affected: WorkTypes, required: boolean): boolean {
  if (affected === 'all') {
    return required
      ? item.isRequired === true && item.workTypeRequired.every((w) => w.isRequired)
      : item.isRequired !== true && item.workTypeRequired.every((w) => !w.isRequired);
  }
  return affected.every((w) => requiredForWorkType(item, w) === required);
}

export function setRequiredInFieldSchemeItems(ix: SnapshotIndex, field: FieldRec, schemeId: string, required: boolean, workTypeIds?: readonly string[]): ImpactItem[] {
  const scheme = ix.fieldSchemesById.get(schemeId);
  if (!scheme) return [unknownScheme(schemeId)];
  const scope = scopeOf(ix, field, scheme, workTypeIds);
  const S = q(scheme.name);
  const rule = required ? 'FS-01' : 'FS-02';
  const word = required ? 'required' : 'optional';
  if (!scope.holds) return stop(ix, field, scope, rule, `Nothing changes: the field is not in ${S}; add it to the scheme first`, 'Not affected: the field is not in this field scheme');
  if (!scope.item.canChangeRequired) return stop(ix, field, scope, rule, 'Jira does not allow changing whether this field is required', 'Not allowed: Jira does not let this field change its required setting');
  const off = notOnAskedTypes(ix, scope);
  if (off !== null) return stop(ix, field, scope, rule, off, NOT_ON_ASKED_TYPES_SUMMARY);
  if (alreadyAs(scope.item, scope.affected, required)) {
    return stop(ix, field, scope, rule, `Already ${word} in ${S}${scope.forTypes}; nothing changes`, `Not affected: already ${word} in this scheme${scope.forTypes === '' ? '' : ' for those work types'}`);
  }

  // with work types named, only those not already as asked change: the row names them, says which already are, and
  // lists only the projects of R that have one of them (as the data row: a project whose affected work types are all
  // already as asked is not touched)
  // with no work types named, on a field the scheme gives every work type, a work type whose own setting is already as
  // asked stays as it is too: the row says so, and lists only the projects with a work type that changes, so the same
  // effective change gives the same row with or without W (README FS-01 row). When the scheme-wide setting already is as
  // asked, only the work types set otherwise change ("for "Bug" issues; ... for every other work type")
  const item = scope.item;
  const wideAlready = scope.affected === 'all' && (item.isRequired === true) === required;
  const changing: WorkTypes = scope.affected !== 'all'
    ? scope.affected.filter((w) => requiredForWorkType(item, w) !== required)
    : wideAlready ? item.workTypeRequired.filter((w) => w.isRequired !== required).map((w) => w.workTypeId) : 'all';
  const already = scope.affected !== 'all'
    ? scope.affected.filter((w) => requiredForWorkType(item, w) === required)
    : wideAlready ? [] : item.workTypeRequired.filter((w) => w.isRequired === required).map((w) => w.workTypeId);
  // the work types that change are named whenever they are not every work type: also with no work types named, on a
  // field the scheme gives only some work types (scope.affected is then a list)
  const forTypes = changing === 'all' ? scope.forTypes : ` for ${issuesOfTypes(ix, changing)}`;
  const alreadyWords = wideAlready ? `; it is already ${word} there for every other work type`
    : already.length === 0 ? '' : `; it is already ${word} there for ${issuesOfTypes(ix, already)}, which stay as they are`;
  // a project changes when it has a work type that changes (a project whose work types are not known counts)
  const changesIn = (r: Reach): boolean => {
    const types = r.workTypeIds === 'all' ? ix.projectWorkTypes(r.projectId) : r.workTypeIds;
    if (types === null) return true;
    return changing === 'all' ? types.some((w) => !already.includes(w)) : types.some((w) => changing.includes(w));
  };
  const changed = scope.reach.filter(changesIn);
  // no project of R (or none that has a work type that changes): the row says why, as the removal's scheme row does
  // no project the app can see changes, but one it cannot see uses S (or may): what the change does there is not known
  const unseen = changed.length === 0 ? unseenWords(ix, scheme) : null;
  // "already <word> on every work type they have" only when the change reaches every work type of the scheme's
  // projects; otherwise none of the scheme's live projects has a work type that changes
  const liveKeys = keyList(ix.projectKeys([...new Set(scheme.projectIds)].filter((p) => ix.projectsById.has(p))));
  const nobodyWhy = scope.reach.length === 0 ? nobodyWords(ix, scheme)
    : scope.affected === 'all' ? `in the projects using ${S} (${keysOf(scope.reach)}) it is already ${word} on every work type they have`
      : `none of the projects using ${S} (${liveKeys}) has those work types`;
  const nobody = changed.length === 0 ? (unseen === null ? `; ${nobodyWhy}, so nothing else changes` : `; ${nobodyWhy}, but ${unseen}, so what else changes is not known`) : '';
  const nothingElse = changed.length === 0 ? (unseen === null ? ', nothing else changes' : UNSEEN_SUMMARY_END) : '';
  const schemeSubject = schemeRowSubject(ix, scope, field);
  const items: ImpactItem[] = [verdict('fieldSchemes', unseen === null ? 'COSMETIC' : 'MAY_CHANGE', rule,
    // the projects that have a work type that changes, whenever the change reaches only some work types (named, or the
    // only ones the scheme gives the field), as the data row lists them
    scope.affected === 'all' && changed.length === scope.reach.length ? schemeSubject : { ...schemeSubject, projectKeys: changed.map((r) => r.key) },
    `${q(field.name)} becomes ${word} in ${S}${forTypes}${alreadyWords}${nobody}`,
    fit(...named(field.name, (f) => `${f} becomes ${word} in this scheme${forTypes}${nothingElse}`),
      ...named(field.name, (f) => `${f} becomes ${word} in this scheme${forTypes === '' ? '' : ' for some work types'}${nothingElse}`),
      forTypes === '' ? `The field becomes ${word} in this scheme${nothingElse}` : `The field becomes ${word} in this scheme for some work types${nothingElse}`,
      ...(unseen === null ? [] : [`The field becomes ${word} in this scheme, unknown effect on projects the app cannot see`])))];
  if (changed.length === 0) return items;
  return withUnsureNote(ix, setRequiredRows(ix, field, scope, required, items), scope.reach, S, field.name);
}

/**
 * setRequiredInFieldScheme x a workflow rule on the field that the change leaves as it is (SET_REQUIRED_RULE_UNCHANGED_
 * VERDICT): listed for the projects of `pool` whose workflow it is, said as holding where the workflow's projects are not
 * known or not visible, as the other rule rows. Null when no project of the pool uses the workflow.
 */
function ruleUnchangedRow(ix: SnapshotIndex, field: FieldRec, ref: WorkflowRuleRef, pool: readonly string[], required: boolean,
  hiddenFor: (workflowId: string, hit: readonly string[], unread: unknown) => HiddenProject[], S: string): ImpactItem | null {
  const { hit, unread } = ruleHitOf(ix, ref.workflowId, pool);
  const hidden = hiddenFor(ref.workflowId, hit, unread);
  if (hit.length === 0 && hidden.length === 0) return null;
  const keys = ix.projectKeys(hit);
  const app = !isBuiltInRule(ref);
  const kind = ref.ruleKind === 'postFunction' ? 'post function' : ref.ruleKind;
  const words = app ? `another app's ${kind}` : `its ${q(ruleTypeLabel(ref.ruleType, ref.ruleSubType))} ${kind}`;
  // what the rule does with the field, as far as its type tells: another app's rule only names it
  const does = app ? 'names'
    : ref.ruleKind !== 'postFunction' ? 'checks'
      : isCopyValueRule(ref) ? (copiesInto(ref) ? 'copies a value into' : 'copies a value from')
        : isUpdateFieldRule(ref) || clearsItsField(ref) ? 'sets' : 'names';
  const open = SET_REQUIRED_RULE_UNCHANGED_VERDICT;
  const row = verdict('workflows', open.effect, required ? 'FS-01' : 'FS-02', { ...ruleRefSubject(ix, ref, field), projectKeys: keys },
    open.consequence(q(ref.transitionName), hidden.length > 0 ? hiddenLabels(hidden) : keyList(keys), q(field.name), words, required ? 'required' : 'optional', does),
    open.summary(ref.transitionName, app ? `app's ${kind}` : kind));
  return unread ? ifWorkflowUsed(row, ref, keys, field.name, unread) : hidden.length > 0 ? ifHiddenLive(row, ref, hidden, field.name, [], S) : row;
}

/** The rows of setRequiredInFieldSchemeItems after the scheme row, for a scheme with projects in R. */
function setRequiredRows(ix: SnapshotIndex, field: FieldRec, scope: Scope, required: boolean, items: ImpactItem[]): ImpactItem[] {
  const inR = new Set(scope.reach.map((r) => r.projectId));
  const S = q(scope.scheme.name);
  // a project the app cannot see that uses S (workflowHiddenOnScheme): its work types are not known, so it is taken to
  // have the work types that change (every one when the change is scheme-wide)
  const hiddenTypes: WorkTypes = scope.affected === 'all' ? 'all' : scope.affected.filter((w) => requiredForWorkType(scope.item, w) !== required);
  const hiddenFor = (workflowId: string, hit: readonly string[], unread: unknown): HiddenProject[] => hiddenOnS(ix, workflowId, scope.scheme.id, hit, unread);

  if (!required) {
    // a project of R whose create screens show the field: Jira marks it required there today and refuses a create
    // without it (E5; createmeta read-only on the test site: APPS lists Severity as required under scheme 36, ITS as optional
    // under scheme 35); once optional, creates no longer need a value and the screen and createmeta stop marking it
    const onScreen = new Set(ix.screenUsesOf(field.id).map((u) => u.screenId));
    // the field's screens were not listed: no screen row proves a create or transition screen lacks it
    const screensRead = ix.screensReadFor(field.id);
    for (const r of scope.reach) {
      const project = ix.projectsById.get(r.projectId);
      if (!project) continue;
      // the work types that stop being required now (those already optional stay as they are)
      const offered = r.workTypeIds === 'all' ? ix.projectWorkTypes(r.projectId) : r.workTypeIds;
      const now = offered === null ? null : offered.filter((w) => requiredForWorkType(scope.item, w));
      if (now !== null && now.length === 0) continue;
      const whatTypes = now === null || (r.workTypeIds === 'all' && offered !== null && now.length === offered.length) ? 'all' as const : now;
      const creates = ix.createScreensOf(r.projectId);
      if (!screensRead) {
        const unknown = SET_OPTIONAL_CREATE_SCREENS_UNKNOWN(issuesOfTypes(ix, whatTypes), r.key);
        const evidence = creates.map((c) => `create screen ${q(ix.screensById.get(c.screenId)?.name ?? c.screenId)} via screen scheme ${q(c.scheme.name)} and issue type screen scheme ${q(c.issueTypeScreenScheme.name)}`).join('; ') || null;
        items.push(verdict('screens', 'COSMETIC', 'FS-02', projectSubject(project, `The crawl could not list which screens hold ${q(field.name)}`, evidence), unknown.consequence, unknown.summary));
        continue;
      }
      const holding = [...new Set(creates.filter((c) => onScreen.has(c.screenId)).map((c) => c.screenId))];
      if (holding.length === 0) continue;
      const names = holding.map((id) => q(ix.screensById.get(id)?.name ?? id)).join(', ');
      const all = holding.length === new Set(creates.map((c) => c.screenId)).size;
      const one = holding.length === 1;
      const evidence = creates.filter((c) => onScreen.has(c.screenId))
        .map((c) => `create screen ${q(ix.screensById.get(c.screenId)?.name ?? c.screenId)} via screen scheme ${q(c.scheme.name)} and issue type screen scheme ${q(c.issueTypeScreenScheme.name)}`).join('; ');
      const what = issuesOfTypes(ix, whatTypes);
      const subject = all
        ? `The create ${one ? 'screen' : 'screens'} of ${r.key} (${names}) ${one ? 'shows' : 'show'} ${q(field.name)}`
        : `Some create screens of ${r.key} (${names}) show ${q(field.name)}`;
      items.push(verdict('screens', 'COSMETIC', 'FS-02', projectSubject(project, subject, evidence),
        `Creating ${what} in ${r.key} no longer needs a value: new issues can be created without ${q(field.name)}, and the create ${one ? 'screen' : 'screens'} and Jira's create metadata stop marking it required${all ? '' : ` (${SCREEN_SCHEME_WORK_TYPES_NOT_KEPT})`}`,
        fit(`Creating ${what} in ${r.key} no longer needs a value`,
          ...(what === 'issues' ? ['Creating issues in the project no longer needs a value for the field']
            : [`Creates of some work types in ${r.key} no longer need a value`, 'Creates of some work types no longer need a value for the field']))));
    }
    // a required-field validator is separate from the scheme setting (docs/field-schemes.md 3.b). When the
    // transition's screen holds the field, Jira's transitions metadata stops marking it required there (seen read-only
    // on the test site: Start work's screen marks Severity required on APPS-1 under scheme 36, which requires it, and not on
    // ITS-1 under scheme 35, which does not); the validator still asks for a value
    const transitionScreenOf = new Map<string, string>();
    for (const ref of ix.snapshot.workflowRuleRefs) {
      const key = `${ref.workflowId}/${ref.transitionId}`;
      if (ref.transitionScreenId !== null && !transitionScreenOf.has(key)) transitionScreenOf.set(key, ref.transitionScreenId);
    }
    // the work types of a project that stop being required, as the create-screen rows above take them: 'all' when every
    // work type of the project does (or its work types are unknown), [] when none does (already optional there)
    const stopping = (projectId: string): WorkTypes => {
      const r = scope.reach.find((x) => x.projectId === projectId);
      if (!r) return [];
      const offered = r.workTypeIds === 'all' ? ix.projectWorkTypes(projectId) : r.workTypeIds;
      if (offered === null) return 'all';
      const now = offered.filter((w) => requiredForWorkType(scope.item, w));
      return r.workTypeIds === 'all' && now.length === offered.length ? 'all' : now;
    };
    for (const ref of ix.ruleRefsOf(field.id)) {
      if (!requiresField(ref)) continue;
      const { hit, unread } = ruleHitOf(ix, ref.workflowId, inR);
      const hidden = hiddenFor(ref.workflowId, hit, unread);
      if (hit.length === 0 && hidden.length === 0) continue;
      const screenId = transitionScreenOf.get(`${ref.workflowId}/${ref.transitionId}`) ?? ref.transitionScreenId;
      // the screen stops marking the field required only on the work types that stop being required: 'on Bug issues'
      // when those are not all of a project's work types (which work type uses which workflow is not read)
      const types = hidden.length > 0 ? [hiddenTypes] : hit.map(stopping);
      const changes = types.some((t) => t === 'all' || t.length > 0);
      const onTypes = types.some((t) => t === 'all') ? '' : ` on ${issuesOfTypes(ix, [...new Set(types.flatMap((t) => (t === 'all' ? [] : t)))])}`;
      const seen = onTypes === '' ? '(seen in the transitions metadata)' : '(seen in the transitions metadata; which work type uses which workflow was not read)';
      const screenCase = screenId !== null && !screensRead && changes ? 'unknown' : screenId !== null && onScreen.has(screenId) && changes ? 'marks' : 'none';
      // where it holds, then what its screen does (the make-required row's shape): the validator is said once
      const tail = screenCase === 'unknown'
        ? transitionScreenUnknownTail(q(ix.screensById.get(screenId!)?.name ?? screenId!), 'stops marking')
        : screenCase === 'marks'
          ? `its screen ${q(ix.screensById.get(screenId!)?.name ?? screenId!)} stops marking the field required${onTypes} ${seen}`
          : 'making it optional in the scheme does not remove the validator';
      const hitKeys = hidden.length > 0 ? hiddenLabels(hidden) : keyList(ix.projectKeys(hit));
      const row = verdict('workflows', 'NONE', 'FS-02', { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys(hit) },
        `Transition ${q(ref.transitionName)} in ${hitKeys} still requires ${q(field.name)} through its validator; ${tail}`,
        validatorRowSummary(ref.transitionName, field.name, false, screenCase, onTypes !== ''));
      const outcomes = validatorRowOutcomes(ref.transitionName, field.name, false, screenCase, onTypes !== '');
      items.push(unread ? ifWorkflowUsed(row, ref, ix.projectKeys(hit), field.name, unread, outcomes)
        : hidden.length > 0 ? ifHiddenLive(row, ref, hidden, field.name, outcomes, S) : row);
    }
    // a post function the crawl recorded as clearing the field (clearsItsField), in a workflow of R: while the scheme
    // requires the field, the issues it moves end up without a required value (the make-required row, F-26); once
    // optional, that conflict is gone. Nothing was run either way
    for (const ref of ix.ruleRefsOf(field.id)) {
      if (ref.ruleKind !== 'postFunction' || !clearsItsField(ref)) continue;
      const { hit, unread } = ruleHitOf(ix, ref.workflowId, inR);
      const hidden = hiddenFor(ref.workflowId, hit, unread);
      const types = hidden.length > 0 ? [hiddenTypes] : hit.map(stopping);
      if ((hit.length === 0 && hidden.length === 0) || !types.some((t) => t === 'all' || t.length > 0)) continue;
      const stopTypes = [...new Set(types.flatMap((t) => (t === 'all' ? [] : t)))];
      const onTypes = types.some((t) => t === 'all') ? '' : ` on ${issuesOfTypes(ix, stopTypes)} (which work type uses which workflow was not read)`;
      // with only some work types made optional, the scheme may still require the field on the others there: then the
      // issues of those work types the post function moves still end up without a required value, as before. Which
      // ones: the work types of the project that stay required (named whenever some other work type there is optional,
      // so the sentence never says "the other work types" of ones the scheme does not require)
      const item = scope.item;
      const stillOf = (projectId: string, stops: WorkTypes): { types: string[] | null; allOther: boolean } => {
        if (stops === 'all') return { types: [], allOther: false };
        const available = ix.availabilityIn(field.id, projectId);
        const offered = available === 'all' || available === 'unknown' ? ix.projectWorkTypes(projectId) : available;
        // work types not known: the scheme item says whether it requires the field beyond those that stop
        if (offered === null && item.workTypeIds.length > 0) {
          // the scheme gives the field only some work types: those of them that stay required, by name
          return { types: item.workTypeIds.filter((w) => !stops.includes(w) && requiredForWorkType(item, w)), allOther: false };
        }
        if (offered === null) {
          const named = item.workTypeRequired.filter((w) => w.isRequired && !stops.includes(w.workTypeId)).map((w) => w.workTypeId);
          return item.isRequired === true ? { types: null, allOther: !item.workTypeRequired.some((w) => !w.isRequired && !stops.includes(w.workTypeId)) } : { types: named, allOther: false };
        }
        const others = offered.filter((w) => !stops.includes(w));
        const req = others.filter((w) => requiredForWorkType(item, w));
        // "the other work types" means every other work type of the project: never when the scheme gives the field
        // only some of them (available is a list), since the others never had it
        const everyOther = available === 'all' || available === 'unknown';
        return { types: req, allOther: everyOther && req.length > 0 && req.length === others.length };
      };
      let still = false;
      let stillWords: { on: string; issues: string } | undefined;
      if (onTypes !== '' && hidden.length > 0) {
        // a project the app cannot see: its work types are not known, so the scheme item says where it stays required
        if (hiddenTypes !== 'all' && item.workTypeIds.length > 0) {
          // the scheme gives the field only some work types: those of them that stay required are named, never "the
          // other work types there", most of which never had the field
          const required = item.workTypeIds.filter((w) => !hiddenTypes.includes(w) && requiredForWorkType(item, w));
          if (required.length > 0) {
            still = true;
            stillWords = { on: `on ${issuesOfTypes(ix, required)} there`, issues: `the ${issuesOfTypes(ix, required)}` };
          }
        } else if (hiddenTypes !== 'all') {
          const optional = item.workTypeRequired.filter((w) => !w.isRequired && !hiddenTypes.includes(w.workTypeId)).map((w) => w.workTypeId);
          const required = item.workTypeRequired.filter((w) => w.isRequired && !hiddenTypes.includes(w.workTypeId)).map((w) => w.workTypeId);
          if (item.isRequired === true) {
            still = true;
            if (optional.length > 0) stillWords = { on: `on the other work types there except ${issuesOfTypes(ix, optional)}`, issues: 'the issues of those work types' };
          } else if (required.length > 0) {
            still = true;
            stillWords = { on: `on ${issuesOfTypes(ix, required)} there`, issues: `the ${issuesOfTypes(ix, required)}` };
          }
        }
      } else if (onTypes !== '') {
        const per = hit.map((p) => {
          const stops = stopping(p);
          return { key: ix.projectKey(p), stops, ...stillOf(p, stops) };
        });
        const withStill = per.filter((x) => x.types === null || x.types.length > 0);
        still = withStill.length > 0;
        // "the other work types" only when every other work type stays required in EVERY project of the row: a project
        // where none stays required (or only some do) must not fall under that clause, so then each project's are named
        if (still && !per.every((x) => x.allOther)) {
          const known = withStill.filter((x) => x.types !== null);
          const unknown = withStill.filter((x) => x.types === null);
          const words = typesPerProject(ix, known.map((x) => ({ key: x.key, types: x.types ?? [] })));
          if (!words.located && unknown.length === 0 && withStill.length === per.length) {
            stillWords = { on: `${words.on} there`, issues: `the ${issuesOfTypes(ix, words.types)}` };
          } else {
            // located per project: the known work types by key ('on "Task" issues in APPS'); a project whose work types
            // were not read by what the scheme item says ('on the other work types in ITS except "Bug" issues')
            const parts = words.on === '' ? [] : words.located ? [words.on] : [`${words.on} in ${keyList(known.map((x) => x.key))}`];
            for (const x of unknown) {
              const optional = scope.item.workTypeRequired
                .filter((w) => !w.isRequired && (x.stops === 'all' || !x.stops.includes(w.workTypeId))).map((w) => w.workTypeId);
              parts.push(`on the other work types in ${x.key}${x.allOther || optional.length === 0 ? '' : ` except ${issuesOfTypes(ix, optional)}`}`);
            }
            stillWords = { on: parts.join(' and '), issues: 'those issues' };
          }
        }
      }
      const keys = ix.projectKeys(hit);
      const open = SET_OPTIONAL_CLEARING_POST_FUNCTION_VERDICT;
      const row = verdict('workflows', open.effect, open.rule, { ...ruleRefSubject(ix, ref, field), projectKeys: keys },
        open.consequence(q(ref.transitionName), hidden.length > 0 ? hiddenLabels(hidden) : keyList(keys), q(field.name), onTypes, still ? issuesOfTypes(ix, stopTypes) : undefined, stillWords),
        open.summary(ref.transitionName, field.name, still));
      const outcomes = still
        ? [`${ref.transitionName} still clears the field, which some work types no longer require`, `${ref.transitionName} clears the field, now optional on some work types`,
          'the transition clears the field, now optional on some work types']
        : [`${ref.transitionName} still clears the field, which the scheme no longer requires`, `${ref.transitionName} still clears the field the scheme stops requiring`,
          'the transition still clears the field the scheme stops requiring'];
      items.push(unread ? ifWorkflowUsed(row, ref, keys, field.name, unread, outcomes)
        : hidden.length > 0 ? ifHiddenLive(row, ref, hidden, field.name, outcomes, S) : row);
    }
    // any other rule on the field (a condition, a validator that is not a required-field one, a post function the crawl
    // did not record as clearing it) works as before: listed, as every other change kind lists it
    for (const ref of ix.ruleRefsOf(field.id)) {
      if (requiresField(ref) || (ref.ruleKind === 'postFunction' && clearsItsField(ref))) continue;
      const row = ruleUnchangedRow(ix, field, ref, [...inR], false, hiddenFor, S);
      if (row !== null) items.push(row);
    }
    // a request type whose form shows the field as required, its work type stopping being required: whether the form's
    // flag comes from the scheme or from the request type itself was not read
    for (const rt of ix.snapshot.requestTypes) {
      if (!rt.requiredFieldIds.includes(field.id)) continue;
      const types = stopping(rt.projectId);
      if (types !== 'all' && (types.length === 0 || (rt.issueTypeId !== null && !types.includes(rt.issueTypeId)))) continue;
      // its work type is recorded and already optional in the scheme, also where the project's work types were not read
      // (stopping gives every work type then): the scheme does not set the form's flag, so the change leaves it alone
      if (rt.issueTypeId !== null && !requiredForWorkType(scope.item, rt.issueTypeId)) continue;
      const open = SET_OPTIONAL_REQUIRED_ON_FORM_VERDICT;
      items.push(verdict('portal', open.effect, open.rule, requestTypeSubject(rt, field, ix), open.consequence(q(rt.name), onPortal(rt) ? 'portal form' : 'request form', q(field.name)), open.summary()));
    }
    return items;
  }

  // the work types of each project that become required now (those already required stay as they are)
  const newly = scope.reach
    .map((r) => {
      const offered = r.workTypeIds === 'all' ? ix.projectWorkTypes(r.projectId) : r.workTypeIds;
      if (offered === null) return r;
      const now = offered.filter((w) => !requiredForWorkType(scope.item, w));
      return { ...r, workTypeIds: r.workTypeIds === 'all' && now.length === offered.length ? 'all' as const : now };
    })
    .filter((r) => r.workTypeIds === 'all' || r.workTypeIds.length > 0);

  // projects whose create screens all show the field (a request type with no group there is judged against them), and
  // in words, for the others, what their create screens show
  const createsShowField = new Map<string, string>();
  const createsLack = new Map<string, string>();
  // projects for which the crawl recorded no create screen: what their create screens show is not known
  const createsUnrecorded = new Set<string>();
  // of those, the projects whose create screens were recorded but the field's own screens were not listed
  const createsScreensUnlisted = new Set<string>();
  for (const r of newly) {
    const project = ix.projectsById.get(r.projectId);
    if (!project) continue;
    const what = issuesOfTypes(ix, r.workTypeIds);
    const creates = ix.createScreensOf(r.projectId);
    const evidence = creates.map((c) => `create screen ${q(ix.screensById.get(c.screenId)?.name ?? c.screenId)} via screen scheme ${q(c.scheme.name)} and issue type screen scheme ${q(c.issueTypeScreenScheme.name)}`).join('; ') || null;
    if (creates.length === 0) {
      createsUnrecorded.add(r.projectId);
      items.push(verdict('screens', 'MAY_CHANGE', 'F-26', projectSubject(project, `The crawl found no create screen for ${r.key}`, evidence),
        `Creating ${what} in ${r.key} now needs a value; the crawl could not check whether the create screen shows the field`,
        fit(`Creating ${what} in ${r.key} now needs a value (create screen not checked)`,
          ...(what === 'issues' ? ['Creating issues in the project now needs a value (create screen not checked)']
            : [`Creates of some work types in ${r.key} now need a value (create screen not checked)`, 'Creates of some work types now need a value (create screen not checked)']))));
      continue;
    }
    if (!ix.screensReadFor(field.id)) {
      // the field's screens were not listed: a create screen with no row of the field may still show it
      createsUnrecorded.add(r.projectId);
      createsScreensUnlisted.add(r.projectId);
      const unknown = SET_REQUIRED_CREATE_SCREENS_UNKNOWN(what, r.key);
      items.push(verdict('screens', 'MAY_CHANGE', 'F-26', projectSubject(project, `The crawl could not list which screens hold ${q(field.name)}`, evidence),
        unknown.consequence, unknown.summary));
      continue;
    }
    const onScreen = new Set(ix.screenUsesOf(field.id).map((u) => u.screenId));
    const lacking = [...new Set(creates.filter((c) => !onScreen.has(c.screenId)).map((c) => q(ix.screensById.get(c.screenId)?.name ?? c.screenId)))];
    if (lacking.length === 0) {
      // every create screen of the project holds the field: name them, as the BREAKS row and the make-optional row do
      const holding = [...new Set(creates.map((c) => q(ix.screensById.get(c.screenId)?.name ?? c.screenId)))];
      const one = holding.length === 1;
      createsShowField.set(r.projectId, `the create ${one ? 'screen' : 'screens'} of ${r.key} (${holding.join(', ')}) ${one ? 'shows' : 'all show'} the field`);
      items.push(verdict('screens', 'MAY_CHANGE', 'F-26', projectSubject(project, `The create ${one ? 'screen' : 'screens'} of ${r.key} (${holding.join(', ')}) ${one ? 'shows' : 'show'} ${q(field.name)}`, evidence),
        `Creating ${what} in ${r.key} now needs a value: Jira refuses a create without it with ${requiredFieldRefusal(field.name)}`,
        fit(`Creating ${what} in ${r.key} now needs a value, and the create ${one ? 'screen shows' : 'screens show'} the field`,
          `Creating ${what} in ${r.key} now needs a value`,
          ...(what === 'issues' ? [`Creating issues in the project now needs a value, and the create ${one ? 'screen shows' : 'screens show'} the field`]
            : [`Creates of some work types in ${r.key} now need a value, and the create ${one ? 'screen shows' : 'screens show'} the field`,
              `Creates of some work types in ${r.key} now need a value`, 'Creates of some work types now need a value, and each create screen shows the field']))));
    } else if (lacking.length === new Set(creates.map((c) => c.screenId)).size) {
      const one = lacking.length === 1;
      createsLack.set(r.projectId, `the create ${one ? 'screen' : 'screens'} of ${r.key} (${lacking.join(', ')}) ${one ? 'does' : 'do'} not show the field either`);
      items.push(verdict('screens', 'BREAKS', 'F-26', projectSubject(project, `The create ${one ? 'screen' : 'screens'} of ${r.key} (${lacking.join(', ')}) ${one ? 'does' : 'do'} not show ${q(field.name)}`, evidence),
        `${createRefused(what, r.key, field.name)}, and the create ${one ? 'screen' : 'screens'} ${lacking.join(', ')} ${one ? 'does' : 'do'} not show it, ${UI_CREATE_EXPECTED_TO_FAIL('creating them')}; creates through the API or automation must set it, and integrations that read Jira's create metadata are not told about it`,
        fit(...named(field.name, (f) => `${what === 'issues' ? 'Creates' : `Creates of ${what}`} in ${r.key} are refused without ${f}, which the create ${one ? 'screen lacks' : 'screens lack'}`),
          ...named(field.name, (f) => `${what === 'issues' ? 'Creates' : `Creates of ${what}`} in ${r.key} are refused without ${f}`),
          ...(what === 'issues'
            ? [...named(field.name, (f) => `Creates without ${f} are refused, and the create ${one ? 'screen does' : 'screens do'} not show it`),
              'Creates without the field are refused, and no create screen shows it']
            : [...named(field.name, (f) => `Creates of some work types in ${r.key} are refused without ${f}`),
              'Creates of some work types are refused without the field, no create screen shows it']))));
    } else {
      createsLack.set(r.projectId, `some create screens of ${r.key} (${lacking.join(', ')}) do not show the field either (${SCREEN_SCHEME_WORK_TYPES_NOT_KEPT})`);
      items.push(verdict('screens', 'MAY_CHANGE', 'F-26', projectSubject(project, `Some create screens of ${r.key} (${lacking.join(', ')}) do not show ${q(field.name)}`, evidence),
        `${createRefused(what, r.key, field.name)}, and ${lacking.join(', ')} ${lacking.length === 1 ? 'does' : 'do'} not show it, ${UI_CREATE_EXPECTED_TO_FAIL('creating issues of the work types that use them')}; ${SCREEN_SCHEME_WORK_TYPES_NOT_KEPT}`,
        fit(...(what === 'issues' ? [] : [`Some creates of ${what} in ${r.key} may fail: some create screens lack the field`]),
          `Some creates in ${r.key} may fail: some create screens do not show the field`, 'Some creates may fail: some create screens do not show the field')));
    }
  }

  // a transition whose screen holds the field: Jira marks the field required there once the scheme requires it. Each
  // workflow record lists every transition that shows a screen (src/crawl/transition-screens.ts); a snapshot stored
  // before those lists were kept has a transition's screen only on its workflow rules (any rule, on any field, gives it)
  const transitionScreens = transitionsWithScreens(ix);
  const onScreens = new Set(ix.screenUsesOf(field.id).map((u) => u.screenId));
  // the field's screens were not listed: a transition screen with no row of the field may still hold it
  const screensRead = ix.screensReadFor(field.id);
  const newlyById = new Map(newly.map((r) => [r.projectId, r]));
  for (const [key, ref] of transitionScreens) {
    const screenId = ref.screenId;
    if (screenId === null || (screensRead && !onScreens.has(screenId))) continue;
    const read = ruleHitOf(ix, ref.workflowId, newlyById.keys());
    const hidden = hiddenFor(ref.workflowId, read.hit, read.unread);
    // the crawl did not ask which projects use the workflow (as removeFromFieldScheme's transition rows): the row is said
    // as holding only if a project of R uses it (ifWorkflowUsed), as for a workflow whose projects could not be read
    const wf = ix.workflowsById.get(ref.workflowId);
    const notAsked = !read.unread && read.hit.length === 0 && hidden.length === 0 && wf !== undefined && workflowProjectsRead(wf) === false
      && workflowProjectIds(ix, ref.workflowId).length === 0;
    const hit = notAsked ? [...newlyById.keys()] : read.hit;
    const unread: UsageUnknown | false = notAsked ? 'notAsked' : read.unread;
    if (hit.length === 0 && hidden.length === 0) continue;
    // a required-field validator on the transition already requires the field: its own row follows (one per transition)
    if (ix.ruleRefsOf(field.id).some((r) => `${r.workflowId}/${r.transitionId}` === key && requiresField(r))) continue;
    const types = hidden.length > 0 ? [hiddenTypes] : hit.map((p) => newlyById.get(p)!.workTypeIds);
    const what = types.some((t) => t === 'all') ? 'issues' : issuesOfTypes(ix, [...new Set(types.flatMap((t) => (t === 'all' ? [] : t)))]);
    const t = q(ref.transitionName);
    const screen = q(ix.screensById.get(screenId)?.name ?? screenId);
    const keys = ix.projectKeys(hit);
    const keysText = hidden.length > 0 ? hiddenLabels(hidden) : keyList(keys);
    const wrap = (row: ImpactItem, outcomes: readonly string[]): ImpactItem => (unread ? ifWorkflowUsed(row, ref, keys, field.name, unread, outcomes)
      : hidden.length > 0 ? ifHiddenLive(row, ref, hidden, field.name, outcomes, S) : row);
    const to = transitionTail(ix, ref.workflowId, ref.transitionId, ref.transitionName, ref.toStatusName);
    const subject = {
      objectKind: 'transition' as const, objectId: key, objectName: transitionObjectName(ix, ref.workflowId, ref.transitionId, ref.transitionName, ref.workflowName), projectKeys: keys,
      what: `Transition ${t}${to} in workflow ${q(ref.workflowName)} shows screen ${screen}${onScreens.has(screenId) ? `, which holds ${q(field.name)}` : ''}`,
      link: linkFor({ kind: 'workflow', workflowName: ref.workflowName, transitionId: ref.transitionId }),
      evidence: transitionScreenEvidence(ix, ref.workflowId, ref.transitionName, screenId, ref.fromList, ref.transitionId),
    };
    if (!onScreens.has(screenId)) {
      const unknown = SET_REQUIRED_TRANSITION_SCREEN_UNKNOWN_VERDICT;
      const row = verdict('workflows', unknown.effect, unknown.rule, subject, unknown.consequence(t, keysText, screen, q(field.name), what), unknown.summary(ref.transitionName, field.name));
      items.push(wrap(row, [`whether ${ref.transitionName} will ask for the field is not known`, 'whether the transition will ask for the field is not known']));
      continue;
    }
    const open = SET_REQUIRED_TRANSITION_SCREEN_VERDICT;
    const row = verdict('workflows', open.effect, open.rule, subject, open.consequence(t, keysText, screen, q(field.name), what), open.summary(ref.transitionName, field.name, what));
    const onSome = what === 'issues' ? '' : ' on some work types';
    items.push(wrap(row, [...named(field.name, (f) => `${ref.transitionName} is expected to ask for ${f}${onSome}`), `the transition is expected to ask for the field${onSome}`]));
  }

  // a required-field validator on the field in a workflow of R already requires it on its transition: nothing new is
  // asked there, but the row lists it (the opposite change lists it too). When the transition's screen holds the field,
  // Jira's transitions metadata now marks it required there as well (seen read-only on the test site: APPS-1's Start work under
  // a scheme that requires Severity)
  const validatorRows = new Set<string>();
  for (const ref of ix.ruleRefsOf(field.id)) {
    if (!requiresField(ref)) continue;
    const key = `${ref.workflowId}/${ref.transitionId}`;
    if (validatorRows.has(key)) continue;
    const { hit, unread } = ruleHitOf(ix, ref.workflowId, newlyById.keys());
    const hidden = hiddenFor(ref.workflowId, hit, unread);
    if (hit.length === 0 && hidden.length === 0) continue;
    validatorRows.add(key);
    const types = hidden.length > 0 ? [hiddenTypes] : hit.map((p) => newlyById.get(p)!.workTypeIds);
    const what = types.some((t) => t === 'all') ? 'issues' : issuesOfTypes(ix, [...new Set(types.flatMap((t) => (t === 'all' ? [] : t)))]);
    const screenId = transitionScreens.get(key)?.screenId ?? ref.transitionScreenId;
    const keys = ix.projectKeys(hit);
    const screenCase = screenId !== null && onScreens.has(screenId) ? 'marks' : screenId !== null && !screensRead ? 'unknown' : 'none';
    const tail = screenCase === 'marks'
      ? `its screen ${q(ix.screensById.get(screenId!)?.name ?? screenId!)} now also marks the field required${what === 'issues' ? '' : ` on ${what}`} (seen in the transitions metadata)`
      : screenCase === 'unknown'
        ? transitionScreenUnknownTail(q(ix.screensById.get(screenId!)?.name ?? screenId!), 'now also marks')
        : 'making it required in the scheme adds nothing there';
    const row = verdict('workflows', 'NONE', 'FS-01', { ...ruleRefSubject(ix, ref, field), projectKeys: keys },
      `Transition ${q(ref.transitionName)} in ${hidden.length > 0 ? hiddenLabels(hidden) : keyList(keys)} already requires ${q(field.name)} through its validator; ${tail}`,
      validatorRowSummary(ref.transitionName, field.name, true, screenCase, what !== 'issues'));
    const outcomes = validatorRowOutcomes(ref.transitionName, field.name, true, screenCase, what !== 'issues');
    items.push(unread ? ifWorkflowUsed(row, ref, keys, field.name, unread, outcomes)
      : hidden.length > 0 ? ifHiddenLive(row, ref, hidden, field.name, outcomes, S) : row);
  }

  if (newly.length > 0) {
    // the live-count JQL covers only the work types that become required now, per project
    const n = numericFieldId(field.id);
    const clause = `${n === null ? field.id : `cf[${n}]`} is EMPTY`;
    const groups = new Map<string, Reach[]>();
    for (const r of newly) {
      const sig = r.workTypeIds === 'all' ? 'all' : [...r.workTypeIds].join(', ');
      groups.set(sig, [...(groups.get(sig) ?? []), r]);
    }
    const scopeOfGroup = (sig: string, group: readonly Reach[]): string =>
      `project in (${jqlKeysOf(group)})${sig === 'all' ? '' : ` AND issuetype in (${sig})`}`;
    const entries = [...groups.entries()];
    const jql = entries.length === 1
      ? `${scopeOfGroup(entries[0]![0], entries[0]![1])} AND ${clause}`
      : `(${entries.map(([sig, group]) => `(${scopeOfGroup(sig, group)})`).join(' OR ')}) AND ${clause}`;
    // the work type is the noun when some become required: 'Bug issues in APPS and issues in ITS without a value in "F"'
    const whoseWords = entries.map(([sig, group]) => `${sig === 'all' ? 'issues' : issuesOfTypes(ix, group[0]!.workTypeIds)} in ${keysOf(group)}`).join(' and ');
    // only the work types that become required: 'Existing "Bug" issues without a value ...' (each project's own when they differ)
    const issuesWords = requiredIssuesWords(ix, newly);
    const edits = editCase(ix, field, newly, transitionScreens.values());
    items.push(verdict('data', 'MAY_CHANGE', 'F-26',
      { ...issuesSubject(ix, field, newly.map((r) => r.projectId), `${whoseWords.charAt(0).toUpperCase()}${whoseWords.slice(1)} without a value in ${q(field.name)}`), evidence: jql, link: linkFor({ kind: 'issues', jql }) },
      `${setRequiredDataLead(issuesWords === 'some issues' ? whoseWords : issuesWords)}; ${edits.text}`, edits.summary));
  }

  // an Update field post function on the field in a workflow of R: one the crawl recorded as clearing the field
  // (clearsItsField) leaves the issues it moves without a value the scheme now requires; for any other the value it
  // sets is not recorded, so the row says what follows if it clears the field (nothing was run either way)
  // A "Copy value from other field" post function that copies into the field, and another app's post function (or a
  // built-in one of a type the app does not know) that names it, may leave it empty too (SET_REQUIRED_WRITING_POST_
  // FUNCTION_VERDICT); any other rule on the field (a condition, a validator that is not a required-field one, a copy
  // from the field) works as before (SET_REQUIRED_RULE_UNCHANGED_VERDICT)
  for (const ref of ix.ruleRefsOf(field.id)) {
    if (requiresField(ref)) continue;
    const clears = clearsItsField(ref);
    const writes = ref.ruleKind !== 'postFunction' ? null
      : clears || isUpdateFieldRule(ref) ? 'update' as const
        : isCopyValueRule(ref) && isBuiltInRule(ref) ? (copiesInto(ref) ? 'copy' as const : null)
          : 'other' as const;
    if (writes === null) {
      const row = ruleUnchangedRow(ix, field, ref, newly.map((r) => r.projectId), true, hiddenFor, S);
      if (row !== null) items.push(row);
      continue;
    }
    const { hit: hitIds, unread } = ruleHitOf(ix, ref.workflowId, newly.map((r) => r.projectId));
    const hit = newly.filter((r) => hitIds.includes(r.projectId));
    const hidden = hiddenFor(ref.workflowId, hitIds, unread);
    if (hit.length === 0 && hidden.length === 0) continue;
    // the issues it can leave without a now-required value: those of the work types that become required now, as the
    // transition-screen row says them ('issues' when every work type does somewhere)
    const typeLists = hidden.length > 0 ? [hiddenTypes] : hit.map((r) => r.workTypeIds);
    const what = typeLists.some((t) => t === 'all') ? 'issues' : issuesOfTypes(ix, [...new Set(typeLists.flatMap((t) => (t === 'all' ? [] : t)))]);
    // a project the app cannot see: which of its edit screens show the field was not read
    const edits = hidden.length > 0 ? 'which edit screens there show the field is not known' : editAsks(ix, field, hit, transitionScreens.values());
    const subject = { ...ruleRefSubject(ix, ref, field), projectKeys: hit.map((r) => r.key) };
    const keysText = hidden.length > 0 ? hiddenLabels(hidden) : keysOf(hit);
    let row: ImpactItem;
    if (writes === 'update') {
      const open = clears ? SET_REQUIRED_CLEARING_POST_FUNCTION_VERDICT : SET_REQUIRED_POST_FUNCTION_VERDICT;
      row = verdict('workflows', open.effect, open.rule, subject, open.consequence(q(ref.transitionName), keysText, q(field.name), edits, what), open.summary(ref.transitionName, field.name, what));
    } else {
      const open = SET_REQUIRED_WRITING_POST_FUNCTION_VERDICT;
      const how = writes === 'copy' ? { kind: 'copy' as const }
        : { kind: 'other' as const, words: isBuiltInRule(ref) ? `a ${q(ruleTypeLabel(ref.ruleType, ref.ruleSubType))} post function` : "another app's post function" };
      row = verdict('workflows', open.effect, open.rule, subject, open.consequence(q(ref.transitionName), keysText, q(field.name), edits, what, how),
        open.summary(ref.transitionName, field.name, what, writes === 'copy'));
    }
    const outcomes = [`${ref.transitionName} may leave ${what} without a required value`, `${ref.transitionName} may leave some issues without a required value`, 'the transition may leave some issues without a required value'];
    items.push(unread ? ifWorkflowUsed(row, ref, hit.map((r) => r.key), field.name, unread, outcomes)
      : hidden.length > 0 ? ifHiddenLive(row, ref, hidden, field.name, outcomes, S) : row);
  }

  const newlyOf = new Map(newly.map((r) => [r.projectId, r]));
  for (const rt of ix.snapshot.requestTypes) {
    const r = newlyOf.get(rt.projectId);
    if (!r) continue;
    // a request type whose work type is recorded and already required by the scheme asks nothing new, also where the
    // project's work types were not read (its reach is then every work type): the scheme row says it stays as it is
    if (rt.issueTypeId !== null && requiredForWorkType(scope.item, rt.issueTypeId)) continue;
    // a form that already requires the field, or supplies it as a hidden preset, asks nothing new
    if (rt.requiredFieldIds.includes(field.id) || rt.hiddenFieldIds.includes(field.id)) continue;
    const portal = onPortal(rt);
    const form = portal ? 'portal form' : 'request form';
    const F = q(field.name);
    if (rt.portalFieldIds.includes(field.id)) {
      // the form shows the field as optional: it is expected to ask for it once the scheme requires it
      if (rt.issueTypeId !== null && r.workTypeIds !== 'all' && !r.workTypeIds.includes(rt.issueTypeId)) continue;
      const open = SET_REQUIRED_OPTIONAL_ON_FORM_VERDICT;
      if (r.workTypeIds !== 'all' && rt.issueTypeId === null) {
        // the change names work types and the crawl did not record the request type's: the condition opens the sentence,
        // and the summary keeps it, as the rows for a form that does not show the field do
        const ifTypes = issuesOfTypes(ix, r.workTypeIds, 'or');
        items.push(verdict('portal', open.effect, open.rule, requestTypeSubject(rt, field, ix),
          `If the request type creates ${ifTypes}: ${lowerFirst(open.consequence(q(rt.name), form, F))}; the crawl did not record its work type`,
          fit(`The form may require the field if it creates ${ifTypes}`, 'The form may require the field (its work type was not recorded)')));
        continue;
      }
      items.push(verdict('portal', open.effect, open.rule, requestTypeSubject(rt, field, ix), open.consequence(q(rt.name), form, F), open.summary()));
      continue;
    }
    // E5 tested a platform REST create only (POST /rest/api/3/issue): the portal, the JSM request API and the email
    // channel were not tested. What was seen comes first; what follows for the form is said as expected
    const refused = `Jira refuses a create without ${F} (${requiredFieldAnswer(field.name)})`;
    const untested = portal ? 'the portal and email were not tested' : 'the form itself was not tested; it has no request type group, so customers never see it';
    const portalWhy = `${refused}, and the ${form} of ${q(rt.name)} does not show the field, so requests raised through that form cannot supply it and are expected to be refused (${untested}); ${REST_CREATE_STILL_WORKS}`;
    // the change names work types and the crawl did not record the request type's: each row below holds only if it
    // creates one of them, so the condition opens the sentence, the row is MAY_CHANGE, and the summary keeps the
    // condition (and, for a form customers never see, the doubt about which channels use it)
    const unknownType = r.workTypeIds !== 'all' && rt.issueTypeId === null;
    if (r.workTypeIds !== 'all' && rt.issueTypeId !== null && !r.workTypeIds.includes(rt.issueTypeId)) continue;
    const ifTypes = r.workTypeIds === 'all' ? '' : issuesOfTypes(ix, r.workTypeIds, 'or');
    const push = (effect: Effect, consequence: string, summary: string): void => {
      items.push(unknownType
        ? verdict('portal', 'MAY_CHANGE', 'F-28', requestTypeSubject(rt, field, ix),
          `If the request type creates ${ifTypes}: ${lowerFirst(consequence)}; the crawl did not record its work type`,
          portal
            ? fit(`Requests may be refused if it creates ${ifTypes}`, 'Requests may be refused (its work type was not recorded)')
            : fit(`If it creates ${ifTypes} and a channel uses its form, requests may be refused`,
              'If a channel uses its form, its requests may be refused (its work type was not recorded)'))
        : verdict('portal', effect, 'F-28', requestTypeSubject(rt, field, ix), consequence, summary));
    };
    const shows = createsShowField.get(rt.projectId);
    if (!portal && shows !== undefined) {
      // a form customers never see, in a project whose create screen offers the field: which channels use it was not read
      const open = SET_REQUIRED_HIDDEN_FORM_VERDICT;
      push(open.effect, open.consequence(q(rt.name), refused, shows), open.summary());
      continue;
    }
    if (!portal && createsUnrecorded.has(rt.projectId)) {
      // a form customers never see, in a project whose create screens the crawl did not record: not known, so MAY_CHANGE
      const open = SET_REQUIRED_NO_GROUP_UNRECORDED_VERDICT;
      push(open.effect, open.consequence(q(rt.name), refused, rt.projectKey, createsScreensUnlisted.has(rt.projectId)), open.summary());
      continue;
    }
    if (!portal) {
      // a form customers never see, in a project whose create screens do not all offer the field either (README Verdict table: MAY_CHANGE, as the hidden-form row: which channels use the form was not read)
      const lack = createsLack.get(rt.projectId) ?? `the create screens of ${rt.projectKey} do not all show the field`;
      const open = SET_REQUIRED_NO_GROUP_FORM_VERDICT;
      push(open.effect, open.consequence(q(rt.name), refused, lack), open.summary());
      continue;
    }
    push('BREAKS', portalWhy, 'Requests raised through its portal form are expected to be refused');
  }

  const actions = createActionsOf(ix);
  for (const action of actions ?? []) {
    if (action.setFieldIds.includes(field.id)) continue;
    const global = action.projectIds.length === 0;
    const hit = global ? newly.map((r) => r.projectId) : action.projectIds.filter((p) => newlyOf.has(p));
    if (hit.length === 0) continue;
    const typed = action.issueTypeIds.length === 0 || hit.some((p) => {
      const w = newlyOf.get(p)?.workTypeIds ?? [];
      return w === 'all' || action.issueTypeIds.some((t) => w.includes(t));
    });
    if (!typed) continue;
    const keys = ix.projectKeys(hit);
    items.push(verdict('automation', global ? 'MAY_CHANGE' : 'BREAKS', 'F-27', {
      objectKind: 'automationRule', objectId: action.ruleId, objectName: action.ruleName, projectKeys: keys,
      what: `Rule ${q(action.ruleName)} has a Create issue action ${global ? '(global rule)' : `in ${keyList(keys)}`} that does not set ${q(field.name)}`,
      link: null, evidence: `sets: ${action.setFieldIds.join(', ') || 'no custom field'}`,
    }, global
      ? `If the rule creates issues in ${keyList(keys)}, its Create issue action fails: it does not set the now-required field`
      : "The rule's Create issue action fails: it does not set the now-required field",
    global ? 'Its Create issue action may fail: it does not set the now-required field' : 'Its Create issue action fails: it does not set the now-required field'));
  }
  return items;
}
