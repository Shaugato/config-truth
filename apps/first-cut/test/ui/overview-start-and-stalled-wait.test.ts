// The Overview after Start a new crawl, and on a stalled waiting run:
// - the run a start queued is said to be queued only while no status read made after the start names another run as
//   the current one; when the run it was to replace is current again (its wait event wrote its status back at the
//   same moment), the page says the new run is not running;
// - a stalled waiting run whose wait record could not be read (crawl.status `resumableUnread`) is not said to have lost
//   it: the page says whether it can be continued could not be checked and offers Try again next to Restart crawl; a
//   stalled run that never waited (no waiting line) gets only Restart crawl;
// - the Activity trace shows a share wait that comes before a stage starts (the stage is still pending).
//
// jsdom is a devDependency of this app, loaded with require (so typecheck does not need its types).
import { createRequire } from 'node:module';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Answer, AnswerOf, MethodName } from '../../src/api';
import type { CrawlStatus } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { HOURLY_SHARE_POINTS, shareWaitingWarning } from '../../src/crawl/long-wait';
import { REPLACED_RUN_KEPT_REFUSAL } from '../../src/resolver';
import type { Transport } from '../../ui/src/transport';
import { createFixtureTransport } from '../../ui/src/transport-fixture';
import { staleWaitingEndedNote, staleWaitingUnreadNote } from '../../ui/src/pages/Overview';

type ReactMod = typeof import('react');
type ClientMod = typeof import('react-dom/client');
let React: ReactMod;
let client: ClientMod;
let win: Window & typeof globalThis;

beforeAll(async () => {
  const { JSDOM } = createRequire(import.meta.url)('jsdom') as { JSDOM: new (html: string, o: { url: string }) => { window: Window & typeof globalThis } };
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
  win = dom.window;
  const globals: Record<string, unknown> = { window: win, document: win.document, navigator: win.navigator, HTMLElement: win.HTMLElement, Node: win.Node, Event: win.Event, IS_REACT_ACT_ENVIRONMENT: true };
  for (const [k, v] of Object.entries(globals)) Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  React = await import('react');
  client = await import('react-dom/client');
});

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const unmounts: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const u of unmounts.splice(0)) await u();
});

async function act(fn: () => unknown | Promise<unknown>): Promise<void> {
  await React.act(async () => {
    await fn();
  });
}

async function waitFor(pred: () => boolean, what: string, ms = 5000): Promise<void> {
  const end = Date.now() + ms;
  while (!pred()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(() => sleep(10));
  }
}

const OLD = '20261222T090000Z-long';
const NEW = '20261222T191000Z-next';

