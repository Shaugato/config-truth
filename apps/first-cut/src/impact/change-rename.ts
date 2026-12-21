// Verdicts for renaming a custom field (rules F-01 to F-05, F-16 for a clashing name).
import { numericFieldId, type FieldRec, type JqlFieldRef } from '../model/types';
import { linkFor } from './links';
import { hasLiveProject, type SnapshotIndex } from './index';
import {
  andList, automationRuleSubject, automationRules, boardFieldUseSubject, boardSubject, combineParts, componentWords, configItemSubject, contextSubject,
  fieldSchemeSubject, isJqlComponent, jqlSources, jqlSourceSubject, q, requestTypeSubject, ruleRefSubject, screenSubject, verdict,
  automationScopeNotLive, automationScopeNotLiveRow, automationScopeUnseen, ifScopeLive,
} from './dependents';
import type { PartVerdict } from './dependents';
import { FIELD_DOES_NOT_EXIST, clauseAsJiraNamesIt, jqlErrorFor, sourceJql, splitSharedRefs } from './change-delete';
import { answersTo, byNameClauseUse, fieldsAnswering, fieldsMaybeUnknownToJql, fieldsUnknownToJql, idleUnseenDoubt, saysName, writtenName } from './jql-scope';
import type { ImpactItem } from './types';
import { onDeadProjects } from './dead-projects';
import { isBuiltInRule } from './rule-words';
import { fit } from './summary';
import { UNSETTLED_IF_UNUSED, UNSETTLED_SUMMARY, unsettledJqlRow, unsettledPartText } from './unsettled-jql';
import {
  BY_NAME_NOT_GROUP, BY_NAME_OR_KEPT, RENAME_ALSO_SORTS_LIKELY, RENAME_AUTOMATION_JQL_VERDICT, RENAME_BOARD_BY_NAME_SOME_VERDICT, RENAME_BOARD_BY_NAME_VERDICT, RENAME_JQL_BY_NAME_SOME_VERDICTS, RENAME_BOARD_ORDER_ONLY_VERDICT, RENAME_JQL_BY_NAME_VERDICT, RENAME_JQL_ORDER_ONLY_VERDICT, RENAME_THEN,
  IDLE_UNSEEN_DOUBT, IDLE_UNSEEN_SUMMARY, RENAME_IDLE_JQL_VERDICT, RENAME_JQL_SHARED_VERDICT, RENAME_NEW_NAME_CLASH, RENAME_ORDER_ONLY_SORT, RENAME_WHO, RULE_NOT_RUN, jqlUnknownSortError, sharedNameNote, sharedNameWords,
} from './verdicts';

const BY_ID_UNAFFECTED = 'cf[N] is an id, unaffected by the rename';
const BY_ID_UNAFFECTED_SUMMARY = 'Not affected: it names the field by id';
/** Every rename row that only shows the new name: nothing stops working. */
const NEW_NAME_SUMMARY = 'Shows the new name, nothing stops working';
/** A workflow rule row: the rule holds the field by id. */
const RENAME_RULE_CONSEQUENCE = 'The rule refers to the field by id; the workflow editor shows the new name';
/**
 * A validator row: its own error message, when it spells the field's name, keeps the old name. The workflows stage
 * reads every validator's parameters, its error message included, and scans them for field references, but does not
 * keep the message, so the row cannot say whether this one spells the name.
 * Every rule on a transition with a validator on the field gets it, so the merged item says the clause once.
 */
export const RENAME_VALIDATOR_CONSEQUENCE = `${RENAME_RULE_CONSEQUENCE}; a custom error message on the validator that spells the field's name keeps the old name (the app does not keep validator error messages)`;
export const RENAME_VALIDATOR_SUMMARY = 'Nothing stops working, a custom error message may still say the old name';
/**
 * Another app's rule (rule-words.ts isBuiltInRule): the crawl found the field's id inside the app's own settings or
 * expression, which the app shows as it keeps them, so the workflow editor is not said to show the new name; a name the
 * app shows, or a message it gives, may keep the old one.
 */
export const RENAME_APP_RULE_CONSEQUENCE = 'The rule, from another app, names the field by id inside its own settings, so the rename does not change what it refers to; a name it shows or a message it gives may keep the old name';
export const RENAME_APP_RULE_SUMMARY = "Another app's rule names the field by id, it may still show the old name";

