// Verdicts for deleting a custom field (rules F-06 to F-13).
import { numericFieldId, type FieldRec, type JqlFieldRef, type WorkflowRuleRef } from '../model/types';
import { linkFor } from './links';
import { hasLiveProject, isAvailable, type SnapshotIndex } from './index';
import { byNameClauseUse, emptyClauseUse, onlyNotEmptyClauses, otherFieldsNamed, ownIdClauseUse, writtenName } from './jql-scope';
import { fit, named } from './summary';
import {
  andList, automationRuleSubject, automationRules, boardSubject, componentWords, configItemSubject, contextSubject,
  fieldSchemeSubject, issuesSubject, jqlSources, jqlSourceSubject, q, requestTypeSubject, ruleRefSubject, screenSubject, verdict,
  lowerFirst, workflowInNoLiveProject, workflowProjectIds, workflowUsageUnreadWhy, usageUnreadWords, automationScopeNotLive, automationScopeNotLiveRow,
} from './dependents';
import type { JqlSource, Subject } from './dependents';
import type { ImpactItem } from './types';
import {
  BY_NAME_NOT_GROUP, BY_NAME_OR_KEPT, BY_NAME_OR_KEPT_BY_ID, DELETE_BOARD_VERDICTS, DELETE_JQL_ALSO_SORTS, DELETE_JQL_VERDICTS, DELETE_RULE_OUTSIDE_VERDICTS, DELETE_RULE_UNREAD_SUMMARIES, DELETE_RULE_VERDICTS, RULE_NOT_RUN, TRASHED_BY_ID_AT_FIRST, TRASHED_BY_ID_LATER, TRASHED_RULE_NOTE, jqlUnknownFieldError,
  jqlUnknownSortError, ruleCaseOf, sharedNameNote, sharedNameWords, type DeleteJqlCase, type JqlFormCase,
} from './verdicts';

/**
 * The clause as Jira names it in its error: unquoted (single or double quotes) and unescaped (\<char>, \uXXXX), as
 * strict validation wrote it for `'Nonexistent zq field'`, `Nonexistent\ zq\ field` and `Nonexistent\u0020zq`
 * (jql-scope.ts writtenName); cf[N] as written.
 */
export function clauseAsJiraNamesIt(asWritten: string): string {
  return writtenName(asWritten);
}

/**
 * The references of one JQL text whose written name another custom field also answers to (otherFieldsNamed), split
 * from the others, with the words for them: '"Severity" (customfield_10999)'. Such a name is expected to stay known
 * after a delete or rename, meaning the other field (verdicts.ts sharedNameWords; not tested).
 */
export function splitSharedRefs(ix: SnapshotIndex, field: FieldRec, refs: readonly JqlFieldRef[]): {
  own: JqlFieldRef[]; shared: JqlFieldRef[]; name: string; others: string; many: boolean;
} {
  const shared: JqlFieldRef[] = [];
  const own: JqlFieldRef[] = [];
  const others = new Map<string, FieldRec>();
  for (const ref of refs) {
    const named = otherFieldsNamed(ix, field, ref);
    if (named.length === 0) own.push(ref);
    else {
      shared.push(ref);
      for (const f of named) others.set(f.id, f);
    }
  }
  const list = [...others.values()].map((f) => `"${f.name}" (${f.id})`);
  const others2 = list.length <= 1 ? (list[0] ?? '') : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  return { own, shared, name: shared[0] === undefined ? '' : writtenName(shared[0].asWritten), others: others2, many: others.size > 1 };
}

/**
 * Jira's own JQL error, quoted as strict validation writes it (single quotes around the clause as written in the
 * JQL, closing full stop) [jira-behaviour-evidence E1, E3, E4]. Search itself gives no error for such a clause.
 */
export const FIELD_DOES_NOT_EXIST = (asWritten: string): string =>
  `Jira's JQL validation reports ${jqlUnknownFieldError(clauseAsJiraNamesIt(asWritten))}`;

