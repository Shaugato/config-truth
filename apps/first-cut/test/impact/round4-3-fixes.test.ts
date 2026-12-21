// Regression tests for the impact engine.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { DELETE_RULE_VERDICTS, TRASHED_RULE_MESSAGE_SEEN, trashedRuleError } from '../../src/impact/verdicts';
import type { ImpactItem, ImpactReport } from '../../src/impact/types';
import { QF, QP, QS, QSCREEN, WORKFLOW, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';
import { items } from './helpers';

const all = (r: ImpactReport): ImpactItem[] => r.groups.flatMap((g) => g.items);
const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');

describe('the delete x post function row says the 422 text was seen for another field', () => {
  it('Severity delete: the Reopen post function row quotes the text with Severity put in and says where that wording was seen', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'delete' });
    const reopen = items(r, 'workflows').find((i) => i.effect === 'BREAKS' && i.rule === 'F-09' && i.consequence.includes('"Reopen"'));
    expect(reopen).toBeDefined();
    expect(reopen!.consequence).toContain(`Jira answers with a 422, ${trashedRuleError('Severity')} (${TRASHED_RULE_MESSAGE_SEEN})`);
    expect(TRASHED_RULE_MESSAGE_SEEN).toBe('the wording Jira gave when a post function named a different field in the trash');
    // no sentence presents the filled-in text as Jira's answer without the qualifier
    for (const item of all(r)) {
      if (item.consequence.includes('which is in the trash')) expect(item.consequence).toContain(TRASHED_RULE_MESSAGE_SEEN);
    }
    expect(DELETE_RULE_VERDICTS.postFunction.effect).toBe('BREAKS');
    // the README and the design doc say the same
    expect(read('README.md')).toContain('which is in the trash..." (that wording, seen for another field)) | BREAKS | F-09 |');
    expect(read('docs/field-schemes.md')).toContain('(seen for Vendor\n  reference only;');
  });
});

describe('making a field optional says the transition screen stops marking it required', () => {
  it('Severity optional in 36: Start work stays NONE FS-02 and its screen "Quillbrook incident screen" stops marking Severity required', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    const wf = items(r, 'workflows');
    expect(wf.map((i) => `${i.effect} ${i.rule} ${i.objectId} ${i.projectKeys.join(',')}`)).toEqual([`NONE FS-02 ${WORKFLOW}/21 APPS`]);
    expect(wf[0]?.consequence).toBe('The validator still requires the field on transition "Start work": making it optional in the scheme does not remove the validator; its screen "Quillbrook incident screen" stops marking the field required (seen in the transitions metadata), but the validator still asks for a value');
  });

  it('a validator on a transition with no screen (Resolve, Customer impact) gets no screen clause', () => {
    const s = fs();
    s.fieldSchemeItems.push({ schemeId: QS.apps, fieldId: QF.customerImpact, isRequired: true, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true });
    const r = impactOf(s, QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false });
    const resolve = items(r, 'workflows').find((i) => i.consequence.includes('"Resolve"'));
    expect(resolve).toMatchObject({ effect: 'NONE', rule: 'FS-02' });
    expect(resolve!.consequence).toBe('The validator still requires the field on transition "Resolve": making it optional in the scheme does not remove the validator');
  });
});

describe('the make-required "shows" create-screen row names its screens', () => {
  it('Severity required in 35: "The create screen of ITS ("Quillbrook incident screen") shows "Severity""', () => {
    const r = impactOf(fs(), QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.its, required: true });
    const row = items(r, 'screens').find((i) => i.effect === 'MAY_CHANGE' && i.rule === 'F-26');
    expect(row?.what).toBe('The create screen of ITS ("Quillbrook incident screen") shows "Severity"');
  });

  it('Customer impact required in 36: the APPS row names the screen too', () => {
    const r = impactOf(fs(), QF.customerImpact, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: true });
    const row = items(r, 'screens').find((i) => i.effect === 'MAY_CHANGE' && i.rule === 'F-26');
    expect(row?.what).toBe('The create screen of APPS ("Quillbrook incident screen") shows "Customer impact"');
  });

  it('a project with several create screens that all hold the field uses the plural and lists them (PAPI, Target release date)', () => {
    const s = fs();
    for (const screenId of [QSCREEN.papiDefault, QSCREEN.papiBug, QSCREEN.papiEpic]) s.screenFieldUses.push({ fieldId: QF.targetRelease, screenId });
    const r = impactOf(s, QF.targetRelease, { kind: 'setRequiredInFieldScheme', schemeId: QS.defaultScheme, required: true });
    const papi = items(r, 'screens').find((i) => i.projectKeys.join(',') === 'PAPI' && i.rule === 'F-26');
    expect(papi?.effect).toBe('MAY_CHANGE');
    expect(papi?.what).toBe('The create screens of PAPI ("PAPI: Scrum Default Issue Screen", "PAPI: Scrum Bug Screen", "PAPI: Scrum Epic Screen") show "Target release date"');
    // the BREAKS row of PDASH, whose create screen lacks it, keeps its own form
    const pdash = items(r, 'screens').find((i) => i.projectKeys.join(',') === 'PDASH' && i.rule === 'F-26');
    expect(pdash?.effect).toBe('BREAKS');
    expect(pdash?.what).toBe('The create screen of PDASH ("PDASH: Project Management Default Issue Screen") does not show "Target release date"');
    expect(QP.PAPI).toBe('10037');
  });
});

describe('context rows name the default-value setting, never a value', () => {
  it('option fields: "holds the options and default-value setting"; other fields: "holds the default-value setting"; no row says "sets the default value"', () => {
    const what = (fieldId: string): string => items(impactOf(fs(), fieldId, { kind: 'delete' }), 'contexts')[0]!.what;
    expect(what(QF.severity)).toBe('Context "Default field context for Severity" holds the options and default-value setting of "Severity" for every project, all issue types (field schemes decide where the field is available)');
    expect(what(QF.effortPoints)).toBe('Context "Default field context for Effort points" holds the default-value setting of "Effort points" for every project, all issue types (field schemes decide where the field is available)');
    for (const id of Object.values(QF)) {
      for (const kind of ['delete', 'rename'] as const) {
        const r = impactOf(fs(), id, kind === 'delete' ? { kind } : { kind, newName: 'Renamed' });
        for (const item of items(r, 'contexts')) {
          expect(item.what).not.toContain('sets the default value');
          expect(item.what).not.toContain('sets the options');
        }
      }
    }
    expect(read('README.md')).toContain("A context row says it holds the field's options and default-value setting");
  });
});

describe('README no longer says a create without this field was refused, nor "seen for a REST create"', () => {
  it('row 220 says the refusal was for a required field, in wording seen for another field; the Basis paragraph quotes the current words', () => {
    const readme = read('README.md');
    expect(readme).not.toContain('a REST create without the field was refused');
    expect(readme).not.toContain('seen for a REST create');
    expect(readme).toContain('whose form does not show the field: a REST create without a required field was refused with "<F> is required." (that wording, seen for another field)');
    expect(readme).toContain('F-26 sentences quote Jira\'s refusal as "the wording\nJira gave when a REST create left out a different required field"');
  });
});
