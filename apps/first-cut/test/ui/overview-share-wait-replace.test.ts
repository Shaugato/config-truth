// The Overview while a crawl waits for the next hour on this site's share of Jira's hourly limit (src/crawl/long-wait.ts
// shareWaitingWarning). Such waits count toward no limit of the run's waits, so a large site's crawl can wait hour after
// hour while it stays live: when crawl.status says the run is `replaceable`, the page offers Start a new crawl next to
// "Crawl running…", and asks crawl.start with `fresh`. Once a snapshot was read over more than an hour, the Latest
// snapshot card says when reading began, as its "as of" is when the crawl finished.
//
// jsdom is a devDependency of this app, loaded with require (so typecheck does not need its types).
import { createRequire } from 'node:module';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Answer, AnswerOf, MethodName } from '../../src/api';
import type { CrawlStatus, StageMeta } from '../../src/model/types';
import { STAGES, emptySnapshot } from '../../src/model/types';
import { HOURLY_SHARE_POINTS, shareWaitingWarning } from '../../src/crawl/long-wait';
import type { Transport } from '../../ui/src/transport';
import { createFixtureTransport } from '../../ui/src/transport-fixture';
import { REPLACE_SHARE_WAIT_NOTE, WAITING_SHARE_NEXT_STAGE_NOTE, WAITING_SHARE_NOTE, replaceShareWaitNote, shareWaitBeforeStage } from '../../ui/src/pages/Overview';
import { SHARE_WAIT_ENDING_REFUSAL } from '../../src/resolver';
import { READ_SPAN_NOTE_MS, readSpanOf } from '../../ui/src/format';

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

const RUN = '20261222T090000Z-long';

