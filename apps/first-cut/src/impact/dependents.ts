// Describes each kind of dependent as the page shows it: what was found, the evidence, the link and the projects it
// reaches. Verdicts (effect, rule, consequence) are added by the change evaluators in change-*.ts.
import type {
  AutomationRef, BoardRec, ContextRec, FieldConfigItem, FieldRec, FieldSchemeRec, FilterRec, JqlFieldRef, ProjectRec,
  RequestTypeRec, WorkflowRuleRef,
} from '../model/types';
import type { Area, Effect, ImpactItem } from './types';
import { linkFor } from './links';
import { defaultSchemeItem, isAvailable, type ScreenChain, type SnapshotIndex } from './index';
import { isOpen, jqlCoverIds, jqlProjectScope } from './jql-scope';
import { ruleKindWord, ruleTypeLabel } from './rule-words';
import { isInheritedRef, viaFilters } from '../crawl/filter-inclusions';
import { transitionScreensOf, transitionsShowingScreen } from '../crawl/transition-screens';
import { RENAME_THEN, RENAME_THEN_SOME, TRASHED_EMPTY_BOARD_NONE, anyKeyShaped } from './verdicts';
import { andKeys, fit, keyList } from './summary';

/** An ImpactItem before its verdict. */
export type Subject = Pick<ImpactItem, 'objectKind' | 'objectId' | 'objectName' | 'projectKeys' | 'what' | 'link' | 'evidence'>;

/**
 * An item from its verdict: the consequence and its one-line summary are given side by side, so a summary is always
 * written next to the sentence it shortens (summary.ts keeps it to 90 characters).
 */
export function verdict(area: Area, effect: Effect, rule: string, subject: Subject, consequence: string, summary: string): ImpactItem {
  return { effect, area, rule, ...subject, summary, consequence };
}

export const q = (s: string): string => `"${s}"`;

export function listKeys(keys: readonly string[]): string {
  // at most SENTENCE_KEY_MAX keys, then "and N more projects" (keyList): a sentence never lists hundreds of projects
  return keys.length === 0 ? 'no project' : keyList(keys);
}

/** 'A', 'A or B', 'A, B or C' */
export function orList(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} or ${words[words.length - 1] ?? ''}`;
}

/** 'A', 'A and B', 'A, B and C' */
export function andList(words: readonly string[]): string {
  if (words.length <= 1) return words[0] ?? '';
  return `${words.slice(0, -1).join(', ')} and ${words[words.length - 1] ?? ''}`;
}

function distinct(ids: Iterable<string>): string[] {
  return [...new Set(ids)];
}

export function chainText(chain: ScreenChain, ix: SnapshotIndex): string {
  const screenName = chain.screen?.name ?? chain.screenId;
  return `Screen ${q(screenName)} -> scheme ${q(chain.scheme.name)} (${chain.operations.join(', ')}) -> issue type screen scheme ${q(chain.issueTypeScreenScheme.name)} -> project ${ix.projectKey(chain.projectId)}`;
}

/**
 * A screen row's subject, for every change kind: the projects that reach the screen through their screen schemes, and
 * the live projects of the workflows whose transitions show it (each workflow record lists them,
 * src/crawl/transition-screens.ts; none for a snapshot stored before). The evidence gives each screen-scheme chain and
 * each such transition, so a screen shown only by transitions ('Resolve Issue Screen') never reads as unused.
 */
export function screenSubject(ix: SnapshotIndex, screenId: string, field: FieldRec): Subject {
  const screen = ix.screensById.get(screenId);
  const name = screen?.name ?? `screen ${screenId}`;
  const chains = ix.screenChains(screenId);
  const showing = transitionsShowingScreen(ix.snapshot.workflows, screenId) ?? [];
  const viaWorkflows = showing.flatMap((t) => workflowProjectIds(ix, t.workflowId));
  // a transition with a name twin in its workflow (JSM's two "Resolved" transitions) is named by its id too, so the two
  // clauses can be told apart: 'transition "Resolved" (id 121) of workflow W shows it'
  const shownBy = distinct(showing.map((t) => `transition ${q(t.transitionName)}${hasNameTwin(ix, t.workflowId, t.transitionId, t.transitionName) ? ` (id ${t.transitionId})` : ''} of workflow ${q(t.workflowName)} shows it`));
  const chainWords = chains.map((c) => chainText(c, ix));
  return {
    objectKind: 'screen',
    objectId: screenId,
    objectName: name,
    projectKeys: distinct([...ix.projectKeys(chains.map((c) => c.projectId)), ...ix.projectKeys(viaWorkflows)]),
    what: `${q(field.name)} sits on screen ${q(name)}`,
    link: linkFor({ kind: 'screen', screenId }),
    evidence: chainWords.length > 0 ? [...chainWords, ...shownBy].join('; ')
      : shownBy.length > 0 ? `Screen ${q(name)} is shown by workflow transitions only: ${shownBy.join('; ')}`
        : `Screen ${q(name)} is not reached by any project through a screen scheme`,
  };
}

/**
 * The evidence of a row for a transition that shows a screen: which screen, where that was read, and the workflow
 * schemes of its workflow, as ruleRefSubject gives them ('transition "Start work" shows screen "Quillbrook incident
 * screen" (10062), read from the workflow's transitions; workflow scheme "Quillbrook incident workflow scheme"').
 */
export function transitionScreenEvidence(ix: SnapshotIndex, workflowId: string, transitionName: string, screenId: string, fromList: boolean, transitionId?: string): string {
  const screenName = ix.screensById.get(screenId)?.name;
  const schemes = (ix.workflowsById.get(workflowId)?.schemeIds ?? []).map((id) => q(ix.workflowSchemesById.get(id)?.name ?? id));
  const via = schemes.length === 0 ? '' : `; workflow scheme${schemes.length === 1 ? '' : 's'} ${schemes.join(', ')}`;
  const where = fromList ? "read from the workflow's transitions" : 'recorded on a workflow rule of the transition';
  const id = transitionId !== undefined && hasNameTwin(ix, workflowId, transitionId, transitionName) ? ` (id ${transitionId})` : '';
  return `transition ${q(transitionName)}${id} shows screen ${screenName === undefined ? screenId : `${q(screenName)} (${screenId})`}, ${where}${via}`;
}

/** Per index: the ids of each workflow's transitions by name (`workflowId` NUL name), from its lists and rule refs. */
const transitionIdsByName = new WeakMap<object, Map<string, Set<string>>>();

/**
 * Whether another transition of the same workflow has the same name: Jira allows it (JSM's default service workflow
 * has two "Resolved" transitions to "Done" on one screen), and the rows of the two would read the same. Read from the
 * workflow's transition lists (src/crawl/transition-screens.ts) and the workflow rule refs.
 */
function hasNameTwin(ix: SnapshotIndex, workflowId: string, transitionId: string, transitionName: string): boolean {
  let byName = transitionIdsByName.get(ix);
  if (byName === undefined) {
    byName = new Map();
    const add = (wf: string, id: string, name: string): void => {
      const k = `${wf}\u0000${name}`;
      const set = byName!.get(k);
      if (set) set.add(id);
      else byName!.set(k, new Set([id]));
    };
    for (const w of ix.snapshot.workflows) for (const t of transitionScreensOf(w) ?? []) add(w.id, t.transitionId, t.transitionName);
    for (const r of ix.snapshot.workflowRuleRefs) add(r.workflowId, r.transitionId, r.transitionName);
    transitionIdsByName.set(ix, byName);
  }
  const ids = byName.get(`${workflowId}\u0000${transitionName}`);
  return ids !== undefined && [...ids].some((id) => id !== transitionId);
}

/**
 * What follows a transition's quoted name in a row's "what": ' (to "Done")', and, when another transition of the
 * workflow has the same name (hasNameTwin), its id, so the two rows can be told apart: ' (id 121, to "Done")'.
 */
export function transitionTail(ix: SnapshotIndex, workflowId: string, transitionId: string, transitionName: string, toStatusName: string | null): string {
  const parts = [...(hasNameTwin(ix, workflowId, transitionId, transitionName) ? [`id ${transitionId}`] : []), ...(toStatusName ? [`to ${q(toStatusName)}`] : [])];
  return parts.length === 0 ? '' : ` (${parts.join(', ')})`;
}

/** A transition item's objectName: 'Resolved (W)', or 'Resolved (W, transition id 121)' when it has a name twin. */
export function transitionObjectName(ix: SnapshotIndex, workflowId: string, transitionId: string, transitionName: string, workflowName: string): string {
  return `${transitionName} (${workflowName}${hasNameTwin(ix, workflowId, transitionId, transitionName) ? `, transition id ${transitionId}` : ''})`;
}

export function projectSubject(project: ProjectRec, what: string, evidence: string | null): Subject {
  return {
    objectKind: 'project',
    objectId: project.id,
    objectName: `${project.key} (${project.name})`,
    projectKeys: [project.key],
    what,
    link: linkFor({ kind: 'project', projectKey: project.key }),
    evidence,
  };
}

export function issuesSubject(ix: SnapshotIndex, field: FieldRec, projectIds: readonly string[], what: string): Subject {
  return {
    objectKind: 'issues',
    objectId: field.id,
    objectName: `Values of ${q(field.name)}`,
    projectKeys: ix.projectKeys(projectIds),
    what,
    link: linkFor({ kind: 'field', fieldId: field.id }),
    evidence: null,
  };
}

/**
 * Whether the field's values come from a list of options a context holds: select lists, radio buttons, checkboxes,
 * multi-selects and cascading selects (Jira's schema type "option", "option-with-child", or an array of "option").
 */
export function hasOptions(field: FieldRec): boolean {
  if (field.schemaType === 'option' || field.schemaType === 'option-with-child') return true;
  return field.schemaType === 'array' && (field.schemaItems === 'option' || field.schemaItems === 'option-with-child');
}

/**
 * Where a context applies. Jira lets a project sit in only one context of a field, so a global context covers only the
 * live projects that no project-specific context of the same field maps; `ids` are the projects it covers (every
 * recorded company-managed project for a global context, less those: a team-managed project keeps its own fields),
 * `scope` says it in words ('every project', 'every company-managed project' when the snapshot records a team-managed
 * one, 'every project except PDASH, which has its own context', 'APPS, ITS', 'no project').
 */
export function contextReach(ix: SnapshotIndex, ctx: ContextRec, field: FieldRec): { ids: string[]; scope: string } {
  if (!ctx.isGlobalContext) return { ids: distinct(ctx.projectIds), scope: listKeys(ix.projectKeys(ctx.projectIds)) };
  const own = new Set(ix.contextsOf(field.id).filter((c) => c.id !== ctx.id && !c.isGlobalContext).flatMap((c) => c.projectIds).filter((p) => ix.projectsById.has(p)));
  // a team-managed project keeps its own fields: a global context does not reach it (index.ts contextProjectIds)
  const teamManaged = ix.snapshot.projects.some((p) => p.simplified);
  const ids = ix.snapshot.projects.filter((p) => !p.simplified).map((p) => p.id).filter((p) => !own.has(p));
  const every = teamManaged ? 'every company-managed project' : 'every project';
  if (own.size === 0) return { ids, scope: every };
  const keys = ix.projectKeys([...own].filter((p) => ix.projectsById.get(p)?.simplified !== true));
  if (keys.length === 0) return { ids, scope: every };
  return { ids, scope: `${every} except ${keyList(keys)}, which ${keys.length === 1 ? 'has its own context' : 'have their own contexts'}` };
}

export function contextSubject(ix: SnapshotIndex, ctx: ContextRec, field: FieldRec): Subject {
  const types = ctx.isAnyIssueType ? 'all issue types' : `${ctx.issueTypeIds.length} issue type${ctx.issueTypeIds.length === 1 ? '' : 's'}`;
  const evidence = `global=${ctx.isGlobalContext}; projects=${ctx.projectIds.join(',') || '-'}; issueTypes=${ctx.issueTypeIds.join(',') || 'any'}`;
  const link = linkFor({ kind: 'context', fieldId: field.id });
  const { ids, scope } = contextReach(ix, ctx, field);
  if (ix.schemesSite) {
    // a context is where the options (for option fields) and the default-value setting are kept; the field schemes
    // decide where the field is available. The crawl does not read default values, so the row names the setting the
    // context holds, never a value (on the test site no seeded context has one)
    const available = new Set(ix.fieldProjectIds(field.id));
    const reach = ids.filter((p) => available.has(p));
    const holds = hasOptions(field) ? 'the options and default-value setting' : 'the default-value setting';
    return {
      objectKind: 'context', objectId: ctx.id, objectName: ctx.name, projectKeys: ix.projectKeys(reach), link, evidence,
      what: `Context ${q(ctx.name)} holds ${holds} of ${q(field.name)} for ${scope}, ${types} (field schemes decide where the field is available)`,
    };
  }
  return {
    objectKind: 'context', objectId: ctx.id, objectName: ctx.name, projectKeys: ix.projectKeys(ids), link, evidence,
    what: `Context ${q(ctx.name)} applies ${q(field.name)} to ${scope}, ${types}`,
  };
}

export function configItemSubject(ix: SnapshotIndex, item: FieldConfigItem, field: FieldRec): Subject {
  const config = ix.fieldConfigsById.get(item.configId);
  const name = config?.name ?? `field configuration ${item.configId}`;
  const setting = item.isRequired && item.isHidden ? 'required and hidden' : item.isRequired ? 'required' : item.isHidden ? 'hidden' : 'shown';
  return {
    objectKind: 'fieldConfig',
    objectId: item.configId,
    objectName: name,
    projectKeys: ix.projectKeys(ix.configProjectIds(item.configId)),
    what: `Field configuration ${q(name)} makes ${q(field.name)} ${setting}`,
    link: linkFor({ kind: 'fieldConfig', configId: item.configId }),
    evidence: `required=${item.isRequired}; hidden=${item.isHidden}${item.renderer ? `; renderer=${item.renderer}` : ''}`,
  };
}

/**
 * Why the crawl cannot tell which field scheme these projects use: 'APPS is listed on more than one field scheme ("A",
 * "B"), and the crawl cannot tell which one Jira uses' (the fieldSchemes stage warns about each such project).
 */
export function unsureSchemeWords(ix: SnapshotIndex, projectIds: readonly string[]): string {
  const ids = distinct(projectIds);
  // at most SENTENCE_KEY_MAX keys, then "and N more projects": every row of a scheme change carries this note
  const keys = andKeys(ix.projectKeys(ids));
  const only = ids.length === 1 ? ids[0] : undefined;
  const names = only === undefined ? '' : ` (${ix.schemesListing(only).map((s) => q(s.name)).join(', ')})`;
  return `${keys} ${ids.length === 1 ? 'is' : 'are'} listed on more than one field scheme${names}, and the crawl cannot tell which one Jira uses`;
}

/**
 * Work type ids in plain words: each name quoted (JSM's names hold "or": "Submit a request or incident"), joined with
 * "and" ('"Bug", "Story" and "Task"'), as the change applies to each of them. join 'or' only where one of them is meant
 * ('if the request type creates "Bug" or "Task" issues'). The names are sorted (named work types by name, then the
 * unnamed ones by id), not left in the order Jira lists them: two field schemes list the same field's work types in
 * different orders, and the same field must read the same in every report.
 */
export function workTypeWords(ix: SnapshotIndex, ids: readonly string[], join: 'and' | 'or' = 'and'): string {
  // a work type whose name the crawl did not record (on a field-configuration site the issue types' names are read
  // only when the crawl reads them; a type deleted since) is said by its id, never quoted as if the id were its name
  const named = ids.filter((id) => workTypeNamed(ix, id)).map((id) => ix.workTypeName(id))
    .sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }) || (a < b ? -1 : a > b ? 1 : 0));
  const unnamed = ids.filter((id) => !workTypeNamed(ix, id)).sort((a, b) => Number(a) - Number(b) || (a < b ? -1 : a > b ? 1 : 0));
  const names = [...named.map(q), ...unnamed.map((id) => `issue type ${id}`)];
  return join === 'or' ? orList(names) : andList(names);
}

/** Whether the snapshot records the work type's name. */
export function workTypeNamed(ix: SnapshotIndex, id: string): boolean {
  return ix.workTypesById.get(id)?.name !== undefined;
}

/**
 * 'issues', '"Bug" or "Task" issues', or, when a work type's name was not recorded, 'issues of issue type 10010' (or
 * 'issues of "Bug" and issue type 10010'), so an id never stands where a name is read.
 */
export function issuesOfTypes(ix: SnapshotIndex, workTypeIds: readonly string[] | 'all', join: 'and' | 'or' = 'and'): string {
  if (workTypeIds === 'all') return 'issues';
  const words = workTypeWords(ix, workTypeIds, join);
  return workTypeIds.every((id) => workTypeNamed(ix, id)) ? `${words} issues` : `issues of ${words}`;
}

/** How a field scheme holds a field today, in plain words: 'optional', 'required', 'required for "Bug"', 'on "Bug" and "Task" only'. */
export function schemeSetting(ix: SnapshotIndex, scheme: FieldSchemeRec, field: FieldRec): string {
  if (!scheme.fieldIds.includes(field.id)) return 'not held';
  const item = ix.schemeItem(scheme.id, field.id) ?? defaultSchemeItem(scheme.id, field.id);
  const names = (ids: readonly string[]): string => workTypeWords(ix, ids);
  const only = item.workTypeIds.length > 0 ? ` on ${names(item.workTypeIds)} only` : '';
  const requiredFor = item.workTypeRequired.filter((w) => w.isRequired).map((w) => w.workTypeId);
  const optionalFor = item.workTypeRequired.filter((w) => !w.isRequired).map((w) => w.workTypeId);
  if (item.isRequired === true) return `required${optionalFor.length > 0 ? ` (optional for ${names(optionalFor)})` : ''}${only}`;
  if (requiredFor.length > 0) return `required for ${names(requiredFor)}${only}`;
  return `optional${only}`;
}

/**
 * Who uses a field scheme, for the 'what' of a scheme row: its projects the app can see, and a project it cannot see that
 * uses it, or may (SnapshotIndex.unseenSchemeUse; the fieldSchemes stage lists that project under Not covered): 'APPS',
 * 'no project', 'no project the app can see (a project it cannot see uses it, see Not covered)', 'APPS and a project
 * the app cannot see (see Not covered)'. A scheme with projects the app can see is not marked for warnings the stage
 * did not keep ('dropped'), which may concern any scheme.
 */
export function schemeUsers(ix: SnapshotIndex, scheme: FieldSchemeRec): string {
  const keys = ix.projectKeys(scheme.projectIds);
  const { use, why } = ix.unseenSchemeUse(scheme.id);
  // at most SENTENCE_KEY_MAX keys, then "and N more projects": a default scheme may serve hundreds of projects, and the
  // row's projectKeys keep every one
  if (use === 'none') return keys.length === 0 ? 'no project' : keyList(keys);
  const verb = use === 'certain' ? 'uses it' : 'may use it';
  if (!scheme.projectIds.some((p) => ix.projectsById.has(p))) return `no project the app can see (a project it cannot see ${verb}, see Not covered)`;
  if (why === 'dropped') return keys.length === 0 ? 'no project' : keyList(keys);
  return `${keyList(keys)} and ${use === 'certain' ? '' : 'maybe '}a project the app cannot see (see Not covered)`;
}

export function fieldSchemeSubject(ix: SnapshotIndex, scheme: FieldSchemeRec, field: FieldRec): Subject {
  const holds = scheme.fieldIds.includes(field.id);
  const item = ix.schemeItem(scheme.id, field.id) ?? defaultSchemeItem(scheme.id, field.id);
  const evidence = holds
    ? `required=${item.isRequired === null ? 'per work type' : item.isRequired}; workTypes=${item.workTypeIds.join(',') || 'all'}`
      + `${item.workTypeRequired.length > 0 ? `; perWorkType=${item.workTypeRequired.map((w) => `${w.workTypeId}:${w.isRequired}`).join(',')}` : ''}`
      + `; remove=${item.canRemove ? 'allowed' : 'not allowed'}; changeRequired=${item.canChangeRequired ? 'allowed' : 'not allowed'}`
    : `${field.id} is not in the scheme's field list`;
  return {
    objectKind: 'fieldScheme',
    objectId: scheme.id,
    objectName: scheme.name,
    projectKeys: ix.projectKeys(scheme.projectIds),
    what: holds
      ? `Field scheme ${q(scheme.name)} holds ${q(field.name)} (${schemeSetting(ix, scheme, field)}); used by ${schemeUsers(ix, scheme)}`
      : `Field scheme ${q(scheme.name)} does not hold ${q(field.name)}; used by ${schemeUsers(ix, scheme)}`,
    // the admin URL of one field scheme is not confirmed (docs/field-schemes.md 4.5)
    link: null,
    evidence,
  };
}

