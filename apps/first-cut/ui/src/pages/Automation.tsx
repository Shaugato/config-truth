// Automation: Forge cannot read automation rules, so the admin uploads the rules export here. The file is parsed in the
// browser (parseAutomationExport); only the field references, rule ids and the count go to the resolver. Each import adds
// its rules to the stored one (a rule already imported is replaced by the new file's copy), so a split export is imported
// file by file; Clear import starts again.
//
// Forge limits one bridge call to 500 KB, so a large file is sent in parts of whole rules (planImportBatches); the page
// shows the progress. The resolver holds the parts until the last one arrives and then stores the file as one import
// (importAutomationPart), so a file whose import stops part way changes nothing: when a part before the last fails, the
// page says none of the file's rules were imported and names them. The last part (or the only one) is the call that
// stores the file, so when it fails with an error that can come after the store (a storage, transport or internal
// error), the page says the file may or may not be in the import and reads Current import again. A part Forge refuses because the app used up its storage calls for
// the minute (STORAGE_BUSY) is sent again after a minute, up to IMPORT_PART_RETRIES times, before the import stops.
//
// The parser matches a reference, by name or by id, only against the snapshot's fields (fields.list), so the file's JSON
// is kept and parsed again whenever the field list arrives, and Import is offered only once the field list has answered:
// an import parsed against no field would store the rules with no reference and the reports would call automation covered.
// The field list is asked for only once a file is chosen: on a large site it takes several fields.list calls, each
// reading every array of the list from storage, and opening the page to read the current import needs none of them.
//
// The chosen file and the import's progress are an AutomationSession, which the App holds (useAutomationSession) and
// passes in: a nav click remounts this page, and an import running part by part must keep its progress, keep the file
// input off and, when it ends, make the page on screen read the stored import again. Rendered alone (tests), the page
// keeps its own session.
import { useCallback, useMemo, useState } from 'react';
import type { ChangeEvent } from 'react';
import { parseAutomationExport } from '../../../src/automation/parse-export';
import type { FieldNameIndex, ParsedExport } from '../../../src/automation/parse-export';
import { Empty, ErrorNotice, Loading, Notice } from '../components';
import { formatDateTime, plural } from '../format';
import { useAction, useAnswer } from '../hooks';
import { planImportBatches } from '../import-batches';
import type { Transport } from '../transport';

type Parsed = { fileName: string; size: number; parsed: ParsedExport } | { fileName: string; size: number; error: string };
/** The chosen file as read: its JSON (parsed against the field list as it stands), or why it could not be read. */
type Chosen = { fileName: string; size: number; json: unknown } | { fileName: string; size: number; error: string };

/** The import as it runs part by part. */
type ImportState =
  | { phase: 'idle' }
  | { phase: 'running'; done: number; total: number; waitingForStorage: boolean }
  | { phase: 'done'; refCount: number; importedAt: string; parts: number }
  | {
      phase: 'failed';
      error: { code: string; message: string };
      done: number;
      total: number;
      /** the file's rules, by name */
      notImported: string[];
      /** the failed call was the one that stores the file, and its error can come after the store: the file may be in the import */
      mayBeStored: boolean;
    };

/** The page's state that outlives one mount of the page: the chosen file and the import as it runs. */
export type AutomationSession = {
  chosen: Chosen | null;
  setChosen: (c: Chosen | null) => void;
  /** the browser is reading the chosen file */
  reading: boolean;
  setReading: (r: boolean) => void;
  importState: ImportState;
  setImportState: (s: ImportState) => void;
  /** the file input's key: bumped by Clear import so the input remounts empty (a browser fires no change event for the same file again) */
  inputKey: number;
  bumpInputKey: () => void;
  /** bumped when an import ends or is cleared: part of the key of the page's snapshot.coverage call, so the page reads the stored import again */
  storedEpoch: number;
  bumpStored: () => void;
};

