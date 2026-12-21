// Regression tests for the impact engine.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { addWarning } from '../../src/crawl/shared';
import { clauseAsJiraNamesIt } from '../../src/impact/change-delete';
import { fieldSummaries, impactOf } from '../../src/impact/engine';
import { buildIndex as buildIx } from '../../src/impact/index';
import { ownIdClauseUse, writtenName } from '../../src/impact/jql-scope';
import { summaryFits } from '../../src/impact/summary';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import type { Snapshot } from '../../src/model/types';
import { fixtureSnapshot } from '../../ui/src/fixture-snapshot';
import { QBOARD, QF, QFILTER, QP, QRT, QS, QSCREEN, WORKFLOW, WT, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const one = (r: ImpactReport, kind: string, id: string): ImpactItem[] => all(r).filter((i) => i.objectKind === kind && i.objectId === id);
// line breaks in the prose are read as spaces
const README = readFileSync(new URL('../../README.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
const DOC = readFileSync(new URL('../../docs/field-schemes.md', import.meta.url), 'utf8').replace(/\s+/g, ' ');
const owner = { sharing: 'private', sharedProjectIds: [], favouritedCount: 0, subscriptionCount: 0 };

function withFilter(s: Snapshot, id: string, jql: string, refs: { fieldId: string; form: 'NAME' | 'ID'; asWritten: string; place: 'where' | 'orderBy' }[]): Snapshot {
  s.filters.push({ id, name: `Probe ${id}`, jql, ...owner } as never);
  for (const r of refs) s.jqlFieldRefs.push({ sourceKind: 'filter', sourceId: id, subId: null, ...r });
  return s;
}

/** The fixture as if one field's screen list had failed: its rows are gone and the screens stage warns for it. */
function screensUnread(fieldId: string, s: Snapshot = fs()): Snapshot {
  s.screenFieldUses = s.screenFieldUses.filter((u) => u.fieldId !== fieldId);
  const warnings: string[] = [];
  addWarning(warnings, `screens: 400 on /rest/api/3/field/${fieldId}/screens; the screens of ${fieldId} could not be listed (locked or unsupported field)`);
  s.stages.screens.warnings = warnings;
  return s;
}

function everySummaryFits(r: ImpactReport): void {
  for (const i of all(r)) expect(summaryFits(i.summary), i.summary).toBe(true);
}

describe('renaming a field to a name another field answers to in JQL', () => {
  // the rename-clash test, on the page fixture and on the field-schemes fixture
  for (const [label, snap] of [['page fixture', fixtureSnapshot], ['field-schemes fixture', fs]] as const) {
    for (const newName of ['Customer impact', 'customer IMPACT']) {
      it(`${label}, "${newName}": filter 10053, whose where clause says "Customer impact", does not claim the same issues come back`, () => {
        const r = impactOf(snap(), QF.severity, { kind: 'rename', newName });
        const f = one(r, 'filter', QFILTER.byImpact);
        expect(f).toHaveLength(1);
        const row = f[0]!;
        expect(row.effect).toBe('MAY_CHANGE');
        expect(row.rule).toBe('F-16');
        expect(row.summary).not.toMatch(/same issues/i);
        expect(row.consequence).not.toMatch(/same issues come back/i);
        expect(row.consequence).toContain('says "Customer impact", which today means "Customer impact" (customfield_10115)');
        expect(row.consequence).toMatch(/not tested/);
        // the sort part of its own row is kept
        expect(row.consequence).toContain('still sorts by the old name');
        everySummaryFits(r);
      });
    }
    it(`${label}: a new name no other field has leaves filter 10053 on its ORDER-BY-only F-01 row`, () => {
      const row = one(impactOf(snap(), QF.severity, { kind: 'rename', newName: 'Incident severity' }), 'filter', QFILTER.byImpact)[0]!;
      expect(row.rule).toBe('F-01');
      expect(row.summary).toBe('The same issues come back, maybe in another order');
    });
  }

  it('Severity to "Target release date": filter 10056 and board 43, which say that name, each get a MAY_CHANGE F-16 row', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'rename', newName: 'Target release date' });
    const filter = one(r, 'filter', QFILTER.nextRelease);
    const board = one(r, 'board', QBOARD.platform);
    expect(filter.map((i) => `${i.effect} ${i.rule}`)).toEqual(['MAY_CHANGE F-16']);
    expect(board.map((i) => `${i.effect} ${i.rule}`)).toEqual(['MAY_CHANGE F-16']);
    expect(filter[0]!.consequence).toBe('The JQL says "Target release date", which today means "Target release date" (customfield_10118); after the rename two custom fields answer to that name, and what Jira then matches (either field, or a validation error asking for cf[N]) was not tested, so what it returns may change');
    expect(board[0]!.summary).toBe('Its filter says a name two fields will share: the board may change (not tested)');
    // filter 10053 says neither name: its own ORDER-BY-only row stands
    expect(one(r, 'filter', QFILTER.byImpact)[0]!.summary).toBe('The same issues come back, maybe in another order');
    // the generic row stays, for smart values and JQL written later
    const generic = all(r).find((i) => i.objectKind === 'issues' && i.objectId === QF.targetRelease)!;
    expect(generic.consequence).toContain('each filter, quick filter and board whose JQL already says it has its own item');
    everySummaryFits(r);
  });
});

