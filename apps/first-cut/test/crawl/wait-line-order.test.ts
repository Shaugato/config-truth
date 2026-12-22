// Where a stage's waiting and waited lines go, and what the waited line says the stage waited for.
// - The counting line (`… and N more warnings not kept`, src/crawl/shared.ts addWarning) stays the stage's last line
//   when the stage waits at a checkpoint and then finishes: every reader that asks "were warnings dropped?" looks for it
//   as the last line (src/crawl/field-schemes.ts unseenProjectsByScheme, src/impact/text.ts, src/impact/dependents.ts).
//   A list an earlier version stored with the waited line after the counting line is read back with the counting line
//   last, and addWarning counts on from it instead of starting a second counting line.
// - A wait for this installation's own hourly share is named as such: Jira did not refuse anything.
import { describe, expect, it } from 'vitest';
import type { ConsumerDeps, CrawlEvent } from '../../src/crawl/consumer';
import { runCrawlEvent } from '../../src/crawl/consumer';
import { fieldSchemesStage, unseenProjectsByScheme } from '../../src/crawl/field-schemes';
import { fieldsStage } from '../../src/crawl/fields';
import { checkpointKindsOf, nextCrawlWait, nextShareWait, showWaited, showWaiting, waitedWarning } from '../../src/crawl/long-wait';
import { projectsStage } from '../../src/crawl/projects';
import { MAX_WARNINGS, addWarning, droppedWarningCount, placeWarning } from '../../src/crawl/shared';
import type { StageRunner } from '../../src/crawl/stage';
import { impactOf } from '../../src/impact/engine';
import { buildIndex } from '../../src/impact/index';
import { notCovered } from '../../src/impact/text';
import type { JiraFetch, JiraLongWait, JiraResponse } from '../../src/jira/fetch';
import { callPoints } from '../../src/jira/fetch';
import type { CrawlStatus, StageMeta } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import { memoryKvs } from '../../src/store/kvs';
import { SnapshotStore, inlineWarnings } from '../../src/store/snapshot-store';

const COUNTING = /^… and (\d+) more warnings? not kept$/;

function answer(status: number, body: unknown): JiraResponse {
  return { status, headers: { get: () => null }, text: async () => JSON.stringify(body) };
}
const page = (values: unknown[]) => answer(200, { startAt: 0, maxResults: 100, total: values.length, isLast: true, values });
const APPS = { id: '10036', key: 'APPS', name: 'Harbour Apps', projectTypeKey: 'software', simplified: false };
const SEVERITY = { id: 'customfield_10114', key: 'customfield_10114', name: 'Severity', custom: true, schema: { type: 'option', custom: 'x:select' }, clauseNames: ['cf[10114]', 'Severity'] };
const FIELDS = [SEVERITY];

/**
 * A field-schemes site: scheme 1 (default) is used by APPS and by 55 live projects the app cannot see, scheme 40 only by
 * 5 more such projects, scheme 50 by none. So the fieldSchemes stage warns once per unseen project, past the cap. With
 * `share` set to the points spent once scheme 40 is read, the run waits for its hourly share at the checkpoint there.
 */