/** Jira's validation error for an ORDER BY field it cannot sort by, quoted as strict validation writes it [verdicts.ts P1]. */
export const SORT_NOT_POSSIBLE = (asWritten: string): string =>
  `Jira's JQL validation reports ${jqlUnknownSortError(clauseAsJiraNamesIt(asWritten))}`;

/** Jira's validation sentence for one reference: the sort error for an ORDER BY reference, the unknown-field error elsewhere. */
export function jqlErrorFor(ref: JqlFieldRef): string {
  return ref.place === 'orderBy' ? SORT_NOT_POSSIBLE(ref.asWritten) : FIELD_DOES_NOT_EXIST(ref.asWritten);
}

/** Atlassian's note on the custom-field trash, appended to every automation dependent of a deleted field (not tested). */
export const TRASHED_FIELD_NOTE = 'Atlassian: a trashed field is removed from any automations, advanced workflow functions, or third-party apps that use it';

/**
 * Said where a row names the projects where the field is available: a project whose field scheme no longer holds the
 * field may still store values, hidden there, which JQL still matches [E2]; the snapshot does not record them.
 */
export const HIDDEN_VALUES_ELSEWHERE = 'the projects named are those where the field is available; a project whose field scheme no longer holds it may still store values, hidden there (JQL still matches them), which the snapshot does not record';

/** Restoring the field from the trash brings back what names it (README F-11 row; observed in E4). */
const RESTORE_REPAIRS = 'restoring the field from the trash within 60 days repairs it';

/** The stored-values row opens the issues that hold a value now (`cf[N] is not EMPTY`); a non-numeric id keeps the field link. */
function withValuesSearch(subject: Subject, field: FieldRec): Subject {
  const n = numericFieldId(field.id);
  return n === null ? subject : { ...subject, link: linkFor({ kind: 'issues', jql: `cf[${n}] is not EMPTY` }) };
}

function withNote(subject: Subject, note: string): Subject {
  return { ...subject, evidence: subject.evidence === null ? note : `${subject.evidence}; ${note}` };
}

/**
 * How a JQL text names the field: in a where clause by name (wins over an id there), only by id in a where clause, or
 * only in its ORDER BY. The ref is the one Jira's error is quoted from. Null for no refs.
 */
export function jqlFormOf(refs: readonly JqlFieldRef[]): { form: JqlFormCase; ref: JqlFieldRef } | null {
  const where = refs.filter((r) => r.place !== 'orderBy');
  const byName = where.find((r) => r.form === 'NAME');
  if (byName) return { form: 'byName', ref: byName };
  const byId = where[0];
  if (byId) return { form: 'byId', ref: byId };
  const first = refs[0];
  return first ? { form: 'orderOnly', ref: first } : null;
}

/** The JQL text of a source: a filter's, a quick filter's or a board's sub-filter's; null when the snapshot lacks it. */
export function sourceJql(ix: SnapshotIndex, source: Pick<JqlSource, 'sourceKind' | 'sourceId' | 'subId'>): string | null {
  if (source.sourceKind === 'filter') return ix.filtersById.get(source.sourceId)?.jql ?? null;
  const board = ix.boardsById.get(source.sourceId);
  if (source.sourceKind === 'board_sub_filter') return board?.subFilterJql ?? null;
  return board?.quickFilters.find((f) => f.id === source.subId)?.jql ?? null;
}

/**
 * The delete case of a JQL text: jqlFormOf's form, with a where clause by name told apart by whether every issue it
 * matches must pass a clause on that name ('byName': it returns none) or such a clause is OR-ed with others that still
 * return their issues ('byNameSome'; byNameClauseUse in jql-scope.ts, read-only probe of 21 Dec 2026), a cf[N] where
 * clause told apart by how it relies on an empty value of the field [P3: an EMPTY clause on a field in the trash matched
 * no issue] (emptyClauseUse in jql-scope.ts), and, with no such clause, by whether every clause on the field only asks
 * for a value (`is not EMPTY`: never tried on a trashed field that held values; onlyNotEmptyClauses in jql-scope.ts).
 */