/**
 * The workflow's live projects: the crawl keeps the ids of deleted projects on a workflow (the test site's ct-seed-wf-* point at
 * 10000-10004, none of them live), and a row never names those, nor counts them.
 */
export function workflowProjectIds(ix: SnapshotIndex, workflowId: string): string[] {
  return (ix.workflowsById.get(workflowId)?.projectIds ?? []).filter((p) => ix.projectsById.has(p));
}

/**
 * What is known of a project id that the crawl did not record (the projects stage reads only the live projects the app
 * can browse), from the fieldSchemes stage: 'warned' when that stage warned that such a project uses a field scheme
 * (src/crawl/field-schemes.ts unseenProjectWarning: Jira lists it there as not deleted, so it is live or archived);
 * 'notLive' on a field-schemes snapshot whose fieldSchemes stage finished and kept all its warnings, which would have
 * warned about it if a field scheme listed it as not deleted (Jira lists a trashed project on its field scheme with
 * deleted: true, docs/field-schemes.md 2.2; whether a field scheme lists a team-managed project was not checked);
 * 'unknown' otherwise (a field-configuration site, where nothing tells a deleted project from one the app cannot browse).
 */
export type UnrecordedProject = 'warned' | 'notLive' | 'unknown';

const UNSEEN_PROJECT_RE = /^fieldSchemes: no project (?:(\S+) \((\d+)\)|(\d+)) is visible to the app, but it uses field scheme (\S+) \(/;

/** The projects the fieldSchemes stage warned about (unseenProjectWarning): id -> its key (null when not given) and the schemes it is listed on. */
function warnedProjects(ix: SnapshotIndex): Map<string, { key: string | null; schemeIds: string[] }> {
  const out = new Map<string, { key: string | null; schemeIds: string[] }>();
  for (const w of ix.snapshot.stages.fieldSchemes?.warnings ?? []) {
    const m = UNSEEN_PROJECT_RE.exec(w);
    const id = m?.[2] ?? m?.[3];
    const schemeId = m?.[4];
    if (m === null || id === undefined || schemeId === undefined) continue;
    const seen = out.get(id) ?? { key: m[1] ?? null, schemeIds: [] };
    if (!seen.schemeIds.includes(schemeId)) seen.schemeIds.push(schemeId);
    out.set(id, seen);
  }
  return out;
}

export function unrecordedProject(ix: SnapshotIndex, projectId: string): UnrecordedProject {
  if (warnedProjects(ix).has(projectId)) return 'warned';
  const stage = ix.snapshot.stages.fieldSchemes;
  const last = stage?.warnings[stage.warnings.length - 1];
  const complete = stage?.status === 'done' && !(last !== undefined && WARNINGS_DROPPED_RE.test(last));
  return ix.fieldModel === 'fieldSchemes' && complete ? 'notLive' : 'unknown';
}

/** A project id a workflow lists that the app cannot see and that may be live (unrecordedProject 'warned' or 'unknown'). */
export interface HiddenProject {
  id: string;
  kind: 'warned' | 'unknown';
  /** 'HIDDEN (10099)' when the fieldSchemes stage gave its key, else 'project 10003' */
  label: string;
  /** the field schemes the fieldSchemes stage warned it is listed on (warned only) */
  schemeIds: string[];
}

/** The ids the workflow lists that no recorded project has and that may be live (unrecordedProject), in list order. */
export function workflowHiddenProjects(ix: SnapshotIndex, workflowId: string): HiddenProject[] {
  const warned = warnedProjects(ix);
  const out: HiddenProject[] = [];
  for (const id of new Set(ix.workflowsById.get(workflowId)?.projectIds ?? [])) {
    if (ix.projectsById.has(id)) continue;
    const kind = unrecordedProject(ix, id);
    if (kind === 'notLive') continue;
    const w = warned.get(id);
    out.push({ id, kind, label: w?.key ? `${w.key} (${id})` : `project ${id}`, schemeIds: w?.schemeIds ?? [] });
  }
  return out;
}

/** A workflow the crawl read that lists projects, none of them live: no live project uses it. */
export function workflowOnlyOnDeletedProjects(ix: SnapshotIndex, workflowId: string): boolean {
  const wf = ix.workflowsById.get(workflowId);
  return wf !== undefined && wf.projectIds.length > 0 && workflowProjectIds(ix, workflowId).length === 0 && workflowHiddenProjects(ix, workflowId).length === 0;
}

/** src/crawl/shared.ts addWarning: past the warning cap, the stage's last warning counts the warnings it did not keep. */
const WARNINGS_DROPPED_RE = /^… and \d+ more warnings? not kept$/;

/**
 * Why which projects use a workflow is not known: 'failed' when the workflows stage warned that its projectUsages read
 * failed; 'maybe' when it lists no project and the stage dropped warnings past the cap (its projects may have been read
 * and answered none, an inactive workflow, or its warning may be among those not kept).
 */
export type UsageUnread = 'failed' | 'maybe';

/**
 * UsageUnread, or 'notAsked': the crawl did not ask which projects use the workflow (it asks only for one whose
 * transition screen holds a custom field; src/crawl/transition-screens.ts workflowProjectsRead false).
 */
export type UsageUnknown = UsageUnread | 'notAsked';

/**
 * Whether the crawl could not read which projects use the workflow, and why (UsageUnread): src/crawl/workflows-v2.ts
 * usageIds warns ("workflows: <status> on /rest/api/3/workflow/<id>/projectUsages; the projects using workflow <name>
 * could not be read") and stores no project ('failed'). A workflow with no project, in a workflows stage that dropped
 * warnings past the cap, counts as unread too ('maybe'): its warning may be among those not kept. Null when read.
 */
export function workflowUsageUnreadWhy(ix: SnapshotIndex, workflowId: string): UsageUnread | null {
  const wf = ix.workflowsById.get(workflowId);
  if (wf === undefined || wf.projectIds.length > 0) return null;
  const warnings = ix.snapshot.stages.workflows?.warnings ?? [];
  const mark = `/rest/api/3/workflow/${encodeURIComponent(workflowId)}/projectUsages;`;
  if (warnings.some((w) => w.startsWith('workflows: ') && w.includes(mark))) return 'failed';
  const last = warnings[warnings.length - 1];
  return last !== undefined && WARNINGS_DROPPED_RE.test(last) ? 'maybe' : null;
}

/** Whether which projects use the workflow is not known (workflowUsageUnreadWhy, either reason). */
export function workflowUsageUnread(ix: SnapshotIndex, workflowId: string): boolean {
  return workflowUsageUnreadWhy(ix, workflowId) !== null;
}

/**
 * What is known of a workflow's projects when they are not known, as a clause (W quoted): 'which projects use workflow
 * W could not be read' when the read failed; when it may only have been a warning the stage did not keep, what was
 * seen ('workflow W lists no project, but the workflows stage did not keep all its warnings, so whether its projects
 * were read is not known'), never that the read failed.
 */
export function usageUnreadWords(why: UsageUnknown, W: string): string {
  if (why === 'notAsked') return `which projects use workflow ${W} was not read`;
  return why === 'failed'
    ? `which projects use workflow ${W} could not be read`
    : `workflow ${W} lists no project, but the workflows stage did not keep all its warnings, so whether its projects were read is not known`;
}

/** The short note a summary carries for it: '(its projects were not read)', or '(its projects are not known)'. */
export function usageUnreadNote(why: UsageUnknown): string {
  return why === 'maybe' ? '(its projects are not known)' : '(its projects were not read)';
}

/**
 * The projects a workflow rule's row of a change other than delete rests on: the workflow's live projects among
 * `candidates` (the projects the change reaches); when which projects use the workflow is not known
 * (workflowUsageUnreadWhy), every candidate, and `unread` says why: the row is then said as holding only if one of them
 * uses the workflow (ifWorkflowUsed). `unread` is false when the projects were read.
 */
export function ruleHitOf(ix: SnapshotIndex, workflowId: string, candidates: Iterable<string>): { hit: string[]; unread: false | UsageUnread } {
  const pool = [...new Set(candidates)];
  const why = workflowUsageUnreadWhy(ix, workflowId);
  if (why !== null) return { hit: pool.filter((p) => ix.projectsById.has(p)), unread: why };
  const live = new Set(workflowProjectIds(ix, workflowId));
  return { hit: pool.filter((p) => live.has(p)), unread: false };
}

/**
 * ' in APPS, ITS' dropped from a summary or said as ' there' in a sentence: the projects are said in the condition. A
 * long list is written in a row as keyList shortens it ('A, B, ... and 3 more projects'), so that form goes too.
 */
function dropKeys(text: string, keys: string, by: string): string {
  if (keys === '') return text;
  const short = keyList(keys.split(', '));
  const once = text.split(` in ${keys}`).join(by);
  return short === keys ? once : once.split(` in ${short}`).join(by);
}

/**
 * A workflow rule's row (of any change but delete, which has deleteRuleRow) when which projects use the workflow could
 * not be read: `item` is the row the rule gets if every project of `keys` (those the change reaches) used it. The row
 * is said as holding only if one does: it names and counts no project, BREAKS becomes MAY_CHANGE (other effects stay),
 * the sentence opens "If a project of <keys> uses workflow W, " and ends with what is known of the workflow's projects
 * (usageUnreadWords: "; which projects use workflow W could not be read" when the read failed), and the summary carries
 * the same condition (README Verdict table: "projects not read"). `outcomes`: shorter forms of the row's own outcome
 * (no condition, no project keys), tried after the row's summary and before the generic last resort, so a long summary
 * keeps saying what happens ("If a project uses this workflow, Reopen may leave issues without a required value").
 */
export function ifWorkflowUsed(item: ImpactItem, ref: Pick<WorkflowRuleRef, 'workflowName' | 'transitionName'>, keys: readonly string[], fieldName: string, why: UsageUnknown, outcomes: readonly string[] = []): ImpactItem {
  const list = keys.join(', ');
  const W = q(ref.workflowName);
  const effect: Effect = item.effect === 'BREAKS' ? 'MAY_CHANGE' : item.effect;
  const who = keys.length === 0 ? 'a project' : keys.length === 1 ? list : `a project of ${keyList(keys)}`;
  const text = dropKeys(item.consequence, list, ' there');
  const consequence = `If ${who} uses workflow ${W}, ${lowerFirst(text)}; ${usageUnreadWords(why, W)}`;
  const base = dropKeys(item.summary, list, '');
  // a summary that opens with the transition's or the field's name keeps its capitals
  const lead = (b: string): string => ([ref.transitionName, fieldName].some((n) => n !== '' && b.startsWith(n)) ? b : lowerFirst(b));
  // the field's name as "the field", to make it fit: only when it is named once, and not inside the transition's name
  const own = fieldName === '' || ref.transitionName.includes(fieldName) ? -1 : base.indexOf(fieldName);
  const swapped = own < 0 || base.indexOf(fieldName, own + 1) >= 0 ? null
    : `${base.slice(0, own)}${own === 0 ? 'The field' : 'the field'}${base.slice(own + fieldName.length)}`;
  const forms = swapped === null ? [base] : [base, swapped];
  const shorter = [...new Set(outcomes.map((o) => dropKeys(o, list, '')))];
  const summary = /^Not affected\b/.test(base)
    ? fit(base, 'Not affected, whichever project uses this workflow')
    : fit(...forms.map((f) => `If ${who} uses this workflow, ${lead(f)}`), ...forms.map((f) => `If a project uses this workflow, ${lead(f)}`),
      ...shorter.map((f) => `If ${who} uses this workflow, ${lead(f)}`), ...shorter.map((f) => `If a project uses this workflow, ${lead(f)}`),
      // a NONE row whose own summary says something changes (a transition screen that starts or stops marking the field
      // required) is never said as "Not affected"
      effect === 'NONE' ? 'Nothing stops working, whichever project uses this workflow'
        : effect === 'COSMETIC' ? `A visible change if a project uses this workflow ${usageUnreadNote(why)}`
          : `May change if a project uses this workflow ${usageUnreadNote(why)}`);
  return { ...item, effect, projectKeys: [], consequence, summary };
}

/**
 * The projects a workflow lists that the app cannot see and that the fieldSchemes stage warned use field scheme
 * `schemeId` (workflowHiddenProjects, 'warned' and listed on it): Jira lists them there as not deleted, so a change to
 * that scheme reaches them if they are live. None when which projects use the workflow is not known (ifWorkflowUsed
 * says that instead).
 */
export function workflowHiddenOnScheme(ix: SnapshotIndex, workflowId: string, schemeId: string): HiddenProject[] {
  if (workflowUsageUnread(ix, workflowId)) return [];
  return workflowHiddenProjects(ix, workflowId).filter((h) => h.kind === 'warned' && h.schemeIds.includes(schemeId));
}

/** The words a row uses for hidden projects in place of project keys: 'HIDDEN (10099)', 'HIDDEN (10099) and project 10098'. */
export function hiddenLabels(hidden: readonly HiddenProject[]): string {
  return andList(hidden.map((h) => h.label));
}

/**
 * A workflow rule's row (of any change but delete, which has its own hidden-project rows) when the only projects of the
 * change's reach that run the workflow are ones the app cannot see that may be live (workflowHiddenOnScheme, or for a
 * screen change workflowHiddenProjects): `item` is the row the rule gets if those projects were seen, built with
 * hiddenLabels as its keys. As delete's rows, it is said as holding if one is live: it names and counts no project,
 * BREAKS becomes MAY_CHANGE (other effects stay), the sentence opens "If HIDDEN (10099) is live, " (" and uses S" when
 * the project is listed on several field schemes) and closes with what is known of it, and the summary carries the
 * same condition, or "(project not visible)". `outcomes`: shorter forms of the row's own outcome, as ifWorkflowUsed's.
 * `schemeName`: the field scheme the change is on (quoted), null for a change on no field scheme.
 */
export function ifHiddenLive(item: ImpactItem, ref: Pick<WorkflowRuleRef, 'workflowName' | 'transitionName'>, hidden: readonly HiddenProject[], fieldName: string, outcomes: readonly string[] = [], schemeName: string | null = null): ImpactItem {
  const one = hidden.length === 1;
  const label = hiddenLabels(hidden);
  const W = q(ref.workflowName);
  const several = schemeName !== null && hidden.some((h) => h.schemeIds.length > 1);
  const cond = `${one ? `If ${label} is live` : `If any of ${label} is live`}${several ? ` and uses ${schemeName}` : ''}`;
  const it = one ? 'it' : 'they';
  const known = hidden.every((h) => h.kind === 'warned')
    ? `Jira lists ${one ? 'it' : 'them'} on ${schemeName === null ? 'a field scheme' : `field scheme ${schemeName}${several ? ' and on another one' : ''}`} as not deleted (see Not covered), but ${it} may be archived`
    : `${it} may be deleted or archived, or the app may lack Browse permission there`;
  const effect: Effect = item.effect === 'BREAKS' ? 'MAY_CHANGE' : item.effect;
  const consequence = `${cond}, ${lowerFirst(dropKeys(item.consequence, label, ' there'))}; workflow ${W} lists ${label}, which the app cannot see: ${known}, so whether ${one ? 'it is' : 'they are'} live is not known`;
  const base = dropKeys(item.summary, label, '');
  const lead = (b: string): string => ([ref.transitionName, fieldName].some((n) => n !== '' && b.startsWith(n)) ? b : lowerFirst(b));
  const own = fieldName === '' || ref.transitionName.includes(fieldName) ? -1 : base.indexOf(fieldName);
  const swapped = own < 0 || base.indexOf(fieldName, own + 1) >= 0 ? null
    : `${base.slice(0, own)}${own === 0 ? 'The field' : 'the field'}${base.slice(own + fieldName.length)}`;
  const forms = swapped === null ? [base] : [base, swapped];
  const shorter = [...new Set(outcomes.map((o) => dropKeys(o, label, '')))];
  const summary = /^Not affected\b/.test(base)
    ? fit(base, 'Not affected, whichever project uses this workflow')
    : fit(...[...forms, ...shorter].map((f) => `${cond}, ${lead(f)}`),
      ...[...forms, ...shorter].map((f) => `${upperFirst(f)} (project not visible)`),
      effect === 'NONE' ? 'Nothing stops working, whichever project uses this workflow'
        : effect === 'COSMETIC' ? 'A visible change if a project the app cannot see is live'
          : 'May change if a project the app cannot see is live');
  return { ...item, effect, projectKeys: [], consequence, summary };
}

/**
 * A workflow the crawl read whose projects were read and none is live: it lists only projects known not to be live
 * (unrecordedProject 'notLive'), or none at all (an inactive workflow no project or workflow scheme uses). No live
 * project runs its transitions. A project it lists that the app cannot see and that may be live (workflowHiddenProjects)
 * keeps it from counting.
 */
export function workflowInNoLiveProject(ix: SnapshotIndex, workflowId: string): boolean {
  return ix.workflowsById.has(workflowId) && workflowProjectIds(ix, workflowId).length === 0 && !workflowUsageUnread(ix, workflowId)
    && workflowHiddenProjects(ix, workflowId).length === 0;
}

export function ruleRefSubject(ix: SnapshotIndex, ref: WorkflowRuleRef, field: FieldRec): Subject {
  const wf = ix.workflowsById.get(ref.workflowId);
  const to = transitionTail(ix, ref.workflowId, ref.transitionId, ref.transitionName, ref.toStatusName);
  const schemes = (wf?.schemeIds ?? []).map((id) => q(ix.workflowSchemesById.get(id)?.name ?? id));
  const screen = ref.hasScreen === null ? '' : ref.hasScreen ? '; the transition shows a screen' : '; the transition shows no screen';
  const via = schemes.length === 0 ? '' : `; workflow scheme${schemes.length === 1 ? '' : 's'} ${schemes.join(', ')}`;
  return {
    objectKind: 'transition',
    objectId: `${ref.workflowId}/${ref.transitionId}`,
    objectName: transitionObjectName(ix, ref.workflowId, ref.transitionId, ref.transitionName, ref.workflowName),
    projectKeys: ix.projectKeys(workflowProjectIds(ix, ref.workflowId)),
    what: `${ruleKindWord(ref)} ${q(ruleTypeLabel(ref.ruleType, ref.ruleSubType))} on transition ${q(ref.transitionName)}${to} in workflow ${q(ref.workflowName)} names ${q(field.name)}`,
    link: linkFor({ kind: 'workflow', workflowName: ref.workflowName, transitionId: ref.transitionId }),
    evidence: `${ref.ruleType} at ${ref.path}${screen}${via}`,
  };
}

/** Request types with no request type group do not appear on the customer portal. Unknown (older snapshots) reads as on it. */
export function onPortal(rt: RequestTypeRec): boolean {
  return rt.groupIds === undefined || rt.groupIds.length > 0;
}

/** The request type's work type, named when the snapshot knows it: work type "Ask a question" (10050), else its id. */
function requestWorkType(ix: SnapshotIndex | undefined, id: string): string {
  const name = ix?.workTypeName(id);
  return name !== undefined && name !== id ? `${q(name)} (${id})` : id;
}

export function requestTypeSubject(rt: RequestTypeRec, field: FieldRec, ix?: SnapshotIndex): Subject {
  const required = rt.requiredFieldIds.includes(field.id);
  const hidden = !rt.portalFieldIds.includes(field.id) && rt.hiddenFieldIds.includes(field.id);
  const holds = rt.portalFieldIds.includes(field.id) || rt.hiddenFieldIds.includes(field.id);
  const how = required ? 'as a required field' : hidden ? 'as a hidden field with a preset value' : 'as an optional field';
  const portal = onPortal(rt);
  const form = portal ? 'its portal form' : 'its request form';
  // only the missing group was read; which channels (email, agents) use the form is not
  const offPortal = portal ? '' : ' (no request type group, so not shown on the customer portal)';
  return {
    objectKind: 'requestType',
    objectId: rt.id,
    objectName: rt.name,
    projectKeys: [rt.projectKey],
    what: holds
      ? `Request type ${q(rt.name)} in ${rt.projectKey} has ${q(field.name)} on ${form} ${how}${offPortal}`
      : `Request type ${q(rt.name)} in ${rt.projectKey} does not have ${q(field.name)} on ${form}${offPortal}`,
    link: linkFor({ kind: 'requestType', projectKey: rt.projectKey, requestTypeId: rt.id }),
    evidence: `${portal ? 'portal' : 'request'} form: ${required ? 'required' : hidden ? 'hidden, preset' : holds ? 'visible' : 'not on it'}`
      + `${rt.issueTypeId ? `; work type ${requestWorkType(ix, rt.issueTypeId)}` : ''}${rt.groupIds !== undefined && rt.groupIds.length === 0 ? '; no request type group' : ''}`,
  };
}

/**
 * The live projects of a rule's scope, by key: a scope can hold the id of a project deleted after the rule was scoped,
 * or of a project of another site (an imported export), and a row never names or counts those. The link keys: the
 * rule lives under its project's settings only when its scope is that one live project; a rule scoped to several
 * projects, or only to projects that are not live, opens from the global automation page.
 */
function automationKeys(ix: SnapshotIndex, projectIds: readonly string[]): { keys: string[]; linkKeys: string[] } {
  // a project the fieldSchemes stage warned about is named by its key and counted, as reachKeys does for JQL
  const live = projectIds.filter((p) => ix.projectsById.has(p) || ix.unseenProjectKey(p) !== null);
  const keys = ix.projectKeys(live);
  return { keys, linkKeys: projectIds.length === 1 ? keys : ix.projectKeys(projectIds) };
}

/**
 * The ids of a rule's scope that the app did not record and that may still be live (unrecordedProject 'unknown': a
 * field-configuration site, or a fieldSchemes stage that did not finish or did not keep all its warnings, where nothing
 * tells a deleted project from one the app cannot browse). A project the fieldSchemes stage warned about is left out:
 * it has a key and its own note.
 */
function automationUnknownIds(ix: SnapshotIndex, projectIds: readonly string[]): string[] {
  return distinct(projectIds).filter((p) => !ix.projectsById.has(p) && ix.unseenProjectKey(p) === null && unrecordedProject(ix, p) === 'unknown');
}

/**
 * The note on a rule scoped to projects the app cannot see: those the fieldSchemes stage warned about, by key, and any
 * other id that may be live (automationUnknownIds), as reachKeys says it for JQL.
 */
function automationUnseenNote(ix: SnapshotIndex, projectIds: readonly string[]): string | null {
  const unseen = distinct(projectIds).filter((p) => !ix.projectsById.has(p)).map((p) => ix.unseenProjectKey(p)).filter((k): k is string => k !== null);
  const unknown = automationUnknownIds(ix, projectIds);
  // "also" only when the scope holds a project the row already names (recorded, or warned about with a key)
  const alsoNamed = projectIds.some((p) => ix.projectsById.has(p) || ix.unseenProjectKey(p) !== null);
  const notes = [
    ...(unseen.length === 0 ? [] : [`${andList([...unseen].sort())} ${unseen.length === 1 ? 'is a project' : 'are projects'} the app cannot see (see Not covered)`]),
    ...(unknown.length === 0 ? [] : [`it is ${alsoNamed ? 'also ' : ''}scoped to ${unknown.length === 1 ? 'project' : 'projects'} ${andList(unknown)}, which the app cannot see`]),
  ];
  return notes.length === 0 ? null : notes.join('; ');
}

/**
 * A rule scoped to projects (not global) none of which is live: it runs in no live project. Only ids known not to be
 * live count (unrecordedProject 'notLive': a field-schemes snapshot whose fieldSchemes stage finished and kept all its
 * warnings, which would have warned about a project a field scheme lists as not deleted). A project the fieldSchemes
 * stage warned about, and an id nothing tells from a project the app cannot browse ('unknown'), keep the rule in
 * (automationScopeUnseen gives the row then).
 */
export function automationScopeNotLive(ix: SnapshotIndex, projectIds: readonly string[]): boolean {
  return projectIds.length > 0 && projectIds.every((p) => !ix.projectsById.has(p) && ix.unseenProjectKey(p) === null && unrecordedProject(ix, p) === 'notLive');
}

/** The sentence and summary of a rule whose scope holds no live project (automationScopeNotLive): nothing changes. */
export function automationScopeNotLiveRow(projectIds: readonly string[]): { consequence: string; summary: string } {
  return {
    consequence: `Nothing changes: the rule is scoped only to ${projectIds.length === 1 ? 'project' : 'projects'} ${[...new Set(projectIds)].join(', ')}, none of them a live project, so it runs in no live project`,
    summary: "Not affected: no live project is in this rule's scope",
  };
}

/**
 * The ids of a rule's scope when it is scoped (not global) to no project the app can see or was warned about, but to
 * at least one id that may be live (automationUnknownIds); null otherwise. Its row is then said as holding if one of
 * them is live (ifScopeLive).
 */
export function automationScopeUnseen(ix: SnapshotIndex, projectIds: readonly string[]): string[] | null {
  if (projectIds.length === 0 || projectIds.some((p) => ix.projectsById.has(p) || ix.unseenProjectKey(p) !== null)) return null;
  const unknown = automationUnknownIds(ix, projectIds);
  return unknown.length === 0 ? null : unknown;
}

/**
 * An automation rule's row when its scope holds only projects the app cannot see that may be live (automationScopeUnseen),
 * as ifHiddenLive does for workflows: `item` is the row the rule gets if they were live. The sentence opens "If project
 * 10777 is live, " and closes with what is known of it; BREAKS becomes MAY_CHANGE (other effects stay); the summary
 * carries the condition, or "(project not visible)"; the row names and counts no project. `outcomes`: shorter forms of
 * the row's own summary, tried before the generic last resort.
 */
export function ifScopeLive(item: ImpactItem, ids: readonly string[], outcomes: readonly string[] = []): ImpactItem {
  const one = ids.length === 1;
  const label = `${one ? 'project' : 'projects'} ${andList([...ids])}`;
  const cond = one ? `If ${label} is live` : `If any of ${label} is live`;
  const effect: Effect = item.effect === 'BREAKS' ? 'MAY_CHANGE' : item.effect;
  const consequence = `${cond}, ${lowerFirst(item.consequence)}; the rule is scoped only to ${label}, which the app cannot see: ${one ? 'it' : 'they'} may be deleted or archived, or the app may lack Browse permission there, so whether ${one ? 'it is' : 'they are'} live is not known`;
  const summary = /^Not affected\b/.test(item.summary)
    ? fit(item.summary, 'Not affected, whichever project the rule runs in')
    : fit(...[item.summary, ...outcomes].map((o) => `${cond}, ${lowerFirst(o)}`), ...[item.summary, ...outcomes].map((o) => `${upperFirst(o)} (project not visible)`),
      effect === 'NONE' ? 'Nothing stops working, whichever project the rule runs in'
        : effect === 'COSMETIC' ? 'A visible change if a project the app cannot see is live'
          : 'May change if a project the app cannot see is live');
  return { ...item, effect, projectKeys: [], consequence, summary };
}

export function automationSubject(ix: SnapshotIndex, ref: AutomationRef, field: FieldRec): Subject {
  const { keys, linkKeys } = automationKeys(ix, ref.projectIds);
  const only = ref.projectIds.length === 1 ? ix.projectsById.get(ref.projectIds[0] ?? '') : undefined;
  const form = ref.form === 'NAME' ? 'by name' : 'by id';
  return {
    objectKind: 'automationRule',
    objectId: ref.ruleId,
    objectName: ref.ruleName,
    projectKeys: keys,
    what: withReachNote(`Rule ${q(ref.ruleName)} (${ref.state}) refers to ${q(field.name)} ${form} in its ${ref.componentKind} ${q(ref.componentType)}: ${ref.asWritten}`, automationUnseenNote(ix, ref.projectIds)),
    link: linkFor({ kind: 'automationRule', ruleId: ref.ruleId, projectKeys: linkKeys, projectTypeKey: only?.typeKey ?? null }),
    evidence: `${ref.path}: ${ref.asWritten}`,
  };
}

/** All references to one field from one automation rule. */
export interface AutomationRule {
  ruleId: string;
  ruleName: string;
  state: string;
  /** the rule's scope (empty = global) */
  projectIds: string[];
  refs: AutomationRef[];
}

/** Groups the references by rule, in first-seen order: one item per rule, as for JQL texts. */
export function automationRules(refs: readonly AutomationRef[]): AutomationRule[] {
  const out = new Map<string, AutomationRule>();
  for (const ref of refs) {
    const rule = out.get(ref.ruleId);
    if (rule) {
      rule.refs.push(ref);
      rule.projectIds = distinct([...rule.projectIds, ...ref.projectIds]);
    } else {
      out.set(ref.ruleId, { ruleId: ref.ruleId, ruleName: ref.ruleName, state: ref.state, projectIds: [...ref.projectIds], refs: [ref] });
    }
  }
  return [...out.values()];
}

/** 'its trigger "jira.issue.field.changed"' */
export function componentWords(ref: AutomationRef): string {
  return `its ${ref.componentKind} ${q(ref.componentType)}`;
}

/** One rule with every place it refers to the field (the subject of the one item per rule). */
export function automationRuleSubject(ix: SnapshotIndex, rule: AutomationRule, field: FieldRec): Subject {
  const [first, ...rest] = rule.refs;
  if (first && rest.length === 0) return automationSubject(ix, first, field);
  const { keys, linkKeys } = automationKeys(ix, rule.projectIds);
  const only = rule.projectIds.length === 1 ? ix.projectsById.get(rule.projectIds[0] ?? '') : undefined;
  const places = rule.refs.map((r) => `${componentWords(r)} ${r.form === 'NAME' ? 'by name' : 'by id'} (${r.asWritten})`);
  return {
    objectKind: 'automationRule',
    objectId: rule.ruleId,
    objectName: rule.ruleName,
    projectKeys: keys,
    what: withReachNote(`Rule ${q(rule.ruleName)} (${rule.state}) refers to ${q(field.name)} in ${andList(places)}`, automationUnseenNote(ix, rule.projectIds)),
    link: linkFor({ kind: 'automationRule', ruleId: rule.ruleId, projectKeys: linkKeys, projectTypeKey: only?.typeKey ?? null }),
    evidence: rule.refs.map((r) => `${r.path}: ${r.asWritten}`).join('; '),
  };
}

export const EFFECT_RANK: Record<Effect, number> = { BREAKS: 3, MAY_CHANGE: 2, COSMETIC: 1, NONE: 0 };

/** One part of an object's verdict: its effect, rule, a clause naming the part, and that clause's one-line summary. */
export interface PartVerdict {
  effect: Effect;
  rule: string;
  text: string;
  summary: string;
}

/**
 * 'The board ...' -> 'the board ...' and 'A required-field validator ...' -> 'a required-field validator ...' for a
 * clause joined after another (names such as Jira and all-caps keys kept: a project key has at least two letters).
 */
export function lowerFirst(s: string): string {
  return (/^[A-Z][a-z]/.test(s) || /^A /.test(s)) && !/^Jira\b/.test(s) ? `${s.charAt(0).toLowerCase()}${s.slice(1)}` : s;
}

export function upperFirst(s: string): string {
  return s.length === 0 ? s : `${s.charAt(0).toUpperCase()}${s.slice(1)}`;
}

/** The worst part decides the effect, rule and summary; the distinct clauses are joined, worst first. */
export function combineParts(parts: readonly PartVerdict[]): PartVerdict {
  const sorted = [...parts].sort((a, b) => EFFECT_RANK[b.effect] - EFFECT_RANK[a.effect]);
  const worst = sorted[0] ?? { effect: 'NONE' as const, rule: '', text: '', summary: '' };
  const texts = distinct(sorted.map((p) => p.text));
  return { effect: worst.effect, rule: worst.rule, text: upperFirst(texts.map((t, i) => (i === 0 ? t : lowerFirst(t))).join('; ')), summary: worst.summary };
}

/** Splits a sentence into its '; '-joined clauses, never inside brackets or double quotes. */
export function clausesOf(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === '(') depth += 1;
    else if (c === ')') depth = Math.max(0, depth - 1);
    else if (c === ';' && depth === 0 && text[i + 1] === ' ') {
      out.push(text.slice(start, i));
      start = i + 2;
      i += 1;
    }
  }
  out.push(text.slice(start));
  return out;
}

