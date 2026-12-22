// Field: the header, the live value count, the change selector and the impact report for the chosen change.
// The selectors' options (the field's screens, field configurations or field schemes, projects and work types) come
// from field.options. Which changes are offered depends on the site's field model (options.fieldModel):
//   field schemes        -> Delete, Rename, Remove from screen, Remove from field scheme, Make required/optional in field scheme
//   field configurations -> Delete, Rename, Remove from screen, Hide in field configuration, Restrict to projects
//   unknown              -> Delete, Rename, Remove from screen, and a notice that the field model could not be read
// A change Jira or the snapshot rules out is a disabled chip with its reason; the page evaluates the first change that
// applies (never a disabled one), and a locked field with none left gets one notice instead of a report. The rename box
// is debounced (one field.impact call per pause, or on Enter) and refuses the current name and case-only changes. The
// selectors are too (SELECTION_DEBOUNCE_MS): field.impact reads the whole snapshot from storage, so a run of picks in a
// list or a row of work-type ticks asks once, for the last pick; a click on another chip asks at once. While
// a new report loads the report last on screen stays there, dimmed (never an older change's answer a hook still holds,
// and never a report the page had stopped showing: an empty or refused name, or a failed change, leaves nothing to keep).
// A failed call (the report, the options, the value count, the live count of issues without a value) has a Try again
// button, and clicking the chip of a change whose report or live count failed asks for it again. A count that answered
// with no number and a note that ends "Try again in a moment." (Jira rate-limited it or answered 5xx) has one too. A
// change the resolver refuses (BAD_REQUEST: it changes nothing, or Jira does not allow it) is an info notice with the
// resolver's reason and no Try again, since asking again gives the same answer.
// Changes that would change nothing are not offered: Hide never opens on (or lets you pick) a field configuration that
// already hides the field, or one that no project the field reaches uses (field.options unreachedConfigIds, known when
// the snapshot holds every context of the field), and Restrict to projects with every project kept, on a field with no
// global context, says it changes nothing instead of asking. Hide with no configuration to pick and Restrict with no
// project are disabled chips. A field whose contexts also list projects the snapshot lacks (unlistedContextProjectIds:
// archived, deleted, or not browsable by the app) loses the field there even when every listed project is kept: the page
// says so, sends that change, and the lede's count names how many of its projects the app cannot see.
// A live count (Issues with a value, Issues without a value right now) is shown with its scope: Jira counts only the
// issues the app can browse (VALUE_COUNT_SCOPE), so a low number or 0 is never shown as if it were every issue.
// When the snapshot does not hold every context of the field (field.options contextsKnown false), the projects listed
// may miss some: the page then never claims the field reaches no project, or that keeping every listed one changes
// nothing; it says the contexts could not all be read. The kept projects are named the way other key lists are: the
// first keys and "and N more projects", with every key in a title.
// The requirement chip's direction comes from the scheme-wide setting and the per-work-type flags (workTypeRequiredByScheme),
// read as the engine reads them: required on every work type the scheme holds the field for -> Make optional; some
// required, some not -> both directions, each limited to the work types it flips (a scheme that holds the field only for
// work types its projects do not use is read over those work types, and offers no tick). Work-type ticks belong to one change and
// are cleared when the chip, the scheme or the direction changes; ticking every offered work type is the same change as
// ticking none and is sent as that. Long project-key lists (the lede, the snapshot card, the scheme selector) show the
// first keys and "and N more projects", with every key in a title. A "Make required" report's data row shows the live
// count of issues without a value (field.valueCount with requiredIn; the resolver rebuilds the engine's JQL).
// The field's own row of the field list (lock state, type, reach, dependent counts) comes with field.options
// (FieldOptionsAnswer.summary): the page never asks for the whole field list, which on a large site takes several
// fields.list calls that each read every array of the list again. Whether Delete and Rename apply (the field's lock) is
// known only once field.options answers, so until then no change is evaluated and no chip is active: the page says it
// is reading the field instead of showing Delete as the change. When field.options cannot be read the Delete report is
// asked for anyway. A field the snapshot does not hold (FIELD_NOT_FOUND: deleted in Jira, or created after the last
// crawl, and opened from a list read before) gets one info notice, no active chip and no report: asking again gives the
// same answer until a new crawl, so there is no Try again (as for BAD_REQUEST).
// The field's description comes from field.options, which reads it live from Jira (the app stores none); when that
// read fails, the card shows no Description row and nothing else changes.
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { AnswerOf, FieldOptions, FieldSummary } from '../../../src/api';
import type { FieldModel } from '../../../src/impact/field-model';
import type { ChangeSpec, ImpactItem, ImpactReport } from '../../../src/impact/types';
import type { FieldOptionsAnswer, RequiredInScope, UnpackedImpactReport, ValueCountPayload } from '../../../src/resolver-deps';
import { BAD_REQUEST, FIELD_NAME_MAX, LOCKED_CONTEXT_REFUSAL, LOCKED_FIELD_REFUSAL, VALUE_COUNT_SCOPE, renameRefusal, valueCountNoteAsksRetry } from '../../../src/resolver-deps';
import { EffectBadge, Empty, ErrorNotice, LinkButton, Loading, NotCoveredList, Notice, Prose, RuleTag } from '../components';
import {
  EFFECTS, EFFECT_CLASS, EFFECT_LABEL, KINDS_BY_MODEL, andList, changeLabel, changeLabelFull, companyManagedReachLabel, countText, countsSummary, fieldTypeLabel, formatDateTime, kindLabel, keysColumnClass,
  idleSchemesPhrase, idleSchemeUseNote, keptLine, ownSchemeWords, unplacedFieldNote, UNPLACED_MORE_NOTE, lastUsedPhrase, linkTooLong, noLinkReason, openableUrl, noProjectText, noSchemeReason, plural, projectKeysText, reachCountLabel, reachLabel, readableDates, schemesUnreadReachLabel, reportTiles, requirementDirections, trimmedNotice, requirementSplit, schemeBlock,
  rowKeysText, schemeChangeSentence, schemeCoversEveryProject, sortWorkTypeIds, schemeHoldDetail, schemeOptionLabel, schemeState, searchOfLink, siteUrl, withWorkTypeNames, workTypeListText,
} from '../format';
import type { SchemeKind, SchemeOption, WorkTypeFlags } from '../format';
import { useAnswer, useDebounced, useSettledKey } from '../hooks';
import type { Load } from '../hooks';
import type { Transport } from '../transport';

type Kind = ChangeSpec['kind'];

/** How long the rename box waits after the last keystroke before it asks for the impact. */
export const RENAME_DEBOUNCE_MS = 400;

/**
 * How long a pick in a selector (screen, field configuration, projects, field scheme, direction, work types) waits for
 * the next pick before the impact is asked for. field.impact reads the whole snapshot from storage, and Forge allows an
 * installation a fixed number of storage reads a minute, so arrow keys moving through a list send one call, not one per
 * step. A click on another chip is asked for at once.
 */
export const SELECTION_DEBOUNCE_MS = 350;

/** The Remove from screen chip's title while field.options has not answered (not listed with the blocked chips: it is not a refusal). */
const SCREENS_LOADING = 'Reading the field’s screens…';

/** The info notice for a field the latest snapshot does not hold (field.options or field.impact answered FIELD_NOT_FOUND). */
export const FIELD_NOT_IN_SNAPSHOT =
  'This field is not in the latest snapshot. It may have been deleted in Jira, or created after the last crawl. Go back to All fields to see the fields the snapshot holds.';
/** The title of every change chip of a field the latest snapshot does not hold. */
const NOT_IN_SNAPSHOT_CHIP = 'The field is not in the latest snapshot.';

