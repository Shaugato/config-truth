// Verdicts for taking a field off one screen (removeFromScreen) and for hiding it in one field configuration (hide).
import type { AutomationRef, FieldRec, WorkflowRuleRef } from '../model/types';
import { FIELD_SCHEMES_REFUSAL } from './field-model';
import { isAvailable, type Requirement, type ScreenChain, type SnapshotIndex } from './index';
import {
  automationRuleSubject, automationRules, boardRowSubject, boardShownIds, boardSubject, chainText, configItemSubject, isEditOrCreateAction, jqlSources, jqlSourceSubject,
  orList, projectSubject, q, requestTypeSubject, ruleRefSubject, screenSubject, unsureSchemeWords, workTypeWords, issuesOfTypes, verdict, workflowProjectIds,
  ifWorkflowUsed, ruleHitOf, usageUnreadWords, workflowUsageUnreadWhy, hiddenLabels, ifHiddenLive, workflowHiddenProjects, transitionScreenEvidence, transitionObjectName, transitionTail,
} from './dependents';
import { hiddenMayHaveField } from './change-delete';
import { linkFor } from './links';
import { transitionsShowingScreen, workflowProjectsRead } from '../crawl/transition-screens';
import type { Subject } from './dependents';
import { isFieldChangedValidator, requiresField, ruleTypeLabel } from './rule-words';
import type { ImpactItem } from './types';
import { onDeadProjects } from './dead-projects';
import { anyMaybeLive, intersectCovers, jqlCoverIds, maybeLiveProjectParts, requiresFieldValue, whereNamesField } from './jql-scope';
import type { MaybeLiveValues } from './jql-scope';
import { CONFIG_WORK_TYPES_NOT_KEPT, HIDE_BOARD_VERDICT, HIDE_JQL_OUTSIDE_HIDDEN_EVERYWHERE, HIDE_JQL_VERDICT, HIDE_PORTAL_VERDICT, JQL_OUTSIDE_CHANGE, JQL_OUTSIDE_MAYBE_LIVE, HIDE_VALIDATOR_VERDICT, REMOVE_FROM_SCREEN_UNKNOWN, RULE_NOT_RUN, SCREEN_SCHEME_WORK_TYPES_NOT_KEPT, UI_CREATE_EXPECTED_TO_FAIL, UI_CREATE_FAILS, createRefused } from './verdicts';
import { FIELD_SCHEMES_REFUSAL_SUMMARY, fit, keyList, named } from './summary';

const SCREEN_OPERATION_VERBS: readonly [string, string][] = [['create', 'creating'], ['edit', 'editing'], ['view', 'viewing']];

/**
 * Where users lose the field, from the screen-scheme operations the screen is mapped to in the project: 'on this screen
 * when creating issues', '... when editing or viewing issues', '... when creating, editing or viewing issues'; 'on this
 * screen' alone when no operation is known.
 */
export function whenShown(ops: readonly string[]): string {
  const verbs = SCREEN_OPERATION_VERBS.filter(([op]) => ops.includes(op)).map(([, verb]) => verb);
  return verbs.length === 0 ? 'on this screen' : `on this screen when ${orList(verbs)} issues`;
}

/** The error an Edit issue / Create issue action logs when a field it sets is not on the screen (Atlassian KB). */
export const SET_FIELDS_ERROR = "Some of the set fields aren't available";

/**
 * [E5] On a field-schemes site a REST edit set a field that was on no screen and that the project's field scheme
 * required (for every work type); a REST edit of a field the scheme leaves optional and no screen holds was not tried,
 * so for such a project the route is only "may" (a field-configuration site refuses that edit with "cannot be set. It
 * is not on the appropriate screen, or unknown."). The "; " clause a removeFromScreen workflow row ends on: the same
 * words for the same projects, so a transition item merged from two rows says it once (onePerObject says each "; "
 * clause once). `what` is 'it first' or 'the field'. Projects whose requirement is unknown (none named, a project the
 * app cannot see) count as optional.
 */
function restEditNote(ix: SnapshotIndex, field: FieldRec, projectIds: readonly string[], what: string): string {
  const requires = (p: string): boolean => {
    const req = ix.requirementIn(field.id, p);
    return req !== null && req.workTypeIds === 'all' && req.someWorkTypes !== true;
  };
  const firm = projectIds.filter(requires);
  const loose = projectIds.filter((p) => !requires(p));
  const seen = "Jira accepted a REST edit of a field on no screen that the project's field scheme required";
  const untested = "not tested for a field the project's field scheme leaves optional";
  if (firm.length > 0 && loose.length === 0) return `; a REST edit can still set ${what} (${seen})`;
  if (firm.length === 0) return `; a REST edit may still set ${what} (${untested}: ${seen})`;
  return `; a REST edit can still set ${what} in ${keyList(ix.projectKeys(firm))} (${seen}), and may in ${keyList(ix.projectKeys(loose))} (${untested})`;
}

/** The operations whose screen this chain shows: those mapped to it, plus any the scheme leaves to its default screen. */
function operationsShown(chain: ScreenChain): string[] {
  const ops = new Set<string>();
  for (const op of ['create', 'edit', 'view'] as const) {
    if (chain.operations.includes(op) || (chain.operations.includes('default') && chain.scheme.screens[op] === null)) ops.add(op);
  }
  return [...ops];
}

/** The screens (names, quoted) that show the field for edit in the project, leaving out one screen when given. */
export function editScreensHolding(ix: SnapshotIndex, field: FieldRec, projectId: string, exceptScreenId: string | null = null): string[] {
  return [...new Set(ix.screenUsesOf(field.id)
    .filter((u) => u.screenId !== exceptScreenId)
    .flatMap((u) => ix.screenChains(u.screenId).filter((c) => c.projectId === projectId && operationsShown(c).includes('edit')))
    .map((c) => q(c.screen?.name ?? c.screenId)))];
}

/** Edit/Create issue actions on the field in rules that run in one of the projects: scoped to one of them, or global. */
export function editCreateActionsIn(ix: SnapshotIndex, field: FieldRec, projectIds: ReadonlySet<string>): { ref: AutomationRef; hit: string[] }[] {
  const out: { ref: AutomationRef; hit: string[] }[] = [];
  for (const ref of ix.automationRefsOf(field.id)) {
    if (!isEditOrCreateAction(ref)) continue;
    const hit = ref.projectIds.length === 0 ? [...projectIds] : ref.projectIds.filter((p) => projectIds.has(p));
    if (hit.length > 0) out.push({ ref, hit });
  }
  return out;
}

/** The Edit/Create actions of editCreateActionsIn, one entry per rule (its actions' projects joined). */
export function editCreateRulesIn(ix: SnapshotIndex, field: FieldRec, projectIds: ReadonlySet<string>): { subject: Subject; hit: string[] }[] {
  const hits = editCreateActionsIn(ix, field, projectIds);
  return automationRules(hits.map((h) => h.ref)).map((rule) => {
    const hit = [...new Set(hits.filter((h) => h.ref.ruleId === rule.ruleId).flatMap((h) => h.hit))];
    return { subject: { ...automationRuleSubject(ix, rule, field), projectKeys: ix.projectKeys(hit) }, hit };
  });
}

/**
 * The projects a set of AND-ed JQL texts can return issues from, for one field (jqlCoverIds on each, the others counted
 * as AND-ed to it, intersected); null when none of them bounds it (no text, or only project values the snapshot cannot
 * resolve).
 */
function andedCover(ix: SnapshotIndex, field: FieldRec, texts: readonly (string | null | undefined)[]): string[] | null {
  const js = texts.filter((t): t is string => t !== null && t !== undefined && t.trim() !== '');
  if (js.length === 0) return null;
  return intersectCovers(js.map((j, k) => jqlCoverIds(ix, j, field, js.filter((_, m) => m !== k))));
}

