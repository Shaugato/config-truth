// A read-once index over a snapshot: maps by id and the reach of screens, field configurations, field schemes and
// fields to projects. Built once per impactOf call; every change evaluator reads from it instead of scanning the arrays.
import type {
  AutomationRef, BoardRec, ContextRec, FieldConfigItem, FieldConfigRec, FieldConfigSchemeRec, FieldRec, FieldSchemeItem,
  FieldSchemeRec, FilterRec, IssueTypeScreenSchemeRec, JqlFieldRef, ProjectRec, RequestTypeRec, ScreenFieldUse, ScreenRec,
  ScreenSchemeRec, Snapshot, WorkflowRec, WorkflowRuleRef, WorkflowSchemeRec, WorkTypeRec,
} from '../model/types';
import { unseenProjectsByScheme } from '../crawl/field-schemes';
import { fieldModelOf, type FieldModel } from './field-model';
import { schemesUnreadOnSchemesSite } from './schemes-site';
import { outsideAvailability } from './outside-schemes';

/** One path from a screen to a project: screen -> screen scheme -> issue type screen scheme -> project. */
export interface ScreenChain {
  screen: ScreenRec | null;
  screenId: string;
  scheme: ScreenSchemeRec;
  /** which operations of the scheme show this screen */
  operations: string[];
  issueTypeScreenScheme: IssueTypeScreenSchemeRec;
  projectId: string;
}

/** A screen a project shows when an issue is created: the screen scheme's create screen, or its default. */
export interface CreateScreen {
  screenId: string;
  scheme: ScreenSchemeRec;
  issueTypeScreenScheme: IssueTypeScreenSchemeRec;
}

/** Where a field is required in one project, and why. */
export interface Requirement {
  /** 'all' = every work type of the project (or the work types are not known) */
  workTypeIds: string[] | 'all';
  /** plain words for the source, e.g. 'field scheme "Quillbrook Apps field scheme"' */
  source: string;
  /**
   * Field-configuration sites: true when only some of the configurations the project's field configuration scheme maps
   * require the field, so it is required for some work types only, and which ones is not read.
   */
  someWorkTypes?: boolean;
}

/** Where a field is available in one project: 'all' work types, some, none ([]), or 'unknown' (the crawl could not tell). */
export type Availability = string[] | 'all' | 'unknown';

/** Whether the field is available on some work type (true), on none (false), or the crawl could not tell ('unknown'). */
export function isAvailable(a: Availability): boolean | 'unknown' {
  if (a === 'unknown') return 'unknown';
  return a === 'all' || a.length > 0;
}

