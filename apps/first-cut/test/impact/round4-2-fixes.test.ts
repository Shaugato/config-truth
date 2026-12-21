// Regression tests for the impact engine.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { emptyClauseUse } from '../../src/impact/jql-scope';
import { deleteCaseOf } from '../../src/impact/change-delete';
import { contextRenameWords } from '../../src/impact/change-rename';
import { REMOVE_FS_BOARD_VERDICT, REMOVE_FS_JQL_CONDITION, REMOVE_FS_JQL_VERDICT, REQUIRED_MESSAGE_SEEN } from '../../src/impact/verdicts';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QFILTER, QP, QRT, QS, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const find = (r: ImpactReport, kind: string, id: string): ImpactItem | undefined => all(r).find((i) => i.objectKind === kind && i.objectId === id);
const label = (i: ImpactItem | undefined): string => `${i?.effect} ${i?.rule} ${i?.objectId} ${i?.projectKeys.join(',')}`;
const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const owner = { sharing: 'private', favouritedCount: 0, subscriptionCount: 0 };

/** Live-like snapshot plus filter 10091 (and board 91 on it) whose JQL is given, naming Severity by cf[10114] in its where clause. */
function withIdFilter(jql: string): Snapshot {
  const s = fs();
  s.filters.push({ id: '10091', name: 'Severity by id', jql, sharedProjectIds: [], ...owner });
  s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: '10091', subId: null, fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' });
  s.boards.push({ ...s.boards[0]!, id: '91', name: 'Severity board', filterId: '10091', quickFilters: [], subFilterJql: null, estimationFieldId: null, rankFieldId: null });
  return s;
}

describe('removeFromFieldScheme NONE rows no longer say the JQL matches "the stored values" as a fact', () => {
  it('Target release date out of scheme 1: filter 10056 and board 43 say "still matches any values stored in PAPI, PDASH"', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'removeFromFieldScheme', schemeId: QS.defaultScheme });
    const filter = find(r, 'filter', QFILTER.nextRelease);
    expect(filter).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    expect(filter?.consequence).toMatch(/^The JQL stays valid and still matches any values stored in (PAPI, PDASH|PDASH, PAPI), although the field is hidden there; its ORDER BY sorts by the field too, and whether search still sorts the issues by the values hidden there was not tested$/);
    const board = find(r, 'board', QBOARD.platform);
    expect(board).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    expect(board?.consequence).toMatch(/^The board shows what its JQL returns: the JQL stays valid and still matches any values stored in (PAPI, PDASH|PDASH, PAPI), although the field is hidden there; its ORDER BY sorts by the field too, and whether search still sorts the issues by the values hidden there was not tested$/);
    for (const item of all(r)) expect(item.consequence).not.toContain('matches the stored values in');
  });

  it('the three sentences (jql, board, automation JQL condition) and the README row use the hedged words', () => {
    expect(REMOVE_FS_JQL_VERDICT.consequence('APPS')).toBe('The JQL stays valid and still matches any values stored in APPS, although the field is hidden there');
    expect(REMOVE_FS_BOARD_VERDICT.consequence('APPS')).toBe('The board shows what its JQL returns: the JQL stays valid and still matches any values stored in APPS, although the field is hidden there');
    expect(REMOVE_FS_JQL_CONDITION.kept('its condition "jira.jql.condition"', 'APPS')).toBe('its condition "jira.jql.condition" still matches any values stored in APPS (JQL kept matching after a scheme removal while another live scheme held the field)');
    const readme = read('README.md');
    expect(readme).toContain('(valid, still matches any values stored in the projects of R it covers:');
    expect(readme).toContain('it still matches any values stored there while another live scheme holds the field');
    expect(readme).not.toContain('still matches the stored values in');
  });
});