/**
 * How a JQL text (with the texts AND-ed to it) uses the field: 'sortOnly' when no where clause names it, so it names
 * the field only in ORDER BY; 'value' when its where clause can match only issues holding a value in the field
 * (requiresFieldValue); 'other' otherwise (`F is EMPTY`, a clause on the field OR-ed with others).
 */
export type JqlFieldUse = 'sortOnly' | 'value' | 'other';

export function jqlFieldUse(ix: SnapshotIndex, field: FieldRec, texts: readonly (string | null | undefined)[]): JqlFieldUse {
  const js = texts.filter((t): t is string => t !== null && t !== undefined && t.trim() !== '');
  if (!js.some((t) => whereNamesField(ix, t, field))) return 'sortOnly';
  return js.some((t) => requiresFieldValue(ix, t, field)) ? 'value' : 'other';
}

/**
 * The row a hide or narrowContext JQL text gets, from the projects of the change's reach its JQL can return issues from
 * (`hit`: null when its project clause cannot be resolved), those it can return issues from at all (`cover`), and how
 * it uses the field (`use`). `board`: the row is a board's (its words say what the board shows). `maybeLive`: the
 * values its project clauses name beside the projects they resolve that may be live projects the app cannot browse
 * (jql-scope.ts maybeLiveProjectParts, split by where they are named), which `cover` leaves out.
 */
export type JqlTextRow = (hit: string[] | null, cover: string[] | null, board: boolean, use: JqlFieldUse, maybeLive: MaybeLiveValues) => { effect: ImpactItem['effect']; rule: string; consequence: string; summary: string };

/**
 * One item per JQL text that names the field, and one per board built on a filter among them, for changes that leave
 * the JQL text as it is (hide, narrowContext). Each text's row comes from `row`, given the projects of `affected` (the
 * projects the change reaches) its JQL can return issues from: a filter's, quick filter's or sub-filter's own where
 * clause, AND-ed with the board's filter and sub-filter for a quick filter or a board (jqlCoverIds, the same rule as
 * removeFromFieldScheme's rows), so a text whose project clause rules out every project the change reaches can say
 * nothing changes for it.
 */
export function jqlTextItems(ix: SnapshotIndex, field: FieldRec, affected: readonly string[], row: JqlTextRow): ImpactItem[] {
  const items: ImpactItem[] = [];
  const sources = jqlSources(ix.jqlRefsOf(field.id));
  const filterIds = new Set(sources.filter((s) => s.sourceKind === 'filter' && ix.filtersById.has(s.sourceId)).map((s) => s.sourceId));
  const hitOf = (cover: string[] | null): string[] | null => (cover === null ? null : affected.filter((p) => cover.includes(p)));
  const boardTexts = (boardId: string, quickJql: string | null = null): (string | null | undefined)[] => {
    const board = ix.boardsById.get(boardId);
    if (!board) return [];
    const filter = board.filterId === null ? undefined : ix.filtersById.get(board.filterId);
    return [filter?.jql, board.subFilterJql, quickJql];
  };
  // a board whose filter and sub-filter both name the field gets one item that says so once
  const bothBoards = new Set<string>();
  for (const source of sources) {
    const subject = jqlSourceSubject(ix, source, field);
    if (!subject) continue;
    if (source.sourceKind === 'board_sub_filter') {
      const board = ix.boardsById.get(source.sourceId);
      if (board && board.filterId !== null && filterIds.has(board.filterId)) {
        bothBoards.add(board.id);
        continue;
      }
    }
    const texts = source.sourceKind === 'filter' ? [ix.filtersById.get(source.sourceId)?.jql]
      : source.sourceKind === 'board_sub_filter' ? boardTexts(source.sourceId)
        : boardTexts(source.sourceId, ix.boardsById.get(source.sourceId)?.quickFilters.find((f) => f.id === source.subId)?.jql ?? null);
    const cover = andedCover(ix, field, texts);
    const r = row(hitOf(cover), cover, source.sourceKind === 'board_sub_filter', jqlFieldUse(ix, field, texts), maybeLiveProjectParts(ix, texts));
    items.push(onDeadProjects(ix, verdict('jql', r.effect, r.rule, subject, r.consequence, r.summary)));
  }
  for (const board of ix.snapshot.boards) {
    if (board.filterId === null || !filterIds.has(board.filterId)) continue;
    const filter = ix.filtersById.get(board.filterId);
    const both = bothBoards.has(board.id);
    const evidence = both ? `${filter?.jql ?? ''}; sub-filter: ${board.subFilterJql ?? ''}` : filter?.jql ?? null;
    const cover = andedCover(ix, field, boardTexts(board.id));
    const r = row(hitOf(cover), cover, true, jqlFieldUse(ix, field, boardTexts(board.id)), maybeLiveProjectParts(ix, boardTexts(board.id)));
    const lower = `${r.consequence.charAt(0).toLowerCase()}${r.consequence.slice(1)}`;
    items.push(onDeadProjects(ix, verdict('boards', r.effect, r.rule,
      boardSubject(ix, board, `Board ${q(board.name)} is built on filter ${q(filter?.name ?? board.filterId)}, which names ${q(field.name)}${both ? ', and its sub-filter names it too' : ''}`, evidence, field),
      both ? `The board shows what its filter and sub-filter return: ${lower}` : `The board shows what its filter returns: ${lower}`, r.summary)));
  }
  return items;
}

/**
 * The summary of an F-30 row: issues without a value can no longer complete the transition from Jira's screens (or may
 * not). `some`: the sentence names the work types the field is on in a project (inWords), so only some issues there
 * are held up, and the summary says "Some issues".
 */
function blockSummary(transition: string, fieldName: string, may: boolean, some = false): string {
  const verb = may ? 'may no longer complete' : 'can no longer complete';
  const who = some ? 'Some issues' : 'Issues';
  return fit(...named(fieldName, (f) => `${who} without ${f} ${verb} ${transition} from Jira's screens`),
    `${who} without a value ${verb} the transition from Jira's screens`);
}

// 'issues', '"Bug" and "Task" issues', 'issues of issue type 10010' (dependents.ts, where workTypeWords is)
export { issuesOfTypes };

/**
 * What a removeFromScreen workflow row adds when it names work types (inWords): the report's Not covered then says
 * which work type uses which workflow was not read (text.ts WORKFLOW_WORK_TYPES_LINE; engine.ts impactOf looks for it).
 */
export const WORKFLOW_WORK_TYPES_NOT_READ = 'which work type uses which workflow was not read';

/** Why the field is not available in the project, by field model: its field scheme, or its contexts. */
function notAvailableWhy(ix: SnapshotIndex, field: FieldRec, projectId: string, key: string): string {
  if (ix.schemesSite) {
    const scheme = ix.schemeOfProject(projectId);
    if (!scheme) return `it uses no field scheme`;
    return scheme.fieldIds.includes(field.id)
      ? `its field scheme ${q(scheme.name)} holds the field only on work types ${key} does not have`
      : `its field scheme ${q(scheme.name)} does not hold the field`;
  }
  return `no context of ${q(field.name)} covers ${key}`;
}

/**
 * Why the crawl cannot tell whether the field is available in these projects, by field model: on a field-schemes site a
 * project on no recorded scheme, one listed on several schemes that do not agree about the field, or one whose scheme
 * leaves out a field that Jira may make available outside the field schemes (SnapshotIndex.availabilityUnplaced), or a
 * field that the crawl's outside-scheme warning lists in more projects than it names (SnapshotIndex.outsideUncounted).
 */
