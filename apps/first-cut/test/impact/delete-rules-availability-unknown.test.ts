// Delete x a workflow rule on a field-schemes site, in projects where the crawl could not tell whether the field is
// available: the field schemes were not read, or a project is on no recorded scheme. The 422 and the hidden transition
// were seen in a project whose field scheme held the field (docs/jira-behaviour-evidence.md E4); where the field is not
// available, what a post function or condition does was not tested, and a required-field validator already skips it.
// So knowing less must never give a stronger row than knowing the field is absent: with no project known to have the
// field, the rule's sentence is said as holding if the field is available there, MAY_CHANGE, and the headline does not
// count it as a break; with one known, the rule's own verdict stands and the sentence says what is not known for the rest.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { QF, QS, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const transition = (r: ImpactReport, id: string): ImpactItem => all(r).find((i) => i.objectId === `${WORKFLOW}/${id}`)!;

/** The fixture after a failed fieldSchemes stage (the consumer removes what a failed stage stored). */
function schemesUnread(): Snapshot {
  const s = fs();
  s.stages.fieldSchemes.status = 'failed';
  s.stages.fieldSchemes.error = 'Jira answered 503 on /rest/api/3/config/fieldschemes';
  s.fieldSchemes = [];
  s.fieldSchemeItems = [];
  s.workTypes = [];
  s.projectWorkTypes = [];
  return s;
}

describe('delete x workflow rules where the field schemes were not read', () => {
  const r = impactOf(schemesUnread(), QF.severity, { kind: 'delete' });

  it('the Reopen post function is MAY_CHANGE, said as holding if the field is available, with the doubt clause', () => {
    const row = transition(r, '41');
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09' });
    expect(row.consequence.startsWith('If the field is available in APPS, ITS, transition "Reopen" fails while the field is in the trash: Jira answers with a 422')).toBe(true);
    expect(row.consequence).toContain("whether the field is available there is not known (the crawl could not read the site's field schemes); where it is not, whether the transition fails was not tested");
    expect(row.summary).toBe('Reopen may fail while Severity is in the trash (availability not known)');
  });

  it('the Start work validator says the same doubt', () => {
    const row = transition(r, '21');
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-09' });
    expect(row.consequence.startsWith('If the field is available in APPS, ITS, transition "Start work" no longer requires "Severity"')).toBe(true);
    expect(row.consequence).toContain('where it is not, the validator already lets the transition through without a value');
    expect(row.summary).toBe('Start work may stop requiring Severity while it is in the trash (availability not known)');
  });

  it('the headline does not count the post function as a break', () => {
    expect(all(r).filter((i) => i.area === 'workflows' && i.effect === 'BREAKS')).toEqual([]);
    expect(r.headline).toContain('breaks 5 things');
    for (const i of all(r)) expect(summaryFits(i.summary)).toBe(true);
  });

  it('with the schemes read and Severity held in APPS and ITS, the post function still BREAKS (control)', () => {
    const row = transition(impactOf(fs(), QF.severity, { kind: 'delete' }), '41');
    expect(row.effect).toBe('BREAKS');
    expect(row.consequence).not.toContain('not known');
  });
});

describe('delete x workflow rules where one project is on no recorded field scheme', () => {
  // ITS's scheme lists no project: the crawl warns ITS has no field scheme, so availability there is unknown; APPS's holds Severity
  const s = fs();
  s.fieldSchemes = s.fieldSchemes.map((x) => (x.id === QS.its ? { ...x, projectIds: [] } : x));
  const r = impactOf(s, QF.severity, { kind: 'delete' });

  it('the post function BREAKS for APPS and says what is not known for ITS', () => {
    const row = transition(r, '41');
    expect(row.effect).toBe('BREAKS');
    expect(row.consequence).toContain('whether the field is available in ITS is not known (the crawl found no field scheme for ITS); where it is not, whether the transition fails was not tested');
    expect(row.summary).toBe('Reopen fails while Severity is in the trash');
  });
});
