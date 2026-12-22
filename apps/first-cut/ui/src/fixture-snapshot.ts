// The fixture snapshot for the fixture transport (?fixture=1): the Quillbrook demo company exactly as the seeder built it
// on the live dev site, which runs Jira's FIELD SCHEMES model. Every id below is the real id on that site (seed report
// and ledger scripts/out/demo-ledger.json, the live crawl scripts/out/live/snapshot.json, and read-only GETs of
// /config/fieldschemes*, /issuetype, /issuetypescheme/*, /agile/1.0/board/{id}/project, /filter/{id}?expand=
// sharePermissions and /servicedesk/34/requesttype on 20 Dec 2026), so the local preview shows what the app shows on the seeded test site.
//
// What it holds: projects APPS 10036, PAPI 10037, PDASH 10038, ITS 10039 (desk 34); the six seeded fields
// customfield_10114 to 10119 plus Jira's Story Points (10067, the estimation field of boards 40 and 43) and Rank (10019,
// locked); every filter the crawl reads (10049 to 10056, and the private Rank-ordered board filters 10000 to 10008 of
// earlier test projects) and every board (39 to 43, 41 included though the board list omits it), so Rank's dependents
// match the live crawl; field schemes 1 (PAPI, PDASH), 35 (ITS) and 36 (APPS, Severity required). Schemes 2 and 3 exist on the site
// but serve only trashed projects, so they are left out. The field configuration stage is skipped, as the crawl does
// on a field-schemes site. The automation import holds the references of the seeded rule "Escalate S1 incidents".
import type { AutomationRef, FieldRec, Snapshot, Stage, StageMeta } from '../../src/model/types';
import { emptySnapshot } from '../../src/model/types';
import type { WorkflowRecWithScreens } from '../../src/crawl/transition-screens';

/**
 * An invented site address for the local preview (example.com is reserved, so no link here reaches a real Jira site). The
 * ids are the seeded test site's ids, but this bundle ships to every site that installs the app, so it names no real host.
 */
export const FIXTURE_BASE_URL = 'https://quillbrook.example.com';
export const FIXTURE_RUN_ID = '20261220T051200Z-q7b4';
export const FIXTURE_AS_OF = '2026-12-20T05:12:31.000Z';

/**
 * Live counts (search/approximate-count, `cf[N] is not EMPTY`) read on the site after seeding; Story Points read on
 * 20 Dec 2026 (0). Rank has no entry: Jira's JQL cannot use `is not EMPTY` or `is EMPTY` on it (FIXTURE_JQL_ERRORS),
 * so the resolver shows no count for it, and neither does the fixture. Fields without an entry answer no count.
 */
export const FIXTURE_VALUE_COUNTS: Record<string, number> = {
  customfield_10114: 19,
  customfield_10115: 19,
  customfield_10116: 19,
  customfield_10117: 0,
  customfield_10118: 0,
  customfield_10119: 0,
  customfield_10067: 0,
};

/**
 * The strict JQL check's errors (POST /rest/api/3/jql/parse?validation=strict, read-only, the test site 21 Dec 2026) for the
 * fixture fields whose `is not EMPTY` / `is EMPTY` Jira refuses, keyed by field id, then by operator. Every other
 * fixture field parses clean. Jira's search still answers those JQL with 200 and count 0, which is why the resolver
 * checks first; fixtureJqlCheckErrors gives the fixture transport the same answers.
 */
export const FIXTURE_JQL_ERRORS: Record<string, { 'is not': string; is: string }> = {
  customfield_10019: {
    'is not': "The operator 'is not' is not supported by the 'cf[10019]' field.",
    is: "The operator 'is' is not supported by the 'cf[10019]' field.",
  },
};

/** The strict JQL check's errors for the JQL field.valueCount sends (`... cf[N] is not EMPTY` or `... cf[N] is EMPTY`): [] when it parses clean. */
export function fixtureJqlCheckErrors(jql: string): string[] {
  const out: string[] = [];
  for (const m of jql.matchAll(/cf\[(\d+)\] (is not|is) EMPTY/g)) {
    const errors = FIXTURE_JQL_ERRORS[`customfield_${m[1] ?? ''}`];
    const op = m[2] === 'is not' ? 'is not' : 'is';
    if (errors) out.push(errors[op]);
  }
  return out;
}

/**
 * Live counts of the "issues without a value" JQL the engine writes in the data row of "Make required in field scheme",
 * for every field and scheme of the fixture with no work type ticked, and for some single work types, read on the site
 * on 20 Dec 2026 (read-only approximate-count, with the keys then written bare; a quoted key selects the same project).
 * The keys here are as the page gets the JQL (quoteJqlProjectKeys: these keys need no quotes). The fixture counts from FIXTURE_ISSUES (fixtureEmptyCount), so every
 * work-type tick has a count; test/ui/fixture.test.ts checks that it gives each count recorded here.
 */
