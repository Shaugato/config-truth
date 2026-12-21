// Describes each kind of dependent as the page shows it: what was found, the evidence, the link and the projects it
// reaches. Verdicts (effect, rule, consequence) are added by the change evaluators in change-*.ts.
import type {
  AutomationRef, BoardRec, ContextRec, FieldConfigItem, FieldRec, FieldSchemeRec, FilterRec, JqlFieldRef, ProjectRec,
  RequestTypeRec, WorkflowRuleRef,
} from '../model/types';
import type { Area, Effect, ImpactItem } from './types';
import { linkFor } from './links';
import { defaultSchemeItem, type ScreenChain, type SnapshotIndex } from './index';
import { jqlCoverIds, jqlProjectScope } from './jql-scope';
import { ruleKindWord, ruleTypeLabel } from './rule-words';
import { isInheritedRef, viaFilters } from '../crawl/filter-inclusions';
import { TRASHED_EMPTY_BOARD_NONE } from './verdicts';
import { fit } from './summary';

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
  return keys.length === 0 ? 'no project' : keys.join(', ');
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

export function screenSubject(ix: SnapshotIndex, screenId: string, field: FieldRec): Subject {
  const screen = ix.screensById.get(screenId);
  const name = screen?.name ?? `screen ${screenId}`;
  const chains = ix.screenChains(screenId);
  return {
    objectKind: 'screen',
    objectId: screenId,
    objectName: name,
    projectKeys: ix.projectKeys(chains.map((c) => c.projectId)),
    what: `${q(field.name)} sits on screen ${q(name)}`,
    link: linkFor({ kind: 'screen', screenId }),
    evidence: chains.length === 0 ? `Screen ${q(name)} is not reached by any project through a screen scheme` : chains.map((c) => chainText(c, ix)).join('; '),
  };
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

export function contextSubject(ix: SnapshotIndex, ctx: ContextRec, field: FieldRec): Subject {
  const types = ctx.isAnyIssueType ? 'all issue types' : `${ctx.issueTypeIds.length} issue type${ctx.issueTypeIds.length === 1 ? '' : 's'}`;
  const evidence = `global=${ctx.isGlobalContext}; projects=${ctx.projectIds.join(',') || '-'}; issueTypes=${ctx.issueTypeIds.join(',') || 'any'}`;
  const link = linkFor({ kind: 'context', fieldId: field.id });
  if (ix.fieldModel === 'fieldSchemes') {
    // a context is where the options (for option fields) and the default-value setting are kept; the field schemes
    // decide where the field is available. The crawl does not read default values, so the row names the setting the
    // context holds, never a value (on the test site no seeded context has one)
    const available = new Set(ix.fieldProjectIds(field.id));
    const reach = ctx.isGlobalContext ? [...available] : ctx.projectIds.filter((p) => available.has(p));
    const scope = ctx.isGlobalContext ? 'every project' : listKeys(ix.projectKeys(ctx.projectIds));
    const holds = hasOptions(field) ? 'the options and default-value setting' : 'the default-value setting';
    return {
      objectKind: 'context', objectId: ctx.id, objectName: ctx.name, projectKeys: ix.projectKeys(reach), link, evidence,
      what: `Context ${q(ctx.name)} holds ${holds} of ${q(field.name)} for ${scope}, ${types} (field schemes decide where the field is available)`,
    };
  }
  const keys = ctx.isGlobalContext ? ix.snapshot.projects.map((p) => p.key) : ix.projectKeys(ctx.projectIds);
  const scope = ctx.isGlobalContext ? 'every project' : listKeys(keys);
  return {
    objectKind: 'context', objectId: ctx.id, objectName: ctx.name, projectKeys: keys, link, evidence,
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
  const keys = andList(ix.projectKeys(ids));
  const only = ids.length === 1 ? ids[0] : undefined;
  const names = only === undefined ? '' : ` (${ix.schemesListing(only).map((s) => q(s.name)).join(', ')})`;
  return `${keys} ${ids.length === 1 ? 'is' : 'are'} listed on more than one field scheme${names}, and the crawl cannot tell which one Jira uses`;
}

/**
 * Work type ids in plain words: each name quoted (JSM's names hold "or": "Submit a request or incident"), joined with
 * "and" ('"Bug", "Task" and "Story"'), as the change applies to each of them. join 'or' only where one of them is meant
 * ('if the request type creates "Bug" or "Task" issues').
 */
export function workTypeWords(ix: SnapshotIndex, ids: readonly string[], join: 'and' | 'or' = 'and'): string {
  const names = ids.map((id) => q(ix.workTypeName(id)));
  return join === 'or' ? orList(names) : andList(names);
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
      ? `Field scheme ${q(scheme.name)} holds ${q(field.name)} (${schemeSetting(ix, scheme, field)}); used by ${listKeys(ix.projectKeys(scheme.projectIds))}`
      : `Field scheme ${q(scheme.name)} does not hold ${q(field.name)}; used by ${listKeys(ix.projectKeys(scheme.projectIds))}`,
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

/** A workflow the crawl read that lists projects, none of them live: no live project uses it. */
export function workflowOnlyOnDeletedProjects(ix: SnapshotIndex, workflowId: string): boolean {
  const wf = ix.workflowsById.get(workflowId);
  return wf !== undefined && wf.projectIds.length > 0 && workflowProjectIds(ix, workflowId).length === 0;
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
export function usageUnreadWords(why: UsageUnread, W: string): string {
  return why === 'failed'
    ? `which projects use workflow ${W} could not be read`
    : `workflow ${W} lists no project, but the workflows stage did not keep all its warnings, so whether its projects were read is not known`;
}

/** The short note a summary carries for it: '(its projects were not read)', or '(its projects are not known)'. */
export function usageUnreadNote(why: UsageUnread): string {
  return why === 'failed' ? '(its projects were not read)' : '(its projects are not known)';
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

/** ' in APPS, ITS' dropped from a summary or said as ' there' in a sentence: the projects are said in the condition. */
function dropKeys(text: string, keys: string, by: string): string {
  return keys === '' ? text : text.split(` in ${keys}`).join(by);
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
export function ifWorkflowUsed(item: ImpactItem, ref: WorkflowRuleRef, keys: readonly string[], fieldName: string, why: UsageUnread, outcomes: readonly string[] = []): ImpactItem {
  const list = keys.join(', ');
  const W = q(ref.workflowName);
  const effect: Effect = item.effect === 'BREAKS' ? 'MAY_CHANGE' : item.effect;
  const who = keys.length === 0 ? 'a project' : keys.length === 1 ? list : `a project of ${list}`;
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
 * A workflow the crawl read whose projects were read and none is live: it lists only deleted projects, or none at all
 * (an inactive workflow no project or workflow scheme uses). No live project runs its transitions.
 */
export function workflowInNoLiveProject(ix: SnapshotIndex, workflowId: string): boolean {
  return ix.workflowsById.has(workflowId) && workflowProjectIds(ix, workflowId).length === 0 && !workflowUsageUnread(ix, workflowId);
}

export function ruleRefSubject(ix: SnapshotIndex, ref: WorkflowRuleRef, field: FieldRec): Subject {
  const wf = ix.workflowsById.get(ref.workflowId);
  const to = ref.toStatusName ? ` (to ${q(ref.toStatusName)})` : '';
  const schemes = (wf?.schemeIds ?? []).map((id) => q(ix.workflowSchemesById.get(id)?.name ?? id));
  const screen = ref.hasScreen === null ? '' : ref.hasScreen ? '; the transition shows a screen' : '; the transition shows no screen';
  const via = schemes.length === 0 ? '' : `; workflow scheme${schemes.length === 1 ? '' : 's'} ${schemes.join(', ')}`;
  return {
    objectKind: 'transition',
    objectId: `${ref.workflowId}/${ref.transitionId}`,
    objectName: `${ref.transitionName} (${ref.workflowName})`,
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
  const how = required ? 'as a required field' : hidden ? 'hidden, with a preset value' : 'as an optional field';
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
  const live = projectIds.filter((p) => ix.projectsById.has(p));
  const keys = ix.projectKeys(live);
  return { keys, linkKeys: projectIds.length === 1 ? keys : ix.projectKeys(projectIds) };
}

/** A rule scoped to projects (not global) none of which is live: it runs in no live project. */
export function automationScopeNotLive(ix: SnapshotIndex, projectIds: readonly string[]): boolean {
  return projectIds.length > 0 && !projectIds.some((p) => ix.projectsById.has(p));
}

/** The sentence and summary of a rule whose scope holds no live project (automationScopeNotLive): nothing changes. */
export function automationScopeNotLiveRow(projectIds: readonly string[]): { consequence: string; summary: string } {
  return {
    consequence: `Nothing changes: the rule is scoped only to ${projectIds.length === 1 ? 'project' : 'projects'} ${[...new Set(projectIds)].join(', ')}, none of them a live project, so it runs in no live project`,
    summary: "Not affected: no live project is in this rule's scope",
  };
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
    what: `Rule ${q(ref.ruleName)} (${ref.state}) refers to ${q(field.name)} ${form} in its ${ref.componentKind} ${q(ref.componentType)}: ${ref.asWritten}`,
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
    what: `Rule ${q(rule.ruleName)} (${rule.state}) refers to ${q(field.name)} in ${andList(places)}`,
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

/** 'The board ...' -> 'the board ...' for a clause joined after another (names such as Jira and all-caps keys kept). */
export function lowerFirst(s: string): string {
  return /^[A-Z][a-z]/.test(s) && !/^Jira\b/.test(s) ? `${s.charAt(0).toLowerCase()}${s.slice(1)}` : s;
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
 * The consequence of one board item from the sentences of its rows (worst first): a clause said by several rows is said
 * once, after the rows' own clauses, and two openings that differ only in "the board's filter" and "the sub-filter's
 * JQL" become one ("The board's filter and its sub-filter name a field in the trash: ..."). When one row says the board
 * shows none, the other rows keep only their opening (what Jira's validation reports) and their restore clause: what
 * their own search would still return does not reach the board.
 */
export function mergeBoardConsequences(texts: readonly string[]): string {
  const parsed = distinct(texts).map(clausesOf);
  const empties = (row: readonly string[]): boolean => row.some((c) => BOARD_SHOWS_NONE_CLAUSES.includes(lowerFirst(c)));
  const anyEmpty = parsed.some(empties);
  const rows = anyEmpty ? parsed.map((row) => (empties(row) ? row : row.filter((c, i) => i === 0 || /^restoring /i.test(c)))) : parsed;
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
  // the note on a filter that names no project is said once, last
  const marker = `; ${BOARD_OPEN_LEAD}`;
  const split = (w: string): [string, string | null] => {
    const at = w.indexOf(marker);
    return at < 0 ? [w, null] : [w.slice(0, at), w.slice(at)];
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
    const evidence = distinct(sorted.map((i) => i.evidence).filter((e): e is string => e !== null));
    const board = first.objectKind === 'board';
    // the worst row's summary: it says what the item's effect rests on, and never more than the joined consequence
    return {
      ...worst,
      area: board ? 'boards' : worst.area,
      // the projects of the rows with the worst effect: the headline counts the projects a breaking object reaches
      projectKeys: distinct(sorted.filter((i) => i.effect === worst.effect).flatMap((i) => i.projectKeys)),
      // a board's filter and sub-filter rows often say the same thing: the board item says it once
      what: board ? mergeBoardWhats(first.objectName, sorted.map((i) => i.what)) : join(sorted.map((i) => i.what)),
      consequence: board ? mergeBoardConsequences(sorted.map((i) => i.consequence)) : join(sorted.map((i) => i.consequence)),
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

/** The board's filter, when it is in the snapshot and its where clause does not limit the projects. */
function openFilterOf(ix: SnapshotIndex, board: BoardRec): FilterRec | null {
  const filter = board.filterId === null ? undefined : ix.filtersById.get(board.filterId);
  return filter !== undefined && jqlProjectScope(ix, filter.jql).kind === 'any' ? filter : null;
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
 * Without a field, boardProjectIds.
 */
export function boardReachIds(ix: SnapshotIndex, board: BoardRec, field?: FieldRec, quickFilterId: string | null = null): string[] {
  const cover = field === undefined ? null : openCoverIds(ix, board, field, quickFilterId);
  if (cover === null) return boardProjectIds(board);
  return distinct([...(board.projectId !== null ? [board.projectId] : []), ...cover]);
}

/**
 * The projects a filter reaches for one field: those of the boards built on it, the projects it is shared with, the
 * projects its project clause names, and, when it names no project, the projects it can return issues from
 * (jqlCoverIds). The same rule as boardReachIds, so a filter's reach never depends on whether a board is built on it.
 */
export function filterProjectIds(ix: SnapshotIndex, filter: FilterRec, field?: FieldRec): string[] {
  const boards = ix.boardsByFilterId.get(filter.id) ?? [];
  const scope = jqlProjectScope(ix, filter.jql);
  const named = scope.kind === 'set' ? scope.ids : [];
  const open = field !== undefined && scope.kind === 'any' ? (jqlCoverIds(ix, filter.jql, field) ?? []) : [];
  return distinct([...boards.flatMap((b) => boardReachIds(ix, b, field)), ...(filter.sharedProjectIds ?? []), ...named, ...open]);
}

/** How every note on a board whose filter names no project opens (mergeBoardWhats says it once). */
const BOARD_OPEN_LEAD = 'its filter does not limit the projects';

/** Said of a board whose filter names no project: why it reaches projects outside its location. */
export const BOARD_OPEN_NOTE = `${BOARD_OPEN_LEAD}, so the board can show issues from every project`;

/**
 * Said instead of BOARD_OPEN_NOTE when the board's JQL can match only issues holding a value in the field: it names the
 * projects where the field is available. Values stored in a project whose field scheme no longer holds the field are
 * hidden there but still match JQL [E2], and the snapshot does not record them, so the note says so.
 */
export const boardOpenNarrowNote = (fieldName: string, keys: readonly string[]): string =>
  `${BOARD_OPEN_LEAD}, but the board matches only issues with a value in ${q(fieldName)}, so it can show issues from ${listKeys(keys)}, where the field is available (issues in other projects may still hold hidden values in it, which JQL still matches)`;

/** The note on a board whose filter names no project, for one field; null when its filter limits the projects. */
function boardOpenNote(ix: SnapshotIndex, board: BoardRec, field?: FieldRec): string | null {
  if (openFilterOf(ix, board) === null) return null;
  const cover = field === undefined ? null : openCoverIds(ix, board, field);
  if (cover === null) return BOARD_OPEN_NOTE;
  const every = ix.snapshot.projects.every((p) => cover.includes(p.id));
  return every ? BOARD_OPEN_NOTE : boardOpenNarrowNote(field!.name, ix.projectKeys(cover));
}

export function boardSubject(ix: SnapshotIndex, board: BoardRec, what: string, evidence: string | null, field?: FieldRec): Subject {
  const ids = boardReachIds(ix, board, field);
  const note = boardOpenNote(ix, board, field);
  return {
    objectKind: 'board',
    objectId: board.id,
    objectName: board.name,
    projectKeys: ids.length > 0 ? ix.projectKeys(ids) : board.projectKey ? [board.projectKey] : [],
    what: note !== null ? `${what}; ${note}` : what,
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

/** A filter, quick filter or sub-filter whose JQL names the field. Null when the source is not in the snapshot. */
export function jqlSourceSubject(ix: SnapshotIndex, source: JqlSource, field: FieldRec): Subject | null {
  const places = placesText(ix, source);
  const first = source.refs[0]?.asWritten ?? '';
  if (source.sourceKind === 'filter') {
    const filter = ix.filtersById.get(source.sourceId);
    if (!filter) return null;
    return {
      objectKind: 'filter',
      objectId: filter.id,
      objectName: filter.name,
      projectKeys: ix.projectKeys(filterProjectIds(ix, filter, field)),
      what: `Filter ${q(filter.name)} names ${q(field.name)} ${places}`,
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
    return {
      objectKind: 'quickFilter',
      objectId: `${board.id}/${source.subId ?? ''}`,
      objectName: `${name} (board ${q(board.name)})`,
      projectKeys: ids.length > 0 ? ix.projectKeys(ids) : board.projectKey ? [board.projectKey] : [],
      what: `Quick filter ${q(name)} on board ${q(board.name)} names ${q(field.name)} ${places}`,
      link: linkFor({ kind: 'board', boardId: board.id }),
      evidence: quick?.jql ?? first,
    };
  }
  return boardSubject(ix, board, `The sub-filter of board ${q(board.name)} names ${q(field.name)} ${places}`, board.subFilterJql ?? first, field);
}
