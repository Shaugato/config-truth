// Verdicts for narrowing a field's contexts to fewer projects (narrowContext). Field-configuration sites only: on a
// field-schemes site contexts no longer limit projects (docs/field-schemes.md 3.d), and the resolver refuses the change.
import type { FieldRec, WorkflowRuleRef } from '../model/types';
import { FIELD_SCHEMES_REFUSAL } from './field-model';
import { FIELD_SCHEMES_REFUSAL_SUMMARY, fit, keyList, named } from './summary';
import type { SnapshotIndex } from './index';
import {
  automationRuleSubject, automationRules, boardLocationOut, boardRowSubject, boardShownIds, componentWords, contextReach, contextSubject, isEditOrCreateAction,
  issuesSubject, q, requestTypeSubject, ruleRefSubject, verdict, ifWorkflowUsed, ruleHitOf,
} from './dependents';
import { jqlTextItems } from './change-screen';
import { anyMaybeLive } from './jql-scope';
import { requiresField } from './rule-words';
import type { ImpactItem } from './types';
import { FORM_LOSES_FIELD_VERDICT, GLOBAL_CONTEXT_REFUSAL, formHoldOf, JQL_OUTSIDE_CHANGE, JQL_OUTSIDE_MAYBE_LIVE, NARROW_JQL_KEEP_NONE_VERDICT, NARROW_JQL_VERDICT, NARROW_VALIDATOR_VERDICTS, RULE_NOT_RUN } from './verdicts';

/**
 * Short forms of a rule row's outcome, for ifWorkflowUsed when the row's own summary does not fit with its condition
 * (which projects use the workflow is not known).
 */
function ruleOutcomes(ref: WorkflowRuleRef, fieldName: string): string[] {
  const t = ref.transitionName;
  if (requiresField(ref)) {
    return ref.ignoreContext === true ? [...named(fieldName, (f) => `${t} stops requiring ${f} (documented, not tested)`), `${t} stops requiring the field (not tested)`]
      : ref.ignoreContext === false ? [...named(fieldName, (f) => `${t} may block issues without ${f} (not tested)`), `${t} may block (not tested)`]
        : [`${t} either stops requiring the field or blocks`];
  }
  return ref.ruleKind === 'validator' ? [`the validator on ${t} may never be satisfied`, 'the validator may never be satisfied']
    : ref.ruleKind === 'postFunction' ? [`the post function on ${t} may fail or do nothing`, 'the post function may fail or do nothing']
      : [`the condition on ${t} may never pass or always pass`, 'the condition may never pass or always pass'];
}

/** A rule on a transition of a workflow used by one of the dropped projects. */
function ruleItem(ix: SnapshotIndex, field: FieldRec, ref: WorkflowRuleRef, hit: readonly string[]): ImpactItem {
  const keys = keyList(ix.projectKeys(hit));
  const subject = { ...ruleRefSubject(ix, ref, field), projectKeys: ix.projectKeys(hit) };
  const t = q(ref.transitionName);
  if (requiresField(ref)) {
    // whether a required-field validator still bites where the context no longer applies is its ignoreContext flag
    const open = NARROW_VALIDATOR_VERDICTS[ref.ignoreContext === true ? 'on' : ref.ignoreContext === false ? 'off' : 'unknown'];
    return verdict('workflows', open.effect, open.rule, subject, open.consequence(t, keys, q(field.name)), open.summary(ref.transitionName, keys, field.name));
  }
  const effect = ref.ruleKind === 'validator'
    ? `a validator on it may never be satisfied and transition ${t} blocks`
    : ref.ruleKind === 'postFunction' ? `the post function on transition ${t} may fail or do nothing`
      : `the condition on transition ${t} may never pass or always pass`;
  const summary = ref.ruleKind === 'validator'
    ? fit(`The validator on ${ref.transitionName} may never be satisfied there`, 'The validator may never be satisfied there')
    : ref.ruleKind === 'postFunction' ? fit(`The post function on ${ref.transitionName} may fail or do nothing`, 'The post function may fail or do nothing there')
      : fit(`The condition on ${ref.transitionName} may never pass or always pass`, 'The condition may never pass or always pass there');
  return verdict('workflows', 'MAY_CHANGE', 'F-09', subject, `The field is no longer available in ${keys}; ${effect}`, summary);
}