export function unknownWhy(ix: SnapshotIndex, projectIds: readonly string[], fieldId: string): string {
  const keys = (ids: readonly string[]): string => keyList(ix.projectKeys(ids));
  // a field-schemes site whose field schemes were not read: the contexts do not decide there, so they are not the reason
  if (ix.schemesUnread) return "the crawl could not read the site's field schemes";
  if (ix.fieldModel !== 'fieldSchemes') return `the field's contexts were not all read, and none read covers ${keys(projectIds)}`;
  const several = projectIds.filter((p) => ix.unsureScheme(p));
  const none = projectIds.filter((p) => !ix.unsureScheme(p) && ix.schemeOfProject(p) === null);
  // a project on one recorded scheme that leaves the field out: the field is in no field scheme a project uses, but
  // Jira may make it available outside them (SnapshotIndex.availabilityUnplaced), or Jira lists it outside field schemes
  // in more projects than the crawl's warning names (SnapshotIndex.outsideUncounted)
  const outside = projectIds.filter((p) => !ix.unsureScheme(p) && ix.schemeOfProject(p) !== null);
  const outsideWords = ix.availabilityUnplaced(fieldId) === null && ix.outsideUncounted(fieldId)
    ? `Jira lists the field as available outside field schemes in more projects than the crawl named (see the crawl status), and ${keys(outside)} may be among them`
    : `no field scheme a project uses holds the field, and the crawl could not tell whether Jira makes it available in ${keys(outside)} anyway`;
  return [
    ...(none.length > 0 ? [`the crawl found no field scheme for ${keys(none)}`] : []),
    ...(several.length > 0 ? [unsureSchemeWords(ix, several)] : []),
    ...(outside.length > 0 ? [outsideWords] : []),
  ].join(', and ');
}

/**
 * Where the field is required in a project whose create screens include this one. For a project listed on more than
 * one field scheme (the crawl cannot tell which one Jira uses), each scheme listing it is asked: when they do not all
 * give the same requirement, the requirement of the first that requires the field is returned with the names of the
 * schemes that give it (`onlyIf`), so the row can say it holds only if the project uses one of them.
 */
function createRequirement(ix: SnapshotIndex, field: FieldRec, projectId: string): { requirement: Requirement | null; onlyIf: string[] | null } {
  const first = ix.requirementIn(field.id, projectId);
  if (ix.fieldModel !== 'fieldSchemes' || !ix.unsureScheme(projectId)) return { requirement: first, onlyIf: null };
  const under = ix.schemesListing(projectId).map((scheme) => ({ scheme, req: ix.requirementUnder(scheme, field.id, projectId) }));
  const sig = (r: Requirement | null): string => (r === null ? 'none' : r.workTypeIds === 'all' ? 'all' : [...r.workTypeIds].sort().join(','));
  if (under.every((u) => sig(u.req) === sig(under[0]?.req ?? null))) return { requirement: first, onlyIf: null };
  const requiring = under.find((u) => u.req !== null);
  if (!requiring) return { requirement: null, onlyIf: null };
  const same = under.filter((u) => sig(u.req) === sig(requiring.req)).map((u) => q(u.scheme.name));
  return { requirement: requiring.req, onlyIf: same };
}