/** The two ways a board's sentence opens on its JQL, and the opening when both say the same. */
const BOARD_LEADS = ["The board's filter", "The sub-filter's JQL"] as const;
const BOARD_BOTH = "The board's filter and its sub-filter";
const PLURAL_VERBS: readonly (readonly [string, string])[] = [['still says ', 'still say '], ['still sorts by ', 'still sort by '], ['names ', 'name '], ['sorts by ', 'sort by ']];

/** What follows the opening of a board sentence ('names a field in the trash: ...'), or null for another opening. */
function boardLeadRest(lead: string): string | null {
  for (const subject of BOARD_LEADS) if (lead.startsWith(`${subject} `)) return lead.slice(subject.length + 1);
  return null;
}

function pluralLead(rest: string): string | null {
  for (const [one, many] of PLURAL_VERBS) if (rest.startsWith(one)) return `${BOARD_BOTH} ${many}${rest.slice(one.length)}`;
  return null;
}

/**
 * The clauses that say a board shows no issues at all. The board's filter and its sub-filter are AND-ed, so once one of
 * them returns nothing the board shows nothing, whatever the other's search would still match.
 */
export const BOARD_SHOWS_NONE_CLAUSES: readonly string[] = ['search by that name returns no issues, so the board shows none', TRASHED_EMPTY_BOARD_NONE];

