// Delete x a free-text custom field: the rows of the saved searches that use a full-text clause (`text ~`,
// `textFields ~`) keep the notes on the projects they reach, as every JQL row does, and name only the projects where an
// issue can match through the field: a full-text search matches an issue through a field only when the issue holds a
// value in it (a read-only probe on the test site, 22 Dec 2026: `project = PAPI AND text ~ "\"Accounts\""` returned no
// issue in a project whose field scheme does not hold "Affected service", and never did, while the same search found two
// in one whose scheme does). A search that can return issues only from projects where the field is not available keeps
// its row: values stored there under an earlier field scheme are hidden, yet a clause by name still matched such values
// [E2]. Automation rule JQL that searches with `text ~` is not read, and Not covered says so.
import { describe, expect, it } from 'vitest';
import { unseenProjectWarning } from '../../src/crawl/field-schemes';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import { FULL_TEXT_AUTOMATION_LINE } from '../../src/impact/text';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QBOARD, QF, QP, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const row = (r: ImpactReport, kind: ImpactItem['objectKind'], id: string): ImpactItem | undefined => all(r).find((i) => i.objectKind === kind && i.objectId === id);
const HIDDEN = '(issues in other projects may still hold hidden values in it, which JQL still matches)';

/** The fixture with one saved full-text search and a board built on it, located in PAPI. */
function withSearch(id: string, jql: string): Snapshot {
  const s = fs();
  s.filters.push({ id, name: 'Accounts mentions', jql, sharing: 'private', sharedProjectIds: [], favouritedCount: 1, subscriptionCount: 0 });
  s.boards.push({ id: '95', name: 'Accounts board', type: 'kanban', filterId: id, projectKey: 'PAPI', projectId: QP.PAPI, projectIds: [], estimationFieldId: null, rankFieldId: null, quickFilters: [], subFilterJql: null });
  return s;
}

const deleteOf = (s: Snapshot, fieldId: string = QF.affectedService): ImpactReport => impactOf(s, fieldId, { kind: 'delete' });

describe('the row keeps the notes on the projects it reaches (its own sentence no longer replaces them)', () => {
  it('a filter reaching a project the app cannot see says so and points to Not covered', () => {
    const s = withSearch('10096', 'project = ITS AND text ~ "Accounts"');
    s.filters.find((f) => f.id === '10096')!.sharedProjectIds = [QP.ITS, QP.APPS];
    s.boards = s.boards.filter((b) => b.id !== '95');
    s.projects = s.projects.filter((p) => p.id !== QP.APPS);
    s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.apps, name: 'Quillbrook Apps field scheme' }, QP.APPS, 'APPS')];
    const f = row(deleteOf(s), 'filter', '10096')!;
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['APPS', 'ITS'] });
    expect(f.what).toBe('Filter "Accounts mentions" searches with text ~, which also searches "Affected service"; APPS is a project the app cannot see (see Not covered)');
  });

  it('an unscoped filter on a field available everywhere says why it names every project, as its board does', () => {
    const s = withSearch('10096', 'text ~ "Accounts" ORDER BY created DESC');
    // Affected service held by the default scheme too: available in every project
    s.fieldSchemes!.find((x) => x.id === QS.defaultScheme)!.fieldIds.push(QF.affectedService);
    const r = deleteOf(s);
    const f = row(r, 'filter', '10096')!;
    expect(f.projectKeys).toEqual(['APPS', 'ITS', 'PAPI', 'PDASH']);
    expect(f.what).toBe('Filter "Accounts mentions" searches with text ~, which also searches "Affected service"; its JQL does not limit the projects, so it can return issues from every project');
    expect(row(r, 'board', '95')!.what).toContain('its filter does not limit the projects, so the board can show issues from every project');
  });
});