describe('renaming a field to the name a board\'s filter uses names that board', () => {
  for (const from of [QF.targetRelease, QF.customerImpact]) {
    it(`${from} renamed to "Severity": filter 10052 and board 42 each get a MAY_CHANGE F-16 row`, () => {
      const r = impactOf(fs(), from, { kind: 'rename', newName: 'Severity' });
      expect(one(r, 'filter', QFILTER.openS1).map((i) => `${i.effect} ${i.rule} ${i.summary}`)).toEqual(['MAY_CHANGE F-16 It says a name two fields will share: results may change (not tested)']);
      const board = one(r, 'board', QBOARD.incident);
      expect(board.map((i) => `${i.effect} ${i.rule}`)).toEqual(['MAY_CHANGE F-16']);
      expect(board[0]!.what).toContain('which says "Severity", the name of "Severity"');
      expect(board[0]!.consequence).toContain("The board's filter says \"Severity\", which today means \"Severity\" (customfield_10114)");
      expect(board[0]!.projectKeys).toEqual(['APPS', 'ITS']);
    });
  }
});

describe('the rename F-16 clash matches other custom fields by JQL clause names only', () => {
  function withAtlassianProject(): Snapshot {
    const s = fs();
    const sev = s.fields.find((f) => f.id === QF.severity)!;
    s.fields.push({ ...sev, id: 'customfield_10042', name: 'Project', clauseNames: ['cf[10042]', 'Project[AtlassianProject]'] });
    return s;
  }
  it('Severity to "Project": only the system-field row, no "ambiguous" row for customfield_10042', () => {
    const r = impactOf(withAtlassianProject(), QF.severity, { kind: 'rename', newName: 'Project' });
    const f16 = all(r).filter((i) => i.rule === 'F-16');
    expect(f16.map((i) => i.objectId)).toEqual(['project']);
    expect(all(r).some((i) => i.consequence.includes('become ambiguous'))).toBe(false);
  });
  it('a custom field that shows the new name only as its display name (no system field has it) gets a smart-value row, not a JQL one', () => {
    const s = fs();
    const sev = s.fields.find((f) => f.id === QF.severity)!;
    // no clause names and no JQL searcher (as Jira lists Responders): JQL cannot name it. With a searcher the crawl
    // matches it by display name, so it is a JQL clash (test/impact/unlisted-field-jql-names.test.ts)
    s.fields.push({ ...sev, id: 'customfield_10900', name: 'Impact level', clauseNames: [], searcherKey: null });
    const r = impactOf(s, QF.severity, { kind: 'rename', newName: 'Impact level' });
    const row = all(r).find((i) => i.objectId === 'customfield_10900')!;
    expect(row.effect).toBe('MAY_CHANGE');
    expect(row.consequence).toBe('Its JQL clause names (none) do not include that name, so JQL that says "Impact level" is expected to mean the renamed field; what smart values that say it resolve to was not tested');
    expect(row.summary).toBe('Another field shows that name: smart values using it may be ambiguous (not tested)');
  });
});