export function removeFromScreenItems(ix: SnapshotIndex, field: FieldRec, screenId: string): ImpactItem[] {
  const items: ImpactItem[] = [];
  const screen = screenSubject(ix, screenId, field);
  const onScreen = ix.screenUsesOf(field.id).some((u) => u.screenId === screenId);
  if (!onScreen && !ix.screensReadFor(field.id)) {
    // the field's screens were not listed: no row proves it is off this screen, so nothing is claimed either way
    const open = REMOVE_FROM_SCREEN_UNKNOWN;
    items.push(verdict('screens', 'MAY_CHANGE', 'F-32', { ...screen, what: `The screens of ${q(field.name)} were not listed, so whether screen ${q(screen.objectName)} holds it is not known` },
      open.consequence, open.summary));
    return items;
  }
  if (!onScreen) {
    items.push(verdict('screens', 'NONE', 'F-32', { ...screen, what: `${q(field.name)} is not on screen ${q(screen.objectName)}` }, 'Nothing changes: the field is not on this screen',
      'Not affected: the field is not on this screen'));
    return items;
  }
  // the transitions that show this screen (each workflow record lists them; null for a snapshot stored before): the
  // screen row names the live projects of their workflows too (screenSubject, as every change kind's screen row does),
  // and each transition gets a row below
  const showing = transitionsShowingScreen(ix.snapshot.workflows, screenId);
  items.push(verdict('screens', 'COSMETIC', 'F-32', screen, 'The field leaves the screen', 'The field leaves the screen'));

  const chains = ix.screenChains(screenId);
  const editProjects = new Set<string>();
  const createProjects = new Set<string>();
  const shown = new Map<string, string[]>();
  // projects where the crawl could not tell whether the field is available
  const unsure = new Set<string>();
  for (const projectId of ix.screenProjectIds(screenId)) {
    const own = chains.filter((c) => c.projectId === projectId);
    const ops = [...new Set(own.flatMap(operationsShown))];
    const project = ix.projectsById.get(projectId);
    // a project where the field is not available never showed it on any screen: its field scheme does not hold it
    // (field-schemes sites), or no context of the field covers the project (field-configuration sites: Jira shows a
    // field only where a context applies)
    const available = isAvailable(ix.availabilityIn(field.id, projectId));
    if (available === false) {
      if (project) {
        items.push(verdict('screens', 'NONE', 'F-10',
          projectSubject(project, `Project ${project.key} reaches screen ${q(screen.objectName)} through its screen schemes`, own.map((c) => chainText(c, ix)).join('; ')),
          `Nothing changes in ${project.key}: ${notAvailableWhy(ix, field, projectId, project.key)}, so users there never saw it`,
          fit(`Not affected: the field is not available in ${project.key}`, 'Not affected: the field is not available in this project')));
      }
      continue;
    }
    if (available === 'unknown') unsure.add(projectId);
    if (ops.includes('edit')) editProjects.add(projectId);
    if (ops.includes('create')) createProjects.add(projectId);
    shown.set(projectId, ops);
  }

  // one item per project: where the field is required and this is the create screen, the BREAKS row says both
  for (const [projectId, ops] of shown) {
    const project = ix.projectsById.get(projectId);
    if (!project) continue;
    const own = chains.filter((c) => c.projectId === projectId).map((c) => chainText(c, ix)).join('; ');
    const unseen = `users in ${project.key} no longer see the field ${whenShown(ops)}`;
    const doubtful = unsure.has(projectId);
    // a project listed on several field schemes that disagree about requiring the field: the requirement is only possible
    const { requirement, onlyIf } = createProjects.has(projectId) ? createRequirement(ix, field, projectId) : { requirement: null, onlyIf: null };
    const reaches = `Project ${project.key} reaches screen ${q(screen.objectName)} through its screen schemes`;
    if (requirement === null) {
      items.push(doubtful
        ? verdict('screens', 'MAY_CHANGE', 'F-10', projectSubject(project, reaches, own),
          `Whether users in ${project.key} see the field is unknown: ${unknownWhy(ix, [projectId], field.id)}; if they do, they no longer see it ${whenShown(ops)}`,
          fit(`Users in ${project.key} may no longer see the field on this screen`, 'Users there may no longer see the field on this screen'))
        : verdict('screens', 'COSMETIC', 'F-10', projectSubject(project, reaches, own), `U${unseen.slice(1)}`,
          fit(`Users in ${project.key} no longer see the field on this screen`, 'Users there no longer see the field on this screen')));
      continue;
    }
    // a field that is required where this screen is the create screen can no longer be filled when an issue is created
    const others = ix.createScreensOf(projectId).filter((c) => c.screenId !== screenId);
    const S = q(screen.objectName);
    const requiredBy = onlyIf === null ? `is required in ${project.key} by ${requirement.source}` : `is required in ${project.key} if it uses ${orList(onlyIf)}`;
    const subject = projectSubject(project, `${q(field.name)} ${requiredBy}${requirement.workTypeIds === 'all' ? '' : ` for ${workTypeWords(ix, requirement.workTypeIds)}`}, and screen ${S} is ${others.length === 0 ? 'its' : 'one of its'} create screen${others.length === 0 ? '' : 's'}`, own);
    // required for some work types only (field scheme or context) while other create screens exist, or required in only
    // some of the project's field configurations, or the field's availability there is unknown: MAY_CHANGE
    const someTypes = requirement.workTypeIds !== 'all' && others.length > 0;
    if (someTypes || requirement.someWorkTypes === true || doubtful || onlyIf !== null) {
      const who = requirement.someWorkTypes === true
        ? `issues whose work type uses ${requirement.source}`
        : issuesOfTypes(ix, requirement.workTypeIds);
      const unread = [
        ...(requirement.someWorkTypes === true ? [CONFIG_WORK_TYPES_NOT_KEPT] : []),
        ...(others.length > 0 ? [SCREEN_SCHEME_WORK_TYPES_NOT_KEPT] : []),
      ];
      // the scheme note says why the project is in doubt, so the availability note is not said again
      const notes = [
        ...unread,
        ...(onlyIf !== null ? [`${unsureSchemeWords(ix, [projectId])}, so this holds there only if it uses ${orList(onlyIf)}`]
          : doubtful ? [`whether the field applies in ${project.key} is unknown (${unknownWhy(ix, [projectId], field.id)})`] : []),
      ];
      items.push(verdict('screens', 'MAY_CHANGE', 'F-26', subject,
        `${createRefused(who, project.key, field.name)}; if they are created on ${S}, which no longer shows the field, ${UI_CREATE_FAILS('creating them')}; ${notes.join('; ')}; ${unseen}`,
        fit(...named(field.name, (f) => `Some creates in ${project.key} may fail: ${f} is required but leaves this screen`),
          'Some creates may fail: the field is required but leaves this screen')));
      continue;
    }
    const creating = others.length === 0 ? 'creating them' : 'creating them on this screen';
    const what = issuesOfTypes(ix, requirement.workTypeIds);
    // E5 (field-schemes site): with the field required in the project's scheme and on no create screen, Jira's create
    // metadata does not list it. Only when this was the project's only create screen; another create screen may still
    // hold it for the work types that use it
    const createMeta = others.length === 0 && ix.schemesSite ? ", and integrations that read Jira's create metadata are not told about it" : '';
    items.push(verdict('screens', 'BREAKS', 'F-26', subject,
      `${createRefused(what, project.key, field.name)}, and ${q(field.name)} is no longer on the create screen ${S}, ${UI_CREATE_EXPECTED_TO_FAIL(creating)}; creates through the API or automation must set it${createMeta}; ${unseen}`,
      // a fallback keeps the work types' limit ("some work types") whenever the sentence names work types. "the create
      // screen" only when this is the project's only one: with others, creates on another create screen that holds the
      // field still work, so the summary speaks of creates on this screen
      others.length === 0
        ? fit(...named(field.name, (f) => `Creating ${what} in ${project.key} is refused without ${f}, now off the create screen`),
          ...(what === 'issues'
            ? [...named(field.name, (f) => `Creates in ${project.key} are refused without ${f}, now off the create screen`), 'Creates without the field are refused, and it leaves the create screen']
            : [...named(field.name, (f) => `Creates of some work types in ${project.key} are refused without ${f}, now off the create screen`),
              'Creates of some work types are refused without the field, now off the create screen']))
        : fit(...named(field.name, (f) => `Creating ${what} in ${project.key} on this screen is refused without ${f}, now off it`),
          ...(what === 'issues'
            ? [...named(field.name, (f) => `Creates in ${project.key} on this screen are refused without ${f}, now off it`), 'Creates on this screen are refused without the field, now off it']
            : [...named(field.name, (f) => `Creates of some work types in ${project.key} on this screen are refused without ${f}`),
              'Creates of some work types on this screen are refused without the field']))));
  }

  // another screen of the project that still holds the field for edit
  const otherEditScreens = (projectId: string): string[] => editScreensHolding(ix, field, projectId, screenId);
  // a required-field validator does not check a field that is not available in the project: on a field-schemes site
  // it skips a field the project's scheme does not hold (E2, E3); on a field-configuration site a field no context
  // covers is shown on no screen there, so with ignoreContext on the validator skips it [D], and with it off it already
  // asked for a value no screen there could give: either way taking the field off this screen changes nothing there
  const holdsIn = (projectId: string): boolean | 'unknown' => isAvailable(ix.availabilityIn(field.id, projectId));
  // where the field is available only on some work types of a project, the validator skips it on the others (the same
  // basis as above), so the sentence names those work types, as the F-26 row does: 'in ITS and on Bug issues in APPS
  // (which work type uses which workflow was not read)'; 'in APPS, ITS' when every work type has it
  const inWords = (projectIds: readonly string[]): string => {
    const whole: string[] = [];
    const some = new Map<string, string[]>();
    for (const p of projectIds) {
      const a = ix.availabilityIn(field.id, p);
      if (a === 'all' || a === 'unknown' || a.length === 0) whole.push(p);
      else {
        const sig = [...a].sort().join(',');
        some.set(sig, [...(some.get(sig) ?? []), p]);
      }
    }
    const parts = [
      ...(whole.length > 0 ? [`in ${keyList(ix.projectKeys(whole))}`] : []),
      ...[...some.entries()].map(([sig, ids]) => `on ${issuesOfTypes(ix, sig.split(','))} in ${keyList(ix.projectKeys(ids))}`),
    ];
    return `${parts.join(' and ')}${some.size === 0 ? '' : ` (${WORKFLOW_WORK_TYPES_NOT_READ})`}`;
  };
  // whether inWords names work types for any of these projects (the field is on only some work types there)
  const namesSomeTypes = (projectIds: readonly string[]): boolean => projectIds.some((p) => {
    const a = ix.availabilityIn(field.id, p);
    return a !== 'all' && a !== 'unknown' && a.length > 0;
  });
  // E5: on a field-schemes site a REST edit still set a field that the project's scheme holds but no screen shows; on a
  // field-configuration site Jira refuses a REST edit of a field off the edit screen ("cannot be set. It is not on the
  // appropriate screen"), so nothing is claimed there
  const restEdit = ix.schemesSite;
  const onFieldScreens = new Set(ix.screenUsesOf(field.id).map((u) => u.screenId));

  // a validator on the field other than a required-field one, on a transition whose own screen is the one losing the
  // field, in the workflow's projects where the field is available (elsewhere the screen never showed it). A "Field
  // changed" validator passes only when the field changes during the transition, which Jira's screens then give no way
  // to do, so every issue is expected to be refused there (documented, not tested); for any other check (a pattern, a
  // single value, a date comparison) an issue whose value fails it can no longer fix it on the transition's screen. Other
  // edit screens do not help a "Field changed" validator: the change must happen during the transition
  const checkRow = (ref: WorkflowRuleRef): ImpactItem | null => {
    const t = q(ref.transitionName);
    const F = q(field.name);
    const wf = ix.workflowsById.get(ref.workflowId);
    const why = wf ? workflowUsageUnreadWhy(ix, ref.workflowId) : null;
    const where = wf && why === null ? workflowProjectIds(ix, ref.workflowId).filter((p) => holdsIn(p) !== false) : [];
    const hidden = wf && why === null && where.length === 0 ? hiddenMayHaveField(ix, workflowHiddenProjects(ix, ref.workflowId), field) : [];
    if (wf && why === null && where.length === 0 && hidden.length === 0) return null;
    const inKeys = where.length > 0 ? ` ${inWords(where)}` : '';
    const doubt = where.filter((p) => holdsIn(p) === 'unknown');
    const doubtNote = doubt.length === 0 ? '' : `; whether the field is available in ${keyList(ix.projectKeys(doubt))} is unknown (${unknownWhy(ix, doubt, field.id)})`;
    const subject = wf ? { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys(where) } : ruleRefSubject(ix, ref, field);
    let row: ImpactItem;
    let outcomes: string[];
    if (isFieldChangedValidator(ref)) {
      row = verdict('workflows', 'MAY_CHANGE', 'F-30', subject,
        `Transition ${t} requires ${F} to be changed during the transition${inKeys}; with the field off its screen, Jira's screens give no way to change it there, so the transition is expected to be refused for every issue, except for groups exempt from the validator (documented, not tested; whether a REST transition can still set the field was not tested either)${doubtNote}`,
        fit(...named(field.name, (f) => `${ref.transitionName} may refuse every issue once ${f} leaves its screen (not tested)`),
          `${ref.transitionName} may refuse every issue once the field leaves its screen (not tested)`,
          'The transition may refuse every issue once the field leaves its screen (not tested)'));
      outcomes = [`${ref.transitionName} may refuse every issue`, 'the transition may refuse every issue'];
    } else {
      const keeping = where.filter((p) => otherEditScreens(p).length > 0);
      const keepNote = keeping.length === 0 ? '' : `; in ${keyList(ix.projectKeys(keeping))} another edit screen (${[...new Set(keeping.flatMap(otherEditScreens))].join(', ')}) still holds it, so a value can be fixed there first (${SCREEN_SCHEME_WORK_TYPES_NOT_KEPT})`;
      const rest = restEdit ? restEditNote(ix, field, where, 'it first') : '';
      row = verdict('workflows', 'MAY_CHANGE', 'F-30', subject,
        `Transition ${t} checks ${F} with its ${q(ruleTypeLabel(ref.ruleType, ref.ruleSubType))} validator${inKeys}; with the field off the transition's screen, issues whose value fails the check can no longer fix it there (not tested)${keepNote}${rest}${doubtNote}`,
        fit(...named(field.name, (f) => `Issues failing the check on ${ref.transitionName} can no longer fix ${f} on its screen`),
          `Issues failing the check on ${ref.transitionName} can no longer fix the field on its screen`,
          "Issues failing the check can no longer fix the field on the transition's screen"));
      outcomes = [`issues failing the check on ${ref.transitionName} can no longer fix the field on its screen`, "issues failing the check can no longer fix the field on the transition's screen"];
    }
    if (why !== null) return ifWorkflowUsed({ ...row, projectKeys: [] }, ref, [], field.name, why, outcomes);
    return hidden.length > 0 ? ifHiddenLive(row, ref, hidden, field.name, outcomes) : row;
  };

  for (const ref of ix.ruleRefsOf(field.id)) {
    if (!requiresField(ref)) {
      if (ref.ruleKind === 'validator' && ref.transitionScreenId !== null && ref.transitionScreenId === screenId) {
        const row = checkRow(ref);
        if (row !== null) items.push(row);
      }
      continue;
    }
    const t = q(ref.transitionName);
    const wf = ix.workflowsById.get(ref.workflowId);
    if (ref.transitionScreenId !== null && ref.transitionScreenId === screenId) {
      const why = wf ? workflowUsageUnreadWhy(ix, ref.workflowId) : null;
      if (why !== null) {
        // which projects use the workflow is not known: wherever it runs, its transition screen loses the field
        const W = q(ref.workflowName);
        const rest = restEdit ? restEditNote(ix, field, [], 'it first') : '';
        items.push(verdict('workflows', 'MAY_CHANGE', 'F-30', { ...ruleRefSubject(ix, ref, field), projectKeys: [] },
          `If a project uses workflow ${W}, issues without a value in ${q(field.name)} there may no longer complete transition ${t} from Jira's screens: the field it requires is no longer on the transition's screen, and on Jira's screens it can still be filled first only where another edit screen of that project holds it (${unavailableNote(ix, ref)})${rest}; ${usageUnreadWords(why, W)}`,
          fit(...named(field.name, (f) => `If a project uses this workflow, issues without ${f} may no longer complete ${ref.transitionName}`),
            blockSummary(ref.transitionName, field.name, true))));
        continue;
      }
      const where = workflowProjectIds(ix, ref.workflowId).filter((p) => holdsIn(p) !== false);
      if (wf && where.length === 0) {
        // no project the app can see that has the field runs the workflow, but one it cannot see that may be live, and
        // may have the field, does: the transition's screen loses the field wherever the workflow runs, so the row is
        // said as holding if that project is live (its edit screens were not read)
        const hidden = hiddenMayHaveField(ix, workflowHiddenProjects(ix, ref.workflowId), field);
        if (hidden.length === 0) continue;
        const label = hiddenLabels(hidden);
        const rest = restEdit ? restEditNote(ix, field, [], 'it first') : '';
        const row = verdict('workflows', 'MAY_CHANGE', 'F-30', { ...ruleRefSubject(ix, ref, field), projectKeys: [] },
          `Issues without a value in ${q(field.name)} in ${label} may no longer complete transition ${t} from Jira's screens: the field it requires is no longer on the transition's screen, and which other edit screens there hold it was not read${rest}`,
          blockSummary(ref.transitionName, field.name, true));
        items.push(ifHiddenLive(row, ref, hidden, field.name, [...named(field.name, (f) => `issues without ${f} may no longer complete ${ref.transitionName}`),
          'issues without the field may no longer complete the transition']));
        continue;
      }
      const lacking = where.filter((p) => otherEditScreens(p).length === 0);
      const rest = restEdit ? restEditNote(ix, field, lacking, 'it first') : '';
      const keeping = where.filter((p) => otherEditScreens(p).length > 0);
      // where the crawl could not tell whether the field is available, the block is only possible
      const sure = lacking.filter((p) => holdsIn(p) === true);
      const doubt = lacking.filter((p) => holdsIn(p) === 'unknown');
      const keepScreens = [...new Set(keeping.flatMap(otherEditScreens))].join(', ');
      const keepNote = keeping.length === 0 ? '' : `; in ${keyList(ix.projectKeys(keeping))} another edit screen (${keepScreens}) still holds it, so a value can be set there first (${SCREEN_SCHEME_WORK_TYPES_NOT_KEPT})`;
      const doubtKeys = keyList(ix.projectKeys(doubt));
      if (wf && sure.length === 0 && doubt.length === 0) {
        // every project can still fill the field on another edit screen before the transition
        items.push(verdict('workflows', 'MAY_CHANGE', 'F-30', { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys(where) },
          `Transition ${t} no longer shows ${q(field.name)} on its screen, so issues without a value must get one first on another edit screen (${keepScreens}) ${inWords(where)}; ${SCREEN_SCHEME_WORK_TYPES_NOT_KEPT}`,
          fit(...named(field.name, (f) => `${ref.transitionName} no longer shows ${f}, set it first on another edit screen`),
            'The transition no longer shows the field, set it first on another edit screen')));
        continue;
      }
      if (wf && sure.length === 0) {
        items.push(verdict('workflows', 'MAY_CHANGE', 'F-30', { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys([...doubt, ...keeping]) },
          `Issues without a value in ${q(field.name)} may no longer complete transition ${t} from Jira's screens in ${doubtKeys}: the field it requires is no longer on the transition's screen, and no other edit screen there holds it, but whether the field is available there is unknown (${unknownWhy(ix, doubt, field.id)})${rest}${keepNote}`,
          blockSummary(ref.transitionName, field.name, true)));
        continue;
      }
      const subject = wf ? { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys(sure) } : ruleRefSubject(ix, ref, field);
      const inKeys = wf ? ` ${inWords(sure)}` : '';
      const doubtNote = doubt.length === 0 ? '' : `; in ${doubtKeys} it may block too, but whether the field is available there is unknown (${unknownWhy(ix, doubt, field.id)})`;
      items.push(verdict('workflows', 'BREAKS', 'F-30', subject,
        `Issues without a value in ${q(field.name)} can no longer complete transition ${t} from Jira's screens${inKeys}: the field it requires is no longer on the transition's screen${wf ? ', and no other edit screen there holds it' : ''}${rest}${doubtNote}${keepNote}`,
        blockSummary(ref.transitionName, field.name, false, wf && namesSomeTypes(sure))));
      continue;
    }
    // the transition's own screen: one that holds the field still lets the user fill it there; one that does not, or
    // one the crawl did not record, does not help, so the transition is judged as one with no screen
    const ownScreenId = ref.transitionScreenId;
    if (ownScreenId !== null && onFieldScreens.has(ownScreenId)) continue;
    const ownScreen = ownScreenId === null ? null : q(ix.screensById.get(ownScreenId)?.name ?? ownScreenId);
    const unrecorded = ownScreenId === null && ref.hasScreen === true;
    // which projects use the workflow could not be read: the row is said as holding if a project of the screen uses it
    const { hit, unread } = ruleHitOf(ix, ref.workflowId, editProjects);
    if (hit.length === 0) continue;
    // the row's outcome in short forms, for when its summary does not fit with the condition (ifWorkflowUsed)
    const blocks = [...named(field.name, (f) => `issues without ${f} may no longer complete ${ref.transitionName}`),
      `${ref.transitionName} may block issues without the field`, 'The transition may block issues without the field'];
    const offers = [`this screen no longer offers the field for edit before ${ref.transitionName}`, 'this screen no longer offers the field for edit'];
    const add = (row: ImpactItem): void => {
      items.push(unread ? ifWorkflowUsed(row, ref, ix.projectKeys(hit), field.name, unread, row.summary.startsWith('This screen') ? offers : blocks) : row);
    };
    const lacking = hit.filter((p) => otherEditScreens(p).length === 0);
    const keeping = hit.filter((p) => otherEditScreens(p).length > 0);
    const keepNote = keeping.length === 0 ? '' : `; in ${keyList(ix.projectKeys(keeping))} another edit screen (${[...new Set(keeping.flatMap(otherEditScreens))].join(', ')}) still holds it for the work types that use that screen (${SCREEN_SCHEME_WORK_TYPES_NOT_KEPT})`;
    const itsScreen = ownScreen !== null
      ? `its own screen ${ownScreen} does not hold the field`
      : unrecorded ? 'it shows a screen of its own that the crawl did not record, so whether that screen offers the field is unknown'
        : ref.hasScreen === null ? 'whether it shows a screen of its own was not recorded' : 'it has no screen of its own';
    const restNote = restEdit ? restEditNote(ix, field, lacking, 'the field') : '';
    // the transition's own screen is known not to offer the field (none, or one recorded without it) and, in a project
    // where the field is surely available, no edit screen holds it any more: the validator refuses issues without a
    // value and no Jira screen can give them one, as for a transition whose screen loses the field (E0: 400 with the
    // validator's message)
    const ownKnown = ownScreenId !== null || ref.hasScreen === false;
    const sure = lacking.filter((p) => holdsIn(p) === true);
    if (ownKnown && sure.length > 0) {
      const doubt = lacking.filter((p) => holdsIn(p) === 'unknown');
      const doubtKeys = keyList(ix.projectKeys(doubt));
      const doubtNote = doubt.length === 0 ? '' : `; in ${doubtKeys} it may block too, but whether the field is available there is unknown (${unknownWhy(ix, doubt, field.id)})`;
      const rest = restEdit ? restEditNote(ix, field, sure, 'it first') : '';
      add(verdict('workflows', 'BREAKS', 'F-30', { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys(sure) },
        `Issues without a value in ${q(field.name)} can no longer complete transition ${t} from Jira's screens ${inWords(sure)}: ${itsScreen}, and no edit screen there holds the field any more${rest}${doubtNote}${keepNote}`,
        blockSummary(ref.transitionName, field.name, false, namesSomeTypes(sure))));
      continue;
    }
    // where the crawl could not tell whether the field is available, issues there may never have had it on that screen,
    // so the sentence says so, as the transition-screen rows above do; when that is every project named, "may"
    const lackDoubt = lacking.filter((p) => holdsIn(p) === 'unknown');
    const allDoubt = lacking.length > 0 && lackDoubt.length === lacking.length;
    const lackDoubtNote = lackDoubt.length === 0 ? ''
      : allDoubt ? `; whether the field is available there is unknown (${unknownWhy(ix, lackDoubt, field.id)})`
        : `; whether the field is available in ${keyList(ix.projectKeys(lackDoubt))} is unknown (${unknownWhy(ix, lackDoubt, field.id)})`;
    add(verdict('workflows', 'MAY_CHANGE', 'F-30', { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys(hit) }, lacking.length > 0
      ? `Issues without a value in ${q(field.name)} ${allDoubt ? 'may no longer be able to get one' : 'can no longer get one'} on the edit screen ${inWords(lacking)}, so transition ${t} may block for them (${itsScreen})${restNote}${lackDoubtNote}${keepNote}`
      : `${ownScreen !== null ? `Transition ${t}'s own screen ${ownScreen} does not hold the field` : unrecorded ? `Transition ${t} shows a screen the crawl did not record` : `Transition ${t} has no screen of its own`}, and this screen no longer offers ${q(field.name)} for edit${keepNote}`,
      lacking.length > 0 ? blockSummary(ref.transitionName, field.name, true, namesSomeTypes(lacking))
        : fit(...named(field.name, (f) => `This screen no longer offers ${f} for edit before ${ref.transitionName}`), 'This screen no longer offers the field for edit before the transition')));
  }

  // a transition that shows this screen and has no validator on the field (a validator's own row above says what
  // the transition does): users completing it no longer see or set the field on its screen, in the workflow's projects
  // where the field is available (elsewhere the screen never showed it)
  const validated = new Set(ix.ruleRefsOf(field.id).filter((r) => r.ruleKind === 'validator' && r.transitionScreenId === screenId)
    .map((r) => `${r.workflowId}/${r.transitionId}`));
  const transitionRows = new Set<string>();
  for (const tr of showing ?? []) {
    const key = `${tr.workflowId}/${tr.transitionId}`;
    if (validated.has(key) || transitionRows.has(key)) continue;
    transitionRows.add(key);
    const wf = ix.workflowsById.get(tr.workflowId);
    if (!wf) continue;
    const T = tr.transitionName;
    const t = q(T);
    const W = q(tr.workflowName);
    const F = q(field.name);
    const to = transitionTail(ix, tr.workflowId, tr.transitionId, T, tr.toStatusName);
    const base = {
      objectKind: 'transition' as const, objectId: key, objectName: transitionObjectName(ix, tr.workflowId, tr.transitionId, T, tr.workflowName),
      what: `Transition ${t}${to} in workflow ${W} shows screen ${q(screen.objectName)}`,
      link: linkFor({ kind: 'workflow', workflowName: tr.workflowName, transitionId: tr.transitionId }),
      evidence: transitionScreenEvidence(ix, tr.workflowId, T, screenId, true, tr.transitionId),
    };
    const summaries = [...named(field.name, (f) => `${T} no longer shows ${f} on its screen`), `${T} no longer shows the field on its screen`,
      'The transition no longer shows the field on its screen'];
    const outcomes = [`${T} no longer shows the field on its screen`, 'the transition no longer shows the field on its screen'];
    const why = workflowUsageUnreadWhy(ix, tr.workflowId);
    if (why === null && workflowProjectsRead(wf) === false && workflowProjectIds(ix, tr.workflowId).length === 0) {
      // the crawl did not read this workflow's projects (it reads them for a transition screen that holds a custom field)
      items.push(verdict('workflows', 'COSMETIC', 'F-32', { ...base, projectKeys: [] },
        `Transition ${t} no longer shows ${F} on its screen, wherever workflow ${W} runs; which projects use workflow ${W} was not read`,
        fit(...summaries.map((x) => `${x} (projects not read)`))));
      continue;
    }
    if (why !== null) {
      const row = verdict('workflows', 'COSMETIC', 'F-32', { ...base, projectKeys: [] },
        `Users completing transition ${t} no longer see or set ${F} on its screen`, fit(...summaries));
      items.push(ifWorkflowUsed(row, tr, [], field.name, why, outcomes));
      continue;
    }
    const where = workflowProjectIds(ix, tr.workflowId).filter((p) => holdsIn(p) !== false);
    if (where.length === 0) {
      // no project the app can see that has the field runs the workflow; one it cannot see that may be live may
      const hidden = hiddenMayHaveField(ix, workflowHiddenProjects(ix, tr.workflowId), field);
      if (hidden.length === 0) continue;
      const row = verdict('workflows', 'COSMETIC', 'F-32', { ...base, projectKeys: [] },
        `Users completing transition ${t} in ${hiddenLabels(hidden)} no longer see or set ${F} on its screen`, fit(...summaries));
      items.push(ifHiddenLive(row, tr, hidden, field.name, outcomes));
      continue;
    }
    const sure = where.filter((p) => holdsIn(p) === true);
    const doubt = where.filter((p) => holdsIn(p) === 'unknown');
    const doubtNote = doubt.length === 0 ? '' : `whether the field is available in ${keyList(ix.projectKeys(doubt))} is unknown (${unknownWhy(ix, doubt, field.id)})`;
    if (sure.length === 0) {
      items.push(verdict('workflows', 'MAY_CHANGE', 'F-32', { ...base, projectKeys: ix.projectKeys(doubt) },
        `Users completing transition ${t} ${inWords(doubt)} may no longer see or set ${F} on its screen: ${doubtNote}`,
        fit(...named(field.name, (f) => `${T} may no longer show ${f} on its screen`), `${T} may no longer show the field on its screen`,
          'The transition may no longer show the field on its screen')));
      continue;
    }
    items.push(verdict('workflows', 'COSMETIC', 'F-32', { ...base, projectKeys: ix.projectKeys(where) },
      `Users completing transition ${t} ${inWords(sure)} no longer see or set ${F} on its screen${doubt.length === 0 ? '' : `; ${doubtNote}, and if it is, the same holds there`}`,
      fit(...summaries)));
  }

  for (const rt of ix.requestTypesOf(field.id)) {
    if (!createProjects.has(rt.projectId)) continue;
    // when every screen scheme of the project creates on this screen, it is the create screen of the request type's work type
    const only = ix.createScreensOf(rt.projectId).every((c) => c.screenId === screenId);
    items.push(verdict('portal', 'MAY_CHANGE', 'F-12', requestTypeSubject(rt, field, ix), only
      ? `This is the create screen of every work type in ${rt.projectKey}, so the request type form may lose the field`
      : `If this is the create screen for the request type's issue type, the form loses the field; ${SCREEN_SCHEME_WORK_TYPES_NOT_KEPT}`,
      'The request type form may lose the field'));
  }

  // on a field-schemes site a REST edit or create as a user still set a field that was on no screen and that the
  // project's field scheme required (jira-behaviour-evidence E5); an optional field was not tried
  const editOrCreate = new Set([...editProjects, ...createProjects]);
  const consequence = ix.schemesSite
    ? `The Edit/Create issue action may stop setting the field: Atlassian documents the rule log '${SET_FIELDS_ERROR}' for a field off the screen, but on this kind of site a REST edit still set a field that was on no screen when the project's field scheme required it; an optional one was not tried ${RULE_NOT_RUN}`
    : `The Edit/Create issue action may no longer set a field that is off the project's edit or create screen; Atlassian documents the rule log '${SET_FIELDS_ERROR}' ${RULE_NOT_RUN}`;
  for (const { subject } of editCreateRulesIn(ix, field, editOrCreate)) {
    items.push(verdict('automation', 'MAY_CHANGE', 'F-31', subject, consequence, 'Its Edit/Create action may stop setting the field'));
  }
  return items;
}

