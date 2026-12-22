// The contract between the admin page (ui/) and the resolver (src/resolver.ts): method names, payloads and answers.
// Every answer is `Answer<T>`: the page never sees a thrown error, only `{ ok: false, error }`.
import type { AutomationImport, AutomationRef, CrawlStatus, FieldRec, Snapshot, Stage, StageMeta } from './model/types';
import type { ImpactReport, ChangeSpec } from './impact/types';

/**
 * The error of a refused call. `retryAt` (ISO time) is set only when Jira asked the app to wait a long time (its hourly
 * limit on the app's calls is used up, or a Retry-After over a minute): the time Jira named, so the page can wait for it
 * instead of reading again every few seconds.
 */
export interface AnswerErrorBody {
  code: string;
  message: string;
  retryAt?: string;
}

export type Answer<T> = { ok: true; value: T } | { ok: false; error: AnswerErrorBody };

export interface FieldSummary {
  field: FieldRec;
  /**
   * how many projects the field's contexts reach (0 = none, -1 = every project through a global context; the fields.list
   * and field.options answers count a global context's reach instead when it leaves out a team-managed project:
   * `globalContextTeamManaged`)
   */
  projectReach: number;
  counts: {
    screens: number;
    fieldConfigs: number;
    workflowRules: number;
    filters: number;
    boards: number;
    requestTypes: number;
    automationRules: number;
  };
  /** the sum of counts, for sorting */
  dependents: number;
}

export interface FieldOptions {
  /** every project the field's contexts reach today (all projects when a context is global), by key */
  projects: { id: string; key: string; name: string }[];
  /** the screens the field sits on */
  screens: { id: string; name: string }[];
  /** every field configuration that reaches a project, with how it treats the field today; empty on field-schemes sites */
  fieldConfigs: { id: string; name: string; isDefault: boolean; isHidden: boolean; isRequired: boolean }[];
  /** which field model the snapshot was crawled from (decides which changes the page offers) */
  fieldModel: 'fieldSchemes' | 'fieldConfigurations' | 'unknown';
  /** every field scheme with a live project, with how it holds the field today; empty on field-configuration sites */
  fieldSchemes: {
    id: string;
    name: string;
    isDefault: boolean;
    projectKeys: string[];
    holdsField: boolean;
    /** null when the scheme does not hold the field, or holds it only for some work types without a scheme-wide setting */
    isRequired: boolean | null;
    /** work types the field is restricted to in this scheme; empty = all */
    workTypeIds: string[];
    canRemove: boolean;
    canChangeRequired: boolean;
  }[];
  /** the work types (issue types) of the site, for per-work-type changes */
  workTypes: { id: string; name: string }[];
}

/**
 * How a field scheme that no project in the snapshot's project list uses is used (from the fieldSchemes stage's
 * warnings, as the engine's SnapshotIndex.unseenSchemeUse reads them): 'unseen' when a live project the app cannot see
 * uses it, 'maybeUnseen' when one may (a project warned under several schemes, or warnings past the stage's cap), and
 * 'none' when no project uses it.
 */
export type IdleSchemeUse = 'none' | 'unseen' | 'maybeUnseen';

/**
 * How a custom field that no field scheme a project uses holds may still be available (src/impact/index.ts
 * SnapshotIndex.availabilityUnplaced): 'listed' when the crawl found that Jira lists it as available in some
 * company-managed project without recording which, 'unsettled' when the crawl could not tell whether Jira makes it
 * available outside the field schemes.
 */
export type UnplacedState = 'listed' | 'unsettled';

/**
 * How a field's reach splits on a field-schemes site where Jira lists the field in a project outside that project's
 * field scheme (src/impact/outside-schemes.ts outsideAvailability): `schemes` projects get it through a field scheme that
 * holds it, `outside` only outside their field scheme, and `other` are company-managed projects on no field scheme the
 * crawl recorded (availability there not known).
 */
export interface OutsideSchemeReach {
  schemes: number;
  outside: number;
  other: number;
}

/**
 * Which part of one export an automation.import call carries, when the page sends the export in several calls. The
 * page picks importId once per file; index counts from 0. The resolver treats the parts as one import, so the stored
 * import time moves forward when the whole file replaces every stored rule (see mergeAutomationImport).
 */
export interface ImportPart {
  importId: string;
  index: number;
  count: number;
}

