// The fixture transport: answers every method from the in-memory Quillbrook snapshot through the real engine and the
// resolver's own payload checks, change checks, import merge and error answer (src/resolver-deps.ts), so the page can be
// opened as static/admin/index.html?fixture=1 outside Forge and shows the same answers, refusals and messages included. A started crawl advances one stage per
// crawl.status poll (every 3 s on the Overview in fixture mode: Overview.tsx POLL_TIMING.fixtureMs), so the activity trace can be watched and screenshotted.
import type { Answer, AnswerOf, MethodName, PayloadOf } from '../../src/api';
import type { CrawlStatus, Snapshot, Stage } from '../../src/model/types';
import { STAGES, emptySnapshot, numericFieldId } from '../../src/model/types';
import {
  VALUE_COUNT_APPROXIMATE_NOTE, checkChangeAgainst, clearImportStaging, coverageOf, crawlStartPayloadOf, emptyValuesJql, fieldIdOf, fieldOptionsAnswerOf, fieldsListAnswerOf, fieldsListOffsetOf, importAutomationPart, packImpactReport, pageImpactOf, parseChange, parseValueCountPayload,
  toAnswerError, uncountableAnswer,
} from '../../src/resolver-deps';
import type { FieldOptionsAnswer } from '../../src/resolver-deps';
import { memoryKvs } from '../../src/store/kvs';
import type { KvsLike } from '../../src/store/kvs';
import { FIXTURE_BASE_URL, FIXTURE_FIELD_DESCRIPTIONS, FIXTURE_RUN_ID, FIXTURE_VALUE_COUNTS, fixtureEmptyCount, fixtureJqlCheckErrors, fixtureSnapshot, fixtureStages } from './fixture-snapshot';
import type { Transport } from './transport';

/** The note of a fixture count: the resolver's note (VALUE_COUNT_APPROXIMATE_NOTE), marked as the fixture's. */
const FIXTURE_COUNT_NOTE = `${VALUE_COUNT_APPROXIMATE_NOTE.replace(/\.$/, '')} (fixture).`;

/** The fixture run started when its first stage did (FIXTURE_RUN_ID names the same second). */
export const FIXTURE_STARTED_AT = '2026-12-20T05:12:00.000Z';

export interface FixtureOptions {
  now?: () => Date;
  /** how many crawl.status polls one stage takes (default 1) */
  pollsPerStage?: number;
  /** the fields.list page budget in bytes of JSON (default the resolver's FIELDS_LIST_ANSWER_BUDGET); small in tests of paging */
  fieldsListBudget?: number;
}

export class FixtureBackend {
  snapshot: Snapshot;
  current: CrawlStatus | null;
  latest: { runId: string; asOf: string } | null;
  private polls = 0;
  /** where an import sent in parts waits for its last part, as the resolver's KVS staging does */
  readonly importStaging: KvsLike = memoryKvs();
  private readonly now: () => Date;
  private readonly pollsPerStage: number;
  private readonly fieldsListBudget: number | undefined;

  constructor(o: FixtureOptions = {}) {
    this.now = o.now ?? (() => new Date());
    this.fieldsListBudget = o.fieldsListBudget;
    this.pollsPerStage = Math.max(1, o.pollsPerStage ?? 1);
    this.snapshot = fixtureSnapshot();
    this.current = { runId: FIXTURE_RUN_ID, startedAt: FIXTURE_STARTED_AT, finishedAt: this.snapshot.asOf, state: 'done', stages: fixtureStages(), lastEventAt: this.snapshot.asOf };
    this.latest = { runId: FIXTURE_RUN_ID, asOf: this.snapshot.asOf };
  }

  /** One poll: the running stage finishes and the next starts; after the last the run is done and becomes latest. */
  tick(): void {
    const c = this.current;
    if (!c || c.state !== 'running') return;
    this.polls += 1;
    if (this.polls % this.pollsPerStage !== 0) return;
    const nowIso = this.now().toISOString();
    const template = fixtureStages();
    const running = STAGES.find((s) => c.stages[s].status === 'running');
    if (running) {
      const t = template[running];
      c.stages[running] = { ...c.stages[running], status: t.status, finishedAt: nowIso, count: t.count, calls: t.calls, warnings: t.warnings };
    }
    const next = STAGES.find((s) => c.stages[s].status === 'pending');
    if (next) {
      c.stages[next] = { ...c.stages[next], status: 'running', startedAt: nowIso };
    } else {
      c.state = 'done';
      c.finishedAt = nowIso;
      this.snapshot.asOf = nowIso;
      this.snapshot.runId = c.runId;
      this.snapshot.stages = c.stages;
      this.latest = { runId: c.runId, asOf: nowIso };
    }
    c.lastEventAt = nowIso;
  }

  start(): string {
    const now = this.now();
    const runId = `${now.toISOString().replace(/\.\d{3}Z$/, 'Z').replace(/[-:]/g, '')}-fx${this.polls.toString(36).padStart(2, '0')}`;
    const stages = emptySnapshot(runId, now.toISOString()).stages;
    const first: Stage = STAGES[0];
    stages[first] = { ...stages[first], status: 'running', startedAt: now.toISOString() };
    this.current = { runId, startedAt: now.toISOString(), finishedAt: null, state: 'running', stages, lastEventAt: now.toISOString() };
    this.polls = 0;
    return runId;
  }