/**
 * The rename counterpart: a board text that ANDs the old name ("the board may keep showing its issues for a while
 * (...), then it may show none", RENAME_THEN.board_sub_filter, which the board's filter row ends with too) and one that
 * ORs it ("... then it may show fewer: ...", RENAME_THEN_SOME.board_sub_filter) stop matching the name at the same
 * moment, and once the AND-ed one matches nothing the board shows nothing: "fewer" is never seen on the board.
 */
const RENAME_BOARD_NONE = RENAME_THEN.board_sub_filter;
const RENAME_BOARD_FEWER_LEAD = ((): string => {
  const text = RENAME_THEN_SOME.board_sub_filter('');
  return text.slice(0, text.indexOf('then it may show fewer'));
})();
const renameFewer = (c: string): boolean => {
  const k = lowerFirst(c);
  return k.startsWith(RENAME_BOARD_FEWER_LEAD) && k.slice(RENAME_BOARD_FEWER_LEAD.length).startsWith('then it may show fewer');
};

/**
 * The consequence of one board item from the sentences of its rows (worst first): a clause said by several rows is said
 * once, after the rows' own clauses, and two openings that differ only in "the board's filter" and "the sub-filter's
 * JQL" become one ("The board's filter and its sub-filter name a field in the trash: ..."). When one row says the board
 * shows none, the other rows keep only their opening (what Jira's validation reports) and their restore clause: what
 * their own search would still return does not reach the board. On a rename, when one row says the board may later show
 * none, the other rows drop their "then it may show fewer" clause the same way, so the timing is said once.
 */