export function deleteCaseOf(ix: SnapshotIndex, field: FieldRec, form: JqlFormCase, jql: string | null): DeleteJqlCase {
  if (form === 'byName' && jql !== null) {
    if (byNameClauseUse(ix, jql, field).use !== 'some') return 'byName';
    // the clauses it can still match through may be the field's own cf[N] clauses, which later match nothing [P3]
    return ownIdClauseUse(ix, jql, field) === 'all' ? 'byNameById' : 'byNameSome';
  }
  if (form !== 'byId' || jql === null) return form;
  const use = emptyClauseUse(ix, jql, field);
  if (use !== 'none') return use === 'all' ? 'byIdEmpty' : 'byIdSomeEmpty';
  return onlyNotEmptyClauses(ix, jql, field) ? 'byIdNotEmpty' : 'byId';
}

/** The cases whose where clause may still return issues, so an ORDER BY on the field may change the order. */
const ORDER_MAY_CHANGE: ReadonlySet<DeleteJqlCase> = new Set(['byNameSome', 'byNameById', 'byId', 'byIdSomeEmpty', 'byIdNotEmpty']);


/**
 * Jira's validation sentence for a JQL text naming a deleted field: the where clause's error, and, when its where
 * clause names the field by name (or matches only through an EMPTY clause on it) and its ORDER BY names it too, the
 * sort error as well (P1: strict validation of that shape reported both); such a text returns no issues, so the order
 * is not mentioned. A cf[N] where clause that still matches values gets the sort error in its own clause
 * (DELETE_JQL_ALSO_SORTS), which also says the order may change.
 */
export function deleteJqlErrors(how: { form: DeleteJqlCase; ref: JqlFieldRef }, sortRef: JqlFieldRef | undefined): string {
  if (ORDER_MAY_CHANGE.has(how.form) || how.form === 'orderOnly' || sortRef === undefined) return jqlErrorFor(how.ref);
  return `${jqlErrorFor(how.ref)} and ${jqlUnknownSortError(clauseAsJiraNamesIt(sortRef.asWritten))}`;
}

/** What a deleted field does to a workflow rule, by rule kind (the verdict lives in verdicts.ts). */
export function ruleConsequenceWhenGone(ix: SnapshotIndex, ref: WorkflowRuleRef, fieldName: string): string {
  const used = `workflow ${q(ref.workflowName)} is used in ${ix.projectKeys(workflowProjectIds(ix, ref.workflowId)).join(', ') || 'no project'}`;
  return DELETE_RULE_VERDICTS[ruleCaseOf(ref)].consequence(q(ref.transitionName), fieldName, used);
}

/**
 * The workflow's projects where the field is not available for certain, on a field-schemes snapshot (none otherwise):
 * there a required-field validator on it already lets the transition through without a value [E2, E3: whatever
 * ignoreContext says], so deleting the field changes nothing for it. A project whose availability is unknown counts as
 * having the field.
 */
export function ruleProjectsWithoutField(ix: SnapshotIndex, ref: WorkflowRuleRef, field: FieldRec): string[] {
  if (ix.fieldModel !== 'fieldSchemes') return [];
  return workflowProjectIds(ix, ref.workflowId).filter((p) => isAvailable(ix.availabilityIn(field.id, p)) === false);
}

/**
 * The delete row of one workflow rule. A workflow no live project uses (it lists only deleted projects, or none: an
 * inactive workflow) runs nowhere: NONE; one whose projects the crawl could not read: MAY_CHANGE, said as holding if a
 * project uses it. On a field-schemes snapshot a required-field validator names only the workflow's projects where the
 * field is available (elsewhere it already skips the field [E2, E3]): NONE when that leaves none, and that NONE speaks
 * for the validator alone (another rule on the same transition may still change it). A post function, condition or
 * other validator keeps every project of the workflow; where the field is not available, what it does with a field in
 * the trash was not tested (the 422 and the hidden transition were seen in a project whose scheme held the field [E4]),
 * so when no project of the workflow has the field, a post function or condition is MAY_CHANGE.
 */