async function crawl(share: number) {
  const clock = { t: Date.parse('2026-12-22T09:30:00.000Z') };
  let points = 0;
  let pointsAfter40 = 0;
  const route = (path: string): JiraResponse => {
    if (path.startsWith('/rest/api/3/project/search')) return page([APPS]);
    if (path.startsWith('/rest/api/3/field/search')) return page(path.includes('projectIds=') ? [] : FIELDS);
    if (path === '/rest/api/3/field') return answer(200, FIELDS);
    if (path.startsWith('/rest/api/3/config/fieldschemes?')) {
      return page([
        { id: 1, name: 'Default Field Scheme', isDefault: true },
        { id: 40, name: 'Archive field scheme', isDefault: false },
        { id: 50, name: 'Spare field scheme', isDefault: false },
      ]);
    }
    if (path === '/rest/api/3/issuetype') return answer(200, [{ id: '10001', name: 'Task', subtask: false }]);
    if (path.startsWith('/rest/api/3/issuetypescheme/project')) return page([]);
    if (path.startsWith('/rest/api/3/issuetypescheme/mapping')) return page([{ issueTypeSchemeId: '10000', issueTypeId: '10001' }]);
    if (path.startsWith('/rest/api/3/config/fieldschemes/1/projects')) {
      const rows = [{ id: '10036', key: 'APPS', deleted: false }];
      for (let i = 0; i < 55; i++) rows.push({ id: String(20000 + i), key: `OLD${i}`, deleted: false });
      return page(rows);
    }
    if (path.startsWith('/rest/api/3/config/fieldschemes/40/projects')) {
      const rows = [];
      for (let i = 0; i < 5; i++) rows.push({ id: String(30000 + i), key: `ARC${i}`, deleted: false });
      return page(rows);
    }
    if (path.startsWith('/rest/api/3/config/fieldschemes/50/projects')) return page([]);
    if (/^\/rest\/api\/3\/config\/fieldschemes\/(1|40|50)\/fields/.test(path)) {
      return page([{ fieldId: 'customfield_10114', parameters: { isRequired: false }, allowedOperations: ['REMOVE', 'CHANGE_REQUIRED'] }]);
    }
    return answer(404, {});
  };
  const jira: JiraFetch = async (path) => {
    clock.t += 50;
    const r = route(path);
    points += callPoints(JSON.parse(await r.text()), path);
    if (path.startsWith('/rest/api/3/config/fieldschemes/40/fields')) pointsAfter40 = points;
    return r;
  };
  const store = new SnapshotStore(memoryKvs());
  const runId = `r-${share}`;
  const st: CrawlStatus = { runId, startedAt: new Date(clock.t).toISOString(), finishedAt: null, state: 'running', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
  await store.setCurrent(st);
  const queue: { e: CrawlEvent; due: number; seq: number }[] = [];
  let seq = 0;
  const runners: readonly StageRunner[] = [projectsStage, fieldsStage, fieldSchemesStage];
  const deps: ConsumerDeps = {
    store,
    fetch: jira,
    runners,
    now: () => new Date(clock.t),
    hourlySharePoints: share,
    enqueue: async (e, o) => void queue.push({ e: { ...e }, due: clock.t + (o?.delayInSeconds ?? 0) * 1000, seq: seq++ }),
  };
  queue.push({ e: { runId }, due: clock.t, seq: seq++ });
  const waits: string[] = [];
  for (let n = 0; queue.length > 0 && n < 100; n++) {
    queue.sort((a, b) => a.due - b.due || a.seq - b.seq);
    const next = queue.shift()!;
    clock.t = Math.max(clock.t, next.due);
    if (next.e.cursor?.startsWith('wait:0')) waits.push(next.e.cursor);
    await runCrawlEvent(next.e, deps);
  }
  return { cur: await store.getCurrent(), snap: await store.readSnapshot(), pointsAfter40, waits };
}

describe('a stage past the warning cap that waits at a checkpoint and then finishes', () => {
  it('keeps its counting line last, so the dropped warnings still count (a scheme with no recorded project may be used)', async () => {
    const plain = await crawl(1_000_000);
    const plainWarnings = plain.cur!.stages.fieldSchemes.warnings;
    expect(plainWarnings[plainWarnings.length - 1]).toMatch(COUNTING);
    const plainNotKept = impactOf(plain.snap!, 'customfield_10114', { kind: 'delete' }).notCovered.filter((l) => /not kept/.test(l));
    expect(plainNotKept.length).toBeGreaterThan(0);

    const { cur, snap, waits } = await crawl(plain.pointsAfter40);
    expect(waits).toHaveLength(1);
    expect(waits[0]).toMatch(/^wait:0:=/); // the wait came at a checkpoint
    const meta = cur!.stages.fieldSchemes;
    expect(meta.status).toBe('done');
    const last = meta.warnings[meta.warnings.length - 1] ?? '';
    expect(last).toMatch(COUNTING);
    expect(meta.warnings.filter((w) => COUNTING.test(w))).toHaveLength(1);
    // the waited line is kept, in front of the counting line, and names the app's own share
    const waited = meta.warnings.filter((w) => w.startsWith('fieldSchemes: read across '));
    expect(waited).toEqual(['fieldSchemes: read across a wait for this site’s share of Jira’s hourly limit on this app’s calls, so what it read before and after the wait is from different times']);
    // the same warnings were dropped with and without the wait
    expect(droppedWarningCount(meta.warnings)).toBe(droppedWarningCount(plainWarnings));
    expect(unseenProjectsByScheme(meta.warnings).maybeMore).toBe(true);
    expect(buildIndex(snap!).unseenSchemeUse('40').use).toBe('maybe');
    expect(notCovered(snap!).some((l) => l.startsWith('Field schemes') && /not kept/.test(l))).toBe(true);
    expect(impactOf(snap!, 'customfield_10114', { kind: 'delete' }).notCovered.filter((l) => /not kept/.test(l)).length).toBe(plainNotKept.length);
  });
});

function metaWith(warnings: string[]): StageMeta {
  return { ...emptySnapshot('r', '').stages.contexts, warnings };
}
const many = (n: number) => Array.from({ length: n }, (_, i) => `contexts: 404 on /rest/api/3/thing/${i}`);
const FOLDED = 'contexts: the contexts of 1 more field could not be read (404), so where they apply is unknown: of customfield_10200;';

describe('the waiting and waited lines go where a kept warning goes', () => {
  it('showWaiting and showWaited put their line before the folded lines and the counting line', () => {
    const meta = metaWith([...many(3), FOLDED, '… and 4 more warnings not kept']);
    showWaiting(meta, 'contexts: waiting: x');
    expect(meta.warnings).toEqual([...many(3), 'contexts: waiting: x', FOLDED, '… and 4 more warnings not kept']);
    showWaited(meta, 1, { share: 1, quota: 0, asked: 0 });
    expect(meta.warnings).toEqual([...many(3), waitedWarning('contexts', 1, { share: 1, quota: 0, asked: 0 }), FOLDED, '… and 4 more warnings not kept']);
    const noFold = metaWith([...many(2), '… and 1 more warning not kept']);
    showWaited(noFold, 2, { share: 0, quota: 2, asked: 0 });
    expect(noFold.warnings[noFold.warnings.length - 1]).toBe('… and 1 more warning not kept');
    expect(noFold.warnings[2]).toBe(waitedWarning('contexts', 2, { share: 0, quota: 2, asked: 0 }));
  });

  it('a line put in place is never dropped by the cap and never put twice', () => {
    const w = [...many(MAX_WARNINGS), '… and 7 more warnings not kept'];
    placeWarning(w, 'contexts: waiting: y');
    placeWarning(w, 'contexts: waiting: y');
    expect(w.filter((x) => x === 'contexts: waiting: y')).toHaveLength(1);
    expect(w[w.length - 1]).toBe('… and 7 more warnings not kept');
  });

  it('addWarning counts on from a counting line an earlier version left before the waited line, and puts it last', () => {
    const legacyWaited = 'contexts: read across a wait for Jira’s hourly limit on this app’s calls, so what it read before and after the wait is from different times';
    const w = [...many(MAX_WARNINGS), '… and 3 more warnings not kept', legacyWaited];
    expect(droppedWarningCount(w)).toBe(3);
    addWarning(w, 'contexts: 404 on /rest/api/3/thing/extra');
    expect(w.filter((x) => COUNTING.test(x))).toEqual(['… and 4 more warnings not kept']);
    expect(w[w.length - 1]).toBe('… and 4 more warnings not kept');
    expect(w).toContain(legacyWaited);
    expect(unseenProjectsByScheme(['fieldSchemes: a', '… and 2 more warnings not kept', 'fieldSchemes: read across a wait']).maybeMore).toBe(true);
  });

  it('a status stored with the waited line after the counting line is read back with the counting line last', async () => {
    const kvs = memoryKvs();
    const store = new SnapshotStore(kvs);
    const runId = 'r-old';
    const st: CrawlStatus = { runId, startedAt: '2026-12-22T09:00:00.000Z', finishedAt: '2026-12-22T11:00:00.000Z', state: 'done', stages: emptySnapshot(runId, '').stages, lastEventAt: null };
    const stored = ['fieldSchemes: a', '… and 11 more warnings not kept', 'fieldSchemes: read across a wait for z'];
    st.stages.fieldSchemes = { ...st.stages.fieldSchemes, status: 'done', warnings: [...stored] };
    await kvs.set('ct:crawl:current', st);
    const back = await store.getCurrent();
    expect(back?.stages.fieldSchemes.warnings).toEqual(['fieldSchemes: a', 'fieldSchemes: read across a wait for z', '… and 11 more warnings not kept']);
    // the stored value itself is not changed by a read
    expect((await kvs.get<CrawlStatus>('ct:crawl:current'))?.stages.fieldSchemes.warnings).toEqual(stored);
    expect(inlineWarnings(stored)).toEqual(['fieldSchemes: a', 'fieldSchemes: read across a wait for z', '… and 11 more warnings not kept']);
  });
});

describe('the waited line names what the stage waited for', () => {
  const quotaWait: JiraLongWait = { until: new Date('2026-12-22T10:00:00.000Z'), quota: true, pool: 'tenant' };
  const askedWait: JiraLongWait = { until: new Date('2026-12-22T10:00:00.000Z'), quota: false };

  it('a wait for this site’s share is not blamed on Jira; a wait Jira asked for keeps its text', () => {
    expect(waitedWarning('screens', 1, { share: 1, quota: 0, asked: 0 })).toBe(
      'screens: read across a wait for this site’s share of Jira’s hourly limit on this app’s calls, so what it read before and after the wait is from different times',
    );
    expect(waitedWarning('screens', 1, { share: 0, quota: 1, asked: 0 })).toBe(
      'screens: read across a wait for Jira’s hourly limit on this app’s calls, so what it read before and after the wait is from different times',
    );
    expect(waitedWarning('screens', 2, { share: 0, quota: 0, asked: 2 })).toBe(
      'screens: read across 2 waits for Jira, which asked the app to wait, so what it read before and after a wait is from different times',
    );
  });

  it('waits of several kinds are each counted; an unknown cause is not named', () => {
    expect(waitedWarning('screens', 3, { share: 2, quota: 1, asked: 0 })).toBe(
      'screens: read across 3 waits (2 for this site’s share of Jira’s hourly limit on this app’s calls and 1 for Jira’s hourly limit on this app’s calls), so what it read before and after a wait is from different times',
    );
    expect(waitedWarning('screens', 1, null)).toBe('screens: read across a wait, so what it read before and after the wait is from different times');
    expect(waitedWarning('screens', 2, { share: 1, quota: 0, asked: 0 })).toBe('screens: read across 2 waits, so what it read before and after a wait is from different times');
  });

  it('the wait record counts the stage’s waits at a checkpoint by kind, across share waits and waits Jira asked for', () => {
    const until = new Date('2026-12-22T10:01:00.000Z');
    const w1 = nextShareWait(null, 'r', 'screens', '3', until);
    expect(checkpointKindsOf(w1)).toEqual({ share: 1, quota: 0, asked: 0 });
    const w2 = nextCrawlWait(w1, 'r', 'screens', '5', quotaWait);
    expect(checkpointKindsOf(w2)).toEqual({ share: 1, quota: 1, asked: 0 });
    const w3 = nextCrawlWait(w2, 'r', 'screens', null, askedWait); // not at a checkpoint: not counted
    expect(checkpointKindsOf(w3)).toEqual({ share: 1, quota: 1, asked: 0 });
    const w4 = nextCrawlWait(w3, 'r', 'screens', '9', askedWait);
    expect(checkpointKindsOf(w4)).toEqual({ share: 1, quota: 1, asked: 1 });
    // another stage starts its own count
    expect(checkpointKindsOf(nextShareWait(w4, 'r', 'filters', '1', until))).toEqual({ share: 1, quota: 0, asked: 0 });
    // a record an earlier version wrote: its waits are read as the kind of its last one
    const { checkpointWaitKinds: _drop, ...legacy } = w2;
    expect(checkpointKindsOf({ ...legacy, share: true })).toEqual({ share: 2, quota: 0, asked: 0 });
    expect(checkpointKindsOf({ ...legacy, share: undefined })).toEqual({ share: 0, quota: 2, asked: 0 });
  });
});