export const FIXTURE_EMPTY_COUNTS: Record<string, number> = {
  'project in (ITS) AND issuetype in (10012) AND cf[10114] is EMPTY': 0,
  'project in (ITS) AND issuetype in (10049) AND cf[10114] is EMPTY': 1,
  'project in (APPS) AND issuetype in (10015) AND cf[10115] is EMPTY': 0,
  'project in (APPS) AND issuetype in (10012) AND cf[10117] is EMPTY': 12,
  'project in (ITS) AND issuetype in (10049, 10012) AND cf[10115] is EMPTY': 1,
  'project in (APPS) AND issuetype in (10012, 10015) AND cf[10116] is EMPTY': 0,
  'project in (ITS) AND cf[10114] is EMPTY': 1,
  'project in (ITS) AND cf[10115] is EMPTY': 1,
  'project in (APPS) AND cf[10115] is EMPTY': 0,
  'project in (ITS) AND cf[10116] is EMPTY': 1,
  'project in (APPS) AND cf[10116] is EMPTY': 0,
  'project in (ITS) AND cf[10117] is EMPTY': 8,
  'project in (APPS) AND cf[10117] is EMPTY': 12,
  'project in (PAPI, PDASH) AND cf[10118] is EMPTY': 3,
  'project in (ITS) AND cf[10118] is EMPTY': 8,
  'project in (APPS) AND cf[10118] is EMPTY': 12,
  'project in (ITS) AND cf[10119] is EMPTY': 8,
  'project in (APPS) AND cf[10119] is EMPTY': 12,
  'project in (PAPI) AND issuetype in (10000, 10014) AND cf[10067] is EMPTY': 0,
  'project in (APPS) AND issuetype in (10000, 10014) AND cf[10067] is EMPTY': 0,
};

/** One seeded issue: its project, its work type, and the fields of the fixture that hold a value on it. */
export interface FixtureIssue {
  key: string;
  projectKey: string;
  workTypeId: string;
  withValue: readonly string[];
}

/**
 * The 23 issues of APPS, ITS, PAPI and PDASH as read on the site on 20 Dec 2026 (read-only POST /rest/api/3/search/jql,
 * fields issuetype and the eight fixture fields): APPS-1..12 are Tasks with Severity, Customer impact, Affected service
 * and Rank; ITS-1..7 are "Submit a request or incident" with the first three, ITS-8 has none of them; PAPI-1, PAPI-2
 * and PDASH-1 are Tasks with Rank only. No issue holds Effort points, Target release date, Root cause or Story Points.
 * The ITS issues are kept with Rank as before, although the search answer leaves Rank out there (ITS's field scheme
 * does not hold it); search/jql reads a Rank on the 15 APPS, PAPI and PDASH issues. JQL cannot count Rank values:
 * `cf[10019] is not EMPTY` and `is EMPTY` are refused by the strict check (FIXTURE_JQL_ERRORS) and counted 0 by search
 * (the test site, 21 Dec 2026), so no Rank count is shown.
 */
export const FIXTURE_ISSUES: readonly FixtureIssue[] = (() => {
  const out: FixtureIssue[] = [];
  for (let i = 1; i <= 12; i++) out.push({ key: `APPS-${i}`, projectKey: 'APPS', workTypeId: '10012', withValue: ['customfield_10114', 'customfield_10115', 'customfield_10116', 'customfield_10019'] });
  for (let i = 1; i <= 7; i++) out.push({ key: `ITS-${i}`, projectKey: 'ITS', workTypeId: '10049', withValue: ['customfield_10114', 'customfield_10115', 'customfield_10116', 'customfield_10019'] });
  out.push({ key: 'ITS-8', projectKey: 'ITS', workTypeId: '10049', withValue: ['customfield_10019'] });
  for (const key of ['PAPI-1', 'PAPI-2', 'PDASH-1']) out.push({ key, projectKey: key.split('-')[0] ?? '', workTypeId: '10012', withValue: ['customfield_10019'] });
  return out;
})();

const SCOPE = /^project in \(([^()]*)\)(?: AND issuetype in \(([^()]*)\))?$/;
// a project key may be quoted (the page's JQL quotes a key that is a reserved word: quoteJqlProjectKeys in src/resolver-deps.ts)
const list = (s: string) => s.split(',').map((x) => x.trim().replace(/^"(.*)"$/, '$1')).filter(Boolean);

