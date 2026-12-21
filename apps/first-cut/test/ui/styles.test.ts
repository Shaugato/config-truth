// The fields list never splits a word in the middle at Jira admin-iframe widths.
// jsdom does no layout, so this checks the rules that made it so. Measured in the built page (fixture mode, Chromium):
// at viewports 900, 980, 1040, 1180, 1280 and 1366 px no word of any cell spans two lines; the old 12% Last used column
// was 89 px at 1040 px and split "information" as "informatio" / "n".
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const CSS = readFileSync(fileURLToPath(new URL('../../ui/src/styles.css', import.meta.url)), 'utf8');
const FIELDS_PAGE = readFileSync(fileURLToPath(new URL('../../ui/src/pages/Fields.tsx', import.meta.url)), 'utf8');

/** The declarations of the first rule whose selector is exactly `selector` (in `css`, by default the whole file). */
function rule(selector: string, css: string = CSS): Record<string, string> {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const m = new RegExp(`(?:^|}|\\*/)\\s*${esc}\\s*\\{([^}]*)\\}`, 'm').exec(css);
  if (!m) throw new Error(`no rule ${selector}`);
  return Object.fromEntries(
    (m[1] ?? '')
      .split(';')
      .map((d) => d.trim())
      .filter((d) => d.includes(':'))
      .map((d) => [d.slice(0, d.indexOf(':')).trim(), d.slice(d.indexOf(':') + 1).trim()]),
  );
}
const em = (v: string | undefined): number => {
  const m = /^([\d.]+)em$/.exec(v ?? '');
  if (!m) throw new Error(`not an em width: ${v}`);
  return Number(m[1]);
};

describe('fields list column widths (styles.css)', () => {
  it('cells break a word only when it cannot fit a line of its own; only the Field cell (long ids) may break anywhere', () => {
    expect(rule('.table--fields td')['overflow-wrap']).toBe('break-word');
    expect(rule('.table--fields td.cell-field')['overflow-wrap']).toBe('anywhere');
    expect(FIELDS_PAGE).toContain('<td className="cell-field">');
  });

  it('Last used, Reach and Count have em widths that hold their longest word plus 24px of padding at 14px', () => {
    // "information" is about 72px at 14px; "(field schemes)" about 100px; the Count header about 38px
    expect(em(rule('.table--fields .col-used')['width']) * 14 - 24).toBeGreaterThanOrEqual(80);
    expect(em(rule('.table--fields .col-reach')['width']) * 14 - 24).toBeGreaterThanOrEqual(100);
    expect(em(rule('.table--fields .col-n')['width']) * 14 - 24).toBeGreaterThanOrEqual(40);
  });

  it('the table keeps a minimum width and scrolls sideways below it, so What depends on it never shrinks to nothing', () => {
    const table = rule('.table--fields');
    expect(table['table-layout']).toBe('fixed');
    expect(table['min-width']).toBe('720px');
    expect(rule('.table-wrap')['overflow-x']).toBe('auto');
    // at the minimum, the share left to What depends on it: 720 - 33% - the em columns
    const fixed = (em(rule('.table--fields .col-used')['width']) + em(rule('.table--fields .col-reach')['width']) + em(rule('.table--fields .col-n')['width'])) * 14;
    const pct = parseFloat(rule('.table--fields .col-field')['width'] ?? '0') + parseFloat(rule('.table--fields .col-type')['width'] ?? '0');
    expect(720 - (720 * pct) / 100 - fixed).toBeGreaterThanOrEqual(150);
  });
});

/** The body of the `@media (<query>)` block (braces balanced). */
function media(query: string): string {
  const start = CSS.indexOf(`@media (${query}) {`);
  if (start < 0) throw new Error(`no @media (${query})`);
  let depth = 0;
  for (let i = CSS.indexOf('{', start); i < CSS.length; i++) {
    if (CSS[i] === '{') depth++;
    else if (CSS[i] === '}' && --depth === 0) return CSS.slice(CSS.indexOf('{', start) + 1, i);
  }
  throw new Error(`unclosed @media (${query})`);
}
const FIELD_PAGE = readFileSync(fileURLToPath(new URL('../../ui/src/pages/Field.tsx', import.meta.url)), 'utf8');

