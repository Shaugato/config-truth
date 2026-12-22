// Local live crawl runner: runs the app's real crawl (src/crawl/*, the same consumer and stage runners the Forge queue
// consumer uses) and the real impact engine (through the resolver's own methods) against a live site, without Forge.
// Read-only: every call goes through readOnlyGuard (GET, plus POST to search/jql, search/approximate-count and jql/parse).
// Run it from the repo root with SITE_BASE_URL, SITE_EMAIL and SITE_API_TOKEN set in the environment (never commit them):
//   node apps/first-cut/scripts/crawl-local.ts
//   node tools/ts-run/run.mjs apps/first-cut/scripts/crawl-local.ts
// Options:
//   --all              impact reports for every custom field (default: the six Quillbrook demo fields by name)
//   --budget-ms N      the consumer's per-event budget (default 30 min, so one event runs every stage); a small value
//                      makes stages checkpoint and hand over, exercising the cursor path
//   --reserve-ms N     the consumer's stage-start reserve (default 0; Forge uses 300 000 with a 600 000 budget)
//   --out DIR          where to write (default apps/first-cut/scripts/out/live)
//   --automation FILE  an automation rule export (JSON) to import after the crawl, as the Automation page does: parsed
//                      with src/automation/parse-export.ts against the snapshot's fields, then automation.import
// Output: snapshot.json, coverage.json, fields.json, summary.md and impact/<fieldId>/{options,valueCount,delete,rename,
// removeFromScreen-<screenId>}.json, plus on field-configuration snapshots {hide-<configId>,narrowContext-keep-<projectKey>,
// narrowContext-keep-none}.json (not those the resolver refuses as changing nothing, see plannedChanges) and on
// field-schemes snapshots, per scheme holding the field,
// {removeFromFieldScheme-<schemeId>,setRequired-<schemeId>-<true|false>}.json (the flip of its current setting).
//
// src/ is written for a bundler (extensionless relative imports, and classes with parameter properties, which Node's
// default type stripping refuses), so every src module is loaded with a dynamic import after installTsHooks() has
// registered a resolve hook (extensionless -> .ts) and a load hook that runs src/**/*.ts through Node's own
// stripTypeScriptTypes in transform mode. This file itself is erasable TypeScript and has only `import type` from src.
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import * as nodeModule from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { FieldOptions, FieldSummary } from '../src/api';
import type { CrawlEvent } from '../src/crawl/consumer';
import type { ChangeSpec } from '../src/impact/types';
import type { JiraFetch } from '../src/jira/fetch';
import type { UnpackedImpactReport } from '../src/resolver-deps';
import type { CrawlStatus, FieldRec, Snapshot, Stage, StageMeta } from '../src/model/types';
import type { ResolverMethods } from '../src/resolver';
import type { KvsLike } from '../src/store/kvs';
import type { SnapshotStore } from '../src/store/snapshot-store';

const here = dirname(fileURLToPath(import.meta.url));
const APP_ROOT = resolve(here, '..');
export const DEFAULT_OUT_DIR = join(here, 'out', 'live');

/** The custom fields scripts/seed-demo.ts creates for Quillbrook, by name. */
export const SEEDED_FIELD_NAMES: readonly string[] = ['Severity', 'Customer impact', 'Affected service', 'Effort points', 'Target release date', 'Root cause'];

