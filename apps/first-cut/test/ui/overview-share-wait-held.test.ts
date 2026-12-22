// The Overview while a crawl waiting on this site's hourly share is about to record its wait again, or that record is
// late. crawl.start does not replace the run from half a minute before its next wait event until that event is handled
// (src/resolver.ts shareReplaceState), and crawl.status says so (`replaceHeld`, `replaceableUntil`, `replaceCheckAt`):
// the page shows Start a new crawl disabled with the reason, never as an offer every press of which is refused, and
// reads the status again at the time the resolver named, at most once per time.
//
// jsdom is a devDependency of this app, loaded with require (so typecheck does not need its types).
import { createRequire } from 'node:module';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Answer, AnswerOf, MethodName } from '../../src/api';
import type { CrawlStatus } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { HOURLY_SHARE_POINTS, shareWaitingWarning } from '../../src/crawl/long-wait';
import { SHARE_HOP_GUARD_MS, shareReplaceState, shareWaitLateRefusal } from '../../src/resolver';
import type { Transport } from '../../ui/src/transport';
import { createFixtureTransport } from '../../ui/src/transport-fixture';
import { REPLACE_HELD_DUE_NOTE, REPLACE_SHARE_WAIT_NOTE, replaceHeldLateNote } from '../../ui/src/pages/Overview';
import { utcMinute } from '../../ui/src/format';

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
const iso = (msFromNow: number) => new Date(Date.now() + msFromNow).toISOString();

/** A run whose fieldConfigs stage waits for the next hour on this site's share. */
function shareWaitingStatus(): CrawlStatus {
  const st: CrawlStatus = { runId: RUN, startedAt: new Date(Date.now() - 10 * 60_000).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(RUN, '').stages, lastEventAt: new Date().toISOString() };
  for (const s of ['projects', 'fields', 'contexts', 'screens', 'fieldSchemes'] as const) st.stages[s].status = 'done';
  st.stages.fieldConfigs.status = 'running';
  st.stages.fieldConfigs.warnings = [shareWaitingWarning('fieldConfigs', HOURLY_SHARE_POINTS, new Date(Date.now() + 40 * 60_000), new Date(), true)];
  return st;
}

type StatusAnswer = AnswerOf<'crawl.status'>;
const base = (current: CrawlStatus): StatusAnswer => ({ current, live: true, latestRunId: null, latestAsOf: null });

/** crawl.status answers `answers[n]` on its n-th read (the last one from then on). */
async function mountOverview(answers: ((current: CrawlStatus) => StatusAnswer)[], firstMs = 200) {
  const fx = createFixtureTransport();
  const current = shareWaitingStatus();
  const starts: unknown[] = [];
  const reads: number[] = [];
  const transport: Transport = {
    ...fx,
    kind: 'forge',
    async invoke(method: MethodName, payload: never) {
      if (method === 'crawl.status') {
        reads.push(Date.now());
        const pick = answers[Math.min(reads.length - 1, answers.length - 1)]!;
        return { ok: true, value: pick(current) } as Answer<never>;
      }
      if (method === 'snapshot.coverage') return { ok: false, error: { code: 'NO_SNAPSHOT', message: 'No snapshot yet.' } } as Answer<never>;
      if (method === 'crawl.start') {
        starts.push(payload);
        return { ok: true, value: { runId: '20261222T192000Z-next' } } as Answer<never>;
      }
      return fx.invoke(method, payload);
    },
    async open() {},
  } as Transport;
  const { OverviewPage } = await import('../../ui/src/pages/Overview');
  const el = win.document.createElement('div');
  win.document.body.appendChild(el);
  const root = client.createRoot(el);
  // the regular reads are a minute apart here, so every read inside a test comes from replaceCheckAt
  await act(() => root.render(React.createElement(OverviewPage, { transport, pollTiming: { firstMs, maxMs: 60_000, fixtureMs: 60_000, waitingMs: 60_000 } })));
  unmounts.push(async () => {
    await act(() => root.unmount());
    el.remove();
  });
  return { el, starts, reads };
}

const newCrawlButton = (el: HTMLElement) => [...el.querySelectorAll('button')].find((b) => b.textContent === 'Start a new crawl') as HTMLButtonElement | undefined;

