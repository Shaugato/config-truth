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
import { outsideAvailability, unplacedAvailability } from './outside-schemes';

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
   * hold it (contexts no longer limit projects there), the projects where Jira lists it outside their scheme, plus the
   * company-managed projects on no recorded field scheme (availability unknown). Otherwise: every project when a context
   * is global, else the contexts' union. A field in no field scheme a project uses that Jira may make available in some
   * company-managed project anyway (availabilityUnplaced) adds no project here: which project has it is not known, so a
   * row that names those projects takes them from fieldMaybeProjectIds and says why.
   */
  fieldProjectIds(fieldId: string): string[];
  /**
   * The company-managed projects outside fieldProjectIds where a field availabilityUnplaced gives may be available (Jira
   * makes some product fields available outside field schemes, and the crawl did not record where, or could not tell),
   * and those where a field outsideUncounted gives has 'unknown' availability. Empty for any other field. Only a row that
   * says this doubt names them (the delete data row, UNPLACED_WHERE or OUTSIDE_UNCOUNTED_WHERE; jqlCoverIds).
   */
  fieldMaybeProjectIds(fieldId: string): string[];
  /**
   * For a custom field that no field scheme a project uses holds (field-schemes snapshots): 'listed' when the crawl
   * found that Jira lists it as available in some company-managed project anyway, without recording which;
   * 'unsettled' when the crawl could not tell whether Jira does (outside-schemes.ts unplacedAvailability). Such a field
   * has 'unknown' availability in every company-managed project whose scheme does not hold it, and JQL may know it.
   * Null otherwise, and for a field recorded from GET /field's list alone (listOnlyFieldIdsOf: such as a team-managed
   * project's own field, which field/search, the read the crawl's check makes, never lists).
   */
  availabilityUnplaced(fieldId: string): 'listed' | 'unsettled' | null;
  /**
   * Whether Jira may list the field as available outside field schemes in projects the crawl's outside-scheme warning
   * does not name (outside-schemes.ts): the warning cut the field's project list (', and N more'), or cut the field list
   * ('; and N more') and does not name this field, which some field scheme holds as one it will not remove. Such a field
   * has 'unknown' availability in each company-managed project whose field scheme leaves it out and that the warning
   * does not name (availabilityIn), and fieldMaybeProjectIds lists those projects.
   */
  outsideUncounted(fieldId: string): boolean;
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

/** src/crawl/fields.ts: the warning for custom fields GET /rest/api/3/field lists but field/search does not return. */
const LIST_ONLY_RE = /^fields: \d+ custom fields? (?:is|are) listed by GET \/rest\/api\/3\/field but not returned by field\/search/;

/**
 * The custom fields the fields stage recorded from GET /rest/api/3/field's list alone (src/crawl/fields.ts
 * fieldFromListOnly: no searcher, lock state, screen, context or last-used facts, but clause names), when the snapshot
 * says such fields may exist: the fields stage warned about them, or a team-managed project is recorded. A team-managed
 * project keeps its own fields outside field schemes; GET /field lists them, while field/search, which lists the fields
 * of company-managed projects, does not. GET /field lists only fields used in a project the app can browse (a read-only
 * probe on the test site, 21 Dec 2026; README, filters stage), so a field it alone lists is in use somewhere, and no
 * field scheme holding it does not make it unknown to JQL.
 */