describe('making a field required lists a required-field validator that already requires it', () => {
  it('Severity required in 35: Start work gets NONE FS-01 (validator already requires it; its screen now marks it required), no MAY_CHANGE transition-screen row', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const wf = items(r, 'workflows');
    expect(wf.map(label)).toEqual([`NONE FS-01 ${WORKFLOW}/21 ITS`, `MAY_CHANGE F-26 ${WORKFLOW}/41 ITS`]);
    expect(wf[0]?.consequence).toBe('Transition "Start work" in ITS already requires "Severity" through its validator; its screen "Quillbrook incident screen" now also marks the field required (seen in the transitions metadata)');
    expect(wf[0]?.what).toContain('on transition "Start work"');
    // the opposite change lists the same validator: both directions now show it
    const back = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    // and its Reopen post function, which clears the field (SET_OPTIONAL_CLEARING_POST_FUNCTION_VERDICT)
    expect(items(back, 'workflows').map(label)).toEqual([`NONE FS-02 ${WORKFLOW}/21 APPS`, `NONE FS-02 ${WORKFLOW}/41 APPS`]);
  });

  it('a validator on a transition with no screen holding the field (Resolve, Customer impact) says the scheme adds nothing there', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    const resolve = items(r, 'workflows').find((i) => i.objectId === `${WORKFLOW}/31`);
    expect(label(resolve)).toBe(`NONE FS-01 ${WORKFLOW}/31 APPS`);
    expect(resolve?.consequence).toBe('Transition "Resolve" in APPS already requires "Customer impact" through its validator; making it required in the scheme adds nothing there');
    expect(read('README.md')).toContain('| setRequiredInFieldScheme (true) | workflows | required-field validator on the field in a workflow of R (it already requires the field on its transition;');
  });
});

describe('making a field optional lists the create screen that stops marking it required', () => {
  it('Severity optional in 36: COSMETIC FS-02 row for APPS, whose create screen shows Severity', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    const screens = items(r, 'screens');
    expect(screens.map(label)).toEqual([`COSMETIC FS-02 ${QP.APPS} APPS`]);
    expect(screens[0]?.what).toBe('The create screen of APPS ("Quillbrook incident screen") shows "Severity"');
    expect(screens[0]?.consequence).toBe('Creating issues in APPS no longer needs a value: new issues can be created without "Severity", and the create screen and Jira\'s create metadata stop marking it required');
    expect(screens[0]?.evidence).toContain('create screen "Quillbrook incident screen" via screen scheme');
    expect(r.headline).toContain('breaks nothing the crawl can see');
  });

  it('a field already optional gets no row; a field off every create screen gets no screens row', () => {
    expect(items(impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: false }), 'screens')).toEqual([]);
    const s = fs();
    // Effort points required in 36 (it is on no create screen of APPS): making it optional lists no screens row
    s.fieldSchemeItems.push({ schemeId: QS.apps, fieldId: QF.effortPoints, isRequired: true, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true });
    const r = impactOf(s, QF.effortPoints, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    expect(items(r, 'fieldSchemes')[0]).toMatchObject({ effect: 'COSMETIC', rule: 'FS-02' });
    expect(items(r, 'screens')).toEqual([]);
    expect(read('README.md')).toContain('| setRequiredInFieldScheme (false) | screens | project of R some of whose create screens show the field');
  });
});

describe('a rename does not claim the context shows the new name', () => {
  it('rename Severity: the context row names the context\'s own name and says the rename is not expected to change it', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Severity (renamed)' });
    const ctx = items(r, 'contexts');
    expect(ctx.map((i) => `${i.effect} ${i.rule} ${i.objectId}`)).toEqual(['COSMETIC F-05 10237']);
    expect(ctx[0]?.consequence).toBe('The context belongs to the field by id, so nothing breaks; its own name ("Default field context for Severity") is stored apart from the field\'s name, so the rename is not expected to change it (not tested); rename the context too if its name should match');
    for (const item of all(r)) expect(item.consequence).not.toContain('The context shows the new name');
  });

  it('a context whose name does not carry the old field name gets no "rename it too" advice', () => {
    expect(contextRenameWords('Incident projects', 'Severity')).toBe('The context belongs to the field by id, so nothing breaks; its own name ("Incident projects") is stored apart from the field\'s name, so the rename is not expected to change it (not tested)');
  });
});