/**
 * The count of FIXTURE_ISSUES that the engine's "without a value" JQL selects: `<scope> AND cf[N] is EMPTY`, where the
 * scope is `project in (...)` with an optional `AND issuetype in (...)`, or several such scopes as `((a) OR (b))`
 * (src/impact/change-scheme.ts). Any other JQL answers null: the fixture does not guess.
 */
export function fixtureEmptyCount(jql: string): number | null {
  const m = /^(.*) AND cf\[(\d+)\] is EMPTY$/.exec(jql);
  if (!m || !m[1] || !m[2]) return null;
  const fieldId = `customfield_${m[2]}`;
  const scopeText = m[1];
  const parts = scopeText.startsWith('((') && scopeText.endsWith('))') ? scopeText.slice(2, -2).split(') OR (') : [scopeText];
  const scopes: { projects: string[]; workTypes: string[] | null }[] = [];
  for (const p of parts) {
    const s = SCOPE.exec(p);
    if (!s || !s[1]) return null;
    scopes.push({ projects: list(s[1]), workTypes: s[2] === undefined ? null : list(s[2]) });
  }
  return FIXTURE_ISSUES.filter(
    (i) => !i.withValue.includes(fieldId) && scopes.some((s) => s.projects.includes(i.projectKey) && (s.workTypes === null || s.workTypes.includes(i.workTypeId))),
  ).length;
}

/** The fixture's projects, by key. */
export const FX_PROJECT = { APPS: '10036', PAPI: '10037', PDASH: '10038', ITS: '10039' } as const;
/** The fixture's fields, by name. */
export const FX_FIELD = {
  severity: 'customfield_10114',
  customerImpact: 'customfield_10115',
  affectedService: 'customfield_10116',
  effortPoints: 'customfield_10117',
  targetReleaseDate: 'customfield_10118',
  rootCause: 'customfield_10119',
  storyPoints: 'customfield_10067',
  rank: 'customfield_10019',
} as const;
/** The fixture's field schemes. */
export const FX_SCHEME = { default: '1', its: '35', apps: '36' } as const;

const T = (typeTail: string) => `com.atlassian.jira.plugin.system.customfieldtypes:${typeTail}`;
const SEEDED_AT = '2026-12-20T03:30:33.296Z';
const WORKFLOW = 'c99cf0d4-1660-47ef-8f48-4573ce890500';
const AUTOMATION_RULE = '01900000-0000-7000-8000-00000000a001';

function field(p: Partial<FieldRec> & Pick<FieldRec, 'id' | 'name'>): FieldRec {
  return {
    typeKey: null,
    schemaType: null,
    schemaItems: null,
    searcherKey: null,
    isLocked: false,
    lastUsedType: 'NO_INFORMATION',
    lastUsedAt: null,
    screensCount: 0,
    contextsCount: 1,
    description: null,
    clauseNames: [`cf[${p.id.replace('customfield_', '')}]`, p.name],
    ...p,
  };
}

/** The warning the fieldConfigs stage records on a field-schemes site (src/crawl/field-configs.ts, docs/field-schemes.md 4.4). */
export const FIELD_CONFIGS_UNUSED_WARNING =
  "fieldConfigs: not used on this site; it runs Jira's field schemes (read by fieldSchemes), which replace field configurations, so the app does not read field configurations here";

/**
 * Stage metas as the fixture crawl left them: every stage done except fieldConfigs, skipped because the site runs field
 * schemes (decided from the fieldSchemes outcome, so it makes no call, as on the live run). Each count is the fixture's
 * own record count and each call count is what the crawl makes for those records (src/crawl/*): fields 1 search page +
 * GET /field; contexts 1 list per field + 1 project mapping (Story Points' non-global context); screens 1 per field + 3
 * site-wide reads; field schemes list, issue types, issue type scheme projects and mapping + 2 per scheme; workflows
 * search + 2 per workflow + scheme list; boards 2 lists + 3 per board; request types desk list + type list + 1 form each.
 */