export function listOnlyFieldIdsOf(snapshot: Pick<Snapshot, 'stages' | 'projects' | 'fields'>): Set<string> {
  const warned = (snapshot.stages?.fields?.warnings ?? []).some((w) => LIST_ONLY_RE.test(w));
  if (!warned && !snapshot.projects.some((p) => p.simplified)) return new Set();
  return new Set(snapshot.fields.filter((f) => f.clauseNames.length > 0 && f.searcherKey === null && f.screensCount === null
    && f.contextsCount === null && f.lastUsedType === null).map((f) => f.id));
}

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

  // a global context covers the company-managed projects only: a team-managed project keeps its own fields and does not
  // use the site's custom fields (Atlassian's documentation on team-managed projects; the field-schemes branch leaves
  // team-managed projects out the same way). A context that lists a project applies there, whatever its kind
  const contextProjectIds = (fieldId: string): string[] => {
    const contexts = contextsByField.get(fieldId) ?? [];
    const listed = contexts.flatMap((c) => c.projectIds);
    if (contexts.some((c) => c.isGlobalContext)) return distinct([...snapshot.projects.filter((p) => !p.simplified).map((p) => p.id), ...listed.filter((id) => projectsById.has(id))]);
    return distinct(listed);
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
  const outsideRead = fieldModel === 'fieldSchemes' ? outsideAvailability(snapshot) : null;
  const outside = outsideRead?.byField ?? new Map<string, Set<string>>();
  const outsideIn = (fieldId: string, projectId: string): boolean => outside.get(fieldId)?.has(projectId) === true;
  // what the warning only counts: a field whose project list it cut, or, when it cut the field list, a field it does not
  // name that some scheme holds as one it will not remove (the crawl asks about no other field)
  let managedFieldIds: Set<string> | null = null;
  const outsideUncounted = (fieldId: string): boolean => {
    if (outsideRead === null || schemesUnread) return false;
    if (outsideRead.cut.has(fieldId)) return true;
    if (!outsideRead.fieldsCut || outside.has(fieldId)) return false;
    return (managedFieldIds ??= new Set(fieldSchemeItems.filter((i) => !i.canRemove).map((i) => i.fieldId))).has(fieldId);
  };

  // custom fields in no field scheme a project uses that Jira may make available in a company-managed project anyway
  // (outside-schemes.ts unplacedAvailability): which projects have them is not known
  const unplaced = fieldModel === 'fieldSchemes' ? unplacedAvailability(snapshot) : null;
  let listOnly: Set<string> | null = null;
  const availabilityUnplaced = (fieldId: string): 'listed' | 'unsettled' | null => {
    if (unplaced === null) return null;
    // a field GET /field alone lists (a team-managed project's own field): field/search never lists it, so the check
    // could not settle it either way; the reports keep saying it may be a team-managed project's own field
    if ((listOnly ??= listOnlyFieldIdsOf(snapshot)).has(fieldId)) return null;
    // the projects where Jira lists it outside their scheme were read (the outside-scheme warning): those decide, unless
    // the warning only counted some of them (outsideUncounted): then the lines on fields in no scheme still say the rest
    if ((outside.get(fieldId)?.size ?? 0) > 0 && !outsideUncounted(fieldId)) return null;
    if (unplaced.listed.has(fieldId)) return 'listed';
    if (unplaced.unsettled.has(fieldId)) return 'unsettled';
    if (!unplaced.unnamedMayBe || unplaced.nowhere.has(fieldId)) return null;
    // a list that only counts some: a field no list names may be one of them when no scheme a project uses holds it
    const inUse = (schemesByField.get(fieldId) ?? []).some((s) => s.projectIds.length > 0 || unseenSchemeUse(s.id).use !== 'none');
    return inUse ? null : 'unsettled';
  };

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
    // a team-managed project does not use the site's custom fields: a global context does not reach it (contextProjectIds)
    const contexts = own.length > 0 ? own : projectsById.get(projectId)?.simplified === true ? [] : all.filter((c) => c.isGlobalContext);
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

  // asked once per project for each dependent row (thousands of times on a large site): computed once per field and
  // project, a copy of a work-type list handed out each time
  const availabilityCache = new Map<string, Map<string, Availability>>();
  const availabilityIn = (fieldId: string, projectId: string): Availability => {
    let byProject = availabilityCache.get(fieldId);
    if (byProject === undefined) availabilityCache.set(fieldId, byProject = new Map());
    let hit = byProject.get(projectId);
    if (hit === undefined) byProject.set(projectId, hit = availabilityInUncached(fieldId, projectId));
    return Array.isArray(hit) ? [...hit] : hit;
  };
  const availabilityInUncached = (fieldId: string, projectId: string): Availability => {
    // field schemes not read on a field-schemes site: a company-managed project may have the field (the contexts do not
    // tell: every field has a global context there); a team-managed project has its own fields, as on a read snapshot
    if (schemesUnread) return projectsById.get(projectId)?.simplified === true ? [] : 'unknown';
    if (fieldModel === 'fieldSchemes') {
      if (noSchemeRecorded(projectId)) return 'unknown';
      const a = unsureScheme(projectId) ? sameOnEvery(fieldId, projectId) : fieldWorkTypesIn(fieldId, projectId);
      // the scheme leaves it out, but Jira may make it available here anyway (a team-managed project keeps its own fields):
      // the field is in no scheme a project uses and the crawl did not place it, or the outside-scheme warning lists it
      // in projects it does not name (fieldWorkTypesIn already gives 'all' in those it names)
      const outsideMaybe = a !== 'unknown' && a !== 'all' && a.length === 0 && projectsById.get(projectId)?.simplified !== true
        && (availabilityUnplaced(fieldId) !== null || outsideUncounted(fieldId));
      return outsideMaybe ? 'unknown' : a;
    }
    const types = fieldWorkTypesIn(fieldId, projectId);
    // a team-managed project has a company-managed field only through a context that lists it: none of the site's
    // fields reach it otherwise, read or not; a field GET /field alone lists may be its own, whose contexts were not read
    const teamManaged = projectsById.get(projectId)?.simplified === true && !(listOnly ??= listOnlyFieldIdsOf(snapshot)).has(fieldId);
    return types !== 'all' && types.length === 0 && !contextsReadFor(fieldId) && !teamManaged ? 'unknown' : types;
  };

  // the live project ids, and the company-managed ones on no recorded field scheme: the same for every field
  let liveProjectIds: Set<string> | null = null;
  let unschemedProjectIds: string[] | null = null;
  // read many times per report (once per dependent row): computed once per field, a copy handed out each time
  const fieldProjectIdsCache = new Map<string, string[]>();
  const fieldProjectIds = (fieldId: string): string[] => {
    let hit = fieldProjectIdsCache.get(fieldId);
    if (hit === undefined) fieldProjectIdsCache.set(fieldId, hit = fieldProjectIdsUncached(fieldId));
    return [...hit];
  };
  const fieldProjectIdsUncached = (fieldId: string): string[] => {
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
    // a field Jira may make available in a company-managed project although no scheme a project uses holds it adds none:
    // which one is not known (fieldMaybeProjectIds)
    return distinct([...held, ...listed, ...(unschemedProjectIds ??= snapshot.projects.map((p) => p.id).filter(noSchemeRecorded))]);
  };
  const fieldMaybeProjectIds = (fieldId: string): string[] => {
    if (schemesUnread || fieldModel !== 'fieldSchemes') return [];
    const unplacedField = availabilityUnplaced(fieldId) !== null;
    if (!unplacedField && !outsideUncounted(fieldId)) return [];
    const known = new Set(fieldProjectIds(fieldId));
    const rest = snapshot.projects.filter((p) => !p.simplified && !known.has(p.id));
    // a field the warning only counted in some projects: those where availabilityIn gives 'unknown' (a project on
    // several schemes that agree the field is not there is not one of them)
    return (unplacedField ? rest : rest.filter((p) => availabilityIn(fieldId, p.id) === 'unknown')).map((p) => p.id);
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
    fieldMaybeProjectIds,
    availabilityUnplaced,
    outsideUncounted,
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