describe('the required-message note no longer uses the word "form"', () => {
  it('REQUIRED_MESSAGE_SEEN and the F-28 rows of Severity required in 35', () => {
    expect(REQUIRED_MESSAGE_SEEN).toBe('the wording Jira gave when a REST create left out a different required field');
    expect(REQUIRED_MESSAGE_SEEN).not.toMatch(/\bform\b/);
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const portal = items(r, 'portal');
    expect(portal.map((i) => `${i.effect} ${i.rule} ${i.objectId}`).sort()).toEqual([`BREAKS F-28 ${QRT.submit}`, `BREAKS F-28 ${QRT.ask}`, `MAY_CHANGE F-28 ${QRT.emailed}`, `MAY_CHANGE F-28 ${QRT.report}`]);
    expect(portal.find((i) => i.objectId === QRT.ask)?.consequence).toMatch(/^Jira refuses a create without "Severity" \("Severity is required\.", the wording Jira gave when a REST create left out a different required field\), and the portal form of "Ask a question" does not show the field/);
    for (const item of all(r)) expect(item.consequence).not.toContain('message form');
  });
});

describe('delete x a cf[N] text that matches only empty issues through a negation', () => {
  it('emptyClauseUse / deleteCaseOf: NOT over a clause that only asks for a value counts as an EMPTY clause', () => {
    const ix = buildIndex(fs());
    const sev = ix.fieldsById.get(QF.severity)!;
    expect(emptyClauseUse(ix, 'project = APPS AND NOT cf[10114] is not EMPTY', sev)).toBe('all');
    expect(emptyClauseUse(ix, 'NOT cf[10114] != EMPTY', sev)).toBe('all');
    expect(emptyClauseUse(ix, 'NOT cf[10114] not in (EMPTY, NULL) AND status = Open', sev)).toBe('all');
    expect(emptyClauseUse(ix, 'NOT cf[10114] is not EMPTY OR status = Open', sev)).toBe('some');
    // not counted: NOT over an EMPTY clause (asks for a value), over a value clause, over a group
    expect(emptyClauseUse(ix, 'NOT cf[10114] is EMPTY', sev)).toBe('none');
    expect(emptyClauseUse(ix, 'NOT cf[10114] != "S1 Critical"', sev)).toBe('none');
    expect(emptyClauseUse(ix, 'NOT (cf[10114] is not EMPTY AND project = APPS)', sev)).toBe('none');
    expect(deleteCaseOf(ix, sev, 'byId', 'project = APPS AND NOT cf[10114] is not EMPTY')).toBe('byIdEmpty');
    expect(deleteCaseOf(ix, sev, 'byId', 'NOT cf[10114] != EMPTY')).toBe('byIdEmpty');
    expect(deleteCaseOf(ix, sev, 'byId', 'project = APPS AND cf[10114] is EMPTY')).toBe('byIdEmpty');
    expect(deleteCaseOf(ix, sev, 'byId', 'NOT cf[10114] is EMPTY')).toBe('byIdNotEmpty');
  });

  it('the negated text gets the same filter and board verdicts and sentences as the plain `is EMPTY` text (board BREAKS)', () => {
    const plain = impactOf(withIdFilter('project = APPS AND cf[10114] is EMPTY'), QF.severity, { kind: 'delete' });
    for (const jql of ['project = APPS AND NOT cf[10114] is not EMPTY', 'project = APPS AND NOT cf[10114] != EMPTY']) {
      const negated = impactOf(withIdFilter(jql), QF.severity, { kind: 'delete' });
      for (const [kind, id] of [['filter', '10091'], ['board', '91']] as const) {
        const want = find(plain, kind, id);
        const got = find(negated, kind, id);
        expect(want?.effect).toBe('BREAKS');
        expect(got).toMatchObject({ effect: want?.effect, rule: want?.rule, consequence: want?.consequence });
        expect(got?.consequence).not.toContain('may look unchanged');
      }
    }
    expect(read('README.md')).toContain('or a NOT over a clause that only asks for a value, such as `NOT cf[N] is not EMPTY`');
  });
});