export function deleteRuleRow(ix: SnapshotIndex, ref: WorkflowRuleRef, field: FieldRec): ImpactItem {
  const name = field.name;
  const kind = ruleCaseOf(ref);
  const open = DELETE_RULE_VERDICTS[kind];
  const subject = withNote(ruleRefSubject(ix, ref, field), TRASHED_RULE_NOTE);
  const W = q(ref.workflowName);
  const t = q(ref.transitionName);
  // a workflow no live project uses runs in no live project: nothing changes for it, as for a field scheme no live
  // project uses, whether it lists deleted projects or none at all
  if (workflowInNoLiveProject(ix, ref.workflowId)) {
    const listed = ix.workflowsById.get(ref.workflowId)?.projectIds ?? [];
    const why = listed.length === 0
      ? `no project uses workflow ${W}`
      : `no live project uses workflow ${W} (the projects it lists, ${listed.join(', ')}, are not live)`;
    return verdict('workflows', 'NONE', open.rule, subject,
      `Nothing changes: ${why}, so transition ${t} runs in no live project`,
      'Not affected: no live project uses this workflow');
  }
  // which projects use the workflow is not known: what the rule does is said as holding where it runs; the sentence
  // says the read failed only when the crawl said so (usageUnreadWords)
  const why = workflowUsageUnreadWhy(ix, ref.workflowId);
  if (why !== null) {
    const unread = why === 'failed'
      ? `${usageUnreadWords(why, W)}, so whether any project runs transition ${t} is not known`
      : `workflow ${W} lists no project, but the workflows stage did not keep all its warnings, so whether its projects were read, and so whether any project runs transition ${t}, is not known`;
    const text = open.consequence(t, name, unread);
    return verdict('workflows', 'MAY_CHANGE', open.rule, subject,
      kind === 'otherValidator' ? text : `If a project uses workflow ${W}, ${lowerFirst(text)}`,
      DELETE_RULE_UNREAD_SUMMARIES[kind](ref.transitionName, name, why));
  }
  const without = ruleProjectsWithoutField(ix, ref, field);
  if (without.length === 0) return verdict('workflows', open.effect, open.rule, subject, ruleConsequenceWhenGone(ix, ref, name), ruleSummaryWhenGone(ref, name));
  const all = workflowProjectIds(ix, ref.workflowId);
  const withField = all.filter((p) => !without.includes(p));
  const outKeys = ix.projectKeys(without).join(', ');
  const where = `${outKeys}, where the field is not available`;
  if (kind === 'requiredValidator') {
    const skips = `in ${where}, the validator already lets the transition through without a value (seen when a field was outside the project's field scheme, whatever ignoreContext says)`;
    if (withField.length === 0) {
      // the validator's own verdict: a post function or condition on the same transition may still change it, and the
      // transition's one item joins this sentence to theirs
      return verdict('workflows', 'NONE', open.rule, subject,
        `Nothing changes for this validator: workflow ${W} is used in ${outKeys}; ${skips}, so deleting the field does not change what this validator checks`,
        fit(`Not affected: the validator already skips the field in ${outKeys}`, 'Not affected: the validator already skips the field there'));
    }
    const inKeys = ix.projectKeys(withField).join(', ');
    return verdict('workflows', open.effect, open.rule, { ...subject, projectKeys: ix.projectKeys(withField) },
      open.consequence(t, name, `workflow ${W} is used in ${inKeys}; ${skips}`),
      fit(...named(name, (f) => `${ref.transitionName} stops requiring ${f} in ${inKeys} while the field is in the trash`), ruleSummaryWhenGone(ref, name)));
  }
  const used = `workflow ${W} is used in ${ix.projectKeys(all).join(', ')}`;
  if (withField.length === 0 && (kind === 'postFunction' || kind === 'condition')) {
    // no project of the workflow has the field: the row rests only on what was not tested
    const outside = DELETE_RULE_OUTSIDE_VERDICTS[kind];
    return verdict('workflows', outside.effect, outside.rule, subject, outside.consequence(t, name, where, used), outside.summary(ref.transitionName, name, outKeys));
  }
  const notTested = kind === 'postFunction' ? `whether it also fails in ${where}, was not tested`
    : kind === 'condition' ? `whether it is also hidden in ${where}, was not tested`
      : `in ${where}, what the validator checks was not tested either`;
  return verdict('workflows', open.effect, open.rule, subject, open.consequence(t, name, `${used}; ${notTested}`), ruleSummaryWhenGone(ref, name));
}