export interface SnapshotIndex {
  snapshot: Snapshot;
  /** which field model the snapshot was crawled from (src/impact/field-model.ts) */
  fieldModel: FieldModel;
  /**
   * the site runs Jira's field schemes but they were not read (fieldModel 'unknown'; src/impact/schemes-site.ts): every
   * company-managed project's availability is 'unknown' and no requirement is known, never the contexts' answer
   */
  schemesUnread: boolean;
  /**
   * the site runs Jira's field schemes, whether they were read (fieldModel 'fieldSchemes') or not (schemesUnread): for
   * what Jira does on such a site (a required-field validator skips a field that is not available, a REST edit still
   * sets a field on no screen), not for what the schemes hold
   */
  schemesSite: boolean;
  fieldsById: Map<string, FieldRec>;
  projectsById: Map<string, ProjectRec>;
  screensById: Map<string, ScreenRec>;
  filtersById: Map<string, FilterRec>;
  boardsById: Map<string, BoardRec>;
  boardsByFilterId: Map<string, BoardRec[]>;
  workflowsById: Map<string, WorkflowRec>;
  workflowSchemesById: Map<string, WorkflowSchemeRec>;
  fieldConfigsById: Map<string, FieldConfigRec>;
  configSchemesByConfigId: Map<string, FieldConfigSchemeRec[]>;
  fieldSchemesById: Map<string, FieldSchemeRec>;
  workTypesById: Map<string, WorkTypeRec>;
  requestTypesByProjectId: Map<string, RequestTypeRec[]>;
  /**
   * the project key for an id; for a project the app cannot see, the key the fieldSchemes stage's warning gives
   * (unseenProjectKey); else the id itself
   */
  projectKey(projectId: string): string;
  /**
   * the key of a project the projects stage did not record but the fieldSchemes stage warned the app cannot see
   * ("no project ITS (10039) is visible to the app", src/crawl/field-schemes.ts unseenProjectWarning); null otherwise
   */
  unseenProjectKey(projectId: string): string | null;
  projectKeys(projectIds: Iterable<string>): string[];
  /** a work type's name; falls back to its id */
  workTypeName(workTypeId: string): string;
  /** the work types the project offers (its issue type scheme); null when the crawl did not record them */
  projectWorkTypes(projectId: string): string[] | null;
  /** every chain from the screen to a project, in snapshot order */
  screenChains(screenId: string): ScreenChain[];
  /** distinct project ids reached by the screen through its schemes */
  screenProjectIds(screenId: string): string[];
  /** the screens the project shows on create, one per screen scheme of its issue type screen schemes */
  createScreensOf(projectId: string): CreateScreen[];
  /** distinct project ids whose field configuration scheme maps to the configuration */
  configProjectIds(configId: string): string[];
  /**
   * the field scheme the project uses (field-schemes sites); null when none is recorded. For a project listed on more
   * than one scheme (unsureScheme), the first of them: callers that must not guess check schemesListing.
   */
  schemeOfProject(projectId: string): FieldSchemeRec | null;
  /** every field scheme that lists the project (more than one: the crawl cannot tell which one Jira uses) */
  schemesListing(projectId: string): FieldSchemeRec[];
  /** whether the project is listed on more than one field scheme (the fieldSchemes stage warns about it) */
  unsureScheme(projectId: string): boolean;
  /**
   * whether a live project the app cannot see (one the projects stage did not record, so in no projectIds) uses the
   * scheme, from the fieldSchemes stage's warnings (src/crawl/field-schemes.ts unseenProjectWarning): 'certain' when
   * such a project is warned under this scheme only; 'maybe' when it is warned under several schemes ('listed'), or the
   * stage dropped warnings past the cap so any scheme may have one ('dropped'); 'none' otherwise.
   */
  unseenSchemeUse(schemeId: string): { use: 'certain' | 'maybe' | 'none'; why: 'warned' | 'listed' | 'dropped' | null };
  /** the field schemes that hold the field */
  fieldSchemesOf(fieldId: string): FieldSchemeRec[];
  /** how the scheme holds the field when that differs from the default (FieldSchemeItem); null otherwise */
  schemeItem(schemeId: string, fieldId: string): FieldSchemeItem | null;
  /**
   * The work types for which the field is available in the project: 'all' when every work type, [] when none.
   * On field-schemes snapshots this follows the project's field scheme (restrictedToWorkTypes); otherwise the contexts.
   */
  fieldWorkTypesIn(fieldId: string, projectId: string): string[] | 'all';
  /** fieldWorkTypesIn as if the project used this field scheme (for a project listed on several) */
  fieldWorkTypesUnder(scheme: FieldSchemeRec, fieldId: string, projectId: string): string[] | 'all';
  /**
   * fieldWorkTypesIn, told apart from what the crawl could not tell: 'unknown' for a company-managed project on no
   * recorded field scheme (field-schemes snapshots; the crawl warns "field availability there is unknown"), or, on other
   * snapshots, for a project no context of the field covers while the field's contexts were not all read (the contexts
   * stage did not finish, or warned for this field).
   */
  availabilityIn(fieldId: string, projectId: string): Availability;
  /**
   * Project ids where the field is, or may be, available. On field-schemes snapshots: the projects of the schemes that
   * hold it (contexts no longer limit projects there), plus the company-managed projects on no recorded field scheme
   * (availability unknown). Otherwise: every project when a context is global, else the contexts' union.
   */
  fieldProjectIds(fieldId: string): string[];
  /** where the field is required in the project: by its field scheme (honouring work types) or a field configuration */
  requirementIn(fieldId: string, projectId: string): Requirement | null;
  /**
   * requirementIn as if the project used this field scheme (field-schemes sites; for a project listed on several, so a
   * caller can tell whether the schemes listing it agree)
   */
  requirementUnder(scheme: FieldSchemeRec, fieldId: string, projectId: string): Requirement | null;
  contextsOf(fieldId: string): ContextRec[];
  screenUsesOf(fieldId: string): ScreenFieldUse[];
  /**
   * Whether screenUsesOf lists every screen holding the field: the screens stage finished and no warning says the
   * field's screen list could not be read (src/crawl/screens.ts screensOfField names /field/{id}/screens in that
   * warning, and src/crawl/shared.ts addWarning keeps the path in its folded line past the cap). When false, a screen
   * missing from screenUsesOf proves nothing.
   */
  screensReadFor(fieldId: string): boolean;
  configItemsOf(fieldId: string): FieldConfigItem[];
  ruleRefsOf(fieldId: string): WorkflowRuleRef[];
  jqlRefsOf(fieldId: string): JqlFieldRef[];
  automationRefsOf(fieldId: string): AutomationRef[];
  /** request types that show the field on the portal form (visible or hidden-with-preset) */
  requestTypesOf(fieldId: string): RequestTypeRec[];
}

