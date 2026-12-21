// Builds the admin page: ui/src/main.tsx -> static/admin/main.js + main.css (the `import './styles.css'` is bundled
// into the css file), and copies ui/public/index.html to static/admin/index.html. Production, minified, no source map.
//
//   node ../../tools/ts-run/run.mjs scripts/build-ui.ts            (pnpm --filter @ct/first-cut build:ui)
//   node ../../tools/ts-run/run.mjs scripts/build-ui.ts --check    exit 1 when the output is missing or older than a source
//
// The bundle holds src/ code as well as ui/ (the page imports the rename refusal from src/resolver-deps.ts, the export
// parser from src/automation, the field model from src/impact, and the fixture transport the whole engine), so --check
// compares the outputs with every file under ui/ and src/ (UI_SOURCE_DIRS); test/ui/build-ui.test.ts checks that the
// bundle's own inputs (esbuild's metafile) lie under those folders or in node_modules.
//
// esbuild resolves react, react-dom and @forge/bridge from this app's node_modules first, then the workspace's pnpm
// store.
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync, utimesSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

interface EsbuildLike {
  build(options: Record<string, unknown>): Promise<{ errors: unknown[]; warnings: { text: string }[]; metafile?: { inputs?: Record<string, unknown>; outputs: Record<string, { bytes: number }> } }>;
}

const here = dirname(fileURLToPath(import.meta.url));
const appDir = resolve(here, '..');
const repoRoot = resolve(appDir, '..', '..');
const pnpmStore = join(repoRoot, 'node_modules', '.pnpm', 'node_modules');
const uiDir = join(appDir, 'ui');
const entry = join(uiDir, 'src', 'main.tsx');
const htmlSrc = join(uiDir, 'public', 'index.html');
export const outDir = join(appDir, 'static', 'admin');
/** Every folder whose files the admin bundle can include; a file newer than the built page under any of them makes it stale. */
export const UI_SOURCE_DIRS: readonly string[] = [uiDir, join(appDir, 'src')];

export function loadEsbuild(): EsbuildLike {
  for (const c of [join(appDir, 'package.json'), join(pnpmStore, 'esbuild', 'package.json'), join(repoRoot, 'package.json')]) {
    try {
      return createRequire(c)('esbuild') as EsbuildLike;
    } catch {
      // try the next place
    }
  }
  throw new Error('esbuild not found; it is a devDependency of apps/first-cut, run pnpm install');
}

/** The esbuild options of the admin page build (shared with the test that lists the bundle's inputs). */
export function uiBuildOptions(): Record<string, unknown> {
  return {
    entryPoints: [entry],
    bundle: true,
    outfile: join(outDir, 'main.js'),
    format: 'iife',
    platform: 'browser',
    target: 'es2020',
    minify: true,
    sourcemap: false,
    jsx: 'automatic',
    define: { 'process.env.NODE_ENV': '"production"' },
    nodePaths: [join(appDir, 'node_modules'), pnpmStore],
    absWorkingDir: appDir,
    logLevel: 'warning',
    metafile: true,
    legalComments: 'none',
    charset: 'utf8',
  };
}

export async function buildUi(): Promise<{ js: number; css: number; ms: number; warnings: string[] }> {
  const esbuild = loadEsbuild();
  const t0 = Date.now();
  mkdirSync(outDir, { recursive: true });
  const res = await esbuild.build(uiBuildOptions());
  const htmlOut = join(outDir, 'index.html');
  copyFileSync(htmlSrc, htmlOut);
  // Windows' CopyFile keeps the source's mtime; --check compares output mtimes with the sources, so stamp the copy as built now
  const now = new Date();
  utimesSync(htmlOut, now, now);
  const outputs = res.metafile?.outputs ?? {};
  const size = (suffix: string) => Object.entries(outputs).find(([k]) => k.replace(/\\/g, '/').endsWith(suffix))?.[1].bytes ?? 0;
  return { js: size('main.js'), css: size('main.css'), ms: Date.now() - t0, warnings: res.warnings.map((w) => w.text) };
}

/** The newest file under `dir` (recursively), or null when it holds none. */
function newestFile(dir: string): { path: string; mtimeMs: number } | null {
  let newest: { path: string; mtimeMs: number } | null = null;
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    const st = statSync(p);
    const cand = st.isDirectory() ? newestFile(p) : { path: p, mtimeMs: st.mtimeMs };
    if (cand && (!newest || cand.mtimeMs > newest.mtimeMs)) newest = cand;
  }
  return newest;
}

/**
 * True when main.js, main.css and index.html exist and none is older than the newest file under the source folders
 * (by default ui/ and src/: UI_SOURCE_DIRS). The reason names the newer file when there is one.
 */
export function builtUiIsFresh(opts: { outDir?: string; sourceDirs?: readonly string[] } = {}): { ok: boolean; reason: string } {
  const out = opts.outDir ?? outDir;
  const outputs = ['main.js', 'main.css', 'index.html'].map((f) => join(out, f));
  for (const f of outputs) if (!existsSync(f)) return { ok: false, reason: `${f} is missing` };
  const oldest = Math.min(...outputs.map((f) => statSync(f).mtimeMs));
  for (const dir of opts.sourceDirs ?? UI_SOURCE_DIRS) {
    const newest = existsSync(dir) ? newestFile(dir) : null;
    if (newest && newest.mtimeMs > oldest) {
      return { ok: false, reason: `${relative(appDir, newest.path).replace(/\\/g, '/')} changed after static/admin was built` };
    }
  }
  return { ok: true, reason: 'static/admin is up to date' };
}

export async function main(argv: readonly string[]): Promise<number> {
  if (argv.includes('--check')) {
    const r = builtUiIsFresh();
    process.stdout.write(`${r.reason}${r.ok ? '' : '; run pnpm --filter @ct/first-cut build:ui'}\n`);
    return r.ok ? 0 : 1;
  }
  try {
    const r = await buildUi();
    for (const w of r.warnings) process.stderr.write(`warning: ${w}\n`);
    process.stdout.write(`built admin page: main.js ${r.js} bytes, main.css ${r.css} bytes, index.html copied, in ${r.ms} ms -> ${outDir}\n`);
    return 0;
  } catch (err) {
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    return 1;
  }
}