describe('Overview: Start a new crawl held while the waiting run records its wait again', () => {
  it('a replace window that closes for the next wait event: the button turns disabled with the reason, and comes back after the read at replaceCheckAt', async () => {
    const m = await mountOverview([
      (c) => ({ ...base(c), replaceable: true, replaceableUntil: iso(400), nextCheckAt: iso(430), replaceCheckAt: iso(700) }),
      // the event was handled: the next window runs to the next event
      (c) => ({ ...base(c), replaceable: true, replaceableUntil: iso(15 * 60_000), nextCheckAt: iso(15 * 60_000 + 30_000), replaceCheckAt: iso(15 * 60_000 + 50_000) }),
    ]);
    await waitFor(() => newCrawlButton(m.el)?.disabled === false, 'Start a new crawl offered');
    expect(m.el.textContent).toContain(REPLACE_SHARE_WAIT_NOTE);
    await waitFor(() => newCrawlButton(m.el)?.disabled === true, 'Start a new crawl held', 3000);
    expect(m.el.textContent).toContain(REPLACE_HELD_DUE_NOTE);
    expect(m.el.textContent).not.toContain(REPLACE_SHARE_WAIT_NOTE);
    expect(newCrawlButton(m.el)?.title).toBe(REPLACE_HELD_DUE_NOTE);
    // a press on the held button asks nothing
    await act(() => newCrawlButton(m.el)!.click());
    expect(m.starts).toEqual([]);
    await waitFor(() => m.reads.length >= 2 && newCrawlButton(m.el)?.disabled === false, 'the read at replaceCheckAt and the offer back', 3000);
    expect(m.el.textContent).not.toContain(REPLACE_HELD_DUE_NOTE);
    expect(m.el.textContent).toContain(REPLACE_SHARE_WAIT_NOTE);
    await act(() => newCrawlButton(m.el)!.click());
    await waitFor(() => m.starts.length > 0, 'the start call');
    expect(m.starts).toEqual([{ fresh: true }]);
  });

  it('a window that closes at the end of the wait (no replaceCheckAt): the button goes, with no held note', async () => {
    const m = await mountOverview([(c) => ({ ...base(c), replaceable: true, replaceableUntil: iso(300) })]);
    await waitFor(() => newCrawlButton(m.el) !== undefined, 'Start a new crawl offered');
    await waitFor(() => newCrawlButton(m.el) === undefined, 'Start a new crawl to go', 3000);
    expect(m.el.textContent).not.toContain(REPLACE_HELD_DUE_NOTE);
  });

  it('replaceHeld due: disabled with the reason, no start asked', async () => {
    const m = await mountOverview([(c) => ({ ...base(c), replaceable: false, replaceHeld: 'due', nextCheckAt: iso(10_000), replaceCheckAt: iso(30_000) })]);
    await waitFor(() => newCrawlButton(m.el)?.disabled === true, 'the held button');
    expect(m.el.textContent).toContain(REPLACE_HELD_DUE_NOTE);
    expect(m.el.textContent).not.toContain(REPLACE_SHARE_WAIT_NOTE);
    await act(() => newCrawlButton(m.el)!.click());
    expect(m.starts).toEqual([]);
  });
});

describe('Overview: the waiting run\'s next check is late', () => {
  it('replaceHeld late: disabled, says when the check was due and when a new crawl can be started; the read at staleAt shows the stalled run and its offers', async () => {
    const nextCheckAt = iso(-90_000);
    const staleAt = iso(300);
    const m = await mountOverview([
      (c) => ({ ...base(c), replaceable: false, replaceHeld: 'late', nextCheckAt, staleAt, replaceCheckAt: staleAt }),
      // the run is stalled now: Continue crawl, and Start a new crawl, are offered
      (c) => ({ ...base(c), live: false, resumable: true }),
    ]);
    await waitFor(() => newCrawlButton(m.el)?.disabled === true, 'the held button');
    const note = replaceHeldLateNote(nextCheckAt, staleAt);
    expect(m.el.textContent).toContain(note);
    expect(note).toContain(`due at ${utcMinute(nextCheckAt)}`);
    expect(note).toContain(`from ${utcMinute(staleAt, new Date(), true)}, 20 minutes after its last check`);
    expect(note).not.toContain('in a minute');
    expect(note).not.toContain('about to');
    await act(() => newCrawlButton(m.el)!.click());
    expect(m.starts).toEqual([]);
    await waitFor(() => m.reads.length >= 2 && [...m.el.querySelectorAll('button')].some((b) => b.textContent === 'Continue crawl'), 'the stalled run', 3000);
    expect(newCrawlButton(m.el)?.disabled).toBe(false);
    expect(m.el.textContent).not.toContain(note);
  });

  it('replaceHeldLateNote writes its times in UTC, as the stage line and the resolver refusal do, whatever the browser zone', () => {
    const zone = process.env.TZ;
    process.env.TZ = 'Australia/Sydney';
    try {
      // a run whose last event was at 10:20Z waits until 11:00Z; read at 10:36:30Z its next check (10:35Z) is late
      const now = new Date('2026-12-22T10:36:30.000Z');
      const st = shareWaitingStatus();
      st.lastEventAt = '2026-12-22T10:20:00.000Z';
      const until = Date.parse('2026-12-22T11:00:00.000Z');
      const state = shareReplaceState(st, until, now);
      expect(state.replaceHeld).toBe('late');
      const note = replaceHeldLateNote(state.nextCheckAt, state.staleAt, now);
      const refusal = shareWaitLateRefusal(state.nextCheckAt!, state.staleAt!, now);
      expect(note).toContain('check due at 10:35 UTC');
      expect(note).toContain('from 10:40 UTC, 20 minutes after its last check');
      expect(refusal).toContain('check due at 10:35 UTC');
      expect(refusal).toContain('from 10:40 UTC');
      // the stage's own wait line is UTC too
      expect(shareWaitingWarning('fieldConfigs', HOURLY_SHARE_POINTS, new Date(until), now, true)).toContain('11:00 UTC');
      // the browser's local clock (21:35 in Sydney) is not used
      expect(note).not.toContain('21:35');
      expect(note).not.toContain('21:40');
      // a time on another UTC date names it
      expect(replaceHeldLateNote('2026-12-22T23:59:10.000Z', '2026-12-23T00:00:10.000Z', now)).toContain('from 00:01 UTC on 2026-12-23');
    } finally {
      if (zone === undefined) delete process.env.TZ;
      else process.env.TZ = zone;
    }
  });

  it('replaceHeldLateNote without the times still says what happens', () => {
    expect(replaceHeldLateNote(undefined, undefined)).toBe(
      'The waiting crawl’s next check has not been recorded yet, so the crawl cannot be replaced now. If the check comes, Start a new crawl is offered again. If the crawl stays silent, a new crawl can be started 20 minutes after its last check.',
    );
  });
});

