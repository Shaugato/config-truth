import { describe, expect, it } from 'vitest';
import type { CrawlEvent } from '../src/crawl/consumer';
import { markRunFailed, nextStage, runCrawlEvent, wasSkipped } from '../src/crawl/consumer';
import { MAX_WARNINGS } from '../src/crawl/shared';
import type { StageContext, StageResult, StageRunner } from '../src/crawl/stage';
import type { JiraFetch } from '../src/jira/fetch';
import type { CrawlStatus, Stage } from '../src/model/types';
import { STAGES, emptySnapshot } from '../src/model/types';
import { memoryKvs } from '../src/store/kvs';
import { SnapshotStore } from '../src/store/snapshot-store';

const noFetch: JiraFetch = async () => {
  throw new Error('no network in this test');
};

function status(runId: string): CrawlStatus {
  return { runId, startedAt: '2026-12-20T00:00:00.000Z', finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
}

function runner(stage: Stage, run: (ctx: StageContext) => Promise<StageResult>, needs: Stage[] = []): StageRunner {
  return { stage, needs, run };
}

function okRunner(stage: Stage, count = 1): StageRunner {
  return runner(stage, async (ctx) => {
    ctx.counter.calls += 2;
    return { done: true, count };
  });
}

function harness(runners: StageRunner[], opts: { clockStepMs?: number; budgetMs?: number; reserveMs?: number } = {}) {
  const kvs = memoryKvs();
  const store = new SnapshotStore(kvs);
  const events: CrawlEvent[] = [];
  const logs: string[] = [];
  let t = Date.parse('2026-12-20T00:00:00.000Z');
  const deps = {
    store,
    fetch: noFetch,
    runners,
    enqueue: async (e: CrawlEvent) => {
      events.push(e);
    },
    now: () => {
      t += opts.clockStepMs ?? 0;
      return new Date(t);
    },
    budgetMs: opts.budgetMs ?? 600_000,
    reserveMs: opts.reserveMs ?? 0,
    log: (l: string) => logs.push(l),
  };
  return { kvs, store, events, logs, deps };
}

describe('nextStage', () => {
  it('walks the stage order past terminal stages', () => {
    const s = status('r');
    s.stages.projects.status = 'done';
    s.stages.fields.status = 'failed';
    expect(nextStage(s)).toBe('contexts');
    expect(nextStage(s, 'contexts')).toBe('screens');
    for (const st of STAGES) s.stages[st].status = 'done';
    expect(nextStage(s)).toBeNull();
  });
});

describe('runCrawlEvent', () => {
  it('ignores an event for a run that is not current', async () => {
    const h = harness([okRunner('projects')]);
    await h.store.setCurrent(status('current'));
    const r = await runCrawlEvent({ runId: 'stale' }, h.deps);
    expect(r.ran).toEqual([]);
    expect(h.logs[0]).toMatch(/ignored/);
  });

  it('runs every stage in order within budget, marks the run done and records the latest snapshot', async () => {
    const h = harness(STAGES.map((s) => okRunner(s, 3)));
    await h.store.setCurrent(status('r1'));
    const r = await runCrawlEvent({ runId: 'r1' }, h.deps);
    expect(r.ran).toEqual([...STAGES]);
    expect(r.handedOver).toBe(false);
    const st = await h.store.getCurrent();
    expect(st?.state).toBe('done');
    expect(st?.finishedAt).not.toBeNull();
    expect(st?.stages.fields).toMatchObject({ status: 'done', count: 3, calls: 2 });
    expect(await h.store.getLatest()).toEqual({ runId: 'r1', asOf: st?.finishedAt });
    expect(h.events).toEqual([]);
  });

  it('hands over with a cursor when a stage checkpoints, and resumes it from the cursor', async () => {
    const seen: (string | null)[] = [];
    const fields = runner('fields', async (ctx) => {
      seen.push(ctx.cursor);
      if (ctx.cursor === null) return { done: false, cursor: 'after-10', count: 10 };
      return { done: true, count: 20 };
    });
    const runners = [okRunner('projects'), fields, ...STAGES.filter((s) => s !== 'projects' && s !== 'fields').map((s) => okRunner(s))];
    const h = harness(runners);
    await h.store.setCurrent(status('r1'));
    const first = await runCrawlEvent({ runId: 'r1' }, h.deps);
    expect(first).toEqual({ ran: ['projects', 'fields'], handedOver: true });
    expect(h.events).toEqual([{ runId: 'r1', stage: 'fields', cursor: 'after-10' }]);
    expect((await h.store.getCurrent())?.stages.fields).toMatchObject({ status: 'running', count: 10 });

    const second = await runCrawlEvent(h.events[0]!, h.deps);
    expect(second.handedOver).toBe(false);
    expect(seen).toEqual([null, 'after-10']);
    const st = await h.store.getCurrent();
    expect(st?.stages.fields).toMatchObject({ status: 'done', count: 20 });
    expect(st?.state).toBe('done');
  });

  it('hands over to the next stage when the budget is spent', async () => {
    // Every now() call advances the clock 100 s; the budget is 150 s, so after the first stage the budget is spent.
    const h = harness(STAGES.map((s) => okRunner(s)), { clockStepMs: 100_000, budgetMs: 150_000 });
    await h.store.setCurrent(status('r1'));
    const r = await runCrawlEvent({ runId: 'r1' }, h.deps);
    expect(r.handedOver).toBe(true);
    expect(r.ran.length).toBeGreaterThanOrEqual(1);
    expect(h.events.length).toBe(1);
    expect(h.events[0]?.stage).toBe(STAGES[r.ran.length]);
    expect(h.events[0]?.cursor).toBeUndefined();
  });

  it('marks a throwing stage failed, skips stages that need it, and fails the run when a core stage failed', async () => {
    const runners: StageRunner[] = [
      okRunner('projects'),
      runner('fields', async () => {
        throw new Error('Jira answered 500 for /rest/api/3/field/search');
      }),
      runner('contexts', async () => ({ done: true, count: 0 }), ['fields']),
      ...STAGES.filter((s) => !['projects', 'fields', 'contexts'].includes(s)).map((s) => okRunner(s)),
    ];
    const h = harness(runners);
    await h.store.setCurrent(status('r1'));
    await runCrawlEvent({ runId: 'r1' }, h.deps);
    const st = await h.store.getCurrent();
    expect(st?.stages.fields).toMatchObject({ status: 'failed', error: 'Error: Jira answered 500 for /rest/api/3/field/search' });
    expect(st?.stages.contexts.status).toBe('skipped');
    expect(st?.stages.contexts.warnings[0]).toMatch(/fields stage failed/);
    expect(st?.stages.screens.status).toBe('done');
    expect(st?.state).toBe('failed');
    expect(await h.store.getLatest()).toBeNull();
  });

  it('a failed non-core stage still lets the run complete, and the previous snapshot is removed', async () => {
    const runners = STAGES.map((s) => (s === 'boards' ? runner('boards', async () => { throw new Error('boom'); }) : okRunner(s)));
    const h = harness(runners);
    await h.store.writeArray('old', 'projects', [{ id: '1', key: 'A', name: 'A', typeKey: 'software', simplified: false }]);
    await h.store.setLatest('old', '2026-12-19T00:00:00.000Z');
    await h.store.setCurrent(status('r2'));
    await runCrawlEvent({ runId: 'r2' }, h.deps);
    const st = await h.store.getCurrent();
    expect(st?.state).toBe('done');
    expect(st?.stages.boards.status).toBe('failed');
    expect((await h.store.getLatest())?.runId).toBe('r2');
    expect(await h.store.readArray('old', 'projects')).toEqual([]);
  });

  it('stores the finished status with the run, so the latest snapshot keeps its stages while a new run is current or failed', async () => {
    const h = harness(STAGES.map((s) => okRunner(s, 4)));
    await h.store.setCurrent(status('rA'));
    await runCrawlEvent({ runId: 'rA' }, h.deps);
    expect((await h.store.getRunStatus('rA'))?.state).toBe('done');
    // a re-crawl starts (crawl.start writes a pending status), then its core stage fails
    await h.store.setCurrent(status('rB'));
    expect((await h.store.readSnapshot())?.stages.fieldSchemes).toMatchObject({ status: 'done', count: 4 });
    const failing = harness(STAGES.map((s) => (s === 'projects' ? runner('projects', async () => { throw new Error('boom'); }) : okRunner(s))));
    await runCrawlEvent({ runId: 'rB' }, { ...failing.deps, store: h.store });
    expect((await h.store.getCurrent())?.state).toBe('failed');
    expect((await h.store.getLatest())?.runId).toBe('rA');
    const snap = await h.store.readSnapshot();
    expect(snap?.stages.fieldSchemes.status).toBe('done');
    expect(STAGES.every((s) => snap?.stages[s].status === 'done')).toBe(true);
    // a failed run writes no status of its own
    expect(await h.store.getRunStatus('rB')).toBeNull();
  });

  describe('no run\'s arrays stay in KVS for good', () => {
    const big = Array.from({ length: 50 }, (_, i) => ({ id: String(i), key: `P${i}`, name: 'x'.repeat(3000), typeKey: 'software', simplified: false }));
    const writingProjects = (failFields: boolean): StageRunner[] =>
      STAGES.map((s) =>
        runner(s, async (ctx) => {
          if (s === 'projects') await ctx.write('projects', big);
          if (s === 'fields' && failFields) throw new Error('Jira answered 500');
          return { done: true, count: 1 };
        }),
      );
    const keysOf = (kvs: { map: Map<string, string> }, runId: string) => [...kvs.map.keys()].filter((k) => k.startsWith(`ct:snap:${runId}:`));

    it('a failed run\'s arrays are removed when it fails; the latest snapshot stays whole', async () => {
      const h = harness(writingProjects(false));
      await h.store.setCurrent(status('run-ok-1'));
      await runCrawlEvent({ runId: 'run-ok-1' }, h.deps);
      const okKeys = keysOf(h.kvs, 'run-ok-1').length;
      await h.store.setCurrent(status('run-failed'));
      await runCrawlEvent({ runId: 'run-failed' }, { ...h.deps, runners: writingProjects(true) });
      expect((await h.store.getCurrent())?.state).toBe('failed');
      expect(keysOf(h.kvs, 'run-failed')).toEqual([]);
      expect(keysOf(h.kvs, 'run-ok-1')).toHaveLength(okKeys);
      expect((await h.store.readSnapshot())?.projects).toHaveLength(50);
      expect(h.logs.some((l) => /^removed \d+ keys of run-failed$/.test(l))).toBe(true);
    });

    it('a completed run removes every other run: the previous latest, a failed run kept by keepFailedRun, and one abandoned while running', async () => {
      const h = harness(writingProjects(false));
      await h.store.setCurrent(status('run-ok-1'));
      await runCrawlEvent({ runId: 'run-ok-1' }, h.deps);
      // a run that failed while its arrays were kept (scripts/crawl-local.ts keeps them to dump them)
      await h.store.setCurrent(status('run-failed'));
      await runCrawlEvent({ runId: 'run-failed' }, { ...h.deps, runners: writingProjects(true), keepFailedRun: true });
      expect(keysOf(h.kvs, 'run-failed').length).toBeGreaterThan(0);
      // a run killed after writing an array, whose status crawl.start later replaced as stale
      await h.store.writeArray('run-dead', 'projects', big);
      await h.store.setCurrent(status('run-ok-2'));
      await runCrawlEvent({ runId: 'run-ok-2' }, h.deps);
      expect((await h.store.getLatest())?.runId).toBe('run-ok-2');
      for (const gone of ['run-ok-1', 'run-failed', 'run-dead']) expect(keysOf(h.kvs, gone)).toEqual([]);
      expect(keysOf(h.kvs, 'run-ok-2').length).toBeGreaterThan(0);
      expect(h.kvs.map.has('ct:snap:latest')).toBe(true);
    });

    it('keepFailedRun keeps the failed run\'s arrays and still removes an abandoned run', async () => {
      const h = harness(writingProjects(true));
      await h.store.writeArray('run-dead', 'projects', big);
      await h.store.setCurrent(status('run-failed'));
      await runCrawlEvent({ runId: 'run-failed' }, { ...h.deps, keepFailedRun: true });
      expect((await h.store.readArray('run-failed', 'projects'))).toHaveLength(50);
      expect(keysOf(h.kvs, 'run-dead')).toEqual([]);
    });
  });

  it('skips a stage with no runner and says so', async () => {
    const h = harness(STAGES.filter((s) => s !== 'requestTypes').map((s) => okRunner(s)));
    await h.store.setCurrent(status('r1'));
    await runCrawlEvent({ runId: 'r1' }, h.deps);
    const st = await h.store.getCurrent();
    expect(st?.stages.requestTypes).toMatchObject({ status: 'skipped' });
    expect(st?.stages.requestTypes.warnings[0]).toMatch(/no stage runner/);
    expect(st?.state).toBe('done');
  });

  it('marks a stage skipped when its first call was refused and it wrote nothing', async () => {
    const runners = STAGES.map((s) =>
      s === 'boards'
        ? runner('boards', async (ctx) => {
            ctx.warn('boards: 403 on first call /rest/agile/1.0/board?startAt=0&maxResults=50; Jira Software is not licensed or the app may not read boards');
            return { done: true, count: 0 };
          })
        : okRunner(s),
    );
    const h = harness(runners);
    await h.store.setCurrent(status('r1'));
    await runCrawlEvent({ runId: 'r1' }, h.deps);
    const st = await h.store.getCurrent();
    expect(st?.stages.boards.status).toBe('skipped');
    expect(st?.state).toBe('done');
    expect(wasSkipped('boards', { ...st!.stages.boards, count: 3 })).toBe(false);
    expect(wasSkipped('filters', st!.stages.boards)).toBe(false);
  });

  it('marks a stage skipped when it found its field model unused on the site (fieldConfigs on a field-schemes site)', async () => {
    const runners = STAGES.map((s) =>
      s === 'fieldConfigs'
        ? runner('fieldConfigs', async (ctx) => {
            ctx.counter.calls += 1;
            ctx.warn("fieldConfigs: not used on this site; it runs Jira's field schemes (read by fieldSchemes). The legacy field-configuration reads answer with stale data there (no project has a field configuration scheme)");
            return { done: true, count: 0 };
          })
        : okRunner(s),
    );
    const h = harness(runners);
    await h.store.setCurrent(status('r1'));
    await runCrawlEvent({ runId: 'r1' }, h.deps);
    const st = await h.store.getCurrent();
    expect(st?.stages.fieldConfigs).toMatchObject({ status: 'skipped', calls: 1, error: null });
    expect(st?.stages.fieldSchemes.status).toBe('done');
    expect(st?.state).toBe('done');
    // the marker must start the warning and name this stage
    const meta = { ...status('r').stages.fieldConfigs, warnings: ['fieldConfigs: the field configurations are not used on this site'] };
    expect(wasSkipped('fieldConfigs', meta)).toBe(false);
    expect(wasSkipped('screens', { ...meta, warnings: ['fieldConfigs: not used on this site; x'] })).toBe(false);
    expect(wasSkipped('fieldConfigs', { ...meta, warnings: ['fieldConfigs: not used on this site; x'] })).toBe(true);
  });

  it('marks the fieldSchemes stage skipped on its first-call 404 (the site uses field configurations)', async () => {
    const runners = STAGES.map((s) =>
      s === 'fieldSchemes'
        ? runner('fieldSchemes', async (ctx) => {
            ctx.warn('fieldSchemes: 404 on first call /rest/api/3/config/fieldschemes; this site still uses field configurations (read by fieldConfigs)');
            return { done: true, count: 0 };
          }, ['projects', 'fields'])
        : okRunner(s),
    );
    const h = harness(runners);
    await h.store.setCurrent(status('r1'));
    await runCrawlEvent({ runId: 'r1' }, h.deps);
    const st = await h.store.getCurrent();
    expect(st?.stages.fieldSchemes.status).toBe('skipped');
    expect(st?.stages.fieldConfigs.status).toBe('done');
  });

  it('does not take a per-item 401/403/404 warning for a skip when the stage read something', async () => {
    const meta = { ...status('r').stages.contexts, count: 12, warnings: ['contexts: 404 on the context list of customfield_10002; its contexts could not be read'] };
    expect(wasSkipped('contexts', meta)).toBe(false);
    meta.warnings.push('contexts: 403 on /rest/api/3/field/customfield_10001/context; per-item form without the marker');
    expect(wasSkipped('contexts', meta)).toBe(false);
    // a per-item 404 with nothing read is a deletion during the crawl, not a gap
    expect(wasSkipped('contexts', { ...meta, count: 0, warnings: [meta.warnings[0]!] })).toBe(false);
    meta.warnings.push('contexts: 403 on first call /rest/api/3/field/customfield_10001/context?startAt=0&maxResults=50; the app may not read field contexts');
    expect(wasSkipped('contexts', { ...meta, count: 0 })).toBe(true);
  });

  it('marks a stage skipped when it read nothing because every item it found was refused', async () => {
    const base = status('r').stages.requestTypes;
    const deskRefused = 'requestTypes: 403 on /rest/servicedeskapi/servicedesk/34/requesttype; the request types of service desk 34 (ITS) could not be listed; the app may not read this service desk: give the app a project role with the Administer projects permission on ITS (the Service Desk Team role makes it only an agent, which is not enough)';
    expect(wasSkipped('requestTypes', { ...base, count: 0, warnings: [deskRefused] })).toBe(true);
    expect(wasSkipped('requestTypes', { ...base, count: 0, warnings: ['requestTypes: 400 on /rest/servicedeskapi/servicedesk/34/requesttype/36/field?expand=hiddenFields; x'] })).toBe(true);
    expect(wasSkipped('requestTypes', { ...base, count: 0, warnings: ['requestTypes: no service desk is visible to the app; give the app a project role with the Administer projects permission on each service desk project (the Service Desk Team role makes it only an agent, which is not enough)'] })).toBe(true);
    // something was read: done, with its warnings
    expect(wasSkipped('requestTypes', { ...base, count: 2, warnings: [deskRefused] })).toBe(false);
    // the warning must name this stage
    expect(wasSkipped('boards', { ...base, stage: 'boards', count: 0, warnings: [deskRefused] })).toBe(false);
  });

  it('does not start another stage once less than the reserve is left, even though the budget itself is not spent', async () => {
    // every now() advances 40 s; a stage costs five now() calls (200 s); budget 600 s, reserve 300 s: after two stages
    // 400 s have passed, over the 300 s threshold, so the third stage is handed over while outOfTime() is still false
    const h = harness(STAGES.map((s) => okRunner(s)), { clockStepMs: 40_000, budgetMs: 600_000, reserveMs: 300_000 });
    await h.store.setCurrent(status('r1'));
    const r = await runCrawlEvent({ runId: 'r1' }, h.deps);
    expect(r).toEqual({ ran: ['projects', 'fields'], handedOver: true });
    expect(h.events).toEqual([{ runId: 'r1', stage: 'contexts' }]);
    expect(h.logs).toContain('budget spent; handing over at contexts');
  });

  it('keeps at most MAX_WARNINGS per stage and counts the rest in one closing line', async () => {
    const noisy = runner('boards', async (ctx) => {
      for (let i = 0; i < 70; i++) ctx.warn(`boards: 404 on /rest/agile/1.0/board/${i}/quickfilter; the quick filters of board ${i} could not be read`);
      ctx.warn('boards: 404 on /rest/agile/1.0/board/1/quickfilter; the quick filters of board 1 could not be read'); // a repeat of a kept one: ignored
      return { done: true, count: 70 };
    });
    const h = harness(STAGES.map((s) => (s === 'boards' ? noisy : okRunner(s))));
    await h.store.setCurrent(status('r1'));
    await runCrawlEvent({ runId: 'r1' }, h.deps);
    const w = (await h.store.getCurrent())!.stages.boards.warnings;
    expect(w).toHaveLength(MAX_WARNINGS + 1);
    expect(w[MAX_WARNINGS - 1]).toMatch(/board\/49\//);
    expect(w[MAX_WARNINGS]).toBe('… and 20 more warnings not kept');
  });

  it('past the cap, still names every field whose contexts could not be read, in one line before the counting line', async () => {
    const noisy = runner('contexts', async (ctx) => {
      for (let i = 0; i < 70; i++) ctx.warn(`contexts: 404 on the context list of customfield_${i}; its contexts could not be read`);
      ctx.warn('contexts: 404 on the context list of customfield_1; its contexts could not be read'); // a repeat of a kept one: ignored
      ctx.warn('contexts: some other note past the cap');
      return { done: true, count: 70 };
    });
    const h = harness(STAGES.map((s) => (s === 'contexts' ? noisy : okRunner(s))));
    await h.store.setCurrent(status('r1'));
    await runCrawlEvent({ runId: 'r1' }, h.deps);
    const w = (await h.store.getCurrent())!.stages.contexts.warnings;
    expect(w).toHaveLength(MAX_WARNINGS + 2);
    expect(w[MAX_WARNINGS - 1]).toMatch(/customfield_49;/);
    const later = Array.from({ length: 20 }, (_, i) => ` of customfield_${50 + i};`).join('');
    expect(w[MAX_WARNINGS]).toBe(`contexts: the contexts of 20 more fields could not be read (404), so where they apply is unknown:${later}`);
    expect(w[MAX_WARNINGS + 1]).toBe('… and 1 more warning not kept');
    for (let i = 0; i < 70; i++) expect(w.some((x) => x.startsWith('contexts: ') && x.includes(` of customfield_${i};`))).toBe(true);
  });
});

describe('runCrawlEvent: stale and re-delivered events', () => {
  /** projects to workflows done; filters is the stage the live chain is in */
  function midRun(runId: string): CrawlStatus {
    const st = status(runId);
    for (const s of ['projects', 'fields', 'contexts', 'screens', 'fieldSchemes', 'fieldConfigs', 'workflows'] as const) st.stages[s].status = 'done';
    st.stages.filters.status = 'running';
    return st;
  }
  function recording(runs: string[]): StageRunner[] {
    return STAGES.map((s) => runner(s, async (ctx) => {
      runs.push(`${s}@${ctx.cursor ?? '-'}`);
      return { done: true, count: 1 };
    }));
  }

  it('ignores a re-delivered checkpoint event of a stage that is already done, and runs nothing after it', async () => {
    const runs: string[] = [];
    const h = harness(recording(runs));
    await h.store.setCurrent(midRun('r1'));
    await h.store.setExpectedEvent({ runId: 'r1', stage: 'filters', cursor: '200' });
    const r = await runCrawlEvent({ runId: 'r1', stage: 'fieldSchemes', cursor: '2' }, h.deps);
    expect(r).toEqual({ ran: [], handedOver: false });
    expect(runs).toEqual([]);
    expect(h.events).toEqual([]);
    expect(h.logs.some((l) => /at fieldSchemes ignored: that stage is already done/.test(l))).toBe(true);
    // the live chain's own event still runs
    expect(await h.store.getExpectedEvent()).toEqual({ runId: 'r1', stage: 'filters', cursor: '200' });
    await runCrawlEvent({ runId: 'r1', stage: 'filters', cursor: '200' }, h.deps);
    expect(runs).toEqual(['filters@200', 'boards@-', 'requestTypes@-']);
  });

  it('runs only the checkpoint event the chain expects: an older cursor of the running stage is ignored', async () => {
    const runs: string[] = [];
    const h = harness(recording(runs));
    await h.store.setCurrent(midRun('r1'));
    await h.store.setExpectedEvent({ runId: 'r1', stage: 'filters', cursor: '200' });
    await runCrawlEvent({ runId: 'r1', stage: 'filters', cursor: '100' }, h.deps);
    await runCrawlEvent({ runId: 'r1', stage: 'boards' }, h.deps);
    expect(runs).toEqual([]);
    expect(h.logs.filter((l) => /is not the event the crawl expects next/.test(l))).toHaveLength(2);
  });

  it('a second delivery of the expected event, while the first copy runs, does nothing', async () => {
    const runs: string[] = [];
    const h = harness([]);
    let dup: { ran: Stage[]; handedOver: boolean } | null = null;
    const event: CrawlEvent = { runId: 'r1', stage: 'filters', cursor: '200' };
    const runners = STAGES.map((s) => runner(s, async (ctx) => {
      runs.push(`${s}@${ctx.cursor ?? '-'}`);
      if (s === 'filters' && dup === null) dup = await runCrawlEvent(event, h.deps); // the queue delivers it again now
      return { done: true, count: 1 };
    }));
    h.deps.runners = runners;
    await h.store.setCurrent(midRun('r1'));
    await h.store.setExpectedEvent({ runId: 'r1', stage: 'filters', cursor: '200' });
    await runCrawlEvent(event, h.deps);
    expect(dup).toEqual({ ran: [], handedOver: false });
    expect(runs).toEqual(['filters@200', 'boards@-', 'requestTypes@-']);
    expect((await h.store.getCurrent())?.state).toBe('done');
  });

  it('records the event it expects before pushing it, and the hand-over event runs', async () => {
    const seenAtPush: unknown[] = [];
    const fields = runner('fields', async (ctx) => (ctx.cursor === null ? { done: false, cursor: 'after-10', count: 10 } : { done: true, count: 20 }));
    const h = harness([okRunner('projects'), fields, ...STAGES.filter((s) => s !== 'projects' && s !== 'fields').map((s) => okRunner(s))]);
    const push = h.deps.enqueue;
    h.deps.enqueue = async (e: CrawlEvent) => {
      seenAtPush.push(await h.store.getExpectedEvent());
      await push(e);
    };
    await h.store.setCurrent(status('r1'));
    await runCrawlEvent({ runId: 'r1' }, h.deps);
    expect(seenAtPush).toEqual([{ runId: 'r1', stage: 'fields', cursor: 'after-10' }]);
    // a duplicate of the run's first event, now that the run has started, does nothing
    expect(await runCrawlEvent({ runId: 'r1' }, h.deps)).toEqual({ ran: [], handedOver: false });
    expect(h.logs.some((l) => /without a stage ignored: the run has already started/.test(l))).toBe(true);
    // the hand-over runs once; delivered again afterwards, it does nothing
    expect((await runCrawlEvent(h.events[0]!, h.deps)).ran[0]).toBe('fields');
    expect(await h.store.getExpectedEvent()).toBeNull();
    expect(await runCrawlEvent(h.events[0]!, h.deps)).toEqual({ ran: [], handedOver: false });
    expect((await h.store.getCurrent())?.state).toBe('done');
  });

  it('records the stage-boundary hand-over too (no cursor), so its duplicate is ignored once the stage runs', async () => {
    const h = harness(STAGES.map((s) => okRunner(s)), { clockStepMs: 100_000, budgetMs: 150_000 });
    await h.store.setCurrent(status('r1'));
    await runCrawlEvent({ runId: 'r1' }, h.deps);
    const next = h.events[0]!;
    expect(await h.store.getExpectedEvent()).toEqual({ runId: 'r1', stage: next.stage, cursor: null });
    const h2 = { ...h.deps, now: () => new Date('2026-12-20T01:00:00.000Z') };
    const first = await runCrawlEvent(next, h2);
    expect(first.ran[0]).toBe(next.stage);
    expect(await runCrawlEvent(next, h2)).toEqual({ ran: [], handedOver: false });
  });

  it('starts a pending stage named by an event with no record only while no stage of the run is running', async () => {
    const runs: string[] = [];
    const h = harness(recording(runs));
    const st = status('r1');
    for (const s of STAGES) if (s !== 'requestTypes') st.stages[s].status = 'done';
    await h.store.setCurrent(st);
    await runCrawlEvent({ runId: 'r1', stage: 'requestTypes' }, h.deps);
    expect(runs).toEqual(['requestTypes@-']);

    const busy = harness(recording([]));
    await busy.store.setCurrent(midRun('r2'));
    expect(await runCrawlEvent({ runId: 'r2', stage: 'boards' }, busy.deps)).toEqual({ ran: [], handedOver: false });
  });

  it('hands each stage the run\'s stage metas, so fieldConfigs can follow the fieldSchemes outcome', async () => {
    let seen: string | undefined;
    const fieldConfigs = runner('fieldConfigs', async (ctx) => {
      seen = ctx.stages?.fieldSchemes.status;
      return { done: true, count: 1 };
    });
    const h = harness(STAGES.map((s) => (s === 'fieldConfigs' ? fieldConfigs : okRunner(s))));
    await h.store.setCurrent(status('r1'));
    await runCrawlEvent({ runId: 'r1' }, h.deps);
    expect(seen).toBe('done');
  });
});

describe('markRunFailed', () => {
  it('fails the current running run and puts the error on the running stage', async () => {
    const store = new SnapshotStore(memoryKvs());
    const s = status('r1');
    s.stages.projects.status = 'done';
    s.stages.fields.status = 'running';
    await store.setCurrent(s);
    const err = new Error('PayloadTooBigError: value over 240 KiB\n    at kvs.set (file.js:1:1)');
    expect(await markRunFailed(store, 'r1', err, new Date('2026-12-20T00:10:00.000Z'))).toBe(true);
    const st = (await store.getCurrent())!;
    expect(st.state).toBe('failed');
    expect(st.finishedAt).toBe('2026-12-20T00:10:00.000Z');
    expect(st.lastEventAt).toBe('2026-12-20T00:10:00.000Z');
    expect(st.stages.fields).toMatchObject({ status: 'failed', finishedAt: '2026-12-20T00:10:00.000Z', error: 'Error: PayloadTooBigError: value over 240 KiB' });
    expect(st.stages.projects.status).toBe('done');
  });

  it('a queue push refused at a stage boundary puts the error on the stage the hand-over named', async () => {
    // the first stage ends after the stage-start reserve, so the consumer saves it as done and hands over at the next
    // stage; the push throws, so runCrawlEvent throws and src/index.ts calls markRunFailed with no stage running
    const pushError = new Error('Too many events: the queue refused the push');
    const h = harness(STAGES.map((s) => okRunner(s)), { clockStepMs: 400_000, budgetMs: 600_000, reserveMs: 300_000 });
    h.deps.enqueue = async () => {
      throw pushError;
    };
    await h.store.setCurrent(status('r1'));
    await expect(runCrawlEvent({ runId: 'r1' }, h.deps)).rejects.toBe(pushError);
    const before = (await h.store.getCurrent())!;
    expect(STAGES.filter((s) => before.stages[s].status === 'running')).toEqual([]);
    expect(before.stages.projects.status).toBe('done');

    const at = new Date('2026-12-20T01:00:00.000Z');
    expect(await markRunFailed(h.store, 'r1', pushError, at)).toBe(true);
    const st = (await h.store.getCurrent())!;
    expect(st.state).toBe('failed');
    expect(st.stages.projects.status).toBe('done');
    expect(st.stages.fields).toMatchObject({
      status: 'failed',
      startedAt: '2026-12-20T01:00:00.000Z',
      finishedAt: '2026-12-20T01:00:00.000Z',
      error: 'Error: Too many events: the queue refused the push',
    });
    expect(STAGES.filter((s) => st.stages[s].error !== null)).toEqual(['fields']);
    expect(STAGES.slice(2).every((s) => st.stages[s].status === 'pending')).toBe(true);
  });

  it('leaves another run, or a run already finished, alone', async () => {
    const store = new SnapshotStore(memoryKvs());
    await store.setCurrent({ ...status('r2'), state: 'done', finishedAt: '2026-12-20T00:05:00.000Z' });
    expect(await markRunFailed(store, 'r1', new Error('x'), new Date())).toBe(false);
    expect(await markRunFailed(store, 'r2', new Error('x'), new Date())).toBe(false);
    expect((await store.getCurrent())?.state).toBe('done');
    expect(await markRunFailed(new SnapshotStore(memoryKvs()), 'r1', 'plain string', new Date())).toBe(false);
  });
});