export function mergeBoardConsequences(texts: readonly string[]): string {
  const parsed = distinct(texts).map(clausesOf);
  const empties = (row: readonly string[]): boolean => row.some((c) => BOARD_SHOWS_NONE_CLAUSES.includes(lowerFirst(c)));
  const anyEmpty = parsed.some(empties);
  const emptied = anyEmpty ? parsed.map((row) => (empties(row) ? row : row.filter((c, i) => i === 0 || /^restoring /i.test(c)))) : parsed;
  // rename: once one text that ANDs the old name may leave the board empty, another's "then it may show fewer" is dropped
  // (RENAME_BOARD_FEWER_LEAD); its opening (what Jira's validation reports) stays
  const renameNone = parsed.some((row) => row.some((c) => lowerFirst(c) === RENAME_BOARD_NONE));
  const rows = renameNone ? emptied.map((row) => row.filter((c, i) => i === 0 || !renameFewer(c))) : emptied;
  if (rows.length <= 1) return (rows[0] ?? []).join('; ');
  const key = (c: string): string => lowerFirst(c);
  const counts = new Map<string, number>();
  for (const row of rows) for (const c of new Set(row.slice(1).map(key))) counts.set(c, (counts.get(c) ?? 0) + 1);
  const shared = new Set([...counts].filter(([, n]) => n > 1).map(([c]) => c));
  const out: string[] = [];
  const said = new Set<string>();
  const say = (c: string): void => {
    const k = key(c);
    if (said.has(k)) return;
    said.add(k);
    out.push(c);
  };
  const used = new Set<number>();
  rows.forEach((row, i) => {
    if (used.has(i)) return;
    used.add(i);
    const group = [row];
    const rest = boardLeadRest(row[0] ?? '');
    let lead = row[0] ?? '';
    if (rest !== null) {
      const j = rows.findIndex((other, k) => !used.has(k) && other[0] !== row[0] && boardLeadRest(other[0] ?? '') === rest);
      const both = pluralLead(rest);
      if (j >= 0 && both !== null) {
        used.add(j);
        group.push(rows[j] ?? []);
        lead = both;
        said.add(key(rows[j]?.[0] ?? ''));
      }
    }
    say(lead);
    for (const r of group) for (const c of r.slice(1)) if (!shared.has(key(c))) say(c);
  });
  for (const row of rows) for (const c of row.slice(1)) if (shared.has(key(c))) say(c);
  return out.map((c, i) => (i === 0 ? upperFirst(c) : lowerFirst(c))).join('; ');
}

/**
 * The finding of one board item from its rows' findings: the board is named once, its sub-filter's finding last
 * ('Board "X" is built on filter "Y", which names "F"; it estimates with "F"; its sub-filter names "F" by name as F').
 */
export function mergeBoardWhats(boardName: string, whats: readonly string[]): string {
  const subPrefix = `The sub-filter of board ${q(boardName)} `;
  const boardPrefix = `Board ${q(boardName)} `;
  // the note on a filter that names no project, or on a board located outside the projects its filter or sub-filter
  // names (boardSetLocatedNote), is said once, last
  const markers = [`; ${BOARD_OPEN_LEAD}`, `; ${BOARD_LOCATED_LEAD}`];
  const split = (w: string): [string, string | null] => {
    const at = markers.map((m) => w.indexOf(m)).filter((i) => i >= 0).reduce((a, b) => Math.min(a, b), Infinity);
    return at === Infinity ? [w, null] : [w.slice(0, at), w.slice(at)];
  };
  const note = whats.map((w) => split(w)[1]).find((n): n is string => n !== null) ?? '';
  const open = note !== '';
  const bare = distinct(whats.map((w) => split(w)[0]));
  const ordered = [...bare.filter((w) => !w.startsWith(subPrefix)), ...bare.filter((w) => w.startsWith(subPrefix))];
  return ordered.map((w, i) => {
    if (i === 0) return w;
    if (w.startsWith(subPrefix)) return `its sub-filter ${w.slice(subPrefix.length)}`;
    if (w.startsWith(boardPrefix)) return `it ${w.slice(boardPrefix.length)}`;
    return lowerFirst(w);
  }).join('; ') + (open ? note : '');
}

/**
 * One item per dependent object: items with the same objectKind and objectId are merged into the first one's place,
 * the worst effect and its rule deciding (with the projects of those rows), the distinct findings, consequences and
 * evidence joined. Stored-value rows
 * ('issues') stay apart: they are split by project or work type on purpose. A board's rows land in 'boards', a lone
 * sub-filter row included.
 */