describe('Jira\'s quoted error text names the field unquoted and unescaped', () => {
  it('single quotes, backslash escapes and \\uXXXX are removed as strict validation did (probe4/probe5)', () => {
    expect(clauseAsJiraNamesIt("'Nonexistent zq field'")).toBe('Nonexistent zq field');
    expect(clauseAsJiraNamesIt('Nonexistent\\ zq\\ field')).toBe('Nonexistent zq field');
    expect(clauseAsJiraNamesIt('"Nonexistent\\ zq\\ field"')).toBe('Nonexistent zq field');
    expect(clauseAsJiraNamesIt('Nonexistent\\u0020zq')).toBe('Nonexistent zq');
    expect(clauseAsJiraNamesIt("'Customer impact'")).toBe('Customer impact');
    expect(clauseAsJiraNamesIt('Customer\\ impact')).toBe('Customer impact');
    expect(clauseAsJiraNamesIt('"Customer\\ impact"')).toBe('Customer impact');
    // kept as written
    expect(clauseAsJiraNamesIt('cf[10114]')).toBe('cf[10114]');
    expect(clauseAsJiraNamesIt(' Severity ')).toBe('Severity');
    expect(writtenName('"Say \\"hi\\""')).toBe('Say "hi"');
  });
  it('delete: a filter with a single-quoted name quotes "Field \'Customer impact\' does not exist ..."', () => {
    const s = withFilter(fs(), '10091', "project = PAPI AND 'Customer impact' = 'All customers'", [{ fieldId: QF.customerImpact, form: 'NAME', asWritten: "'Customer impact'", place: 'where' }]);
    const row = one(impactOf(s, QF.customerImpact, { kind: 'delete' }), 'filter', '10091')[0]!;
    expect(row.consequence).toContain(`Jira's JQL validation reports "Field 'Customer impact' does not exist or you do not have permission to view it."`);
  });
  it('rename: an escaped name in ORDER BY quotes "Not able to sort using field \'Customer impact\'."', () => {
    const s = withFilter(fs(), '10092', 'project = APPS ORDER BY Customer\\ impact ASC', [{ fieldId: QF.customerImpact, form: 'NAME', asWritten: 'Customer\\ impact', place: 'orderBy' }]);
    const row = one(impactOf(s, QF.customerImpact, { kind: 'rename', newName: 'Impact' }), 'filter', '10092')[0]!;
    expect(row.consequence).toContain(`"Not able to sort using field 'Customer impact'."`);
  });
});

describe('delete or rename of a field whose name another custom field shares', () => {
  function sharedSeverity(): Snapshot {
    const s = fs();
    const sev = s.fields.find((f) => f.id === QF.severity)!;
    s.fields.push({ ...sev, id: 'customfield_10999', clauseNames: ['cf[10999]', 'Severity', 'Severity[Select List (single choice)]'] });
    const note = 'the name belongs to 2 custom fields; Jira resolves which one the query means';
    for (const ref of [...s.jqlFieldRefs.filter((r) => r.fieldId === QF.severity && r.form === 'NAME')]) {
      // the crawl's note (src/crawl/jql-refs.ts refsOf); the snapshot type does not declare it
      (ref as { note?: string }).note = note;
      s.jqlFieldRefs.push({ ...ref, fieldId: 'customfield_10999' });
    }
    return s;
  }
  it('delete: filter 10052 and board 42 are MAY_CHANGE F-06, with no "does not exist" or "returns no issues"', () => {
    const r = impactOf(sharedSeverity(), QF.severity, { kind: 'delete' });
    const filter = one(r, 'filter', QFILTER.openS1)[0]!;
    expect(`${filter.effect} ${filter.rule}`).toBe('MAY_CHANGE F-06');
    expect(filter.consequence).toBe(`The filter's JQL names the field only by a name another custom field also has: "Severity" is also a JQL name of "Severity" (customfield_10999), so once this field is in the trash that name is expected to mean that field only, and the JQL to stay valid; which field Jira matched for the name before was not read, so what it returns may change (not tested); restoring the field from the trash within 60 days repairs it`);
    expect(filter.summary).toBe('The name is shared with another field: results may change (not tested)');
    const board = one(r, 'board', QBOARD.incident)[0]!;
    expect(`${board.effect} ${board.rule}`).toBe('MAY_CHANGE F-06');
    for (const i of [filter, board]) {
      expect(i.consequence).not.toContain('does not exist');
      expect(i.consequence).not.toContain('returns no issues');
    }
    // filter 10053 still names the field by cf[10114]: its cf[N] row stands, with a note on the shared ORDER BY name
    const byImpact = one(r, 'filter', QFILTER.byImpact)[0]!;
    expect(byImpact.effect).toBe('BREAKS');
    expect(byImpact.consequence).toContain('it also says "Severity", a JQL name "Severity" (customfield_10999) also has, which once this field is in the trash is expected to mean that field only (not tested)');
    expect(byImpact.consequence).not.toContain("Not able to sort using field 'Severity'");
    everySummaryFits(r);
  });
  it('rename: filter 10052 and board 42 are MAY_CHANGE F-01 and do not say the old name becomes unknown', () => {
    const r = impactOf(sharedSeverity(), QF.severity, { kind: 'rename', newName: 'Severity level' });
    const filter = one(r, 'filter', QFILTER.openS1)[0]!;
    expect(`${filter.effect} ${filter.rule}`).toBe('MAY_CHANGE F-01');
    expect(filter.consequence).toMatch(/^The JQL still says the old name, but "Severity" is also a JQL name of "Severity" \(customfield_10999\), so once this field is renamed/);
    const board = one(r, 'board', QBOARD.incident)[0]!;
    expect(`${board.effect} ${board.rule} ${board.summary}`).toBe('MAY_CHANGE F-01 The board may show other issues: the old name is shared (not tested)');
    for (const i of [filter, board]) expect(i.consequence).not.toContain('does not exist');
    everySummaryFits(r);
  });
  it('a name no other field has keeps the BREAKS by-name rows', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'delete' });
    expect(one(r, 'filter', QFILTER.openS1)[0]!.consequence).toContain('does not exist');
  });
});