  async call<M extends MethodName>(method: M, payload: PayloadOf<M>): Promise<Answer<AnswerOf<M>>> {
    try {
      // a fresh copy every time, as @forge/resolver's sanitizeObject and the bridge give the real page: the page must
      // never see the backend's live objects change under it
      const value = JSON.parse(JSON.stringify(await this.dispatch(method, payload))) as AnswerOf<M>;
      return { ok: true, value };
    } catch (err) {
      return { ok: false, error: toAnswerError(err) };
    }
  }

  private async dispatch<M extends MethodName>(method: M, payload: PayloadOf<M>): Promise<unknown> {
    switch (method) {
      case 'crawl.status':
        this.tick();
        return { current: this.current, live: this.current?.state === 'running', latestRunId: this.latest?.runId ?? null, latestAsOf: this.latest?.asOf ?? null };
      case 'crawl.start': {
        // checked as the resolver checks it; the fixture's runs never stall, so `fresh` changes nothing here
        crawlStartPayloadOf(payload);
        if (this.current?.state === 'running') throw new Error('CRAWL_RUNNING');
        return { runId: this.start() };
      }
      case 'snapshot.coverage':
        return coverageOf(this.snapshotOrThrow());
      case 'fields.list': {
        const offset = fieldsListOffsetOf(payload);
        const snap = this.snapshotOrThrow();
        return fieldsListAnswerOf(snap, offset, this.fieldsListBudget);
      }
      case 'field.impact': {
        const fieldId = fieldIdOf(payload);
        const change = parseChange((payload as PayloadOf<'field.impact'>).change);
        const snap = this.snapshotOrThrow();
        checkChangeAgainst(snap, change, fieldId);
        // as the resolver sends it (the page's useAnswer unpacks it)
        return packImpactReport(pageImpactOf(snap, fieldId, change));
      }
      case 'field.options': {
        const fieldId = fieldIdOf(payload);
        const snap = this.snapshotOrThrow();
        const answer: FieldOptionsAnswer = fieldOptionsAnswerOf(snap, fieldId);
        // the description the resolver reads live from Jira (the snapshot holds none)
        return snap.fields.some((f) => f.id === fieldId) ? { ...answer, liveDescription: FIXTURE_FIELD_DESCRIPTIONS[fieldId] ?? null } : answer;
      }
      case 'field.valueCount': {
        const { fieldId, requiredIn } = parseValueCountPayload(payload);
        const n = numericFieldId(fieldId);
        if (!n) throw new Error('INVALID_FIELD_ID');
        // the resolver's rule: JQL the strict check refuses gets no count, with the check's error as the note
        const plainJql = `cf[${n}] is not EMPTY`;
        if (requiredIn) {
          // the same JQL the resolver counts: the engine's data row for "Make required" in that scheme
          const jql = emptyValuesJql(this.snapshotOrThrow(), fieldId, requiredIn);
          const errors = fixtureJqlCheckErrors(jql);
          if (errors.length > 0) return uncountableAnswer(jql, errors);
          // counted from the seeded issues, so every work-type tick has a count (FIXTURE_EMPTY_COUNTS holds the live reads it matches)
          const count = fixtureEmptyCount(jql);
          return { count, approximate: true, jql, note: count === null ? 'No count for this JQL in the fixture.' : FIXTURE_COUNT_NOTE };
        }
        const plainErrors = fixtureJqlCheckErrors(plainJql);
        if (plainErrors.length > 0) return uncountableAnswer(plainJql, plainErrors);
        const count = FIXTURE_VALUE_COUNTS[fieldId] ?? null;
        return { count, approximate: true, jql: plainJql, note: count === null ? 'No count for this field in the fixture.' : FIXTURE_COUNT_NOTE };
      }
      case 'automation.import':
        return importAutomationPart(
          {
            getAutomation: async () => this.snapshot.automation,
            setAutomation: async (v) => {
              this.snapshot.automation = v;
            },
            staging: this.importStaging,
            now: () => this.now().toISOString(),
          },
          payload,
        );
      case 'automation.clear':
        await clearImportStaging(this.importStaging);
        this.snapshot.automation = null;
        return { cleared: true };
      case 'site.info':
        // no Forge environment and no app version outside Forge: the header's own "Fixture data" badge says what this is
        return { baseUrl: FIXTURE_BASE_URL, appVersion: null, environment: null };
      default:
        throw new Error('BAD_PAYLOAD');
    }
  }

  private snapshotOrThrow(): Snapshot {
    if (!this.latest) throw new Error('NO_SNAPSHOT');
    return this.snapshot;
  }
}

export function createFixtureTransport(o: FixtureOptions = {}): Transport & { backend: FixtureBackend } {
  const backend = new FixtureBackend(o);
  return {
    kind: 'fixture',
    backend,
    async start() {
      /* nothing to enable outside Forge */
    },
    invoke: (method, payload) => backend.call(method, payload),
    async open(url) {
      if (typeof window !== 'undefined') window.open(url, '_blank', 'noopener');
    },
  };
}