// Measured in the built page (fixture mode, Chromium, 127.0.0.1):
// - narrow layout: at a 719px viewport the Custom fields page was 786px wide in a 704px client (header, nav, main cut
//   off) because the single column was `1fr` (= minmax(auto, 1fr), never below the 720px table's min-content). With
//   minmax(0, 1fr) the document is 719/719 and the table-wrap scrolls inside itself (720 in 654).
// - report Projects column: with 40 keys in one row (Target release date, Delete) What was found shrank to 113px and the
//   table scrolled (2127 in 1134). Now at 1366px: What 536px, keys 263px over 10 lines, no sideways scroll; at 800px:
//   What 183px (it was 113px even with 4 keys), no sideways scroll; 4 keys stay on one line at 1366px.
//   A later change fixed the report's columns (.table--impact, below): the keys now wrap inside a 12em column, and at an 800px
//   viewport the report table keeps its 640px minimum and scrolls inside its table-wrap (640 in 518).
describe('narrow layout and report Projects column (styles.css)', () => {
  it('below 720px the single page column has a 0 minimum, so the fields table scrolls inside table-wrap instead of widening the page', () => {
    const cols = rule('.app', media('max-width: 720px'))['grid-template-columns'];
    expect(cols).toBe('minmax(0, 1fr)');
    // the desktop layout keeps its 0 minimum on the main column too
    expect(rule('.app')['grid-template-columns']).toMatch(/minmax\(0, 1fr\)$/);
    expect(rule('.table-wrap')['overflow-x']).toBe('auto');
  });

  it('report Projects keys wrap between keys inside a box capped at 16em, never on one unbreakable line', () => {
    const cell = rule('.cell-keys');
    expect(cell['white-space']).toBeUndefined();
    const list = rule('.cell-keys__list');
    expect(list['white-space']).toBe('normal');
    expect(list['max-width']).toBe('16em');
    expect(list['overflow-wrap']).toBe('anywhere');
    // no width: max-content, which would make the column's minimum its whole one-line list in a narrow page
    expect(list['width']).toBeUndefined();
    // The cell shows rowKeysText (at most 8 keys, or "all projects"), every key in its title
    expect(FIELD_PAGE).toContain('<div className="cell-keys__list" title={keys.full ?? undefined}>');
    expect(FIELD_PAGE).toContain('const keys = rowKeysText(it.projectKeys, liveProjectKeys);');
    expect(FIELD_PAGE).not.toContain("it.projectKeys.join(', ')");
  });
});

