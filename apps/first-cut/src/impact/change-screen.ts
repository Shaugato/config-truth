// Verdicts for taking a field off one screen (removeFromScreen) and for hiding it in one field configuration (hide).
import type { AutomationRef, FieldRec, WorkflowRuleRef } from '../model/types';
import { FIELD_SCHEMES_REFUSAL } from './field-model';
import { isAvailable, type Requirement, type ScreenChain, type SnapshotIndex } from './index';
import {
  automationRuleSubject, automationRules, boardSubject, chainText, configItemSubject, isEditOrCreateAction, jqlSources, jqlSourceSubject,
  orList, projectSubject, q, requestTypeSubject, ruleRefSubject, screenSubject, unsureSchemeWords, workTypeWords, verdict, workflowProjectIds,
  ifWorkflowUsed, ruleHitOf, usageUnreadWords, workflowUsageUnreadWhy, hiddenLabels, ifHiddenLive, workflowHiddenProjects,
} from './dependents';
import { hiddenMayHaveField } from './change-delete';
import type { Subject } from './dependents';
import { requiresField } from './rule-words';
import type { ImpactItem } from './types';
import { onDeadProjects } from './dead-projects';
import { CONFIG_WORK_TYPES_NOT_KEPT, HIDE_PORTAL_VERDICT, HIDE_VALIDATOR_VERDICT, REMOVE_FROM_SCREEN_UNKNOWN, RULE_NOT_RUN, SCREEN_SCHEME_WORK_TYPES_NOT_KEPT, UI_CREATE_EXPECTED_TO_FAIL, UI_CREATE_FAILS, createRefused } from './verdicts';
import { FIELD_SCHEMES_REFUSAL_SUMMARY, fit, named } from './summary';

/** The error an Edit issue / Create issue action logs when a field it sets is not on the screen (Atlassian KB). */
export const SET_FIELDS_ERROR = "Some of the set fields aren't available";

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
 * One item per JQL text that names the field, and one per board built on a filter among them, for changes that leave
 * the JQL text as it is (hide, narrowContext). The consequence gets the source's subject and says what follows; the
 * summary is its one line (boardSummary, when given, for the boards).
 */
export function jqlTextItems(ix: SnapshotIndex, field: FieldRec, effect: ImpactItem['effect'], rule: string, consequence: string, summary: string, boardSummary = summary): ImpactItem[] {
  const items: ImpactItem[] = [];
  const sources = jqlSources(ix.jqlRefsOf(field.id));
  const filterIds = new Set(sources.filter((s) => s.sourceKind === 'filter' && ix.filtersById.has(s.sourceId)).map((s) => s.sourceId));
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
    items.push(onDeadProjects(ix, verdict('jql', effect, rule, subject, consequence, summary)));
  }
  const lower = `${consequence.charAt(0).toLowerCase()}${consequence.slice(1)}`;
  for (const board of ix.snapshot.boards) {
    if (board.filterId === null || !filterIds.has(board.filterId)) continue;
    const filter = ix.filtersById.get(board.filterId);
    const both = bothBoards.has(board.id);
    const evidence = both ? `${filter?.jql ?? ''}; sub-filter: ${board.subFilterJql ?? ''}` : filter?.jql ?? null;
    items.push(onDeadProjects(ix, verdict('boards', effect, rule,
      boardSubject(ix, board, `Board ${q(board.name)} is built on filter ${q(filter?.name ?? board.filterId)}, which names ${q(field.name)}${both ? ', and its sub-filter names it too' : ''}`, evidence, field),
      both ? `The board shows what its filter and sub-filter return: ${lower}` : `The board shows what its filter returns: ${lower}`, boardSummary)));
  }
  return items;
}

/** The summary of an F-30 row: issues without a value can no longer complete the transition from Jira's screens (or may not). */
function blockSummary(transition: string, fieldName: string, may: boolean): string {
  const verb = may ? 'may no longer complete' : 'can no longer complete';
  return fit(...named(fieldName, (f) => `Issues without ${f} ${verb} ${transition} from Jira's screens`),
    `Issues without a value ${verb} the transition from Jira's screens`);
}

/** 'issues' or 'Bug or Task issues' */
export function issuesOfTypes(ix: SnapshotIndex, workTypeIds: string[] | 'all'): string {
  return workTypeIds === 'all' ? 'issues' : `${workTypeWords(ix, workTypeIds)} issues`;
}

