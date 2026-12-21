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
  /** how many projects the field's contexts reach (0 = none, -1 = every project through a global context) */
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
    answer: { current: CrawlStatus | null; live: boolean; latestRunId: string | null; latestAsOf: string | null };
  };
  /** Starts a crawl. Refused with CRAWL_RUNNING while one runs. */
  'crawl.start': { payload: Record<string, never>; answer: { runId: string } };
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