/** A run 10 hours in whose fieldConfigs stage waits for the next hour on this site's share. */
function shareWaitingStatus(): CrawlStatus {
  const st: CrawlStatus = { runId: RUN, startedAt: '2026-12-22T09:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(RUN, '').stages, lastEventAt: new Date().toISOString() };
  for (const s of ['projects', 'fields', 'contexts', 'screens', 'fieldSchemes'] as const) st.stages[s].status = 'done';
  st.stages.fieldConfigs.status = 'running';
  const until = new Date(Date.now() + 40 * 60_000);
  st.stages.fieldConfigs.warnings = [shareWaitingWarning('fieldConfigs', HOURLY_SHARE_POINTS, until, new Date(), true)];
  return st;
}

function overviewTransport(current: CrawlStatus, replaceable: boolean | undefined, o: { replaceableUntil?: string; startRefusal?: string } = {}) {
  const fx = createFixtureTransport();
  const starts: unknown[] = [];
  const transport: Transport = {
    ...fx,
    kind: 'forge',
    async invoke(method: MethodName, payload: never) {
      if (method === 'crawl.status') {
        return { ok: true, value: { current, live: true, latestRunId: null, latestAsOf: null, ...(replaceable === undefined ? {} : { replaceable }), ...(o.replaceableUntil === undefined ? {} : { replaceableUntil: o.replaceableUntil }) } } as Answer<never>;
      }
      if (method === 'snapshot.coverage') return { ok: false, error: { code: 'NO_SNAPSHOT', message: 'No snapshot yet.' } } as Answer<never>;
      if (method === 'crawl.start') {
        starts.push(payload);
        if (o.startRefusal !== undefined) return { ok: false, error: { code: 'CRAWL_RUNNING', message: o.startRefusal } } as Answer<never>;
        return { ok: true, value: { runId: '20261222T191000Z-next' } } as Answer<never>;
      }
      return fx.invoke(method, payload);
    },
    async open() {},
  } as Transport;
  return { transport, starts };
}

async function mountOverview(current: CrawlStatus, replaceable: boolean | undefined, o: { replaceableUntil?: string; startRefusal?: string } = {}) {
  const t = overviewTransport(current, replaceable, o);
  const { OverviewPage } = await import('../../ui/src/pages/Overview');
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const root = client.createRoot(el);
  await act(() => root.render(React.createElement(OverviewPage, { transport: t.transport, pollTiming: { firstMs: 60_000, maxMs: 60_000, fixtureMs: 60_000, waitingMs: 60_000 } })));
  unmounts.push(async () => {
    await act(() => root.unmount());
    el.remove();
  });
  return { ...t, el };
}

const buttons = (el: HTMLElement) => [...el.querySelectorAll('button')].map((b) => b.textContent ?? '');

describe('Overview: a live run waiting on this site\'s hourly share', () => {
  it('replaceable: Start a new crawl is offered beside "Crawl running…", says what it does, and asks crawl.start with fresh', async () => {
    const m = await mountOverview(shareWaitingStatus(), true);
    await waitFor(() => buttons(m.el).includes('Start a new crawl'), 'Start a new crawl');
    expect(buttons(m.el)).toContain('Crawl running…');
    expect(m.el.textContent).toContain(REPLACE_SHARE_WAIT_NOTE);
    const btn = [...m.el.querySelectorAll('button')].find((b) => b.textContent === 'Start a new crawl') as HTMLButtonElement;
    await act(() => btn.click());
    await waitFor(() => m.starts.length > 0, 'the start call');
    expect(m.starts).toEqual([{ fresh: true }]);
  });

  it('not replaceable (or not said): only "Crawl running…", no Start a new crawl', async () => {
    for (const replaceable of [false, undefined]) {
      const m = await mountOverview(shareWaitingStatus(), replaceable);
      await waitFor(() => buttons(m.el).includes('Crawl running…'), 'the running button');
      expect(buttons(m.el)).not.toContain('Start a new crawl');
      expect(m.el.textContent).not.toContain(REPLACE_SHARE_WAIT_NOTE);
    }
  });
});

describe('Overview: Start a new crawl only while the resolver still replaces the run', () => {
  it('the button goes at replaceableUntil, before the next read of the status (the page reads it every 5 minutes while waiting)', async () => {
    const until = new Date(Date.now() + 400).toISOString();
    const m = await mountOverview(shareWaitingStatus(), true, { replaceableUntil: until });
    await waitFor(() => buttons(m.el).includes('Start a new crawl'), 'Start a new crawl');
    await waitFor(() => !buttons(m.el).includes('Start a new crawl'), 'Start a new crawl to go', 3000);
    expect(buttons(m.el)).toContain('Crawl running…');
    expect(m.el.textContent).not.toContain(REPLACE_SHARE_WAIT_NOTE);
    // the waiting note stays: the run still waits
    expect(m.el.textContent).toContain(WAITING_SHARE_NOTE);
  });

  it('a replaceableUntil already past: no button at all', async () => {
    const m = await mountOverview(shareWaitingStatus(), true, { replaceableUntil: new Date(Date.now() - 1000).toISOString() });
    await waitFor(() => buttons(m.el).includes('Crawl running…'), 'the running button');
    expect(buttons(m.el)).not.toContain('Start a new crawl');
  });

  it('a click the resolver refuses because the wait is ending shows its own message, which does not point at the button', async () => {
    const m = await mountOverview(shareWaitingStatus(), true, { replaceableUntil: new Date(Date.now() + 60_000).toISOString(), startRefusal: SHARE_WAIT_ENDING_REFUSAL });
    await waitFor(() => buttons(m.el).includes('Start a new crawl'), 'Start a new crawl');
    const btn = [...m.el.querySelectorAll('button')].find((b) => b.textContent === 'Start a new crawl') as HTMLButtonElement;
    await act(() => btn.click());
    await waitFor(() => (m.el.textContent ?? '').includes(SHARE_WAIT_ENDING_REFUSAL), 'the refusal');
    expect(SHARE_WAIT_ENDING_REFUSAL).not.toContain('Start a new crawl');
  });
});

describe('Overview: what the replace note says about the run\'s age', () => {
  const statusStarted = (minutesAgo: number[]): CrawlStatus => {
    const st = shareWaitingStatus();
    STAGES.forEach((s, i) => {
      const m = minutesAgo[i];
      st.stages[s].startedAt = m === undefined ? null : new Date(Date.now() - m * 60_000).toISOString();
    });
    return st;
  };

  it('a run that has read for 8 minutes (its first share wait): the note alone, no claim about hours', () => {
    const note = replaceShareWaitNote(statusStarted([8, 6, 4, 3, 2, 1]), new Date());
    expect(note).toBe(REPLACE_SHARE_WAIT_NOTE);
    expect(note).not.toMatch(/hour.* ago/);
  });

  it('a run that has started no stage yet (it waits on a share an earlier run spent): the note alone', () => {
    expect(replaceShareWaitNote(statusStarted([]), new Date())).toBe(REPLACE_SHARE_WAIT_NOTE);
  });

  it('a run that began reading 10 hours ago: says when, and that its first stages are older than its finish', async () => {
    const note = replaceShareWaitNote(statusStarted([601, 600, 300, 200, 100, 30]), new Date());
    expect(note.startsWith(REPLACE_SHARE_WAIT_NOTE)).toBe(true);
    expect(note).toContain('more than 10 hours ago');
    const m = await mountOverview(statusStarted([601, 600, 300, 200, 100, 30]), true);
    await waitFor(() => (m.el.textContent ?? '').includes('more than 10 hours ago'), 'the age sentence');
  });
});

describe('Overview: a share wait before its stage started', () => {
  /** The projects stage done and the fields stage pending with the share's line (the crawl starts it after the wait). */
  function beforeFields(): CrawlStatus {
    const st: CrawlStatus = { runId: RUN, startedAt: new Date(Date.now() - 10 * 60_000).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(RUN, '').stages, lastEventAt: new Date().toISOString() };
    st.stages.projects.status = 'done';
    st.stages.projects.startedAt = new Date(Date.now() - 9 * 60_000).toISOString();
    st.stages.fields.warnings = [shareWaitingWarning('fields', HOURLY_SHARE_POINTS, new Date(Date.now() + 40 * 60_000), new Date(), false)];
    return st;
  }

  it('says the crawl starts its next stage after the wait, not that it goes on from a checkpoint', async () => {
    expect(shareWaitBeforeStage(beforeFields())).toBe(true);
    expect(shareWaitBeforeStage(shareWaitingStatus())).toBe(false);
    const m = await mountOverview(beforeFields(), true, { replaceableUntil: new Date(Date.now() + 30 * 60_000).toISOString() });
    await waitFor(() => (m.el.textContent ?? '').includes(WAITING_SHARE_NEXT_STAGE_NOTE), 'the next-stage note');
    expect(m.el.textContent).not.toContain(WAITING_SHARE_NOTE);
    expect(WAITING_SHARE_NEXT_STAGE_NOTE).not.toContain('checkpoint');
    expect(buttons(m.el)).toContain('Start a new crawl');
  });
});

describe('readSpanOf: a snapshot read over more than an hour says when reading began', () => {
  const stages = (startedAt: (string | null)[]): StageMeta[] =>
    STAGES.map((stage, i) => ({ stage, status: 'done', startedAt: startedAt[i] ?? null, finishedAt: null, count: 0, calls: 0, warnings: [], error: null }));
  const coverage = (asOf: string, starts: (string | null)[]): Pick<AnswerOf<'snapshot.coverage'>, 'asOf' | 'stages'> => ({ asOf, stages: stages(starts) });

  it('30 hours of share waits: from the first stage start, in whole hours', () => {
    expect(readSpanOf(coverage('2026-12-23T15:01:12.700Z', ['2026-12-22T09:00:00.900Z', '2026-12-22T09:00:10.200Z', '2026-12-23T14:00:00.000Z']))).toEqual({
      from: '2026-12-22T09:00:00.900Z',
      hours: 30,
    });
  });

  it('an hour or less, no stage times, or no coverage: null', () => {
    const asOf = '2026-12-22T10:00:00.000Z';
    expect(readSpanOf(coverage(asOf, [new Date(Date.parse(asOf) - READ_SPAN_NOTE_MS).toISOString()]))).toBeNull();
    expect(readSpanOf(coverage(asOf, [null, null]))).toBeNull();
    expect(readSpanOf(null)).toBeNull();
  });
});
