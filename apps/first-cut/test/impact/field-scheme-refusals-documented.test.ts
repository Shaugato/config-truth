// The resolver refuses, with BAD_REQUEST, a field-scheme change that Jira does not allow or that changes nothing (the
// scheme does not hold the field, canRemove or canChangeRequired is false, other work types, the requirement already
// set), before the engine runs. The README's resolver contract lists these refusals, and docs/field-schemes.md 4.6 says
// the engine's NONE stop rows serve only a direct impactOf caller.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { impactOf } from '../../src/impact/engine';
import { schemeChangeRefusal } from '../../src/resolver-deps';
import { QF, QS, quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8').replace(/\s+/g, ' ');

describe('field-scheme changes the resolver refuses', () => {
  const s = fs();
  const apps = s.fieldSchemes.find((x) => x.id === QS.apps)!;
  const names = new Map(s.workTypes.map((w) => [w.id, w.name]));

  it('canRemove false, canChangeRequired false and a scheme without the field are refused; the engine alone gives a NONE row', () => {
    const items = s.fieldSchemeItems.map((i) => (i.schemeId === QS.apps && i.fieldId === QF.severity ? { ...i, canRemove: false, canChangeRequired: false } : i));
    expect(schemeChangeRefusal(apps, items, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }, names)?.text).toBe('Jira does not allow removing this field from field scheme "Quillbrook Apps field scheme".');
    expect(schemeChangeRefusal(apps, items, QF.severity, { kind: 'setRequiredInFieldScheme', schemeId: QS.apps, required: false }, names)?.text).toBe('Jira does not allow changing whether this field is required in field scheme "Quillbrook Apps field scheme".');
    const lacking = { ...apps, fieldIds: apps.fieldIds.filter((f) => f !== QF.severity) };
    expect(schemeChangeRefusal(lacking, items, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }, names)).not.toBeNull();
    // what a direct engine call gives instead
    const direct = fs();
    direct.fieldSchemeItems = items;
    const rows = impactOf(direct, QF.severity, { kind: 'removeFromFieldScheme', schemeId: QS.apps }).groups.flatMap((g) => g.items);
    expect(rows.find((i) => i.area === 'fieldSchemes')?.effect).toBe('NONE');
  });

  it('the README resolver contract lists them under BAD_REQUEST', () => {
    const readme = read('README.md');
    const at = readme.indexOf('`field.impact` (a malformed change answers `BAD_REQUEST`');
    expect(at).toBeGreaterThan(0);
    const contract = readme.slice(at, readme.indexOf('`NOT_ON_THIS_SITE`', at));
    for (const words of [
      'when the scheme does not hold the field',
      "Jira does not allow the operation on the field there (the scheme item's `canRemove` or `canChangeRequired` is false)",
      'when the scheme gives the field only other work types than the change names',
      'when the field already has the asked requirement',
      '`schemeChangeRefusal` in `src/resolver-deps.ts`',
    ]) expect(contract, words).toContain(words);
  });

  it('docs/field-schemes.md 4.6 says the NONE stop rows serve only a direct impactOf call', () => {
    const doc = read('docs/field-schemes.md');
    expect(doc).toContain("are the engine's answer to a direct `impactOf` call only: the resolver's `field.impact` refuses each of these changes with `BAD_REQUEST` before the engine runs");
  });
});
