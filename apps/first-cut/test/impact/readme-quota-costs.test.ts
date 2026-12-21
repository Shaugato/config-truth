// The README's "Jira's hourly limit and what a crawl costs" section: the per-field rate is per stage (fields and contexts
// each cost about 2 points per custom field), and the 69,000-point figure is the cost of four stages only, before the
// screens, workflows, filters, boards and request types stages, so a stranger's site is never told a whole crawl costs less
// than it does.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const readme = (): string => readFileSync(new URL('../../README.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n').replace(/\s+/g, ' ');

describe('README: what a crawl costs against Jira\'s hourly limit', () => {
  it('gives the per-field rate for each of the fields and contexts stages, and the screens stage its own rate', () => {
    const text = readme();
    expect(text).toContain('about 2 points per custom field for each of the fields and contexts stages');
    expect(text).toContain('for the screens stage 1 point per custom field on a screen plus 1 per screen it is on');
  });

  it('says the 69,000 points are four stages alone, before the other stages', () => {
    const text = readme();
    expect(text).toContain('the projects, fields, contexts and fieldConfigs stages alone cost about 69,000 points, more than one hour\'s pool, before screens, workflows, filters, boards and request types');
    expect(text).not.toContain('costs about 69,000 points');
    expect(text).not.toMatch(/about 2 points per custom field for the fields and contexts stages/);
  });
});
