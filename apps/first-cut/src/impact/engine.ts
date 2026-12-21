// The pure impact engine. These signatures are the contract the resolver and page use.
import { fullTextMayBeIncluded, isFreeTextField } from './full-text';
import type { FieldOptions, FieldSummary } from '../api';
import type { FieldRec, FieldSchemeRec, ProjectRec, Snapshot } from '../model/types';
import { buildIndex, defaultSchemeItem, hasLiveProject, requestTypeHasField } from './index';
import { deleteItems } from './change-delete';
import { renameItems } from './change-rename';
import { WORKFLOW_WORK_TYPES_NOT_READ, hideItems, removeFromScreenItems } from './change-screen';
import { narrowContextItems } from './change-context';
import { reachesSomeWorkTypes, removeFromFieldSchemeItems, removesFromWholeScheme, setRequiredInFieldSchemeItems } from './change-scheme';
import { headline, notCovered, totalsOf } from './text';
import { onePerObject } from './dependents';
import { inclusionItems } from './inclusions';
import type { Area, ChangeSpec, ImpactGroup, ImpactItem, ImpactReport } from './types';

const AREA_ORDER: readonly Area[] = ['data', 'jql', 'boards', 'workflows', 'portal', 'automation', 'screens', 'fieldSchemes', 'fieldConfigs', 'contexts'];

export const AREA_TITLES: Record<Area, string> = {
  data: 'Stored values',
  jql: 'Filters and JQL',
  boards: 'Boards',
  workflows: 'Workflows',
  // request types with no request type group are not on the customer portal, so the group is not called "portal"
  portal: 'Request types',
  automation: 'Automation rules',
  screens: 'Screens',
  fieldSchemes: 'Field schemes',
  fieldConfigs: 'Field configurations',
  contexts: 'Contexts',
};

/** Every custom field with its dependent counts, sorted by dependents descending then name. */
export function fieldSummaries(snapshot: Snapshot): FieldSummary[] {
  const ix = buildIndex(snapshot);
  const filtersByField = new Map<string, Set<string>>();
  for (const ref of snapshot.jqlFieldRefs) {
    if (ref.sourceKind !== 'filter') continue;
    const set = filtersByField.get(ref.fieldId) ?? new Set<string>();
    set.add(ref.sourceId);
    filtersByField.set(ref.fieldId, set);
  }
  // whether a scheme has a live project depends on the scheme only: judged once per scheme, not once per field
  const schemeLive = new Map<string, boolean>();
  const liveScheme = (s: FieldSchemeRec): boolean => {
    let live = schemeLive.get(s.id);
    if (live === undefined) {
      live = hasLiveProject(ix, s);
      schemeLive.set(s.id, live);
    }
    return live;
  };
  const summaries = snapshot.fields.map((field): FieldSummary => {
    const filters = filtersByField.get(field.id) ?? new Set<string>();
    const boards = new Set<string>();
    for (const board of snapshot.boards) {
      if (board.estimationFieldId === field.id || board.rankFieldId === field.id) boards.add(board.id);
      if (board.filterId !== null && filters.has(board.filterId)) boards.add(board.id);
    }
    for (const ref of ix.jqlRefsOf(field.id)) if (ref.sourceKind !== 'filter') boards.add(ref.sourceId);
    const contexts = ix.contextsOf(field.id);
    // on a field-schemes site every field has a global context; availability there comes from the field schemes
    // (field schemes not read on such a site: the company-managed projects, where it may be available)
    const available = ix.schemesSite ? ix.fieldProjectIds(field.id).length : null;
    const projectReach = available !== null
      ? (available > 0 && available === snapshot.projects.length ? -1 : available)
      : contexts.some((c) => c.isGlobalContext) ? -1 : new Set(contexts.flatMap((c) => c.projectIds)).size;
    // the fieldConfigs slot counts field schemes on a field-schemes site: those with a live project that hold the field
    // (each is a row in its delete report, COSMETIC, or MAY_CHANGE when the scheme requires the field on a work type of a
    // project that uses it, and a COSMETIC row in its rename report; a scheme no live project uses is a NONE row there
    // and is not counted); elsewhere the configurations that hide or require it
    const placements = ix.fieldModel === 'fieldSchemes'
      ? ix.fieldSchemesOf(field.id).filter(liveScheme).length
      : new Set(ix.configItemsOf(field.id).map((i) => i.configId)).size;
    // a field whose screens the crawl could not list has no screen rows: the count Jira gave with the field
    // (field/search screensCount) stands in, so the page never says 0 screens for screens it did not read
    const listedScreens = new Set(ix.screenUsesOf(field.id).map((u) => u.screenId)).size;
    const counts = {
      screens: ix.screensReadFor(field.id) ? listedScreens : Math.max(listedScreens, field.screensCount ?? 0),
      fieldConfigs: placements,
      workflowRules: new Set(ix.ruleRefsOf(field.id).map((r) => `${r.workflowId}/${r.transitionId}/${r.ruleKind}/${r.ruleType}`)).size,
      filters: filters.size,
      boards: boards.size,
      requestTypes: snapshot.requestTypes.filter((rt) => requestTypeHasField(rt, field.id)).length,
      automationRules: new Set(ix.automationRefsOf(field.id).map((r) => r.ruleId)).size,
    };
    const dependents = Object.values(counts).reduce((a, b) => a + b, 0);
    return { field, projectReach, counts, dependents };
  });
  return summaries.sort((a, b) => b.dependents - a.dependents || a.field.name.localeCompare(b.field.name));
}

