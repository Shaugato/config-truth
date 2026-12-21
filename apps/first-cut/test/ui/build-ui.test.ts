// The UI freshness check (scripts/build-ui.ts --check) must see a change to any file the
// admin bundle includes. The bundle holds src/ code too (Field.tsx imports renameRefusal from src/resolver-deps.ts,
// Automation.tsx the export parser from src/automation, the fixture transport the whole engine), so a check that looked
// only at ui/ answered "up to date" after a src/ change and could ship a page whose rules differ from the resolver's.
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { UI_SOURCE_DIRS, builtUiIsFresh, loadEsbuild, uiBuildOptions } from '../../scripts/build-ui';

const appDir = resolve(fileURLToPath(new URL('../..', import.meta.url)));

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A fake app: out/ with the three outputs at `builtAt`, ui/ and src/ each with one file at the given times. */
function fakeApp(builtAt: number, uiAt: number, srcAt: number) {
  const root = mkdtempSync(join(tmpdir(), 'ct-build-ui-'));
  temps.push(root);
  const out = join(root, 'out');
  const ui = join(root, 'ui', 'src');
  const src = join(root, 'src', 'impact');
  for (const d of [out, ui, src]) mkdirSync(d, { recursive: true });
  const stamp = (p: string, at: number) => {
    writeFileSync(p, 'x');
    utimesSync(p, new Date(at), new Date(at));
  };
  for (const f of ['main.js', 'main.css', 'index.html']) stamp(join(out, f), builtAt);
  stamp(join(ui, 'Field.tsx'), uiAt);
  stamp(join(src, 'field-model.ts'), srcAt);
  return { out, sourceDirs: [join(root, 'ui'), join(root, 'src')] };
}

describe('build-ui --check (builtUiIsFresh)', () => {
  const t = Date.parse('2026-12-21T01:00:00Z');
  const hour = 3600_000;

  it('a src/ file newer than the built page makes it stale, and the reason names that file', () => {
    const a = fakeApp(t, t - hour, t + hour);
    const r = builtUiIsFresh({ outDir: a.out, sourceDirs: a.sourceDirs });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/field-model\.ts changed after static\/admin was built$/);
  });

  it('a ui/ file newer than the built page still makes it stale; both older is up to date; a missing output is stale', () => {
    const a = fakeApp(t, t + hour, t - hour);
    expect(builtUiIsFresh({ outDir: a.out, sourceDirs: a.sourceDirs }).ok).toBe(false);
    const b = fakeApp(t, t - hour, t - hour);
    expect(builtUiIsFresh({ outDir: b.out, sourceDirs: b.sourceDirs })).toEqual({ ok: true, reason: 'static/admin is up to date' });
    rmSync(join(b.out, 'main.css'));
    expect(builtUiIsFresh({ outDir: b.out, sourceDirs: b.sourceDirs }).ok).toBe(false);
  });

  it('by default it watches ui/ and src/', () => {
    expect(UI_SOURCE_DIRS.map((d) => relative(appDir, d).split(sep).join('/')).sort()).toEqual(['src', 'ui']);
  });

  it('every file esbuild bundles into the admin page is under ui/ or src/, or a package in node_modules', async () => {
    const esbuild = loadEsbuild();
    const res = await esbuild.build({ ...uiBuildOptions(), write: false, logLevel: 'silent' });
    const inputs = Object.keys(res.metafile?.inputs ?? {}).map((p) => p.replace(/\\/g, '/'));
    expect(inputs.length).toBeGreaterThan(10);
    const outside = inputs.filter((p) => !p.includes('node_modules/') && !p.startsWith('ui/') && !p.startsWith('src/'));
    expect(outside).toEqual([]);
    // the bundle does hold src/ code: the reason the check must watch src/
    expect(inputs).toContain('src/resolver-deps.ts');
  }, 60_000);
});