export function narrowContextItems(ix: SnapshotIndex, field: FieldRec, keepProjectIds: readonly string[]): ImpactItem[] {
  const items: ImpactItem[] = [];
  if (ix.schemesSite) {
    // the resolver refuses this change here; if it is asked anyway, the contexts are listed and nothing else is claimed
    for (const ctx of ix.contextsOf(field.id)) items.push(verdict('contexts', 'NONE', 'F-10', contextSubject(ix, ctx, field), FIELD_SCHEMES_REFUSAL, FIELD_SCHEMES_REFUSAL_SUMMARY));
    return items;
  }
  const keep = new Set(keepProjectIds);
  const lost = ix.fieldProjectIds(field.id).filter((p) => !keep.has(p));
  const lostSet = new Set(lost);
  const lostKeys = ix.projectKeys(lost);

  for (const ctx of ix.contextsOf(field.id)) {
    const reach = contextReach(ix, ctx, field);
    const scope = reach.scope;
    const deletes = keepProjectIds.length === 0;
    // a global context the change must delete (none kept) or limit to projects (it covers a dropped project): Jira's
    // REST API documents that it refuses both from April 2026, on any site; seen refused on a field-schemes site [E6]
    const refusal = ctx.isGlobalContext && (deletes || reach.ids.some((p) => lostSet.has(p))) ? GLOBAL_CONTEXT_REFUSAL(deletes) : null;
    const after = deletes
      // Jira applies a context left with no project to every project: keeping none is deleting the field's contexts
      ? `Today the context covers ${scope}; the change deletes it, so after the change the field is available in no project`
      : `Today the context covers ${scope}; after the change the field is available only in ${keyList(ix.projectKeys(keepProjectIds))}`;
    items.push(verdict('contexts', 'COSMETIC', 'F-10', contextSubject(ix, ctx, field),
      refusal === null ? after : `${after}; ${refusal.clause}`,
      refusal !== null ? refusal.summary
        : deletes ? 'The field is then available in no project'
          : fit(`The field is then available only in ${keyList(ix.projectKeys(keepProjectIds))}`, 'The field is then available only in the projects kept')));
  }

  for (const projectId of lost) {
    const key = ix.projectKey(projectId);
    items.push(verdict('data', 'BREAKS', 'F-11',
      issuesSubject(ix, field, [projectId], `Issues in ${key} may hold values in ${q(field.name)}`),
      `Values in ${key} become invisible and unavailable: they stay stored but no longer show or edit there; whether search still matches them was not tested (see the JQL rows)`,
      fit(`Values in ${key} stay stored but no longer show or edit there`, 'Values there stay stored but no longer show or edit')));
  }

  for (const rt of ix.requestTypesOf(field.id)) {
    if (!lostSet.has(rt.projectId)) continue;
    // the JSM form was not tested, and a REST create setting a field the project no longer has was refused only on a
    // field-schemes site [E2] (FORM_LOSES_FIELD_VERDICT)
    const lost = FORM_LOSES_FIELD_VERDICT(`in ${rt.projectKey}`, field.id, formHoldOf(rt, field.id), false);
    items.push(verdict('portal', 'BREAKS', 'F-12', requestTypeSubject(rt, field, ix), lost.consequence, lost.summary));
  }

  for (const ref of ix.ruleRefsOf(field.id)) {
    // which projects use the workflow could not be read: the row is said as holding if a dropped project uses it
    const { hit, unread } = ruleHitOf(ix, ref.workflowId, lostSet);
    if (hit.length === 0) continue;
    const row = ruleItem(ix, field, ref, hit);
    items.push(unread ? ifWorkflowUsed(row, ref, ix.projectKeys(hit), field.name, unread, ruleOutcomes(ref, field.name)) : row);
  }

  // the projects a board shows: its location and Jira's board list, less any its filter or sub-filter rules out
  // (`project != PDASH`) and less its location when its filter or sub-filter names other projects only
  // (boardShownIds), so a row never says it estimates issues from a project it cannot show
  for (const board of ix.snapshot.boards) {
    if (board.estimationFieldId !== field.id && board.rankFieldId !== field.id) continue;
    const shown = boardShownIds(ix, board);
    const hit = shown.filter((p) => lostSet.has(p));
    if (hit.length === 0) {
      // its filter or sub-filter rules out or does not name its own location, a dropped project: it shows no issue from
      // there, but the location loses the field, and what Jira does with such a board was not tested
      const location = board.projectId;
      const out = boardLocationOut(ix, board);
      if (location === null || !lostSet.has(location) || shown.includes(location) || out === null) continue;
      const loc = ix.projectKey(location);
      for (const [use, id] of [['estimates with', board.estimationFieldId], ['ranks issues with', board.rankFieldId]] as const) {
        if (id !== field.id) continue;
        const what = use === 'estimates with' ? 'estimates' : 'ranking';
        items.push(verdict('boards', 'MAY_CHANGE', 'F-13',
          boardRowSubject(ix, board, `Board ${q(board.name)} ${use} ${q(field.name)} and is located in ${loc}`, `${use === 'estimates with' ? 'estimationFieldId' : 'rankFieldId'}=${field.id}`, [location]),
          `The field is no longer available in ${loc}, where the board is located; ${out}, so it shows no issue from there; what Jira does with a board whose location lacks the field it ${use === 'estimates with' ? 'estimates with' : 'ranks with'} was not tested`,
          fit(`The board's location ${loc} loses the field, its effect on ${what} was not tested`, `The board's location loses the field, its effect on ${what} was not tested`)));
      }
      continue;
    }
    const where = keyList(ix.projectKeys(hit));
    if (board.estimationFieldId === field.id) {
      items.push(verdict('boards', 'BREAKS', 'F-13',
        boardRowSubject(ix, board, `Board ${q(board.name)} estimates with ${q(field.name)} (shows issues from ${where})`, `estimationFieldId=${field.id}`, hit),
        `The field is no longer available in ${where}; the estimation statistic becomes unavailable there`,
        fit(`Estimates stop for issues in ${where}`, 'Estimates stop for issues in the dropped projects')));
    }
    if (board.rankFieldId === field.id) {
      items.push(verdict('boards', 'BREAKS', 'F-13',
        boardRowSubject(ix, board, `Board ${q(board.name)} ranks issues with ${q(field.name)} (shows issues from ${where})`, `rankFieldId=${field.id}`, hit),
        `The field is no longer available in ${where}; the board can no longer order those issues`,
        fit(`The board can no longer rank issues in ${where}`, 'The board can no longer rank issues in the dropped projects')));
    }
  }

  // a rule scoped to no project is global: it runs in the dropped projects too, though the crawl cannot tell whether it ever touches their issues
  // one item per rule: an Edit/Create action scoped to a dropped project decides it
  for (const rule of automationRules(ix.automationRefsOf(field.id))) {
    const global = rule.projectIds.length === 0;
    const hit = global ? lost : rule.projectIds.filter((p) => lostSet.has(p));
    if (hit.length === 0) continue;
    const keys = keyList(ix.projectKeys(hit));
    const thens = rule.refs.map((ref) => isEditOrCreateAction(ref) ? `${componentWords(ref)} can no longer set the field there`
      : ref.componentKind === 'trigger' ? `${componentWords(ref)} no longer fires there` : `${componentWords(ref)} on the field resolves to nothing there`);
    const then = [...new Set(thens)].join('; ');
    const setsField = rule.refs.some(isEditOrCreateAction);
    const subject = { ...automationRuleSubject(ix, rule, field), projectKeys: ix.projectKeys(hit) };
    const where = fit(`in ${keys}`, 'there');
    items.push(global
      ? verdict('automation', 'MAY_CHANGE', 'F-21', subject, `The rule is global, so it also runs in ${keys}, where the field is no longer available; ${then} ${RULE_NOT_RUN}`,
        'The global rule also runs where the field is no longer available')
      : verdict('automation', setsField ? 'BREAKS' : 'MAY_CHANGE', 'F-21', subject, `The rule runs in ${keys}, where the field is no longer available; ${then} ${RULE_NOT_RUN}`,
        setsField ? fit(`Its Edit/Create action can no longer set the field ${where}`, 'Its Edit/Create action can no longer set the field there')
          : fit(`The rule may stop firing or read nothing ${where}`, 'The rule may stop firing or read nothing there')));
  }

  // one item per JQL text, and one per board built on such a filter: each names only the dropped projects its JQL can
  // return issues from (jqlCoverIds); one that covers none of them returns what it did while some project keeps the
  // field (with none kept, whether JQL still knows the field was not tested, so the row stays MAY_CHANGE)
  if (lost.length > 0) {
    items.push(...jqlTextItems(ix, field, lost, (hit, cover, board, use, maybeLive) => {
      const keys = keyList(hit === null || hit.length === 0 ? lostKeys : ix.projectKeys(hit));
      if (keep.size === 0) {
        const open = NARROW_JQL_KEEP_NONE_VERDICT;
        const outside = hit !== null && hit.length === 0;
        return { effect: open.effect, rule: open.rule, consequence: open.consequence(keys, field.name, outside, use), summary: open.summary(keys, outside, use) };
      }
      if (hit !== null && hit.length === 0 && cover !== null) {
        const after = `, ${lost.length === 1 ? 'the project that loses' : 'the projects that lose'} the field`;
        // a value its project clause names that may be a live project the app cannot browse: that project may lose the
        // field too (a context narrowed to some projects leaves every other project out, unseen ones included)
        if (anyMaybeLive(maybeLive)) {
          const maybe = JQL_OUTSIDE_MAYBE_LIVE(board, ix.projectKeys(cover), lostKeys, after, maybeLive);
          return { effect: maybe.effect, rule: NARROW_JQL_VERDICT.rule, consequence: maybe.consequence, summary: maybe.summary };
        }
        const outside = JQL_OUTSIDE_CHANGE(board, ix.projectKeys(cover), lostKeys, after);
        return { effect: 'NONE', rule: NARROW_JQL_VERDICT.rule, consequence: outside.consequence, summary: outside.summary };
      }
      const open = NARROW_JQL_VERDICT;
      return { effect: open.effect, rule: open.rule, consequence: open.consequence(keys, field.name, use), summary: open.summary(keys, use) };
    }));
  }
  return items;
}
