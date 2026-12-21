// Product fields Jira makes available in a project whose field scheme does not hold them (JSM's Status pages and
// Incident manager in a service project): the fieldSchemes stage names them in a warning (src/crawl/field-schemes.ts
// outsideSchemeWarnings), and the projects it did not ask in another. The reports include every field and project the
// warning names (outside-scheme-availability.test.ts), so Not covered says something only about what the crawl could
// not ask (the general caveat, beside the Field schemes "partly read" line) or only counted. It never repeats the same
// fact twice, and never describes another site's fields as this site's.
import { describe, expect, it } from 'vitest';
import { notCovered, outsideSchemeLine, PRODUCT_MANAGED_CAVEAT } from '../../src/impact/text';
import { outsideSchemeWarnings } from '../../src/crawl/field-schemes';
import type { FieldRec, Snapshot } from '../../src/model/types';
import { quillbrookFieldSchemesSnapshot as fs } from './fixtures-fs';

function field(id: string, name: string): FieldRec {
  return {
    id, name, typeKey: 'com.atlassian.jira.plugin.system.customfieldtypes:select', schemaType: 'option', schemaItems: null, searcherKey: null,
    isLocked: false, lastUsedType: null, lastUsedAt: null, screensCount: null, contextsCount: null, description: null, clauseNames: [name],
  };
}

const FIELDS = [field('customfield_10043', 'Status pages'), field('customfield_10044', 'Incident manager')];

function withWarnings(warnings: readonly string[]): Snapshot {
  const s = fs();
  s.stages.fieldSchemes.warnings = [...s.stages.fieldSchemes.warnings, ...warnings];
  return s;
}

// the lines about product fields, apart from the Field schemes stage's own "partly read" line
const productLines = (lines: readonly string[]): string[] => lines.filter((l) => /product fields/i.test(l) && !l.startsWith('Field schemes: '));

describe('Not covered: product fields available outside the project\'s field scheme', () => {
  it('found and every one named: no line at all, since the reports include them (no duplicate of the warning)', () => {
    const found = new Map([['customfield_10043', ['ITS']], ['customfield_10044', ['ITS']]]);
    const warnings = outsideSchemeWarnings(found, [], FIELDS);
    expect(warnings).toHaveLength(1);
    const s = withWarnings(warnings);
    const lines = notCovered(s, { kind: 'delete' });
    expect(productLines(lines)).toEqual([]);
    expect(lines).not.toContain(PRODUCT_MANAGED_CAVEAT);
    expect(outsideSchemeLine(s)).toBeNull();
    // a found field is not a gap in what was read
    expect(lines.some((l) => l.startsWith('Field schemes: partly read'))).toBe(false);
  });

  it('found, but the warning only counts some (more fields than it names): one line, saying availability there is taken as not known', () => {
    const many = Array.from({ length: 5 }, (_, k) => field(`customfield_2000${k}`, `Product field ${k}`));
    const found = new Map(many.map((f) => [f.id, ['ITS']]));
    const warnings = outsideSchemeWarnings(found, [], many);
    expect(warnings[0]).toMatch(/; and 2 more$/);
    const lines = notCovered(withWarnings(warnings), { kind: 'delete' });
    expect(productLines(lines)).toEqual([
      'Product fields Jira makes available in a project whose field scheme does not hold them: the crawl found more than it names (see the crawl status), so the reports of those fields take their availability as not known in each company-managed project whose field scheme leaves them out and that the crawl did not name',
    ]);
    expect(lines).not.toContain(PRODUCT_MANAGED_CAVEAT);
  });

  it('projects that were not asked are a gap: the Field schemes stage reads as partly read, and the caveat says what that means', () => {
    const warnings = outsideSchemeWarnings(new Map(), ['OPS', 'HR'], FIELDS);
    expect(warnings).toHaveLength(1);
    const lines = notCovered(withWarnings(warnings), { kind: 'rename', newName: 'Sev' });
    expect(lines).toContain(
      "Field schemes: partly read: 2 company-managed projects were not asked which product fields Jira makes available there outside the project's field scheme (OPS, HR)",
    );
    expect(lines).toContain(PRODUCT_MANAGED_CAVEAT);
    expect(productLines(lines)).toHaveLength(1);
  });

  it('nothing found and every project asked: no product-field line (the crawl asked and found none)', () => {
    expect(productLines(notCovered(fs(), { kind: 'delete' }))).toEqual([]);
  });

  it('a failed stage is not quoted as found', () => {
    const s = withWarnings(outsideSchemeWarnings(new Map([['customfield_10043', ['ITS']]]), [], FIELDS));
    s.stages.fieldSchemes.status = 'failed';
    expect(outsideSchemeLine(s)).toBeNull();
  });

  it('the caveat does not describe another site: no "seen for", and it is limited to the projects not asked', () => {
    expect(PRODUCT_MANAGED_CAVEAT).not.toMatch(/seen for/);
    expect(PRODUCT_MANAGED_CAVEAT).toContain('in the projects not asked');
  });
});
