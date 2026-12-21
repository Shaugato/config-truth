// The engine's source, README.md and docs/field-schemes.md are published: they carry no process labels (a dated
// "round" tag, a reviewer's role), no probe-script file names, and the Verdict table never points at another row by a
// README line number, which drifts as rows are added.
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const ROOT = new URL('../../', import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, ROOT), 'utf8');
const engineFiles = readdirSync(new URL('src/impact/', ROOT)).filter((f) => f.endsWith('.ts')).map((f) => `src/impact/${f}`);
const published = [...engineFiles, 'README.md', 'docs/field-schemes.md'];

// role words, split so this file does not carry them either
const ROLES = new RegExp(`\\b(${['comp' + 'arer', 'skep' + 'tic', 'fix' + 'er', 'integr' + 'ator'].join('|')})\\b`, 'i');

const hits = (re: RegExp): string[] => published.flatMap((path) => read(path).split('\n')
  .map((line, k) => ({ line, k }))
  .filter(({ line }) => re.test(line))
  .map(({ line, k }) => `${path}:${k + 1}: ${line.trim().slice(0, 120)}`));

describe('published engine text', () => {
  it('has no "round N" tags', () => {
    expect(hits(/\bround[ -]?\d/i)).toEqual([]);
  });

  it('names no reviewer roles', () => {
    expect(hits(ROLES)).toEqual([]);
  });

  it('cites no probe-script file names', () => {
    expect(hits(/\.mjs\b|\bprobe\d|-r\d+\.\d/)).toEqual([]);
  });

  it('the README Verdict table refers to other rows by name, never by line number', () => {
    expect(read('README.md')).not.toMatch(/\brows? \d{2,3}\b/);
  });
});