/**
 * Jira's validation sentence for a JQL text whose where clause says the old name: that error, and, when its ORDER BY
 * says the name too, the sort error it likely adds (P1, not tested for an old name).
 */
function renameJqlErrors(byName: JqlFieldRef, refs: readonly JqlFieldRef[]): string {
  const sortRef = refs.find((r) => r.place === 'orderBy' && r.form === 'NAME');
  const where = jqlErrorFor(byName);
  return sortRef === undefined ? where : `${where} ${RENAME_ALSO_SORTS_LIKELY(jqlUnknownSortError(clauseAsJiraNamesIt(sortRef.asWritten)))}`;
}

/** The where clause's cf[N] row as written ('cf[10114]'), or null when the where clause does not name the field. */
function whereByIdOf(refs: readonly JqlFieldRef[]): string | null {
  return refs.find((r) => r.place === 'where' && r.form === 'ID')?.asWritten ?? null;
}

/**
 * A rename x one of the field's contexts. The context belongs to the field by id. Its own name is a value of its own:
 * Jira named "Default field context for Severity" when the field was created, and E6 renamed a context on its own
 * (PUT .../context/{id}, 204). Whether a field rename also renames its contexts was not tested, so the sentence says
 * the name is expected to stay, and, when it carries the old field name, that it may need renaming too.
 */
function contextCarriesOldName(contextName: string, oldFieldName: string): boolean {
  return oldFieldName.trim() !== '' && contextName.toLowerCase().includes(oldFieldName.trim().toLowerCase());
}

export function contextRenameWords(contextName: string, oldFieldName: string): string {
  const own = `its own name (${q(contextName)}) is stored apart from the field's name, so the rename is not expected to change it (not tested)`;
  return `The context belongs to the field by id, so nothing breaks; ${own}${contextCarriesOldName(contextName, oldFieldName) ? '; rename the context too if its name should match' : ''}`;
}

/** The summary of contextRenameWords. */
export function contextRenameSummary(contextName: string, oldFieldName: string): string {
  return contextCarriesOldName(contextName, oldFieldName)
    ? 'Nothing breaks, rename the context too if its name should match the field'
    : "Nothing breaks, the context's own name is not expected to change";
}

/** The object key onePerObject merges by, for a JQL source's item: the filter, the quick filter, or the board itself. */
function sourceObjectKey(source: { sourceKind: JqlFieldRef['sourceKind']; sourceId: string; subId: string | null }): string {
  if (source.sourceKind === 'filter') return `filter|${source.sourceId}`;
  if (source.sourceKind === 'board_quick_filter') return `quickFilter|${source.sourceId}/${source.subId ?? ''}`;
  return `board|${source.sourceId}`;
}

/**
 * The custom fields other than `field` that answer to `newName` in JQL: one of their clause names equals it, in any
 * letter case. The crawl matches JQL names to custom fields by clause names (src/crawl/jql-refs.ts indexNames): the
 * display name can differ (customfield_10042 is "Project" in field/search, but its clauses are cf[10042] and
 * Project[AtlassianProject]), so a display name alone makes JQL ambiguous only for a field GET /field gave the app no
 * clause names for, which the crawl matches by display name (jqlNamesOf).
 */
function jqlClashes(ix: SnapshotIndex, field: FieldRec, wanted: string): FieldRec[] {
  return fieldsAnswering(ix, wanted).filter((o) => o.id !== field.id);
}

/**
 * rename x a new name another custom field already answers to in JQL (F-16): one MAY_CHANGE item per filter, quick
 * filter or board sub-filter whose own JQL says that name for the other field (by name, as Jira reads it), and one per
 * board built on such a filter. Rows reached only through a saved-filter clause are not followed. The items are
 * returned with the object keys they take (sourceObjectKey), so the renamed field's own rows can leave out what
 * would contradict them.
 */