/** The items of one change, one per dependent object (onePerObject merges an object's rows). */
function itemsFor(snapshot: Snapshot, fieldId: string, change: ChangeSpec): ImpactItem[] {
  return onePerObject(rawItemsFor(snapshot, fieldId, change));
}

function rawItemsFor(snapshot: Snapshot, fieldId: string, change: ChangeSpec): ImpactItem[] {
  const ix = buildIndex(snapshot);
  const field = ix.fieldsById.get(fieldId);
  if (!field) throw new Error('FIELD_NOT_FOUND');
  // JQL that reaches the field only through a saved-filter clause follows the row its included filter gets
  const items = changeItems(ix, field, change);
  return [...items, ...inclusionItems(ix, field, items, change)];
}

function changeItems(ix: ReturnType<typeof buildIndex>, field: FieldRec, change: ChangeSpec): ImpactItem[] {
  switch (change.kind) {
    case 'delete':
      return deleteItems(ix, field);
    case 'rename':
      return renameItems(ix, field, change.newName);
    case 'removeFromScreen':
      return removeFromScreenItems(ix, field, change.screenId);
    case 'hide':
      return hideItems(ix, field, change.configId);
    case 'narrowContext':
      return narrowContextItems(ix, field, change.keepProjectIds);
    case 'removeFromFieldScheme':
      return removeFromFieldSchemeItems(ix, field, change.schemeId, change.workTypeIds);
    case 'setRequiredInFieldScheme':
      return setRequiredInFieldSchemeItems(ix, field, change.schemeId, change.required, change.workTypeIds);
  }
}

function groupItems(items: readonly ImpactItem[]): ImpactGroup[] {
  return AREA_ORDER.map((area) => ({ area, title: AREA_TITLES[area], items: items.filter((i) => i.area === area) })).filter((g) => g.items.length > 0);
}