describe('Overview: the last wait event leaves no replace window after it', () => {
  // A wait event due 110 s before the wait ends: once it is handled, the wait ends within the resolver's margin, so the
  // window that closes for the event never opens again (src/resolver.ts shareWindowEndsAtHop). The page reads the
  // resolver's own answers (shareReplaceState at the time of each read): it must not show the "offers Start a new
  // crawl again" note, whose promise would be broken.
  /** a run whose last event was recorded so that its next one is due `hopInMs` from now (pushed with the 900 s delay) */
  const lastFor = (hopInMs: number) => {
    const st = shareWaitingStatus();
    st.lastEventAt = iso(hopInMs - 900_000);
    return { st, hop: Date.now() + hopInMs };
  };

  it('Start a new crawl is offered until half a minute before the event, then goes with no held note and no read at a check time', async () => {
    const { st, hop } = lastFor(SHARE_HOP_GUARD_MS + 600);
    const until = hop + 110_000;
    const answers: StatusAnswer[] = [];
    const m = await mountOverview([
      (c) => {
        const a = { ...base(c), ...shareReplaceState(st, until, new Date()) };
        answers.push(a);
        return a;
      },
    ], 50);
    await waitFor(() => newCrawlButton(m.el)?.disabled === false, 'Start a new crawl offered');
    expect(answers[0]).toEqual({ ...base(answers[0]!.current!), replaceable: true, replaceableUntil: new Date(hop - SHARE_HOP_GUARD_MS).toISOString() });
    await waitFor(() => newCrawlButton(m.el) === undefined, 'Start a new crawl to go', 3000);
    expect(m.el.textContent).not.toContain(REPLACE_HELD_DUE_NOTE);
    expect(m.el.textContent).not.toContain(REPLACE_SHARE_WAIT_NOTE);
    await act(() => sleep(300));
    expect(m.reads.length).toBe(1);
    expect(m.starts).toEqual([]);
  });

  it('read from the event\'s guard on: no Start a new crawl, no held note', async () => {
    const { st, hop } = lastFor(10_000);
    const until = hop + 110_000;
    const m = await mountOverview([(c) => ({ ...base(c), ...shareReplaceState(st, until, new Date()) })], 50);
    await waitFor(() => m.reads.length >= 1 && m.el.textContent!.includes('Crawl'), 'the status read');
    await act(() => sleep(100));
    expect(shareReplaceState(st, until, new Date())).toEqual({ replaceable: false });
    expect(newCrawlButton(m.el)).toBeUndefined();
    expect(m.el.textContent).not.toContain(REPLACE_HELD_DUE_NOTE);
  });
});

describe('Overview: the read at replaceCheckAt is made once per time', () => {
  it('a replaceCheckAt already past by the page\'s clock, answered again and again: one read after firstMs, then no more', async () => {
    const past = iso(-10_000);
    const m = await mountOverview([(c) => ({ ...base(c), replaceable: false, replaceHeld: 'due', nextCheckAt: iso(-30_000), replaceCheckAt: past })], 150);
    await waitFor(() => m.reads.length >= 2, 'the read at replaceCheckAt', 3000);
    await act(() => sleep(800));
    expect(m.reads.length).toBe(2);
    // not sooner than firstMs after the first read
    expect(m.reads[1]! - m.reads[0]!).toBeGreaterThanOrEqual(140);
  });
});