describe('the row names only the projects where an issue can match through the field', () => {
  it('an unscoped search names APPS and ITS, where "Affected service" is available, and says why, with the hidden-values clause; the board\'s location PAPI is named too, with its note', () => {
    const r = deleteOf(withSearch('10096', 'text ~ "Accounts" ORDER BY created DESC'));
    const f = row(r, 'filter', '10096')!;
    expect(f.projectKeys).toEqual(['APPS', 'ITS', 'PAPI']);
    expect(f.what).toBe(`Filter "Accounts mentions" searches with text ~, which also searches "Affected service"; its JQL can return issues from every project, but only issues in APPS, ITS, where "Affected service" is available, can match through the field ${HIDDEN}; a board built on it is located in PAPI, so the row names it too`);
    const b = row(r, 'board', '95')!;
    expect(b).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['APPS', 'ITS', 'PAPI'] });
    expect(b.what).toBe(`Board "Accounts board" is built on filter "Accounts mentions", which searches with text ~; the board can show issues from every project, but only issues in APPS, ITS, where "Affected service" is available, can match through the field ${HIDDEN}; the board is located in PAPI, so the row names PAPI too`);
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });

  it('a search limited to PAPI, where the field is not available, keeps a row on hidden values, as does the board on it', () => {
    const r = deleteOf(withSearch('10096', 'project = PAPI AND text ~ "Accounts"'));
    const f = row(r, 'filter', '10096')!;
    expect(f).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['PAPI'] });
    expect(f.what).toBe('Filter "Accounts mentions" searches with text ~, which also searches "Affected service"; its JQL can return issues from PAPI, but "Affected service" is available in none of them (issues there may still hold values hidden from an earlier field scheme, which JQL still matches)');
    expect(f.summary).toBe('Its text ~ search may stop matching hidden values of Affected service (not tested)');
    expect(f.consequence).toContain('the field is not available in any project it can return issues from, so issues there can match through it only by values hidden from an earlier field scheme');
    const b = row(r, 'board', '95')!;
    expect(b).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['PAPI'] });
    expect(b.consequence).toContain('the field is not available in any project the board can show issues from');
    expect(b.summary).toBe("Its filter's text ~ search may stop matching hidden values of the field (not tested)");
    for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
  });

  it('narrowed, it still names a project the app cannot see that it reaches, with the note', () => {
    const s = withSearch('10096', 'text ~ "Accounts"');
    s.filters.find((f) => f.id === '10096')!.sharedProjectIds = [QP.APPS];
    s.projects = s.projects.filter((p) => p.id !== QP.APPS);
    s.stages.fieldSchemes.warnings = [unseenProjectWarning({ id: QS.apps, name: 'Quillbrook Apps field scheme' }, QP.APPS, 'APPS')];
    const f = row(deleteOf(s), 'filter', '10096')!;
    expect(f.projectKeys).toEqual(['APPS', 'ITS', 'PAPI']);
    expect(f.what).toBe(`Filter "Accounts mentions" searches with text ~, which also searches "Affected service"; its JQL can return issues from every project, but only issues in ITS, where "Affected service" is available, can match through the field ${HIDDEN}; a board built on it is located in PAPI, so the row names it too; APPS is a project the app cannot see (see Not covered)`);
  });

  it('a search limited to PAPI and ITS names ITS only', () => {
    const s = withSearch('10096', 'project in (PAPI, ITS) AND text ~ "Accounts"');
    s.boards = s.boards.filter((b) => b.id !== '95');
    const f = row(deleteOf(s), 'filter', '10096')!;
    expect(f.projectKeys).toEqual(['ITS']);
    expect(f.what).toContain(`its JQL can return issues from ITS, PAPI, but only issues in ITS, where "Affected service" is available, can match through the field ${HIDDEN}`);
  });

  it('a quick filter on a board that shows only PAPI gets the hidden-values row; one on the incident board (APPS, ITS) gets the ordinary one', () => {
    const s = fs();
    s.boards.find((b) => b.id === QBOARD.papi)!.quickFilters.push({ id: '61', name: 'Accounts', jql: 'text ~ "Accounts"' });
    s.boards.find((b) => b.id === QBOARD.incident)!.quickFilters.push({ id: '62', name: 'Accounts', jql: 'text ~ "Accounts"' });
    const r = deleteOf(s);
    const papi = row(r, 'quickFilter', `${QBOARD.papi}/61`)!;
    expect(papi).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['PAPI'] });
    expect(papi.summary).toContain('hidden values of');
    const incident = row(r, 'quickFilter', `${QBOARD.incident}/62`)!;
    expect(incident).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['APPS', 'ITS'] });
    expect(incident.summary).toBe('Its text ~ search may stop matching issues through Affected service (not tested)');
  });

  it('a sub-filter that searches with text ~ on a board showing only PAPI gets the hidden-values row, opening on the sub-filter', () => {
    const s = fs();
    s.boards.find((b) => b.id === QBOARD.papi)!.subFilterJql = 'text ~ "Accounts"';
    const b = row(deleteOf(s), 'board', QBOARD.papi)!;
    expect(b).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-06', projectKeys: ['PAPI'] });
    expect(b.consequence).toMatch(/^Its sub-filter's full-text search \(text ~\) also searches the values of "Affected service"/);
    expect(b.summary).toBe("Its sub-filter's text ~ search may stop matching hidden values of the field (not tested)");
  });
});

describe('automation rule JQL that searches with text ~ is not read: Not covered says so', () => {
  it('on the delete of a free-text field with an automation export imported', () => {
    const r = deleteOf(fs());
    expect(r.notCovered).toContain(FULL_TEXT_AUTOMATION_LINE);
    expect(FULL_TEXT_AUTOMATION_LINE).toBe("Full-text searches (text ~) in automation rule JQL (JQL conditions, scheduled triggers, lookups): not read, so rules that find issues through this field's values are not listed");
  });

  it('not for a field that is not free-text, a rename, or with no export imported (that line already says rules were not read)', () => {
    expect(deleteOf(fs(), QF.severity).notCovered).not.toContain(FULL_TEXT_AUTOMATION_LINE);
    expect(impactOf(fs(), QF.affectedService, { kind: 'rename', newName: 'Service touched' }).notCovered).not.toContain(FULL_TEXT_AUTOMATION_LINE);
    const s = fs();
    s.automation = null;
    expect(deleteOf(s).notCovered).not.toContain(FULL_TEXT_AUTOMATION_LINE);
  });
});
