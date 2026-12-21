// Runs a TypeScript entry point with plain `node` (Node 24 type stripping), so scripts can import workspace packages
// whose sources use extensionless relative imports (bundler-style, as `tsconfig.base.json`'s moduleResolution allows).
// A resolve hook maps a relative specifier that is extensionless or ends in `.js` to the `.ts` file, or the
// `/index.ts` of the directory, beside it. Workspace packages
// resolve through their pnpm symlinks to their real paths, outside node_modules, where Node strips types. The entry's
// exported main(argv) is then called and its result becomes the exit code.
//
// Usage: node tools/ts-run/run.mjs <entry.ts> [args...]
// The loaded TypeScript must be erasable (no enum, namespace or parameter property) and import types with `import
// type`; the new packages set erasableSyntaxOnly and verbatimModuleSyntax so tsc enforces both.
import { statSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const KNOWN_EXTENSION = /\.(?:[cm]?[jt]sx?|json|node|wasm)$/;

function isFile(url) {
  try {
    return statSync(fileURLToPath(url)).isFile();
  } catch {
    return false;
  }
}

registerHooks({
  resolve(specifier, context, nextResolve) {
    const relative = specifier.startsWith('./') || specifier.startsWith('../');
    if (relative && context.parentURL?.startsWith('file:')) {
      let base = null;
      if (specifier.endsWith('.js')) base = specifier.slice(0, -3);
      else if (!KNOWN_EXTENSION.test(specifier)) base = specifier;
      if (base !== null) {
        for (const candidate of [`${base}.ts`, `${base}/index.ts`]) {
          const url = new URL(candidate, context.parentURL);
          if (isFile(url)) return nextResolve(url.href, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
});

const entry = process.argv[2];
if (!entry) {
  process.stderr.write('usage: node tools/ts-run/run.mjs <entry.ts> [args...]\n');
  process.exit(64);
}
const mod = await import(pathToFileURL(resolve(entry)).href);
if (typeof mod.main !== 'function') {
  process.stderr.write(`${entry} exports no main()\n`);
  process.exit(64);
}
const code = await mod.main(process.argv.slice(3));
process.exitCode = typeof code === 'number' ? code : 0;