export function useAutomationSession(): AutomationSession {
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [reading, setReading] = useState(false);
  const [importState, setImportState] = useState<ImportState>({ phase: 'idle' });
  const [inputKey, setInputKey] = useState(0);
  const [storedEpoch, setStoredEpoch] = useState(0);
  const bumpInputKey = useCallback(() => setInputKey((k) => k + 1), []);
  const bumpStored = useCallback(() => setStoredEpoch((k) => k + 1), []);
  return { chosen, setChosen, reading, setReading, importState, setImportState, inputKey, bumpInputKey, storedEpoch, bumpStored };
}

/** A fresh id for one import of one file (the parts it is sent in share it). */
function newImportId(): string {
  const c = (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  return c?.randomUUID ? c.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * Errors the resolver answers before it stores anything (the payload or the caller is refused, or the earlier parts are
 * gone). Any other error of the storing call (the last part, or the only one) can come after the file was stored: a
 * storage call refused while the old import's keys are removed, or an answer lost on the way back.
 */
const ANSWERED_BEFORE_STORING: ReadonlySet<string> = new Set(['BAD_PAYLOAD', 'BAD_REQUEST', 'IMPORT_PARTS_MISSING', 'FORBIDDEN', 'ADMIN_CHECK_FAILED']);

/** How many rule names a failure lists before "and N more". */
const LISTED_RULES = 20;

/** How long the page waits before it sends again a part Forge refused for the storage limit (a per-minute limit). */
export const STORAGE_RETRY_MS = 60_000;
/** How many times one part is sent again after a STORAGE_BUSY answer. */
export const IMPORT_PART_RETRIES = 2;

export function AutomationPage({ transport, session, storageRetryMs = STORAGE_RETRY_MS }: {
  transport: Transport;
  session?: AutomationSession;
  /** the wait before a refused part is sent again (tests shorten it) */
  storageRetryMs?: number;
}) {
  const own = useAutomationSession();
  const { chosen, setChosen, reading, setReading, importState, setImportState, inputKey, bumpInputKey, storedEpoch, bumpStored } = session ?? own;
  const coverage = useAnswer(transport, 'snapshot.coverage', {}, `coverage:${storedEpoch}`);
  /** a file is chosen or being read: only then are the field names needed */
  const wantList = chosen !== null || reading;
  const list = useAnswer(transport, 'fields.list', {}, 'fields', wantList);
  const importing = importState.phase === 'running';
  const clearAction = useAction(transport, 'automation.clear');

  const fieldIndex: FieldNameIndex[] = useMemo(() => (list.load.value?.fields ?? []).map((f) => ({ id: f.field.id, name: f.field.name, clauseNames: f.field.clauseNames })), [list.load.value]);
  const fieldsReady = wantList && list.load.state === 'ok';
  // parsed again when the field list arrives or changes, so a file chosen early is matched against the real fields
  const parsed: Parsed | null = useMemo(() => {
    if (!chosen) return null;
    if ('error' in chosen) return chosen;
    try {
      return { fileName: chosen.fileName, size: chosen.size, parsed: parseAutomationExport(chosen.json, fieldIndex) };
    } catch (err) {
      return { fileName: chosen.fileName, size: chosen.size, error: err instanceof Error ? err.message : String(err) };
    }
  }, [chosen, fieldIndex]);

  function onFile(e: ChangeEvent<HTMLInputElement>) {
    const input = e.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    // emptied at once, so choosing the same file again (after an edit, a failed parse or a clear) fires change again;
    // the summary below names the file that was read
    input.value = '';
    setImportState({ phase: 'idle' });
    setReading(true);
    const reader = new FileReader();
    reader.onerror = () => {
      setReading(false);
      setChosen({ fileName: file.name, size: file.size, error: 'The browser could not read the file.' });
    };
    reader.onload = () => {
      setReading(false);
      try {
        const json: unknown = JSON.parse(String(reader.result));
        setChosen({ fileName: file.name, size: file.size, json });
      } catch (err) {
        setChosen({ fileName: file.name, size: file.size, error: err instanceof Error ? err.message : String(err) });
      }
    };
    reader.readAsText(file);
  }

  async function onImport() {
    if (!fieldsReady || !parsed || !('parsed' in parsed) || importing) return;
    // parts of whole rules, each under Forge's request limit; sent one after another so each merges into the last
    const batches = planImportBatches({ ruleCount: parsed.parsed.ruleCount, ruleIds: parsed.parsed.ruleIds, refs: parsed.parsed.refs });
    // the parts of one file name one import, so the resolver merges them as one file (and moves the import time forward)
    const importId = newImportId();
    let refCount = 0;
    let importedAt = '';
    for (let i = 0; i < batches.length; i++) {
      setImportState({ phase: 'running', done: i, total: batches.length, waitingForStorage: false });
      const batch = batches[i] as (typeof batches)[number];
      const payload = batches.length > 1 ? { ...batch.payload, part: { importId, index: i, count: batches.length } } : batch.payload;
      let a = await transport.invoke('automation.import', payload);
      // Forge's storage limit is per minute: the same part is sent again once the minute has passed
      for (let retry = 0; !a.ok && a.error.code === 'STORAGE_BUSY' && retry < IMPORT_PART_RETRIES; retry++) {
        setImportState({ phase: 'running', done: i, total: batches.length, waitingForStorage: true });
        await new Promise((r) => setTimeout(r, storageRetryMs));
        setImportState({ phase: 'running', done: i, total: batches.length, waitingForStorage: false });
        a = await transport.invoke('automation.import', payload);
      }
      if (!a.ok) {
        // the parts are stored together at the last one: a part before it failing means none of the file's rules is in
        // the import; the last one failing may have come after the store
        const mayBeStored = i === batches.length - 1 && !ANSWERED_BEFORE_STORING.has(a.error.code);
        setImportState({ phase: 'failed', error: a.error, done: i, total: batches.length, notImported: batches.flatMap((b) => b.ruleLabels), mayBeStored });
        bumpStored();
        return;
      }
      refCount += a.value.refCount;
      importedAt = a.value.importedAt;
    }
    setImportState({ phase: 'done', refCount, importedAt, parts: batches.length });
    bumpStored();
  }

  async function onClear() {
    const a = await clearAction.run({});
    if (a.ok) {
      setChosen(null);
      setImportState({ phase: 'idle' });
      bumpInputKey();
      bumpStored();
    }
  }

  const current = coverage.load.state === 'ok' ? coverage.load.value.automation : null;

  return (
    <div>
      <h1 className="page-title">Automation rules</h1>
      <p className="page-lede">
        Forge apps cannot read automation rules: Atlassian blocks the rule management API for Forge and OAuth apps. So this page reads the export file instead, in your browser. The app receives the id of every rule in the file and, for each place a rule names a custom field, the rule’s name, state and projects, the component, where it sits in the rule and the text that names the field. The rest of the file stays in your browser.
      </p>

      <div className="card">
        <h2 className="section-title">Current import</h2>
        {coverage.load.state === 'loading' && !coverage.load.value ? <Loading what="import state" /> : null}
        {coverage.load.state === 'error' && coverage.load.error.code !== 'NO_SNAPSHOT' ? <ErrorNotice error={coverage.load.error} title="Could not read the import state" onRetry={coverage.reload} /> : null}
        {coverage.load.state === 'error' && coverage.load.error.code === 'NO_SNAPSHOT' ? (
          <p className="muted">No snapshot yet. The rules export can be imported once a crawl has completed: its references are matched to the fields the crawl read.</p>
        ) : null}
        {coverage.load.state === 'ok' && !current ? <Empty>No rules export imported. Impact reports list automation under Not covered until one is.</Empty> : null}
        {current ? (
          <dl className="kv">
            <dt>Imported</dt>
            <dd>{formatDateTime(current.importedAt)}</dd>
            <dt>Rules</dt>
            <dd>{plural(current.ruleCount, 'rule')}</dd>
            <dt></dt>
            <dd className="muted small">When several files were imported, this is the time of the oldest one still in the import.</dd>
            <dt></dt>
            <dd>
              <button type="button" className="btn btn--danger" onClick={onClear} disabled={clearAction.pending || importing} title={importing ? 'An import is running: clear it once the import ends.' : undefined}>
                {clearAction.pending ? 'Clearing…' : 'Clear import'}
              </button>
            </dd>
          </dl>
        ) : null}
        {current && importing ? <p className="muted small">An import is running. This is the import as it was before it; the file is added when its last part arrives, and this is read again then.</p> : null}
        {clearAction.error ? <ErrorNotice error={clearAction.error} title="Could not clear the import" /> : null}
      </div>

      <div className="card">
        <h2 className="section-title">Import an export</h2>
        <ol className="small">
          <li>In Jira: Settings → System → Automation rules → ⋯ → Export rules. Jira downloads one JSON file (5 MB cap). If the export is split, import each file: each import adds its rules to the current one.</li>
          <li>Choose the file below. The parser finds every rule component that names a custom field, by name or by id.</li>
          <li>Review the summary, then Import. Reports then list the rules that refer to a field.</li>
        </ol>
        {wantList && !fieldsReady && list.load.state !== 'error' ? <Loading what="field names for matching" /> : null}
        {wantList && list.load.state === 'error' ? (
          <Notice kind="warning">
            {list.load.error.code === 'NO_SNAPSHOT'
              ? 'No crawl has completed yet, so no field is known: references, by name or by id, cannot be matched until a crawl completes. Import is turned off until then.'
              : `The field list could not be read (${list.load.error.code}), so references, by name or by id, cannot be matched. Import is turned off until it can be read.`}
            {list.load.error.code !== 'NO_SNAPSHOT' ? (
              <>
                {' '}
                <button type="button" className="btn btn--small" onClick={list.reload}>
                  Try again
                </button>
              </>
            ) : null}
          </Notice>
        ) : null}
        <label className="field-label">
          Rules export (JSON)
          <input key={inputKey} className="file-input" type="file" accept="application/json,.json" onChange={onFile} disabled={importing} />
        </label>
        {reading ? <Loading what="file" /> : null}

        {parsed && 'error' in parsed ? <ErrorNotice error={{ code: 'PARSE_FAILED', message: `${parsed.fileName}: ${parsed.error}` }} title="The file could not be parsed" /> : null}

        {parsed && 'parsed' in parsed ? (
          <div>
            <h3 className="section-title">Parsed {parsed.fileName}</h3>
            <dl className="kv">
              <dt>Rules in file</dt>
              <dd>{parsed.parsed.ruleCount}</dd>
              {fieldsReady ? (
                <>
                  <dt>Field references</dt>
                  <dd>{parsed.parsed.refs.length}</dd>
                  <dt>Rules naming a field</dt>
                  <dd>{new Set(parsed.parsed.refs.map((r) => r.ruleId)).size}</dd>
                  <dt>Fields referenced</dt>
                  <dd>{new Set(parsed.parsed.refs.map((r) => r.fieldId)).size}</dd>
                </>
              ) : (
                <>
                  <dt>Field references</dt>
                  <dd className="muted">not matched yet: no field names to match against</dd>
                </>
              )}
            </dl>
            {parsed.parsed.warnings.length > 0 ? (
              <Notice kind="warning">
                <p>
                  <b>{plural(parsed.parsed.warnings.length, 'part')} of the file not understood:</b>
                </p>
                <ul className="warnings small">
                  {parsed.parsed.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </Notice>
            ) : null}
            {!fieldsReady ? null : parsed.parsed.refs.length > 0 ? (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">Rule</th>
                      <th scope="col">State</th>
                      <th scope="col">Component</th>
                      <th scope="col">Field</th>
                      <th scope="col">As written</th>
                    </tr>
                  </thead>
                  <tbody>
                    {parsed.parsed.refs.slice(0, 200).map((r, i) => (
                      <tr key={i}>
                        <td>{r.ruleName}</td>
                        <td>{r.state}</td>
                        <td>
                          {r.componentKind} <span className="muted small mono">{r.componentType}</span>
                        </td>
                        <td className="mono">{r.fieldId}</td>
                        <td className="mono">{r.asWritten}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {parsed.parsed.refs.length > 200 ? <p className="muted small">Showing the first 200 of {parsed.parsed.refs.length} references; all are imported.</p> : null}
              </div>
            ) : (
              <Empty>No rule in this file names a custom field.</Empty>
            )}
            {current && importState.phase !== 'done' ? (
              <p className="muted small">
                Adds to the current import of {plural(current.ruleCount, 'rule')}; a rule already imported is replaced by this file’s copy. To start again from this file alone, clear the import first.
              </p>
            ) : null}
            <p>
              <button type="button" className="btn btn--primary" onClick={onImport} disabled={importing || !fieldsReady}>
                {importing ? 'Importing…' : `Import ${plural(parsed.parsed.refs.length, 'reference')}`}
              </button>
            </p>
            {importState.phase === 'running' && importState.total > 1 && !importState.waitingForStorage ? (
              <p className="muted small" role="status">
                Sending part {importState.done + 1} of {importState.total} (Forge takes at most 500 KB per call, so a large file is sent in parts of whole rules; the file is added to the import when its last part arrives).
              </p>
            ) : null}
            {importState.phase === 'running' && importState.waitingForStorage ? (
              <p className="muted small" role="status">
                Forge refused {importState.total > 1 ? `part ${importState.done + 1} of ${importState.total}` : 'the import'}: the app used up its storage calls for this minute. It is sent again in a minute.
              </p>
            ) : null}
            {!fieldsReady ? (
              <p className="muted small">
                {list.load.state === 'error' ? 'Import is turned off: no field is known to match the references against.' : 'Import waits for the field names; the summary above is updated when they arrive.'}
              </p>
            ) : null}
            {importState.phase === 'failed' ? (
              <>
                <ErrorNotice error={importState.error} title={importState.total > 1 ? `The import failed at part ${importState.done + 1} of ${importState.total}` : 'The import failed'} />
                {importState.mayBeStored ? (
                  <Notice kind="warning">
                    <p>
                      {importState.total > 1 ? 'The last part is where the parts are added to the import together, and this error does not show whether that happened' : 'This error does not show whether the file was stored'}
                      {`, so the file’s ${plural(importState.notImported.length, 'rule')} may or may not be in the import. Current import above has been read again.`}
                    </p>
                    <p className="small">Import the same file again to be sure: a rule already imported is replaced, not counted twice.</p>
                  </Notice>
                ) : (
                  <Notice kind="warning">
                    <p>
                      {importState.total > 1 ? 'Nothing from this file was imported: its parts are added to the import together, when the last one arrives. ' : 'Nothing was imported. '}
                      {plural(importState.notImported.length, 'rule')} {importState.notImported.length === 1 ? 'was' : 'were'} not imported, so reports do not include {importState.notImported.length === 1 ? 'it' : 'them'}:
                    </p>
                    <ul className="warnings small">
                      {importState.notImported.slice(0, LISTED_RULES).map((name, i) => (
                        <li key={i}>{name}</li>
                      ))}
                      {importState.notImported.length > LISTED_RULES ? <li>and {importState.notImported.length - LISTED_RULES} more</li> : null}
                    </ul>
                    <p className="small">Import the same file again to retry: a rule already imported is replaced, not counted twice.</p>
                  </Notice>
                )}
              </>
            ) : null}
            {importState.phase === 'done' ? (
              <Notice kind="success">
                Imported {plural(importState.refCount, 'reference')} at {formatDateTime(importState.importedAt)}
                {importState.parts > 1 ? ` in ${importState.parts} parts` : ''}. Impact reports now include these rules.
              </Notice>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