export function onePerObject(items: readonly ImpactItem[]): ImpactItem[] {
  const groups = new Map<string, ImpactItem[]>();
  const order: string[] = [];
  items.forEach((item, i) => {
    const key = item.objectKind === 'issues' ? `#${i}` : `${item.objectKind}|${item.objectId}`;
    const group = groups.get(key);
    if (group) group.push(item);
    else {
      groups.set(key, [item]);
      order.push(key);
    }
  });
  return order.map((key) => {
    const group = groups.get(key) ?? [];
    const first = group[0]!;
    // a board is one object whichever of its JQL texts names the field: a lone sub-filter row lands in 'boards' too
    if (group.length === 1) return first.objectKind === 'board' && first.area !== 'boards' ? { ...first, area: 'boards' } : first;
    const sorted = [...group].sort((a, b) => EFFECT_RANK[b.effect] - EFFECT_RANK[a.effect]);
    const worst = sorted[0]!;
    const join = (texts: readonly string[]): string => distinct(texts).map((t, i) => (i === 0 ? t : lowerFirst(t))).join('; ');
    // a clause two rows both say ('workflow "W" is used in APPS, ITS') is said once, where it first comes
    const joinClauses = (texts: readonly string[]): string => {
      const said = new Set<string>();
      const out: string[] = [];
      distinct(texts).forEach((t, i) => clausesOf(t).forEach((c, j) => {
        const k = lowerFirst(c);
        if (said.has(k)) return;
        said.add(k);
        // each row's sentence after the first opens in lower case, as join does; its own later clauses stay as written
        out.push(out.length === 0 ? c : j === 0 && i > 0 ? k : c);
      }));
      return out.join('; ');
    };
    // the evidence of the rows, each "; " clause said once where it first comes (a transition's rules share 'the
    // transition shows a screen' and its workflow scheme), its letter case kept: a clause may open on a rule key
    const evidence = distinct(sorted.flatMap((i) => (i.evidence === null ? [] : clausesOf(i.evidence))));
    const board = first.objectKind === 'board';
    // the worst row's summary: it says what the item's effect rests on, and never more than the joined consequence
    return {
      ...worst,
      area: board ? 'boards' : worst.area,
      // the projects of the rows with the worst effect: the headline counts the projects a breaking object reaches
      projectKeys: distinct(sorted.filter((i) => i.effect === worst.effect).flatMap((i) => i.projectKeys)),
      // a board's filter and sub-filter rows often say the same thing: the board item says it once
      what: board ? mergeBoardWhats(first.objectName, sorted.map((i) => i.what)) : join(sorted.map((i) => i.what)),
      consequence: board ? mergeBoardConsequences(sorted.map((i) => i.consequence)) : joinClauses(sorted.map((i) => i.consequence)),
      link: sorted.find((i) => i.link !== null)?.link ?? null,
      evidence: evidence.length === 0 ? null : evidence.join('; '),
    };
  });
}

/** An Edit issue / Create issue action: the one automation component that cannot set a field missing from the screen. */
export function isEditOrCreateAction(ref: AutomationRef): boolean {
  const t = ref.componentType.toLowerCase();
  return t.includes('jira.issue.edit') || t.includes('jira.issue.create');
}

/** An automation component that runs JQL (a JQL condition, a lookup), told apart from smart values written inside it. */
export function isJqlComponent(ref: AutomationRef): boolean {
  return ref.componentType.toLowerCase().includes('jql') && !ref.asWritten.startsWith('{{');
}

/** The projects a board shows issues from: its location and the projects Jira lists for it. */
export function boardProjectIds(board: BoardRec): string[] {
  return distinct([...(board.projectId !== null ? [board.projectId] : []), ...(board.projectIds ?? [])]);
}

/**
 * The projects a board's sub-filter names in a positive project clause (`project = PAPI`, jqlProjectScope 'set', or an
 * open list such as `project in (OLDPROJ, PAPI)`, which names the projects it resolves), or
 * null when it has no sub-filter or its sub-filter does not name its projects. The board shows only what its filter and
 * sub-filter both match, so it shows no issue from any other project.
 */
function subFilterProjectIds(ix: SnapshotIndex, board: BoardRec): string[] | null {
  const sub = board.subFilterJql;
  if (sub === null || sub.trim() === '') return null;
  const scope = jqlProjectScope(ix, sub);
  // a list that also names a value no project the app can see answers to (`project in (OLDPROJ, APPS)`, an open
  // scope) names its projects as well: of the projects the app can see, it matches issues only from those it resolves
  return scope.kind === 'set' || isOpen(scope) ? scope.ids : null;
}

/**
 * The board's filter, when it is in the snapshot, its where clause does not limit the projects, and the board's
 * sub-filter does not name its projects either (subFilterProjectIds): only then can the board show issues from any
 * project.
 */
function openFilterOf(ix: SnapshotIndex, board: BoardRec): FilterRec | null {
  const filter = board.filterId === null ? undefined : ix.filtersById.get(board.filterId);
  return filter !== undefined && jqlProjectScope(ix, filter.jql).kind === 'any' && subFilterProjectIds(ix, board) === null ? filter : null;
}

/**
 * The projects a board whose filter names no project can show issues from, for one field (jqlCoverIds: where the field
 * is available when the filter, the sub-filter or the quick filter can match only issues holding a value in it, else
 * every project). Null when the filter limits the projects, or is not in the snapshot.
 */
function openCoverIds(ix: SnapshotIndex, board: BoardRec, field: FieldRec, quickFilterId: string | null = null): string[] | null {
  const open = openFilterOf(ix, board);
  if (open === null) return null;
  const quick = quickFilterId === null ? null : board.quickFilters.find((f) => f.id === quickFilterId)?.jql ?? null;
  return jqlCoverIds(ix, open.jql, field, [board.subFilterJql, quick]);
}

/**
 * The projects a board reaches for one field: its location and Jira's board project list; when its filter names no
 * project, its location and the projects that filter can return issues from (openCoverIds). The stored list is not
 * used then: for such a filter the crawl stores every project (src/crawl/boards.ts), which would undo the narrowing.
 * Without a field, boardProjectIds. When the sub-filter names its projects (`project = PAPI`, subFilterProjectIds),
 * its location and those projects (only those the filter names too, when it names some), with or without a field: the
 * board shows only what its filter and sub-filter both match, and the stored list is every project when the filter
 * names none.
 */
export function boardReachIds(ix: SnapshotIndex, board: BoardRec, field?: FieldRec, quickFilterId: string | null = null): string[] {
  const cover = field === undefined ? null : openCoverIds(ix, board, field, quickFilterId);
  // the board shows only what its filter, sub-filter and quick filter all match: a project one of them rules out
  // (`project != X`) is not reached, even when the board is located there
  const filter = board.filterId === null ? undefined : ix.filtersById.get(board.filterId);
  const quick = quickFilterId === null ? null : board.quickFilters.find((f) => f.id === quickFilterId)?.jql ?? null;
  const excluded = excludedIds(ix, [filter?.jql, board.subFilterJql, quick]);
  const location = board.projectId !== null ? [board.projectId] : [];
  const sub = subFilterProjectIds(ix, board);
  let ids: string[];
  if (sub !== null) {
    const scope = filter === undefined ? null : jqlProjectScope(ix, filter.jql);
    const stored = board.projectIds ?? [];
    const shown = scope?.kind === 'any' ? sub
      : scope !== null && (scope.kind === 'set' || isOpen(scope)) ? sub.filter((p) => scope.ids.includes(p))
        : stored.length > 0 ? sub.filter((p) => stored.includes(p)) : sub;
    ids = distinct([...location, ...shown]);
  } else {
    ids = cover === null ? boardProjectIds(board) : distinct([...location, ...cover]);
  }
  return ids.filter((p) => !excluded.has(p));
}

/**
 * Why a board shows no issue from its own location: its filter or sub-filter rules it out (`project != PAPI`), or names
 * its projects (`project = APPS`, jqlProjectScope 'set') and leaves the location out. Null when it may show issues from
 * there, or has no location. The board shows only what its filter and sub-filter both match.
 */
export function boardLocationOut(ix: SnapshotIndex, board: BoardRec): string | null {
  const loc = board.projectId;
  if (loc === null) return null;
  const filter = board.filterId === null ? undefined : ix.filtersById.get(board.filterId);
  const key = ix.projectKey(loc);
  if (excludedIds(ix, [filter?.jql, board.subFilterJql]).has(loc)) return `its JQL rules out ${key}`;
  const scope = filter === undefined ? null : jqlProjectScope(ix, filter.jql);
  // an open list (`project in (OLDPROJ, APPS)`) names its projects as a 'set' list does (boardSetLocatedNote): the
  // location, a project the app can see, is none of the values it names
  const byFilter = scope !== null && (scope.kind === 'set' || isOpen(scope)) && !scope.ids.includes(loc);
  const sub = subFilterProjectIds(ix, board);
  const bySub = sub !== null && !sub.includes(loc);
  if (byFilter && bySub) return `neither its filter nor its sub-filter names ${key}`;
  if (byFilter) return `its filter does not name ${key}`;
  if (bySub) return `its sub-filter does not name ${key}`;
  return null;
}

/**
 * The projects a board shows issues from: boardReachIds without its location when its filter or sub-filter rules the
 * location out or does not name it (boardLocationOut). A row's projectKeys keep the location (boardSetLocatedNote says
 * why); what it says the board estimates, ranks or shows rests on these.
 */
export function boardShownIds(ix: SnapshotIndex, board: BoardRec, field?: FieldRec): string[] {
  const ids = boardReachIds(ix, board, field);
  return boardLocationOut(ix, board) === null ? ids : ids.filter((p) => p !== board.projectId);
}

/**
 * The project ids an AND-ed negated project clause of any of these AND-ed JQL texts rules out (`project != X`,
 * `project not in (X)`, `NOT project = X`; jqlProjectScope): the texts together return no issue from them.
 */
function excludedIds(ix: SnapshotIndex, texts: readonly (string | null | undefined)[]): Set<string> {
  const out = new Set<string>();
  for (const t of texts) {
    if (t === null || t === undefined || t.trim() === '') continue;
    const scope = jqlProjectScope(ix, t);
    if (scope.kind === 'any') for (const id of scope.excluded ?? []) out.add(id);
  }
  return out;
}

/**
 * The projects a filter reaches for one field: those of the boards built on it, the projects it is shared with, the
 * projects its project clause names, and, when it names no project, the projects it can return issues from
 * (jqlCoverIds). The same rule as boardReachIds, so a filter's reach never depends on whether a board is built on it.
 * A project its where clause rules out (`project != X`) is never reached, not even through sharing or a board's
 * location: the filter returns no issue from it.
 */
export function filterProjectIds(ix: SnapshotIndex, filter: FilterRec, field?: FieldRec): string[] {
  const boards = ix.boardsByFilterId.get(filter.id) ?? [];
  const scope = jqlProjectScope(ix, filter.jql);
  // an unknown limit that keeps the projects its clause names (`project in (OLDPROJ, APPS)` where OLDPROJ may be a live
  // project the app cannot browse): Jira returns APPS's issues all the same, so the row names APPS
  const named = scope.kind === 'any' ? [] : scope.ids ?? [];
  const open = field !== undefined && scope.kind === 'any' ? (jqlCoverIds(ix, filter.jql, field) ?? []) : [];
  const excluded = excludedIds(ix, [filter.jql]);
  return distinct([...boards.flatMap((b) => boardReachIds(ix, b, field)), ...(filter.sharedProjectIds ?? []), ...named, ...open]).filter((p) => !excluded.has(p));
}

/**
 * The keys of the projects a JQL text or a board reaches, for its row, and a note on those the app cannot see. A
 * project the fieldSchemes stage warned about is named by the key that warning gives and counted (Jira lists it on a
 * field scheme as not deleted), and the note says the app cannot see it; an id known not to be live (unrecordedProject
 * 'notLive') is left out, as workflow rows leave it out; any other id the app did not record is left out of the keys
 * (a bare id names nothing) and the note says it is reached.
 */
export function reachKeys(ix: SnapshotIndex, ids: readonly string[]): { keys: string[]; note: string | null } {
  const shown: string[] = [];
  const unseen: string[] = [];
  const unknown: string[] = [];
  for (const id of distinct(ids)) {
    if (ix.projectsById.has(id)) shown.push(id);
    else if (ix.unseenProjectKey(id) !== null) {
      shown.push(id);
      unseen.push(ix.unseenProjectKey(id)!);
    } else if (unrecordedProject(ix, id) !== 'notLive') unknown.push(id);
  }
  const notes = [
    ...(unseen.length === 0 ? [] : [`${andList([...unseen].sort())} ${unseen.length === 1 ? 'is a project' : 'are projects'} the app cannot see (see Not covered)`]),
    ...(unknown.length === 0 ? [] : [`it ${shown.length > 0 ? 'also ' : ''}reaches ${unknown.length === 1 ? 'project' : 'projects'} ${andList(unknown)}, which the app cannot see`]),
  ];
  return { keys: ix.projectKeys(shown), note: notes.length === 0 ? null : notes.join('; ') };
}

const withReachNote = (what: string, note: string | null): string => (note === null ? what : `${what}; ${note}`);

/** How every note on a board whose filter names no project opens (mergeBoardWhats says it once). */
const BOARD_OPEN_LEAD = 'its filter does not limit the projects';

/** Said of a board whose filter names no project: why it reaches projects outside its location. */
export const BOARD_OPEN_NOTE = `${BOARD_OPEN_LEAD}, so the board can show issues from every project`;

