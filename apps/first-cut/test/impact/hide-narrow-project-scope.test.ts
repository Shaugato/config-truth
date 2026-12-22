// hide and narrowContext (field-configuration sites) x JQL: a filter, quick filter or board whose own project clause
// rules out every project the change reaches returns what it did, so its row is NONE and the headline does not count
// it; a text that covers some of them names only those.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { BOARD, CONFIG, F, FILTER, P, quillbrookSnapshot } from '../fixtures/snapshot';

const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const row = (r: ImpactReport, id: string): ImpactItem => all(r).find((i) => i.objectId === id)!;

describe('narrowContext Severity, keeping APPS (ITS, PAPI dropped; PDASH is team-managed)', () => {
  const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'narrowContext', keepProjectIds: [P.APPS] });

  it('filter "High severity bugs" (`project = APPS AND ...`) and its board are NONE, naming no dropped project', () => {
    const filter = row(r, FILTER.highSeverityBugs);
    expect(filter).toMatchObject({ effect: 'NONE', rule: 'F-20' });
    expect(filter.consequence).toBe('Its JQL covers only APPS, not ITS, PAPI, the projects that lose the field, so what it returns does not change');
    expect(filter.summary).toBe('Not affected: the JQL covers none of the projects the change reaches');
    const board = row(r, BOARD.appsBugs);
    expect(board).toMatchObject({ effect: 'NONE', rule: 'F-20' });
    expect(board.consequence).toBe('The board shows what its filter returns: its JQL covers only APPS, not ITS, PAPI, the projects that lose the field, so what the board shows does not change');
    expect(summaryFits(board.summary)).toBe(true);
  });

  it('filter "Open Sev-1 incidents" (`project = ITS AND ...`) names only ITS of the dropped projects', () => {
    const filter = row(r, FILTER.openSev1);
    expect(filter).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-20' });
    expect(filter.consequence).toMatch(/^Issues in ITS may keep matching clauses on the field or stop matching/);
    expect(filter.consequence).not.toContain('PAPI');
  });

  it('the headline counts neither the filter nor its board', () => {
    const noneRows = all(r).filter((i) => i.effect === 'NONE' && (i.area === 'jql' || i.area === 'boards')).map((i) => i.objectId);
    expect(noneRows).toEqual([FILTER.highSeverityBugs, BOARD.appsBugs]);
    // the two NONE rows are not among the things that may change
    expect(r.headline).toBe('Narrowing the context of "Severity" to APPS breaks 3 things across 1 project (any values stored in 2 projects); 8 things may change. Jira documents that it refuses to delete a global context or limit it to projects (CHANGE-3019), so it may refuse this change.');
  });
});

describe('hide Severity', () => {
  it('in "ITS incident fields" (ITS only): `project = APPS` filter and board are NONE', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'hide', configId: CONFIG.itsIncident });
    const filter = row(r, FILTER.highSeverityBugs);
    expect(filter).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    expect(filter.consequence).toBe('Its JQL covers only APPS, not ITS, the project using "ITS incident fields", so what it returns does not change');
    expect(row(r, BOARD.appsBugs)).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    // `project = ITS` stays MAY_CHANGE
    expect(row(r, FILTER.openSev1)).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29' });
  });

  it('in "Default Field Configuration" (APPS only): `project = ITS` filter is NONE', () => {
    const r = impactOf(quillbrookSnapshot(), F.severity, { kind: 'hide', configId: CONFIG.defaultConfig });
    expect(row(r, FILTER.openSev1)).toMatchObject({ effect: 'NONE', rule: 'F-29' });
    expect(row(r, FILTER.openSev1).consequence).toBe('Its JQL covers only ITS, not APPS, the project using "Default Field Configuration", so what it returns does not change');
    expect(row(r, FILTER.highSeverityBugs)).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-29' });
  });

  it('a filter covering some of the projects using the configuration names only those', () => {
    const s = quillbrookSnapshot();
    s.fieldConfigSchemes = s.fieldConfigSchemes.map((x) => (x.configIds.includes(CONFIG.itsIncident) ? { ...x, projectIds: [...new Set([...x.projectIds, P.PAPI])] } : x));
    const r = impactOf(s, F.severity, { kind: 'hide', configId: CONFIG.itsIncident });
    const filter = row(r, FILTER.openSev1);
    expect(filter.effect).toBe('MAY_CHANGE');
    expect(filter.consequence).toBe('Hidden fields are dropped from the search index (Atlassian KB), so its clauses on "Severity" may match no issues from ITS, which uses "ITS incident fields" (not tested; its JQL covers no other project using it)');
  });

  it('README rows say the project clause is read', () => {
    const readme = read('README.md');
    expect(readme).toContain('| hide | jql, boards | each filter, quick filter or sub-filter naming the field, and each board built on such a filter, whose JQL can return issues from a project using the configuration');
    expect(readme).toContain('| narrowContext | jql, boards | each filter, quick filter or sub-filter naming the field, and each board built on such a filter, whose JQL can return issues from a dropped project');
  });
});
