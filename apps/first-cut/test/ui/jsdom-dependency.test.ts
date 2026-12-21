// The page tests render in jsdom. jsdom is a devDependency of this app, so they run wherever the app is installed on
// its own (the public repository has no other workspace package): no test may reach into another package's
// node_modules for it, or skip itself when such a folder is missing.
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const APP_DIR = fileURLToPath(new URL('../../', import.meta.url));
const TEST_DIR = fileURLToPath(new URL('../', import.meta.url));

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? testFiles(`${dir}/${e.name}`) : e.name.endsWith('.ts') ? [`${dir}/${e.name}`] : []));
}

describe('jsdom for the page tests', () => {
  it('is a devDependency of this app and resolves from it', () => {
    const pkg = JSON.parse(readFileSync(`${APP_DIR}package.json`, 'utf8')) as { devDependencies?: Record<string, string> };
    expect(pkg.devDependencies?.['jsdom']).toBeDefined();
    const resolved = createRequire(`${APP_DIR}package.json`).resolve('jsdom').replace(/\\/g, '/');
    // pnpm links it from the app's own node_modules (the real path is in the store)
    expect(resolved).toMatch(/jsdom/);
    const { JSDOM } = createRequire(`${APP_DIR}package.json`)('jsdom') as { JSDOM: new (html: string) => { window: { document: { body: unknown } } } };
    expect(new JSDOM('<!doctype html><body></body>').window.document.body).toBeTruthy();
  });

  it('no test reaches into another package for it, or skips itself when that package is missing', () => {
    const offenders = testFiles(TEST_DIR.replace(/[\\/]$/, '')).filter((f) => {
      const text = readFileSync(f, 'utf8');
      return /qa\/integration\/node_modules|HAS_JSDOM|JSDOM_PATH/.test(text) && !f.endsWith('jsdom-dependency.test.ts');
    });
    expect(offenders).toEqual([]);
  });
});