/** The impact of one change to one field. Throws Error('FIELD_NOT_FOUND') when the field is not in the snapshot. */
export function impactOf(snapshot: Snapshot, fieldId: string, change: ChangeSpec): ImpactReport {
  const items = itemsFor(snapshot, fieldId, change);
  const field = snapshot.fields.find((f) => f.id === fieldId);
  const fieldName = field?.name ?? fieldId;
  // work types named, but all the field has in the scheme: a whole removal. The work-type line follows whether some
  // project gets the change on only some of its work types (the change's or the scheme's), whole removal or not
  const scheme = change.kind === 'removeFromFieldScheme' || change.kind === 'setRequiredInFieldScheme' ? change : null;
  const ix = scheme === null ? null : buildIndex(snapshot);
  const wholeScheme = change.kind === 'removeFromFieldScheme' && ix !== null && removesFromWholeScheme(ix, fieldId, change.schemeId, change.workTypeIds);
  // for a required-flag change, only the work types whose flag changes count (a work type already set the asked way is
  // not reached)
  // removeFromScreen: a workflow row that names the work types the field is available on in a project says the
  // work-type mapping was not read (change-screen.ts inWords), and Not covered says so too
  const someWorkTypes = scheme !== null && ix !== null
    ? reachesSomeWorkTypes(ix, fieldId, scheme.schemeId, scheme.workTypeIds, scheme.kind === 'setRequiredInFieldScheme' ? scheme.required : undefined)
    : change.kind === 'removeFromScreen' && items.some((i) => i.area === 'workflows' && i.consequence.includes(WORKFLOW_WORK_TYPES_NOT_READ));
  return {
    fieldId,
    fieldName,
    change,
    asOf: snapshot.asOf,
    totals: totalsOf(items),
    groups: groupItems(items),
    notCovered: notCovered(snapshot, change, items, {
      wholeScheme, someWorkTypes,
      freeText: change.kind === 'delete' && field !== undefined && isFreeTextField(field) && fullTextMayBeIncluded(snapshot),
      freeTextField: change.kind === 'delete' && field !== undefined && isFreeTextField(field),
    }),
    headline: headline(change, fieldName, snapshot, items),
  };
}

/**
 * What the page's change selectors can pick for one field (FIELD_NOT_FOUND when the snapshot lacks it): the projects
 * where the field is available under the snapshot's field model, the screens it sits on, and either the field
 * configurations that reach a project (field-configuration sites) or the field schemes with a live project
 * (field-schemes sites).
 */
export function fieldOptions(snapshot: Snapshot, fieldId: string): FieldOptions {
  const ix = buildIndex(snapshot);
  const field = ix.fieldsById.get(fieldId);
  if (!field) throw new Error('FIELD_NOT_FOUND');
  const projects = ix
    .fieldProjectIds(fieldId)
    .map((id) => ix.projectsById.get(id))
    .filter((p): p is ProjectRec => p !== undefined)
    .map((p) => ({ id: p.id, key: p.key, name: p.name }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const screens = ix
    .screenUsesOf(fieldId)
    .map((u) => ix.screensById.get(u.screenId) ?? { id: u.screenId, name: u.screenId })
    .map((s) => ({ id: s.id, name: s.name }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const items = new Map(ix.configItemsOf(fieldId).map((i) => [i.configId, i]));
  const fieldConfigs = ix.fieldModel === 'fieldSchemes' ? [] : [...ix.fieldConfigsById.values()]
    .filter((c) => ix.configProjectIds(c.id).length > 0)
    .map((c) => ({ id: c.id, name: c.name, isDefault: c.isDefault, isHidden: items.get(c.id)?.isHidden ?? false, isRequired: items.get(c.id)?.isRequired ?? false }))
    .sort((a, b) => Number(b.isRequired || b.isHidden) - Number(a.isRequired || a.isHidden) || a.name.localeCompare(b.name));
  const live = new Set(snapshot.projects.map((p) => p.id));
  const fieldSchemes = ix.fieldModel !== 'fieldSchemes' ? [] : [...ix.fieldSchemesById.values()]
    .filter((s) => s.projectIds.some((p) => live.has(p)))
    .map((s) => {
      const holdsField = s.fieldIds.includes(fieldId);
      const item = holdsField ? (ix.schemeItem(s.id, fieldId) ?? defaultSchemeItem(s.id, fieldId)) : null;
      return {
        id: s.id,
        name: s.name,
        isDefault: s.isDefault,
        projectKeys: ix.projectKeys(s.projectIds.filter((p) => live.has(p))),
        holdsField,
        isRequired: item === null ? null : item.isRequired,
        workTypeIds: item?.workTypeIds ?? [],
        canRemove: item?.canRemove ?? false,
        canChangeRequired: item?.canChangeRequired ?? false,
      };
    })
    .sort((a, b) => Number(b.holdsField) - Number(a.holdsField) || a.name.localeCompare(b.name));
  const workTypes = (snapshot.workTypes ?? []).map((w) => ({ id: w.id, name: w.name })).sort((a, b) => a.name.localeCompare(b.name));
  return { projects, screens, fieldConfigs, fieldModel: ix.fieldModel, fieldSchemes, workTypes };
}
