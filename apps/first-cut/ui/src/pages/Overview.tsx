// Overview: the crawl (per-stage status, Start crawl, a live activity trace while it runs), the latest snapshot's
// "as of", what the snapshot could not read, and how the app reads the site.
import { useEffect, useMemo, useRef, useState } from 'react';
import type { CrawlStatus } from '../../../src/model/types';
import { STAGES } from '../../../src/model/types';
import { Empty, ErrorNotice, Loading, NotCoveredList, Notice, StatusBadge } from '../components';
import { STAGE_EXPLAINER, STAGE_LABEL, durationLabel, failedRunOutcome, fieldModelOfCoverage, formatDateTime, formatTime, isModelSkip, modelSkipNote, notCoveredLines, relativeTime, traceLines, warningText } from '../format';
import { useAction, useAnswer, usePageVisible } from '../hooks';
import type { Transport } from '../transport';

/**
 * How often the Overview reads crawl.status while a run is going. Every crawl.status call on Forge makes one Jira call
 * (the admin check, POST /rest/api/3/permissions/check), and that call counts against Jira's hourly quota on the app's
 * calls, which by default every site that installs the app shares (JIRA_QUOTA_NOTE). The stage table changes only a few
 * times per stage, so the page reads it every `firstMs` and, while an answer says the same as the one before, waits twice
 * as long each time, up to `maxMs`; a change (or a new run) starts again at `firstMs`. A hidden tab does not read it at all.
 * The fixture (`?fixture=1`) makes no Jira call and advances one stage per read, so it reads every `fixtureMs`.
 */
export interface PollTiming {
  firstMs: number;
  maxMs: number;
  fixtureMs: number;
}

export const POLL_TIMING: PollTiming = { firstMs: 5000, maxMs: 30000, fixtureMs: 3000 };

/** The wait before the next crawl.status read: `firstMs` after an answer that changed something, else twice the last wait, at most `maxMs`. */
export function nextPollMs(lastMs: number, changed: boolean, t: PollTiming = POLL_TIMING): number {
  return changed ? t.firstMs : Math.min(Math.max(lastMs, t.firstMs) * 2, t.maxMs);
}

/**
 * Jira's hourly quota on an app's REST calls (developer.atlassian.com/cloud/jira/platform/rate-limiting): on the default
 * tier one quota is shared by every site that installs the app, and once it is spent Jira refuses the app's calls until
 * the next full UTC hour.
 */
export const JIRA_QUOTA_NOTE =
  'Jira limits the calls an app makes in an hour, and by default every site that installs the app shares one limit. When it is used up, Jira refuses the app’s calls until the next full hour (UTC): until then a crawl cannot read the site, and the pages cannot check that you are a Jira admin.';

/** Under Stages when crawl.status could not be read (its error is shown above, under Latest snapshot). */
export const STATUS_UNREAD_STAGES = 'The crawl status could not be read, so the stages are not shown. Try again above.';
/** Under Activity when crawl.status could not be read. */
export const STATUS_UNREAD_ACTIVITY = 'The crawl status could not be read, so the activity is not shown.';
/** The disabled Start crawl button's title when crawl.status could not be read. */
export const STATUS_UNREAD_START = 'The crawl status could not be read, so whether a crawl is running is not known. Try again above, then start a crawl.';