export function fixtureStages(): Record<Stage, StageMeta> {
  const base = emptySnapshot(FIXTURE_RUN_ID, FIXTURE_AS_OF).stages;
  const plan: [Stage, StageMeta['status'], string, string, number, number, string[]][] = [
    ['projects', 'done', '2026-12-20T05:12:00.412Z', '2026-12-20T05:12:00.655Z', 4, 1, []],
    ['fields', 'done', '2026-12-20T05:12:00.655Z', '2026-12-20T05:12:01.020Z', 8, 2, []],
    ['contexts', 'done', '2026-12-20T05:12:01.020Z', '2026-12-20T05:12:06.233Z', 9, 9, []],
    ['screens', 'done', '2026-12-20T05:12:06.233Z', '2026-12-20T05:12:11.402Z', 5, 11, []],
    ['fieldSchemes', 'done', '2026-12-20T05:12:11.402Z', '2026-12-20T05:12:14.118Z', 3, 10, []],
    ['fieldConfigs', 'skipped', '2026-12-20T05:12:14.118Z', '2026-12-20T05:12:14.118Z', 0, 0, [FIELD_CONFIGS_UNUSED_WARNING]],
    ['workflows', 'done', '2026-12-20T05:12:14.118Z', '2026-12-20T05:12:20.010Z', 3, 8, []],
    ['filters', 'done', '2026-12-20T05:12:20.010Z', '2026-12-20T05:12:20.204Z', 15, 1, []],
    ['boards', 'done', '2026-12-20T05:12:20.204Z', '2026-12-20T05:12:21.356Z', 5, 17, []],
    ['requestTypes', 'done', '2026-12-20T05:12:21.356Z', '2026-12-20T05:12:22.050Z', 4, 6, []],
  ];
  for (const [stage, status, startedAt, finishedAt, count, calls, warnings] of plan) {
    base[stage] = { stage, status, startedAt, finishedAt, count, calls, warnings, error: null };
  }
  return base;
}

/** The references the page extracts from the seeded rule "Escalate S1 incidents" (scoped to APPS). */
export function fixtureAutomationRefs(): AutomationRef[] {
  const base = { ruleId: AUTOMATION_RULE, ruleName: 'Escalate S1 incidents', state: 'ENABLED', fieldId: FX_FIELD.severity, projectIds: [FX_PROJECT.APPS] };
  return [
    { ...base, componentKind: 'trigger', componentType: 'jira.issue.field.changed', form: 'ID', asWritten: 'customfield_10114', path: 'trigger.value.fields[0].value' },
    { ...base, componentKind: 'condition', componentType: 'jira.jql.condition', form: 'NAME', asWritten: 'Severity', path: 'components[0].value' },
    { ...base, componentKind: 'action', componentType: 'jira.issue.comment', form: 'NAME', asWritten: '{{issue.Severity}}', path: 'components[1].value.comment' },
  ];
}

/**
 * The fields' descriptions as Jira holds them on the seeded site. The app stores no description (an admin's free text can
 * name a person), so these are not in the snapshot: the fixture answers them with field.options, as the resolver
 * answers the description it reads live from Jira.
 */
export const FIXTURE_FIELD_DESCRIPTIONS: Record<string, string> = {
  [FX_FIELD.severity]: 'How badly the incident hurts the business: S1 is an outage, S4 a cosmetic defect.',
  [FX_FIELD.customerImpact]: 'How many customers notice.',
  [FX_FIELD.affectedService]: 'The service or system the incident touches.',
  [FX_FIELD.effortPoints]: 'Relative effort agreed in planning.',
  [FX_FIELD.targetReleaseDate]: 'The release the fix is planned for.',
  [FX_FIELD.rootCause]: 'Filled in at the post-incident review.',
  [FX_FIELD.storyPoints]: 'Measurement of complexity and/or size of a requirement.',
  [FX_FIELD.rank]: 'Global rank field for Jira Software use only.',
};