/**
 * What a required-field validator does where the field is not available, for removeFromScreen's sentence when the
 * workflow's projects are not known: on a field-schemes site it skips the field whatever ignoreContext says [E2, E3]; on
 * a field-configuration site a field no context covers is on no screen there, so with ignoreContext on it skips the
 * field (documented [D]) and with it off it already asked for a value no screen there gave; either way nothing changes
 * there (README removeFromScreen F-30 row).
 */
export function unavailableNote(ix: SnapshotIndex, ref: WorkflowRuleRef): string {
  if (ix.schemesSite) return 'where the field is not available, the validator skips it';
  const where = 'where no context of the field covers the project';
  if (ref.ignoreContext === true) return `${where}, the validator skips it, so nothing changes there`;
  if (ref.ignoreContext === false) return `${where}, the validator already asked for a value no screen there gave, so nothing changes there`;
  return `${where}, nothing changes there: the validator skips the field when its ignoreContext is on, and already asked for a value no screen there gave when it is off`;
}

export function hideItems(ix: SnapshotIndex, field: FieldRec, configId: string): ImpactItem[] {
  const items: ImpactItem[] = [];
  const config = ix.fieldConfigsById.get(configId);
  const configName = config?.name ?? `field configuration ${configId}`;
  const row = ix.configItemsOf(field.id).find((i) => i.configId === configId) ?? { configId, fieldId: field.id, isHidden: false, isRequired: false, renderer: null };
  if (ix.schemesSite) {
    // the resolver refuses this change here; if it is asked anyway, say why nothing is modelled
    items.push(verdict('fieldConfigs', 'NONE', 'F-10', configItemSubject(ix, row, field), FIELD_SCHEMES_REFUSAL, FIELD_SCHEMES_REFUSAL_SUMMARY));
    return items;
  }
  if (row.isHidden) {
    items.push(verdict('fieldConfigs', 'NONE', 'F-10', configItemSubject(ix, row, field), 'Already hidden in this configuration; nothing changes', 'Not affected: already hidden in this configuration'));
    return items;
  }
  const usedBy = ix.configProjectIds(configId);
  if (usedBy.length === 0) {
    items.push(verdict('fieldConfigs', 'NONE', 'F-10', configItemSubject(ix, row, field), 'No project uses this field configuration; nothing changes', 'Not affected: no project uses this field configuration'));
    return items;
  }
  // only the projects that use the configuration and have the field (its contexts reach them, or were not all read)
  const projectIds = new Set(usedBy.filter((id) => {
    const a = ix.availabilityIn(field.id, id);
    return a === 'unknown' || a === 'all' || a.length > 0;
  }));
  if (projectIds.size === 0) {
    items.push(verdict('fieldConfigs', 'NONE', 'F-10', configItemSubject(ix, row, field),
      `No project that uses this field configuration has ${q(field.name)} (its contexts do not reach them); nothing changes`,
      'Not affected: no project using this configuration has the field'));
    return items;
  }
  const partly = projectIds.size < usedBy.length;
  const reachedKeys = ix.projectKeys([...projectIds]);
  // a project whose field configuration scheme maps more than one configuration uses this one for some work types
  // only, and which ones is not kept (CONFIG_WORK_TYPES_NOT_KEPT)
  const sharedWith = (projectId: string): boolean => ix.snapshot.fieldConfigSchemes.some((s) => s.projectIds.includes(projectId) && s.configIds.includes(configId) && new Set(s.configIds).size > 1);
  const someTypes = [...projectIds].some(sharedWith);
  const disappears = someTypes
    ? `he field disappears from every screen and issue view of the work types that use ${q(configName)}, in the projects whose field configuration scheme maps it (${CONFIG_WORK_TYPES_NOT_KEPT})`
    : partly ? `he field disappears from every screen and issue view in ${keyList(reachedKeys)}, the projects that use ${q(configName)} and have the field`
      : `he field disappears from every screen and issue view in the projects that use ${q(configName)}`;
  const configSubject = configItemSubject(ix, row, field);
  items.push(verdict('fieldConfigs', 'COSMETIC', 'F-10', partly ? { ...configSubject, projectKeys: reachedKeys } : configSubject,
    row.isRequired ? `Jira refuses to hide a required field until it is made optional; once optional and hidden, t${disappears}` : `T${disappears}`,
    row.isRequired ? (someTypes ? 'It must be made optional first, then it leaves the screens of the work types using it' : 'It must be made optional first, then it leaves every screen there')
      : someTypes ? 'The field leaves every screen of the work types that use this configuration' : 'The field leaves every screen and issue view in those projects'));

  for (const ref of ix.ruleRefsOf(field.id)) {
    if (!requiresField(ref)) continue;
    const { hit, unread } = ruleHitOf(ix, ref.workflowId, projectIds);
    if (hit.length === 0) continue;
    const open = HIDE_VALIDATOR_VERDICT;
    const row = verdict('workflows', open.effect, open.rule, { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys(hit) },
      open.consequence(q(ref.transitionName), keyList(ix.projectKeys(hit))), open.summary(ref.transitionName));
    items.push(unread ? ifWorkflowUsed(row, ref, ix.projectKeys(hit), field.name, unread,
      [`${ref.transitionName} may block: the hidden field cannot be filled`, `${ref.transitionName} may block (not tested)`, 'The transition may block (not tested)']) : row);
  }
  for (const rt of ix.requestTypesOf(field.id)) {
    if (!projectIds.has(rt.projectId)) continue;
    // a form that holds the field only as a hidden preset, or a work type that may use another configuration
    const open = HIDE_PORTAL_VERDICT(rt.portalFieldIds.includes(field.id), sharedWith(rt.projectId) ? q(configName) : null);
    items.push(verdict('portal', open.effect, open.rule, requestTypeSubject(rt, field, ix), open.consequence, open.summary));
  }
  for (const { subject } of editCreateRulesIn(ix, field, projectIds)) {
    items.push(verdict('automation', 'MAY_CHANGE', 'F-29', subject,
      `The Edit/Create issue action can no longer set a hidden field; Atlassian documents the rule log '${SET_FIELDS_ERROR}' ${RULE_NOT_RUN}`,
      'Its Edit/Create action can no longer set the hidden field (documented, not run)'));
  }

  // a board that estimates or ranks with the field, for the projects it shows issues from (its location and Jira's
  // board list, less any its filter or sub-filter rules out, and less its location when they name other projects
  // only: boardShownIds) that use the configuration and have the field: the field leaves their screens and issue views
  for (const board of ix.snapshot.boards) {
    if (board.estimationFieldId !== field.id && board.rankFieldId !== field.id) continue;
    const hit = boardShownIds(ix, board).filter((p) => projectIds.has(p));
    if (hit.length === 0) continue;
    const keys = keyList(ix.projectKeys(hit));
    const workTypesOf = hit.some(sharedWith) ? q(configName) : null;
    for (const [use, id] of [['estimates', board.estimationFieldId], ['ranks', board.rankFieldId]] as const) {
      if (id !== field.id) continue;
      const open = HIDE_BOARD_VERDICT(use, keys, workTypesOf);
      items.push(verdict('boards', open.effect, open.rule,
        boardRowSubject(ix, board, `Board ${q(board.name)} ${use === 'estimates' ? 'estimates with' : 'ranks issues with'} ${q(field.name)} (shows issues from ${keys})`,
          `${use === 'estimates' ? 'estimationFieldId' : 'rankFieldId'}=${field.id}`, hit),
        open.consequence, open.summary));
    }
  }

  // one item per JQL text, and one per board built on such a filter. A text whose JQL can return issues from none of
  // the projects that hide the field returns what it did, as long as the field stays shown in some project after the
  // change (when it is then hidden everywhere it is, whether JQL still knows it was not tested, so the row stays
  // MAY_CHANGE): a project with the field whose field configuration scheme maps a configuration other than this one
  // that does not hide it. A project on no recorded scheme, or on a scheme with no configuration recorded, counts as
  // showing it (which configuration it uses is not known).
  const affected = [...projectIds];
  const hiddenIn = new Set(ix.configItemsOf(field.id).filter((i) => i.isHidden).map((i) => i.configId));
  const showsAfter = (projectId: string): boolean => {
    const configs = [...new Set(ix.snapshot.fieldConfigSchemes.filter((s) => s.projectIds.includes(projectId)).flatMap((s) => s.configIds))];
    return configs.length === 0 || configs.some((c) => c !== configId && !hiddenIn.has(c));
  };
  const shownElsewhere = ix.fieldProjectIds(field.id).some(showsAfter);
  const open = HIDE_JQL_VERDICT;
  items.push(...jqlTextItems(ix, field, affected, (hit, cover, board, use, maybeLive) => {
    if (hit !== null && hit.length === 0 && cover !== null) {
      const after = `, the ${affected.length === 1 ? 'project' : 'projects'} using ${q(configName)}`;
      if (shownElsewhere) {
        // a value its project clause names that may be a live project the app cannot browse: that project may use the
        // configuration too
        if (anyMaybeLive(maybeLive)) {
          const maybe = JQL_OUTSIDE_MAYBE_LIVE(board, ix.projectKeys(cover), ix.projectKeys(affected), after, maybeLive);
          return { effect: maybe.effect, rule: open.rule, consequence: maybe.consequence, summary: maybe.summary };
        }
        const outside = JQL_OUTSIDE_CHANGE(board, ix.projectKeys(cover), ix.projectKeys(affected), after);
        return { effect: 'NONE', rule: open.rule, consequence: outside.consequence, summary: outside.summary };
      }
      // hidden everywhere once the change is made: the issues it returns from the projects the app can see are untouched,
      // only whether JQL still knows the field is open (not tested); a value its project clauses name that may be a live
      // project the app cannot browse may use the configuration too, and the sentence says so
      const outside = HIDE_JQL_OUTSIDE_HIDDEN_EVERYWHERE(board, ix.projectKeys(cover), ix.projectKeys(affected), after, maybeLive);
      return { effect: open.effect, rule: open.rule, consequence: outside.consequence, summary: outside.summary };
    }
    // the projects of the change its JQL can return issues from; all of them when that is not known or none is left
    const keys = hit === null || hit.length === 0 || hit.length === affected.length ? null : ix.projectKeys(hit);
    return { effect: open.effect, rule: open.rule, consequence: open.consequence(q(field.name), q(configName), keys, use), summary: open.summary(board, use) };
  }));
  return items;
}
