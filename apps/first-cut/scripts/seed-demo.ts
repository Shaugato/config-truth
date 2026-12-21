// Seeds the demo configuration on a development site, through the REST API with the admin's API token.
// Run from the repo root with SITE_BASE_URL, SITE_EMAIL and SITE_API_TOKEN set in the environment (never commit them):
//   node apps/first-cut/scripts/seed-demo.ts --apply
//   node tools/ts-run/run.mjs apps/first-cut/scripts/seed-demo.ts --apply
//   ... seed-demo.ts --plan        prints what would be created, calls nothing (needs no credentials)
//   ... seed-demo.ts --teardown    deletes what the ledger says this script created (projects go to the trash)
// The module exports main(argv) for tools/ts-run/run.mjs and runs it itself when executed directly with node.
// Every created object is written to scripts/out/demo-ledger.json as soon as Jira answers, so a second --apply skips
// what exists and --teardown removes exactly what this script made. Scheme assignments and field-project
// associations are PUT again on every --apply (they are idempotent) and recorded once they succeed. The company is
// Quillbrook (the project's fictional ~200-person company); names are real-looking, never test markers.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const LEDGER = join(here, 'out', 'demo-ledger.json');

export type Ledger = {
  siteBaseUrl: string;
  createdAt: string;
  fields: Record<string, { id: string; contextId: string | null }>;
  projects: Record<string, { id: string; key: string }>;
  /** Project role memberships added for the admin: project key -> role. */
  roles: Record<string, { roleId: string; roleName: string; accountId: string }>;
  /** Field key -> project ids the field is associated with (field scheme or legacy association). */
  associations: Record<string, string[]>;
  screens: Record<string, { id: string; tabId: string }>;
  screenSchemes: Record<string, string>;
  issueTypeScreenSchemes: Record<string, string>;
  workflows: Record<string, string>;
  workflowSchemes: Record<string, string>;
  fieldConfigs: Record<string, string>;
  fieldConfigSchemes: Record<string, string>;
  /**
   * Field schemes this script made (field-schemes sites only, step 5): the clone of APPS's scheme, the scheme it was
   * cloned from, the projects moved onto it, the fields put in it, the fields made required in it, the fields taken
   * out of the scheme it was cloned from (scheme id -> field ids), and every step done, in order.
   */
  fieldSchemes: Record<string, LedgerFieldScheme>;
  /** Project ids each scheme was assigned to, written after the PUT succeeded. */
  assignments: { itss: string[]; workflowScheme: string[]; fieldConfigScheme: string[] };
  filters: Record<string, string>;
  boards: Record<string, string>;
  requestTypes: Record<string, { serviceDeskId: string; id: string }>;
  issues: string[];
  /** Issue summary -> key, so a rerun creates only the issues a bulk create refused. */
  issuesBySummary: Record<string, string>;
  /** Automation rules made through the public Automation REST API (step 10, optional): rule name -> uuid. */
  automationRules: Record<string, { uuid: string; cloudId: string; projectId: string }>;
  notes: string[];
};
export type LedgerFieldScheme = {
  id: string;
  name: string;
  clonedFrom: string;
  projects: string[];
  fields: string[];
  required: string[];
  prunedFrom: Record<string, string[]>;
  steps: string[];
};

export function emptyLedger(base: string): Ledger {
  return {
    siteBaseUrl: base,
    createdAt: new Date().toISOString(),
    fields: {},
    projects: {},
    roles: {},
    associations: {},
    screens: {},
    screenSchemes: {},
    issueTypeScreenSchemes: {},
    workflows: {},
    workflowSchemes: {},
    fieldConfigs: {},
    fieldConfigSchemes: {},
    fieldSchemes: {},
    assignments: { itss: [], workflowScheme: [], fieldConfigScheme: [] },
    filters: {},
    boards: {},
    requestTypes: {},
    issues: [],
    issuesBySummary: {},
    automationRules: {},
    notes: [],
  };
}

/** A ledger written by an earlier version of this script gets the keys it lacks. */
export function ledgerWithDefaults(raw: unknown, base: string): Ledger {
  const r = asObj(raw);
  const fresh = emptyLedger(base);
  const out: Ledger = { ...fresh, ...(r as Partial<Ledger>) };
  out.assignments = { ...fresh.assignments, ...asObj(r['assignments']) } as Ledger['assignments'];
  return out;
}

export class HttpError extends Error {
  status: number;
  body: string;
  constructor(method: string, path: string, status: number, body: string) {
    super(`${method} ${path} -> ${status}: ${body.slice(0, 400)}`);
    this.name = 'HttpError';
    this.status = status;
    this.body = body;
  }
}

type CallOpts = { experimental?: boolean; okStatuses?: number[] };
type CallResult<T> = { status: number; json: T | null; text: string };