export const LOCAL_BUDGET_MS = 30 * 60 * 1000;
/** Forge KVS refuses a value over 240 KiB (UTF-8 JSON) and a key over 500 characters or outside its alphabet. */
export const FORGE_KVS_VALUE_LIMIT = 240 * 1024;
const FORGE_KVS_KEY_MAX = 500;
const FORGE_KVS_KEY_RE = /^(?!\s+$)[a-zA-Z0-9:._\s\-#]+$/;
/** The key the store keeps the run status under (src/store/snapshot-store.ts KEY_CURRENT). */
const KEY_CURRENT = 'ct:crawl:current';
const DEFAULT_MAX_EVENTS = 5000;

// ---------------------------------------------------------------------------------------------------------------
// Loading src/ under plain Node.

let hooksInstalled = false;
const KNOWN_EXTENSION = /\.(?:[cm]?[jt]sx?|json|node|wasm)$/;

function isFile(url: URL): boolean {
  try {
    return statSync(fileURLToPath(url)).isFile();
  } catch {
    return false;
  }
}

/** Registers the resolve and load hooks src/ needs under plain Node. A no-op under vitest (Vite does both). */
export function installTsHooks(): void {
  if (hooksInstalled || process.env['VITEST']) return;
  hooksInstalled = true;
  const appPrefix = pathToFileURL(APP_ROOT).href.toLowerCase() + '/';
  const srcPrefix = pathToFileURL(join(APP_ROOT, 'src')).href.toLowerCase() + '/';
  nodeModule.registerHooks({
    resolve(specifier, context, nextResolve) {
      const parent = context.parentURL;
      const relative = specifier.startsWith('./') || specifier.startsWith('../');
      if (relative && parent !== undefined && parent.toLowerCase().startsWith(appPrefix)) {
        const base = specifier.endsWith('.js') ? specifier.slice(0, -3) : KNOWN_EXTENSION.test(specifier) ? null : specifier;
        if (base !== null) {
          for (const candidate of [`${base}.ts`, `${base}/index.ts`]) {
            const url = new URL(candidate, parent);
            if (isFile(url)) return nextResolve(url.href, context);
          }
        }
      }
      return nextResolve(specifier, context);
    },
    load(url, context, nextLoad) {
      if (url.toLowerCase().startsWith(srcPrefix) && url.endsWith('.ts')) {
        const source = readFileSync(fileURLToPath(url), 'utf8');
        return { format: 'module', source: nodeModule.stripTypeScriptTypes(source, { mode: 'transform', sourceUrl: url }), shortCircuit: true };
      }
      return nextLoad(url, context);
    },
  });
}

async function loadModules() {
  installTsHooks();
  const [consumer, registry, resolver, resolverDeps, kvs, store, types, nodeFetch] = await Promise.all([
    import('../src/crawl/consumer'),
    import('../src/crawl/registry'),
    import('../src/resolver'),
    import('../src/resolver-deps'),
    import('../src/store/kvs'),
    import('../src/store/snapshot-store'),
    import('../src/model/types'),
    import('../src/jira/node-fetch'),
  ]);
  return { consumer, registry, resolver, resolverDeps, kvs, store, types, nodeFetch };
}

// ---------------------------------------------------------------------------------------------------------------
// The KVS: memory, with Forge's limits enforced so a value Forge would refuse fails here too.

export function forgeLimitedKvs(inner: KvsLike, onSet?: (key: string, value: unknown) => void): KvsLike {
  return {
    async get<T = unknown>(key: string): Promise<T | undefined> {
      return inner.get<T>(key);
    },
    async set(key: string, value: unknown): Promise<void> {
      if (key.length > FORGE_KVS_KEY_MAX || !FORGE_KVS_KEY_RE.test(key)) throw new Error(`KVS key refused (Forge allows ${FORGE_KVS_KEY_MAX} characters of [a-zA-Z0-9:._ -#]): ${key.slice(0, 120)}`);
      const bytes = Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
      if (bytes > FORGE_KVS_VALUE_LIMIT) throw new Error(`KVS value for ${key} is ${bytes} bytes; Forge refuses values over ${FORGE_KVS_VALUE_LIMIT}`);
      await inner.set(key, value);
      onSet?.(key, value);
    },
    async delete(key: string): Promise<void> {
      await inner.delete(key);
    },
    async listKeys(prefix: string): Promise<string[]> {
      return inner.listKeys(prefix);
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The crawl, with an in-process queue.

export interface LocalCrawlOptions {
  fetch: JiraFetch;
  budgetMs: number;
  reserveMs: number;
  now?: () => Date;
  print?: (line: string) => void;
  /** a safety stop for the queue loop (a stage that never makes progress) */
  maxEvents?: number;
  /**
   * Waits out a delayed event (the consumer delays its wait events while Jira's hourly app quota is spent: up to 900 s
   * each, src/crawl/long-wait.ts); a real timer by default, replaced in tests.
   */
  sleep?: (ms: number) => Promise<void>;
}

export interface LocalCrawlResult {
  runId: string;
  status: CrawlStatus;
  events: number;
  checkpoints: number;
  handOvers: number;
  store: SnapshotStore;
  methods: ResolverMethods;
  wallMs: number;
}

const TERMINAL = new Set<StageMeta['status']>(['done', 'failed', 'skipped']);

function seconds(meta: StageMeta): string {
  const a = meta.startedAt ? Date.parse(meta.startedAt) : NaN;
  const b = meta.finishedAt ? Date.parse(meta.finishedAt) : NaN;
  return Number.isFinite(a) && Number.isFinite(b) ? `${((b - a) / 1000).toFixed(1)} s` : '-';
}

export function stageLine(meta: StageMeta): string {
  return `stage ${meta.stage.padEnd(13)} ${meta.status.padEnd(8)} records ${String(meta.count).padStart(5)}  calls ${String(meta.calls).padStart(5)}  ${seconds(meta).padStart(8)}  warnings ${meta.warnings.length}`;
}

export async function runLocalCrawl(o: LocalCrawlOptions): Promise<LocalCrawlResult> {
  const m = await loadModules();
  const now = o.now ?? (() => new Date());
  const print = o.print ?? ((l: string) => console.log(l));
  const maxEvents = o.maxEvents ?? DEFAULT_MAX_EVENTS;
  const started = Date.now();

  const printed = new Set<Stage>();
  const onStatus = (status: CrawlStatus) => {
    for (const s of m.types.STAGES) {
      const meta = status.stages[s];
      if (printed.has(s) || !TERMINAL.has(meta.status)) continue;
      printed.add(s);
      print(stageLine(meta));
      for (const w of meta.warnings.slice(0, 10)) print(`    ! ${w}`);
      if (meta.warnings.length > 10) print(`    ! (${meta.warnings.length - 10} more in coverage.json)`);
      if (meta.error) print(`    error: ${meta.error}`);
    }
  };
  const kvs = forgeLimitedKvs(m.kvs.memoryKvs(), (key, value) => {
    if (key === KEY_CURRENT) onStatus(value as CrawlStatus);
  });
  const store = new m.store.SnapshotStore(kvs);

  // the queue: what enqueueCrawl / the consumer push; a JSON round trip, as the Forge queue serialises the body. An
  // event pushed with a delay runs after waiting it out, as Forge runs it after delayInSeconds.
  const sleep = o.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const queue: { body: Partial<CrawlEvent>; delaySeconds: number }[] = [];
  const push = (e: CrawlEvent, options?: { delayInSeconds?: number }) => {
    queue.push({ body: JSON.parse(JSON.stringify(e)) as Partial<CrawlEvent>, delaySeconds: options?.delayInSeconds ?? 0 });
  };

  const methods = m.resolver.buildResolverMethods({
    store,
    fetch: o.fetch,
    enqueueCrawl: async (runId: string) => push({ runId }),
    appInfo: () => ({ appVersion: 'local', environment: 'local' }),
    now,
    baseUrl: m.resolverDeps.makeBaseUrlProvider(store, o.fetch),
  });

  const startAnswer = await methods['crawl.start']({});
  if (!startAnswer.ok) throw new Error(`crawl.start answered ${startAnswer.error.code}: ${startAnswer.error.message}`);
  const runId = startAnswer.value.runId;
  print(`run ${runId}: budget ${o.budgetMs} ms, reserve ${o.reserveMs} ms`);

  let events = 0;
  let checkpoints = 0;
  const log = (line: string) => {
    if (/checkpoint at/.test(line)) checkpoints += 1;
    if (/^\w+: (done|skipped|failed)[,:]/.test(line)) return; // the stage line says it
    print(`  . ${line}`);
  };

  // exactly what src/index.ts crawlConsumer does with one queue event
  while (queue.length > 0) {
    if (events >= maxEvents) throw new Error(`the queue loop passed ${maxEvents} events; a stage is not making progress`);
    const item = queue.shift();
    const body = item?.body;
    events += 1;
    if (item && item.delaySeconds > 0) {
      print(`event ${events}: delayed ${item.delaySeconds} s (the crawl is waiting for Jira); waiting`);
      await sleep(item.delaySeconds * 1000);
    }
    if (!body || typeof body.runId !== 'string') {
      print(`event ${events}: ignoring an event without a runId`);
      continue;
    }
    if (events > 1) print(`event ${events}: ${body.stage ? `resume ${body.stage}${body.cursor ? ` at cursor ${body.cursor}` : ''}` : 'next stage'}`);
    const bodyRunId = body.runId;
    try {
      await m.consumer.runCrawlEvent(
        { runId: bodyRunId, ...(body.stage ? { stage: body.stage } : {}), cursor: body.cursor ?? null },
        {
          store,
          fetch: o.fetch,
          runners: m.registry.STAGE_RUNNERS,
          enqueue: async (e: CrawlEvent, options?: { delayInSeconds?: number }) => push(e, options),
          now,
          budgetMs: o.budgetMs,
          reserveMs: o.reserveMs,
          // plain Node stops nothing at 900 s, so retries are not cut short by Forge's limit here
          hardLimitMs: Number.POSITIVE_INFINITY,
          log,
          // a failed run's arrays are what writeOutputs dumps as snapshot.json, so they stay
          keepFailedRun: true,
        },
      );
    } catch (e) {
      print(`event ${events}: consumer failed: ${m.consumer.errorLine(e)}`);
      const marked = await m.consumer.markRunFailed(store, bodyRunId, e, now());
      print(`event ${events}: ${marked ? 'run marked failed' : 'run status left as it was'}`);
    }
  }

  const status = await store.getCurrent();
  if (!status) throw new Error('no run status after the crawl');
  if (status.state === 'running') print(`run ${runId}: the queue is empty but the run still says running`);
  print(`run ${runId}: ${status.state} after ${events} events (${events - 1} hand-overs, ${checkpoints} checkpoints)`);
  return { runId, status, events, checkpoints, handOvers: events - 1, store, methods, wallMs: Date.now() - started };
}

// ---------------------------------------------------------------------------------------------------------------
// The automation export, imported the way the Automation page does it.

/**
 * Parses an automation export against the snapshot's custom fields (src/automation/parse-export.ts, as the page does in
 * the browser) and sends the refs, rule ids and count through the resolver's automation.import. Returns the parse
 * warnings; throws when the file is not JSON or the import is refused.
 */
export async function importAutomation(r: LocalCrawlResult, text: string, print: (line: string) => void): Promise<string[]> {
  installTsHooks();
  const { parseAutomationExport } = await import('../src/automation/parse-export');
  const snap = await r.store.readSnapshot();
  if (!snap) throw new Error('no snapshot to import the automation export against');
  const parsed = parseAutomationExport(JSON.parse(text) as unknown, snap.fields.map((f) => ({ id: f.id, name: f.name, clauseNames: f.clauseNames })));
  const answer = await r.methods['automation.import']({ ruleCount: parsed.ruleCount, ruleIds: parsed.ruleIds, refs: parsed.refs });
  if (!answer.ok) throw new Error(`automation.import answered ${answer.error.code}: ${answer.error.message}`);
  print(`automation: imported ${parsed.ruleCount} rule(s), ${answer.value.refCount} field reference(s)${parsed.warnings.length > 0 ? `; ${parsed.warnings.length} parse warning(s)` : ''}`);
  for (const w of parsed.warnings) print(`    ! ${w}`);
  return parsed.warnings;
}

// ---------------------------------------------------------------------------------------------------------------
// The outputs.

function safeName(s: string): string {
  return s.replace(/[^A-Za-z0-9._-]/g, '_');
}

function writeJson(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

type Answered<T> = { ok: true; value: T } | { ok: false; error: { code: string; message: string } };

function valueOr<T>(a: Answered<T>): T | { error: { code: string; message: string } } {
  return a.ok ? a.value : { error: a.error };
}

export interface PlannedChange {
  file: string;
  label: string;
  change: ChangeSpec;
}

/**
 * Every change the runner asks about for one field, from the field's options (the page's change selectors), by the
 * snapshot's field model: hide and narrowContext only on field-configuration snapshots; on field-schemes snapshots,
 * for each field scheme that holds the field, removing it and flipping its scheme-wide required setting (a scheme that
 * holds it only for some work types, isRequired null, is asked to make it required). An unknown model gets only the
 * changes that work the same way under both models. The changes the resolver refuses as changing nothing, which the
 * page does not offer either, are not asked: hide in a configuration that already hides the field, and (when
 * field.options says no context of the field is global) keeping the one project the field reaches, or keeping none
 * when it reaches no project.
 */
export function plannedChanges(field: FieldRec, options: FieldOptions & { hasGlobalContext?: boolean | null }): PlannedChange[] {
  const out: PlannedChange[] = [
    { file: 'delete.json', label: 'delete', change: { kind: 'delete' } },
    { file: 'rename.json', label: `rename to "${field.name} (renamed)"`, change: { kind: 'rename', newName: `${field.name} (renamed)` } },
  ];
  for (const s of options.screens) out.push({ file: `removeFromScreen-${safeName(s.id)}.json`, label: `remove from screen "${s.name}" (${s.id})`, change: { kind: 'removeFromScreen', screenId: s.id } });
  const model = options.fieldModel ?? 'fieldConfigurations';
  if (model === 'fieldConfigurations') {
    for (const c of options.fieldConfigs) {
      if (c.isHidden) continue;
      out.push({ file: `hide-${safeName(c.id)}.json`, label: `hide in field configuration "${c.name}" (${c.id})`, change: { kind: 'hide', configId: c.id } });
    }
    const local = options.hasGlobalContext === false;
    if (!(local && options.projects.length === 1)) {
      for (const p of options.projects) out.push({ file: `narrowContext-keep-${safeName(p.key)}.json`, label: `narrow contexts to ${p.key} only`, change: { kind: 'narrowContext', keepProjectIds: [p.id] } });
    }
    if (!(local && options.projects.length === 0)) {
      out.push({ file: 'narrowContext-keep-none.json', label: 'remove from every project (delete its contexts)', change: { kind: 'narrowContext', keepProjectIds: [] } });
    }
  } else if (model === 'fieldSchemes') {
    for (const s of options.fieldSchemes ?? []) {
      if (!s.holdsField) continue;
      const where = `field scheme "${s.name}" (${s.id}; ${s.projectKeys.join(', ') || 'no project'})`;
      out.push({ file: `removeFromFieldScheme-${safeName(s.id)}.json`, label: `remove from ${where}`, change: { kind: 'removeFromFieldScheme', schemeId: s.id } });
      const required = s.isRequired !== true;
      out.push({
        file: `setRequired-${safeName(s.id)}-${required}.json`,
        label: `make ${required ? 'required' : 'optional'} in ${where}`,
        change: { kind: 'setRequiredInFieldScheme', schemeId: s.id, required },
      });
    }
  }
  return out;
}

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, ' ').replace(/\|/g, '/');

/**
 * One field scheme in summary.md's "Field model" line. The "no REMOVE" / "no CHANGE_REQUIRED" notes say Jira withholds
 * that operation on a scheme that holds the field; a scheme that does not hold it has nothing to withhold, so it gets none.
 */
export function fieldSchemeSummary(s: FieldOptions['fieldSchemes'][number]): string {
  if (!s.holdsField) return `${s.name} (${s.id}; ${s.projectKeys.join(', ') || 'no project'}; does not hold it)`;
  const hold = `holds it${s.isRequired === true ? ', required' : s.isRequired === false ? ', optional' : ''}${s.workTypeIds.length > 0 ? ` for work types ${s.workTypeIds.join(', ')}` : ''}`;
  return `${s.name} (${s.id}; ${s.projectKeys.join(', ') || 'no project'}; ${hold}${s.canRemove ? '' : '; no REMOVE'}${s.canChangeRequired ? '' : '; no CHANGE_REQUIRED'})`;
}

/**
 * The summary's Options line for one field: its projects and screens, and its field configurations only where the site
 * may use them (on a field-schemes site the next line lists the field schemes instead).
 */
export function optionsLine(opt: Pick<FieldOptions, 'projects' | 'screens' | 'fieldConfigs' | 'fieldModel'>): string {
  const parts = [`projects ${opt.projects.map((p) => p.key).join(', ') || '-'}`, `screens ${opt.screens.map((s) => `${s.name} (${s.id})`).join(', ') || '-'}`];
  if (opt.fieldModel !== 'fieldSchemes') {
    parts.push(`field configurations ${opt.fieldConfigs.map((c) => `${c.name} (${c.id}${c.isRequired ? ', required' : ''}${c.isHidden ? ', hidden' : ''})`).join(', ') || '-'}`);
  }
  return `Options: ${parts.join('; ')}.`;
}

/** The summary's Values line: the count, then the JQL and the resolver's note in one bracket, as one sentence. */
export function valuesLine(v: { count: number | null; jql: string; note: string | null }): string {
  const note = (v.note ?? '').trim().replace(/\.$/, '');
  // the note starts a sentence; inside the bracket it follows a semicolon, so its first word drops its capital (a name keeps it)
  const lead = /^(Jira|JQL|JSM)\b/.test(note) ? note : `${note.charAt(0).toLowerCase()}${note.slice(1)}`;
  const said = note ? `; ${lead}` : '';
  return `Values: ${v.count ?? 'unknown'} (\`${v.jql}\`${said}).`;
}

/**
 * fields.list answers one page at a time (Forge refuses an invoke answer over 5 MB): ask for every page and join them,
 * as the page's wholeFieldsList does. The runner is the only writer of its store, so every page has the same asOf; a
 * page that changes it, or a next offset that does not move forward, is an error.
 */
export async function wholeFieldList(methods: Pick<ResolverMethods, 'fields.list'>): ReturnType<ResolverMethods['fields.list']> {
  const first = await methods['fields.list']({});
  if (!first.ok) return first;
  const { asOf } = first.value;
  const fields = [...first.value.fields];
  const idleSchemeUse = { ...(first.value.idleSchemeUse ?? {}) };
  const usedToo = { ...(first.value.unseenSchemeUseOfUsedFields ?? {}) };
  const unplaced = { ...(first.value.unplacedAvailability ?? {}) };
  const outsideReach = { ...(first.value.outsideSchemeReach ?? {}) };
  let offset = 0;
  let next = first.value.nextOffset;
  while (next !== undefined) {
    if (!Number.isSafeInteger(next) || next <= offset) return { ok: false, error: { code: 'BAD_ANSWER', message: `fields.list gave next offset ${String(next)} after ${offset}` } };
    offset = next;
    const page = await methods['fields.list']({ offset });
    if (!page.ok) return page;
    if (page.value.asOf !== asOf) return { ok: false, error: { code: 'SNAPSHOT_CHANGED', message: 'the snapshot changed between fields.list pages' } };
    fields.push(...page.value.fields);
    Object.assign(idleSchemeUse, page.value.idleSchemeUse ?? {});
    Object.assign(usedToo, page.value.unseenSchemeUseOfUsedFields ?? {});
    Object.assign(unplaced, page.value.unplacedAvailability ?? {});
    Object.assign(outsideReach, page.value.outsideSchemeReach ?? {});
    next = page.value.nextOffset;
  }
  return { ok: true, value: { asOf, fields, idleSchemeUse, unseenSchemeUseOfUsedFields: usedToo, unplacedAvailability: unplaced, outsideSchemeReach: outsideReach, total: fields.length } };
}

export interface WrittenOutputs {
  outDir: string;
  files: string[];
  fieldIds: string[];
}

export async function writeOutputs(r: LocalCrawlResult, outDir: string, opts: { all: boolean; baseUrl: string; budgetMs: number; reserveMs: number }): Promise<WrittenOutputs> {
  const files: string[] = [];
  const out = (rel: string, value: unknown) => {
    const p = join(outDir, rel);
    writeJson(p, value);
    files.push(rel);
  };
  mkdirSync(outDir, { recursive: true });
  rmSync(join(outDir, 'impact'), { recursive: true, force: true });

  const runner = {
    runner: 'scripts/crawl-local.ts (plain Node, Basic auth with a user API token; Forge runs asApp)',
    baseUrl: opts.baseUrl,
    runId: r.runId,
    state: r.status.state,
    startedAt: r.status.startedAt,
    finishedAt: r.status.finishedAt,
    budgetMs: opts.budgetMs,
    reserveMs: opts.reserveMs,
    events: r.events,
    handOvers: r.handOvers,
    checkpoints: r.checkpoints,
    crawlCalls: Object.values(r.status.stages).reduce((a, s) => a + s.calls, 0),
    wallMs: r.wallMs,
  };

  const latest = await r.store.getLatest();
  const md: string[] = [];
  md.push(`# Config Truth local crawl`, '');
  md.push(`Site ${opts.baseUrl}. Run \`${r.runId}\`: **${r.status.state}**, started ${r.status.startedAt}, finished ${r.status.finishedAt ?? '-'}.`);
  md.push(`Runner: plain Node with a user API token (Forge runs asApp). Budget ${opts.budgetMs} ms, reserve ${opts.reserveMs} ms; ${r.events} events, ${r.handOvers} hand-overs, ${r.checkpoints} checkpoints, ${runner.crawlCalls} crawl calls, ${(r.wallMs / 1000).toFixed(1)} s.`, '');
  md.push('## Coverage', '', '| Stage | Status | Records | Calls | Duration | Warnings |', '|---|---|---|---|---|---|');
  const stageOrder = Object.keys(r.status.stages) as Stage[];
  for (const s of stageOrder) {
    const meta = r.status.stages[s];
    md.push(`| ${s} | ${meta.status} | ${meta.count} | ${meta.calls} | ${seconds(meta)} | ${meta.warnings.length} |`);
  }
  md.push('');
  for (const s of stageOrder) {
    const meta = r.status.stages[s];
    if (meta.warnings.length === 0 && !meta.error) continue;
    md.push(`- **${s}**${meta.error ? ` error: ${oneLine(meta.error)}` : ''}`);
    for (const w of meta.warnings) md.push(`  - ${oneLine(w)}`);
  }
  md.push('');

  if (!latest || latest.runId !== r.runId) {
    // the run did not complete: dump what it wrote, so the failure can be read
    const partial = await r.store.readSnapshot(r.runId);
    out('snapshot.json', partial);
    out('coverage.json', { ...runner, stages: r.status.stages });
    md.push('The run did not complete, so there is no snapshot to answer impact questions from. snapshot.json holds what the run wrote.');
    writeFileSync(join(outDir, 'summary.md'), `${md.join('\n')}\n`, 'utf8');
    files.push('summary.md');
    return { outDir, files, fieldIds: [] };
  }

  const snap = (await r.store.readSnapshot()) as Snapshot;
  out('snapshot.json', snap);
  const coverage = await r.methods['snapshot.coverage']({});
  const siteInfo = await r.methods['site.info']({});
  out('coverage.json', { ...runner, siteInfo: valueOr(siteInfo), ...(coverage.ok ? coverage.value : { error: coverage.error }) });
  const list = await wholeFieldList(r.methods);
  out('fields.json', valueOr(list));
  const summaries = new Map<string, FieldSummary>(list.ok ? list.value.fields.map((f) => [f.field.id, f]) : []);

  const targets = opts.all ? snap.fields : snap.fields.filter((f) => SEEDED_FIELD_NAMES.includes(f.name));
  if (!opts.all) {
    const missing = SEEDED_FIELD_NAMES.filter((n) => !snap.fields.some((f) => f.name === n));
    if (missing.length > 0) md.push(`Seeded fields not found by name in the snapshot: ${missing.join(', ')}.`, '');
    const dup = SEEDED_FIELD_NAMES.filter((n) => snap.fields.filter((f) => f.name === n).length > 1);
    if (dup.length > 0) md.push(`More than one custom field has the name: ${dup.join(', ')} (each is reported).`, '');
  }

  // field.impact shares long project key lists (and leaves rows out) in an answer over Forge's 5 MB limit: unpack it
  const { unpackImpactReport } = await import('../src/resolver-deps');
  let notCoveredShown = false;
  for (const field of targets) {
    const dir = `impact/${safeName(field.id)}`;
    const optionsAnswer = await r.methods['field.options']({ fieldId: field.id });
    out(`${dir}/options.json`, valueOr(optionsAnswer));
    const countAnswer = await r.methods['field.valueCount']({ fieldId: field.id });
    out(`${dir}/valueCount.json`, valueOr(countAnswer));

    md.push(`## ${field.name} (\`${field.id}\`)`, '');
    md.push(`Type ${field.typeKey ?? '-'}; searcher ${field.searcherKey ?? '-'}; clause names ${field.clauseNames.join(', ') || '-'}.`);
    const sum = summaries.get(field.id);
    if (sum) {
      const c = sum.counts;
      const reachBy = (snap.stages.fieldSchemes?.status === 'done') ? 'field schemes' : 'contexts';
      // the fieldConfigs slot holds the field schemes that hold the field on a field-schemes snapshot (engine fieldSummaries)
      const configSlot = reachBy === 'field schemes' ? 'field schemes' : 'field configs';
      md.push(`Reach ${sum.projectReach === -1 ? `every project (${reachBy})` : `${sum.projectReach} projects (${reachBy})`}; screens ${c.screens}, ${configSlot} ${c.fieldConfigs}, workflow rules ${c.workflowRules}, filters ${c.filters}, boards ${c.boards}, request types ${c.requestTypes}, automation rules ${c.automationRules}.`);
    }
    if (countAnswer.ok) md.push(valuesLine(countAnswer.value));
    else md.push(`Values: error ${countAnswer.error.code}: ${countAnswer.error.message}.`);
    if (!optionsAnswer.ok) {
      md.push(`Options: error ${optionsAnswer.error.code}: ${optionsAnswer.error.message}.`, '');
      continue;
    }
    const opt = optionsAnswer.value;
    md.push(optionsLine(opt));
    const schemeLine = (opt.fieldSchemes ?? []).map(fieldSchemeSummary);
    md.push(`Field model ${opt.fieldModel ?? '-'}; field schemes ${schemeLine.join(', ') || '-'}.`, '');

    for (const pc of plannedChanges(field, opt)) {
      const packed = await r.methods['field.impact']({ fieldId: field.id, change: pc.change });
      const answer: Answered<UnpackedImpactReport> = packed.ok ? { ok: true, value: unpackImpactReport(packed.value) } : packed;
      out(`${dir}/${pc.file}`, valueOr(answer));
      md.push(`### ${pc.label}`, '');
      if (!answer.ok) {
        md.push(`Error ${answer.error.code}: ${answer.error.message}`, '');
        continue;
      }
      const rep: UnpackedImpactReport = answer.value;
      if (rep.trimmed !== undefined) md.push(`Rows left out to stay under the answer limit: ${JSON.stringify(rep.trimmed.leftOut)}.`, '');
      if (!notCoveredShown) {
        notCoveredShown = true;
        md.splice(md.indexOf('## Coverage'), 0, '## Not covered (from the first impact report)', '', ...rep.notCovered.map((n) => `- ${oneLine(n)}`), '');
      }
      md.push(`**${oneLine(rep.headline)}**`, '');
      md.push(`Totals: BREAKS ${rep.totals.BREAKS}, MAY_CHANGE ${rep.totals.MAY_CHANGE}, COSMETIC ${rep.totals.COSMETIC}, NONE ${rep.totals.NONE}. File: \`${dir}/${pc.file}\`.`, '');
      md.push('effect | rule | area | objectKind | objectName | projectKeys | what', '');
      const items = rep.groups.flatMap((g) => g.items);
      if (items.length === 0) md.push('- (no items)');
      for (const it of items) md.push(`- ${it.effect} | ${it.rule} | ${it.area} | ${it.objectKind} | ${oneLine(it.objectName)} | ${it.projectKeys.join(', ') || '-'} | ${oneLine(it.what)}`);
      md.push('');
    }
  }
  if (targets.length === 0) md.push('No target fields in the snapshot.', '');
  writeFileSync(join(outDir, 'summary.md'), `${md.join('\n')}\n`, 'utf8');
  files.push('summary.md');
  return { outDir, files, fieldIds: targets.map((f) => f.id) };
}

// ---------------------------------------------------------------------------------------------------------------
// The command.

export interface CrawlLocalArgs {
  all: boolean;
  /** an automation export to import after the crawl (absolute path), or null */
  automation: string | null;
  budgetMs: number;
  reserveMs: number;
  outDir: string;
  help: boolean;
}

export function parseArgs(argv: readonly string[]): CrawlLocalArgs {
  const a: CrawlLocalArgs = { all: false, automation: null, budgetMs: LOCAL_BUDGET_MS, reserveMs: 0, outDir: DEFAULT_OUT_DIR, help: false };
  const num = (flag: string, v: string | undefined): number => {
    const n = Number(v);
    if (v === undefined || !Number.isInteger(n) || n < 0) throw new Error(`${flag} needs a whole number of milliseconds`);
    return n;
  };
  for (let i = 0; i < argv.length; i++) {
    const x = argv[i];
    if (x === '--all') a.all = true;
    else if (x === '--budget-ms') a.budgetMs = num(x, argv[++i]);
    else if (x === '--reserve-ms') a.reserveMs = num(x, argv[++i]);
    else if (x === '--out') {
      const v = argv[++i];
      if (!v) throw new Error('--out needs a directory');
      a.outDir = resolve(v);
    } else if (x === '--automation') {
      const v = argv[++i];
      if (!v) throw new Error('--automation needs an export file');
      a.automation = resolve(v);
    } else if (x === '--help' || x === '-h') a.help = true;
    else throw new Error(`unknown option ${x ?? ''}`);
  }
  return a;
}

export interface MainIo {
  /** the environment to read SITE_* from (default process.env) */
  env?: Record<string, string | undefined>;
  now?: () => Date;
  print?: (line: string) => void;
}

const USAGE = 'usage: node apps/first-cut/scripts/crawl-local.ts [--all] [--budget-ms N] [--reserve-ms N] [--out DIR] [--automation FILE]';

export async function main(argv: string[], io: MainIo = {}): Promise<number> {
  const print = io.print ?? ((l: string) => console.log(l));
  let args: CrawlLocalArgs;
  try {
    args = parseArgs(argv);
  } catch (e) {
    print(`${e instanceof Error ? e.message : String(e)}\n${USAGE}`);
    return 64;
  }
  if (args.help) {
    print(USAGE);
    return 0;
  }
  const env = io.env ?? process.env;
  const baseUrl = (env['SITE_BASE_URL'] ?? '').replace(/\/+$/, '');
  const email = env['SITE_EMAIL'] ?? '';
  const token = env['SITE_API_TOKEN'] ?? '';
  if (!baseUrl || !email || !token) {
    print(`SITE_BASE_URL, SITE_EMAIL and SITE_API_TOKEN must all be set; set them in the environment (an API token of a Jira admin; never commit it).\n${USAGE}`);
    return 2;
  }

  installTsHooks();
  const { nodeJiraFetch, readOnlyGuard } = await import('../src/jira/node-fetch');
  const fetch = readOnlyGuard(nodeJiraFetch(baseUrl, email, token));
  print(`crawl-local: ${baseUrl} (read-only guard on; user API token, not asApp)`);

  const result = await runLocalCrawl({ fetch, budgetMs: args.budgetMs, reserveMs: args.reserveMs, ...(io.now ? { now: io.now } : {}), print });
  if (args.automation !== null && result.status.state === 'done') await importAutomation(result, readFileSync(args.automation, 'utf8'), print);
  const written = await writeOutputs(result, args.outDir, { all: args.all, baseUrl, budgetMs: args.budgetMs, reserveMs: args.reserveMs });
  print(`wrote ${written.files.length} files under ${written.outDir} (impact reports for ${written.fieldIds.length} fields)`);
  return result.status.state === 'done' ? 0 : 1;
}

/** True when this module is the script node was started with (handles Windows drive letters and backslashes). */
export function isDirectRun(importMetaUrl: string, argv1: string | undefined): boolean {
  if (argv1 === undefined) return false;
  try {
    return importMetaUrl === pathToFileURL(resolve(argv1)).href;
  } catch {
    return false;
  }
}

if (isDirectRun(import.meta.url, process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