export function fixtureSnapshot(): Snapshot {
  const s = emptySnapshot(FIXTURE_RUN_ID, FIXTURE_AS_OF);
  s.stages = fixtureStages();
  const { APPS, PAPI, PDASH, ITS } = FX_PROJECT;
  const F = FX_FIELD;

  s.projects = [
    { id: APPS, key: 'APPS', name: 'Quillbrook Apps', typeKey: 'software', simplified: false },
    { id: ITS, key: 'ITS', name: 'IT Service Desk', typeKey: 'service_desk', simplified: false },
    { id: PAPI, key: 'PAPI', name: 'Platform API', typeKey: 'software', simplified: false },
    { id: PDASH, key: 'PDASH', name: 'Partner Dashboards', typeKey: 'business', simplified: false },
  ];

  s.fields = [
    field({ id: F.severity, name: 'Severity', typeKey: T('select'), schemaType: 'option', searcherKey: T('multiselectsearcher'), lastUsedType: 'TRACKED', lastUsedAt: SEEDED_AT, screensCount: 1, clauseNames: ['cf[10114]', 'Severity', 'Severity[Dropdown]'] }),
    field({ id: F.customerImpact, name: 'Customer impact', typeKey: T('select'), schemaType: 'option', searcherKey: T('multiselectsearcher'), lastUsedType: 'TRACKED', lastUsedAt: SEEDED_AT, screensCount: 1, clauseNames: ['Customer impact[Dropdown]', 'cf[10115]', 'Customer impact'] }),
    field({ id: F.affectedService, name: 'Affected service', typeKey: T('textfield'), schemaType: 'string', searcherKey: T('textsearcher'), lastUsedType: 'TRACKED', lastUsedAt: SEEDED_AT, screensCount: 1, clauseNames: ['cf[10116]', 'Affected service[Short text]', 'Affected service'] }),
    field({ id: F.effortPoints, name: 'Effort points', typeKey: T('float'), schemaType: 'number', searcherKey: T('exactnumber'), clauseNames: ['Effort points[Number]', 'Effort points', 'cf[10117]'] }),
    field({ id: F.targetReleaseDate, name: 'Target release date', typeKey: T('datepicker'), schemaType: 'date', searcherKey: T('daterange'), clauseNames: ['Target release date[Date]', 'cf[10118]', 'Target release date'] }),
    field({ id: F.rootCause, name: 'Root cause', typeKey: T('textfield'), schemaType: 'string', searcherKey: T('textsearcher'), clauseNames: ['Root cause', 'Root cause[Short text]', 'cf[10119]'] }),
    field({ id: F.storyPoints, name: 'Story Points', typeKey: T('float'), schemaType: 'number', searcherKey: T('exactnumber'), contextsCount: 2, clauseNames: ['cf[10067]', 'Story Points[Number]', 'Story Points'] }),
    field({ id: F.rank, name: 'Rank', typeKey: 'com.pyxis.greenhopper.jira:gh-lexo-rank', schemaType: 'any', searcherKey: 'com.pyxis.greenhopper.jira:gh-lexo-rank-searcher', isLocked: true, lastUsedType: 'NOT_TRACKED', clauseNames: ['cf[10019]', 'Rank'] }),
  ];

  s.systemFields = [
    { id: 'summary', name: 'Summary', clauseNames: ['summary'] },
    { id: 'description', name: 'Description', clauseNames: ['description'] },
    { id: 'status', name: 'Status', clauseNames: ['status'] },
    { id: 'statusCategory', name: 'Status category', clauseNames: ['statusCategory'] },
    { id: 'project', name: 'Project', clauseNames: ['project', 'spaceJira'] },
    { id: 'issuetype', name: 'Issue Type', clauseNames: ['issuetype', 'type', 'worktype'] },
    { id: 'assignee', name: 'Assignee', clauseNames: ['assignee'] },
    { id: 'priority', name: 'Priority', clauseNames: ['priority'] },
    { id: 'labels', name: 'Labels', clauseNames: ['labels'] },
    { id: 'fixVersions', name: 'Fix versions', clauseNames: ['fixVersion'] },
    { id: 'created', name: 'Created', clauseNames: ['created', 'createdDate'] },
    { id: 'updated', name: 'Updated', clauseNames: ['updated', 'updatedDate'] },
  ];

  // every field has a global context on a field-schemes site; contexts no longer decide where a field is available
  const globalCtx = (fieldId: string, id: string, name: string) => ({ fieldId, id, name, isGlobalContext: true, isAnyIssueType: true, projectIds: [], issueTypeIds: [] });
  s.contexts = [
    globalCtx(F.severity, '10237', 'Default field context for Severity'),
    globalCtx(F.customerImpact, '10238', 'Default field context for Customer impact'),
    globalCtx(F.affectedService, '10239', 'Default field context for Affected service'),
    globalCtx(F.effortPoints, '10240', 'Default field context for Effort points'),
    globalCtx(F.targetReleaseDate, '10241', 'Default field context for Target release date'),
    globalCtx(F.rootCause, '10242', 'Default field context for Root cause'),
    { fieldId: F.storyPoints, id: '10173', name: 'Default Configuration Scheme for Story Points', isGlobalContext: false, isAnyIssueType: true, projectIds: [], issueTypeIds: [] },
    globalCtx(F.storyPoints, '10174', 'Default Configuration Scheme for Story Points'),
    globalCtx(F.rank, '10119', 'Default Configuration Scheme for Rank'),
  ];

  s.screens = [
    { id: '10062', name: 'Quillbrook incident screen', description: null },
    { id: '10050', name: 'PAPI: Scrum Default Issue Screen', description: null },
    { id: '10051', name: 'PAPI: Scrum Bug Screen', description: null },
    { id: '10052', name: 'PAPI: Scrum Epic Screen', description: null },
    { id: '10053', name: 'PDASH: Project Management Default Issue Screen', description: null },
  ];
  s.screenFieldUses = [
    { fieldId: F.severity, screenId: '10062' },
    { fieldId: F.customerImpact, screenId: '10062' },
    { fieldId: F.affectedService, screenId: '10062' },
  ];
  s.screenSchemes = [
    { id: '10056', name: 'Quillbrook incident screen scheme', screens: { default: '10062', create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10044'] },
    { id: '10049', name: 'PAPI: Scrum Default Screen Scheme', screens: { default: '10050', create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10041'] },
    { id: '10050', name: 'PAPI: Scrum Bug Screen Scheme', screens: { default: '10051', create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10041'] },
    { id: '10051', name: 'PAPI: Scrum Epic Screen Scheme', screens: { default: '10052', create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10041'] },
    { id: '10052', name: 'PDASH: Project Management Default Screen Scheme', screens: { default: '10053', create: null, edit: null, view: null }, issueTypeScreenSchemeIds: ['10042'] },
  ];
  s.issueTypeScreenSchemes = [
    { id: '10044', name: 'Quillbrook incident issue type screen scheme', projectIds: [APPS, ITS] },
    { id: '10041', name: 'PAPI: Scrum Issue Type Screen Scheme', projectIds: [PAPI] },
    { id: '10042', name: 'PDASH: Project Management Issue Type Screen Scheme', projectIds: [PDASH] },
  ];

  const seeded = [F.severity, F.customerImpact, F.affectedService, F.effortPoints, F.targetReleaseDate, F.rootCause];
  s.fieldSchemes = [
    { id: FX_SCHEME.default, name: 'Default Field Scheme', description: null, isDefault: true, projectIds: [PAPI, PDASH], fieldIds: [F.rank, F.storyPoints, F.targetReleaseDate], reportedFieldsCount: 83 },
    { id: FX_SCHEME.its, name: 'Jira Service Management Field Configuration Scheme for Space ITS', description: null, isDefault: false, projectIds: [ITS], fieldIds: seeded, reportedFieldsCount: 43 },
    { id: FX_SCHEME.apps, name: 'Quillbrook Apps field scheme', description: null, isDefault: false, projectIds: [APPS], fieldIds: [F.rank, F.storyPoints, ...seeded], reportedFieldsCount: 88 },
  ];
  const storyPointsItem = (schemeId: string) => ({
    schemeId, fieldId: F.storyPoints, isRequired: null, workTypeIds: ['10000', '10014'],
    workTypeRequired: [{ workTypeId: '10000', isRequired: false }, { workTypeId: '10014', isRequired: false }], canRemove: true, canChangeRequired: true,
  });
  const rankItem = (schemeId: string) => ({ schemeId, fieldId: F.rank, isRequired: false, workTypeIds: [], workTypeRequired: [], canRemove: false, canChangeRequired: false });
  s.fieldSchemeItems = [
    { schemeId: FX_SCHEME.apps, fieldId: F.severity, isRequired: true, workTypeIds: [], workTypeRequired: [], canRemove: true, canChangeRequired: true },
    storyPointsItem(FX_SCHEME.default),
    storyPointsItem(FX_SCHEME.apps),
    rankItem(FX_SCHEME.default),
    rankItem(FX_SCHEME.apps),
  ];
  // the site's work types minus the ct-seed-* ones that only trashed projects use
  s.workTypes = [
    { id: '10000', name: 'Epic', subtask: false },
    { id: '10012', name: 'Task', subtask: false },
    { id: '10013', name: 'Sub-task', subtask: true },
    { id: '10014', name: 'Story', subtask: false },
    { id: '10015', name: 'Bug', subtask: false },
    { id: '10016', name: 'General request', subtask: false },
    { id: '10049', name: 'Submit a request or incident', subtask: false },
    { id: '10050', name: 'Ask a question', subtask: false },
    { id: '10051', name: 'Emailed request', subtask: false },
  ];
  s.projectWorkTypes = [
    { projectId: APPS, workTypeIds: ['10012', '10013', '10014', '10015', '10000'] },
    { projectId: PAPI, workTypeIds: ['10012', '10013', '10014', '10015', '10000'] },
    { projectId: PDASH, workTypeIds: ['10012', '10013'] },
    { projectId: ITS, workTypeIds: ['10049', '10050', '10051', '10012', '10013'] },
  ];

  // each workflow lists the transitions that show a screen (the live crawl: Start work shows 10062; the PAPI and PDASH
  // workflows show none)
  const workflows: WorkflowRecWithScreens[] = [
    {
      id: WORKFLOW, name: 'Quillbrook incident workflow', isDefault: false, schemeIds: ['10041'], projectIds: [APPS, ITS], transitionCount: 4,
      transitionScreens: [{ transitionId: '21', transitionName: 'Start work', toStatusName: 'In Progress', screenId: '10062' }], projectsRead: true,
    },
    { id: 'd62bc821-9d00-44d2-bb2c-1fece882eb35', name: 'Software Simplified Workflow for Project PAPI', isDefault: false, schemeIds: ['10038'], projectIds: [PAPI], transitionCount: 4, transitionScreens: [], projectsRead: true },
    { id: '78ff8ca8-0670-40f2-b037-85cc3909b77a', name: 'PDASH: Project Management Workflow', isDefault: false, schemeIds: ['10039'], projectIds: [PDASH], transitionCount: 7, transitionScreens: [], projectsRead: true },
  ];
  s.workflows = workflows;
  s.workflowSchemes = [
    { id: '10041', name: 'Quillbrook incident workflow scheme' },
    { id: '10038', name: 'PAPI: Software Simplified Workflow Scheme' },
    { id: '10039', name: 'PDASH: Project Management Workflow Scheme' },
  ];
  const rule = { workflowId: WORKFLOW, workflowName: 'Quillbrook incident workflow' };
  s.workflowRuleRefs = [
    { ...rule, transitionId: '21', transitionName: 'Start work', toStatusName: 'In Progress', ruleKind: 'validator', ruleType: 'system:validate-field-value', ruleSubType: 'fieldRequired', fieldId: F.severity, path: 'parameters.fieldsRequired', hasScreen: true, transitionScreenId: '10062', ignoreContext: true },
    { ...rule, transitionId: '31', transitionName: 'Resolve', toStatusName: 'Done', ruleKind: 'validator', ruleType: 'system:validate-field-value', ruleSubType: 'fieldRequired', fieldId: F.customerImpact, path: 'parameters.fieldsRequired', hasScreen: false, transitionScreenId: null, ignoreContext: true },
    { ...rule, transitionId: '41', transitionName: 'Reopen', toStatusName: 'To Do', ruleKind: 'postFunction', ruleType: 'system:update-field', ruleSubType: 'clearsField', fieldId: F.severity, path: 'parameters.field', hasScreen: false, transitionScreenId: null, ignoreContext: null },
  ];

  const filter = (id: string, name: string, jql: string, sharedProjectIds: string[]) => ({
    id, name, jql, sharing: sharedProjectIds.length > 0 ? 'project' : 'private', sharedProjectIds, favouritedCount: 1, subscriptionCount: 0,
  });
  s.filters = [
    filter('10052', 'Open S1 incidents', 'project in (APPS, ITS) AND Severity = "S1 Critical" AND statusCategory != Done ORDER BY created DESC', [ITS, APPS]),
    filter('10053', 'Severity by customer impact', 'cf[10114] is not EMPTY AND "Customer impact" in ("Most customers", "All customers") ORDER BY Severity ASC, created DESC', [APPS]),
    filter('10054', 'Apps backlog', 'project = APPS ORDER BY Rank ASC', [APPS]),
    filter('10055', 'Tickets that mention severity', 'summary ~ "severity" ORDER BY created DESC', []),
    filter('10056', 'Next release plan', '"Target release date" <= endOfMonth(1) AND statusCategory != Done ORDER BY "Target release date" ASC', [PAPI]),
    { ...filter('10049', 'Filter for APPS board', 'project = "APPS" ORDER BY Rank ASC', [APPS]), favouritedCount: 0 },
    { ...filter('10050', 'Filter for PAPI board', 'project = "PAPI" ORDER BY Rank ASC', [PAPI]), favouritedCount: 0 },
    { ...filter('10051', 'Filter for ITS', 'project = ITS ORDER BY Rank ASC', [ITS]), favouritedCount: 0 },
    // the board filters of earlier test projects (trashed or not in the snapshot), private to their owner: each orders by
    // Rank, so they are Rank's dependents on the live site too
    ...([
      ['10000', 'Filter for CTSSW board', 'project = "CTSSW" ORDER BY Rank ASC'],
      ['10001', 'Filter for M4C board', 'project = "M4C" ORDER BY Rank ASC'],
      ['10002', 'Filter for M4S board', 'project = "M4S" ORDER BY Rank ASC'],
      ['10005', 'Filter for CTSIT', 'project = CTSIT ORDER BY Rank ASC'],
      ['10006', 'Filter for CTSIT (1)', 'project = "CTSIT" ORDER BY Rank ASC'],
      ['10007', 'Filter for CTSLAB', 'project = CTSLAB ORDER BY Rank ASC'],
      ['10008', 'Filter for CTSLAB (1)', 'project = "CTSLAB" ORDER BY Rank ASC'],
    ] as const).map(([id, name, jql]) => ({ ...filter(id, name, jql, []), favouritedCount: 0 })),
  ];
  const ref = (sourceId: string, fieldId: string, form: 'NAME' | 'ID', asWritten: string, place: 'where' | 'orderBy') => ({ sourceKind: 'filter' as const, sourceId, subId: null, fieldId, form, asWritten, place });
  s.jqlFieldRefs = [
    ref('10052', F.severity, 'NAME', 'Severity', 'where'),
    ref('10053', F.severity, 'ID', 'cf[10114]', 'where'),
    ref('10053', F.customerImpact, 'NAME', '"Customer impact"', 'where'),
    ref('10053', F.severity, 'NAME', 'Severity', 'orderBy'),
    ref('10056', F.targetReleaseDate, 'NAME', '"Target release date"', 'where'),
    ref('10056', F.targetReleaseDate, 'NAME', '"Target release date"', 'orderBy'),
    ref('10054', F.rank, 'NAME', 'Rank', 'orderBy'),
    ref('10049', F.rank, 'NAME', 'Rank', 'orderBy'),
    ref('10050', F.rank, 'NAME', 'Rank', 'orderBy'),
    ref('10051', F.rank, 'NAME', 'Rank', 'orderBy'),
    ...['10000', '10001', '10002', '10005', '10006', '10007', '10008'].map((id) => ref(id, F.rank, 'NAME', 'Rank', 'orderBy')),
  ];

  const recent = (a: string, b: string) => [
    { id: a, name: 'Recently Updated', jql: 'updatedDate >= -1d' },
    { id: b, name: 'Assigned to me', jql: 'assignee = currentUser()' },
  ];
  s.boards = [
    { id: '42', name: 'Quillbrook incident board', type: 'kanban', filterId: '10052', projectKey: 'APPS', projectId: APPS, projectIds: [ITS, APPS], estimationFieldId: null, rankFieldId: null, quickFilters: recent('56', '57'), subFilterJql: 'fixVersion in unreleasedVersions() OR fixVersion is EMPTY' },
    // Jira lists no project for board 43 (its filter names none), so the crawl records every project (src/crawl/boards.ts)
    { id: '43', name: 'Platform API board', type: 'scrum', filterId: '10056', projectKey: 'PAPI', projectId: PAPI, projectIds: [APPS, ITS, PAPI, PDASH], estimationFieldId: F.storyPoints, rankFieldId: null, quickFilters: recent('58', '59'), subFilterJql: null },
    { id: '39', name: 'APPS board', type: 'kanban', filterId: '10049', projectKey: 'APPS', projectId: APPS, projectIds: [APPS], estimationFieldId: null, rankFieldId: F.rank, quickFilters: recent('51', '52'), subFilterJql: 'fixVersion in unreleasedVersions() OR fixVersion is EMPTY' },
    { id: '40', name: 'PAPI board', type: 'scrum', filterId: '10050', projectKey: 'PAPI', projectId: PAPI, projectIds: [PAPI], estimationFieldId: F.storyPoints, rankFieldId: F.rank, quickFilters: recent('53', '54'), subFilterJql: null },
    // GET /agile/1.0/board does not list board 41, but /board/41 and /board/41/configuration answer it (filter 10051, Rank)
    { id: '41', name: 'ITS', type: 'kanban', filterId: '10051', projectKey: 'ITS', projectId: ITS, projectIds: [ITS], estimationFieldId: null, rankFieldId: F.rank, quickFilters: [{ id: '55', name: 'Assigned to me', jql: 'assignee = currentUser()' }], subFilterJql: null },
  ];

  // the portal forms hold only summary (and description): no custom field is on any of them yet
  const rt = (id: string, name: string, issueTypeId: string, groupIds: string[]) => ({
    serviceDeskId: '34', projectId: ITS, projectKey: 'ITS', id, name, issueTypeId, groupIds, portalFieldIds: [], requiredFieldIds: [], hiddenFieldIds: [],
  });
  s.requestTypes = [
    rt('37', 'Ask a question', '10050', ['34']),
    rt('36', 'Submit a request or incident', '10049', ['34']),
    rt('38', 'Emailed request', '10051', []),
    rt('39', 'Report an incident', '10049', []),
  ];

  s.automation = { importedAt: '2026-12-20T05:20:00.000Z', ruleCount: 1, ruleIds: [AUTOMATION_RULE], refs: fixtureAutomationRefs() };
  return s;
}