function groupBy<T>(rows: readonly T[], key: (row: T) => string | null): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    if (k === null) continue;
    const list = out.get(k);
    if (list) list.push(row);
    else out.set(k, [row]);
  }
  return out;
}

function byId<T extends { id: string }>(rows: readonly T[]): Map<string, T> {
  return new Map(rows.map((r) => [r.id, r]));
}

function distinct(ids: Iterable<string>): string[] {
  return [...new Set(ids)];
}

export function requestTypeHasField(rt: RequestTypeRec, fieldId: string): boolean {
  return rt.portalFieldIds.includes(fieldId) || rt.hiddenFieldIds.includes(fieldId);
}

/** The default way a scheme holds a field when it has no FieldSchemeItem row (docs/field-schemes.md 4.1). */
export function defaultSchemeItem(schemeId: string, fieldId: string): FieldSchemeItem {
  return { schemeId, fieldId, isRequired: false, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true };
}

/** Whether the scheme item makes the field required for one work type (a per-work-type setting wins over the scheme-wide one). */
export function requiredForWorkType(item: FieldSchemeItem, workTypeId: string): boolean {
  const own = item.workTypeRequired.find((w) => w.workTypeId === workTypeId);
  return own ? own.isRequired : item.isRequired === true;
}

/**
 * Whether a live project uses the scheme (as its own field scheme). A scheme no live project uses does not keep a field
 * known (jira-behaviour-evidence E2d), and nobody sees what it holds: the Fields page count and the delete and rename
 * reports count only such schemes. A project listed on several schemes may use any of them, so it counts for each
 * (schemeLiveness tells 'certain' from 'maybe').
 */
export function hasLiveProject(ix: SnapshotIndex, scheme: FieldSchemeRec): boolean {
  return schemeLiveness(ix, scheme) !== 'none';
}

/**
 * 'certain' when a live project listed only on this scheme uses it, or a live project the app cannot see does
 * (unseenSchemeUse); 'maybe' when its only live projects are also listed on another scheme (the crawl cannot tell which
 * one Jira uses), or a project the app cannot see may use it; 'none' otherwise.
 */
