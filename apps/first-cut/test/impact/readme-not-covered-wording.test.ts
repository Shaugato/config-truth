// The README's "Not covered" paragraph says the transition-screens line is added only for a snapshot stored before
// each workflow record listed its transitions that show a screen, as notCovered does (src/impact/text.ts).
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const readme = (): string => readFileSync(new URL('../../README.md', import.meta.url), 'utf8').replace(/\r\n/g, '\n').replace(/\s+/g, ' ');

describe('README "Not covered": the transition-screens line', () => {
  it('is said to come only from a snapshot stored before the transition lists, never as a present-tense limit', () => {
    const text = readme();
    expect(text).toContain('making a field required adds the unread Create issue actions line, and, only for a snapshot stored before each workflow record listed the transitions that show a screen, the transition-screens line (only transitions with a workflow rule had their screen recorded then), both only when the report makes the field required in some project');
    expect(text).not.toContain('(only transitions with a workflow rule have their screen recorded)');
  });
});