function makeApi(base: string, auth: string) {
  let calls = 0;
  async function call<T = unknown>(method: string, path: string, body?: unknown, opts: CallOpts = {}): Promise<CallResult<T>> {
    calls += 1;
    const headers: Record<string, string> = { Authorization: auth, Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    // Experimental endpoints (field schemes, JSM request type create) refuse without the opt-in header.
    if (opts.experimental) headers['X-ExperimentalApi'] = 'opt-in';
    for (let attempt = 0; ; attempt++) {
      // An absolute URL is only ever api.atlassian.com's Automation API (step 10); every other path is on the site.
      const url = path.startsWith('https://api.atlassian.com/') ? path : base + path;
      const res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
      const text = await res.text();
      if (res.status === 429 || (res.status >= 500 && attempt < 3)) {
        const ra = Number(res.headers.get('retry-after'));
        await new Promise((r) => setTimeout(r, (Number.isFinite(ra) && ra > 0 ? Math.min(ra, 60) : 2 ** attempt) * 1000));
        continue;
      }
      let json: T | null = null;
      try {
        json = text ? (JSON.parse(text) as T) : null;
      } catch {
        json = null;
      }
      const ok = opts.okStatuses ? opts.okStatuses.includes(res.status) : res.status >= 200 && res.status < 300;
      if (!ok) throw new HttpError(method, path, res.status, text);
      return { status: res.status, json, text };
    }
  }
  return { base, call, calls: () => calls };
}
type Api = ReturnType<typeof makeApi>;

function loadLedger(base: string): Ledger {
  if (!existsSync(LEDGER)) return emptyLedger(base);
  const l = ledgerWithDefaults(JSON.parse(readFileSync(LEDGER, 'utf8')), base);
  if (l.siteBaseUrl !== base) throw new Error(`ledger is for ${l.siteBaseUrl}, not ${base}`);
  return l;
}
function saveLedger(l: Ledger): void {
  // scripts/out/ may not exist on a fresh checkout; writeFileSync does not create directories.
  mkdirSync(dirname(LEDGER), { recursive: true });
  writeFileSync(LEDGER, JSON.stringify(l, null, 2) + '\n');
}
const log = (s: string) => process.stdout.write(s + '\n');

// ---------------------------------------------------------------------------------------------------------------
// The demo set.

const T = 'com.atlassian.jira.plugin.system.customfieldtypes';
export const FIELDS = [
  {
    key: 'severity',
    name: 'Severity',
    type: `${T}:select`,
    searcher: `${T}:multiselectsearcher`,
    description: 'How badly the incident hurts the business: S1 is an outage, S4 a cosmetic defect.',
    options: ['S1 Critical', 'S2 High', 'S3 Medium', 'S4 Low'],
  },
  { key: 'impact', name: 'Customer impact', type: `${T}:select`, searcher: `${T}:multiselectsearcher`, description: 'How many customers notice.', options: ['None', 'Some customers', 'Most customers', 'All customers'] },
  { key: 'service', name: 'Affected service', type: `${T}:textfield`, searcher: `${T}:textsearcher`, description: 'The service or system the incident touches.', options: [] },
  { key: 'effort', name: 'Effort points', type: `${T}:float`, searcher: `${T}:exactnumber`, description: 'Relative effort agreed in planning.', options: [] },
  { key: 'release', name: 'Target release date', type: `${T}:datepicker`, searcher: `${T}:daterange`, description: 'The release the fix is planned for.', options: [] },
  { key: 'rootcause', name: 'Root cause', type: `${T}:textfield`, searcher: `${T}:textsearcher`, description: 'Filled in at the post-incident review.', options: [] },
] as const;

export const PROJECTS = [
  { key: 'APPS', name: 'Quillbrook Apps', typeKey: 'software', template: 'com.pyxis.greenhopper.jira:gh-simplified-kanban-classic', description: 'The customer-facing web and mobile apps.' },
  { key: 'PAPI', name: 'Platform API', typeKey: 'software', template: 'com.pyxis.greenhopper.jira:gh-simplified-scrum-classic', description: 'The public API and the integrations platform.' },
  { key: 'PDASH', name: 'Partner Dashboards', typeKey: 'business', template: 'com.atlassian.jira-core-project-templates:jira-core-simplified-project-management', description: 'Reporting work for channel partners.' },
  { key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', template: 'com.atlassian.servicedesk:company-managed-general-service-project', description: 'Internal IT support for Quillbrook staff.' },
] as const;

// Since 1 Jan 2026 a custom field made through the API is in no project: a field in no project's field scheme is
// invisible to JQL and cannot be set on tickets. These are the projects each field is put into. The release date
// also goes to PAPI because the "Next release plan" filter is shared with PAPI and its JQL has no project clause.
export const FIELD_PROJECTS: Readonly<Record<string, readonly string[]>> = {
  severity: ['APPS', 'ITS'],
  impact: ['APPS', 'ITS'],
  service: ['APPS', 'ITS'],
  effort: ['APPS', 'ITS'],
  release: ['APPS', 'ITS', 'PAPI'],
  rootcause: ['APPS', 'ITS'],
};
/** The field keys that go into a project, in FIELDS order. */
export const fieldsForProject = (projectKey: string): string[] => FIELDS.map((f) => f.key).filter((k) => (FIELD_PROJECTS[k] ?? []).includes(projectKey));
/** The projects that get at least one field, in PROJECTS order. */
export const projectsWithFields = (): string[] => PROJECTS.map((p) => p.key).filter((k) => fieldsForProject(k).length > 0);

// The admin who seeds the IT desk must be an agent on it to create its tickets; the first role that exists is used.
export const ITS_ROLE_NAMES: readonly string[] = ['Service Desk Team', 'Administrators'];

const SCREEN = { key: 'incident', name: 'Quillbrook incident screen', description: 'Create, edit and view screen for incidents and bugs in Apps and the IT desk.' };
const SCREEN_FIELDS: readonly string[] = ['summary', 'issuetype', 'description', 'assignee', 'priority', 'labels', 'severity', 'impact', 'service'];
const SCREEN_SCHEME = { name: 'Quillbrook incident screen scheme', description: 'Every operation uses the incident screen.' };
const ITSS = { name: 'Quillbrook incident issue type screen scheme', description: 'Incident screen for every work type.' };
const ITSS_PROJECTS: readonly string[] = ['APPS', 'ITS'];

const WORKFLOW = { name: 'Quillbrook incident workflow', description: 'To Do, In Progress, Done; Severity is required to start work and cleared on reopen.' };
const WORKFLOW_SCHEME = { name: 'Quillbrook incident workflow scheme', description: 'The incident workflow for every work type.' };
const WORKFLOW_PROJECTS: readonly string[] = ['APPS', 'ITS'];

const FIELD_CONFIG = { name: 'Quillbrook incident field configuration', description: 'Severity is required.' };
const FIELD_CONFIG_SCHEME = { name: 'Quillbrook incident field configuration scheme', description: 'The incident field configuration for every work type.' };
const FIELD_CONFIG_PROJECTS: readonly string[] = ['APPS'];
// On a field-schemes site the requirement lives in a field scheme. APPS shares the default scheme with PAPI and PDASH,
// so it gets its own: a clone of its current scheme, with Severity required there only.
export const FIELD_SCHEME = { key: 'apps', name: 'Quillbrook Apps field scheme', description: 'Apps project fields; Severity is required here', projects: FIELD_CONFIG_PROJECTS, required: ['severity'] } as const;

// JQL is written after the field ids are known: {cf:severity} becomes cf[NNNNN].
const FILTERS = [
  {
    key: 'open-s1',
    name: 'Open S1 incidents',
    description: 'Critical incidents not yet done, newest first.',
    jql: 'project in (APPS, ITS) AND Severity = "S1 Critical" AND statusCategory != Done ORDER BY created DESC',
    share: ['APPS', 'ITS'],
  },
  {
    key: 'impact-review',
    name: 'Severity by customer impact',
    description: 'Everything with a severity, worst customer impact first.',
    jql: '{cf:severity} is not EMPTY AND "Customer impact" in ("Most customers", "All customers") ORDER BY Severity ASC, created DESC',
    share: ['APPS'],
  },
  { key: 'apps-backlog', name: 'Apps backlog', description: 'All Apps work, ranked.', jql: 'project = APPS ORDER BY Rank ASC', share: ['APPS'] },
  { key: 'severity-mentions', name: 'Tickets that mention severity', description: 'Summaries that use the word, not the field.', jql: 'summary ~ "severity" ORDER BY created DESC', share: [] },
  {
    key: 'release-plan',
    name: 'Next release plan',
    description: 'Work with a target release date in the next month.',
    jql: '"Target release date" <= endOfMonth(1) AND statusCategory != Done ORDER BY "Target release date" ASC',
    share: ['PAPI'],
  },
] as const;

const BOARDS = [
  { key: 'incident-board', name: 'Quillbrook incident board', type: 'kanban' as const, filterKey: 'open-s1', project: 'APPS' },
  { key: 'papi-board', name: 'Platform API board', type: 'scrum' as const, filterKey: 'release-plan', project: 'PAPI' },
];

const REQUEST_TYPE = { name: 'Report an incident', description: 'Something is broken or down for you or your team.' };

// Step 10 (optional, never blocks the run): one automation rule in APPS through the public Automation REST API
// (api.atlassian.com/automation/public/jira/{cloudId}/rest/v1, API token basic auth). The component type strings and
// value shapes are those of a rule export: the API docs say to export a rule to learn them.
export const AUTOMATION_RULE = {
  name: 'Escalate S1 incidents',
  description: 'When the Severity of an Apps ticket changes to S1 Critical, say so in a comment.',
  project: 'APPS',
  conditionJql: 'Severity = "S1 Critical"',
  comment: 'Severity is now {{issue.Severity}}',
} as const;
const AUTOMATION_OUT = join(here, 'out', 'automation-rule.json');

/** POST /rest/v1/rule body for the S1 rule: trigger on a Severity change in one project, JQL condition, comment action. */
export function automationRuleBody(cloudId: string, projectId: string, severityFieldId: string, accountId: string): Obj {
  const ari = `ari:cloud:jira:${cloudId}:project/${projectId}`;
  return {
    rule: {
      name: AUTOMATION_RULE.name,
      description: AUTOMATION_RULE.description,
      state: 'ENABLED',
      authorAccountId: accountId,
      actor: { type: 'ACCOUNT_ID', actor: accountId },
      canOtherRuleTrigger: false,
      notifyOnError: 'FIRSTERROR',
      writeAccessType: 'UNRESTRICTED',
      collaborators: [],
      labels: [],
      ruleScopeARIs: [ari],
      trigger: {
        component: 'TRIGGER',
        type: 'jira.issue.field.changed',
        schemaVersion: 2,
        value: { eventFilters: [ari], changeType: 'ANY_CHANGE', fields: [{ value: severityFieldId, type: 'field' }], actions: [] },
        conditions: [],
      },
      components: [
        { component: 'CONDITION', type: 'jira.jql.condition', schemaVersion: 1, value: AUTOMATION_RULE.conditionJql, conditions: [], children: [] },
        {
          component: 'ACTION',
          type: 'jira.issue.comment',
          schemaVersion: 2,
          value: { comment: AUTOMATION_RULE.comment, publicComment: false, commentVisibility: null, sendNotifications: false, addCommentOnce: false },
          conditions: [],
          children: [],
        },
      ],
    },
  };
}

const ISSUES: { project: string; summary: string; severity: string | null; impact: string | null; service: string | null }[] = [
  { project: 'APPS', summary: 'Checkout page times out for cards issued in Germany', severity: 'S1 Critical', impact: 'Most customers', service: 'Checkout' },
  { project: 'APPS', summary: 'Password reset email arrives twice', severity: 'S3 Medium', impact: 'Some customers', service: 'Accounts' },
  { project: 'APPS', summary: 'Order history shows wrong currency symbol for AUD', severity: 'S3 Medium', impact: 'Some customers', service: 'Orders' },
  { project: 'APPS', summary: 'Mobile app crashes when opening a saved address', severity: 'S2 High', impact: 'Most customers', service: 'Mobile app' },
  { project: 'APPS', summary: 'Search returns no results for hyphenated product names', severity: 'S2 High', impact: 'Some customers', service: 'Search' },
  { project: 'APPS', summary: 'Promo banner overlaps the cart icon on small screens', severity: 'S4 Low', impact: 'None', service: 'Storefront' },
  { project: 'APPS', summary: 'Gift card balance not applied at checkout', severity: 'S1 Critical', impact: 'Some customers', service: 'Checkout' },
  { project: 'APPS', summary: 'Wishlist sharing link expires after one hour', severity: 'S3 Medium', impact: 'Some customers', service: 'Storefront' },
  { project: 'APPS', summary: 'Severity labels in the admin console are misaligned', severity: 'S4 Low', impact: 'None', service: 'Admin console' },
  { project: 'APPS', summary: 'Returns portal rejects valid order numbers', severity: 'S2 High', impact: 'Some customers', service: 'Returns' },
  { project: 'APPS', summary: 'Invoice PDF missing company ABN', severity: 'S3 Medium', impact: 'Some customers', service: 'Invoicing' },
  { project: 'APPS', summary: 'Login with Apple fails on iOS 19 beta', severity: 'S3 Medium', impact: 'Some customers', service: 'Accounts' },
  { project: 'ITS', summary: 'Sydney office Wi-Fi drops every afternoon', severity: 'S2 High', impact: 'Most customers', service: 'Office network' },
  { project: 'ITS', summary: 'Laptop for new starter in Berlin not provisioned', severity: 'S3 Medium', impact: 'Some customers', service: 'Device provisioning' },
  { project: 'ITS', summary: 'Okta MFA push not arriving on Android', severity: 'S1 Critical', impact: 'All customers', service: 'Identity' },
  { project: 'ITS', summary: 'Shared printer on level 3 offline', severity: 'S4 Low', impact: 'Some customers', service: 'Printing' },
  { project: 'ITS', summary: 'Zoom rooms show wrong calendar', severity: 'S3 Medium', impact: 'Some customers', service: 'Meeting rooms' },
  { project: 'ITS', summary: 'VPN certificate expiring next week', severity: 'S2 High', impact: 'All customers', service: 'VPN' },
  { project: 'ITS', summary: 'Payroll export folder permissions wrong', severity: 'S2 High', impact: 'Some customers', service: 'File shares' },
  { project: 'ITS', summary: 'Request for a second monitor', severity: null, impact: null, service: null },
  { project: 'PAPI', summary: 'Rate limit headers missing on 429 responses', severity: null, impact: null, service: null },
  { project: 'PAPI', summary: 'Webhook retries stop after one attempt', severity: null, impact: null, service: null },
  { project: 'PDASH', summary: 'Quarterly partner report template', severity: null, impact: null, service: null },
];

// ---------------------------------------------------------------------------------------------------------------
// Pure helpers (tested in test/seed-demo.test.ts).

type Obj = Record<string, unknown>;
const asObj = (x: unknown): Obj => (x !== null && typeof x === 'object' && !Array.isArray(x) ? (x as Obj) : {});
const idStr = (x: unknown): string => String(asObj(x)['id'] ?? '');
const fail = (msg: string): never => {
  throw new Error(msg);
};

/** True when this module is the script node was started with (handles Windows drive letters and backslashes). */
export function isDirectRun(importMetaUrl: string, argv1: string | undefined): boolean {
  if (argv1 === undefined) return false;
  try {
    return importMetaUrl === pathToFileURL(resolve(argv1)).href;
  } catch {
    return false;
  }
}

/** The id of the custom field in a /field/search page whose name equals `name` ignoring case, or null. */
export function matchFieldByName(searchJson: unknown, name: string): { id: string; name: string } | null {
  const want = name.trim().toLowerCase();
  for (const v of (asObj(searchJson)['values'] as unknown[] | undefined) ?? []) {
    const f = asObj(v);
    const n = String(f['name'] ?? '');
    if (n.trim().toLowerCase() === want && typeof f['id'] === 'string') return { id: f['id'], name: n };
  }
  return null;
}

/** GET /config/fieldschemes/projects answers {values: [{projectId, schemeId}]}; the scheme of `projectId`, or null. */
export function fieldSchemeIdOf(json: unknown, projectId: string): string | null {
  for (const v of (asObj(json)['values'] as unknown[] | undefined) ?? []) {
    const x = asObj(v);
    if (String(x['projectId']) === String(projectId) && x['schemeId'] !== undefined && x['schemeId'] !== null) return String(x['schemeId']);
  }
  return null;
}

/** PUT /config/fieldschemes/fields body: {customfield_N: [{schemeIds: [n]}]}. */
export function fieldSchemeBody(fieldIds: readonly string[], schemeId: string): Record<string, { schemeIds: number[] }[]> {
  if (fieldIds.length > 100) throw new RangeError('at most 100 fields per field-scheme association');
  return Object.fromEntries(fieldIds.map((f) => [f, [{ schemeIds: [Number(schemeId)] }]]));
}

/** PUT /field/association body: project identifiers are numbers, fields customfield_N. */
export function legacyAssociationBody(projectId: string, fieldIds: readonly string[]): { associationContexts: { identifier: number; type: 'PROJECT_ID' }[]; fields: { identifier: string; type: 'FIELD_ID' }[] } {
  if (fieldIds.length > 50) throw new RangeError('at most 50 fields per association');
  return { associationContexts: [{ identifier: Number(projectId), type: 'PROJECT_ID' }], fields: fieldIds.map((id) => ({ identifier: id, type: 'FIELD_ID' })) };
}

/** PUT /config/fieldschemes/projects body (OpenAPI FieldSchemeToProjectsRequest): {"<schemeId>": {projectIds: [n]}}. */
export function fieldSchemeProjectsBody(schemeId: string, projectIds: readonly string[]): Record<string, { projectIds: number[] }> {
  return { [String(Number(schemeId))]: { projectIds: projectIds.map(Number) } };
}

/** PUT /config/fieldschemes/fields/parameters body (UpdateFieldSchemeParametersRequest): the fields required in one scheme. */
export function fieldSchemeRequiredBody(fieldIds: readonly string[], schemeId: string): Record<string, { schemeIds: number[]; parameters: { isRequired: boolean } }[]> {
  return Object.fromEntries(fieldIds.map((f) => [f, [{ schemeIds: [Number(schemeId)], parameters: { isRequired: true } }]]));
}

/** DELETE /config/fieldschemes/fields body (RemoveFieldAssociationsRequestItem): {customfield_N: {schemeIds: [n]}}. */
export function fieldSchemeRemoveBody(fieldIds: readonly string[], schemeId: string): Record<string, { schemeIds: number[] }> {
  return Object.fromEntries(fieldIds.map((f) => [f, { schemeIds: [Number(schemeId)] }]));
}

/**
 * The field-scheme writes answer 200 or 207 with {results: [{..., success}]}: a 207 is a partial failure that the HTTP
 * status alone hides. The failed results, as JSON text (empty when all succeeded, or for a 204 with no body).
 */
export function failedResults(json: unknown): string[] {
  const res = asObj(json)['results'];
  if (!Array.isArray(res)) return [];
  return res.filter((r) => asObj(r)['success'] !== true).map((r) => JSON.stringify(r));
}

/**
 * The seeded fields to take out of the scheme a project was cloned off: those that none of our projects still on that
 * scheme needs (FIELD_PROJECTS). `stillOn` are the project keys still using it; `fieldIds` maps field key -> id.
 */
export function fieldsToPrune(fieldIds: Readonly<Record<string, string>>, stillOn: readonly string[]): string[] {
  const keep = new Set(stillOn.flatMap((p) => fieldsForProject(p)));
  return FIELDS.map((f) => f.key)
    .filter((k) => !keep.has(k) && fieldIds[k] !== undefined)
    .map((k) => fieldIds[k]!);
}

/**
 * POST /issue/bulk answers {issues: [{id, key}], errors: [{failedElementNumber, elementErrors, status}]}: issues[] holds
 * the created ones in request order, without the failed ones. The key of each sent element (null when it failed) and
 * the failures with their messages.
 */
export function bulkOutcome(sent: number, json: unknown): { keys: (string | null)[]; errors: { index: number; message: string }[] } {
  const o = asObj(json);
  const created = ((o['issues'] as unknown[] | undefined) ?? []).map((c) => String(asObj(c)['key'] ?? ''));
  const errors = ((o['errors'] as unknown[] | undefined) ?? []).map((e) => {
    const x = asObj(e);
    const ee = asObj(x['elementErrors']);
    const msgs = [...((ee['errorMessages'] as unknown[] | undefined) ?? []).map(String), ...Object.entries(asObj(ee['errors'])).map(([k, v]) => `${k}: ${String(v)}`)];
    return { index: Number(x['failedElementNumber']), message: msgs.join('; ') || JSON.stringify(x) };
  });
  const failed = new Set(errors.map((e) => e.index));
  if (created.length + failed.size !== sent) throw new Error(`issue bulk create: ${created.length} created + ${failed.size} failed for ${sent} sent`);
  let next = 0;
  const keys = Array.from({ length: sent }, (_, i) => (failed.has(i) ? null : created[next++] ?? null));
  return { keys, errors };
}

/** GET /project/{id}/role answers {name: ".../role/<roleId>"}; the first of `names` that exists, with its id. */
export function roleIdFrom(json: unknown, names: readonly string[]): { name: string; id: string } | null {
  const o = asObj(json);
  for (const name of names) {
    const url = o[name];
    const m = typeof url === 'string' ? /\/role\/(\d+)\/?$/.exec(url) : null;
    if (m?.[1]) return { name, id: m[1] };
  }
  return null;
}

const addUnique = (list: string[], ...items: string[]): void => {
  for (const i of items) if (!list.includes(i)) list.push(i);
};

// ---------------------------------------------------------------------------------------------------------------

async function myself(api: Api): Promise<{ accountId: string; displayName: string }> {
  const r = await api.call<Obj>('GET', '/rest/api/3/myself');
  return { accountId: String(r.json?.['accountId'] ?? ''), displayName: String(r.json?.['displayName'] ?? '') };
}

async function apply(api: Api): Promise<void> {
  const { call, base } = api;
  const l = loadLedger(base);
  const me = await myself(api);
  log(`seeding as ${me.displayName} on ${base}`);

  // 1. Fields and options. The filters use the fields by NAME, so a second field with the same name would make the
  //    JQL ambiguous: a same-named field that this script did not make stops the run.
  for (const f of FIELDS) {
    if (l.fields[f.key]) continue;
    const search = await call<Obj>('GET', `/rest/api/3/field/search?query=${encodeURIComponent(f.name)}&type=custom&maxResults=50`);
    const existing = matchFieldByName(search.json, f.name);
    if (existing) {
      fail(
        `a custom field named "${existing.name}" already exists (${existing.id}) and this script did not create it. ` +
          `Delete or rename it, or run --teardown first if it is left over from an earlier ledger, then run --apply again.`,
      );
    }
    const r = await call<Obj>('POST', '/rest/api/3/field', { name: f.name, description: f.description, type: f.type, searcherKey: f.searcher });
    const id = idStr(r.json);
    l.fields[f.key] = { id, contextId: null };
    saveLedger(l);
    log(`field ${f.name} = ${id}`);
  }
  for (const f of FIELDS) {
    const rec = l.fields[f.key]!;
    if (f.options.length === 0 || rec.contextId) continue;
    const ctx = await call<{ values?: Obj[] }>('GET', `/rest/api/3/field/${rec.id}/context?maxResults=50`);
    const ctxId = idStr(ctx.json?.values?.[0]);
    if (!ctxId) fail(`no context for ${f.name}`);
    await call('POST', `/rest/api/3/field/${rec.id}/context/${ctxId}/option`, { options: f.options.map((value) => ({ value, disabled: false })) });
    rec.contextId = ctxId;
    saveLedger(l);
    log(`options for ${f.name}: ${f.options.join(', ')}`);
  }

  // 2. Projects.
  for (const p of PROJECTS) {
    if (l.projects[p.key]) continue;
    const r = await call<Obj>('POST', '/rest/api/3/project', {
      key: p.key,
      name: p.name,
      description: p.description,
      projectTypeKey: p.typeKey,
      projectTemplateKey: p.template,
      leadAccountId: me.accountId,
      assigneeType: 'UNASSIGNED',
    });
    l.projects[p.key] = { id: idStr(r.json), key: p.key };
    saveLedger(l);
    log(`project ${p.key} = ${l.projects[p.key]!.id}`);
  }
  const pid = (key: string): string => l.projects[key]?.id ?? fail(`project ${key} not in ledger`);
  const fid = (key: string): string => l.fields[key]?.id ?? fail(`field ${key} not in ledger`);
  const isCustom = (k: string): boolean => (FIELDS as readonly { key: string }[]).some((x) => x.key === k);
  const is4xx = (e: unknown): e is HttpError => e instanceof HttpError && e.status >= 400 && e.status < 500;

  // 2b. The admin joins the IT desk's agent role, so creating ITS tickets as the admin is not refused (403).
  if (!l.roles['ITS']) {
    const roles = await call<Obj>('GET', `/rest/api/3/project/${pid('ITS')}/role`);
    const role = roleIdFrom(roles.json, ITS_ROLE_NAMES) ?? fail(`ITS has none of the roles ${ITS_ROLE_NAMES.join(', ')}`);
    // 400 "already a member" is fine; any other 400 is not.
    const r = await call('POST', `/rest/api/3/project/${pid('ITS')}/role/${role.id}`, { user: [me.accountId] }, { okStatuses: [200, 400] });
    if (r.status === 400 && !/already/i.test(r.text)) throw new HttpError('POST', `/rest/api/3/project/${pid('ITS')}/role/${role.id}`, 400, r.text);
    // The ledger goes into the public repo, so the admin's account id is not written to it.
    l.roles['ITS'] = { roleId: role.id, roleName: role.name, accountId: '<account id>' };
    saveLedger(l);
    log(`${me.displayName} added to ITS role "${role.name}" (${role.id})${r.status === 400 ? ' (already a member)' : ''}`);
  }

  // 2c. Field-project association: a field-schemes site takes the field scheme
  //     write; a site where /config/fieldschemes answers 404/400/405, or refuses the write, takes PUT /field/association.
  //     Run on every --apply: both PUTs are idempotent.
  for (const projectKey of projectsWithFields()) {
    const keys = fieldsForProject(projectKey);
    const ids = keys.map(fid);
    const projectId = pid(projectKey);
    let schemeId: string | null = null;
    try {
      const r = await call<Obj>('GET', `/rest/api/3/config/fieldschemes/projects?projectId=${projectId}`, undefined, { experimental: true });
      schemeId = fieldSchemeIdOf(r.json, projectId);
    } catch (e) {
      if (!is4xx(e)) throw e;
    }
    let route = '';
    if (schemeId !== null) {
      try {
        const r = await call('PUT', '/rest/api/3/config/fieldschemes/fields', fieldSchemeBody(ids, schemeId), { experimental: true });
        const bad = failedResults(r.json);
        if (bad.length) fail(`field scheme ${schemeId} refused fields for ${projectKey}: ${bad.join(', ').slice(0, 600)}`);
        route = `field scheme ${schemeId} (HTTP ${r.status})`;
      } catch (e) {
        if (!is4xx(e)) throw e;
        log(`field scheme write for ${projectKey} refused (HTTP ${e.status}); falling back to /field/association`);
      }
    }
    if (route === '') {
      const r = await call('PUT', '/rest/api/3/field/association', legacyAssociationBody(projectId, ids));
      route = `/field/association (HTTP ${r.status})`;
    }
    for (const k of keys) addUnique((l.associations[k] ??= []), projectId);
    saveLedger(l);
    log(`fields ${keys.join(', ')} associated with ${projectKey} through ${route}`);
  }

  // 3. Screen, screen scheme, issue type screen scheme, assignment.
  if (!l.screens[SCREEN.key]) {
    const s = await call<Obj>('POST', '/rest/api/3/screens', { name: SCREEN.name, description: SCREEN.description });
    const sid = idStr(s.json);
    const tabs = await call<Obj[]>('GET', `/rest/api/3/screens/${sid}/tabs`);
    const tabId = idStr(tabs.json?.[0]);
    for (const f of SCREEN_FIELDS) {
      const fieldId = isCustom(f) ? fid(f) : f;
      await call('POST', `/rest/api/3/screens/${sid}/tabs/${tabId}/fields`, { fieldId }, { okStatuses: [200, 201, 400] });
    }
    l.screens[SCREEN.key] = { id: sid, tabId };
    saveLedger(l);
    log(`screen ${SCREEN.name} = ${sid}`);
  }
  if (!l.screenSchemes[SCREEN_SCHEME.name]) {
    const r = await call<Obj>('POST', '/rest/api/3/screenscheme', {
      name: SCREEN_SCHEME.name,
      description: SCREEN_SCHEME.description,
      screens: { default: Number(l.screens[SCREEN.key]!.id) },
    });
    l.screenSchemes[SCREEN_SCHEME.name] = idStr(r.json);
    saveLedger(l);
    log(`screen scheme = ${l.screenSchemes[SCREEN_SCHEME.name]}`);
  }
  if (!l.issueTypeScreenSchemes[ITSS.name]) {
    const r = await call<Obj>('POST', '/rest/api/3/issuetypescreenscheme', {
      name: ITSS.name,
      description: ITSS.description,
      issueTypeMappings: [{ issueTypeId: 'default', screenSchemeId: l.screenSchemes[SCREEN_SCHEME.name] }],
    });
    l.issueTypeScreenSchemes[ITSS.name] = idStr(r.json);
    saveLedger(l);
    log(`issue type screen scheme = ${l.issueTypeScreenSchemes[ITSS.name]}`);
  }
  // Assignments run on every --apply (idempotent) so one that failed is not skipped on the rerun.
  for (const p of ITSS_PROJECTS) {
    await call('PUT', '/rest/api/3/issuetypescreenscheme/project', { issueTypeScreenSchemeId: l.issueTypeScreenSchemes[ITSS.name], projectId: pid(p) });
    addUnique(l.assignments.itss, pid(p));
    saveLedger(l);
    log(`issue type screen scheme assigned to ${p}`);
  }

  // 4. Workflow (bulk create API), scheme, assignment.
  if (!l.workflows[WORKFLOW.name]) {
    const statuses = await call<{ values?: Obj[] }>('GET', '/rest/api/3/statuses/search?maxResults=200');
    const byName = new Map((statuses.json?.values ?? []).map((s) => [String(s['name']).toLowerCase(), s]));
    const need = ['to do', 'in progress', 'done'].map((n) => byName.get(n) ?? fail(`status ${n} not found`));
    const sref = (i: number) => String(need[i]!['id']);
    const screenId = l.screens[SCREEN.key]!.id;
    const body = {
      scope: { type: 'GLOBAL' },
      statuses: need.map((s) => ({ id: String(s['id']), name: String(s['name']), statusCategory: String(s['statusCategory']), statusReference: String(s['id']) })),
      workflows: [
        {
          name: WORKFLOW.name,
          description: WORKFLOW.description,
          startPointLayout: { x: -100, y: -100 },
          statuses: need.map((s, i) => ({ statusReference: String(s['id']), properties: {}, layout: { x: 200 * i, y: 0 } })),
          transitions: [
            { id: '1', name: 'Create', type: 'INITIAL', toStatusReference: sref(0), links: [], properties: {}, validators: [], actions: [], triggers: [] },
            {
              id: '21',
              name: 'Start work',
              type: 'DIRECTED',
              toStatusReference: sref(1),
              links: [{ fromStatusReference: sref(0), fromPort: 0, toPort: 1 }],
              properties: {},
              transitionScreen: { ruleKey: 'system:transition-screen', parameters: { screenId } },
              validators: [
                {
                  ruleKey: 'system:validate-field-value',
                  parameters: { ruleType: 'fieldRequired', fieldsRequired: fid('severity'), ignoreContext: 'true', errorMessage: 'Set the Severity before starting work.' },
                },
              ],
              actions: [],
              triggers: [],
            },
            {
              id: '31',
              name: 'Resolve',
              type: 'DIRECTED',
              toStatusReference: sref(2),
              links: [{ fromStatusReference: sref(1), fromPort: 0, toPort: 1 }],
              properties: {},
              validators: [
                {
                  ruleKey: 'system:validate-field-value',
                  parameters: { ruleType: 'fieldRequired', fieldsRequired: fid('impact'), ignoreContext: 'true', errorMessage: 'Record the Customer impact before resolving.' },
                },
              ],
              actions: [],
              triggers: [],
            },
            {
              id: '41',
              name: 'Reopen',
              type: 'DIRECTED',
              toStatusReference: sref(0),
              links: [{ fromStatusReference: sref(2), fromPort: 0, toPort: 1 }],
              properties: {},
              validators: [],
              actions: [{ ruleKey: 'system:update-field', parameters: { field: fid('severity'), value: '', mode: 'replace' } }],
              triggers: [],
            },
          ],
        },
      ],
    };
    const v = await call<Obj>('POST', '/rest/api/3/workflows/create/validation', { payload: body, validationOptions: { levels: ['ERROR'] } });
    const errors = (asObj(v.json)['errors'] as unknown[] | undefined) ?? [];
    if (errors.length > 0) fail(`workflow validation: ${JSON.stringify(errors).slice(0, 800)}`);
    const r = await call<Obj>('POST', '/rest/api/3/workflows/create', body);
    const created = ((asObj(r.json)['workflows'] as Obj[] | undefined) ?? []).find((w) => w['name'] === WORKFLOW.name);
    l.workflows[WORKFLOW.name] = idStr(created);
    saveLedger(l);
    log(`workflow ${WORKFLOW.name} = ${l.workflows[WORKFLOW.name]}`);
  }
  if (!l.workflowSchemes[WORKFLOW_SCHEME.name]) {
    const r = await call<Obj>('POST', '/rest/api/3/workflowscheme', {
      name: WORKFLOW_SCHEME.name,
      description: WORKFLOW_SCHEME.description,
      defaultWorkflow: WORKFLOW.name,
      issueTypeMappings: {},
    });
    l.workflowSchemes[WORKFLOW_SCHEME.name] = idStr(r.json);
    saveLedger(l);
    log(`workflow scheme = ${l.workflowSchemes[WORKFLOW_SCHEME.name]}`);
  }
  for (const p of WORKFLOW_PROJECTS) {
    await call('PUT', '/rest/api/3/workflowscheme/project', { workflowSchemeId: l.workflowSchemes[WORKFLOW_SCHEME.name], projectId: pid(p) });
    addUnique(l.assignments.workflowScheme, pid(p));
    saveLedger(l);
    log(`workflow scheme assigned to ${p}`);
  }

  // 5. Severity required in APPS only. A field-schemes site (GET /config/fieldschemes/projects names APPS's scheme, or
  //    the ledger already holds our clone) takes the field-scheme path; any other site the legacy field configuration.
  let appsScheme: string | null = null;
  try {
    const r = await call<Obj>('GET', `/rest/api/3/config/fieldschemes/projects?projectId=${pid('APPS')}`, undefined, { experimental: true });
    appsScheme = fieldSchemeIdOf(r.json, pid('APPS'));
  } catch (e) {
    if (!is4xx(e)) throw e;
  }
  if (appsScheme !== null || l.fieldSchemes[FIELD_SCHEME.key]) {
    log(`step 5: field-schemes site (APPS is on field scheme ${appsScheme ?? '?'}): APPS gets its own field scheme`);
    await applyFieldScheme(api, l, appsScheme, pid, fid);
  } else {
    log('step 5: no field schemes on this site: legacy field configuration');
    await applyFieldConfiguration(api, l, pid, fid);
  }

  // 6. Filters.
  const cfNum = (key: string) => fid(key).replace('customfield_', '');
  for (const f of FILTERS) {
    if (l.filters[f.key]) continue;
    const jql = f.jql.replace(/\{cf:(\w+)\}/g, (_, k: string) => `cf[${cfNum(k)}]`);
    const r = await call<Obj>('POST', '/rest/api/3/filter', {
      name: f.name,
      description: f.description,
      jql,
      favourite: true,
      sharePermissions: f.share.map((k) => ({ type: 'project', project: { id: pid(k) } })),
    });
    l.filters[f.key] = idStr(r.json);
    saveLedger(l);
    log(`filter ${f.name} = ${l.filters[f.key]}: ${jql}`);
  }

  // 7. Boards.
  for (const b of BOARDS) {
    if (l.boards[b.key]) continue;
    const r = await call<Obj>('POST', '/rest/agile/1.0/board', {
      name: b.name,
      type: b.type,
      filterId: Number(l.filters[b.filterKey]),
      location: { type: 'project', projectKeyOrId: pid(b.project) },
    });
    l.boards[b.key] = idStr(r.json);
    saveLedger(l);
    log(`board ${b.name} = ${l.boards[b.key]}`);
  }

  // 8. Request type on the IT desk (experimental endpoint: the opt-in header is required).
  if (!l.requestTypes[REQUEST_TYPE.name]) {
    const desks = await call<{ values?: Obj[] }>('GET', '/rest/servicedeskapi/servicedesk?limit=50');
    const desk = (desks.json?.values ?? []).find((d) => String(d['projectId']) === pid('ITS'));
    if (!desk) {
      l.notes.push('request type: the ITS service desk was not listed; create "Report an incident" by hand');
    } else {
      const project = await call<Obj>('GET', `/rest/api/3/project/${pid('ITS')}`);
      const issueTypes = (asObj(project.json)['issueTypes'] as Obj[] | undefined) ?? [];
      const it = issueTypes.find((t) => /incident/i.test(String(t['name']))) ?? issueTypes.find((t) => !t['subtask']) ?? fail('no issue type on ITS');
      const r = await call<Obj>(
        'POST',
        `/rest/servicedeskapi/servicedesk/${String(desk['id'])}/requesttype`,
        {
          issueTypeId: String(it['id']),
          name: REQUEST_TYPE.name,
          description: REQUEST_TYPE.description,
          helpText: 'Tell us what is broken and since when.',
        },
        { experimental: true },
      );
      l.requestTypes[REQUEST_TYPE.name] = { serviceDeskId: String(desk['id']), id: idStr(r.json) };
      l.notes.push(
        `HAND STEP: on ${base}/jira/servicedesk/projects/ITS/settings/request-types/request-type/${idStr(r.json)} add "Severity" and "Affected service" to the request form (Severity required). JSM has no write API for form fields.`,
      );
    }
    saveLedger(l);
    log(`request type ${REQUEST_TYPE.name} = ${l.requestTypes[REQUEST_TYPE.name]?.id ?? '(hand step)'}`);
  }

  // 9. Issues with values. Each issue is recorded by summary, so a rerun creates only those a bulk create refused,
  //    and a refused issue stops the run with Jira's message (a field that "cannot be set" is a screen or
  //    association gap to fix, not a value to drop). A ledger from before issuesBySummary existed is left as it is.
  const legacyIssues = l.issues.length > 0 && Object.keys(l.issuesBySummary).length === 0;
  const todo = legacyIssues ? [] : ISSUES.filter((i) => !l.issuesBySummary[i.summary]);
  if (todo.length > 0) {
    const typeOf = async (projectKey: string) => {
      const r = await call<Obj>('GET', `/rest/api/3/project/${pid(projectKey)}`);
      const types = (asObj(r.json)['issueTypes'] as Obj[] | undefined) ?? [];
      const t = types.find((x) => /task|incident|bug|story/i.test(String(x['name'])) && !x['subtask']) ?? types.find((x) => !x['subtask']);
      return String(t?.['id'] ?? '');
    };
    const typeByProject = new Map<string, string>();
    for (const p of PROJECTS) typeByProject.set(p.key, await typeOf(p.key));
    const issueUpdates = todo.map((i) => {
      const fields: Obj = { project: { id: pid(i.project) }, issuetype: { id: typeByProject.get(i.project) }, summary: i.summary };
      if (i.severity) fields[fid('severity')] = { value: i.severity };
      if (i.impact) fields[fid('impact')] = { value: i.impact };
      if (i.service) fields[fid('service')] = i.service;
      return { fields };
    });
    // 201 all created; 400 when every element failed (the body still has errors[]).
    const r = await call<Obj>('POST', '/rest/api/3/issue/bulk', { issueUpdates }, { okStatuses: [200, 201, 400] });
    const out = bulkOutcome(todo.length, r.json);
    out.keys.forEach((k, i) => {
      if (k === null) return;
      l.issuesBySummary[todo[i]!.summary] = k;
      addUnique(l.issues, k);
    });
    saveLedger(l);
    log(`issues created: ${out.keys.filter((k) => k !== null).length} of ${todo.length} (${l.issues.length} in the ledger)`);
    if (out.errors.length) {
      fail(`issue bulk create refused ${out.errors.length}: ${out.errors.map((e) => `"${todo[e.index]?.summary}" (${todo[e.index]?.project}): ${e.message}`).join(' | ').slice(0, 1500)}`);
    }
  }

  // 10. Optional: the automation rule. Any refusal is logged and noted; it never fails the run.
  try {
    await applyAutomationRule(api, l, me.accountId, pid, fid);
  } catch (e) {
    const msg = `automation rule "${AUTOMATION_RULE.name}" not made: ${e instanceof Error ? e.message : String(e)}`.slice(0, 800);
    log(`step 10: ${msg}`);
    if (!l.notes.includes(msg)) l.notes.push(msg);
    saveLedger(l);
  }

  log(`done in ${api.calls()} calls. Ledger: ${LEDGER}`);
  for (const n of l.notes) log(`NOTE: ${n}`);
}

async function applyAutomationRule(api: Api, l: Ledger, accountId: string, pid: (k: string) => string, fid: (k: string) => string): Promise<void> {
  const { call } = api;
  const cloudId = String((await call<Obj>('GET', '/_edge/tenant_info')).json?.['cloudId'] ?? '') || fail('no cloudId from /_edge/tenant_info');
  const B = `https://api.atlassian.com/automation/public/jira/${cloudId}/rest/v1`;
  let uuid = l.automationRules[AUTOMATION_RULE.name]?.uuid ?? '';
  if (!uuid) {
    // A rule of that name made earlier (by hand or by a run that died before the ledger write) is reused.
    for (let next: string | null = `${B}/rule/summary?limit=100`; next; ) {
      const page: CallResult<Obj> = await call<Obj>('GET', next);
      const hit = ((asObj(page.json)['data'] as Obj[] | undefined) ?? []).find((r) => r['name'] === AUTOMATION_RULE.name);
      if (hit) {
        uuid = String(hit['uuid']);
        break;
      }
      const n = asObj(asObj(page.json)['links'])['next'];
      next = typeof n === 'string' && n ? (n.startsWith('http') ? n : `${B}/rule/summary${n.startsWith('?') ? n : `?${n}`}`) : null;
    }
    if (!uuid) {
      const r = await call<Obj>('POST', `${B}/rule`, automationRuleBody(cloudId, pid(AUTOMATION_RULE.project), fid('severity'), accountId));
      uuid = String(r.json?.['ruleUuid'] ?? '') || fail(`rule create answered no ruleUuid: ${r.text.slice(0, 300)}`);
      log(`automation rule ${AUTOMATION_RULE.name} = ${uuid} (HTTP ${r.status})`);
    } else log(`automation rule ${AUTOMATION_RULE.name} found by name: ${uuid}`);
    l.automationRules[AUTOMATION_RULE.name] = { uuid, cloudId, projectId: pid(AUTOMATION_RULE.project) };
    saveLedger(l);
  }
  const back = await call<Obj>('GET', `${B}/rule/${uuid}`);
  // The export goes into the public repo: the rule's author and actor are the seeding admin's account id, so they are
  // replaced before the write (test/ui/repo-privacy.test.ts checks it).
  const backRule = asObj(asObj(back.json)['rule']);
  if ('authorAccountId' in backRule) backRule['authorAccountId'] = '<account id>';
  const backActor = asObj(backRule['actor']);
  if ('actor' in backActor) backActor['actor'] = '<account id>';
  if (Array.isArray(backRule['collaborators'])) backRule['collaborators'] = (backRule['collaborators'] as unknown[]).map(() => '<account id>');
  mkdirSync(dirname(AUTOMATION_OUT), { recursive: true });
  writeFileSync(AUTOMATION_OUT, JSON.stringify(back.json, null, 2) + '\n');
  log(`automation rule ${uuid} read back (${String(asObj(asObj(back.json)['rule'])['state'])}) to ${AUTOMATION_OUT}`);
}

async function pageAll(api: Api, path: string, experimental: boolean): Promise<Obj[]> {
  const out: Obj[] = [];
  for (let startAt = 0; ; ) {
    const sep = path.includes('?') ? '&' : '?';
    const r = await api.call<Obj>('GET', `${path}${sep}startAt=${startAt}&maxResults=50`, undefined, { experimental });
    const values = (asObj(r.json)['values'] as Obj[] | undefined) ?? [];
    out.push(...values);
    if (asObj(r.json)['isLast'] === true || values.length === 0) return out;
    startAt += values.length;
  }
}

// 5, field-schemes path: clone APPS's scheme, move APPS onto the clone, put APPS's fields in it, make Severity required
// there, then take out of the scheme APPS left the seeded fields that none of our projects still on it needs (step 2c
// put APPS's fields into the shared default scheme, so PAPI and PDASH saw them). Every write is idempotent and rerun.
async function applyFieldScheme(api: Api, l: Ledger, appsScheme: string | null, pid: (k: string) => string, fid: (k: string) => string): Promise<void> {
  const { call } = api;
  const ex = { experimental: true };
  const check = (what: string, json: unknown) => {
    const bad = failedResults(json);
    if (bad.length) fail(`${what}: ${bad.join(', ').slice(0, 800)}`);
  };
  let rec = l.fieldSchemes[FIELD_SCHEME.key];
  if (!rec) {
    if (appsScheme === null) fail('APPS has no field scheme to clone');
    // A clone made by a run that died before writing the ledger is found by name and reused.
    const all = await pageAll(api, '/rest/api/3/config/fieldschemes', true);
    const same = all.find((s) => String(s['name']).trim().toLowerCase() === FIELD_SCHEME.name.toLowerCase());
    let id: string;
    let step: string;
    if (same) {
      id = String(same['id']);
      step = `found existing scheme ${id} by name (reused)`;
    } else {
      const r = await call<Obj>('POST', `/rest/api/3/config/fieldschemes/${appsScheme}/clone`, { name: FIELD_SCHEME.name, description: FIELD_SCHEME.description }, ex);
      id = idStr(r.json);
      if (!id) fail(`field scheme clone answered no id: ${r.text.slice(0, 300)}`);
      step = `cloned scheme ${appsScheme} -> ${id} (HTTP ${r.status})`;
    }
    rec = { id, name: FIELD_SCHEME.name, clonedFrom: appsScheme!, projects: [], fields: [], required: [], prunedFrom: {}, steps: [step] };
    l.fieldSchemes[FIELD_SCHEME.key] = rec;
    saveLedger(l);
    log(`field scheme ${FIELD_SCHEME.name} = ${id} (${step})`);
  }
  const projectIds = FIELD_SCHEME.projects.map(pid);
  {
    const r = await call<Obj>('PUT', '/rest/api/3/config/fieldschemes/projects', fieldSchemeProjectsBody(rec.id, projectIds), ex);
    check(`moving ${FIELD_SCHEME.projects.join(', ')} onto field scheme ${rec.id}`, r.json);
    addUnique(rec.projects, ...projectIds);
    addUnique(rec.steps, `projects ${projectIds.join(', ')} associated`);
    saveLedger(l);
    log(`${FIELD_SCHEME.projects.join(', ')} moved onto field scheme ${rec.id} (HTTP ${r.status})`);
  }
  const fieldKeys = [...new Set(FIELD_SCHEME.projects.flatMap((p) => fieldsForProject(p)))];
  const fieldIds = fieldKeys.map(fid);
  {
    const r = await call<Obj>('PUT', '/rest/api/3/config/fieldschemes/fields', fieldSchemeBody(fieldIds, rec.id), ex);
    check(`putting fields into field scheme ${rec.id}`, r.json);
    addUnique(rec.fields, ...fieldIds);
    addUnique(rec.steps, `fields ${fieldIds.join(', ')} in scheme`);
    for (const k of fieldKeys) for (const p of projectIds) addUnique((l.associations[k] ??= []), p);
    saveLedger(l);
    log(`fields ${fieldKeys.join(', ')} in field scheme ${rec.id} (HTTP ${r.status})`);
  }
  {
    const req = FIELD_SCHEME.required.map(fid);
    const r = await call<Obj>('PUT', '/rest/api/3/config/fieldschemes/fields/parameters', fieldSchemeRequiredBody(req, rec.id), ex);
    check(`making ${req.join(', ')} required in field scheme ${rec.id}`, r.json);
    addUnique(rec.required, ...req);
    addUnique(rec.steps, `required ${req.join(', ')}`);
    saveLedger(l);
    log(`${FIELD_SCHEME.required.join(', ')} required in field scheme ${rec.id} (HTTP ${r.status})`);
  }
  // Prune the scheme APPS left, only once APPS is read back on the clone (else the prune would take APPS's fields away).
  const from = rec.clonedFrom;
  const now = await call<Obj>('GET', `/rest/api/3/config/fieldschemes/projects?${projectIds.map((p) => `projectId=${p}`).join('&')}`, undefined, ex);
  for (const p of projectIds) if (fieldSchemeIdOf(now.json, p) !== rec.id) fail(`project ${p} is not on field scheme ${rec.id} after the move; nothing pruned`);
  const onFrom = await pageAll(api, `/rest/api/3/config/fieldschemes/${from}/projects`, true);
  const ourIds = new Map(Object.values(l.projects).map((p) => [p.id, p.key]));
  const stillOn = onFrom.map((p) => ourIds.get(String(p['id']))).filter((k): k is string => k !== undefined);
  const idByKey = Object.fromEntries(Object.entries(l.fields).map(([k, f]) => [k, f.id]));
  const candidates = fieldsToPrune(idByKey, stillOn);
  if (candidates.length > 0) {
    const present = await pageAll(api, `/rest/api/3/config/fieldschemes/${from}/fields?${candidates.map((f) => `fieldId=${f}`).join('&')}`, true);
    const toRemove = candidates.filter((f) => present.some((v) => v['fieldId'] === f));
    if (toRemove.length > 0) {
      const r = await call<Obj>('DELETE', '/rest/api/3/config/fieldschemes/fields', fieldSchemeRemoveBody(toRemove, from), ex);
      check(`taking ${toRemove.join(', ')} out of field scheme ${from}`, r.json);
      addUnique((rec.prunedFrom[from] ??= []), ...toRemove);
      addUnique(rec.steps, `removed ${toRemove.join(', ')} from scheme ${from} (our projects still on it: ${stillOn.join(', ') || 'none'})`);
      // The association record follows: these fields are no longer in the projects on that scheme.
      const fromIds = stillOn.map(pid);
      for (const [k, f] of Object.entries(l.fields)) if (toRemove.includes(f.id)) l.associations[k] = (l.associations[k] ?? []).filter((p) => !fromIds.includes(p));
      saveLedger(l);
      log(`removed ${toRemove.length} seeded fields from field scheme ${from}; kept for ${stillOn.join(', ') || 'none'}: ${stillOn.flatMap((p) => fieldsForProject(p)).join(', ') || 'none'}`);
    }
  }
}

// 5, legacy path: field configuration requiring Severity, its scheme, assignment.
async function applyFieldConfiguration(api: Api, l: Ledger, pid: (k: string) => string, fid: (k: string) => string): Promise<void> {
  const { call } = api;
  if (!l.fieldConfigs[FIELD_CONFIG.name]) {
    const r = await call<Obj>('POST', '/rest/api/3/fieldconfiguration', { name: FIELD_CONFIG.name, description: FIELD_CONFIG.description }).catch((e: unknown) => {
      if (e instanceof HttpError && e.status === 400 && /field scheme/i.test(e.body)) {
        fail(`this site uses field schemes but GET /config/fieldschemes/projects named no scheme for APPS: ${e.message}`);
      }
      throw e;
    });
    const id = idStr(r.json);
    await call('PUT', `/rest/api/3/fieldconfiguration/${id}/fields`, { fieldConfigurationItems: [{ id: fid('severity'), isRequired: true }] });
    l.fieldConfigs[FIELD_CONFIG.name] = id;
    saveLedger(l);
    log(`field configuration = ${id} (Severity required)`);
  }
  if (!l.fieldConfigSchemes[FIELD_CONFIG_SCHEME.name]) {
    const r = await call<Obj>('POST', '/rest/api/3/fieldconfigurationscheme', { name: FIELD_CONFIG_SCHEME.name, description: FIELD_CONFIG_SCHEME.description });
    const id = idStr(r.json);
    await call('PUT', `/rest/api/3/fieldconfigurationscheme/${id}/mapping`, { mappings: [{ issueTypeId: 'default', fieldConfigurationId: l.fieldConfigs[FIELD_CONFIG.name] }] });
    l.fieldConfigSchemes[FIELD_CONFIG_SCHEME.name] = id;
    saveLedger(l);
    log(`field configuration scheme = ${id}`);
  }
  for (const p of FIELD_CONFIG_PROJECTS) {
    await call('PUT', '/rest/api/3/fieldconfigurationscheme/project', { fieldConfigurationSchemeId: l.fieldConfigSchemes[FIELD_CONFIG_SCHEME.name], projectId: pid(p) });
    addUnique(l.assignments.fieldConfigScheme, pid(p));
    saveLedger(l);
    log(`field configuration scheme assigned to ${p}`);
  }
}

// Associations, role memberships and scheme assignments need no teardown of their own: they go with the projects
// and fields they join.
async function teardown(api: Api): Promise<void> {
  const { call, base } = api;
  const l = loadLedger(base);
  const tryDel = async (what: string, method: string, path: string, body?: unknown) => {
    try {
      await call(method, path, body, { okStatuses: [200, 202, 204, 404] });
      log(`removed ${what}`);
    } catch (e) {
      log(`could not remove ${what}: ${(e as Error).message}`);
    }
  };
  // The Automation API deletes only a disabled rule.
  for (const [name, r] of Object.entries(l.automationRules)) {
    const B = `https://api.atlassian.com/automation/public/jira/${r.cloudId}/rest/v1`;
    await tryDel(`(disable) automation rule ${name}`, 'PUT', `${B}/rule/${r.uuid}/state`, { value: 'DISABLED' });
    await tryDel(`automation rule ${name}`, 'DELETE', `${B}/rule/${r.uuid}`);
  }
  for (const key of l.issues) await tryDel(`issue ${key}`, 'DELETE', `/rest/api/3/issue/${key}`);
  for (const [k, id] of Object.entries(l.boards)) await tryDel(`board ${k}`, 'DELETE', `/rest/agile/1.0/board/${id}`);
  for (const [k, id] of Object.entries(l.filters)) await tryDel(`filter ${k}`, 'DELETE', `/rest/api/3/filter/${id}`);
  // Our field scheme goes before the projects: a trashed project stays on its field scheme, and a scheme with a
  // project on it cannot be deleted (409). Its projects go back to the default scheme first.
  for (const [k, fs] of Object.entries(l.fieldSchemes)) {
    try {
      const all = await pageAll(api, '/rest/api/3/config/fieldschemes', true);
      const def = String(all.find((s) => s['isDefault'] === true)?.['id'] ?? fs.clonedFrom);
      if (fs.projects.length > 0) {
        const r = await call<Obj>('PUT', '/rest/api/3/config/fieldschemes/projects', fieldSchemeProjectsBody(def, fs.projects), { experimental: true });
        const bad = failedResults(r.json);
        if (bad.length) throw new Error(`moving ${fs.projects.join(', ')} back to field scheme ${def}: ${bad.join(', ')}`);
        log(`projects ${fs.projects.join(', ')} back on field scheme ${def}`);
      }
      await call('DELETE', `/rest/api/3/config/fieldschemes/${fs.id}`, undefined, { experimental: true, okStatuses: [200, 204, 404] });
      log(`removed field scheme ${k} (${fs.id})`);
    } catch (e) {
      log(`could not remove field scheme ${k} (${fs.id}): ${(e as Error).message}`);
    }
  }
  for (const p of Object.values(l.projects)) await tryDel(`project ${p.key} (to trash)`, 'DELETE', `/rest/api/3/project/${p.id}?enableUndo=true`);
  log('projects are in the trash: schemes, workflows and fields stay referenced until they are deleted permanently.');
  for (const [k, id] of Object.entries(l.fieldConfigSchemes)) await tryDel(`field configuration scheme ${k}`, 'DELETE', `/rest/api/3/fieldconfigurationscheme/${id}`);
  for (const [k, id] of Object.entries(l.fieldConfigs)) await tryDel(`field configuration ${k}`, 'DELETE', `/rest/api/3/fieldconfiguration/${id}`);
  for (const [k, id] of Object.entries(l.workflowSchemes)) await tryDel(`workflow scheme ${k}`, 'DELETE', `/rest/api/3/workflowscheme/${id}`);
  for (const [k, id] of Object.entries(l.workflows)) await tryDel(`workflow ${k}`, 'DELETE', `/rest/api/3/workflow/${id}`);
  for (const [k, id] of Object.entries(l.issueTypeScreenSchemes)) await tryDel(`issue type screen scheme ${k}`, 'DELETE', `/rest/api/3/issuetypescreenscheme/${id}`);
  for (const [k, id] of Object.entries(l.screenSchemes)) await tryDel(`screen scheme ${k}`, 'DELETE', `/rest/api/3/screenscheme/${id}`);
  for (const [k, s] of Object.entries(l.screens)) await tryDel(`screen ${k}`, 'DELETE', `/rest/api/3/screens/${s.id}`);
  for (const [k, f] of Object.entries(l.fields)) await tryDel(`field ${k} (to trash)`, 'POST', `/rest/api/3/field/${f.id}/trash`);
  log(`teardown finished in ${api.calls()} calls; the ledger is kept at ${LEDGER} for the record.`);
}

export function planLines(base: string): string[] {
  const assoc = projectsWithFields().map((p) => `${p}: ${fieldsForProject(p).map((k) => FIELDS.find((f) => f.key === k)?.name ?? k).join(', ')}`);
  return [
    `plan for ${base || '(site from SITE_BASE_URL at run time)'} (nothing is called):`,
    `  1. ${FIELDS.length} custom fields: ${FIELDS.map((f) => f.name).join(', ')} (each name is checked with /field/search first; a same-named field this script did not make stops the run)`,
    `  2. ${PROJECTS.length} projects: ${PROJECTS.map((p) => `${p.key} (${p.typeKey})`).join(', ')}`,
    `  2b. the admin joins the ITS role ${ITS_ROLE_NAMES.map((n) => `"${n}"`).join(' or ')} so ITS tickets can be created`,
    `  2c. field-project association (field scheme PUT, else /field/association): ${assoc.join('; ')}`,
    `  3. 1 screen with ${SCREEN_FIELDS.length} fields, 1 screen scheme, 1 issue type screen scheme -> ${ITSS_PROJECTS.join(', ')} (assigned on every --apply)`,
    `  4. 1 workflow (Severity required on Start work with a screen; Customer impact required on Resolve; Severity cleared on Reopen), 1 scheme -> ${WORKFLOW_PROJECTS.join(', ')} (assigned on every --apply)`,
    `  5. Severity required in ${FIELD_CONFIG_PROJECTS.join(', ')} only; the path is chosen at run time by GET /config/fieldschemes/projects?projectId=<APPS> (experimental header):`,
    `     field-schemes site (it names APPS's scheme): clone that scheme as "${FIELD_SCHEME.name}", move ${FIELD_SCHEME.projects.join(', ')} onto the clone, put ${FIELD_SCHEME.projects.flatMap((p) => fieldsForProject(p)).length} fields in it, make Severity required in it, then take the seeded fields none of our projects left on the old scheme needs out of it (all rerun on every --apply; the clone is reused from the ledger or by name)`,
    `     legacy site (404/400 there): 1 field configuration (Severity required), 1 field configuration scheme -> ${FIELD_CONFIG_PROJECTS.join(', ')} (assigned on every --apply)`,
    `  6. ${FILTERS.length} filters: ${FILTERS.map((f) => f.name).join(', ')}`,
    `  7. ${BOARDS.length} boards: ${BOARDS.map((b) => `${b.name} (${b.type})`).join(', ')}`,
    `  8. 1 request type "${REQUEST_TYPE.name}" on the IT desk (experimental API; form fields by hand)`,
    `  9. ${ISSUES.length} issues with Severity, Customer impact and Affected service values (bulk create; every refused issue stops the run with Jira's message)`,
    `  10. optional, never blocking: automation rule "${AUTOMATION_RULE.name}" in ${AUTOMATION_RULE.project} through the public Automation REST API (Severity changes, JQL ${AUTOMATION_RULE.conditionJql}, comment), read back to ${AUTOMATION_OUT}`,
    `  ledger: ${LEDGER}`,
  ];
}

export async function main(argv: string[]): Promise<number> {
  const mode = argv.includes('--apply') ? 'apply' : argv.includes('--teardown') ? 'teardown' : 'plan';
  const base = process.env['SITE_BASE_URL'] ?? '';
  const email = process.env['SITE_EMAIL'] ?? '';
  const token = process.env['SITE_API_TOKEN'] ?? '';
  if (mode === 'plan') {
    for (const line of planLines(base)) log(line);
    return 0;
  }
  if (!base || !email || !token) {
    process.stderr.write('seed-demo: set SITE_BASE_URL, SITE_EMAIL and SITE_API_TOKEN in the environment\n');
    return 2;
  }
  const api = makeApi(base, 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64'));
  try {
    if (mode === 'apply') await apply(api);
    else await teardown(api);
    return 0;
  } catch (e) {
    process.stderr.write(`seed-demo: ${e instanceof Error ? e.message : String(e)}\n`);
    return 1;
  }
}

if (isDirectRun(import.meta.url, process.argv[1])) {
  process.exitCode = await main(process.argv.slice(2));
}