export function schemeLiveness(ix: SnapshotIndex, scheme: FieldSchemeRec): 'certain' | 'maybe' | 'none' {
  const live = scheme.projectIds.filter((p) => ix.projectsById.has(p) && ix.schemesListing(p).some((s) => s.id === scheme.id));
  if (live.some((p) => !ix.unsureScheme(p))) return 'certain';
  const unseen = ix.unseenSchemeUse(scheme.id).use;
  if (unseen === 'certain') return 'certain';
  return live.length > 0 || unseen === 'maybe' ? 'maybe' : 'none';
}

/** a ∩ b, where 'all' is the whole set */
export function intersectWorkTypes(a: string[] | 'all', b: string[] | 'all'): string[] | 'all' {
  if (a === 'all') return b;
  if (b === 'all') return a;
  const set = new Set(b);
  return a.filter((id) => set.has(id));
}

/** src/crawl/field-schemes.ts unseenProjectWarning, when it names the project's key: 'no project ITS (10039) is visible to the app'. */
const UNSEEN_KEY_RE = /^fieldSchemes: no project (\S+) \((\d+)\) is visible to the app, but it uses field scheme /;

export function buildIndex(snapshot: Snapshot): SnapshotIndex {
  const fieldModel = fieldModelOf(snapshot);
  const schemesUnread = schemesUnreadOnSchemesSite(snapshot);
  const fieldSchemes = snapshot.fieldSchemes ?? [];
  const fieldSchemeItems = snapshot.fieldSchemeItems ?? [];
  const projectsById = byId(snapshot.projects);
  const screensById = byId(snapshot.screens);
  const itssById = byId(snapshot.issueTypeScreenSchemes);
  const workTypesById = byId(snapshot.workTypes ?? []);
  const projectWorkTypesById = new Map((snapshot.projectWorkTypes ?? []).map((p) => [p.projectId, p.workTypeIds]));
  const fieldSchemesById = byId(fieldSchemes);
  const schemeByProject = new Map<string, FieldSchemeRec>();
  const listingByProject = new Map<string, FieldSchemeRec[]>();
  for (const scheme of fieldSchemes) {
    for (const projectId of new Set(scheme.projectIds)) {
      if (!schemeByProject.has(projectId)) schemeByProject.set(projectId, scheme);
      listingByProject.set(projectId, [...(listingByProject.get(projectId) ?? []), scheme]);
    }
  }
  const schemesListing = (projectId: string): FieldSchemeRec[] => listingByProject.get(projectId) ?? [];
  const unsureScheme = (projectId: string): boolean => schemesListing(projectId).length > 1;
  const unseen = unseenProjectsByScheme(snapshot.stages?.fieldSchemes?.warnings ?? []);
  const unseenSchemeCount = new Map<string, number>();
  for (const ids of unseen.bySchemeId.values()) for (const p of ids) unseenSchemeCount.set(p, (unseenSchemeCount.get(p) ?? 0) + 1);
  const unseenSchemeUse = (schemeId: string): ReturnType<SnapshotIndex['unseenSchemeUse']> => {
    const ids = [...(unseen.bySchemeId.get(schemeId) ?? [])];
    if (ids.some((p) => unseenSchemeCount.get(p) === 1)) return { use: 'certain', why: 'warned' };
    if (ids.length > 0) return { use: 'maybe', why: 'listed' };
    return unseen.maybeMore ? { use: 'maybe', why: 'dropped' } : { use: 'none', why: null };
  };
  const schemesByField = new Map<string, FieldSchemeRec[]>();
  for (const scheme of fieldSchemes) {
    for (const fieldId of scheme.fieldIds) {
      const list = schemesByField.get(fieldId);
      if (list) list.push(scheme);
      else schemesByField.set(fieldId, [scheme]);
    }
  }
  const schemeItems = new Map(fieldSchemeItems.map((i) => [`${i.schemeId}|${i.fieldId}`, i]));
  const contextsByField = groupBy(snapshot.contexts, (c) => c.fieldId);
  const usesByField = groupBy(snapshot.screenFieldUses, (u) => u.fieldId);
  const itemsByField = groupBy(snapshot.fieldConfigItems, (i) => i.fieldId);
  const ruleRefsByField = groupBy(snapshot.workflowRuleRefs, (r) => r.fieldId);
  const jqlRefsByField = groupBy(snapshot.jqlFieldRefs, (r) => r.fieldId);
  const automationRefsByField = groupBy(snapshot.automation?.refs ?? [], (r) => r.fieldId);
  const configSchemesByConfigId = new Map<string, FieldConfigSchemeRec[]>();
  for (const scheme of snapshot.fieldConfigSchemes) {
    for (const configId of scheme.configIds) {
      const list = configSchemesByConfigId.get(configId);
      if (list) list.push(scheme);
      else configSchemesByConfigId.set(configId, [scheme]);
    }
  }
  const chainCache = new Map<string, ScreenChain[]>();

  const screenChains = (screenId: string): ScreenChain[] => {
    const cached = chainCache.get(screenId);
    if (cached) return cached;
    const chains: ScreenChain[] = [];
    for (const scheme of snapshot.screenSchemes) {
      const operations = (['default', 'create', 'edit', 'view'] as const).filter((op) => scheme.screens[op] === screenId);
      if (operations.length === 0) continue;
      for (const itssId of scheme.issueTypeScreenSchemeIds) {
        const itss = itssById.get(itssId);
        if (!itss) continue;
        for (const projectId of itss.projectIds) {
          chains.push({ screen: screensById.get(screenId) ?? null, screenId, scheme, operations, issueTypeScreenScheme: itss, projectId });
        }
      }
    }
    chainCache.set(screenId, chains);
    return chains;
  };

  const createScreensOf = (projectId: string): CreateScreen[] => {
    const out: CreateScreen[] = [];
    for (const itss of snapshot.issueTypeScreenSchemes) {
      if (!itss.projectIds.includes(projectId)) continue;
      for (const scheme of snapshot.screenSchemes) {
        if (!scheme.issueTypeScreenSchemeIds.includes(itss.id)) continue;
        const screenId = scheme.screens.create ?? scheme.screens.default;
        if (screenId !== null) out.push({ screenId, scheme, issueTypeScreenScheme: itss });
      }
    }
    return out;
  };

  // a project the app cannot see is named by the key the fieldSchemes stage's warning gives, where it gives one
  const unseenKeys = new Map<string, string>();
  for (const w of snapshot.stages?.fieldSchemes?.warnings ?? []) {
    const m = UNSEEN_KEY_RE.exec(w);
    if (m?.[1] !== undefined && m[2] !== undefined && !projectsById.has(m[2])) unseenKeys.set(m[2], m[1]);
  }
  const unseenProjectKey = (projectId: string): string | null => (projectsById.has(projectId) ? null : unseenKeys.get(projectId) ?? null);
  const projectKey = (projectId: string): string => projectsById.get(projectId)?.key ?? unseenKeys.get(projectId) ?? projectId;
  const configProjectIds = (configId: string): string[] => distinct((configSchemesByConfigId.get(configId) ?? []).flatMap((s) => s.projectIds));
  const schemeItem = (schemeId: string, fieldId: string): FieldSchemeItem | null => schemeItems.get(`${schemeId}|${fieldId}`) ?? null;
  // whether a scheme holds a field, by a Set of its field ids built once per scheme: a scheme can hold every field on the
  // site, and fieldSummaries asks this for every field in every project of every scheme holding it
  const schemeFieldSets = new WeakMap<FieldSchemeRec, Set<string>>();
  const schemeHolds = (scheme: FieldSchemeRec, fieldId: string): boolean => {
    let set = schemeFieldSets.get(scheme);
    if (!set) {
      set = new Set(scheme.fieldIds);
      schemeFieldSets.set(scheme, set);
    }
    return set.has(fieldId);
  };
  const projectWorkTypes = (projectId: string): string[] | null => projectWorkTypesById.get(projectId) ?? null;

  const contextProjectIds = (fieldId: string): string[] => {
    const contexts = contextsByField.get(fieldId) ?? [];
    if (contexts.some((c) => c.isGlobalContext)) return snapshot.projects.map((p) => p.id);
    return distinct(contexts.flatMap((c) => c.projectIds));
  };

  /** The work types a scheme gives the field in the project ('all', some, or [] when it does not hold the field). */
  const workTypesBy = (scheme: FieldSchemeRec | undefined, fieldId: string, projectId: string): string[] | 'all' => {
    if (!scheme || !schemeHolds(scheme, fieldId)) return [];
    const item = schemeItem(scheme.id, fieldId);
    if (!item || item.workTypeIds.length === 0) return 'all';
    const offered = projectWorkTypes(projectId);
    return offered === null ? item.workTypeIds : intersectWorkTypes(item.workTypeIds, offered) as string[];
  };

  // product fields Jira lists as available in a project whose field scheme does not hold them (outside-schemes.ts): there
  // the field is available although the scheme leaves it out; which work types it is on was not read, so every one
  const outside = fieldModel === 'fieldSchemes' ? outsideAvailability(snapshot).byField : new Map<string, Set<string>>();
  const outsideIn = (fieldId: string, projectId: string): boolean => outside.get(fieldId)?.has(projectId) === true;

  const fieldWorkTypesIn = (fieldId: string, projectId: string): string[] | 'all' => {
    if (schemesUnread) return [];
    if (fieldModel === 'fieldSchemes') {
      const held = workTypesBy(schemeByProject.get(projectId), fieldId, projectId);
      return held !== 'all' && held.length === 0 && outsideIn(fieldId, projectId) ? 'all' : held;
    }
    // Jira puts a project in one context of a field: a context that lists the project is the one that applies there, and
    // the global context covers only the projects no project-specific context lists (contextReach in dependents.ts
    // reads it the same way)
    const all = contextsByField.get(fieldId) ?? [];
    const own = all.filter((c) => !c.isGlobalContext && c.projectIds.includes(projectId));
    const contexts = own.length > 0 ? own : all.filter((c) => c.isGlobalContext);
    if (contexts.length === 0) return [];
    if (contexts.some((c) => c.isAnyIssueType)) return 'all';
    return distinct(contexts.flatMap((c) => c.issueTypeIds));
  };

  // a field's contexts were all read: the contexts stage finished and did not warn for this field
  const contextsMeta = snapshot.stages.contexts;
  const contextsReadFor = (fieldId: string): boolean =>
    contextsMeta?.status === 'done' && !contextsMeta.warnings.some((w) => w.startsWith('contexts: ') && w.includes(` of ${fieldId};`));

  // a field's screens were all listed: the screens stage finished and did not warn for this field's screen list
  const screensMeta = snapshot.stages.screens;
  const screensReadFor = (fieldId: string): boolean => {
    if (screensMeta?.status !== 'done') return false;
    const mark = `/field/${encodeURIComponent(fieldId)}/screens;`;
    return !screensMeta.warnings.some((w) => w.startsWith('screens: ') && w.includes(mark));
  };

  /** A company-managed project the fieldSchemes crawl found on no scheme: it warns that availability there is unknown. */
  const noSchemeRecorded = (projectId: string): boolean => {
    if (schemeByProject.has(projectId)) return false;
    const project = projectsById.get(projectId);
    return project !== undefined && !project.simplified;
  };

  /** A project on several schemes: 'unknown' unless every scheme listing it gives the field the same work types. */
  const sameOnEvery = (fieldId: string, projectId: string): string[] | 'all' | 'unknown' => {
    const answers = schemesListing(projectId).map((scheme) => workTypesBy(scheme, fieldId, projectId));
    const sig = (a: string[] | 'all'): string => (a === 'all' ? 'all' : [...a].sort().join(','));
    return answers.every((a) => sig(a) === sig(answers[0] ?? [])) ? (answers[0] ?? []) : 'unknown';
  };

  const availabilityIn = (fieldId: string, projectId: string): Availability => {
    // field schemes not read on a field-schemes site: a company-managed project may have the field (the contexts do not
    // tell: every field has a global context there); a team-managed project has its own fields, as on a read snapshot
    if (schemesUnread) return projectsById.get(projectId)?.simplified === true ? [] : 'unknown';
    if (fieldModel === 'fieldSchemes') {
      if (noSchemeRecorded(projectId)) return 'unknown';
      return unsureScheme(projectId) ? sameOnEvery(fieldId, projectId) : fieldWorkTypesIn(fieldId, projectId);
    }
    const types = fieldWorkTypesIn(fieldId, projectId);
    return types !== 'all' && types.length === 0 && !contextsReadFor(fieldId) ? 'unknown' : types;
  };

  // the live project ids, and the company-managed ones on no recorded field scheme: the same for every field
  let liveProjectIds: Set<string> | null = null;
  let unschemedProjectIds: string[] | null = null;
  const fieldProjectIds = (fieldId: string): string[] => {
    if (schemesUnread) return snapshot.projects.filter((p) => !p.simplified).map((p) => p.id);
    if (fieldModel !== 'fieldSchemes') return contextProjectIds(fieldId);
    // the projects of the schemes that hold it; a project offering none of the work types the field is restricted to has
    // it nowhere; a company-managed project on no recorded scheme may have it (the crawl could not tell)
    const live = (liveProjectIds ??= new Set(snapshot.projects.map((p) => p.id)));
    const held = distinct((schemesByField.get(fieldId) ?? []).flatMap((s) => s.projectIds))
      .filter((id) => live.has(id))
      .filter((id) => {
        // a project on several schemes may have it when one of them gives it a work type
        const types = availabilityIn(fieldId, id);
        return types === 'unknown' || types === 'all' || types.length > 0;
      });
    // and the projects where Jira lists it although their field scheme does not hold it (outside-schemes.ts)
    const listed = [...(outside.get(fieldId) ?? [])].filter((id) => live.has(id) && !unsureScheme(id));
    return distinct([...held, ...listed, ...(unschemedProjectIds ??= snapshot.projects.map((p) => p.id).filter(noSchemeRecorded))]);
  };

  /** Where the scheme makes the field required in the project, honouring the work types it gives the field there. */
  const requirementUnder = (scheme: FieldSchemeRec, fieldId: string, projectId: string): Requirement | null => {
    if (!schemeHolds(scheme, fieldId)) return null;
    const item = schemeItem(scheme.id, fieldId);
    if (!item) return null;
    const source = `field scheme "${scheme.name}"`;
    const available = workTypesBy(scheme, fieldId, projectId);
    const offered = available === 'all' ? projectWorkTypes(projectId) : available;
    if (offered === null) {
      // the project's work types are unknown: scheme-wide required counts as every work type; otherwise the overrides name them
      if (item.isRequired === true) return { workTypeIds: 'all', source };
      const named = item.workTypeRequired.filter((w) => w.isRequired).map((w) => w.workTypeId);
      return named.length > 0 ? { workTypeIds: named, source } : null;
    }
    const required = offered.filter((w) => requiredForWorkType(item, w));
    if (required.length === 0) return null;
    return { workTypeIds: available === 'all' && required.length === offered.length ? 'all' : required, source };
  };

  const requirementIn = (fieldId: string, projectId: string): Requirement | null => {
    // the field schemes, where Jira keeps "required" on such a site, were not read: no requirement is claimed (Not
    // covered says the field schemes were not read)
    if (schemesUnread) return null;
    if (fieldModel === 'fieldSchemes') {
      const scheme = schemeByProject.get(projectId);
      return scheme ? requirementUnder(scheme, fieldId, projectId) : null;
    }
    // field configurations: the crawl does not read which work type uses which configuration; the field is required for
    // every work type only when every configuration the project's scheme maps requires it. A field no context covers in
    // the project does not apply there, so its required flag does not either; a context limited to some issue types
    // limits the requirement to them
    const available = availabilityIn(fieldId, projectId);
    if (available !== 'unknown' && available !== 'all' && available.length === 0) return null;
    const types: string[] | 'all' = available === 'unknown' ? 'all' : available;
    const configIds = distinct(snapshot.fieldConfigSchemes.filter((s) => s.projectIds.includes(projectId)).flatMap((s) => s.configIds));
    const required = new Set((itemsByField.get(fieldId) ?? []).filter((i) => i.isRequired).map((i) => i.configId));
    const requiring = configIds.filter((id) => required.has(id));
    if (requiring.length === 0) return null;
    const names = requiring.map((id) => `"${snapshot.fieldConfigs.find((c) => c.id === id)?.name ?? id}"`);
    const source = `field configuration${names.length === 1 ? '' : 's'} ${names.join(', ')}`;
    return requiring.length === configIds.length ? { workTypeIds: types, source } : { workTypeIds: types, source, someWorkTypes: true };
  };

  return {
    snapshot,
    fieldModel,
    schemesUnread,
    schemesSite: fieldModel === 'fieldSchemes' || schemesUnread,
    fieldsById: byId(snapshot.fields),
    projectsById,
    screensById,
    filtersById: byId(snapshot.filters),
    boardsById: byId(snapshot.boards),
    boardsByFilterId: groupBy(snapshot.boards, (b) => b.filterId),
    workflowsById: byId(snapshot.workflows),
    workflowSchemesById: byId(snapshot.workflowSchemes),
    fieldConfigsById: byId(snapshot.fieldConfigs),
    configSchemesByConfigId,
    fieldSchemesById,
    workTypesById,
    requestTypesByProjectId: groupBy(snapshot.requestTypes, (rt) => rt.projectId),
    projectKey,
    unseenProjectKey,
    // sorted, so every list of keys reads the same whatever order Jira listed the projects in ('PAPI, PDASH')
    projectKeys: (ids) => distinct([...ids].map(projectKey)).sort(),
    workTypeName: (id) => workTypesById.get(id)?.name ?? id,
    projectWorkTypes,
    screenChains,
    screenProjectIds: (screenId) => distinct(screenChains(screenId).map((c) => c.projectId)),
    createScreensOf,
    configProjectIds,
    schemeOfProject: (projectId) => schemeByProject.get(projectId) ?? null,
    schemesListing,
    unsureScheme,
    unseenSchemeUse,
    fieldSchemesOf: (fieldId) => schemesByField.get(fieldId) ?? [],
    schemeItem,
    fieldWorkTypesIn,
    fieldWorkTypesUnder: (scheme, fieldId, projectId) => workTypesBy(scheme, fieldId, projectId),
    availabilityIn,
    fieldProjectIds,
    requirementIn,
    requirementUnder,
    contextsOf: (fieldId) => contextsByField.get(fieldId) ?? [],
    screenUsesOf: (fieldId) => usesByField.get(fieldId) ?? [],
    screensReadFor,
    configItemsOf: (fieldId) => itemsByField.get(fieldId) ?? [],
    ruleRefsOf: (fieldId) => ruleRefsByField.get(fieldId) ?? [],
    jqlRefsOf: (fieldId) => jqlRefsByField.get(fieldId) ?? [],
    automationRefsOf: (fieldId) => automationRefsByField.get(fieldId) ?? [],
    requestTypesOf: (fieldId) => snapshot.requestTypes.filter((rt) => requestTypeHasField(rt, fieldId)),
  };
}