describe('a by-name clause OR-ed only with the same field\'s cf[N] clause', () => {
  it('delete: `Severity = x OR cf[10114] = y` may keep issues at first and later return none (byNameById), never "still return their issues"', () => {
    const s = withFilter(fs(), '10093', 'project = APPS AND (Severity = "S1 Critical" OR cf[10114] = "S2 Major")', [
      { fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' }, { fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' }]);
    const r = impactOf(s, QF.severity, { kind: 'delete' });
    const row = one(r, 'filter', '10093')[0]!;
    expect(`${row.effect} ${row.rule}`).toBe('BREAKS F-06');
    expect(row.summary).toBe('JQL stops validating, and it may later return no issues');
    expect(row.consequence).toContain('every other issue it matches must pass a clause on the same field by cf[N]');
    expect(row.consequence).toContain('so the filter may keep those issues at first and later return none');
    expect(row.consequence).not.toContain('still return their issues');
    const sev = s.fields.find((f) => f.id === QF.severity)!;
    // the reported Q2 shape: every match needs the AND-ed cf[N] clause, which later matches nothing
    expect(ownIdClauseUse(buildIx(s), 'cf[10114] is EMPTY AND (Severity = x OR priority = Highest)', sev)).toBe('all');
    expect(ownIdClauseUse(buildIx(s), 'Severity = x OR cf[10114] = y OR priority = Highest', sev)).toBe('some');
    expect(ownIdClauseUse(buildIx(s), 'Severity = x OR priority = Highest', sev)).toBe('none');
  });
  it('delete: with a clause on another field in the OR too, the row says the cf[N] clauses may later match nothing', () => {
    const s = withFilter(fs(), '10094', 'project = APPS AND (Severity = "S1 Critical" OR cf[10114] = "S2 Major" OR priority = Highest)', [
      { fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' }, { fieldId: QF.severity, form: 'ID', asWritten: 'cf[10114]', place: 'where' }]);
    const row = one(impactOf(s, QF.severity, { kind: 'delete' }), 'filter', '10094')[0]!;
    expect(row.consequence).toContain('the clauses OR-ed with it on other fields still return their issues');
    expect(row.consequence).toContain('its clauses on the same field by cf[N] may keep matching at first');
  });
  it('an OR with only other fields keeps the earlier sentence', () => {
    const s = withFilter(fs(), '10095', 'project = APPS AND (Severity = "S1 Critical" OR priority = Highest)', [{ fieldId: QF.severity, form: 'NAME', asWritten: 'Severity', place: 'where' }]);
    const row = one(impactOf(s, QF.severity, { kind: 'delete' }), 'filter', '10095')[0]!;
    expect(row.consequence).toContain('a clause on that name matches no issue, but the clauses OR-ed with it still return their issues (seen for a trashed and a never-existing field)');
  });
});

describe('make required or optional with the field\'s screens not listed', () => {
  it('Customer impact required in 36: Start work gets a MAY_CHANGE F-26 row that says its screen was not checked; the headline counts it', () => {
    const r = impactOf(screensUnread(QF.customerImpact), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    const t = one(r, 'transition', `${WORKFLOW}/21`);
    expect(t.map((i) => `${i.effect} ${i.rule}`)).toEqual(['MAY_CHANGE F-26']);
    expect(t[0]!.consequence).toBe('Transition "Start work" in APPS shows screen "Quillbrook incident screen"; the crawl could not list which screens hold the field, so whether that screen holds "Customer impact", and so whether completing "Start work" will ask for a value on issues without one, is not known');
    expect(t[0]!.summary).toBe('Whether Start work will ask for Customer impact is not known (screens not listed)');
    const live = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    expect(r.totals.MAY_CHANGE).toBe(live.totals.MAY_CHANGE);
  });
  it('Severity required in 35: the validator row never says "adds nothing there"', () => {
    const r = impactOf(screensUnread(QF.severity), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const v = one(r, 'workflowRule', `${WORKFLOW}/21/validator/system:validate-field-value`).concat(all(r).filter((i) => i.rule === 'FS-01' && i.area === 'workflows'));
    expect(v.length).toBeGreaterThan(0);
    for (const i of v) {
      expect(i.consequence).not.toContain('adds nothing there');
      expect(i.consequence).toContain('whether its screen "Quillbrook incident screen" now also marks the field required is not known (the crawl could not list which screens hold the field)');
    }
  });
  it('Severity optional in 36: a COSMETIC FS-02 create row per project, and the validator row says the screen was not checked', () => {
    const r = impactOf(screensUnread(QF.severity), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    const p = one(r, 'project', QP.APPS);
    expect(p.map((i) => `${i.effect} ${i.rule} ${i.summary}`)).toEqual(['COSMETIC FS-02 Creating issues in APPS no longer needs a value (create screen not checked)']);
    expect(p[0]!.consequence).toBe('Creating issues in APPS no longer needs a value; the crawl could not list which screens hold the field, so whether its create screens show the field, and stop marking it required, is not known');
    const v = all(r).filter((i) => i.area === 'workflows');
    expect(v[0]!.consequence).toContain('whether its screen "Quillbrook incident screen" stops marking the field required is not known');
  });
  it('fieldSummaries: a field whose screens were not listed reports Jira\'s screensCount, never 0', () => {
    const s = screensUnread(QF.severity);
    s.fields.find((f) => f.id === QF.severity)!.screensCount = 1;
    expect(fieldSummaries(s).find((x) => x.field.id === QF.severity)!.counts.screens).toBe(1);
    // listed screens are counted as before
    expect(fieldSummaries(fs()).find((x) => x.field.id === QF.severity)!.counts.screens).toBe(1);
  });
  it('README rows say it', () => {
    expect(README).toContain('When the crawl could not list which screens hold the field, every transition with a recorded screen in a workflow of R gets this row');
    expect(README).toContain('"whether its screen ... now also marks the field required is not known"');
    expect(DOC).toContain('whether its create screens show the field, and stop marking it required, is not known');
  });
});

describe('removing a field from some work types says the validator skip was seen for a whole-scheme removal only', () => {
  it('Severity off Bug in 36: Start work MAY_CHANGE F-09, sentence and summary hedged', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps, workTypeIds: [WT.bug] });
    const v = all(r).find((i) => i.area === 'workflows' && i.consequence.includes('Start work'))!;
    expect(`${v.effect} ${v.rule}`).toBe('MAY_CHANGE F-09');
    expect(v.consequence).toBe('Transition "Start work" in APPS is expected to stop requiring "Severity" on "Bug" issues: Jira skipped a field the project\'s field scheme did not hold, whatever ignoreContext said, when the field left a project\'s whole field scheme (a removal from some work types was not tested); on other work types it still requires it (which work type uses which workflow was not read)');
    expect(v.summary).toBe('Start work may stop requiring Severity on "Bug" issues in APPS (not tested)');
    // the whole-scheme removal keeps the sentence E2/E3 settled
    const whole = all(impactOf(fs(), QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps })).find((i) => i.area === 'workflows' && i.consequence.includes('Start work'))!;
    expect(whole.consequence).toBe('Transition "Start work" in APPS no longer requires "Severity": Jira skips a field the project\'s field scheme does not hold, whatever ignoreContext says');
  });
});

describe('the make-required headline when only the data row may change', () => {
  it('says the issues "now lack a required value", never that they "may need one"', () => {
    const r = impactOf(fs(), QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    expect(r.headline).toMatch(/breaks 2 things across 2 projects; any issues without a value in 2 projects now lack a required value\.$/);
    expect(r.headline).not.toContain('may need one');
  });
  it('README and docs/field-schemes.md document every form', () => {
    for (const text of [README, DOC]) {
      expect(text).toContain('(and any issues without a value in M projects)');
      expect(text).toContain('; any issues without a value in M projects now lack a required value');
      expect(text).toContain(', but any issues without a value in M projects now lack a required value');
    }
  });
});

describe('make required x a request type form that shows the field as optional', () => {
  function forms(): Snapshot {
    const s = fs();
    const rt = (id: string) => s.requestTypes.find((x) => x.id === id)!;
    rt(QRT.ask).portalFieldIds = [QF.severity]; // optional
    rt(QRT.submit).portalFieldIds = [QF.severity];
    rt(QRT.submit).requiredFieldIds = [QF.severity]; // required
    rt(QRT.report).hiddenFieldIds = [QF.severity]; // hidden preset
    return s;
  }
  it('required in 35: 37 (optional on its form) gets MAY_CHANGE F-28; 36 (required) and 39 (hidden preset) get none', () => {
    const r = impactOf(forms(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const portal = all(r).filter((i) => i.area === 'portal');
    expect(portal.map((i) => `${i.effect} ${i.rule} ${i.objectId}`)).toEqual(['MAY_CHANGE F-28 37', 'MAY_CHANGE F-28 38']);
    const ask = portal[0]!;
    expect(ask.consequence).toBe('The portal form of "Ask a question" shows "Severity" as optional; once the field scheme requires it, the form is expected to ask for it, and requests without a value are expected to be refused (Jira refused a REST create without a required field; the request type form was not tested)');
    expect(ask.summary).toBe('Its form is expected to require the field (not tested)');
  });
  it('optional in 36 for a form that shows it as required (FS-02 counterpart): MAY_CHANGE, not read whether the flag is the scheme\'s', () => {
    const s = forms();
    s.requestTypes.find((x) => x.id === QRT.submit)!.projectId = QP.APPS;
    s.requestTypes.find((x) => x.id === QRT.submit)!.projectKey = 'APPS';
    const r = impactOf(s, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    const portal = all(r).filter((i) => i.area === 'portal');
    expect(portal.map((i) => `${i.effect} ${i.rule} ${i.objectId}`)).toEqual(['MAY_CHANGE FS-02 36']);
    expect(portal[0]!.summary).toBe('Its form may stop requiring the field (not tested)');
  });
  it('README has the row', () => {
    expect(README).toContain('whose form shows the field as optional');
  });
});

describe('rename x a request type that holds the field only as a hidden preset', () => {
  it('says customers see no name, not "the form shows the new name"', () => {
    const s = fs();
    s.requestTypes.find((x) => x.id === QRT.report)!.hiddenFieldIds = [QF.severity];
    s.requestTypes.find((x) => x.id === QRT.ask)!.portalFieldIds = [QF.severity];
    const r = impactOf(s, QF.severity, { kind: 'rename', newName: 'Incident severity' });
    const hidden = one(r, 'requestType', QRT.report)[0]!;
    expect(hidden.consequence).toBe('The field is hidden on this form, so customers see no name for it; the request type holds the field by id, so its preset value is expected to stay (not tested)');
    expect(hidden.summary).toBe('Hidden on the form: customers see no name, nothing visible changes');
    expect(one(r, 'requestType', QRT.ask)[0]!.consequence).toBe('The form shows the new name unless the request type sets its own display name for the field');
  });
});

describe('every new sentence keeps the summary contract on the fixture', () => {
  it('rename clashes, shared names and unknown screens give summaries of 1-90 characters with no ";"', () => {
    everySummaryFits(impactOf(fs(), QF.targetRelease, { kind: 'rename', newName: 'Severity' }));
    everySummaryFits(impactOf(screensUnread(QF.severity), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true }));
    everySummaryFits(impactOf(screensUnread(QF.severity), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false }));
    expect(QSCREEN.incident).toBe('10062');
  });
});