function newNameClashItems(ix: SnapshotIndex, field: FieldRec, wanted: string): { items: ImpactItem[]; keys: Set<string>; others: Set<string> } {
  const items: ImpactItem[] = [];
  const keys = new Set<string>();
  const others = new Set<string>();
  const clashFilters = new Map<string, { other: FieldRec; written: string }>();
  for (const other of jqlClashes(ix, field, wanted)) {
    const otherWords = `${q(other.name)} (${other.id})`;
    for (const source of jqlSources(ix.jqlRefsOf(other.id))) {
      const ref = source.refs.find((r) => r.form === 'NAME' && saysName(r.asWritten, wanted));
      if (!ref) continue;
      const subject = jqlSourceSubject(ix, source, other);
      if (!subject) continue;
      const written = writtenName(ref.asWritten);
      const open = RENAME_NEW_NAME_CLASH;
      const sub = source.sourceKind === 'board_sub_filter';
      items.push(verdict('jql', open.effect, open.rule, subject,
        open.consequence(RENAME_WHO[source.sourceKind], written, otherWords, sub ? 'what the board shows' : 'what it returns'), open.summary(source.sourceKind)));
      keys.add(sourceObjectKey(source));
      others.add(other.id);
      if (source.sourceKind === 'filter' && !clashFilters.has(source.sourceId)) clashFilters.set(source.sourceId, { other, written });
    }
  }
  for (const board of ix.snapshot.boards) {
    const clash = board.filterId === null ? undefined : clashFilters.get(board.filterId);
    if (clash === undefined || board.filterId === null) continue;
    const filter = ix.filtersById.get(board.filterId);
    const open = RENAME_NEW_NAME_CLASH;
    items.push(verdict('boards', open.effect, open.rule,
      boardSubject(ix, board, `Board ${q(board.name)} is built on filter ${q(filter?.name ?? board.filterId)}, which says ${q(clash.written)}, the name of ${q(clash.other.name)}`, filter?.jql ?? null, clash.other),
      open.consequence("The board's filter", clash.written, `${q(clash.other.name)} (${clash.other.id})`, 'what the board shows'), open.summary('board')));
    keys.add(`board|${board.id}`);
  }
  return { items, keys, others };
}