// The impact row's one Details toggle (a button) shows its focus ring, its arrow follows
// aria-expanded, the collapsed area takes no room, and inline code (backticked operators) may wrap in a narrow cell.
describe('impact row Details toggle and inline code (styles.css)', () => {
  it('the Details toggle has a focus ring, an arrow per aria-expanded, and the collapsed details are display: none', () => {
    expect(CSS).toMatch(/\.details-toggle:focus-visible\s*\{\s*outline:/);
    expect(rule('.details-toggle::before')['content']).toBe('"\\25B8  "');
    expect(rule('.details-toggle[aria-expanded="true"]::before')['content']).toBe('"\\25BE  "');
    expect(rule('.row-details[hidden]')['display']).toBe('none');
    expect(rule('.inline-code')['overflow-wrap']).toBe('anywhere');
    expect(FIELD_PAGE).toContain('aria-expanded={open} aria-controls={detailsId}');
    // the old separate Evidence disclosure is gone
    expect(FIELD_PAGE).not.toContain('className="evidence"');
  });
});

// Every impact report group is its own table, and with auto layout each group's columns followed
// its own content, so What was found, Projects, Rule and Link moved sideways from one group to the next (left edges
// 362/993/1113/1199 in one group, 401/1007/1121/1204 in the next, at 1366px). Measured after the fix in the built page
// (fixture mode, headless Chromium, Severity and Target release date, Delete): every group's header edges are the same
// (249/375/997/1165/1242 at 1366px, 249/375/671/839/916 at 1040px); the widest badge (86.75px) fits the 126px Effect
// cell, the Open button (60px) the Link cell, the rule tag (36px) the Rule cell.
describe('impact report columns (styles.css)', () => {
  it('impact tables have a fixed layout with em widths for Effect, Projects, Rule and Link; What was found takes the rest', () => {
    const table = rule('.table--impact');
    expect(table['table-layout']).toBe('fixed');
    expect(table['width']).toBe('100%');
    expect(table['min-width']).toBe('640px');
    // the widest badge (UNAFFECTED / MAY CHANGE, 11px bold capitals) is about 87px; each cell has 24px of padding
    expect(em(rule('.table--impact .col-effect')['width']) * 14 - 24).toBeGreaterThanOrEqual(95);
    // the Open button is about 60px; the longest rule id (FS-02) about 36px
    expect(em(rule('.table--impact .col-link')['width']) * 14 - 24).toBeGreaterThanOrEqual(64);
    expect(em(rule('.table--impact .col-rule')['width']) * 14 - 24).toBeGreaterThanOrEqual(44);
    expect(em(rule('.table--impact .col-keys')['width'])).toBeGreaterThanOrEqual(10);
    // at the minimum width What was found keeps at least 170px
    const fixed = ['.col-effect', '.col-keys', '.col-rule', '.col-link'].reduce((n, c) => n + em(rule(`.table--impact ${c}`)['width']) * 14, 0);
    expect(640 - fixed).toBeGreaterThanOrEqual(170);
    expect(FIELD_PAGE).toContain('<table className="table table--impact">');
    expect(FIELD_PAGE).toMatch(/<col className="col-effect" \/>\s*<col className="col-what" \/>\s*<col className="col-keys" \/>\s*<col className="col-rule" \/>\s*<col className="col-link" \/>/);
  });
});

// The fixed columns took width from What was found (363px instead of 482px at a
// 1100px frame, 185px instead of 339px at 900px, with a 168px Projects column holding "APPS, ITS"). Projects now takes
// the width the report's longest project list needs (format.ts keysColumnClass on .report, shared by every group), and
// Effect and Rule are narrower. Measured in a scratch build (fixture mode, headless Chromium, Severity, Delete and
// Remove from field scheme): header widths [Effect, What, Projects, Rule, Link] are 119,440,98,70,91 at 1100px and
// 119,262,98,70,91 at 900px, the same in every group, with no badge, rule tag or Open button wider than its cell;
// Target release date ("APPS, ITS, PAPI, PDASH") gets a 140px Projects column.
describe('impact report Projects column follows the report (styles.css)', () => {
  it('report--keys-s is 7em and report--keys-m 10em, both narrower than the 12em default, and they beat the default rule', () => {
    expect(em(rule('.report--keys-s .table--impact .col-keys')['width'])).toBe(7);
    expect(em(rule('.report--keys-m .table--impact .col-keys')['width'])).toBe(10);
    expect(em(rule('.table--impact .col-keys')['width'])).toBe(12);
    // 7em at 14px less 24px of padding holds 10 monospace characters at 12px (about 7.2px each): "APPS, ITS", or one key
    expect(7 * 14 - 24).toBeGreaterThanOrEqual(10 * 7.2);
    // 10em holds 16 characters a line, so a list of up to 32 wraps to two lines, as at 12em
    expect(Math.floor((10 * 14 - 24) / 7.2)).toBeGreaterThanOrEqual(16);
    // with the narrow Projects column What was found keeps at least 260px at the 640px minimum
    const fixedS = (em(rule('.table--impact .col-effect')['width']) + 7 + em(rule('.table--impact .col-rule')['width']) + em(rule('.table--impact .col-link')['width'])) * 14;
    expect(640 - fixedS).toBeGreaterThanOrEqual(260);
    expect(FIELD_PAGE).toContain("className={['report', keysColumnClass(report, liveProjectKeys), stale ? 'report--stale' : ''].filter(Boolean).join(' ')}");
  });
});

// A rename to 'Severity_' + 120 x's (no space) pushed the
// report headline past the page edge: the document scrolled sideways by 394px at a 1024px viewport and 618px at 800px.
// The headline and the Evaluating line both quote the typed name. Measured in the built page (fixture mode, headless
// Chromium, Severity, Rename, that name): document scrollWidth - clientWidth is 0 at 1024, 800 and 640px; at 800px the
// headline wraps to 5 lines in 520px and the Evaluating line to 3. With only .headline fixed, 800px still scrolled by
// 165px (the Evaluating line, 717px wide in 520px).
describe('long names with no space wrap instead of widening the page (styles.css)', () => {
  it('the report headline, the Evaluating line and the page title break an unbroken word anywhere', () => {
    expect(rule('.headline')['overflow-wrap']).toBe('anywhere');
    expect(rule('.evaluating')['overflow-wrap']).toBe('anywhere');
    expect(rule('.page-title')['overflow-wrap']).toBe('anywhere');
    expect(FIELD_PAGE).toContain('<p className="headline">');
    expect(FIELD_PAGE).toMatch(/<p className="muted small evaluating"[^>]*>\s*Evaluating: \{changeLabel\(change, names\)\}\s*<\/p>/);
    expect(FIELD_PAGE).toContain('<h1 className="page-title">');
  });
});

// The Make required/optional direction chips name the work types each flips. With a service desk's long work type names
// the label is wider than the main column; .chip has a fixed 32px height, so the wrapped lines ran over the chip and
// the page under it. The direction chips use .chip--wrap, which grows with its text.
describe('direction chips grow with their label (styles.css .chip--wrap)', () => {
  it('.chip--wrap drops the fixed height, wraps its text and stays inside the column', () => {
    const wrap = rule('.chip--wrap');
    expect(wrap['height']).toBe('auto');
    expect(wrap['min-height']).toBe('32px');
    expect(wrap['white-space']).toBe('normal');
    expect(wrap['max-width']).toBe('100%');
    expect(wrap['overflow-wrap']).toBe('anywhere');
    // declared after .chip, so its height wins
    expect(CSS.indexOf('.chip--wrap {')).toBeGreaterThan(CSS.indexOf('.chip {'));
    expect(FIELD_PAGE).toContain('className={`chip chip--wrap${on ? \' chip--active\' : \'\'}`}');
  });
});

describe('Field page card values: a long unbroken token wraps inside the card', () => {
  // Measured before the change (built page, fixture mode, 1440x900): a 220-character Confluence URL in the Description
  // row pushed the "In the snapshot" card to 1547 px against a 1416 px main, and the page scrolled sideways.
  it('the .kv value column can shrink below its longest word, and a value breaks anywhere when it must', () => {
    expect(rule('.kv')['grid-template-columns']).toBe('max-content minmax(0, 1fr)');
    expect(rule('.kv dd')['min-width']).toBe('0');
    expect(rule('.kv dd')['overflow-wrap']).toBe('anywhere');
  });

  it('a card in a card row can shrink below its content, so it never widens the row', () => {
    expect(rule('.card-row > .card')['min-width']).toBe('0');
  });
});