export function OverviewPage({ transport, pollTiming = POLL_TIMING }: { transport: Transport; pollTiming?: PollTiming }) {
  const status = useAnswer(transport, 'crawl.status', {}, 'status');
  const coverage = useAnswer(transport, 'snapshot.coverage', {}, 'coverage');
  const start = useAction(transport, 'crawl.start');
  const [now, setNow] = useState(() => new Date());

  const current: CrawlStatus | null = status.load.value?.current ?? null;
  /**
   * No crawl.status answer has been read yet (the first read is loading, or it failed): whether a run exists or is
   * going is not known, so the page says neither "no crawl has run" nor offers Start crawl. `current` alone is null both
   * then and when no run exists.
   */
  const statusUnknown = !status.load.value;
  const statusUnread = statusUnknown && status.load.state === 'error';
  const running = current?.state === 'running';
  /** running but silent for 20 minutes: the consumer died; the resolver allows a restart */
  const stale = running && status.load.value?.live === false;

  const fixture = transport.kind === 'fixture';
  const visible = usePageVisible();
  const [pollMs, setPollMs] = useState(() => (fixture ? pollTiming.fixtureMs : pollTiming.firstMs));
  /** one more for every crawl.status answer (or failure): the next read is timed from the last answer, never stacked */
  const [answers, setAnswers] = useState(0);
  /** what the last crawl.status answer said about the run, to tell whether the next one changed anything */
  const lastRun = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (status.load.state === 'loading') return;
    const said = status.load.state === 'ok' ? JSON.stringify(status.load.value.current) : undefined;
    const changed = said !== undefined && said !== lastRun.current;
    if (said !== undefined) lastRun.current = said;
    // a failed read (a rate limit, an outage) waits longer too, as an answer that changed nothing does
    setPollMs((ms) => (fixture ? pollTiming.fixtureMs : nextPollMs(ms, changed, pollTiming)));
    setAnswers((n) => n + 1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status.load]);

  const polling = running && !stale && visible;
  useEffect(() => {
    if (!polling) return;
    const h = setTimeout(() => {
      status.reload();
      setNow(new Date());
    }, pollMs);
    return () => clearTimeout(h);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [polling, pollMs, answers]);

  // a tab shown again while a run is going reads the status at once, not after the wait it had reached
  const wasVisible = useRef(visible);
  useEffect(() => {
    const shownAgain = visible && !wasVisible.current;
    wasVisible.current = visible;
    if (shownAgain && running && !stale) {
      status.reload();
      setNow(new Date());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible]);

  // when a run finishes, the snapshot changed: re-read coverage once
  const finishedAt = current?.finishedAt ?? null;
  useEffect(() => {
    if (finishedAt) coverage.reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finishedAt]);

  /** the run the stored snapshot is from; null when no crawl has stored one */
  const latestRunId = status.load.value?.latestRunId ?? null;
  const trace = useMemo(() => traceLines(current, latestRunId), [current, latestRunId]);
  // the last answer stays while coverage reloads (after a run finishes), so the list does not flash to the never-read lines
  const notCovered = useMemo(() => notCoveredLines(coverage.load.value ?? null), [coverage.load]);

  async function onStart() {
    await start.run({});
    // read the status whatever the answer: a refusal (CRAWL_RUNNING) means another tab or admin started a run, which the
    // page then shows and polls like its own
    status.reload();
  }

  /** the run this page started, as the status now reports it: null until the status names it */
  const startedRunId = start.value && !start.error ? start.value.runId : null;
  const startedRun = startedRunId !== null && current?.runId === startedRunId ? current : null;

  const latestAsOf = status.load.value?.latestAsOf ?? null;
  const model = fieldModelOfCoverage(coverage.load.state === 'ok' ? coverage.load.value : null);

  return (
    <div>
      <h1 className="page-title">Overview</h1>
      <p className="page-lede">
        Config Truth reads your Jira site through the REST API, stores one snapshot, and answers what a change to a custom field would break: the exact object, the exact reason, a link, and an honest list of what it could not read.
      </p>

      <div className="card-row">
        <div className="card">
          <h2 className="section-title">Latest snapshot</h2>
          {status.load.state === 'loading' && !status.load.value ? <Loading what="crawl status" /> : null}
          {status.load.state === 'error' ? <ErrorNotice error={status.load.error} title="Could not read the crawl status" onRetry={status.reload} /> : null}
          {status.load.value ? (
            <dl className="kv">
              <dt>As of</dt>
              <dd>{latestAsOf ? `${formatDateTime(latestAsOf)} (${relativeTime(latestAsOf, now)})` : 'No completed crawl yet'}</dd>
              <dt>Run</dt>
              <dd className="mono">{status.load.value.latestRunId ?? '-'}</dd>
              <dt>Current state</dt>
              <dd>{current ? <StatusBadge status={current.state === 'running' ? 'running' : current.state === 'done' ? 'done' : 'failed'} /> : <span className="muted">no run yet</span>}</dd>
              {coverage.load.state === 'ok' ? (
                <>
                  <dt>Field model</dt>
                  <dd>
                    {model === 'fieldSchemes'
                      ? 'Field schemes (where a field is available and required is set per field scheme)'
                      : model === 'fieldConfigurations'
                        ? 'Field configurations and contexts'
                        : <span className="muted">not known: the Field schemes stage did not finish</span>}
                  </dd>
                </>
              ) : null}
            </dl>
          ) : null}
        </div>
        <div className="card">
          <h2 className="section-title">Crawl</h2>
          <p className="muted small">
            Ten stages, read in order through <code>asApp()</code> REST calls. A stage that Jira refuses (no Jira Software, no JSM) is skipped and listed under Not covered, never guessed.
          </p>
          <p className="muted small">{JIRA_QUOTA_NOTE}</p>
          <button
            type="button"
            className="btn btn--primary"
            onClick={onStart}
            disabled={(running && !stale) || start.pending || status.load.state === 'loading' || statusUnknown}
            title={statusUnread ? STATUS_UNREAD_START : undefined}
          >
            {running && !stale ? 'Crawl running…' : start.pending ? 'Starting…' : stale ? 'Restart crawl' : 'Start crawl'}
          </button>
          {stale ? <Notice kind="warning">The last run has been silent for 20 minutes: its consumer stopped without reporting. Restart to run it again.</Notice> : null}
          {start.error ? <ErrorNotice error={start.error} title="The crawl did not start" /> : null}
          {startedRunId !== null && !stale && (!startedRun || startedRun.state === 'running') ? (
            <Notice kind="success">
              Crawl <code>{startedRunId}</code> queued. This page checks its progress while it runs.
            </Notice>
          ) : null}
          {startedRun?.state === 'done' ? (
            <Notice kind="success">
              Crawl <code>{startedRun.runId}</code> finished and stored its snapshot.
            </Notice>
          ) : null}
          {startedRun?.state === 'failed' ? (
            <Notice kind="warning">
              Crawl <code>{startedRun.runId}</code> failed; {failedRunOutcome(startedRun.runId, latestRunId)} The stages below show which one stopped and why.
            </Notice>
          ) : null}
        </div>
      </div>

      <h2 className="section-title">Stages</h2>
      {statusUnknown ? (
        statusUnread ? <p className="muted">{STATUS_UNREAD_STAGES}</p> : null
      ) : !current ? (
        <Empty>No crawl has run yet. Start one above; the stages appear here as they run.</Empty>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">Stage</th>
                <th scope="col">Status</th>
                <th scope="col" className="num">Records</th>
                <th scope="col" className="num">Calls</th>
                <th scope="col">Duration</th>
                <th scope="col">Warnings</th>
              </tr>
            </thead>
            <tbody>
              {STAGES.map((s) => {
                const m = current.stages[s];
                const modelSkip = isModelSkip(m);
                return (
                  <tr key={s}>
                    <td>{STAGE_LABEL[s]}</td>
                    <td>{modelSkip ? <span className="badge badge--notused">Not used</span> : <StatusBadge status={m.status} />}</td>
                    <td className={`num${m.count === 0 ? ' num--zero' : ''}`}>{m.count}</td>
                    <td className={`num${m.calls === 0 ? ' num--zero' : ''}`}>{m.calls}</td>
                    <td>{m.status === 'pending' ? '-' : durationLabel(m.startedAt, m.finishedAt, now)}</td>
                    <td>
                      {modelSkip ? <span className="muted small" title={m.warnings.join('\n')}>{modelSkipNote(m)}</span> : null}
                      {!modelSkip && m.error ? <span className="small">{m.error}</span> : null}
                      {modelSkip ? null : m.warnings.length > 0 ? (
                        <ul className="warnings small">
                          {m.warnings.map((w, i) => (
                            <li key={i}>{warningText(s, w)}</li>
                          ))}
                        </ul>
                      ) : m.error ? null : (
                        <span className="muted">none</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <h2 className="section-title">Activity</h2>
      {statusUnknown ? (
        statusUnread ? <p className="muted">{STATUS_UNREAD_ACTIVITY}</p> : null
      ) : trace.length === 0 ? (
        <Empty>Nothing read yet. The trace of each stage appears here while a crawl runs and stays as the record of what was read.</Empty>
      ) : (
        <ol className="trace" aria-live="polite" aria-label="Crawl activity">
          {trace.map((l, i) => (
            <li key={i} className={`trace__line trace__line--${l.kind === 'warning' ? 'warning' : l.status}`}>
              <span className="trace__time">{formatTime(l.at)}</span>
              <span className="trace__dot" aria-hidden="true" />
              <span className="trace__text">{l.text}</span>
            </li>
          ))}
        </ol>
      )}

      <h2 className="section-title">Not covered</h2>
      <p className="muted small">What this snapshot did not read. Every impact report lists these lines, and adds any that apply only to the change it judges; nothing in it is inferred.</p>
      {coverage.load.state === 'loading' && !coverage.load.value ? <Loading what="coverage" /> : null}
      {coverage.load.state === 'error' && coverage.load.error.code !== 'NO_SNAPSHOT' ? <ErrorNotice error={coverage.load.error} title="Could not read the coverage" onRetry={coverage.reload} /> : null}
      {coverage.load.state === 'error' && coverage.load.error.code === 'NO_SNAPSHOT' ? <p className="muted">No snapshot yet, so nothing has been read. Until a crawl completes, everything below is not covered.</p> : null}
      {/* while coverage loads, or when it could not be read, there is no list: the never-read lines alone would read as the
          whole answer. With no snapshot (NO_SNAPSHOT) they are the whole answer. */}
      {coverage.load.value || (coverage.load.state === 'error' && coverage.load.error.code === 'NO_SNAPSHOT') ? <NotCoveredList lines={notCovered} /> : null}

      <details className="disclosure">
        <summary>How it reads your site</summary>
        <ol className="stage-list">
          {STAGES.map((s) => (
            <li key={s}>
              <b>{STAGE_LABEL[s]}</b>
              <span>{STAGE_EXPLAINER[s]}</span>
            </li>
          ))}
        </ol>
        <p className="muted small">Every call is app-level (asApp), read-only, and counted in the table above. The app writes nothing to Jira.</p>
      </details>
    </div>
  );
}