export function renameItems(ix: SnapshotIndex, field: FieldRec, newName: string): ImpactItem[] {
  const name = field.name;
  const wanted = newName.trim().toLowerCase();
  // the JQL that already says the new name for another field comes first: where it and the field's own row are one
  // object (onePerObject), the row that says what is not known leads, and the own row leaves out "the same issues"
  const clash = newNameClashItems(ix, field, wanted);
  // a text whose project clause names only projects the app knows nothing of may already fail (onDeadProjects)
  const items: ImpactItem[] = clash.items.map((i) => onDeadProjects(ix, i));
  const pushJql = (item: ImpactItem): void => {
    items.push(onDeadProjects(ix, item));
  };

  // one item per JQL text; the worst reference in it decides (a name reference over an id reference). The saved JQL
  // is never rewritten (jira-behaviour-evidence E1), so a name stays the old name.
  // `kept`: what search keeps once it no longer knows the old name, for a text that can still match issues without
  // the clause on it (byNameClauseUse 'some'); null when every match needs that clause
  // a name another custom field also answers to stays known after the rename, meaning that field (splitSharedRefs): a
  // text that says the old name only so gets the shared row; elsewhere the sentence adds a note on it
  const nameFilters = new Map<string, { ref: JqlFieldRef; orderOnly: boolean; refs: JqlFieldRef[]; kept: string | null; note: string }>();
  const sharedFilters = new Map<string, string>();
  const idFilters = new Set<string>();
  const withNote = (text: string, note: string): string => (note === '' ? text : `${text}; ${note}`);
  // a field no field scheme a live project uses holds is already unknown to JQL [E3, E2d]: a JQL text that says its name
  // does not newly fail; it keeps the old name if the field comes back (RENAME_IDLE_JQL_VERDICT)
  const idle = fieldsUnknownToJql(ix)?.has(field.id) === true;
  // a live project the app cannot see was not asked whether Jira makes the field available there (idleUnseenDoubt)
  const idleDoubt = idle && idleUnseenDoubt(ix);
  const doubted = (text: string): string => (idleDoubt ? `${text}; ${IDLE_UNSEEN_DOUBT}` : text);
  const idleSummary = (): string => (idleDoubt ? IDLE_UNSEEN_SUMMARY.renameJql : RENAME_IDLE_JQL_VERDICT.summary());
  const lowerWho = (who: string): string => `${who.charAt(0).toLowerCase()}${who.slice(1)}`;
  // whether JQL knows the field now is not known (fieldsMaybeUnknownToJql): a row that rests on JQL knowing it says both
  // cases (unsettled-jql.ts)
  const unsettled = !idle && fieldsMaybeUnknownToJql(ix)?.has(field.id) === true;
  const hedged = (item: ImpactItem, who: string, board: boolean): ImpactItem => (unsettled
    ? unsettledJqlRow(item, UNSETTLED_IF_UNUSED.rename(who), UNSETTLED_SUMMARY.rename(board)) : item);
  for (const source of jqlSources(ix.jqlRefsOf(field.id))) {
    const subject = jqlSourceSubject(ix, source, field);
    if (!subject) continue;
    const split = splitSharedRefs(ix, field, source.refs);
    const refs = split.own;
    const whereByName = refs.find((r) => r.form === 'NAME' && r.place !== 'orderBy');
    const byName = whereByName ?? refs.find((r) => r.form === 'NAME');
    if (!byName && split.shared.length > 0) {
      const shared = sharedNameWords(split.name, split.others, split.many, 'rename');
      if (source.sourceKind === 'filter') sharedFilters.set(source.sourceId, shared);
      const open = RENAME_JQL_SHARED_VERDICT;
      pushJql(verdict('jql', open.effect, open.rule, subject, open.consequence(RENAME_WHO[source.sourceKind], shared), open.summary(source.sourceKind === 'board_sub_filter')));
      continue;
    }
    const note = split.shared.length > 0 ? sharedNameNote(split.name, split.others, split.many, 'rename') : '';
    const jql = whereByName ? sourceJql(ix, source) : null;
    const use = jql === null ? null : byNameClauseUse(ix, jql, field);
    const kept = use?.use === 'some' ? (use.underGroupNot ? BY_NAME_NOT_GROUP : BY_NAME_OR_KEPT) : null;
    if (source.sourceKind === 'filter') {
      if (byName) nameFilters.set(source.sourceId, { ref: byName, orderOnly: !whereByName, refs, kept, note });
      else idFilters.add(source.sourceId);
    }
    if (!byName) {
      pushJql(verdict('jql', 'NONE', 'F-02', subject, BY_ID_UNAFFECTED, BY_ID_UNAFFECTED_SUMMARY));
      continue;
    }
    if (idle) {
      const open = RENAME_IDLE_JQL_VERDICT;
      pushJql(verdict('jql', open.effect, open.rule, subject, withNote(doubted(open.consequence(jqlErrorFor(byName), lowerWho(RENAME_WHO[source.sourceKind]))), note), idleSummary()));
      continue;
    }
    // an old name only in ORDER BY: the sort error, likely but not observed for an old name, and the same issues (P1,
    // E1); not "the same issues" where the where clause already says the new name for another field (clash row)
    if (!whereByName) {
      const sortError = jqlUnknownSortError(clauseAsJiraNamesIt(byName.asWritten));
      if (clash.keys.has(sourceObjectKey(source))) {
        pushJql(verdict('jql', 'MAY_CHANGE', 'F-01', subject, RENAME_ORDER_ONLY_SORT(sortError, RENAME_WHO[source.sourceKind]), RENAME_NEW_NAME_CLASH.summary(source.sourceKind)));
        continue;
      }
      const open = RENAME_JQL_ORDER_ONLY_VERDICT;
      pushJql(hedged(verdict('jql', open.effect, open.rule, subject,
        withNote(open.consequence(sortError, RENAME_WHO[source.sourceKind], whereByIdOf(refs)), note),
        open.summary(source.sourceKind === 'board_sub_filter')), lowerWho(RENAME_WHO[source.sourceKind]), false));
      continue;
    }
    if (kept !== null) {
      const open = RENAME_JQL_BY_NAME_SOME_VERDICTS[source.sourceKind];
      pushJql(hedged(verdict('jql', open.effect, open.rule, subject, withNote(open.consequence(renameJqlErrors(byName, refs), kept), note), open.summary()),
        lowerWho(RENAME_WHO[source.sourceKind]), false));
      continue;
    }
    pushJql(hedged(verdict('jql', RENAME_JQL_BY_NAME_VERDICT.effect, RENAME_JQL_BY_NAME_VERDICT.rule, subject,
      withNote(RENAME_JQL_BY_NAME_VERDICT.consequence(renameJqlErrors(byName, refs), RENAME_THEN[source.sourceKind], RENAME_WHO[source.sourceKind]), note),
      RENAME_JQL_BY_NAME_VERDICT.summary(source.sourceKind)), lowerWho(RENAME_WHO[source.sourceKind]), false));
  }

  for (const board of ix.snapshot.boards) {
    const shared = board.filterId === null ? undefined : sharedFilters.get(board.filterId);
    if (board.filterId !== null && shared !== undefined) {
      const filter = ix.filtersById.get(board.filterId);
      const open = RENAME_JQL_SHARED_VERDICT;
      pushJql(verdict('boards', open.effect, open.rule,
        boardSubject(ix, board, `Board ${q(board.name)} is built on filter ${q(filter?.name ?? board.filterId)}, which names ${q(name)} by a name another field shares`, filter?.jql ?? null, field),
        open.consequence("The board's filter", shared), open.summary(true)));
    }
    if (board.filterId !== null && (nameFilters.has(board.filterId) || idFilters.has(board.filterId))) {
      const filter = ix.filtersById.get(board.filterId);
      const byName = nameFilters.get(board.filterId);
      const subject = boardSubject(ix, board,
        `Board ${q(board.name)} is built on filter ${q(filter?.name ?? board.filterId)}, which names ${q(name)} ${byName !== undefined ? 'by name' : 'by id'}`, filter?.jql ?? null, field);
      if (byName === undefined) pushJql(verdict('boards', 'NONE', 'F-02', subject, BY_ID_UNAFFECTED, "Not affected: the board's filter names the field by id"));
      else if (idle) {
        const open = RENAME_IDLE_JQL_VERDICT;
        pushJql(verdict('boards', open.effect, open.rule, subject, withNote(doubted(open.consequence(jqlErrorFor(byName.ref), "the board's filter")), byName.note), idleSummary()));
      } else if (byName.orderOnly) {
        const sortError = jqlUnknownSortError(clauseAsJiraNamesIt(byName.ref.asWritten));
        if (clash.keys.has(`board|${board.id}`)) {
          pushJql(verdict('boards', 'MAY_CHANGE', 'F-01', subject, RENAME_ORDER_ONLY_SORT(sortError, "The board's filter"), RENAME_NEW_NAME_CLASH.summary('board')));
        } else {
          const open = RENAME_BOARD_ORDER_ONLY_VERDICT;
          pushJql(hedged(verdict('boards', open.effect, open.rule, subject, withNote(open.consequence(sortError, whereByIdOf(byName.refs)), byName.note), open.summary()),
            "the board's filter", true));
        }
      } else if (byName.kept !== null) {
        const open = RENAME_BOARD_BY_NAME_SOME_VERDICT;
        pushJql(hedged(verdict('boards', open.effect, open.rule, subject, withNote(open.consequence(renameJqlErrors(byName.ref, byName.refs), byName.kept), byName.note), open.summary()),
          "the board's filter", true));
      } else {
        const open = RENAME_BOARD_BY_NAME_VERDICT;
        pushJql(hedged(verdict('boards', open.effect, open.rule, subject, withNote(open.consequence(renameJqlErrors(byName.ref, byName.refs)), byName.note), open.summary()),
          "the board's filter", true));
      }
    }
    if (board.estimationFieldId === field.id) {
      items.push(verdict('boards', 'COSMETIC', 'F-05',
        boardFieldUseSubject(ix, board, `Board ${q(board.name)} estimates with ${q(name)}`, `estimationFieldId=${field.id}`, field),
        'The estimation statistic is stored by id; the board shows the new name', NEW_NAME_SUMMARY));
    }
    if (board.rankFieldId === field.id) {
      items.push(verdict('boards', 'COSMETIC', 'F-05',
        boardFieldUseSubject(ix, board, `Board ${q(board.name)} ranks issues with ${q(name)}`, `rankFieldId=${field.id}`, field),
        'The rank field is stored by id; the board shows the new name', NEW_NAME_SUMMARY));
    }
  }

  // a validator may carry its own error message that spells the field's name as free text ("Set the Severity before
  // starting work." on the test site); the rename does not touch it, and the crawl does not keep it, so the row says it may. The
  // rows of one transition merge into one item (onePerObject), so every rule on a transition with such a validator gets
  // the validator's words: the item never says "nothing stops working" alone while its validator's message may not
  // another app's rule (isBuiltInRule) names the field by id inside its own settings or expression, which the workflow
  // editor shows as the app keeps it: its row never says the editor shows the new name. Its rows come first on their
  // transition, so the transition's one item opens on (and is summed up by) what the app may keep
  const refs = ix.ruleRefsOf(field.id);
  const withValidator = new Set(refs.filter((r) => r.ruleKind === 'validator' && isBuiltInRule(r)).map((r) => `${r.workflowId}/${r.transitionId}`));
  const transitionOrder = [...new Set(refs.map((r) => `${r.workflowId}/${r.transitionId}`))];
  const rank = (r: (typeof refs)[number]): number => transitionOrder.indexOf(`${r.workflowId}/${r.transitionId}`) * 2 + (isBuiltInRule(r) ? 1 : 0);
  for (const ref of [...refs].sort((a, b) => rank(a) - rank(b))) {
    items.push(!isBuiltInRule(ref)
      ? verdict('workflows', 'COSMETIC', 'F-05', ruleRefSubject(ix, ref, field), RENAME_APP_RULE_CONSEQUENCE, RENAME_APP_RULE_SUMMARY)
      : withValidator.has(`${ref.workflowId}/${ref.transitionId}`)
        ? verdict('workflows', 'COSMETIC', 'F-05', ruleRefSubject(ix, ref, field), RENAME_VALIDATOR_CONSEQUENCE, RENAME_VALIDATOR_SUMMARY)
        : verdict('workflows', 'COSMETIC', 'F-05', ruleRefSubject(ix, ref, field), RENAME_RULE_CONSEQUENCE, NEW_NAME_SUMMARY));
  }
  for (const rt of ix.requestTypesOf(field.id)) {
    // a field kept on the form only as a hidden preset shows customers no name at all
    const hiddenOnly = !rt.portalFieldIds.includes(field.id) && rt.hiddenFieldIds.includes(field.id);
    items.push(hiddenOnly
      ? verdict('portal', 'COSMETIC', 'F-05', requestTypeSubject(rt, field, ix),
        'The field is hidden on this form, so customers see no name for it; the request type holds the field by id, so its preset value is expected to stay (not tested)',
        'Hidden on the form: customers see no name, nothing visible changes')
      : verdict('portal', 'COSMETIC', 'F-05', requestTypeSubject(rt, field, ix), 'The form shows the new name unless the request type sets its own display name for the field',
        'The form shows the new name, unless the request type sets its own label'));
  }
  // one item per rule; a reference by name decides it over one by id
  for (const rule of automationRules(ix.automationRefsOf(field.id))) {
    // a rule scoped only to projects that are not live runs in no live project: nothing changes for it
    if (automationScopeNotLive(ix, rule.projectIds)) {
      const none = automationScopeNotLiveRow(rule.projectIds);
      items.push(verdict('automation', 'NONE', 'F-02', automationRuleSubject(ix, rule, field), none.consequence, none.summary));
      continue;
    }
    const byId = rule.refs.filter((r) => r.form === 'ID');
    const smart = rule.refs.filter((r) => r.form !== 'ID' && r.asWritten.startsWith('{{'));
    const named = rule.refs.filter((r) => r.form !== 'ID' && !r.asWritten.startsWith('{{'));
    // a JQL component follows the saved-JQL rename evidence (E1): validation fails at once, search may keep matching a while
    const jqlNamed = named.filter(isJqlComponent);
    const otherNamed = named.filter((r) => !isJqlComponent(r));
    const parts: PartVerdict[] = [];
    if (jqlNamed.length > 0 && idle) {
      // JQL already does not know the field [E3]: the rename changes no validation now (RENAME_IDLE_JQL_VERDICT)
      const several = jqlNamed.length > 1;
      parts.push({ effect: 'MAY_CHANGE', rule: 'F-04',
        text: `${andList(jqlNamed.map(componentWords))} ${several ? 'name' : 'names'} a field JQL already does not know (no field scheme a live project uses holds it): ${FIELD_DOES_NOT_EXIST(jqlNamed[0]!.asWritten)}; the rename changes nothing there now, but ${several ? 'they keep' : 'it keeps'} the old name, so if the field is added back to such a scheme, that name no longer names it${idleDoubt ? `; ${IDLE_UNSEEN_DOUBT}` : ''}`,
        summary: idleDoubt ? IDLE_UNSEEN_SUMMARY.renameAutomation : 'Its JQL already fails validation, the old name stays broken if the field comes back' });
    } else if (jqlNamed.length > 0 && unsettled) {
      // whether JQL knows the field now is not known (unsettled-jql.ts): both cases, no break claimed
      const open = RENAME_AUTOMATION_JQL_VERDICT;
      const several = jqlNamed.length > 1;
      const gone = FIELD_DOES_NOT_EXIST(jqlNamed[0]!.asWritten);
      parts.push({ effect: 'MAY_CHANGE', rule: open.rule,
        text: unsettledPartText(open.consequence(andList(jqlNamed.map(componentWords)), several, gone), UNSETTLED_IF_UNUSED.rename(several ? 'they' : 'it')),
        summary: UNSETTLED_SUMMARY.renameAutomation });
    } else if (jqlNamed.length > 0) {
      const open = RENAME_AUTOMATION_JQL_VERDICT;
      parts.push({ effect: open.effect, rule: open.rule, text: open.consequence(andList(jqlNamed.map(componentWords)), jqlNamed.length > 1, FIELD_DOES_NOT_EXIST(jqlNamed[0]!.asWritten)), summary: open.summary() });
    }
    if (otherNamed.length > 0) {
      parts.push({ effect: 'BREAKS', rule: 'F-04', text: `${andList(otherNamed.map(componentWords))} still ${otherNamed.length === 1 ? 'refers' : 'refer'} to the old name, so the action fails or the rule stops`,
        summary: 'It still uses the old name, so an action fails or the rule stops' });
    }
    if (smart.length > 0) {
      parts.push({ effect: 'BREAKS', rule: 'F-03', text: `${andList(smart.map((r) => `the smart value ${r.asWritten} in ${componentWords(r)}`))} still ${smart.length === 1 ? 'says' : 'say'} the old name and ${smart.length === 1 ? 'resolves' : 'resolve'} to nothing, so the rule behaves differently`,
        summary: 'A smart value with the old name resolves to nothing' });
    }
    if (byId.length > 0) {
      parts.push({ effect: 'NONE', rule: 'F-02', text: `${andList(byId.map(componentWords))} ${byId.length === 1 ? 'refers' : 'refer'} to the field by id, unaffected by the rename`,
        summary: 'Not affected: the rule refers to the field by id' });
    }
    const v = combineParts(parts);
    // a part that says the rule fails or behaves differently rests on no rule run
    const text = named.length + smart.length > 0 ? `${v.text} ${RULE_NOT_RUN}` : v.text;
    const row = verdict('automation', v.effect, v.rule, automationRuleSubject(ix, rule, field), text, v.summary);
    // scoped only to projects the app cannot see that may be live: said as holding if one is
    const unseen = automationScopeUnseen(ix, rule.projectIds);
    items.push(unseen === null ? row : ifScopeLive(row, unseen));
  }
  for (const use of ix.screenUsesOf(field.id)) {
    items.push(verdict('screens', 'COSMETIC', 'F-05', screenSubject(ix, use.screenId, field), 'The screen shows the new name', NEW_NAME_SUMMARY));
  }
  for (const scheme of ix.fieldSchemesOf(field.id)) {
    // a scheme no live project uses is listed but not counted (the Fields page counts only schemes with a live project)
    items.push(hasLiveProject(ix, scheme)
      ? verdict('fieldSchemes', 'COSMETIC', 'F-05', fieldSchemeSubject(ix, scheme, field), 'The scheme holds the field by id; it shows the new name', NEW_NAME_SUMMARY)
      : verdict('fieldSchemes', 'NONE', 'F-05', fieldSchemeSubject(ix, scheme, field), 'The scheme holds the field by id; no live project uses this scheme, so nobody sees a change there',
        'Not affected: no live project uses this scheme'));
  }
  for (const item of ix.configItemsOf(field.id)) {
    items.push(verdict('fieldConfigs', 'COSMETIC', 'F-05', configItemSubject(ix, item, field), 'The field configuration shows the new name', NEW_NAME_SUMMARY));
  }
  for (const ctx of ix.contextsOf(field.id)) {
    items.push(verdict('contexts', 'COSMETIC', 'F-05', contextSubject(ix, ctx, field), contextRenameWords(ctx.name, name), contextRenameSummary(ctx.name, name)));
  }

  // another custom field answers to the new name in JQL (one of its clause names): the JQL that already says it has
  // its own items above; this row covers the rest (JQL written later, smart values). A field that shows the name only
  // as its display name is no JQL clash; where a system field also has the name, the system row below covers JQL
  const systemHasName = ix.snapshot.systemFields.some((s) => s.name.trim().toLowerCase() === wanted || s.clauseNames.some((c) => c.trim().toLowerCase() === wanted));
  for (const other of ix.snapshot.fields) {
    if (other.id === field.id) continue;
    const inJql = answersTo(ix, other, wanted);
    if (!inJql && (other.name.trim().toLowerCase() !== wanted || systemHasName)) continue;
    const listed = clash.others.has(other.id);
    items.push(verdict('jql', 'MAY_CHANGE', 'F-16', {
      objectKind: 'issues',
      objectId: other.id,
      objectName: `Another field named ${q(other.name)}`,
      projectKeys: ix.projectKeys(ix.fieldProjectIds(other.id)),
      what: inJql ? `A custom field that answers to ${q(newName)} in JQL already exists: ${q(other.name)} (${other.id})` : `A custom field named ${q(other.name)} already exists (${other.id})`,
      link: linkFor({ kind: 'field', fieldId: other.id }),
      evidence: `${other.id}: ${other.name}; clauseNames=${other.clauseNames.join(',') || '-'}`,
    }, inJql
      ? `After the rename two custom fields answer to ${q(newName)}: JQL and smart values that say it may then mean either field, or Jira may ask for cf[N] instead (not tested)${listed ? '; each filter, quick filter and board whose JQL already says it has its own item' : ''}`
      : `Its JQL clause names (${other.clauseNames.join(', ') || 'none'}) do not include that name, so JQL that says ${q(newName)} is expected to mean the renamed field; what smart values that say it resolve to was not tested`,
    inJql ? 'Another field has that name: JQL and smart values using it may become ambiguous' : 'Another field shows that name: smart values using it may be ambiguous (not tested)'));
  }
  // Jira gives a custom field named like a system field no bare-name JQL clause (on the test site custom field "Project" has
  // only cf[10042] and Project[AtlassianProject]), so the new name then means the system field
  for (const sys of ix.snapshot.systemFields) {
    if (sys.name.trim().toLowerCase() !== wanted && !sys.clauseNames.some((c) => c.trim().toLowerCase() === wanted)) continue;
    const n = numericFieldId(field.id);
    items.push(verdict('jql', 'MAY_CHANGE', 'F-16', {
      objectKind: 'issues',
      objectId: sys.id,
      objectName: `System field ${q(sys.name)}`,
      projectKeys: [],
      what: `System field ${q(sys.name)} (${sys.id}) already uses the name ${q(newName)}${sys.clauseNames.length > 0 ? ` (JQL clauses ${sys.clauseNames.join(', ')})` : ''}`,
      link: null,
      evidence: `${sys.id}: ${sys.name}; clauseNames=${sys.clauseNames.join(',') || '-'}`,
    }, `JQL that says ${q(newName)} means the system field, not this one: Jira gives a custom field named like a system field no bare-name JQL clause (on a test site, a custom field named "Project" had only the clauses cf[N] and Project[AtlassianProject]), so JQL on this field must use ${n === null ? field.id : `cf[${n}]`}; what smart values with the new name resolve to was not tested`,
    fit(`JQL by the new name means the system field, use ${n === null ? field.id : `cf[${n}]`} instead`, 'JQL by the new name means the system field, use the field id instead')));
  }
  return items;
}