/**
 * What a note that names the projects where the field is available says of the other projects. On a site that runs
 * field schemes (or whose field model was not read: SnapshotIndex.schemesSite), values stored in a project whose field
 * scheme no longer holds the field are hidden there but still match JQL [E2], and the snapshot does not record them. On
 * a field-configurations site nothing was read or tested about values outside the field's contexts, so the note says so
 * instead of stating the field-schemes result.
 */
export const otherProjectsValuesNote = (schemesSite: boolean): string => (schemesSite
  ? '(issues in other projects may still hold hidden values in it, which JQL still matches)'
  : '(whether issues in other projects still hold values in it, and whether JQL matches them, was not read or tested)');

/**
 * Said instead of BOARD_OPEN_NOTE when the board's JQL can match only issues holding a value in the field: it names the
 * projects where the field is available, then what is known of the others (otherProjectsValuesNote).
 */
export const boardOpenNarrowNote = (fieldName: string, keys: readonly string[], schemesSite: boolean, lead: string = BOARD_OPEN_LEAD, maybe = false): string =>
  `${lead}, but the board matches only issues with a value in ${q(fieldName)}, so it can show issues from ${listKeys(keys)}, where the field is ${maybe ? 'or may be ' : ''}available ${otherProjectsValuesNote(schemesSite)}`;

/** Whether the field's availability is not known in some of these projects (availabilityIn 'unknown'): the note then says "is or may be available". */
function someUnsure(ix: SnapshotIndex, field: FieldRec, ids: readonly string[]): boolean {
  const unsure = unsureProjectIds(ix, field.id);
  return unsure.size > 0 && ids.some((p) => unsure.has(p));
}

// the projects the app can see where the field's availability is not known, per index and field: someUnsure is asked
// once per dependent row, with every project a row names
const unsureByIndex = new WeakMap<SnapshotIndex, Map<string, Set<string>>>();
function unsureProjectIds(ix: SnapshotIndex, fieldId: string): Set<string> {
  let byField = unsureByIndex.get(ix);
  if (byField === undefined) unsureByIndex.set(ix, byField = new Map());
  let set = byField.get(fieldId);
  if (set === undefined) {
    set = new Set([...ix.projectsById.keys()].filter((p) => ix.availabilityIn(fieldId, p) === 'unknown'));
    byField.set(fieldId, set);
  }
  return set;
}

/**
 * The lead of the note on a board whose filter names no project, and the projects its filter or sub-filter rules out
 * (`project != PAPI`): "its filter does not limit the projects except to rule out PAPI", so the note never says the
 * board can show issues from every project when it cannot (README "a row never names or counts X").
 */
function boardOpenLead(ix: SnapshotIndex, board: BoardRec): { lead: string; every: string; ruledOut: Set<string> } {
  const filter = board.filterId === null ? undefined : ix.filtersById.get(board.filterId);
  const byFilter = excludedIds(ix, [filter?.jql]);
  // a project only the sub-filter rules out is said to be ruled out by the sub-filter
  const bySub = [...excludedIds(ix, [board.subFilterJql])].filter((p) => !byFilter.has(p));
  const ruledOut = new Set([...byFilter, ...bySub]);
  if (ruledOut.size === 0) return { lead: BOARD_OPEN_LEAD, every: 'every project', ruledOut };
  const filterPart = byFilter.size === 0 ? BOARD_OPEN_LEAD : `${BOARD_OPEN_LEAD} except to rule out ${keyList(ix.projectKeys([...byFilter]))}`;
  const subPart = bySub.length === 0 ? '' : `, and its sub-filter rules out ${keyList(ix.projectKeys(bySub))}`;
  return { lead: `${filterPart}${subPart}`, every: 'every other project', ruledOut };
}

/**
 * Said after a narrowed note when the board's location is among the row's projects (boardReachIds keeps it) but not
 * among those named as where the field is available: why the row names it.
 */
const locatedNote = (ix: SnapshotIndex, board: BoardRec, ids: readonly string[], named: readonly string[]): string => {
  const loc = board.projectId;
  if (loc === null || named.includes(loc) || !ids.includes(loc)) return '';
  const key = ix.projectKey(loc);
  return `; the board is located in ${key}, so the row names ${key} too`;
};

/** The note on a board whose filter names no project, for one field; null when its filter limits the projects. */
function boardOpenNote(ix: SnapshotIndex, board: BoardRec, field?: FieldRec): string | null {
  if (openFilterOf(ix, board) === null) return null;
  const { lead, every, ruledOut } = boardOpenLead(ix, board);
  const open = `${lead}, so the board can show issues from ${every}`;
  const cover = field === undefined ? null : openCoverIds(ix, board, field);
  if (cover === null) return open;
  const coverSet = new Set(cover);
  const all = ix.snapshot.projects.filter((p) => !ruledOut.has(p.id)).every((p) => coverSet.has(p.id));
  // a project the sub-filter rules out is never named as one the board can show issues from (jqlCoverIds leaves out
  // only those the filter's own JQL rules out)
  const shown = cover.filter((p) => !ruledOut.has(p));
  return all ? open : `${boardOpenNarrowNote(field!.name, ix.projectKeys(shown), ix.schemesSite, lead, someUnsure(ix, field!, shown))}${locatedNote(ix, board, boardReachIds(ix, board, field), shown)}`;
}

/** How a located note opens (mergeBoardWhats says it once). */
const BOARD_LOCATED_LEAD = 'the board is located in ';

/**
 * Said of a board whose filter or sub-filter names its projects (`project = APPS`) when the board is located in a
 * project outside them that the row names (boardReachIds keeps the location): why the row names it. Null otherwise.
 * A filter whose project list also names a value no project the app can see answers to, which may be a live project
 * the app cannot browse (`project in (OLDPROJ, ITS)`: an open scope), names its projects as well: the location, a
 * project the app can see, is none of the values it names, so the note is said the same way.
 */
function boardSetLocatedNote(ix: SnapshotIndex, board: BoardRec, ids: readonly string[]): string | null {
  const filter = board.filterId === null ? undefined : ix.filtersById.get(board.filterId);
  const loc = board.projectId;
  if (loc === null || !ids.includes(loc) || !ix.projectsById.has(loc)) return null;
  // a row that names only the location names no project "too"
  if (!ids.some((p) => p !== loc)) return null;
  const scope = filter === undefined ? null : jqlProjectScope(ix, filter.jql);
  const byFilter = scope === null ? null : scope.kind === 'set' || isOpen(scope) ? scope.ids : null;
  // the values an open list names beside those it resolves count among the projects it names
  const filterValues = scope !== null && isOpen(scope) ? [...(scope.unresolved ?? []), ...(scope.included ?? [])] : [];
  const subScope = board.subFilterJql === null || board.subFilterJql.trim() === '' ? null : jqlProjectScope(ix, board.subFilterJql);
  const bySub = subScope === null ? null : subScope.kind === 'set' || isOpen(subScope) ? subScope.ids : null;
  const subValues = subScope !== null && isOpen(subScope) ? [...(subScope.unresolved ?? []), ...(subScope.included ?? [])] : [];
  const outsideFilter = byFilter !== null && !byFilter.includes(loc);
  const outsideSub = bySub !== null && !bySub.includes(loc);
  if (!outsideFilter && !outsideSub) return null;
  const key = ix.projectKey(loc);
  const many = distinct([...(outsideFilter ? [...byFilter!, ...filterValues] : []), ...(outsideSub ? [...bySub!, ...subValues] : [])]).length > 1;
  const who = outsideFilter && outsideSub ? 'its filter and sub-filter name' : outsideFilter ? 'its filter names' : 'its sub-filter names';
  return `${BOARD_LOCATED_LEAD}${key}, outside the ${many ? 'projects' : 'project'} ${who}, so the row names ${key} too`;
}

export function boardSubject(ix: SnapshotIndex, board: BoardRec, what: string, evidence: string | null, field?: FieldRec): Subject {
  const ids = boardReachIds(ix, board, field);
  const note = boardOpenNote(ix, board, field) ?? boardSetLocatedNote(ix, board, ids);
  const reach = reachKeys(ix, ids);
  return {
    objectKind: 'board',
    objectId: board.id,
    objectName: board.name,
    // a board whose location its own JQL rules out (boardReachIds) does not fall back to its location's key
    projectKeys: ids.length > 0 || board.projectId !== null ? reach.keys : board.projectKey ? [board.projectKey] : [],
    what: withReachNote(note !== null ? `${what}; ${note}` : what, reach.note),
    link: linkFor({ kind: 'board', boardId: board.id }),
    evidence,
  };
}

/**
 * boardSubject for a row that names only some of the board's projects (`ids`: those a change reaches, or the board's
 * location alone): the keys, the note on projects the app cannot see and the located note (boardSetLocatedNote) are
 * worked out from those ids, so the "what" never says the row names the location when its projects leave it out.
 */
export function boardRowSubject(ix: SnapshotIndex, board: BoardRec, what: string, evidence: string | null, ids: readonly string[]): Subject {
  const note = boardOpenNote(ix, board) ?? boardSetLocatedNote(ix, board, ids);
  const reach = reachKeys(ix, ids);
  return {
    objectKind: 'board',
    objectId: board.id,
    objectName: board.name,
    projectKeys: reach.keys,
    what: withReachNote(note !== null ? `${what}; ${note}` : what, reach.note),
    link: linkFor({ kind: 'board', boardId: board.id }),
    evidence,
  };
}

/**
 * A board that uses the field for every issue it shows (it estimates or ranks with it): when its filter names no
 * project, the crawl stores every project as the board's projects (src/crawl/boards.ts), but only issues in projects
 * where the field is available (or may be: availabilityIn 'unknown') can hold a value in it. The row then names the
 * board's location and those projects, and says so. Otherwise, or when the field is available in every project the
 * board shows, boardSubject (without the field: the board's own project list).
 */
export function boardFieldUseSubject(ix: SnapshotIndex, board: BoardRec, what: string, evidence: string | null, field: FieldRec): Subject {
  const base = boardReachIds(ix, board);
  if (openFilterOf(ix, board) === null) return boardSubject(ix, board, what, evidence);
  // a project the app did not record: whether the field is available there is not known, so it is kept
  const held = base.filter((p) => !ix.projectsById.has(p) || isAvailable(ix.availabilityIn(field.id, p)) !== false);
  // available in none of them (no field scheme of a project it shows holds the field, or it is a team-managed project's
  // own field): nothing narrows the projects, so the row keeps the board's own list and never says "available only in
  // no project"
  if (held.length === base.length || reachKeys(ix, held).keys.length === 0) return boardSubject(ix, board, what, evidence);
  const ids = distinct([...(board.projectId !== null && base.includes(board.projectId) ? [board.projectId] : []), ...held]);
  const reach = reachKeys(ix, ids);
  const heldKeys = reachKeys(ix, held).keys;
  const { lead, every } = boardOpenLead(ix, board);
  const note = `${lead}, so the board can show issues from ${every}, but ${q(field.name)} is available only in ${keyList(heldKeys)}${locatedNote(ix, board, ids, held)}`;
  return {
    objectKind: 'board',
    objectId: board.id,
    objectName: board.name,
    projectKeys: ids.length > 0 || board.projectId !== null ? reach.keys : board.projectKey ? [board.projectKey] : [],
    what: withReachNote(`${what}; ${note}`, reach.note),
    link: linkFor({ kind: 'board', boardId: board.id }),
    evidence,
  };
}

/** All references to one field from one JQL text: a filter, one quick filter, or a board's sub-filter. */
export interface JqlSource {
  sourceKind: JqlFieldRef['sourceKind'];
  sourceId: string;
  subId: string | null;
  refs: JqlFieldRef[];
}

/**
 * Groups the references by the JQL text they sit in (sourceKind/sourceId/subId), in first-seen order. Only the rows
 * the text itself writes: rows inherited through a saved-filter clause (`filter = 10052 -> Severity`) are left to
 * inclusionItems (inclusions.ts) unless `withInherited` is set.
 */
export function jqlSources(refs: readonly JqlFieldRef[], withInherited = false): JqlSource[] {
  const out = new Map<string, JqlSource>();
  for (const ref of refs) {
    if (!withInherited && isInheritedRef(ref)) continue;
    const key = `${ref.sourceKind}/${ref.sourceId}/${ref.subId ?? ''}`;
    const source = out.get(key);
    if (source) source.refs.push(ref);
    else out.set(key, { sourceKind: ref.sourceKind, sourceId: ref.sourceId, subId: ref.subId, refs: [ref] });
  }
  return [...out.values()];
}