/** Why Hide in field configuration is disabled when field.options lists no field configuration. */
const NO_CONFIG_REASON = 'The snapshot lists no field configuration that a project uses (the field configurations stage may not have completed).';
/** Why Hide in field configuration is disabled when every listed configuration hides the field already. */
const ALL_CONFIGS_HIDE_REASON = 'Every field configuration that a project uses already hides the field, so there is nothing to hide.';
/** Why Hide in field configuration is disabled when no listed configuration is used by a project the field reaches. */
export const NO_REACHED_CONFIG_REASON = 'No project that uses a field configuration has this field (its contexts do not reach them), so hiding it changes nothing.';
/** Why Hide is disabled when each listed configuration either hides the field already or is used only by projects without it. */
export const NOTHING_TO_HIDE_REASON = 'Each field configuration that a project uses either hides the field already or is used only by projects the field does not reach, so hiding it changes nothing.';
/**
 * Said after "Nothing selected" under the Restrict to projects selector. Jira cannot narrow a context to no project: a
 * context left with no project applies to every project (POST /field/{fieldId}/context/{contextId}/project/remove), so
 * the outcome judged here is reached by deleting the field's contexts.
 */
export const KEEP_NONE_NOTE = "In Jira that means deleting the field's contexts: a context left with no project applies to every project.";

/** The title of a configuration option that no project with the field uses. */
export const CONFIG_UNREACHED_TITLE = 'No project that uses this configuration has the field, so hiding it here changes nothing.';
/** Why Restrict to projects is disabled when no context of the field reaches a project. */
const NO_PROJECT_REASON = 'No context of this field reaches a project in the snapshot, so there is nothing to restrict.';
/** Why Restrict to projects is disabled when the snapshot lists no project for the field and does not hold all its contexts. */
export const CONTEXTS_UNREAD_REASON = 'The last crawl could not read all of this field’s contexts, so the projects it reaches are not known. Run a new crawl.';
/** Under the project selector when the snapshot does not hold all the field's contexts. */
export const CONTEXTS_PARTLY_READ_NOTE = 'The last crawl could not read all of this field’s contexts, so this list may miss projects that have the field.';

/** Under the project selector when the field's contexts also list projects the snapshot lacks. */
export function unlistedProjectsNote(n: number): string {
  return `Its contexts also list ${plural(n, 'project')} the app cannot see (archived, deleted, or not browsable by the app); restricting to the projects listed here removes the field from ${n === 1 ? 'that one' : 'those'}.`;
}

/** Why Restrict to projects is disabled when the field's contexts list only projects the snapshot lacks. */
export function onlyUnlistedReason(n: number): string {
  return `The field's contexts list only ${plural(n, 'project')} the app cannot see (archived, deleted, or not browsable by the app), so there is no project to pick.`;
}

/** Fills the parts of a field.options answer an older resolver may leave out, so the page never reads undefined. */
function normaliseOptions(
  v: FieldOptions | null,
): (FieldOptions &
  Partial<Pick<FieldOptionsAnswer, 'workTypesByScheme' | 'liveDescription' | 'availabilityUnplaced' | 'globalContextTeamManaged'>> &
  Pick<FieldOptionsAnswer, 'workTypeRequiredByScheme' | 'liveProjectCount' | 'liveProjectKeys' | 'hasGlobalContext' | 'contextsKnown' | 'unlistedContextProjectIds' | 'unreachedConfigIds' | 'idleSchemes' | 'schemesUnread'> &
  { outsideSchemeProjectKeys: string[] }) | null {
  if (!v) return null;
  const o = v as FieldOptions & Partial<FieldOptionsAnswer>;
  return {
    ...o,
    projects: o.projects ?? [],
    screens: o.screens ?? [],
    fieldConfigs: o.fieldConfigs ?? [],
    fieldModel: o.fieldModel ?? 'unknown',
    fieldSchemes: o.fieldSchemes ?? [],
    workTypes: o.workTypes ?? [],
    workTypeRequiredByScheme: o.workTypeRequiredByScheme ?? {},
    liveProjectCount: o.liveProjectCount ?? null,
    liveProjectKeys: o.liveProjectKeys ?? null,
    hasGlobalContext: o.hasGlobalContext ?? null,
    contextsKnown: o.contextsKnown ?? null,
    unlistedContextProjectIds: o.unlistedContextProjectIds ?? [],
    unreachedConfigIds: o.unreachedConfigIds ?? null,
    idleSchemes: o.idleSchemes ?? [],
    schemesUnread: o.schemesUnread ?? false,
    outsideSchemeProjectKeys: o.outsideSchemeProjectKeys ?? [],
  };
}

/** The data row's JQL of a "Make required" report: the issues without a value that the page counts live. */
function emptyValuesRowJql(report: ImpactReport): string | null {
  for (const g of report.groups) {
    if (g.area !== 'data') continue;
    for (const it of g.items) if (it.effect === 'MAY_CHANGE' && it.evidence !== null && / is EMPTY$/.test(it.evidence)) return it.evidence;
  }
  return null;
}

/**
 * `fieldName` is the name the Fields page showed for the field (the route carries it), so the title is the field's name
 * from the first frame instead of its id until field.options answers; the snapshot's name replaces it once it is read.
 */
