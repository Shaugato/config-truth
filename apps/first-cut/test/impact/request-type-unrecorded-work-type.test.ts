// Make required for named work types x a request type whose work type the crawl did not record: every portal row then
// holds only if the request type creates one of those work types. The condition opens the sentence (never a second
// trailing parenthetical), and the summary keeps it, so it never claims more than the consequence. A form customers
// never see keeps its own sentence (the create-screen clause, which channels use it) and its channel doubt.
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem } from '../../src/impact/types';
import { QF, QRT, QS, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const makeRequired = (s: ReturnType<typeof fs>, field: string, workTypeIds: string[]): ImpactItem[] =>
  items(impactOf(s, field, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true, workTypeIds }), 'portal');

describe('make required for W x a request type with no recorded work type', () => {
  it('its form shows the field as optional: a conditional summary, and the condition opens the sentence', () => {
    const s = fs();
    const rt = s.requestTypes.find((x) => x.id === QRT.report)!;
    rt.issueTypeId = null;
    rt.portalFieldIds = [QF.severity];
    const row = makeRequired(s, QF.severity, [WT.askQuestion]).find((i) => i.objectId === QRT.report)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-28' });
    expect(row.summary).toBe('The form may require the field if it creates "Ask a question" issues');
    expect(row.consequence).toBe('If the request type creates "Ask a question" issues: the request form of "Report an incident" shows "Severity" as optional; once the field scheme requires it, the form is expected to ask for it, and requests without a value are expected to be refused (Jira refused a REST create without a required field; the request type form was not tested); the crawl did not record its work type');
    expect(row.consequence).not.toContain(') (');
  });

  it('a long work type name: the summary falls back to one that still says the work type was not recorded', () => {
    const s = fs();
    const rt = s.requestTypes.find((x) => x.id === QRT.report)!;
    rt.issueTypeId = null;
    rt.portalFieldIds = [QF.severity];
    const row = makeRequired(s, QF.severity, [WT.submitRequest, WT.askQuestion, WT.emailed]).find((i) => i.objectId === QRT.report)!;
    expect(summaryFits(row.summary)).toBe(true);
    expect(row.summary).toBe('The form may require the field (its work type was not recorded)');
  });

  it('no request type group, field not on its form: the channel doubt stays in the summary, the create-screen clause in the sentence', () => {
    const s = fs();
    s.requestTypes.find((x) => x.id === QRT.emailed)!.issueTypeId = null;
    const row = makeRequired(s, QF.effortPoints, [WT.submitRequest]).find((i) => i.objectId === QRT.emailed)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-28' });
    expect(row.summary).toBe('If a channel uses its form, its requests may be refused (its work type was not recorded)');
    expect(row.consequence.startsWith('If the request type creates "Submit a request or incident" issues: the request form of "Emailed request" does not show the field, which becomes required: ')).toBe(true);
    expect(row.consequence).toContain('the create screen of ITS ("Quillbrook incident screen") does not show the field either');
    expect(row.consequence).toContain('which channels use this form (email, if one is set up) was not read');
    expect(row.consequence.endsWith('; the crawl did not record its work type')).toBe(true);
  });

  it('a short work type name keeps it in the no-group summary', () => {
    const s = fs();
    s.requestTypes.find((x) => x.id === QRT.emailed)!.issueTypeId = null;
    const row = makeRequired(s, QF.effortPoints, [WT.task]).find((i) => i.objectId === QRT.emailed)!;
    expect(row.summary).toBe('If it creates "Task" issues and a channel uses its form, requests may be refused');
  });

  it('a portal form keeps its own conditional summary', () => {
    const s = fs();
    s.requestTypes.find((x) => x.id === QRT.submit)!.issueTypeId = null;
    const row = makeRequired(s, QF.effortPoints, [WT.task]).find((i) => i.objectId === QRT.submit)!;
    expect(row).toMatchObject({ effect: 'MAY_CHANGE', rule: 'F-28', summary: 'Requests may be refused if it creates "Task" issues' });
  });
});