/** The summary of ruleConsequenceWhenGone. */
export function ruleSummaryWhenGone(ref: WorkflowRuleRef, fieldName: string): string {
  return DELETE_RULE_VERDICTS[ruleCaseOf(ref)].summary(ref.transitionName, fieldName);
}

export function deleteItems(ix: SnapshotIndex, field: FieldRec): ImpactItem[] {
  const items: ImpactItem[] = [];
  const name = field.name;

  // on a field-schemes site the row names the projects where the field is available; values stored in a project whose
  // field scheme no longer holds the field are hidden there but still match JQL [E2], and the snapshot cannot see them
  const where = ix.fieldProjectIds(field.id);
  const elsewhere = ix.fieldModel === 'fieldSchemes' && ix.snapshot.projects.some((p) => !p.simplified && !where.includes(p.id));
  items.push(verdict('data', 'BREAKS', 'F-11',
    withValuesSearch(issuesSubject(ix, field, where, `Issues may hold values in ${q(name)}`), field),
    `Values stop showing and editing at once (${TRASHED_BY_ID_AT_FIRST}; ${TRASHED_BY_ID_LATER}); the field and its values sit in the custom-field trash for 60 days and can be restored with all data, then are deleted for good${elsewhere ? `; ${HIDDEN_VALUES_ELSEWHERE}` : ''}`,
    'Values stop showing at once, and can be restored from the trash for 60 days'));

  // one item per JQL text; how it names the field decides what search still returns, and Jira's error quotes that clause.
  // An ORDER BY on the field next to a where clause on it adds the sort error (P1: strict validation reports both);
  // only a where clause by cf[N] may still match the stored values, so only there may the order change too
  // a cf[N] where clause that matches only issues without a value matches none [P3] (deleteCaseOf)
  // a name another custom field also answers to is expected to stay known, meaning that field (splitSharedRefs): a text
  // that names the field only so is 'byNameShared'; elsewhere such a clause is one more clause on another field
  // (jql-scope.ts namesField leaves a shared name out), and the sentence adds a note on it
  type Named = { form: DeleteJqlCase; gone: string; sortRef: JqlFieldRef | undefined; note: string; kept: string };
  const filtersNamingField = new Map<string, Named>();
  for (const source of jqlSources(ix.jqlRefsOf(field.id))) {
    const subject = jqlSourceSubject(ix, source, field);
    if (!subject) continue;
    const split = splitSharedRefs(ix, field, source.refs);
    let row: Named;
    if (split.own.length === 0) {
      row = { form: 'byNameShared', gone: sharedNameWords(split.name, split.others, split.many, 'delete'), sortRef: undefined, note: '', kept: BY_NAME_OR_KEPT };
    } else {
      const named = jqlFormOf(split.own);
      if (!named) continue;
      const jql = sourceJql(ix, source);
      const how = { form: deleteCaseOf(ix, field, named.form, jql), ref: named.ref };
      const sortRef = how.form === 'orderOnly' ? undefined : split.own.find((r) => r.place === 'orderBy');
      // a clause on the name under a NOT over a group: search treats it as unknown there, so what it keeps is said so;
      // OR-ed with the field's own cf[N] clauses, those keep their issues only at first
      const notGroup = how.form === 'byNameSome' && jql !== null && byNameClauseUse(ix, jql, field).underGroupNot;
      const byIdToo = how.form === 'byNameSome' && jql !== null && ownIdClauseUse(ix, jql, field) === 'some';
      const note = split.shared.length > 0 ? `${sharedNameNote(split.name, split.others, split.many, 'delete')}; ` : '';
      row = { form: how.form, gone: deleteJqlErrors(how, sortRef), sortRef, note, kept: notGroup ? BY_NAME_NOT_GROUP : byIdToo ? BY_NAME_OR_KEPT_BY_ID : BY_NAME_OR_KEPT };
    }
    if (source.sourceKind === 'filter') filtersNamingField.set(source.sourceId, row);
    const open = DELETE_JQL_VERDICTS[source.sourceKind][row.form];
    const restore = row.sortRef && ORDER_MAY_CHANGE.has(row.form) ? `${row.note}${DELETE_JQL_ALSO_SORTS(jqlUnknownSortError(clauseAsJiraNamesIt(row.sortRef.asWritten)))}; ${RESTORE_REPAIRS}` : `${row.note}${RESTORE_REPAIRS}`;
    items.push(verdict('jql', open.effect, open.rule, subject, open.consequence(row.gone, restore, row.kept), open.summary(name)));
  }

  for (const board of ix.snapshot.boards) {
    if (board.estimationFieldId === field.id) {
      items.push(verdict('boards', 'BREAKS', 'F-13',
        boardSubject(ix, board, `Board ${q(board.name)} estimates with ${q(name)}`, `estimationFieldId=${field.id}`),
        'The estimation statistic becomes unavailable; sprint commitment and velocity figures on the board stop',
        'Estimates stop: sprint commitment and velocity figures on the board stop'));
    }
    if (board.rankFieldId === field.id) {
      items.push(verdict('boards', 'BREAKS', 'F-13',
        boardSubject(ix, board, `Board ${q(board.name)} ranks issues with ${q(name)}`, `rankFieldId=${field.id}`),
        'The board can no longer order its backlog by rank; drag-and-drop ordering stops working',
        'The board can no longer rank its backlog, drag-and-drop ordering stops'));
    }
    const how = board.filterId !== null ? filtersNamingField.get(board.filterId) : undefined;
    if (board.filterId !== null && how !== undefined) {
      const filter = ix.filtersById.get(board.filterId);
      const open = DELETE_BOARD_VERDICTS[how.form];
      // the filter's own restore clause, with "its filter's ORDER BY ..." in place of the sort sentence a filter row gets
      const restore = how.sortRef && ORDER_MAY_CHANGE.has(how.form) ? `${how.note}its filter's ORDER BY names the field too, so the issues may come back in another order; ${RESTORE_REPAIRS}` : `${how.note}${RESTORE_REPAIRS}`;
      items.push(verdict('boards', open.effect, open.rule,
        boardSubject(ix, board, `Board ${q(board.name)} is built on filter ${q(filter?.name ?? board.filterId)}, which names ${q(name)}`, filter?.jql ?? null, field),
        open.consequence(how.gone, restore, how.kept), open.summary(name)));
    }
  }

  for (const ref of ix.ruleRefsOf(field.id)) items.push(deleteRuleRow(ix, ref, field));

  for (const rt of ix.requestTypesOf(field.id)) {
    const visible = rt.portalFieldIds.includes(field.id);
    const consequence = visible
      ? 'The form drops the field; new requests no longer capture it'
      : 'The form drops its hidden preset value for the field; new requests no longer get it';
    const summary = visible ? 'The form drops the field, new requests no longer capture it' : 'The form drops its preset value, new requests no longer get it';
    items.push(verdict('portal', 'BREAKS', 'F-12', requestTypeSubject(rt, field, ix), consequence, summary));
  }

  // one item per rule; a trigger on the field (F-07) decides the rule over its other parts (F-08)
  for (const rule of automationRules(ix.automationRefsOf(field.id))) {
    // a rule scoped only to projects that are not live runs in no live project, as a workflow no live project uses
    if (automationScopeNotLive(ix, rule.projectIds)) {
      const none = automationScopeNotLiveRow(rule.projectIds);
      items.push(verdict('automation', 'NONE', rule.refs.some((r) => r.componentKind === 'trigger') ? 'F-07' : 'F-08', withNote(automationRuleSubject(ix, rule, field), TRASHED_FIELD_NOTE), none.consequence, none.summary));
      continue;
    }
    const triggers = rule.refs.filter((r) => r.componentKind === 'trigger');
    const others = rule.refs.filter((r) => r.componentKind !== 'trigger');
    const parts: string[] = [];
    if (triggers.length > 0) parts.push(`${andList(triggers.map(componentWords))} ${triggers.length === 1 ? 'watches' : 'watch'} a field that no longer exists, so the rule stops running`);
    if (others.length > 0) parts.push(`${andList(others.map((r) => `${componentWords(r)} at ${r.path}`))} ${others.length === 1 ? 'refers' : 'refer'} to a field that no longer exists, so the action fails or the rule behaves differently`);
    const text = `${parts.join('; ')} ${RULE_NOT_RUN}`;
    // the rule was not run, so the summary keeps the sentence's own words: it stops running, or its part fails
    const summary = triggers.length > 0
      ? fit(...named(name, (f) => `The rule stops running: its trigger watches ${f}, which is deleted`), 'The rule stops running: its trigger watches a deleted field')
      : 'An action fails or the rule behaves differently: it uses a deleted field';
    items.push(verdict('automation', 'BREAKS', triggers.length > 0 ? 'F-07' : 'F-08', withNote(automationRuleSubject(ix, rule, field), TRASHED_FIELD_NOTE),
      `${text.charAt(0).toUpperCase()}${text.slice(1)}`, summary));
  }

  for (const use of ix.screenUsesOf(field.id)) {
    items.push(verdict('screens', 'COSMETIC', 'F-10', screenSubject(ix, use.screenId, field), 'The field leaves the screen while it is in the trash; restoring it puts it back',
      'The field leaves the screen, restoring it puts it back'));
  }
  for (const scheme of ix.fieldSchemesOf(field.id)) {
    // [E4] the scheme kept the field's row, without allowedOperations, while the field was in the trash; restore gave it back
    const place = `${q(scheme.name)} keeps listing the field while it is in the trash (Jira's API lists no allowed operations for that entry meanwhile), and restoring the field brings its place back as it was`;
    // a scheme no live project uses is listed but not counted (the Fields page counts only schemes with a live project)
    items.push(hasLiveProject(ix, scheme)
      ? verdict('fieldSchemes', 'COSMETIC', 'F-10', fieldSchemeSubject(ix, scheme, field), place, 'Stays listed in the scheme while the field is in the trash')
      : verdict('fieldSchemes', 'NONE', 'F-10', fieldSchemeSubject(ix, scheme, field), `${place}; no live project uses this scheme, so nobody sees a change there`,
        'Not affected: no live project uses this scheme'));
  }
  for (const item of ix.configItemsOf(field.id)) {
    items.push(verdict('fieldConfigs', 'COSMETIC', 'F-10', configItemSubject(ix, item, field), 'Its required/hidden setting disappears with the field',
      'Its required or hidden setting goes with the field'));
  }
  for (const ctx of ix.contextsOf(field.id)) {
    items.push(verdict('contexts', 'COSMETIC', 'F-10', contextSubject(ix, ctx, field),
      'The context goes to the trash with the field and is deleted for good after 60 days; restoring the field within that time should bring it back (not tested)',
      'The context goes to the trash with the field'));
  }
  return items;
}