/** Why the field is not available in the project, by field model: its field scheme, or its contexts. */
function notAvailableWhy(ix: SnapshotIndex, field: FieldRec, projectId: string, key: string): string {
  if (ix.fieldModel === 'fieldSchemes') {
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
 * project on no recorded scheme, or one listed on several schemes that do not agree about the field.
 */
export function unknownWhy(ix: SnapshotIndex, projectIds: readonly string[]): string {
  const keys = (ids: readonly string[]): string => ix.projectKeys(ids).join(', ');
  if (ix.fieldModel !== 'fieldSchemes') return `the field's contexts were not all read, and none read covers ${keys(projectIds)}`;
  const several = projectIds.filter((p) => ix.unsureScheme(p));
  const none = projectIds.filter((p) => !ix.unsureScheme(p));
  return [
    ...(none.length > 0 ? [`the crawl found no field scheme for ${keys(none)}`] : []),
    ...(several.length > 0 ? [unsureSchemeWords(ix, several)] : []),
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
    const where = ops.length === 0 ? 'the screen' : ops.join('/');
    const unseen = `users in ${project.key} no longer see the field on ${where} as mapped`;
    const doubtful = unsure.has(projectId);
    // a project listed on several field schemes that disagree about requiring the field: the requirement is only possible
    const { requirement, onlyIf } = createProjects.has(projectId) ? createRequirement(ix, field, projectId) : { requirement: null, onlyIf: null };
    const reaches = `Project ${project.key} reaches screen ${q(screen.objectName)} through its screen schemes`;
    if (requirement === null) {
      items.push(doubtful
        ? verdict('screens', 'MAY_CHANGE', 'F-10', projectSubject(project, reaches, own),
          `Whether users in ${project.key} see the field is unknown: ${unknownWhy(ix, [projectId])}; if they do, they no longer see it on ${where} as mapped`,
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
          : doubtful ? [`whether the field applies in ${project.key} is unknown (${unknownWhy(ix, [projectId])})`] : []),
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
    const createMeta = others.length === 0 && ix.fieldModel === 'fieldSchemes' ? ", and integrations that read Jira's create metadata are not told about it" : '';
    items.push(verdict('screens', 'BREAKS', 'F-26', subject,
      `${createRefused(what, project.key, field.name)}, and ${q(field.name)} is no longer on the create screen ${S}, ${UI_CREATE_EXPECTED_TO_FAIL(creating)}; creates through the API or automation must set it${createMeta}; ${unseen}`,
      // a fallback keeps the work types' limit ("some work types") whenever the sentence names work types
      fit(...named(field.name, (f) => `Creating ${what} in ${project.key} is refused without ${f}, now off the create screen`),
        ...(what === 'issues'
          ? [...named(field.name, (f) => `Creates in ${project.key} are refused without ${f}, now off the create screen`), 'Creates without the field are refused, and it leaves the create screen']
          : [...named(field.name, (f) => `Creates of some work types in ${project.key} are refused without ${f}, now off the create screen`),
            'Creates of some work types are refused without the field, now off the create screen']))));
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
      ...(whole.length > 0 ? [`in ${ix.projectKeys(whole).join(', ')}`] : []),
      ...[...some.entries()].map(([sig, ids]) => `on ${workTypeWords(ix, sig.split(','))} issues in ${ix.projectKeys(ids).join(', ')}`),
    ];
    return `${parts.join(' and ')}${some.size === 0 ? '' : ' (which work type uses which workflow was not read)'}`;
  };
  // E5: on a field-schemes site a REST edit still set a field that the project's scheme holds but no screen shows; on a
  // field-configuration site Jira refuses a REST edit of a field off the edit screen ("cannot be set. It is not on the
  // appropriate screen"), so nothing is claimed there
  const restEdit = ix.fieldModel === 'fieldSchemes';
  const onFieldScreens = new Set(ix.screenUsesOf(field.id).map((u) => u.screenId));

  for (const ref of ix.ruleRefsOf(field.id)) {
    if (!requiresField(ref)) continue;
    const t = q(ref.transitionName);
    const wf = ix.workflowsById.get(ref.workflowId);
    if (ref.transitionScreenId !== null && ref.transitionScreenId === screenId) {
      const why = wf ? workflowUsageUnreadWhy(ix, ref.workflowId) : null;
      if (why !== null) {
        // which projects use the workflow is not known: wherever it runs, its transition screen loses the field
        const W = q(ref.workflowName);
        const rest = restEdit ? '; a REST edit can still set it first (Jira accepted a REST edit of a field on no screen)' : '';
        items.push(verdict('workflows', 'MAY_CHANGE', 'F-30', { ...ruleRefSubject(ix, ref, field), projectKeys: [] },
          `If a project uses workflow ${W}, issues without a value in ${q(field.name)} there may no longer complete transition ${t} from Jira's screens: the field it requires is no longer on the transition's screen, and it can still be filled first only where another edit screen of that project holds it (${unavailableNote(ix, ref)})${rest}; ${usageUnreadWords(why, W)}`,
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
        const rest = restEdit ? '; a REST edit can still set it first (Jira accepted a REST edit of a field on no screen)' : '';
        const row = verdict('workflows', 'MAY_CHANGE', 'F-30', { ...ruleRefSubject(ix, ref, field), projectKeys: [] },
          `Issues without a value in ${q(field.name)} in ${label} may no longer complete transition ${t} from Jira's screens: the field it requires is no longer on the transition's screen, and which other edit screens there hold it was not read${rest}`,
          blockSummary(ref.transitionName, field.name, true));
        items.push(ifHiddenLive(row, ref, hidden, field.name, [...named(field.name, (f) => `issues without ${f} may no longer complete ${ref.transitionName}`),
          'issues without the field may no longer complete the transition']));
        continue;
      }
      const rest = restEdit ? ' (a REST edit can still set it first: Jira accepted a REST edit of a field on no screen)' : '';
      const lacking = where.filter((p) => otherEditScreens(p).length === 0);
      const keeping = where.filter((p) => otherEditScreens(p).length > 0);
      // where the crawl could not tell whether the field is available, the block is only possible
      const sure = lacking.filter((p) => holdsIn(p) === true);
      const doubt = lacking.filter((p) => holdsIn(p) === 'unknown');
      const keepScreens = [...new Set(keeping.flatMap(otherEditScreens))].join(', ');
      const keepNote = keeping.length === 0 ? '' : `; in ${ix.projectKeys(keeping).join(', ')} another edit screen (${keepScreens}) still holds it, so a value can be set there first (which work type uses which screen scheme is not read)`;
      const doubtKeys = ix.projectKeys(doubt).join(', ');
      if (wf && sure.length === 0 && doubt.length === 0) {
        // every project can still fill the field on another edit screen before the transition
        items.push(verdict('workflows', 'MAY_CHANGE', 'F-30', { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys(where) },
          `Transition ${t} no longer shows ${q(field.name)} on its screen, so issues without a value must get one first on another edit screen (${keepScreens}) ${inWords(where)}; which work type uses which screen scheme is not read`,
          fit(...named(field.name, (f) => `${ref.transitionName} no longer shows ${f}, set it first on another edit screen`),
            'The transition no longer shows the field, set it first on another edit screen')));
        continue;
      }
      if (wf && sure.length === 0) {
        items.push(verdict('workflows', 'MAY_CHANGE', 'F-30', { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys([...doubt, ...keeping]) },
          `Issues without a value in ${q(field.name)} may no longer complete transition ${t} from Jira's screens in ${doubtKeys}: the field it requires is no longer on the transition's screen, and no other edit screen there holds it, but whether the field is available there is unknown (${unknownWhy(ix, doubt)})${rest}${keepNote}`,
          blockSummary(ref.transitionName, field.name, true)));
        continue;
      }
      const subject = wf ? { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys(sure) } : ruleRefSubject(ix, ref, field);
      const inKeys = wf ? ` ${inWords(sure)}` : '';
      const doubtNote = doubt.length === 0 ? '' : `; in ${doubtKeys} it may block too, but whether the field is available there is unknown (${unknownWhy(ix, doubt)})`;
      items.push(verdict('workflows', 'BREAKS', 'F-30', subject,
        `Issues without a value in ${q(field.name)} can no longer complete transition ${t} from Jira's screens${inKeys}: the field it requires is no longer on the transition's screen${wf ? ', and no other edit screen there holds it' : ''}${rest}${doubtNote}${keepNote}`,
        blockSummary(ref.transitionName, field.name, false)));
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
    const keepNote = keeping.length === 0 ? '' : `; in ${ix.projectKeys(keeping).join(', ')} another edit screen (${[...new Set(keeping.flatMap(otherEditScreens))].join(', ')}) still holds it for the work types that use that screen (which work type uses which screen scheme is not read)`;
    const itsScreen = ownScreen !== null
      ? `its own screen ${ownScreen} does not hold the field`
      : unrecorded ? 'it shows a screen of its own that the crawl did not record, so whether that screen offers the field is unknown'
        : ref.hasScreen === null ? 'whether it shows a screen of its own was not recorded' : 'it has no screen of its own';
    const restNote = restEdit ? '; a REST edit can still set the field' : '';
    // the transition's own screen is known not to offer the field (none, or one recorded without it) and, in a project
    // where the field is surely available, no edit screen holds it any more: the validator refuses issues without a
    // value and no Jira screen can give them one, as for a transition whose screen loses the field (E0: 400 with the
    // validator's message)
    const ownKnown = ownScreenId !== null || ref.hasScreen === false;
    const sure = lacking.filter((p) => holdsIn(p) === true);
    if (ownKnown && sure.length > 0) {
      const doubt = lacking.filter((p) => holdsIn(p) === 'unknown');
      const doubtKeys = ix.projectKeys(doubt).join(', ');
      const doubtNote = doubt.length === 0 ? '' : `; in ${doubtKeys} it may block too, but whether the field is available there is unknown (${unknownWhy(ix, doubt)})`;
      const rest = restEdit ? ' (a REST edit can still set it first: Jira accepted a REST edit of a field on no screen)' : '';
      add(verdict('workflows', 'BREAKS', 'F-30', { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys(sure) },
        `Issues without a value in ${q(field.name)} can no longer complete transition ${t} from Jira's screens ${inWords(sure)}: ${itsScreen}, and no edit screen there holds the field any more${rest}${doubtNote}${keepNote}`,
        blockSummary(ref.transitionName, field.name, false)));
      continue;
    }
    add(verdict('workflows', 'MAY_CHANGE', 'F-30', { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys(hit) }, lacking.length > 0
      ? `Issues without a value in ${q(field.name)} can no longer get one on the edit screen ${inWords(lacking)}, so transition ${t} may block for them (${itsScreen}${restNote})${keepNote}`
      : `${ownScreen !== null ? `Transition ${t}'s own screen ${ownScreen} does not hold the field` : unrecorded ? `Transition ${t} shows a screen the crawl did not record` : `Transition ${t} has no screen of its own`}, and this screen no longer offers ${q(field.name)} for edit${keepNote}`,
      lacking.length > 0 ? blockSummary(ref.transitionName, field.name, true)
        : fit(...named(field.name, (f) => `This screen no longer offers ${f} for edit before ${ref.transitionName}`), 'This screen no longer offers the field for edit before the transition')));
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

  // on a field-schemes site a REST edit or create as a user still set a field that was on no screen (jira-behaviour-evidence E5)
  const editOrCreate = new Set([...editProjects, ...createProjects]);
  const consequence = ix.fieldModel === 'fieldSchemes'
    ? `The Edit/Create issue action may stop setting the field: Atlassian documents the rule log '${SET_FIELDS_ERROR}' for a field off the screen, but on this kind of site a REST edit still set a field that was on no screen ${RULE_NOT_RUN}`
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
  if (ix.fieldModel === 'fieldSchemes') return 'where the field is not available, the validator skips it';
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
  if (ix.fieldModel === 'fieldSchemes') {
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
    : partly ? `he field disappears from every screen and issue view in ${reachedKeys.join(', ')}, the projects that use ${q(configName)} and have the field`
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
      open.consequence(q(ref.transitionName), ix.projectKeys(hit).join(', ')), open.summary(ref.transitionName));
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

  // one item per JQL text, and one per board built on such a filter
  items.push(...jqlTextItems(ix, field, 'MAY_CHANGE', 'F-29',
    `Hidden fields are dropped from the search index (Atlassian KB), so its clauses on ${q(field.name)} may match no issues from the projects that use ${q(configName)} (not tested)`,
    'May match no issues from the projects using this configuration (not tested)',
    'The board may show no issues from those projects (not tested)'));
  return items;
}