/** 'filter "Open S1 incidents" (10052)', or 'filter 10052' when the snapshot lacks it. */
export function filterWords(ix: SnapshotIndex, filterId: string): string {
  const f = ix.filtersById.get(filterId);
  return f ? `filter ${q(f.name)} (${f.id})` : `filter ${filterId}`;
}

/**
 * 'by name in its where clause as Severity and by id in its ORDER BY as cf[10114]' (places only for filters). A row
 * inherited through a saved-filter clause says the filters it came through and how the innermost one writes it:
 * 'through filter "Open S1 incidents" (10052), whose JQL names it by name in its where clause as Severity'.
 */
function placesText(ix: SnapshotIndex, source: JqlSource): string {
  return source.refs
    .map((ref) => {
      const form = ref.form === 'NAME' ? 'by name' : 'by id';
      const via = viaFilters(ref.asWritten);
      if (via !== null) {
        const place = ref.place === 'orderBy' ? ' in its ORDER BY' : ' in its where clause';
        const [head, ...rest] = via.filterIds;
        const chain = [filterWords(ix, head ?? ''), ...rest.map((id) => `which takes ${filterWords(ix, id)}`)].join(', ');
        return `through ${chain}, whose JQL names it ${form}${place} as ${via.asWritten}`;
      }
      const place = source.sourceKind !== 'filter' ? '' : ref.place === 'orderBy' ? ' in its ORDER BY' : ' in its where clause';
      return `${form}${place} as ${ref.asWritten}`;
    })
    .join(' and ');
}

/**
 * Said of a JQL text whose project clause names some projects the app can see and some values that match none
 * (`project in (OLDPROJ, APPS)`, jqlProjectScope 'set' with `unresolved`): Jira returns the issues of the projects it
 * knows, so the row names those, and this says what else the clause names. A key-shaped value may be a project's former
 * key (verdicts.ts DEAD_PROJECTS_LEAD), so it is said to be no project's key, id or name, never to match no project.
 * Where such a value may also be a live project the app cannot browse (jqlProjectScope 'unknown' with `ids`: a
 * field-configuration site, or a field-schemes site whose fieldSchemes stage did not finish or dropped warnings), it says
 * so, in the words of the dead-project rows, and that the row may leave that project out. A value that only a saved
 * filter it runs names (`filter = 54001`, scope `included`) is said to be named there, not by its own project clause.
 * Null when there are none.
 */
export function unresolvedProjectsNote(ix: SnapshotIndex, jql: string | null | undefined): string | null {
  if (jql === null || jql === undefined || jql.trim() === '') return null;
  const scope = jqlProjectScope(ix, jql);
  if (scope.kind === 'any') return null;
  const maybeLive = scope.kind === 'unknown';
  const notes = [
    unresolvedWords(scope.unresolved ?? [], 'its project clause also names', maybeLive),
    unresolvedWords(scope.included ?? [], 'a saved filter it runs through a filter clause names', maybeLive),
  ].filter((n): n is string => n !== null);
  return notes.length === 0 ? null : notes.join('; ');
}

/** unresolvedProjectsNote's words for one list of values, after `lead`. Null for none. */
function unresolvedWords(values: readonly string[], lead: string, maybeLive: boolean): string | null {
  if (values.length === 0) return null;
  const one = values.length === 1;
  const keyShaped = anyKeyShaped(values);
  const notKnown = one ? 'which is not the key, id or name of any project' : 'none of which is the key, id or name of a project';
  if (maybeLive) {
    // a key-shaped value may be a former key of a project the app can see (DEAD_PROJECTS_LEAD)
    const cases = [
      'deleted',
      one ? 'a live project the app cannot browse' : 'live projects the app cannot browse',
      ...(keyShaped ? [`${one ? 'a former key of a project' : 'former keys of projects'} the app can see (Jira Server and Data Center keep accepting a project's old key in JQL; not tested on Cloud)`] : []),
    ];
    const what = `${cases.slice(0, -1).join(', ')}${cases.length > 2 ? ',' : ''} or ${cases[cases.length - 1]}`;
    return `${lead} ${andList(values)}, ${notKnown} the app can see: ${one ? 'it' : 'they'} may be ${what}, so the row may leave out ${one ? 'that project' : 'those projects'}`;
  }
  // a key-shaped value may be a former key of a project the app can see (DEAD_PROJECTS_LEAD), whose issues would then
  // match too: said, as the dead-project rows say it
  const former = keyShaped
    ? ` (if ${one ? 'it is a former key' : 'one is a former key'} of a project the app can see, that project's issues match too: Jira Server and Data Center keep accepting a project's old key in JQL; not tested on Cloud)`
    : '';
  return `${lead} ${andList(values)}, ${notKnown} the app can see, so the row does not name ${one ? 'it' : 'them'}${former}`;
}

/**
 * Why a filter reaches the projects its row names (filterProjectIds). When its where clause names no project, as the
 * board note says it for a board (boardOpenNote): its JQL can return issues from every project (every other one, when it
 * rules some out), or, when it matches only issues with a value in the field, from where the field is available. Then,
 * whatever its where clause, the projects the row names beyond those its JQL can return issues from: those it is shared
 * with, the locations of the boards built on it, those a sub-filter of such a board names, and those Jira lists for such
 * a board, each said once. Null when there is nothing to say, or when its project clause cannot be resolved (`project in
 * projectsLeadByUser()`); a list that names a project the app can see beside a value that may be a live project it cannot
 * browse (jqlProjectScope 'unknown' with `ids`) is read as naming the projects it resolves, with that value noted
 * (unresolvedProjectsNote).
 */
function filterReachNote(ix: SnapshotIndex, filter: FilterRec, field: FieldRec, ids: readonly string[]): string | null {
  const scope = jqlProjectScope(ix, filter.jql);
  if (scope.kind === 'unknown' && scope.ids === undefined) return null;
  const notes: string[] = [];
  let cover: string[];
  if (scope.kind !== 'any') {
    cover = scope.ids ?? [];
    const unresolved = unresolvedProjectsNote(ix, filter.jql);
    if (unresolved !== null) notes.push(unresolved);
  } else {
    const ruledOut = scope.excluded ?? [];
    const lead = ruledOut.length === 0 ? 'its JQL does not limit the projects' : `its JQL does not limit the projects except to rule out ${keyList(ix.projectKeys(ruledOut))}`;
    cover = jqlCoverIds(ix, filter.jql, field) ?? [];
    const coverSet = new Set(cover);
    const all = ix.snapshot.projects.filter((p) => !ruledOut.includes(p.id)).every((p) => coverSet.has(p.id));
    notes.push(all
      ? `${lead}, so it can return issues from ${ruledOut.length === 0 ? 'every' : 'every other'} project`
      : `${lead}, but it matches only issues with a value in ${q(field.name)}, so it can return issues from ${listKeys(ix.projectKeys(cover))}, where the field is ${someUnsure(ix, field, cover) ? 'or may be ' : ''}available ${otherProjectsValuesNote(ix.schemesSite)}`);
  }
  // the projects the row names beyond those: shared with, the location of a board built on it, or listed for such a board
  const coverAll = new Set(cover);
  const extra = ids.filter((p) => !coverAll.has(p) && ix.projectsById.has(p));
  const where = scope.kind !== 'any' ? `, outside the ${cover.length === 1 ? 'project' : 'projects'} its JQL names` : '';
  notes.push(...filterBeyondNotes(ix, filter, extra, where));
  return notes.length === 0 ? null : notes.join('; ');
}

/**
 * The projects among `ids` (those filterProjectIds gives) that a filter's row names for a reason other than its JQL
 * returning issues from them: those it is shared with, and the location of a board built on it or the projects such a
 * board's sub-filter names. A row that names only some of the projects its JQL can return issues from (full-text.ts)
 * keeps these, as every other filter row does.
 */
export function filterBeyondIds(ix: SnapshotIndex, filter: FilterRec, ids: readonly string[]): string[] {
  const boards = ix.boardsByFilterId.get(filter.id) ?? [];
  return ids.filter((p) => (filter.sharedProjectIds ?? []).includes(p) || boards.some((b) => b.projectId === p || (subFilterProjectIds(ix, b) ?? []).includes(p)));
}

/**
 * Why a filter's row names each of `extra` (recorded projects beyond those its JQL can return issues from): it is shared
 * with them, a board built on it is located there, such a board's sub-filter names them, or Jira lists them for such a
 * board; each said once. `where` follows the project keys of the first two (", outside the project its JQL names").
 */
export function filterBeyondNotes(ix: SnapshotIndex, filter: FilterRec, extra: readonly string[], where = ''): string[] {
  const notes: string[] = [];
  const shared = extra.filter((p) => (filter.sharedProjectIds ?? []).includes(p));
  const boards = ix.boardsByFilterId.get(filter.id) ?? [];
  const located = extra.filter((p) => !shared.includes(p) && boards.some((b) => b.projectId === p));
  // a project a board's sub-filter names (`project = PAPI`, boardReachIds keeps it) is not one Jira lists for the board
  const bySub = extra.filter((p) => !shared.includes(p) && !located.includes(p) && boards.some((b) => (subFilterProjectIds(ix, b) ?? []).includes(p)));
  const listed = extra.filter((p) => !shared.includes(p) && !located.includes(p) && !bySub.includes(p));
  const them = (n: number): string => (n === 1 ? 'it' : 'them');
  if (shared.length > 0) notes.push(`it is shared with ${keyList(ix.projectKeys(shared))}${where}, so the row names ${them(shared.length)} too`);
  if (located.length > 0) notes.push(`a board built on it is located in ${keyList(ix.projectKeys(located))}${where}, so the row names ${them(located.length)} too`);
  if (bySub.length > 0) notes.push(`a board built on it has a sub-filter naming ${keyList(ix.projectKeys(bySub))}, so the row names ${them(bySub.length)} too`);
  if (listed.length > 0) notes.push(`Jira lists ${keyList(ix.projectKeys(listed))} among the projects of a board built on it, so the row names ${them(listed.length)} too`);
  return notes;
}

/**
 * A filter, quick filter or sub-filter whose JQL names the field. Null when the source is not in the snapshot. `own`
 * replaces the opening sentence ('Filter "X" names "F" by name ...') for a row about the text that does not rest on it
 * naming the field (full-text.ts); the notes on the projects it reaches follow it all the same.
 */
export function jqlSourceSubject(ix: SnapshotIndex, source: JqlSource, field: FieldRec, own?: string): Subject | null {
  const places = placesText(ix, source);
  const first = source.refs[0]?.asWritten ?? '';
  if (source.sourceKind === 'filter') {
    const filter = ix.filtersById.get(source.sourceId);
    if (!filter) return null;
    const ids = filterProjectIds(ix, filter, field);
    const reach = reachKeys(ix, ids);
    const open = filterReachNote(ix, filter, field, ids);
    const what = own ?? `Filter ${q(filter.name)} names ${q(field.name)} ${places}`;
    return {
      objectKind: 'filter',
      objectId: filter.id,
      objectName: filter.name,
      projectKeys: reach.keys,
      what: withReachNote(open === null ? what : `${what}; ${open}`, reach.note),
      link: linkFor({ kind: 'filter', filterId: filter.id }),
      evidence: filter.jql,
    };
  }
  const board = ix.boardsById.get(source.sourceId);
  if (!board) return null;
  if (source.sourceKind === 'board_quick_filter') {
    const quick = board.quickFilters.find((f) => f.id === source.subId);
    const name = quick?.name ?? `quick filter ${source.subId ?? '?'}`;
    const ids = boardReachIds(ix, board, field, source.subId);
    const reach = reachKeys(ix, ids);
    return {
      objectKind: 'quickFilter',
      objectId: `${board.id}/${source.subId ?? ''}`,
      objectName: `${name} (board ${q(board.name)})`,
      // a board whose location its own JQL rules out (boardReachIds) does not fall back to its location's key
    projectKeys: ids.length > 0 || board.projectId !== null ? reach.keys : board.projectKey ? [board.projectKey] : [],
      what: withReachNote(withReachNote(own ?? `Quick filter ${q(name)} on board ${q(board.name)} names ${q(field.name)} ${places}`, boardSetLocatedNote(ix, board, ids)), reach.note),
      link: linkFor({ kind: 'board', boardId: board.id }),
      evidence: quick?.jql ?? first,
    };
  }
  return boardSubject(ix, board, own ?? `The sub-filter of board ${q(board.name)} names ${q(field.name)} ${places}`, board.subFilterJql ?? first, field);
}