/** A run whose fieldConfigs stage waits for the next hour on this site's share; `lastEventAt` minutes ago. */
function shareWaitingStatus(minutesSilent = 1): CrawlStatus {
  const st: CrawlStatus = { runId: OLD, startedAt: '2026-12-22T09:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(OLD, '').stages, lastEventAt: new Date(Date.now() - minutesSilent * 60_000).toISOString() };
  for (const s of ['projects', 'fields', 'contexts', 'screens', 'fieldSchemes'] as const) st.stages[s].status = 'done';
  st.stages.fieldConfigs.status = 'running';
  const until = new Date(Date.now() + 40 * 60_000);
  st.stages.fieldConfigs.warnings = [shareWaitingWarning('fieldConfigs', HOURLY_SHARE_POINTS, until, new Date(), true)];
  return st;
}

type StatusAnswer = AnswerOf<'crawl.status'>;

/** Answers crawl.status with the next of `statuses` (the last one repeats), crawl.start with `start`. */
function transportOf(statuses: StatusAnswer[], start: Answer<{ runId: string }>) {
  const fx = createFixtureTransport();
  const calls: { method: string; payload: unknown }[] = [];
  let i = 0;
  const transport: Transport = {
    ...fx,
    kind: 'forge',
    async invoke(method: MethodName, payload: never) {
      calls.push({ method, payload });
      if (method === 'crawl.status') {
        const a = statuses[Math.min(i, statuses.length - 1)]!;
        i += 1;
        return { ok: true, value: a } as Answer<never>;
      }
      if (method === 'snapshot.coverage') return { ok: false, error: { code: 'NO_SNAPSHOT', message: 'No snapshot yet.' } } as Answer<never>;
      if (method === 'crawl.start') return start as Answer<never>;
      return fx.invoke(method, payload);
    },
    async open() {},
  } as Transport;
  return { transport, calls };
}

async function mount(t: { transport: Transport }) {
  const { OverviewPage } = await import('../../ui/src/pages/Overview');
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const root = client.createRoot(el);
  await act(() => root.render(React.createElement(OverviewPage, { transport: t.transport, pollTiming: { firstMs: 60_000, maxMs: 60_000, fixtureMs: 60_000, waitingMs: 60_000 } })));
  unmounts.push(async () => {
    await act(() => root.unmount());
    el.remove();
  });
  return el;
}

const buttons = (el: HTMLElement) => [...el.querySelectorAll('button')].map((b) => b.textContent ?? '');
const click = async (el: HTMLElement, label: string) => {
  const b = [...el.querySelectorAll('button')].find((x) => x.textContent === label) as HTMLButtonElement;
  await act(() => b.click());
};

describe('Overview: Start a new crawl whose run is overtaken by the run it was to replace', () => {
  const replaceable = (current: CrawlStatus): StatusAnswer => ({ current, live: true, latestRunId: null, latestAsOf: null, replaceable: true, replaceableUntil: new Date(Date.now() + 30 * 60_000).toISOString() });

  it('the status read after the start names the old run: no "queued" notice, and the page says the new run is not running', async () => {
    const old = shareWaitingStatus();
    const t = transportOf([replaceable(old), replaceable(old)], { ok: true, value: { runId: NEW } });
    const el = await mount(t);
    await waitFor(() => buttons(el).includes('Start a new crawl'), 'Start a new crawl');
    await click(el, 'Start a new crawl');
    await waitFor(() => t.calls.filter((c) => c.method === 'crawl.status').length >= 2, 'the status read after the start');
    await waitFor(() => (el.textContent ?? '').includes('is the current run again'), 'the overtaken notice');
    expect(el.textContent).not.toContain(`Crawl ${NEW} queued`);
    expect(el.textContent).toContain(`Crawl ${NEW} was queued, but the crawl it was to replace (${OLD}) is the current run again, so ${NEW} is not running.`);
  });

  it('the status read after the start names the new run: the "queued" notice, nothing about the old run', async () => {
    const old = shareWaitingStatus();
    const fresh: CrawlStatus = { runId: NEW, startedAt: new Date().toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(NEW, '').stages, lastEventAt: null };
    const t = transportOf([replaceable(old), { current: fresh, live: true, latestRunId: null, latestAsOf: null }], { ok: true, value: { runId: NEW } });
    const el = await mount(t);
    await waitFor(() => buttons(el).includes('Start a new crawl'), 'Start a new crawl');
    await click(el, 'Start a new crawl');
    await waitFor(() => (el.textContent ?? '').includes(`Crawl ${NEW} queued`), 'the queued notice');
    expect(el.textContent).not.toContain('is the current run again');
  });

  it('the resolver says the old run was written back: its refusal is shown and no run is said to be queued', async () => {
    const old = shareWaitingStatus();
    const t = transportOf([replaceable(old)], { ok: false, error: { code: 'CRAWL_RUNNING', message: REPLACED_RUN_KEPT_REFUSAL } });
    const el = await mount(t);
    await waitFor(() => buttons(el).includes('Start a new crawl'), 'Start a new crawl');
    await click(el, 'Start a new crawl');
    await waitFor(() => (el.textContent ?? '').includes(REPLACED_RUN_KEPT_REFUSAL), 'the refusal');
    expect(el.textContent).not.toContain('queued. This page checks');
  });
});

describe('Overview: a stalled waiting run whose wait record could not be read', () => {
  const stalled = (o: Partial<StatusAnswer>): StatusAnswer => ({ current: shareWaitingStatus(30), live: false, latestRunId: null, latestAsOf: null, ...o });

  it('says whether it can be continued could not be checked, offers Try again next to Restart crawl, and never says the record is gone', async () => {
    const t = transportOf([stalled({ resumable: false, resumableUnread: true }), stalled({ resumable: true })], { ok: true, value: { runId: NEW } });
    const el = await mount(t);
    await waitFor(() => buttons(el).includes('Try again'), 'Try again');
    expect(buttons(el)).toContain('Restart crawl');
    expect(el.textContent).toContain(staleWaitingUnreadNote('share'));
    expect(el.textContent).not.toContain('is gone');
    expect(el.textContent).not.toContain(staleWaitingEndedNote('share', false));
    // Try again reads the status again; this time the record was read and the run can be continued
    await click(el, 'Try again');
    await waitFor(() => buttons(el).includes('Continue crawl'), 'Continue crawl');
    expect(buttons(el)).not.toContain('Try again');
    expect(t.calls.filter((c) => c.method === 'crawl.start')).toEqual([]);
  });

  it('a stalled run that shows no waiting line gets no Try again, even if an answer says resumableUnread: only Restart crawl and the silent-run note', async () => {
    const dead = shareWaitingStatus(30);
    dead.stages.fieldConfigs.warnings = [];
    const t = transportOf([{ current: dead, live: false, latestRunId: null, latestAsOf: null, resumable: false, resumableUnread: true }], { ok: true, value: { runId: NEW } });
    const el = await mount(t);
    await waitFor(() => buttons(el).includes('Restart crawl'), 'Restart crawl');
    expect(buttons(el)).not.toContain('Try again');
    expect(el.textContent).toContain('The last run has been silent for 20 minutes: its consumer stopped without reporting. Restart to run it again.');
    expect(el.textContent).not.toContain('could not be checked');
  });

  it('records known to be gone (resumable false, no resumableUnread): the "gone" note and no Try again, as before', async () => {
    const t = transportOf([stalled({ resumable: false })], { ok: true, value: { runId: NEW } });
    const el = await mount(t);
    await waitFor(() => buttons(el).includes('Restart crawl'), 'Restart crawl');
    expect(buttons(el)).not.toContain('Try again');
    expect(el.textContent).toContain(staleWaitingEndedNote('share', false));
  });
});

describe('Overview Activity: a share wait before a stage starts', () => {
  it('the trace ends with the waiting stage\'s line, not the previous stage\'s "done"', async () => {
    const st = shareWaitingStatus();
    st.stages.fieldConfigs = { ...st.stages.fieldConfigs, status: 'skipped', warnings: [] };
    const line = shareWaitingWarning('workflows', HOURLY_SHARE_POINTS, new Date(Date.now() + 40 * 60_000), new Date(), false);
    st.stages.workflows.warnings = [line];
    const t = transportOf([{ current: st, live: true, latestRunId: null, latestAsOf: null }], { ok: true, value: { runId: NEW } });
    const el = await mount(t);
    await waitFor(() => el.querySelectorAll('.trace__line').length > 0, 'the trace');
    const last = [...el.querySelectorAll('.trace__line')].at(-1)!;
    expect(last.textContent).toContain(`Workflows: ${line.slice('workflows: '.length)}`);
    expect(last.className).toContain('trace__line--warning');
  });
});