export function FieldPage({ transport, fieldId, fieldName, baseUrl, siteReading = false, onBack }: {
  transport: Transport;
  fieldId: string;
  fieldName?: string;
  baseUrl: string | null;
  /** the site URL is still being asked for (so a disabled Open says it is being read, not that it could not be) */
  siteReading?: boolean;
  onBack: () => void;
}) {
  const count = useAnswer(transport, 'field.valueCount', { fieldId }, `count:${fieldId}`);
  const options = useAnswer(transport, 'field.options', { fieldId }, `options:${fieldId}`);
  /**
   * the field's own row of the field list, from the last field.options answer (kept while a Try again runs or fails);
   * null until it answers, or when the answer has none
   */
  const optionsSummary = (options.load.value as (FieldOptions & Partial<FieldOptionsAnswer>) | null)?.summary;
  const fieldSummary: FieldSummary | null = optionsSummary?.field.id === fieldId ? optionsSummary : null;
  /** the latest snapshot does not hold the field: no change applies, and asking again gives the same answer until a new crawl */
  const notInSnapshot = options.load.state === 'error' && options.load.error.code === 'FIELD_NOT_FOUND';
  // the Delete report is asked for once field.options says the field is not locked (Jira forbids deleting a locked one);
  // when the options cannot be read, it is asked for anyway; never for a field the snapshot does not hold
  const fieldSettled = options.load.value !== null || options.load.state === 'error';
  const baselineKey = `impact:${fieldId}:delete`;
  const baseline = useAnswer(transport, 'field.impact', { fieldId, change: { kind: 'delete' } }, baselineKey, fieldSettled && !notInSnapshot && fieldSummary?.field.isLocked !== true);

  const [kind, setKind] = useState<Kind>('delete');
  const [newName, setNewName] = useState('');
  const [settledName, flushName] = useDebounced(newName, RENAME_DEBOUNCE_MS);
  const [screenId, setScreenId] = useState('');
  const [configId, setConfigId] = useState('');
  const [keepProjectIds, setKeepProjectIds] = useState<string[]>([]);
  const [schemeId, setSchemeId] = useState('');
  const [workTypeIds, setWorkTypeIds] = useState<string[]>([]);
  /** the picked direction of "Make required/optional", used when the scheme holds the field required for some work types and optional for others */
  const [direction, setDirection] = useState<'required' | 'optional'>('required');

  const summary = fieldSummary;
  const baseReport: ImpactReport | null = baseline.load.state === 'ok' ? baseline.load.value : null;

  const opts = useMemo(() => normaliseOptions(options.load.state === 'ok' ? options.load.value : null), [options.load]);
  /** how many team-managed projects the reach of a global-context field holds, when that reach leaves one out (the lede) */
  const globalTeamManaged = opts?.globalContextTeamManaged;
  /**
   * the field's description as Jira holds it now (field.options reads it live; the app stores none): undefined while
   * the options load, or when the read failed, and then no Description row is shown
   */
  const liveDescription: string | null | undefined = opts?.liveDescription;
  const model: FieldModel | null = opts ? opts.fieldModel : null;
  // a field-schemes site whose field schemes the crawl could not read: field.options names the model 'unknown' and says
  // so in the same answer (schemesUnread), so the lede and the notice never show the contexts' reach (which decides
  // nothing there) while a second read is pending or after it failed, and the page spends no extra call on it
  const schemesUnread = model === 'unknown' && opts?.schemesUnread === true;
  const screens = useMemo(() => opts?.screens ?? [], [opts]);
  const configs = useMemo(() => opts?.fieldConfigs ?? [], [opts]);
  const projects = useMemo(() => opts?.projects ?? [], [opts]);
  const schemes = useMemo(() => opts?.fieldSchemes ?? [], [opts]);
  const workTypes = useMemo(() => opts?.workTypes ?? [], [opts]);
  const names = useMemo(
    () => ({
      screens: new Map(screens.map((s) => [s.id, s.name])),
      configs: new Map(configs.map((c) => [c.id, c.name])),
      projects: new Map(projects.map((p) => [p.id, p.key])),
      schemes: new Map(schemes.map((s) => [s.id, s.name])),
      workTypes: new Map(workTypes.map((w) => [w.id, w.name])),
    }),
    [screens, configs, projects, schemes, workTypes],
  );

  const offered: readonly Kind[] = KINDS_BY_MODEL[model ?? 'unknown'];
  const effectiveScreenId = screenId || screens[0]?.id || '';
  /** the field configurations no project the field reaches uses (hiding it there changes nothing); empty when not known */
  const unreachedConfigs = new Set(opts?.unreachedConfigIds ?? []);
  /**
   * the field configurations Hide can take: those that do not hide the field already (hiding it there again changes
   * nothing) and that a project the field reaches uses
   */
  const hideable = configs.filter((c) => !c.isHidden && !unreachedConfigs.has(c.id));
  const effectiveConfigId = (hideable.some((c) => c.id === configId) ? configId : '') || hideable[0]?.id || '';
  /**
   * project ids the field's contexts list that the snapshot lacks (archived, deleted, or not browsable by the app): the
   * selector cannot list them, and restricting the contexts removes the field from them
   */
  const unlisted = opts?.unlistedContextProjectIds ?? [];
  /** the kept projects, limited to those the selector lists */
  const keptIds = keepProjectIds.filter((id) => projects.some((p) => p.id === id));
  /** the kept projects' keys, shortened as every other key list on the page (the full list goes in a title) */
  const keptKeys = projectKeysText(keptIds.map((id) => names.projects.get(id) ?? id));
  /**
   * the snapshot does not hold every context of the field and none it holds is global: the projects listed may miss
   * some the field reaches, so neither "no project" nor "every project kept" can be said (the resolver judges the change)
   */
  const contextsUnread = opts?.contextsKnown === false && opts.hasGlobalContext !== true;
  /**
   * every project the field reaches is kept and no context of it is global: the contexts stay as they are, so there is
   * no change to evaluate (the resolver refuses it too). With a global context it is a change: the context then covers
   * only the projects listed, not a project created later. Only said when the snapshot holds every context of the field.
   */
  const narrowKeepsAll =
    projects.length > 0 && projects.every((p) => keptIds.includes(p.id)) && opts?.hasGlobalContext === false && opts.contextsKnown !== false && unlisted.length === 0;

  /** The scheme the selector shows for a field-scheme change: the picked one if it can take the change, else the first that can. */
  const schemeFor = (k: SchemeKind): SchemeOption | null => {
    const picked = schemes.find((s) => s.id === schemeId);
    if (picked && schemeBlock(picked, k) === null) return picked;
    return schemes.find((s) => schemeBlock(s, k) === null) ?? null;
  };
  const removeScheme = schemeFor('removeFromFieldScheme');
  const requiredScheme = schemeFor('setRequiredInFieldScheme');
  const locked = summary?.field.isLocked === true;
  /**
   * Jira's refusal of a change to a field it locks: delete and rename, and, on a field-configuration site, restricting
   * the field to projects (a change to its contexts). Jira lets an admin change no part of a locked field's configuration
   * (support.atlassian.com, "What are locked fields?"); the resolver refuses the same (checkChangeAgainst).
   */
  const lockRefusal = (k: Kind): string | null =>
    !locked ? null : k === 'delete' || k === 'rename' ? LOCKED_FIELD_REFUSAL : k === 'narrowContext' ? LOCKED_CONTEXT_REFUSAL : null;
  /** What the lock rules out, as the page says it: the contexts too when this site's changes include restricting to projects. */
  const lockedWhat = `Jira locks this field, so it cannot be deleted or renamed${offered.includes('narrowContext') ? ', and its contexts cannot be changed' : ''}.`;
  const flagsOf = (s: SchemeOption): WorkTypeFlags => opts?.workTypeRequiredByScheme[s.id] ?? [];

  /** Work types a scheme holds the field for: its projects' work types (all of the site's when unknown), within the field's own restriction, sorted by name as the report says them. */
  const offeredWorkTypes = (s: SchemeOption): { ids: string[]; known: boolean } => {
    const byScheme = opts?.workTypesByScheme?.[s.id];
    let ids = byScheme ?? workTypes.map((w) => w.id);
    if (s.workTypeIds.length > 0) ids = ids.filter((id) => s.workTypeIds.includes(id));
    return { ids: sortWorkTypeIds(ids, names.workTypes), known: byScheme !== undefined };
  };
  /**
   * The work types whose requirement decides which way the change goes: those offered, or, when the scheme holds the
   * field only for work types none of its projects use (Epic fields in a service desk's scheme), those it holds the
   * field for. The resolver reads the same item, so the page never offers a direction it refuses as changing nothing.
   */
  const requirementTypes = (s: SchemeOption): readonly string[] => {
    const offered = offeredWorkTypes(s).ids;
    return offered.length > 0 ? offered : sortWorkTypeIds(s.workTypeIds, names.workTypes);
  };
  // which way the requirement change goes, from the scheme-wide setting and the per-work-type flags (as the engine reads them)
  const split = requiredScheme ? requirementSplit(requiredScheme, flagsOf(requiredScheme), requirementTypes(requiredScheme)) : { required: [], optional: [] };
  const directions: readonly ('required' | 'optional')[] = requiredScheme ? requirementDirections(requiredScheme, split) : ['required'];
  const mixed = directions.length > 1;
  /** making it required, unless the field is already required on every work type the scheme holds it for */
  const makeRequired = (directions.includes(direction) ? direction : directions[0]) === 'required';

  /** Why a chip is disabled, or null when its change can be evaluated. */
  function chipBlock(k: Kind): string | null {
    if (notInSnapshot) return NOT_IN_SNAPSHOT_CHIP;
    const lockBlock = lockRefusal(k);
    if (lockBlock !== null) return lockBlock;
    if (k === 'removeFromScreen' && opts && screens.length === 0) return 'The field sits on no screen in the snapshot.';
    // the options call failed: there is no screen to pick, so the change cannot be judged
    if (k === 'removeFromScreen' && !opts && options.load.state === 'error') return 'The field’s screens could not be read.';
    // the options have not answered: whether the field sits on any screen is not known yet, so the chip is not offered
    // (on a locked field it would otherwise be the only change left, pressed, and then vanish when the field is on no screen)
    if (k === 'removeFromScreen' && !opts) return SCREENS_LOADING;
    if (k === 'removeFromFieldScheme' && !removeScheme) return noSchemeReason(schemes, k, opts?.idleSchemes);
    if (k === 'setRequiredInFieldScheme' && !requiredScheme) return noSchemeReason(schemes, k, opts?.idleSchemes);
    if (k === 'hide' && opts && configs.length === 0) return NO_CONFIG_REASON;
    if (k === 'hide' && opts && hideable.length === 0) {
      const hidden = configs.filter((c) => c.isHidden).length;
      return hidden === configs.length ? ALL_CONFIGS_HIDE_REASON : hidden === 0 ? NO_REACHED_CONFIG_REASON : NOTHING_TO_HIDE_REASON;
    }
    if (k === 'narrowContext' && opts && projects.length === 0) return contextsUnread ? CONTEXTS_UNREAD_REASON : unlisted.length > 0 ? onlyUnlistedReason(unlisted.length) : NO_PROJECT_REASON;
    return null;
  }

  const available: readonly Kind[] = offered.filter((k) => chipBlock(k) === null);
  /** field.options has not answered: whether the field is locked (so whether Delete and Rename apply) is not known yet */
  const readingField = !fieldSettled;
  /** the picked change when it applies, else the first that does; null when none does, or while the field is being read */
  const effectiveKind: Kind | null = readingField ? null : available.includes(kind) ? kind : (available[0] ?? null);
  const activeScheme = effectiveKind === 'removeFromFieldScheme' ? removeScheme : effectiveKind === 'setRequiredInFieldScheme' ? requiredScheme : null;

  /**
   * Work types the selector offers for the active scheme. For a requirement change on a scheme that requires the field
   * for some work types and not others, only those the change flips: the optional ones when making it required.
   */
  const schemeWorkTypes = ((): { ids: string[]; known: boolean } => {
    if (!activeScheme) return { ids: [], known: true };
    const offered = offeredWorkTypes(activeScheme);
    // no work type of the field here is one the scheme's projects use: none can be ticked (the resolver refuses them),
    // and the change is the whole scheme's, which flips exactly the work types the direction chip names
    if (offered.ids.length === 0) return offered;
    if (effectiveKind === 'setRequiredInFieldScheme' && mixed) return { ids: makeRequired ? split.optional : split.required, known: offered.known };
    return offered;
  })();
  // in the selector's (sorted) order, never the order they were ticked, so the change and its key are the same either way
  const pickedWorkTypes = schemeWorkTypes.ids.filter((id) => workTypeIds.includes(id));
  /**
   * every work type the selector offers is ticked: the same change as none ticked (the legend says so), so it is sent
   * as that, and the report, the Evaluating line and the live count are the whole-scheme ones, never "some work types"
   */
  const allTicked = schemeWorkTypes.ids.length > 0 && schemeWorkTypes.ids.every((id) => pickedWorkTypes.includes(id));
  const namedWorkTypes = allTicked ? [] : pickedWorkTypes;
  /** the work types the change names: the ticked ones; on a mixed scheme with none (or all) ticked, every work type the change flips */
  const changeWorkTypes = namedWorkTypes.length > 0 ? namedWorkTypes : effectiveKind === 'setRequiredInFieldScheme' && mixed ? schemeWorkTypes.ids : [];

  const field = summary?.field ?? (baseReport ? { id: baseReport.fieldId, name: baseReport.fieldName } : null);
  /** why the typed name is not evaluated (the current name, or only its letter case), shown next to the box at once */
  const typedRefusal = field && newName.trim() ? renameRefusal(field.name, newName) : null;
  /** the name is still being typed: the report on screen is for an earlier name */
  const namePending = newName.trim() !== settledName.trim();

  const change: ChangeSpec | null = (() => {
    const wt = changeWorkTypes.length > 0 ? { workTypeIds: changeWorkTypes } : {};
    switch (effectiveKind) {
      case null:
        return null;
      case 'delete':
        return { kind: 'delete' };
      case 'rename': {
        const name = settledName.trim();
        if (!name || typedRefusal || (field && renameRefusal(field.name, name))) return null;
        return { kind: 'rename', newName: name };
      }
      case 'removeFromScreen':
        return effectiveScreenId ? { kind: 'removeFromScreen', screenId: effectiveScreenId } : null;
      case 'hide':
        return effectiveConfigId ? { kind: 'hide', configId: effectiveConfigId } : null;
      case 'narrowContext':
        return projects.length > 0 && !narrowKeepsAll ? { kind: 'narrowContext', keepProjectIds: keptIds } : null;
      case 'removeFromFieldScheme':
        return removeScheme ? { kind: 'removeFromFieldScheme', schemeId: removeScheme.id, ...wt } : null;
      case 'setRequiredInFieldScheme':
        return requiredScheme ? { kind: 'setRequiredInFieldScheme', schemeId: requiredScheme.id, required: makeRequired, ...wt } : null;
    }
  })();

  /**
   * The change the report is asked for: the picked one once the selectors have stopped changing for
   * SELECTION_DEBOUNCE_MS. A new chip, a rename (its box waits already) and no change at all are taken at once.
   */
  const changeKey = JSON.stringify(change);
  const changeGroup = change === null ? 'none' : change.kind === 'rename' || change.kind === 'delete' ? changeKey : change.kind;
  const askedKey = useSettledKey(changeKey, changeGroup, SELECTION_DEBOUNCE_MS);
  const asked: ChangeSpec | null = askedKey === changeKey ? change : (JSON.parse(askedKey) as ChangeSpec | null);
  /** a selector changed and the report on screen is for the pick before it */
  const selectionPending = askedKey !== changeKey;
  const isBaseline = asked?.kind === 'delete';
  const otherKey = `impact:${fieldId}:${askedKey}`;
  const other = useAnswer(transport, 'field.impact', { fieldId, change: asked ?? { kind: 'delete' } }, otherKey, asked !== null && !isBaseline);
  const reportHook = isBaseline ? baseline : other;
  const reportLoad = reportHook.load;
  /**
   * The report of the change now picked, once it has answered. Delete has its own hook and every other change shares
   * one, so a hook's value can be the answer to an older change (the one before Delete); it counts only when it answered
   * this change's key.
   */
  const current: ImpactReport | null =
    asked !== null && reportLoad.state === 'ok' && reportHook.valueKey === (isBaseline ? baselineKey : otherKey) && reportLoad.value.fieldId === fieldId ? reportLoad.value : null;
  /** the key the picked change's report is asked under */
  const wantedKey = isBaseline ? baselineKey : otherKey;
  /**
   * the picked change's report failed: the hook's error is this key's (right after a change, it can still be the last
   * key's), and no newer pick is waiting to be asked for
   */
  const failed = asked !== null && !selectionPending && reportLoad.state === 'error' && reportHook.loadKey === wantedKey;
  /**
   * The report the page showed in its last committed render, or null when it showed none. While a new report loads,
   * that one stays on screen, dimmed. It is recorded after each render, so a report the page stopped showing (Rename
   * with an empty or refused name, a failed change) is never brought back under a later change.
   */
  const lastShown = useRef<ImpactReport | null>(null);
  /** the picked change's report is on its way (not failed), or waits for the selectors to settle */
  const pending = change !== null && (current === null || selectionPending) && !failed;
  const report: ImpactReport | null = current ?? (pending && lastShown.current?.fieldId === fieldId ? lastShown.current : null);
  useEffect(() => {
    lastShown.current = report;
  });
  const stale = report !== null && (current === null || selectionPending || (effectiveKind === 'rename' && namePending));

  // "Make required": the live count of the issues without a value, for the report's data row (the engine's own JQL,
  // rebuilt by the resolver from the field, the scheme and the work types; the page never sends JQL)
  const requiredIn: RequiredInScope | null =
    asked?.kind === 'setRequiredInFieldScheme' && asked.required ? { schemeId: asked.schemeId, ...(asked.workTypeIds ? { workTypeIds: asked.workTypeIds } : {}) } : null;
  const rowJql = report && !stale && requiredIn ? emptyValuesRowJql(report) : null;
  const emptyPayload: ValueCountPayload = requiredIn ? { fieldId, requiredIn } : { fieldId };
  const emptyCount = useAnswer(transport, 'field.valueCount', emptyPayload, `empty:${fieldId}:${JSON.stringify(requiredIn)}`, rowJql !== null);
  const liveCount = rowJql !== null ? { jql: rowJql, load: emptyCount.load, onRetry: emptyCount.reload } : null;

  const fieldPath = field ? `/secure/admin/ConfigureCustomField!default.jspa?customFieldId=${field.id.replace('customfield_', '')}` : null;
  const fieldLink = siteUrl(baseUrl, fieldPath);

  const holding = schemes.filter((s) => s.holdsField);
  /**
   * the projects where Jira lists the field although their field scheme does not hold it (some product fields): the
   * engine's project list includes them, but no field scheme grants them, so the lede names them apart
   */
  const outsideKeys = [...(opts?.outsideSchemeProjectKeys ?? [])].sort();
  const outsideSet = new Set(outsideKeys);
  /** a field in no field scheme a project uses whose availability outside the field schemes is open: where it is available is not known */
  const unplaced = opts?.availabilityUnplaced ?? null;
  /** what is known of such a field: with projects the crawl named outside their scheme (it names 5 per field), that Jira lists more */
  const unplacedNoteOf = (state: NonNullable<typeof unplaced>): string => (outsideKeys.length > 0 ? UNPLACED_MORE_NOTE : unplacedFieldNote(state));
  // the engine's model-aware project list: on a field-schemes site the projects whose scheme holds the field for a work
  // type they use (and those where Jira lists it outside their scheme, said apart: outsideKeys)
  const availableKeys = projects.map((p) => p.key).filter((k) => !outsideSet.has(k)).sort();
  /**
   * the holding schemes that make the field available somewhere: those with a project in that list. A scheme can hold the
   * field only for work types its projects do not use (Epic Name in a service desk's scheme), and then grants nothing.
   */
  const availableSet = new Set(availableKeys);
  const granting = holding.filter((s) => s.projectKeys.some((k) => availableSet.has(k)));
  /** the schemes that hold the field and that no listed project uses (the Field schemes row lists them after the others) */
  const idleSchemes = opts?.idleSchemes ?? [];
  /** every scheme holding the field makes it available somewhere: the lede says "available in X through N field schemes" */
  const grantsThroughAll = granting.length === holding.length && idleSchemes.length === 0;
  /** the projects the field is available in, shortened: "all projects" when the engine's reach says every project (as the Fields page) */
  const availableText = projectKeysText(availableKeys, (summary?.projectReach ?? 0) < 0 && outsideKeys.length === 0 && availableKeys.length > 1);
  const outsideText = projectKeysText(outsideKeys);
  /** the lede's words for the projects where Jira lists the field outside their field scheme */
  const outsidePhrase = `${outsideText.text} outside ${ownSchemeWords(outsideKeys.length)} (Jira makes some product fields available outside field schemes)`;
  const liveProjectCount = opts?.liveProjectCount ?? null;
  /** a scheme's projects, shortened the same way ("all projects" when every live project uses it) */
  const schemeKeysText = (s: SchemeOption) => projectKeysText(s.projectKeys, schemeCoversEveryProject(s, liveProjectCount));

  const chipLabel = (k: Kind): string => kindLabel(k, makeRequired);
  /** every chip's state is known: the options answered (or failed), so no chip can still become disabled */
  const chipsSettled = opts !== null || options.load.state === 'error';
  /** said only once every chip's state is known: before that, a change named here could still turn out not to apply */
  const lockedNote = locked && chipsSettled && available.length > 0
    ? `${lockedWhat} ${andList(available.map(chipLabel))} still ${available.length === 1 ? 'applies' : 'apply'}.`
    : null;

  function pickScheme(id: string) {
    setSchemeId(id);
    setWorkTypeIds([]);
    setDirection('required');
  }

  /**
   * A new change starts with no work type ticked: ticks made for one change never carry over to another. Clicking the
   * chip of a change whose report failed asks for it again: Delete keeps one key for the whole visit, and the active
   * chip's key does not change, so neither would be asked for otherwise. The same holds for the live count of issues
   * without a value under an active "Make required" chip: clicking the chip again asks for a count that failed.
   */
  function pickKind(k: Kind) {
    if (k !== effectiveKind) setWorkTypeIds([]);
    setKind(k);
    if (k === 'delete' && baseline.load.state === 'error' && baseline.loadKey === baselineKey) baseline.reload();
    else if (k !== 'delete' && k === effectiveKind && failed) other.reload();
    else if (k === effectiveKind && liveCount !== null && liveCountRetryable(liveCount.load, liveCount.jql)) emptyCount.reload();
  }

  function pickDirection(d: 'required' | 'optional') {
    if (d !== (makeRequired ? 'required' : 'optional')) setWorkTypeIds([]);
    setDirection(d);
  }

  function toggleWorkType(id: string) {
    setWorkTypeIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  const schemeKind: SchemeKind | null = effectiveKind === 'removeFromFieldScheme' || effectiveKind === 'setRequiredInFieldScheme' ? effectiveKind : null;
  // a field the snapshot does not hold has one notice, not a reason per chip
  const blockedChips = notInSnapshot ? [] : offered.map((k) => ({ k, block: chipBlock(k) })).filter((c) => c.block !== null && c.block !== SCREENS_LOADING && lockRefusal(c.k) === null);
  /**
   * What the section says while it cannot yet show a change: field.options (the lock and the change options) has not
   * answered. Without it the section would be disabled chips with no text, their reasons only in hover titles.
   */
  const readingLine = readingField ? 'Reading the field…' : null;
  const readingLineId = useId();

  return (
    <div>
      <button type="button" className="btn btn--subtle" onClick={onBack}>
        ← All fields
      </button>

      {/* shown whenever field.options failed, also once the Delete report has supplied the name: the type, reach, last
          use, lock state and the change options come only from it, and Try again is the way to read them. A field the
          snapshot does not hold is an info notice with no Try again: asking again gives the same answer until a new crawl */}
      {notInSnapshot ? (
        <Notice kind="info">{FIELD_NOT_IN_SNAPSHOT}</Notice>
      ) : options.load.state === 'error' ? (
        <ErrorNotice error={options.load.error} title={field ? 'Could not read the field’s details' : 'Could not read the field'} onRetry={options.reload} />
      ) : null}

      <h1 className="page-title">{field?.name ?? fieldName ?? (fieldSettled ? fieldId : 'Loading field…')}</h1>
      <p className="page-lede">
        <span className="mono">{fieldId}</span>
        {summary ? (
          <>
            {' · '}
            {fieldTypeLabel(summary.field)}
            {summary.field.isLocked ? ' · locked by Jira' : ''}
            {' · '}
            {model === 'fieldSchemes' ? (
              holding.length === 0 && unplaced !== null && outsideKeys.length > 0
                ? // Jira lists it outside field schemes in more projects than the crawl named: the named ones, then the rest is open
                  (
                    <>
                      {'in no field scheme a project uses; available in '}
                      <span title={outsideText.full ?? undefined}>{outsidePhrase}</span>
                      {`; ${UNPLACED_MORE_NOTE}`}
                    </>
                  )
                : holding.length === 0 && unplaced !== null
                ? // no field scheme a project uses holds it, and whether Jira makes it available anyway is open
                  `in no field scheme a project uses; ${unplacedFieldNote(unplaced)}`
                : holding.length === 0 && outsideKeys.length > 0
                ? (
                  <>
                    {'in no field scheme a project uses; available in '}
                    <span title={outsideText.full ?? undefined}>{outsidePhrase}</span>
                  </>
                )
                : holding.length === 0
                ? // a scheme no listed project uses can still hold it (one only a project the app cannot see uses, or none)
                  (idleSchemesPhrase(idleSchemes) ?? 'in no field scheme, so available in no project')
                : (
                  // "held by N" counts every scheme the Field schemes row lists, those no listed project uses too; with
                  // no listed project granting it, a scheme a project the app cannot see uses makes it "no project the app can see"
                  <>
                    {grantsThroughAll ? 'available in ' : `held by ${plural(holding.length + idleSchemes.length, 'field scheme')}; available in `}
                    {availableText.text === '' && outsideKeys.length > 0 ? null : (
                      <span title={availableText.full ?? undefined}>{availableText.text || noProjectText(idleSchemes)}</span>
                    )}
                    {grantsThroughAll && availableText.text !== '' ? ` through ${plural(holding.length, 'field scheme')}` : ''}
                    {outsideKeys.length > 0 ? (
                      <>
                        {availableText.text === '' ? 'only ' : ', and in '}
                        <span title={outsideText.full ?? undefined}>{outsidePhrase}</span>
                      </>
                    ) : null}
                  </>
                )
            ) : schemesUnread ? (
              schemesUnreadReachLabel(summary.projectReach)
            ) : model !== null && contextsUnread ? (
              // the contexts the snapshot holds may miss some: their projects are not the field's reach
              'the projects it reaches are not known (its contexts could not all be read)'
            ) : model !== null ? (
              // field configurations, or a model the snapshot does not record: contexts decide where the field is available
              // (with the model unknown the count is still the contexts', said with the model left open)
              <>
                {/* a global context whose reach leaves out a team-managed project: every company-managed project, never "All
                    projects"; the label places "through N contexts" itself, before its team-managed clause */}
                {model === 'unknown'
                  ? reachCountLabel(summary.projectReach)
                  : globalTeamManaged !== undefined
                    ? companyManagedReachLabel(globalTeamManaged, summary.projectReach, summary.field.contextsCount)
                    : reachLabel(summary.projectReach, model)}
                {summary.projectReach > 0 && unlisted.length > 0 && globalTeamManaged === undefined ? ` (${unlisted.length} the app cannot see)` : ''}
                {summary.field.contextsCount !== null && (globalTeamManaged === undefined || model === 'unknown') ? ` through ${plural(summary.field.contextsCount, 'context')}` : ''}
                {model === 'unknown' ? ' (field model not known)' : ''}
              </>
            ) : options.load.state === 'error' ? (
              // the reach count is the engine's own; only what decides it (schemes or contexts) is unknown here
              `${reachCountLabel(summary.projectReach)} (what decides it could not be read)`
            ) : (
              <span aria-label="reach loading">…</span>
            )}
            {' · '}
            {lastUsedPhrase(summary.field)}
          </>
        ) : null}
      </p>

      <div className="card-row">
        <div className="card">
          <h2 className="section-title">Values right now</h2>
          {count.load.state === 'loading' && !count.load.value ? <Loading what="value count" /> : null}
          {count.load.state === 'error' ? <ErrorNotice error={count.load.error} title="Could not count the values" onRetry={count.reload} /> : null}
          {count.load.value ? (
            <dl className="kv">
              <dt>Issues with a value</dt>
              <dd>
                <b>{countText(count.load.value.count)}</b>
                {count.load.value.count !== null && count.load.value.approximate ? <span className="muted"> ({VALUE_COUNT_SCOPE})</span> : null}
              </dd>
              <dt>JQL</dt>
              <dd>
                <code>{count.load.value.jql}</code>
              </dd>
              {count.load.value.note ? (
                <>
                  <dt>Note</dt>
                  <dd className="muted small">
                    {count.load.value.note}
                    {count.load.state !== 'error' && count.load.value.count === null && valueCountNoteAsksRetry(count.load.value.note) ? (
                      <>
                        {' '}
                        <RetryButton onRetry={count.reload} busy={count.load.state === 'loading'} />
                      </>
                    ) : null}
                  </dd>
                </>
              ) : null}
            </dl>
          ) : null}
        </div>
        <div className="card">
          <h2 className="section-title">In the snapshot</h2>
          {summary ? (
            <dl className="kv">
              <dt>Dependents</dt>
              <dd>
                <b>{summary.dependents}</b>
                {' · '}
                {countsSummary(summary.counts, model)}
              </dd>
              {model === 'fieldSchemes' ? (
                <>
                  <dt>Field schemes</dt>
                  <dd>
                    {/* the schemes a listed project uses, then those none uses (idleSchemes): "none holds it" only when both are empty */}
                    {holding.length === 0 && (opts?.idleSchemes ?? []).length === 0 ? (
                      <span className="muted">
                        none holds it
                        {unplaced !== null ? `; ${unplacedNoteOf(unplaced)}` : ''}
                      </span>
                    ) : (
                      <ul className="plain-list">
                        {holding.map((s) => (
                          <li key={s.id}>
                            {s.name}{' '}
                            <span className="muted" title={schemeKeysText(s).full ?? undefined}>
                              ({schemeKeysText(s).text || 'no live project'})
                            </span>
                            : {schemeHoldDetail(s, names.workTypes, flagsOf(s))}
                          </li>
                        ))}
                        {(opts?.idleSchemes ?? []).map((s) => (
                          <li key={`idle:${s.id}`}>
                            {s.name} <span className="muted">({idleSchemeUseNote(s.use)})</span>
                          </li>
                        ))}
                        {holding.length === 0 && unplaced !== null ? <li className="muted">No field scheme a project uses holds it; {unplacedNoteOf(unplaced)}</li> : null}
                      </ul>
                    )}
                    {outsideKeys.length > 0 ? (
                      <div className="muted small" title={outsideText.full ?? undefined}>
                        Jira lists it in {outsideText.text} although {ownSchemeWords(outsideKeys.length)} {outsideKeys.length === 1 ? 'does' : 'do'} not hold it (some product fields are available outside field schemes)
                      </div>
                    ) : null}
                  </dd>
                </>
              ) : null}
              {liveDescription !== undefined ? (
                <>
                  <dt>Description</dt>
                  <dd>
                    {liveDescription ?? <span className="muted">none</span>} <span className="muted small">(read from Jira now)</span>
                  </dd>
                </>
              ) : null}
              <dt>JQL names</dt>
              <dd className="mono">{summary.field.clauseNames.join(', ') || '-'}</dd>
              <dt>Admin page</dt>
              <dd>
                <LinkButton url={fieldLink} label="Open field in Jira" noLink={noLinkReason(baseUrl, fieldPath, siteReading)} onOpen={(u) => void transport.open(u)} />
              </dd>
            </dl>
          ) : notInSnapshot ? (
            <p className="muted">This field is not in the latest snapshot.</p>
          ) : options.load.state === 'error' ? (
            <p className="muted">Not read: the field’s details could not be read. Use Try again above.</p>
          ) : options.load.state === 'loading' ? (
            <Loading what="the field" />
          ) : (
            <p className="muted">Not read: the answer did not include the field’s details.</p>
          )}
        </div>
      </div>

      <h2 className="section-title">What if I…</h2>
      <div className="radio-row" role="group" aria-label="Change to evaluate">
        {offered.map((k) => {
          const block = chipBlock(k);
          return (
            <button
              key={k}
              type="button"
              className={`chip${effectiveKind === k ? ' chip--active' : ''}`}
              aria-pressed={effectiveKind === k}
              disabled={block !== null || readingField}
              title={block ?? (readingField ? 'Reading the field…' : undefined)}
              aria-describedby={readingLine !== null && (block !== null || readingField) ? readingLineId : undefined}
              onClick={() => pickKind(k)}
            >
              {chipLabel(k)}
            </button>
          );
        })}
      </div>
      {readingLine !== null ? (
        <p className="loading" role="status" id={readingLineId}>
          {readingLine}
        </p>
      ) : null}
      {lockedNote ? <p className="muted small">{lockedNote}</p> : null}
      {effectiveKind === null && chipsSettled && !notInSnapshot ? (
        <Notice kind="info">
          {!locked
            ? 'None of these changes applies to this field; each chip says why.'
            : options.load.state === 'error'
              ? // the options failed: whether the field sits on a screen (or in a field scheme that can take a change) is not known
                `${lockedWhat} Whether the other changes apply is not known until the change options are read.`
              : 'Jira locks this field and none of these changes apply to it.'}
        </Notice>
      ) : null}
      {blockedChips.map((c) => (
        <p key={c.k} className="muted small">
          {chipLabel(c.k)}: {c.block}
        </p>
      ))}
      {schemesUnread ? (
        <Notice kind="info">
          This site runs Jira's field schemes, but the last crawl could not read them (the Field schemes stage did not finish), so only the changes that work the same way under field schemes and field configurations are offered. Run a new crawl to judge removing the field from a field scheme or requiring it.
        </Notice>
      ) : model === 'unknown' ? (
        <Notice kind="info">
          The snapshot does not say whether this site uses field schemes or field configurations (the Field schemes stage did not finish), so only the changes that work the same way under both are offered. Run a new crawl to judge hiding, requiring or limiting the field.
        </Notice>
      ) : null}

      {effectiveKind === 'rename' ? (
        <div className="toolbar">
          <label className="field-label">
            New name
            <input
              className="input"
              type="text"
              value={newName}
              maxLength={FIELD_NAME_MAX}
              placeholder="Type the new field name"
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') flushName();
              }}
            />
          </label>
          {!newName.trim() ? <span className="muted small">Type a name to evaluate the rename. JQL that names the field by its current name is what changes.</span> : null}
          {typedRefusal ? (
            <span className="muted small" role="status">
              {typedRefusal}
            </span>
          ) : null}
        </div>
      ) : null}

      {effectiveKind === 'removeFromScreen' ? (
        <div className="toolbar">
          {screens.length === 0 ? (
            <span className="muted">{options.load.state === 'error' ? 'The field’s screens could not be read.' : SCREENS_LOADING}</span>
          ) : (
            <label className="field-label field-label--wide">
              Screen
              <select className="select select--wide" value={effectiveScreenId} onChange={(e) => setScreenId(e.target.value)}>
                {screens.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      ) : null}

      {effectiveKind === 'hide' ? (
        <div className="toolbar">
          {configs.length === 0 ? (
            <span className="muted">{opts ? NO_CONFIG_REASON : 'Reading the field configurations…'}</span>
          ) : (
            <label className="field-label field-label--wide">
              Field configuration
              <select className="select select--wide" value={effectiveConfigId} onChange={(e) => setConfigId(e.target.value)}>
                {configs.map((c) => (
                  <option
                    key={c.id}
                    value={c.id}
                    disabled={c.isHidden || unreachedConfigs.has(c.id)}
                    title={c.isHidden ? 'Already hides the field, so hiding it here changes nothing.' : unreachedConfigs.has(c.id) ? CONFIG_UNREACHED_TITLE : undefined}
                  >
                    {c.name}
                    {c.isDefault ? ' (default)' : ''}
                    {c.isRequired ? ' · requires it today' : c.isHidden ? ' · hides it today' : ''}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      ) : null}

      {effectiveKind === 'narrowContext' ? (
        <div className="toolbar">
          {projects.length === 0 ? (
            <span className="muted">{opts ? (contextsUnread ? CONTEXTS_UNREAD_REASON : NO_PROJECT_REASON) : 'Reading the field’s projects…'}</span>
          ) : (
            <label className="field-label field-label--wide">
              Keep the field in these projects (the rest lose it)
              <select className="select select--wide" multiple value={keptIds} onChange={(e) => setKeepProjectIds([...e.target.selectedOptions].map((o) => o.value))}>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.key} · {p.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {projects.length > 0 ? (
            <span className="muted small" role={narrowKeepsAll ? 'status' : undefined} title={narrowKeepsAll || keptIds.length === 0 ? undefined : (keptKeys.full ?? undefined)}>
              {narrowKeepsAll
                ? 'Every project the field reaches today is selected, so nothing changes. Leave out at least one project to see what it loses.'
                : keptIds.length === 0
                  ? `${contextsUnread ? 'Nothing selected: every listed project loses the field.' : 'Nothing selected: every project loses the field.'} ${KEEP_NONE_NOTE}`
                  : keptLine(keptIds.length, projects.length, keptKeys.text)}
            </span>
          ) : null}
          {projects.length > 0 && contextsUnread ? <span className="muted small">{CONTEXTS_PARTLY_READ_NOTE}</span> : null}
          {projects.length > 0 && unlisted.length > 0 ? <span className="muted small">{unlistedProjectsNote(unlisted.length)}</span> : null}
        </div>
      ) : null}

      {schemeKind && activeScheme ? (
        <div className="scheme-picker">
          <label className="field-label field-label--wide">
            Field scheme
            <select className="select select--wide" value={activeScheme.id} onChange={(e) => pickScheme(e.target.value)}>
              {schemes.map((s) => (
                <option key={s.id} value={s.id} disabled={schemeBlock(s, schemeKind) !== null} title={schemeKeysText(s).full ?? undefined}>
                  {schemeOptionLabel(s, schemeKind, names.workTypes, flagsOf(s), liveProjectCount)}
                </option>
              ))}
            </select>
          </label>
          <p className="muted small">
            {activeScheme.name} is used by <span title={schemeKeysText(activeScheme).full ?? undefined}>{schemeKeysText(activeScheme).text || 'no live project'}</span> and{' '}
            {schemeState(activeScheme, names.workTypes, flagsOf(activeScheme))}. {schemeChangeSentence(schemeKind, makeRequired, changeWorkTypes, names.workTypes)}
          </p>
          {schemeKind === 'setRequiredInFieldScheme' && mixed ? (
            <div className="direction-row" role="group" aria-label="Required or optional">
              {(['required', 'optional'] as const).map((d) => {
                const on = (d === 'required') === makeRequired;
                const ids = d === 'required' ? split.optional : split.required;
                const list = workTypeListText(ids.map((id) => names.workTypes.get(id) ?? id));
                return (
                  <button key={d} type="button" className={`chip chip--wrap${on ? ' chip--active' : ''}`} aria-pressed={on} title={list.full ?? undefined} onClick={() => pickDirection(d)}>
                    Make {d} for {list.text}
                  </button>
                );
              })}
            </div>
          ) : null}
          {schemeWorkTypes.ids.length > 0 ? (
            <fieldset className="check-group">
              <legend className="field-label">
                Only for these work types (none or all ticked: {(mixed && schemeKind === 'setRequiredInFieldScheme') || activeScheme.workTypeIds.length > 0 ? 'all of these' : 'every work type'})
              </legend>
              <div className="check-row">
                {schemeWorkTypes.ids.map((id) => (
                  <label key={id} className={`check${pickedWorkTypes.includes(id) ? ' check--on' : ''}`}>
                    <input type="checkbox" checked={pickedWorkTypes.includes(id)} onChange={() => toggleWorkType(id)} />
                    {names.workTypes.get(id) ?? id}
                  </label>
                ))}
              </div>
              {!schemeWorkTypes.known ? <p className="muted small">The snapshot does not list the work types of this scheme’s projects, so every work type of the site is offered.</p> : null}
            </fieldset>
          ) : null}
        </div>
      ) : null}

      {change ? (
        <p className="muted small evaluating" title={changeLabelFull(change, names) ?? undefined}>
          Evaluating: {changeLabel(change, names)}
        </p>
      ) : null}

      {pending && !report ? <Loading what="impact" /> : null}
      {failed && reportLoad.state === 'error' && reportLoad.error.code === 'NOT_ON_THIS_SITE' ? (
        <Notice kind="info">
          <p>
            <b>This change does not apply to this site.</b>
          </p>
          <p>{reportLoad.error.message}</p>
        </Notice>
      ) : null}
      {failed && reportLoad.state === 'error' && reportLoad.error.code === BAD_REQUEST ? (
        // the change does not fit the snapshot (it changes nothing, or Jira does not allow it): asking again gives the
        // same answer, so there is no Try again
        <Notice kind="info">
          <p>
            <b>This change is not evaluated.</b>
          </p>
          <p>{reportLoad.error.message}</p>
        </Notice>
      ) : null}
      {failed && reportLoad.state === 'error' && reportLoad.error.code === 'FIELD_NOT_FOUND' && !notInSnapshot ? (
        // a crawl that dropped the field finished after the options were read: asking again gives the same answer
        <Notice kind="info">{FIELD_NOT_IN_SNAPSHOT}</Notice>
      ) : null}
      {failed && reportLoad.state === 'error' && !['NOT_ON_THIS_SITE', BAD_REQUEST, 'FIELD_NOT_FOUND'].includes(reportLoad.error.code) ? (
        <ErrorNotice error={reportLoad.error} title="The impact could not be computed" onRetry={reportHook.reload} />
      ) : null}

      {report ? <Report report={report} stale={stale} baseUrl={baseUrl} siteReading={siteReading} liveCount={liveCount} workTypeNames={names.workTypes} liveProjectKeys={opts?.liveProjectKeys ?? null} onOpen={(u) => void transport.open(u)} /> : null}
    </div>
  );
}

/** A small Try again button for a count that failed or answered without a number; disabled while the count is asked again. */
function RetryButton({ onRetry, busy }: { onRetry: () => void; busy: boolean }) {
  return (
    <button type="button" className="btn btn--small" onClick={onRetry} disabled={busy}>
      {busy ? 'Counting…' : 'Try again'}
    </button>
  );
}

/** The live count failed, or answered no number with a note that asks to try again: asking again may give a count. */
function liveCountRetryable(load: Load<AnswerOf<'field.valueCount'>>, jql: string): boolean {
  if (load.state === 'error') return true;
  return load.state === 'ok' && load.value.jql === jql && load.value.count === null && valueCountNoteAsksRetry(load.value.note);
}

/** The live count of one data row's JQL: loading, the number, or why there is none, with Try again when asking again may help. */
function LiveCount({ jql, load, onRetry }: { jql: string; load: Load<AnswerOf<'field.valueCount'>>; onRetry: () => void }) {
  const value = load.value && load.value.jql === jql ? load.value : null;
  if (load.state === 'error') {
    return (
      <div className="live-count muted small">
        The live count could not be read: {load.error.message} <RetryButton onRetry={onRetry} busy={false} />
      </div>
    );
  }
  // while a retry runs the last answer's note stays, with the button showing that it is counting
  const retrying = load.state === 'loading' && value !== null && value.count === null && valueCountNoteAsksRetry(value.note);
  if (!value) return <div className="live-count muted small">Counting the issues without a value…</div>;
  return (
    <div className="live-count">
      Issues without a value right now: <b>{countText(value.count)}</b>
      {value.count !== null && value.approximate ? <span className="muted"> ({VALUE_COUNT_SCOPE})</span> : null}
      {value.count === null && value.note ? <span className="muted small"> ({value.note})</span> : null}
      {value.count === null && valueCountNoteAsksRetry(value.note) ? (
        <>
          {' '}
          <RetryButton onRetry={onRetry} busy={retrying} />
        </>
      ) : null}
    </div>
  );
}

type LiveCountRow = { jql: string; load: Load<AnswerOf<'field.valueCount'>>; onRetry: () => void };

/**
 * One impact row: the effect, what was found with the short summary under it, the projects, the rule and the link. The
 * full consequence and the evidence sit behind one Details toggle (collapsed). A row with no evidence whose link is an
 * issue search shows that search instead, under "Issue search behind Open". A row with no summary (a report stored
 * before summaries existed) shows its consequence in the row, as before, and Details holds only the evidence.
 */
function ImpactRow({ it, baseUrl, siteReading, liveCount, workTypeNames, liveProjectKeys, onOpen }: {
  it: ImpactItem;
  baseUrl: string | null;
  siteReading: boolean;
  liveCount: LiveCountRow | null;
  workTypeNames: ReadonlyMap<string, string>;
  /** the site's live project keys (field.options), so a row reaching every one says "all projects"; null while unknown */
  liveProjectKeys: readonly string[] | null;
  onOpen: (url: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const detailsId = useId();
  const summary = (it.summary ?? '').trim();
  const evidence = it.evidence ? withWorkTypeNames(it.evidence, workTypeNames) : null;
  // a row with no evidence of its own that links to an issue search shows that search, under its own label
  const search = evidence === null ? searchOfLink(it.link) : null;
  const hasDetails = summary !== '' || evidence !== null || search !== null;
  // shortened as everywhere on the page: at most KEY_LIST_MAX keys, then "and N more projects", every key in the title
  const keys = rowKeysText(it.projectKeys, liveProjectKeys);
  return (
    <tr>
      <td>
        <EffectBadge effect={it.effect} />
      </td>
      <td className="cell-what">
        <div className="row-what">
          <Prose text={it.what} />
        </div>
        {summary !== '' ? (
          <div className="row-summary">
            <Prose text={summary} />
          </div>
        ) : (
          <div className="consequence">
            <Prose text={it.consequence} />
          </div>
        )}
        {liveCount && it.evidence === liveCount.jql ? <LiveCount jql={liveCount.jql} load={liveCount.load} onRetry={liveCount.onRetry} /> : null}
        {hasDetails ? (
          <>
            <button type="button" className="details-toggle" aria-expanded={open} aria-controls={detailsId} onClick={() => setOpen((o) => !o)}>
              Details
            </button>
            <div id={detailsId} className="row-details" hidden={!open}>
              {summary !== '' ? (
                <div className="consequence">
                  <Prose text={it.consequence} />
                </div>
              ) : null}
              {evidence !== null ? (
                <>
                  <div className="row-details__label">Evidence</div>
                  <pre className="evidence__body">{evidence}</pre>
                </>
              ) : null}
              {search !== null ? (
                <>
                  <div className="row-details__label">{linkTooLong(baseUrl, it.link) ? 'Issue search (too long to open from here)' : 'Issue search behind Open'}</div>
                  <pre className="evidence__body">{search}</pre>
                </>
              ) : null}
            </div>
          </>
        ) : null}
      </td>
      <td className="cell-keys">
        {it.projectKeys.length > 0 ? (
          <div className="cell-keys__list" title={keys.full ?? undefined}>
            {keys.text}
          </div>
        ) : (
          <span className="muted">-</span>
        )}
      </td>
      <td>
        <RuleTag rule={it.rule} />
      </td>
      <td>
        <LinkButton url={openableUrl(baseUrl, it.link)} label="Open" noLink={noLinkReason(baseUrl, it.link, siteReading)} onOpen={onOpen} />
      </td>
    </tr>
  );
}

function Report({ report, stale, baseUrl, siteReading, liveCount, workTypeNames, liveProjectKeys, onOpen }: {
  report: ImpactReport;
  stale: boolean;
  baseUrl: string | null;
  siteReading: boolean;
  liveCount: LiveCountRow | null;
  workTypeNames: ReadonlyMap<string, string>;
  liveProjectKeys: readonly string[] | null;
  onOpen: (url: string) => void;
}) {
  const total = EFFECTS.reduce((n, e) => n + report.totals[e], 0);
  // counted as the headline counts: the issues-without-a-value row is not one of the "things" that may change
  const tiles = reportTiles(report);
  // the rows the resolver left out of a report too large for one Forge answer (src/resolver-deps.ts packImpactReport)
  const trimmed = trimmedNotice((report as UnpackedImpactReport).trimmed);
  // rows start collapsed in every new report: an open Details row of one change never carries over to the next change
  const reportKey = `${report.fieldId}:${JSON.stringify(report.change)}`;
  return (
    <section aria-label="Impact report" aria-busy={stale} className={['report', keysColumnClass(report, liveProjectKeys), stale ? 'report--stale' : ''].filter(Boolean).join(' ')}>
      <p className="headline">
        <Prose text={report.headline} />
      </p>
      <p className="muted small">From the snapshot as of {formatDateTime(report.asOf)}. Each row names the object and the rule that judged it. Details gives the full consequence and, where there is one, the evidence. Nothing is inferred beyond the rule.</p>

      <div className="totals">
        {EFFECTS.map((e) => (
          <div key={e} className={`total total--${EFFECT_CLASS[e]}`}>
            <span className="total__n">{tiles.counts[e]}</span>
            <span>{EFFECT_LABEL[e]}</span>
            {e === 'MAY_CHANGE' && tiles.withoutValue > 0 ? <span className="total__note">plus any issues without a value</span> : null}
          </div>
        ))}
      </div>

      {trimmed ? <Notice kind="warning">{trimmed}</Notice> : null}

      {total === 0 || (report.groups.every((g) => g.items.length === 0) && !trimmed) ? (
        <Notice kind="success">Nothing in the snapshot depends on this field for this change. What the snapshot did not read is listed below.</Notice>
      ) : null}

      {report.groups
        .filter((g) => g.items.length > 0)
        .map((g) => (
          <div key={g.area} className="group">
            <h3 className="group__title">
              {g.title} <span className="group__count">({g.items.length})</span>
            </h3>
            <div className="table-wrap">
              <table className="table table--impact">
                <colgroup>
                  <col className="col-effect" />
                  <col className="col-what" />
                  <col className="col-keys" />
                  <col className="col-rule" />
                  <col className="col-link" />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">Effect</th>
                    <th scope="col">What was found</th>
                    <th scope="col">Projects</th>
                    <th scope="col">Rule</th>
                    <th scope="col">Link</th>
                  </tr>
                </thead>
                <tbody>
                  {g.items.map((it, i) => (
                    <ImpactRow key={`${reportKey}:${it.objectKind}:${it.objectId}:${i}`} it={it} baseUrl={baseUrl} siteReading={siteReading} liveCount={liveCount} workTypeNames={workTypeNames} liveProjectKeys={liveProjectKeys} onOpen={onOpen} />
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}

      <h3 className="section-title">Not covered</h3>
      {report.notCovered.length === 0 ? <Empty>The snapshot read every area this app knows about.</Empty> : <NotCoveredList lines={report.notCovered.map(readableDates)} />}
    </section>
  );
}