export interface Methods {
  /** The crawl status of the current or last run, and whether a snapshot is available. */
  'crawl.status': {
    payload: Record<string, never>;
    /** live: the current run is running AND has shown an event in the last 20 minutes (a dead run can be restarted) */
    answer: {
      current: CrawlStatus | null;
      live: boolean;
      latestRunId: string | null;
      latestAsOf: string | null;
      /**
       * True when Start crawl without `fresh` goes on with the current run instead of starting a new one: the run was
       * waiting out a long wait from Jira, its chain of wait events stopped (not live), the record of its wait is kept, and
       * it has been silent for less than RESUME_WAITING_RUN_MS. Absent or false otherwise.
       */
      resumable?: boolean;
      /**
       * True when the current run is stalled and whether Start crawl goes on with it could not be checked: a read of its
       * wait records failed, so `resumable` is false without the records being known to be gone. Absent otherwise.
       */
      resumableUnread?: boolean;
      /**
       * True when Start a new crawl (crawl.start `fresh`) replaces the current run although it is live: it only waits for
       * the next UTC hour because this site's crawl spent its hourly share of Jira's limit (src/resolver.ts
       * shareWaitReplaceable). Absent or false otherwise.
       */
      replaceable?: boolean;
      /**
       * With `replaceable` true: the last moment (ISO time) Start a new crawl replaces the run, the end of its wait less
       * the margin the resolver keeps before the run goes on by itself (src/resolver.ts SHARE_REPLACE_MARGIN_MS), or, when
       * that comes first, the start of the half minute before the run's next wait event (SHARE_HOP_GUARD_MS; then
       * `nextCheckAt` and `replaceCheckAt` are set, unless the wait ends too soon after that event for the window to open
       * again: src/resolver.ts shareWindowEndsAtHop). The page stops offering it then, as it may not read the status again
       * before.
       */
      replaceableUntil?: string;
      /**
       * Set when the run waits on this site's hourly share, its wait does not end soon, and Start a new crawl does not
       * replace it only because of its next wait event (src/resolver.ts shareReplaceState): 'due' while that event is
       * near or due and not yet handled (it is replaceable again once handled); 'late' once it is over a minute late (it
       * may never come; `staleAt` says when a new crawl can be started if it does not). Absent otherwise.
       */
      replaceHeld?: 'due' | 'late';
      /** With `replaceHeld`, or `replaceable` true and a replaceableUntil set by the next wait event: when (ISO time) that event is or was due. */
      nextCheckAt?: string;
      /** With `nextCheckAt`: when (ISO time) the page reads the status again to see whether Start a new crawl is offered again. */
      replaceCheckAt?: string;
      /** With `replaceHeld` 'late': when (ISO time) the run counts as stalled (its last event plus 20 minutes), and a new crawl can be started. */
      staleAt?: string;
    };
  };
  /**
   * Starts a crawl. Refused with CRAWL_RUNNING while one runs, except that `fresh` replaces a run that only waits for the
   * next hour on this site's hourly share (crawl.status `replaceable`; not from the half minute before that run's next wait
   * event is due until that event has been handled, src/resolver.ts SHARE_HOP_GUARD_MS, crawl.status `replaceHeld`). Also CRAWL_RUNNING when, once the new run was queued, another run
   * is the current one (written at the same moment): the new run then does not start. A stalled waiting run (crawl.status `resumable`)
   * goes on from its last checkpoint and keeps its run id, unless `fresh` is true: then a new run reads everything again.
   */
  'crawl.start': { payload: { fresh?: boolean }; answer: { runId: string } };
  /** The snapshot's coverage: per stage, what was read, when, and what could not be. */
  'snapshot.coverage': {
    payload: Record<string, never>;
    answer: {
      runId: string;
      asOf: string;
      stages: StageMeta[];
      automation: { importedAt: string; ruleCount: number } | null;
      /**
       * The engine's Not covered lines with no change named (src/impact/text.ts notCovered): what every impact report
       * lists before the lines that apply only to its change. The Overview shows this list.
       */
      notCovered: string[];
    };
  };
  /**
   * Every custom field with its dependent counts, for the list page, one page at a time: Forge refuses an invoke answer
   * over 5 MB, so an answer holds the fields from `offset` (default 0) that fit its budget (src/resolver-deps.ts
   * fieldsListPage), and `nextOffset` is where the next page starts (absent on the last page). The page asks for every
   * page and joins them (ui/src/hooks.ts wholeFieldsList); the maps cover the fields of their own page.
   */
  'fields.list': {
    payload: { offset?: number };
    answer: {
      asOf: string;
      fields: FieldSummary[];
      /**
       * Field-schemes sites: the fields that only field schemes with no project in the snapshot's project list hold,
       * by field id, with how such a scheme is used (IdleSchemeUse; the strongest of the field's schemes). A field
       * missing here is in a scheme a listed project uses, or in no field scheme at all.
       */
      idleSchemeUse?: Record<string, IdleSchemeUse>;
      /**
       * Field-schemes sites: the fields that a scheme a listed project uses holds AND that a scheme no listed project
       * uses also holds, when a project the app cannot see uses ('unseen') or may use ('maybeUnseen') such a scheme
       * (the strongest of them). Such a field that reaches no listed project may still be available in a project the
       * app cannot see, so its Reach cell must not blame work types alone.
       */
      unseenSchemeUseOfUsedFields?: Record<string, Exclude<IdleSchemeUse, 'none'>>;
      /**
       * Field-schemes sites: the custom fields in no field scheme a project uses whose availability outside the field
       * schemes is open (UnplacedState). Their projectReach counts only the projects a field scheme gives them (and those
       * on no recorded field scheme), not the company-managed projects where Jira may make them available.
       */
      unplacedAvailability?: Record<string, UnplacedState>;
      /**
       * Field-schemes sites: the fields Jira lists in some project outside that project's field scheme, with how their
       * projectReach splits (OutsideSchemeReach).
       */
      outsideSchemeReach?: Record<string, OutsideSchemeReach>;
      /**
       * Field-configuration and unknown snapshots that record a team-managed project: the fields with a global context
       * that do not reach every project, with how many team-managed projects their reach holds. A global context reaches
       * every company-managed project and only the team-managed projects a context of the field lists
       * (src/impact/index.ts contextProjectIds), so such a field's projectReach is that count, not -1, and the Reach cell
       * says "All company-managed projects (global context)" instead of "All projects" (or, when projectReach equals
       * this count, so the snapshot records no company-managed project, says the global context reaches none).
       */
      globalContextTeamManaged?: Record<string, number>;
      /** how many custom fields the snapshot holds (every page) */
      total?: number;
      /** the offset of the next page; absent on the last page */
      nextOffset?: number;
    };
  };
  /** The impact of one change to one field. */
  'field.impact': { payload: { fieldId: string; change: ChangeSpec }; answer: ImpactReport };
  /** What the change selectors can pick for one field: the projects its contexts reach, the screens it sits on, the field configurations. */
  'field.options': { payload: { fieldId: string }; answer: FieldOptions };
  /** How many issues hold a value for the field right now (one live JQL count). */
  'field.valueCount': { payload: { fieldId: string }; answer: { count: number | null; approximate: boolean; jql: string; note: string | null } };
  /** Stores the field references the page extracted from an automation rules export. */
  'automation.import': {
    /** `part` is set when the page sends one export in several calls (Forge's 500 KB request limit): the parts are one import */
    payload: { ruleCount: number; ruleIds: string[]; refs: AutomationRef[]; part?: ImportPart };
    /** importedAt: when this file's import started (the first part's time for a file sent in parts) */
    answer: { importedAt: string; refCount: number };
  };
  'automation.clear': { payload: Record<string, never>; answer: { cleared: boolean } };
  /** The site's base URL and the current user's admin status, for links and the page header. */
  'site.info': { payload: Record<string, never>; answer: { baseUrl: string | null; appVersion: string | null; environment: string | null } };
}

/**
 * How long a waiting run whose chain of wait events stopped may stay silent and still be continued by Start crawl. Past
 * it the stages the run finished are too old to publish with a new "as of", so Start crawl starts a new run.
 */
export const RESUME_WAITING_RUN_MS = 24 * 60 * 60 * 1000;

export type MethodName = keyof Methods;
export type PayloadOf<M extends MethodName> = Methods[M]['payload'];
export type AnswerOf<M extends MethodName> = Methods[M]['answer'];

export const METHOD_NAMES: readonly MethodName[] = [
  'crawl.status',
  'crawl.start',
  'snapshot.coverage',
  'fields.list',
  'field.impact',
  'field.options',
  'field.valueCount',
  'automation.import',
  'automation.clear',
  'site.info',
];

export type { Snapshot, Stage, StageMeta, CrawlStatus, AutomationImport, AutomationRef };
